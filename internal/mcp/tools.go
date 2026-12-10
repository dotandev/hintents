// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package mcp

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"
)

// Tool is an MCP tool backed by an erst subcommand.
type Tool struct {
	Name        string          `json:"name"`
	Title       string          `json:"title,omitempty"`
	Description string          `json:"description"`
	InputSchema map[string]any  `json:"inputSchema"`
	Annotations ToolAnnotations `json:"annotations"`

	// Build validates the call arguments and returns the erst argv to run.
	Build func(args map[string]any) ([]string, error) `json:"-"`
}

// ToolAnnotations are behavioural hints for clients.
type ToolAnnotations struct {
	Title           string `json:"title,omitempty"`
	ReadOnlyHint    bool   `json:"readOnlyHint"`
	DestructiveHint bool   `json:"destructiveHint"`
	IdempotentHint  bool   `json:"idempotentHint"`
	OpenWorldHint   bool   `json:"openWorldHint"`
}

var (
	txHashPattern = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)
	networks      = []string{"testnet", "mainnet", "futurenet"}
)

// Instructions is sent to clients at initialization to orient the model.
const Instructions = `erst is a debugger for Stellar Soroban smart contracts.

Start with explain_transaction for a plain-English root cause of a failed
transaction, then use debug_transaction for the full replay, trace and error
suggestions, or debug_auth when the failure is an authorization or
signature-threshold problem. decode_xdr turns base64 XDR into JSON, and
inspect_contract_abi shows a contract's functions from its WASM, and
verify_audit_log checks a signed audit log, including its post-quantum
signature.

Transaction hashes are 64 hex characters. When network is omitted erst
auto-detects it where it can; pass it explicitly when you know it. RPC
credentials are read from the environment (ERST_RPC_TOKEN) and are never
passed as tool arguments.`

