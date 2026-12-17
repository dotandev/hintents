// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

const testHash = "5c0a1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab"

type fakeRunner struct {
	mu    sync.Mutex
	calls [][]string
	out   Output
	err   error
}

func (f *fakeRunner) Run(_ context.Context, args []string) (Output, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, args)
	return f.out, f.err
}

func newTestServer(r Runner) *Server {
	return NewServer(Info{Name: "erst", Version: "test"}, Instructions, r, DefaultTools())
}

// roundTrip sends each line to the server and returns the decoded responses
// keyed by request id.
func roundTrip(t *testing.T, s *Server, lines ...string) map[string]map[string]any {
	t.Helper()
	var out bytes.Buffer
	in := strings.NewReader(strings.Join(lines, "\n") + "\n")
	if err := s.Serve(context.Background(), in, &out); err != nil {
		t.Fatalf("Serve: %v", err)
	}
	got := map[string]map[string]any{}
	for _, line := range strings.Split(strings.TrimSpace(out.String()), "\n") {
		if line == "" {
			continue
		}
		var msg map[string]any
		if err := json.Unmarshal([]byte(line), &msg); err != nil {
			t.Fatalf("bad response %q: %v", line, err)
		}
		idJSON, _ := json.Marshal(msg["id"])
		got[string(idJSON)] = msg
	}
	return got
}

func TestInitializeNegotiatesVersion(t *testing.T) {
	s := newTestServer(&fakeRunner{})
	got := roundTrip(t, s,
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"1999-01-01"}}`,
	)

	r1 := got["1"]["result"].(map[string]any)
	if r1["protocolVersion"] != "2024-11-05" {
		t.Errorf("supported version not echoed: %v", r1["protocolVersion"])
	}
	if _, ok := r1["capabilities"].(map[string]any)["tools"]; !ok {
		t.Error("tools capability missing")
	}
	if r1["serverInfo"].(map[string]any)["name"] != "erst" {
		t.Error("serverInfo.name wrong")
	}
	if r1["instructions"] == "" {
		t.Error("instructions missing")
	}

	r2 := got["2"]["result"].(map[string]any)
	if r2["protocolVersion"] != LatestProtocolVersion {
		t.Errorf("unsupported version should fall back to latest, got %v", r2["protocolVersion"])
	}
}

func TestNotificationsGetNoResponse(t *testing.T) {
	s := newTestServer(&fakeRunner{})
	got := roundTrip(t, s,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","method":"some/unknown"}`,
		`{"jsonrpc":"2.0","id":"p","method":"ping"}`,
	)
	if len(got) != 1 {
		t.Fatalf("expected only the ping response, got %v", got)
	}
	if _, ok := got[`"p"`]["result"]; !ok {
		t.Error("ping returned no result")
	}
}

func TestProtocolErrors(t *testing.T) {
	s := newTestServer(&fakeRunner{})
	got := roundTrip(t, s,
		`not json`,
		`{"jsonrpc":"2.0","id":7,"method":"nope"}`,
		`{"jsonrpc":"1.0","id":8,"method":"ping"}`,
		`{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"no_such_tool"}}`,
	)
	cases := map[string]float64{"null": codeParseError, "7": codeMethodNotFound, "8": codeInvalidRequest, "9": codeInvalidParams}
	for id, code := range cases {
		e, ok := got[id]["error"].(map[string]any)
		if !ok {
			t.Errorf("id %s: expected error, got %v", id, got[id])
			continue
		}
		if e["code"].(float64) != code {
			t.Errorf("id %s: code %v, want %v", id, e["code"], code)
		}
	}
}

