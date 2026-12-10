// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"strings"
	"testing"

	"github.com/dotandev/hintents/internal/errors"
)

func TestContractProtocolTooNew(t *testing.T) {
	cases := []struct {
		name   string
		msg    string
		want   uint32
		wantOK bool
	}{
		{"with protocol", `[Diagnostic Event] topics:[error, Error(WasmVm, InvalidInput)], data:["contract protocol number is newer than host", 31]`, 31, true},
		{"json escaped", `data:[\"contract protocol number is newer than host\", 32]`, 32, true},
		{"without protocol", `contract protocol number is newer than host`, 0, true},
		{"unrelated", `Error(Auth, InvalidAction)`, 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := contractProtocolTooNew(tc.msg)
			if got != tc.want || ok != tc.wantOK {
				t.Fatalf("contractProtocolTooNew() = (%d, %v), want (%d, %v)", got, ok, tc.want, tc.wantOK)
			}
		})
	}
}

func TestClassifySimulatorErrorExplainsHostUpgrade(t *testing.T) {
	err := classifySimulatorError("", `HostError: Error(WasmVm, InvalidInput) data:["contract protocol number is newer than host", 31]`)
	if err.Code != errors.CodeSimProtoUnsup {
		t.Fatalf("code = %s, want %s", err.Code, errors.CodeSimProtoUnsup)
	}
	for _, want := range []string{"Soroban protocol 31", "erst-sim", "upgrade"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q does not mention %q", err.Error(), want)
		}
	}

	other := classifySimulatorError("", "Error(Auth, InvalidAction)")
	if other.Code == errors.CodeSimProtoUnsup {
		t.Fatalf("unrelated error classified as protocol unsupported")
	}
}
