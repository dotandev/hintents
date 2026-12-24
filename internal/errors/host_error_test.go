// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package errors

import "testing"

func TestHostErrorStableCode(t *testing.T) {
	name := "ExceededLimit"
	cases := []struct {
		name string
		err  *HostError
		want string
	}{
		{"contract", &HostError{Type: "Contract", Code: 9}, "Contract#9"},
		{"budget", &HostError{Type: "Budget", Code: 5, CodeName: &name}, "Budget.ExceededLimit"},
		{"nil", nil, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.err.StableCode(); got != tc.want {
				t.Fatalf("StableCode() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestHostErrorClassify(t *testing.T) {
	invalidAction := "InvalidAction"
	invalidInput := "InvalidInput"
	cases := []struct {
		name string
		err  *HostError
		want ErstErrorCode
	}{
		{"contract", &HostError{Type: "Contract", Code: 9}, CodeSimExecFailed},
		{"budget", &HostError{Type: "Budget", Code: 5, CodeName: stringPtr("ExceededLimit")}, CodeSimExecFailed},
		{"auth", &HostError{Type: "Auth", Code: 6, CodeName: &invalidAction}, CodeSimExecFailed},
		{"wasm trap", &HostError{Type: "WasmVm", Code: 6, CodeName: &invalidAction}, CodeSimCrash},
		{"wasm invalid input", &HostError{Type: "WasmVm", Code: 2, CodeName: &invalidInput}, CodeValidationFailed},
		{"context invalid input", &HostError{Type: "Context", Code: 2, CodeName: &invalidInput}, CodeValidationFailed},
		{"context other", &HostError{Type: "Context", Code: 7, CodeName: stringPtr("InternalError")}, CodeSimExecFailed},
		{"nil", nil, CodeUnknown},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.err.Classify(); got != tc.want {
				t.Fatalf("Classify() = %q, want %q", got, tc.want)
			}
		})
	}
}

func stringPtr(s string) *string { return &s }