func TestToolsListIsWellFormed(t *testing.T) {
	s := newTestServer(&fakeRunner{})
	got := roundTrip(t, s, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	tools := got["1"]["result"].(map[string]any)["tools"].([]any)
	if len(tools) != len(DefaultTools()) {
		t.Fatalf("got %d tools, want %d", len(tools), len(DefaultTools()))
	}
	seen := map[string]bool{}
	for _, raw := range tools {
		tool := raw.(map[string]any)
		name := tool["name"].(string)
		if seen[name] {
			t.Errorf("duplicate tool %s", name)
		}
		seen[name] = true
		if tool["description"] == "" {
			t.Errorf("%s: empty description", name)
		}
		schema := tool["inputSchema"].(map[string]any)
		if schema["type"] != "object" {
			t.Errorf("%s: inputSchema.type = %v", name, schema["type"])
		}
		if _, leaked := tool["Build"]; leaked {
			t.Errorf("%s: Build leaked into JSON", name)
		}
	}
}

func TestToolCallBuildsArgv(t *testing.T) {
	dir := t.TempDir()
	wasm := filepath.Join(dir, "c.wasm")
	env := filepath.Join(dir, "tx.xdr")
	for _, p := range []string{wasm, env} {
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	cases := []struct {
		name string
		args map[string]any
		want []string
	}{
		{"explain_transaction", map[string]any{"hash": strings.ToUpper(testHash)}, []string{"explain", testHash}},
		{"explain_transaction", map[string]any{"hash": testHash, "network": "testnet", "rpc_url": "https://rpc.example.org/soroban"},
			[]string{"explain", testHash, "--network", "testnet", "--rpc-url", "https://rpc.example.org/soroban"}},
		{"debug_transaction", map[string]any{"hash": testHash, "verbose": true}, []string{"debug", testHash, "--verbose"}},
		{"debug_auth", map[string]any{"hash": testHash, "network": "mainnet", "detailed": true},
			[]string{"auth-debug", testHash, "--network", "mainnet", "--json", "--detailed"}},
		{"decode_xdr", map[string]any{"data": "AAAA"}, []string{"xdr", "--format", "json", "--type", "ledger-entry", "--data", "AAAA"}},
		{"decode_xdr", map[string]any{"data": "AAAA", "type": "diagnostic-event"}, []string{"xdr", "--format", "json", "--type", "diagnostic-event", "--data", "AAAA"}},
		{"inspect_contract_abi", map[string]any{"wasm_path": wasm}, []string{"abi", "--format", "json", "--", wasm}},
		{"estimate_cost", map[string]any{"envelope_path": env, "network": "testnet"}, []string{"dry-run", "--network", "testnet", "--", env}},
		{"verify_audit_log", map[string]any{"log_path": env}, []string{"audit:verify", "--", env}},
		{"verify_audit_log", map[string]any{"log_path": env, "require_pq": true}, []string{"audit:verify", "--require-pq", "--", env}},
		{"doctor", nil, []string{"doctor"}},
		{"version", nil, []string{"version", "--json"}},
	}

	tools := map[string]Tool{}
	for _, tool := range DefaultTools() {
		tools[tool.Name] = tool
	}
	for _, c := range cases {
		got, err := tools[c.name].Build(c.args)
		if err != nil {
			t.Errorf("%s %v: %v", c.name, c.args, err)
			continue
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s %v:\n got  %q\n want %q", c.name, c.args, got, c.want)
		}
	}
}

func TestToolCallRejectsBadArguments(t *testing.T) {
	logFile := filepath.Join(t.TempDir(), "signed.json")
	if err := os.WriteFile(logFile, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name string
		args map[string]any
	}{
		{"explain_transaction", map[string]any{}},
		{"explain_transaction", map[string]any{"hash": "--help"}},
		{"explain_transaction", map[string]any{"hash": testHash[:63]}},
		{"explain_transaction", map[string]any{"hash": testHash, "network": "devnet"}},
		{"explain_transaction", map[string]any{"hash": testHash, "rpc_url": "file:///etc/passwd"}},
		{"explain_transaction", map[string]any{"hash": testHash, "rpc_url": "https://user:pw@rpc.example.org"}},
		{"debug_transaction", map[string]any{"hash": testHash, "verbose": "yes"}},
		{"decode_xdr", map[string]any{"data": "--format=table"}},
		{"decode_xdr", map[string]any{"data": "AAAA", "type": "envelope"}},
		{"inspect_contract_abi", map[string]any{"wasm_path": "/definitely/not/here.wasm"}},
		{"inspect_contract_abi", map[string]any{"wasm_path": os.TempDir()}},
		{"inspect_contract_abi", map[string]any{"wasm_path": 42}},
		{"verify_audit_log", map[string]any{"log_path": "/definitely/not/here.json"}},
		{"verify_audit_log", map[string]any{"log_path": logFile, "require_pq": "yes"}},
	}
	for _, c := range cases {
		runner := &fakeRunner{}
		s := newTestServer(runner)
		params, _ := json.Marshal(map[string]any{"name": c.name, "arguments": c.args})
		got := roundTrip(t, s, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":`+string(params)+`}`)
		res, ok := got["1"]["result"].(map[string]any)
		if !ok || res["isError"] != true {
			t.Errorf("%s %v: expected tool error, got %v", c.name, c.args, got["1"])
		}
		if len(runner.calls) != 0 {
			t.Errorf("%s %v: runner should not run on invalid input, ran %v", c.name, c.args, runner.calls)
		}
	}
}

func TestToolCallReportsResultsAndFailures(t *testing.T) {
	ok := &fakeRunner{out: Output{Stdout: "root cause: insufficient balance"}}
	got := roundTrip(t, newTestServer(ok),
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"explain_transaction","arguments":{"hash":"`+testHash+`"}}}`)
	res := got["1"]["result"].(map[string]any)
	if res["isError"] == true {
		t.Fatalf("unexpected error result: %v", res)
	}
	text := res["content"].([]any)[0].(map[string]any)["text"].(string)
	if text != "root cause: insufficient balance" {
		t.Errorf("text = %q", text)
	}

	fail := &fakeRunner{out: Output{Stderr: "rpc unreachable"}, err: &ExitError{Code: 1}}
	got = roundTrip(t, newTestServer(fail),
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"doctor"}}`)
	res = got["1"]["result"].(map[string]any)
	if res["isError"] != true {
		t.Fatalf("expected isError for non-zero exit: %v", res)
	}
	text = res["content"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, "rpc unreachable") || !strings.Contains(text, "status 1") {
		t.Errorf("failure text missing detail: %q", text)
	}
}

func TestCappedBufferTruncates(t *testing.T) {
	b := &cappedBuffer{limit: 4}
	_, _ = b.Write([]byte("abc"))
	_, _ = b.Write([]byte("defg"))
	if got := b.String(); !strings.HasPrefix(got, "abcd") || !strings.Contains(got, "truncated 3 bytes") {
		t.Errorf("String() = %q", got)
	}
}

func TestExecRunnerReportsExitCode(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("sh not available")
	}
	r := &ExecRunner{Binary: sh}
	out, err := r.Run(context.Background(), []string{"-c", "echo hi; echo oops >&2; exit 3"})
	var exitErr *ExitError
	if err == nil || !errors.As(err, &exitErr) || exitErr.Code != 3 {
		t.Fatalf("err = %v, want exit 3", err)
	}
	if strings.TrimSpace(out.Stdout) != "hi" || strings.TrimSpace(out.Stderr) != "oops" {
		t.Errorf("out = %+v", out)
	}
}
