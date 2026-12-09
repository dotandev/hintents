// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Package mcp implements a Model Context Protocol server for erst.
//
// The server speaks JSON-RPC 2.0 over newline-delimited stdio, which is the
// transport every MCP client (Claude Code, Claude Desktop, Cursor, VS Code,
// Zed, ...) supports. It exposes erst's debugging commands as MCP tools so an
// AI agent can replay, explain and inspect Soroban transactions directly.
//
// The implementation uses only the standard library on purpose: the protocol
// surface erst needs (initialize, ping, tools/list, tools/call) is small, and
// keeping it dependency-free keeps the CLI binary and its supply chain small.
package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

// LatestProtocolVersion is the newest MCP protocol revision this server
// implements. Older revisions in SupportedProtocolVersions are negotiated
// when a client asks for them.
const LatestProtocolVersion = "2025-06-18"

// SupportedProtocolVersions lists every MCP revision the server can speak.
var SupportedProtocolVersions = []string{
	"2025-06-18",
	"2025-03-26",
	"2024-11-05",
}

// JSON-RPC 2.0 error codes.
const (
	codeParseError     = -32700
	codeInvalidRequest = -32600
	codeMethodNotFound = -32601
	codeInvalidParams  = -32602
	codeInternalError  = -32603
)

// maxMessageBytes bounds a single inbound JSON-RPC message.
const maxMessageBytes = 8 << 20

// Info identifies the server to clients.
type Info struct {
	Name    string `json:"name"`
	Title   string `json:"title,omitempty"`
	Version string `json:"version"`
}

// Server is an MCP server exposing a fixed set of tools.
type Server struct {
	info         Info
	instructions string
	tools        []Tool
	byName       map[string]Tool
	runner       Runner

	writeMu sync.Mutex
}

// NewServer creates a server that executes tools with runner.
func NewServer(info Info, instructions string, runner Runner, tools []Tool) *Server {
	byName := make(map[string]Tool, len(tools))
	for _, t := range tools {
		byName[t.Name] = t
	}
	return &Server{
		info:         info,
		instructions: instructions,
		tools:        tools,
		byName:       byName,
		runner:       runner,
	}
}

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

func (r *request) isNotification() bool { return len(r.ID) == 0 }

type response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// Serve reads requests from r and writes responses to w until r is exhausted
// or ctx is cancelled. Tool calls run concurrently; responses may therefore
// arrive out of order, which JSON-RPC permits.
func (s *Server) Serve(ctx context.Context, r io.Reader, w io.Writer) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64*1024), maxMessageBytes)

	var wg sync.WaitGroup
	defer wg.Wait()

	lines := make(chan []byte)
	scanErr := make(chan error, 1)
	go func() {
		defer close(lines)
		for scanner.Scan() {
			line := append([]byte(nil), scanner.Bytes()...)
			select {
			case lines <- line:
			case <-ctx.Done():
				return
			}
		}
		scanErr <- scanner.Err()
	}()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case line, ok := <-lines:
			if !ok {
				select {
				case err := <-scanErr:
					return err
				default:
					return nil
				}
			}
			if len(line) == 0 {
				continue
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				if resp := s.handle(ctx, line); resp != nil {
					s.write(w, resp)
				}
			}()
		}
	}
}

func (s *Server) write(w io.Writer, resp *response) {
	data, err := json.Marshal(resp)
	if err != nil {
		data, _ = json.Marshal(&response{
			JSONRPC: "2.0",
			ID:      resp.ID,
			Error:   &rpcError{Code: codeInternalError, Message: "failed to encode response"},
		})
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, _ = w.Write(append(data, '\n'))
}

// handle processes one raw message and returns the response to send, or nil
// for notifications.
func (s *Server) handle(ctx context.Context, raw []byte) *response {
	var req request
	if err := json.Unmarshal(raw, &req); err != nil {
		return errorResponse(json.RawMessage("null"), codeParseError, "parse error")
	}
	if req.JSONRPC != "2.0" || req.Method == "" {
		if req.isNotification() {
			return nil
		}
		return errorResponse(req.ID, codeInvalidRequest, "invalid request")
	}

	result, rerr := s.dispatch(ctx, &req)
	if req.isNotification() {
		return nil
	}
	if rerr != nil {
		return &response{JSONRPC: "2.0", ID: req.ID, Error: rerr}
	}
	return &response{JSONRPC: "2.0", ID: req.ID, Result: result}
}

func (s *Server) dispatch(ctx context.Context, req *request) (any, *rpcError) {
	switch req.Method {
	case "initialize":
		return s.initialize(req.Params)
	case "ping":
		return struct{}{}, nil
	case "tools/list":
		return map[string]any{"tools": s.tools}, nil
	case "tools/call":
		return s.callTool(ctx, req.Params)
	case "notifications/initialized", "notifications/cancelled":
		return nil, nil
	default:
		return nil, &rpcError{Code: codeMethodNotFound, Message: "method not found: " + req.Method}
	}
}

func (s *Server) initialize(params json.RawMessage) (any, *rpcError) {
	var p struct {
		ProtocolVersion string `json:"protocolVersion"`
	}
	if len(params) > 0 {
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, &rpcError{Code: codeInvalidParams, Message: "invalid initialize params"}
		}
	}

	version := LatestProtocolVersion
	for _, v := range SupportedProtocolVersions {
		if v == p.ProtocolVersion {
			version = v
			break
		}
	}

	result := map[string]any{
		"protocolVersion": version,
		"capabilities": map[string]any{
			"tools": map[string]any{"listChanged": false},
		},
		"serverInfo": s.info,
	}
	if s.instructions != "" {
		result["instructions"] = s.instructions
	}
	return result, nil
}

// CallResult is the result of a tools/call request.
type CallResult struct {
	Content []Content `json:"content"`
	IsError bool      `json:"isError,omitempty"`
}

// Content is a single content block in a tool result.
type Content struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

func textResult(text string, isError bool) *CallResult {
	return &CallResult{Content: []Content{{Type: "text", Text: text}}, IsError: isError}
}

func (s *Server) callTool(ctx context.Context, params json.RawMessage) (any, *rpcError) {
	var p struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, &rpcError{Code: codeInvalidParams, Message: "invalid tools/call params"}
	}
	tool, ok := s.byName[p.Name]
	if !ok {
		return nil, &rpcError{Code: codeInvalidParams, Message: "unknown tool: " + p.Name}
	}
	if p.Arguments == nil {
		p.Arguments = map[string]any{}
	}

	args, err := tool.Build(p.Arguments)
	if err != nil {
		// Argument problems are reported as tool errors so the model can
		// correct itself, per the MCP spec.
		return textResult("invalid arguments: "+err.Error(), true), nil
	}

	out, err := s.runner.Run(ctx, args)
	if err != nil {
		var exitErr *ExitError
		if errors.As(err, &exitErr) {
			return textResult(formatOutput(out, fmt.Sprintf("erst exited with status %d", exitErr.Code)), true), nil
		}
		return textResult(formatOutput(out, err.Error()), true), nil
	}
	return textResult(formatOutput(out, ""), false), nil
}

func formatOutput(out Output, failure string) string {
	text := out.Stdout
	if out.Stderr != "" {
		if text != "" {
			text += "\n"
		}
		text += "[stderr]\n" + out.Stderr
	}
	if failure != "" {
		if text != "" {
			text += "\n"
		}
		text += failure
	}
	if text == "" {
		text = "(no output)"
	}
	return text
}

func errorResponse(id json.RawMessage, code int, msg string) *response {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	return &response{JSONRPC: "2.0", ID: id, Error: &rpcError{Code: code, Message: msg}}
}
