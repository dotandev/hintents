// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"encoding/json"
	"testing"

	"github.com/dotandev/hintents/internal/simulator"
)

func TestFootprintReportDecodesFromSimulatorJSON(t *testing.T) {
	raw := `{
		"status": "success",
		"footprint_report": {
			"unused": [{
				"key": "AAAABg==",
				"key_type": "ContractData",
				"declared_access": "read_only",
				"contract_id": "CABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGCK3",
				"data_key": "Config",
				"durability": "persistent",
				"description": "contract data CABQ... [Config] (persistent)"
			}],
			"downgradable": [{
				"key": "AAAABw==",
				"key_type": "ContractCode",
				"declared_access": "read_write",
				"description": "contract code 66b5bd"
			}]
		}
	}`
	var resp simulator.SimulationResponse
	if err := json.Unmarshal([]byte(raw), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	r := resp.FootprintReport
	if r.IsEmpty() {
		t.Fatal("expected a non-empty footprint report")
	}
	if got := r.Unused[0].DataKey; got != "Config" {
		t.Errorf("unused data key = %q, want Config", got)
	}
	if got := r.Downgradable[0].DeclaredAccess; got != "read_write" {
		t.Errorf("downgradable access = %q, want read_write", got)
	}
}

func TestFootprintFindingsOrderAndEmptiness(t *testing.T) {
	if got := footprintFindings(nil); got != nil {
		t.Errorf("nil report gave findings: %+v", got)
	}
	if got := footprintFindings(&simulator.FootprintReport{}); got != nil {
		t.Errorf("empty report gave findings: %+v", got)
	}

	key := simulator.FootprintKey{Description: "contract data C... [Balance] (persistent)"}
	findings := footprintFindings(&simulator.FootprintReport{
		Unused:          []simulator.FootprintKey{key},
		Downgradable:    []simulator.FootprintKey{key, key},
		WriteToReadOnly: []simulator.FootprintKey{key},
	})
	if len(findings) != 3 {
		t.Fatalf("got %d findings, want 3", len(findings))
	}
	// The on-chain failure comes first.
	if findings[0].title != "Declared read-only but written" || findings[0].color != "red" {
		t.Errorf("first finding = %+v, want the write-to-read-only one", findings[0])
	}
	if len(findings[2].keys) != 2 {
		t.Errorf("downgradable keys = %d, want 2", len(findings[2].keys))
	}
}

func TestFormatFootprintKeyFallsBackToTypeAndKey(t *testing.T) {
	if got := formatFootprintKey(simulator.FootprintKey{Description: "account GABC"}); got != "account GABC" {
		t.Errorf("got %q", got)
	}
	if got := formatFootprintKey(simulator.FootprintKey{KeyType: "Account", Key: "AAAA"}); got != "Account AAAA" {
		t.Errorf("got %q", got)
	}
}