// DefaultTools returns erst's MCP tool set.
func DefaultTools() []Tool {
	networkProp := map[string]any{
		"type":        "string",
		"enum":        networks,
		"description": "Stellar network. Omit to let erst auto-detect.",
	}
	rpcURLProp := map[string]any{
		"type":        "string",
		"description": "Custom Soroban RPC endpoint (http or https URL). Optional.",
	}
	hashProp := map[string]any{
		"type":        "string",
		"pattern":     "^[0-9a-fA-F]{64}$",
		"description": "Transaction hash (64 hex characters).",
	}
	network := ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true, OpenWorldHint: true}
	local := ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true}

	return []Tool{
		{
			Name:        "explain_transaction",
			Title:       "Explain a failed transaction",
			Description: "Replay a Stellar transaction and summarize, in plain English, why it failed. The fastest first step for any failed Soroban transaction.",
			InputSchema: objectSchema(map[string]any{
				"hash":    hashProp,
				"network": networkProp,
				"rpc_url": rpcURLProp,
			}, "hash"),
			Annotations: network,
			Build: func(a map[string]any) ([]string, error) {
				return withNetwork([]string{"explain"}, a, true)
			},
		},
		{
			Name:        "debug_transaction",
			Title:       "Debug a transaction",
			Description: "Fetch a transaction and its ledger state, re-execute it in erst's local Soroban simulator, and report the decoded execution trace, diagnostic events, budget usage and suggested fixes.",
			InputSchema: objectSchema(map[string]any{
				"hash":    hashProp,
				"network": networkProp,
				"rpc_url": rpcURLProp,
				"verbose": map[string]any{
					"type":        "boolean",
					"description": "Include verbose diagnostic output.",
				},
			}, "hash"),
			Annotations: network,
			Build: func(a map[string]any) ([]string, error) {
				argv, err := withNetwork([]string{"debug"}, a, true)
				if err != nil {
					return nil, err
				}
				verbose, err := optionalBool(a, "verbose")
				if err != nil {
					return nil, err
				}
				if verbose {
					argv = append(argv, "--verbose")
				}
				return argv, nil
			},
		},
		{
			Name:        "debug_auth",
			Title:       "Debug authorization",
			Description: "Analyze the authorization and multi-signature threshold logic of a transaction: which signers were required, which signed, and what is missing. Returns JSON.",
			InputSchema: objectSchema(map[string]any{
				"hash":    hashProp,
				"network": networkProp,
				"rpc_url": rpcURLProp,
				"detailed": map[string]any{
					"type":        "boolean",
					"description": "Include detailed analysis and missing signatures.",
				},
			}, "hash"),
			Annotations: network,
			Build: func(a map[string]any) ([]string, error) {
				argv, err := withNetwork([]string{"auth-debug"}, a, true)
				if err != nil {
					return nil, err
				}
				argv = append(argv, "--json")
				detailed, err := optionalBool(a, "detailed")
				if err != nil {
					return nil, err
				}
				if detailed {
					argv = append(argv, "--detailed")
				}
				return argv, nil
			},
		},
		{
			Name:        "decode_xdr",
			Title:       "Decode XDR",
			Description: "Decode base64-encoded Stellar XDR (a ledger entry or a diagnostic event) into JSON.",
			InputSchema: objectSchema(map[string]any{
				"data": map[string]any{
					"type":        "string",
					"description": "Base64-encoded XDR.",
				},
				"type": map[string]any{
					"type":        "string",
					"enum":        []string{"ledger-entry", "diagnostic-event"},
					"description": "XDR type. Defaults to ledger-entry.",
				},
			}, "data"),
			Annotations: local,
			Build: func(a map[string]any) ([]string, error) {
				data, err := requiredString(a, "data")
				if err != nil {
					return nil, err
				}
				data = strings.TrimSpace(data)
				if _, err := base64.StdEncoding.DecodeString(data); err != nil {
					return nil, fmt.Errorf("data is not valid base64: %w", err)
				}
				xdrType, err := optionalEnum(a, "type", []string{"ledger-entry", "diagnostic-event"})
				if err != nil {
					return nil, err
				}
				if xdrType == "" {
					xdrType = "ledger-entry"
				}
				return []string{"xdr", "--format", "json", "--type", xdrType, "--data", data}, nil
			},
		},
		{
			Name:        "inspect_contract_abi",
			Title:       "Inspect contract ABI",
			Description: "Read a compiled Soroban contract (.wasm) from the local filesystem and return its functions, types and events as JSON.",
			InputSchema: objectSchema(map[string]any{
				"wasm_path": map[string]any{
					"type":        "string",
					"description": "Absolute path to the contract's .wasm file.",
				},
			}, "wasm_path"),
			Annotations: local,
			Build: func(a map[string]any) ([]string, error) {
				path, err := existingFile(a, "wasm_path")
				if err != nil {
					return nil, err
				}
				return []string{"abi", "--format", "json", "--", path}, nil
			},
		},
		{
			Name:        "estimate_cost",
			Title:       "Estimate transaction cost",
			Description: "Dry-run an unsubmitted transaction envelope (a file containing base64 XDR) against the network and estimate its Soroban resource cost and fee before you submit it.",
			InputSchema: objectSchema(map[string]any{
				"envelope_path": map[string]any{
					"type":        "string",
					"description": "Path to a file containing the base64 transaction envelope XDR.",
				},
				"network": networkProp,
				"rpc_url": rpcURLProp,
			}, "envelope_path"),
			Annotations: network,
			Build: func(a map[string]any) ([]string, error) {
				path, err := existingFile(a, "envelope_path")
				if err != nil {
					return nil, err
				}
				argv, err := withNetwork([]string{"dry-run"}, a, false)
				if err != nil {
					return nil, err
				}
				return append(argv, "--", path), nil
			},
		},
		{
			Name:        "verify_audit_log",
			Title:       "Verify a signed audit log",
			Description: "Check the trace hash and every signature on an audit log signed with 'erst audit:sign': Ed25519 always, and the ML-DSA-65 post-quantum co-signature when present. Set require_pq to reject logs that are not quantum-resistant.",
			InputSchema: objectSchema(map[string]any{
				"log_path": map[string]any{
					"type":        "string",
					"description": "Path to the signed audit log JSON file.",
				},
				"require_pq": map[string]any{
					"type":        "boolean",
					"description": "Fail unless the log carries a valid ML-DSA-65 signature.",
				},
			}, "log_path"),
			Annotations: local,
			Build: func(a map[string]any) ([]string, error) {
				path, err := existingFile(a, "log_path")
				if err != nil {
					return nil, err
				}
				requirePQ, err := optionalBool(a, "require_pq")
				if err != nil {
					return nil, err
				}
				argv := []string{"audit:verify"}
				if requirePQ {
					argv = append(argv, "--require-pq")
				}
				return append(argv, "--", path), nil
			},
		},
		{
			Name:        "doctor",
			Title:       "Check erst installation",
			Description: "Diagnose the local erst installation: simulator binary, toolchain, configuration and network reachability. Run this when other tools fail unexpectedly.",
			InputSchema: objectSchema(map[string]any{}),
			Annotations: ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true, OpenWorldHint: true},
			Build: func(map[string]any) ([]string, error) {
				return []string{"doctor"}, nil
			},
		},
		{
			Name:        "version",
			Title:       "erst version",
			Description: "Report the installed erst version and build information as JSON.",
			InputSchema: objectSchema(map[string]any{}),
			Annotations: local,
			Build: func(map[string]any) ([]string, error) {
				return []string{"version", "--json"}, nil
			},
		},
	}
}

