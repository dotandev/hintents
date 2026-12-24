// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"encoding/json"
	"testing"

	"github.com/dotandev/hintents/internal/errors"
)

func TestSimulationResponseDecodesStructuredHostError(t *testing.T) {
	payload := `{
		"status": "error",
		"error": "{\"error_type\":\"HostError\",\"message\":\"Error(Contract, #9)\"}",
		"error_code": "Contract#9",
		"host_error": {
			"type": "Contract",
			"code": 9,
			"code_name": null,
			"contract_id": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
		}
	}`

	var resp SimulationResponse
	if err := json.Unmarshal([]byte(payload), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp.HostError == nil {
		t.Fatal("host_error block was not decoded")
	}
	if resp.HostError.Type != "Contract" {
		t.Errorf("type = %q, want Contract", resp.HostError.Type)
	}
	if resp.HostError.Code != 9 {
		t.Errorf("code = %d, want 9", resp.HostError.Code)
	}
	if resp.HostError.CodeName != nil {
		t.Errorf("code_name = %q, want nil", *resp.HostError.CodeName)
	}
	if resp.HostError.ContractID == "" {
		t.Error("contract_id was not decoded")
	}
	if resp.ErrorCode != resp.HostError.StableCode() {
		t.Errorf("error_code = %q, want %q", resp.ErrorCode, resp.HostError.StableCode())
	}
}

func TestClassifySimulatorErrorUsesStructuredHostError(t *testing.T) {
	invalidAction := "InvalidAction"
	exceeded := "ExceededLimit"

	tests := []struct {
		name    string
		code    string
		message string
		hostErr *errors.HostError
		want    errors.ErstErrorCode
	}{
		{
			name:    "contract error ignores misleading text",
			code:    "Contract#9",
			message: `{"error_type":"HostError","message":"Error(Contract, #9) unreachable"}`,
			hostErr: &errors.HostError{Type: "Contract", Code: 9},
			want:    errors.CodeSimExecFailed,
		},
		{
			name:    "budget error",
			code:    "Budget.ExceededLimit",
			message: `{"error_type":"HostError","message":"Error(Budget, ExceededLimit)"}`,
			hostErr: &errors.HostError{Type: "Budget", Code: 5, CodeName: &exceeded},
			want:    errors.CodeSimExecFailed,
		},
		{
			name:    "auth error",
			code:    "Auth.InvalidAction",
			message: `{"error_type":"HostError","message":"Error(Auth, InvalidAction) wasm trap"}`,
			hostErr: &errors.HostError{Type: "Auth", Code: 6, CodeName: &invalidAction},
			want:    errors.CodeSimExecFailed,
		},
		{
			name:    "without structured block falls back to message",
			code:    "",
			message: "Wasm Trap: unreachable",
			hostErr: nil,
			want:    errors.CodeSimCrash,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := classifySimulatorError(tc.code, tc.message, tc.hostErr)
			if got.Code != tc.want {
				t.Fatalf("code = %s, want %s", got.Code, tc.want)
			}
		})
	}
}
