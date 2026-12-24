// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package errors

import "fmt"

// HostError mirrors the simulator's structured `host_error` block (see
// simulator/src/types.rs). It is built from `HostError.error` in Rust so
// callers never have to parse the `Debug` text to learn what failed.
type HostError struct {
	// Type is the ScErrorType name: Contract, WasmVm, Context, Storage,
	// Object, Crypto, Events, Budget, Value or Auth.
	Type string `json:"type"`
	// Code is the contract error number for Contract errors, or the numeric
	// ScErrorCode otherwise.
	Code uint32 `json:"code"`
	// CodeName is the ScErrorCode name (e.g. "ExceededLimit") for
	// non-contract errors, and nil for contract errors.
	CodeName *string `json:"code_name"`
	// ContractID is the contract that raised the error, when known.
	ContractID string `json:"contract_id,omitempty"`
}

// StableCode returns the simulator's stable `error_code` string:
// "Contract#9" for contract errors, "Budget.ExceededLimit" when the code
// has a name.
func (h *HostError) StableCode() string {
	if h == nil {
		return ""
	}
	if name := h.ErrorCodeName(); name != "" {
		return fmt.Sprintf("%s.%s", h.Type, name)
	}
	return fmt.Sprintf("%s#%d", h.Type, h.Code)
}

// ErrorCodeName returns the ScErrorCode name, or "" for contract errors.
func (h *HostError) ErrorCodeName() string {
	if h == nil || h.CodeName == nil {
		return ""
	}
	return *h.CodeName
}

// Classify maps the structured host error onto the unified ErstErrorCode.
// Classification is driven by the host's own error type/code so misleading
// words inside a contract's panic message cannot change the result.
func (h *HostError) Classify() ErstErrorCode {
	if h == nil {
		return CodeUnknown
	}
	name := h.ErrorCodeName()
	switch h.Type {
	case "WasmVm":
		if name == "InvalidInput" {
			return CodeValidationFailed
		}
		return CodeSimCrash
	case "Context":
		if name == "InvalidInput" {
			return CodeValidationFailed
		}
		return CodeSimExecFailed
	default:
		return CodeSimExecFailed
	}
}