func objectSchema(props map[string]any, required ...string) map[string]any {
	s := map[string]any{
		"type":                 "object",
		"properties":           props,
		"additionalProperties": false,
	}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

// withNetwork appends the hash (when wantHash), --network and --rpc-url
// arguments shared by the network-backed tools.
func withNetwork(argv []string, a map[string]any, wantHash bool) ([]string, error) {
	if wantHash {
		hash, err := requiredString(a, "hash")
		if err != nil {
			return nil, err
		}
		hash = strings.TrimSpace(hash)
		if !txHashPattern.MatchString(hash) {
			return nil, fmt.Errorf("hash must be 64 hex characters, got %q", hash)
		}
		argv = append(argv, strings.ToLower(hash))
	}

	network, err := optionalEnum(a, "network", networks)
	if err != nil {
		return nil, err
	}
	if network != "" {
		argv = append(argv, "--network", network)
	}

	rpcURL, err := optionalString(a, "rpc_url")
	if err != nil {
		return nil, err
	}
	if rpcURL != "" {
		u, err := url.Parse(rpcURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return nil, fmt.Errorf("rpc_url must be an http or https URL")
		}
		if u.User != nil {
			return nil, fmt.Errorf("rpc_url must not embed credentials; set ERST_RPC_TOKEN instead")
		}
		argv = append(argv, "--rpc-url", u.String())
	}
	return argv, nil
}

func requiredString(a map[string]any, key string) (string, error) {
	s, err := optionalString(a, key)
	if err != nil {
		return "", err
	}
	if s == "" {
		return "", fmt.Errorf("%s is required", key)
	}
	return s, nil
}

func optionalString(a map[string]any, key string) (string, error) {
	v, ok := a[key]
	if !ok || v == nil {
		return "", nil
	}
	s, ok := v.(string)
	if !ok {
		return "", fmt.Errorf("%s must be a string", key)
	}
	return s, nil
}

func optionalBool(a map[string]any, key string) (bool, error) {
	v, ok := a[key]
	if !ok || v == nil {
		return false, nil
	}
	b, ok := v.(bool)
	if !ok {
		return false, fmt.Errorf("%s must be a boolean", key)
	}
	return b, nil
}

func optionalEnum(a map[string]any, key string, allowed []string) (string, error) {
	s, err := optionalString(a, key)
	if err != nil || s == "" {
		return "", err
	}
	for _, v := range allowed {
		if s == v {
			return s, nil
		}
	}
	return "", fmt.Errorf("%s must be one of %s", key, strings.Join(allowed, ", "))
}

func existingFile(a map[string]any, key string) (string, error) {
	path, err := requiredString(a, key)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("%s: %w", key, err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("%s is a directory, expected a file", key)
	}
	return path, nil
}
