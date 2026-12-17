// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"testing"

	"github.com/stellar/go-stellar-sdk/xdr"
)

func configEntry(t *testing.T, cs xdr.ConfigSettingEntry) (string, string) {
	t.Helper()
	key := xdr.LedgerKey{
		Type:          xdr.LedgerEntryTypeConfigSetting,
		ConfigSetting: &xdr.LedgerKeyConfigSetting{ConfigSettingId: cs.ConfigSettingId},
	}
	entry := xdr.LedgerEntry{
		Data: xdr.LedgerEntryData{Type: xdr.LedgerEntryTypeConfigSetting, ConfigSetting: &cs},
	}
	k, err := EncodeLedgerKey(key)
	if err != nil {
		t.Fatal(err)
	}
	v, err := EncodeLedgerEntry(entry)
	if err != nil {
		t.Fatal(err)
	}
	return k, v
}

func sampleFeeEntries(t *testing.T) map[string]string {
	t.Helper()
	compute := xdr.ConfigSettingContractComputeV0{FeeRatePerInstructionsIncrement: 25}
	ledgerCost := xdr.ConfigSettingContractLedgerCostV0{
		FeeDiskReadLedgerEntry:          6250,
		FeeWriteLedgerEntry:             10000,
		FeeDiskRead1Kb:                  1786,
		SorobanStateTargetSizeBytes:     1000,
		RentFee1KbSorobanStateSizeLow:   1000,
		RentFee1KbSorobanStateSizeHigh:  10000,
		SorobanStateRentFeeGrowthFactor: 2,
	}
	ledgerCostExt := xdr.ConfigSettingContractLedgerCostExtV0{FeeWrite1Kb: 3500}
	historical := xdr.ConfigSettingContractHistoricalDataV0{FeeHistorical1Kb: 16235}
	events := xdr.ConfigSettingContractEventsV0{FeeContractEvents1Kb: 10000}
	bandwidth := xdr.ConfigSettingContractBandwidthV0{FeeTxSize1Kb: 1624}
	archival := xdr.StateArchivalSettings{PersistentRentRateDenominator: 1215, TempRentRateDenominator: 2430}
	window := []xdr.Uint64{400, 600}

	settings := []xdr.ConfigSettingEntry{
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractComputeV0, ContractCompute: &compute},
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractLedgerCostV0, ContractLedgerCost: &ledgerCost},
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractLedgerCostExtV0, ContractLedgerCostExt: &ledgerCostExt},
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractHistoricalDataV0, ContractHistoricalData: &historical},
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractEventsV0, ContractEvents: &events},
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractBandwidthV0, ContractBandwidth: &bandwidth},
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingStateArchival, StateArchivalSettings: &archival},
		{ConfigSettingId: xdr.ConfigSettingIdConfigSettingLiveSorobanStateSizeWindow, LiveSorobanStateSizeWindow: &window},
	}
	out := map[string]string{}
	for _, cs := range settings {
		k, v := configEntry(t, cs)
		out[k] = v
	}
	return out
}

func TestFeeConfigSettingKeys(t *testing.T) {
	keys, err := FeeConfigSettingKeys()
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != len(FeeConfigSettingIDs) {
		t.Fatalf("expected %d keys, got %d", len(FeeConfigSettingIDs), len(keys))
	}
	for i, k := range keys {
		var key xdr.LedgerKey
		if err := xdr.SafeUnmarshalBase64(k, &key); err != nil {
			t.Fatal(err)
		}
		if key.ConfigSetting == nil || key.ConfigSetting.ConfigSettingId != FeeConfigSettingIDs[i] {
			t.Fatalf("key %d does not match %s", i, FeeConfigSettingIDs[i])
		}
	}
}

func TestParseSorobanFeeSettings(t *testing.T) {
	s, err := ParseSorobanFeeSettings(sampleFeeEntries(t))
	if err != nil {
		t.Fatal(err)
	}
	want := FeeConfiguration{
		FeePerInstructionIncrement: 25,
		FeePerDiskReadEntry:        6250,
		FeePerWriteEntry:           10000,
		FeePerDiskRead1KB:          1786,
		FeePerWrite1KB:             3500,
		FeePerHistorical1KB:        16235,
		FeePerContractEvent1KB:     10000,
		FeePerTransactionSize1KB:   1624,
	}
	if s.Fee != want {
		t.Fatalf("fee config = %+v, want %+v", s.Fee, want)
	}
	if s.SorobanStateSizeBytes != 500 {
		t.Fatalf("state size = %d, want 500", s.SorobanStateSizeBytes)
	}
	// ceil(9000 * 500 / 1000) + 1000
	wantRent := RentFeeConfiguration{
		FeePerWrite1KB:                3500,
		FeePerRent1KB:                 5500,
		FeePerWriteEntry:              10000,
		PersistentRentRateDenominator: 1215,
		TemporaryRentRateDenominator:  2430,
	}
	if s.Rent != wantRent {
		t.Fatalf("rent config = %+v, want %+v", s.Rent, wantRent)
	}
}

func TestParseSorobanFeeSettingsMissing(t *testing.T) {
	entries := sampleFeeEntries(t)
	k, _ := configEntry(t, xdr.ConfigSettingEntry{
		ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractEventsV0,
		ContractEvents:  &xdr.ConfigSettingContractEventsV0{},
	})
	delete(entries, k)
	if _, err := ParseSorobanFeeSettings(entries); err == nil {
		t.Fatal("expected error for missing events config setting")
	}
}

func TestComputeRentWriteFeePer1KB(t *testing.T) {
	cfg := RentWriteFeeConfiguration{
		StateTargetSizeBytes:         1000,
		RentFee1KBStateSizeLow:       1000,
		RentFee1KBStateSizeHigh:      10000,
		StateSizeRentFeeGrowthFactor: 2,
	}
	cases := []struct {
		name string
		size int64
		cfg  RentWriteFeeConfiguration
		want int64
	}{
		{"empty state", 0, cfg, 1000},
		{"below target", 500, cfg, 5500},
		{"below target rounds up", 1, cfg, 1009},
		{"above target", 1500, cfg, 19000},
		{"floor applies", 0, RentWriteFeeConfiguration{StateTargetSizeBytes: 1000, RentFee1KBStateSizeLow: -17000, RentFee1KBStateSizeHigh: 10000}, MinimumRentWriteFeePer1KB},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ComputeRentWriteFeePer1KB(tc.size, tc.cfg); got != tc.want {
				t.Fatalf("got %d, want %d", got, tc.want)
			}
		})
	}
}
