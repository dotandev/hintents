// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/dotandev/hintents/internal/rpc"
)

func TestNewResourceFeeConfigNil(t *testing.T) {
	if NewResourceFeeConfig(nil, 1) != nil {
		t.Fatal("expected nil config for nil settings")
	}
}

func TestResourceFeeConfigJSON(t *testing.T) {
	cfg := NewResourceFeeConfig(&rpc.SorobanFeeSettings{
		Fee:  rpc.FeeConfiguration{FeePerInstructionIncrement: 25, FeePerTransactionSize1KB: 1624},
		Rent: rpc.RentFeeConfiguration{FeePerRent1KB: 5500, PersistentRentRateDenominator: 1215},
	}, 42)
	req := SimulationRequest{EnvelopeXdr: "AAAA", ResourceFeeConfig: cfg}
	b, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, want := range []string{
		`"resource_fee_config":{`,
		`"fee_configuration":{"fee_per_instruction_increment":25`,
		`"fee_per_transaction_size_1kb":1624`,
		`"rent_fee_configuration":{`,
		`"fee_per_rent_1kb":5500`,
		`"persistent_rent_rate_denominator":1215`,
		`"ledger_sequence":42`,
	} {
		if !strings.Contains(s, want) {
			t.Errorf("request JSON missing %s: %s", want, s)
		}
	}

	plain, _ := json.Marshal(SimulationRequest{EnvelopeXdr: "AAAA"})
	if strings.Contains(string(plain), "resource_fee_config") {
		t.Errorf("resource_fee_config should be omitted when nil: %s", plain)
	}
}

func TestResourceFeeReportDecoding(t *testing.T) {
	raw := `{
		"status": "error",
		"error": "insufficient_refundable_fee: declared resourceFee 20801 stroops, required 20802 stroops",
		"error_code": "insufficient_refundable_fee",
		"resource_fee": {
			"non_refundable": 20000,
			"refundable": {"rent": 500, "events": 302, "total": 802},
			"required": 20802,
			"declared": 20801,
			"sufficient": false,
			"resources": {"instructions": 1000000, "write_entries": 1, "transaction_size_bytes": 164, "contract_events_size_bytes": 31, "rent_changes": 1}
		}
	}`
	var resp SimulationResponse
	if err := json.Unmarshal([]byte(raw), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.ErrorCode != ErrCodeInsufficientRefundableFee {
		t.Fatalf("error code = %q", resp.ErrorCode)
	}
	fee := resp.ResourceFee
	if fee == nil || fee.Sufficient || fee.Required-fee.Declared != 1 {
		t.Fatalf("unexpected fee report: %+v", fee)
	}
	if fee.Refundable.Rent != 500 || fee.Refundable.Events != 302 || fee.Refundable.Total != 802 {
		t.Fatalf("unexpected refundable breakdown: %+v", fee.Refundable)
	}
	if fee.Resources.RentChanges != 1 || fee.Resources.TransactionSizeBytes != 164 {
		t.Fatalf("unexpected resources: %+v", fee.Resources)
	}
}

func TestBuilderWithResourceFeeConfig(t *testing.T) {
	cfg := &ResourceFeeConfig{LedgerSequence: 7}
	req, err := NewSimulationRequestBuilder().
		WithEnvelopeXDR("AAAA").
		WithResultMetaXDR("AAAA").
		WithResourceFeeConfig(cfg).
		Build()
	if err != nil {
		t.Fatal(err)
	}
	if req.ResourceFeeConfig != cfg {
		t.Fatal("resource fee config not propagated by builder")
	}
}
