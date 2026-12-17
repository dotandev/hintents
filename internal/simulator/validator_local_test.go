// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"encoding/base64"
	"testing"
)

func TestValidator_LocalCallNeedsNoResultMeta(t *testing.T) {
	envelope := base64.StdEncoding.EncodeToString([]byte("envelope"))
	path := "/tmp/contract.wasm"

	local := &SimulationRequest{EnvelopeXdr: envelope, WasmPath: &path}
	if err := NewValidator(false).ValidateRequest(local); err != nil {
		t.Fatalf("local call rejected: %v", err)
	}

	replay := &SimulationRequest{EnvelopeXdr: envelope}
	if err := NewValidator(false).ValidateRequest(replay); err == nil {
		t.Fatal("a replay without result meta must still be rejected")
	}
}
