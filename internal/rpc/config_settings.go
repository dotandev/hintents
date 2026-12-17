// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"context"
	"fmt"
	"math/big"

	"github.com/dotandev/hintents/internal/errors"
	"github.com/stellar/go-stellar-sdk/xdr"
)

// Constants mirrored from soroban_env_host::fees.
const (
	// MinimumRentWriteFeePer1KB is the floor applied to the computed rent
	// write fee per 1KB (soroban_env_host::fees::MINIMUM_RENT_WRITE_FEE_PER_1KB).
	MinimumRentWriteFeePer1KB int64 = 1000
)

// FeeConfigSettingIDs lists the network config settings needed to compute a
// Soroban transaction's resource fee.
var FeeConfigSettingIDs = []xdr.ConfigSettingId{
	xdr.ConfigSettingIdConfigSettingContractComputeV0,
	xdr.ConfigSettingIdConfigSettingContractLedgerCostV0,
	xdr.ConfigSettingIdConfigSettingContractLedgerCostExtV0,
	xdr.ConfigSettingIdConfigSettingContractHistoricalDataV0,
	xdr.ConfigSettingIdConfigSettingContractEventsV0,
	xdr.ConfigSettingIdConfigSettingContractBandwidthV0,
	xdr.ConfigSettingIdConfigSettingStateArchival,
	xdr.ConfigSettingIdConfigSettingLiveSorobanStateSizeWindow,
}

// FeeConfiguration mirrors soroban_env_host::fees::FeeConfiguration.
type FeeConfiguration struct {
	FeePerInstructionIncrement int64 `json:"fee_per_instruction_increment"`
	FeePerDiskReadEntry        int64 `json:"fee_per_disk_read_entry"`
	FeePerWriteEntry           int64 `json:"fee_per_write_entry"`
	FeePerDiskRead1KB          int64 `json:"fee_per_disk_read_1kb"`
	FeePerWrite1KB             int64 `json:"fee_per_write_1kb"`
	FeePerHistorical1KB        int64 `json:"fee_per_historical_1kb"`
	FeePerContractEvent1KB     int64 `json:"fee_per_contract_event_1kb"`
	FeePerTransactionSize1KB   int64 `json:"fee_per_transaction_size_1kb"`
}

// RentFeeConfiguration mirrors soroban_env_host::fees::RentFeeConfiguration.
type RentFeeConfiguration struct {
	FeePerWrite1KB                int64 `json:"fee_per_write_1kb"`
	FeePerRent1KB                 int64 `json:"fee_per_rent_1kb"`
	FeePerWriteEntry              int64 `json:"fee_per_write_entry"`
	PersistentRentRateDenominator int64 `json:"persistent_rent_rate_denominator"`
	TemporaryRentRateDenominator  int64 `json:"temporary_rent_rate_denominator"`
}

// RentWriteFeeConfiguration mirrors soroban_env_host::fees::RentWriteFeeConfiguration.
type RentWriteFeeConfiguration struct {
	StateTargetSizeBytes         int64
	RentFee1KBStateSizeLow       int64
	RentFee1KBStateSizeHigh      int64
	StateSizeRentFeeGrowthFactor uint32
}

// SorobanFeeSettings is the fee-related network configuration read from the
// ledger's config setting entries.
type SorobanFeeSettings struct {
	Fee                   FeeConfiguration
	Rent                  RentFeeConfiguration
	RentWrite             RentWriteFeeConfiguration
	SorobanStateSizeBytes int64
}

// FeeConfigSettingKeys returns the base64 LedgerKey XDRs for the config
// settings in FeeConfigSettingIDs, suitable for GetLedgerEntries.
func FeeConfigSettingKeys() ([]string, error) {
	keys := make([]string, 0, len(FeeConfigSettingIDs))
	for _, id := range FeeConfigSettingIDs {
		key := xdr.LedgerKey{
			Type:          xdr.LedgerEntryTypeConfigSetting,
			ConfigSetting: &xdr.LedgerKeyConfigSetting{ConfigSettingId: id},
		}
		encoded, err := EncodeLedgerKey(key)
		if err != nil {
			return nil, fmt.Errorf("encode config setting key %s: %w", id, err)
		}
		keys = append(keys, encoded)
	}
	return keys, nil
}

// ParseSorobanFeeSettings builds SorobanFeeSettings from ledger entries
// (base64 LedgerKey XDR -> base64 LedgerEntry XDR) holding config settings.
//
// The compute, ledger cost, historical data, events, bandwidth and state
// archival settings are required. The ledger cost extension (protocol 23+)
// supplies the write fee per 1KB; the live Soroban state size window supplies
// the state size used for the rent write fee.
func ParseSorobanFeeSettings(entries map[string]string) (*SorobanFeeSettings, error) {
	settings := map[xdr.ConfigSettingId]xdr.ConfigSettingEntry{}
	for _, entryXDR := range entries {
		var entry xdr.LedgerEntry
		if err := xdr.SafeUnmarshalBase64(entryXDR, &entry); err != nil {
			return nil, fmt.Errorf("decode config setting entry: %w", err)
		}
		cs, ok := entry.Data.GetConfigSetting()
		if !ok {
			continue
		}
		settings[cs.ConfigSettingId] = cs
	}

	get := func(id xdr.ConfigSettingId) (xdr.ConfigSettingEntry, error) {
		cs, ok := settings[id]
		if !ok {
			return xdr.ConfigSettingEntry{}, errors.WrapValidationError(fmt.Sprintf("missing config setting %s", id))
		}
		return cs, nil
	}

	compute, err := get(xdr.ConfigSettingIdConfigSettingContractComputeV0)
	if err != nil {
		return nil, err
	}
	ledgerCostEntry, err := get(xdr.ConfigSettingIdConfigSettingContractLedgerCostV0)
	if err != nil {
		return nil, err
	}
	historical, err := get(xdr.ConfigSettingIdConfigSettingContractHistoricalDataV0)
	if err != nil {
		return nil, err
	}
	events, err := get(xdr.ConfigSettingIdConfigSettingContractEventsV0)
	if err != nil {
		return nil, err
	}
	bandwidth, err := get(xdr.ConfigSettingIdConfigSettingContractBandwidthV0)
	if err != nil {
		return nil, err
	}
	archivalEntry, err := get(xdr.ConfigSettingIdConfigSettingStateArchival)
	if err != nil {
		return nil, err
	}

	ledgerCost := ledgerCostEntry.MustContractLedgerCost()
	archival := archivalEntry.MustStateArchivalSettings()

	var feeWrite1KB int64
	if ext, ok := settings[xdr.ConfigSettingIdConfigSettingContractLedgerCostExtV0]; ok {
		feeWrite1KB = int64(ext.MustContractLedgerCostExt().FeeWrite1Kb)
	}

	var stateSize int64
	if window, ok := settings[xdr.ConfigSettingIdConfigSettingLiveSorobanStateSizeWindow]; ok {
		stateSize = averageStateSize(window.MustLiveSorobanStateSizeWindow())
	}

	out := &SorobanFeeSettings{
		Fee: FeeConfiguration{
			FeePerInstructionIncrement: int64(compute.MustContractCompute().FeeRatePerInstructionsIncrement),
			FeePerDiskReadEntry:        int64(ledgerCost.FeeDiskReadLedgerEntry),
			FeePerWriteEntry:           int64(ledgerCost.FeeWriteLedgerEntry),
			FeePerDiskRead1KB:          int64(ledgerCost.FeeDiskRead1Kb),
			FeePerWrite1KB:             feeWrite1KB,
			FeePerHistorical1KB:        int64(historical.MustContractHistoricalData().FeeHistorical1Kb),
			FeePerContractEvent1KB:     int64(events.MustContractEvents().FeeContractEvents1Kb),
			FeePerTransactionSize1KB:   int64(bandwidth.MustContractBandwidth().FeeTxSize1Kb),
		},
		RentWrite: RentWriteFeeConfiguration{
			StateTargetSizeBytes:         int64(ledgerCost.SorobanStateTargetSizeBytes),
			RentFee1KBStateSizeLow:       int64(ledgerCost.RentFee1KbSorobanStateSizeLow),
			RentFee1KBStateSizeHigh:      int64(ledgerCost.RentFee1KbSorobanStateSizeHigh),
			StateSizeRentFeeGrowthFactor: uint32(ledgerCost.SorobanStateRentFeeGrowthFactor),
		},
		SorobanStateSizeBytes: stateSize,
	}
	out.Rent = RentFeeConfiguration{
		FeePerWrite1KB:                feeWrite1KB,
		FeePerRent1KB:                 ComputeRentWriteFeePer1KB(stateSize, out.RentWrite),
		FeePerWriteEntry:              int64(ledgerCost.FeeWriteLedgerEntry),
		PersistentRentRateDenominator: int64(archival.PersistentRentRateDenominator),
		TemporaryRentRateDenominator:  int64(archival.TempRentRateDenominator),
	}
	return out, nil
}

// GetSorobanFeeSettings fetches the fee-related config settings from the
// network and parses them.
func (c *Client) GetSorobanFeeSettings(ctx context.Context) (*SorobanFeeSettings, error) {
	keys, err := FeeConfigSettingKeys()
	if err != nil {
		return nil, err
	}
	entries, err := c.GetLedgerEntries(ctx, keys)
	if err != nil {
		return nil, fmt.Errorf("fetch fee config settings: %w", err)
	}
	return ParseSorobanFeeSettings(entries)
}

func averageStateSize(window []xdr.Uint64) int64 {
	if len(window) == 0 {
		return 0
	}
	sum := new(big.Int)
	for _, v := range window {
		sum.Add(sum, new(big.Int).SetUint64(uint64(v)))
	}
	sum.Quo(sum, big.NewInt(int64(len(window))))
	if !sum.IsInt64() {
		return int64(^uint64(0) >> 1)
	}
	return sum.Int64()
}

// clampFee mirrors soroban_env_host's ClampFee: negatives and overflow map to
// math.MaxInt64.
func clampFee(v *big.Int) int64 {
	if v.Sign() < 0 || !v.IsInt64() {
		return int64(^uint64(0) >> 1)
	}
	return v.Int64()
}

func divCeil(a, b *big.Int) *big.Int {
	q, m := new(big.Int).DivMod(a, b, new(big.Int))
	if m.Sign() != 0 {
		q.Add(q, big.NewInt(1))
	}
	return q
}

func saturatingAdd(a, b int64) int64 {
	s := a + b
	if (s > a) == (b > 0) {
		return s
	}
	if b > 0 {
		return int64(^uint64(0) >> 1)
	}
	return -int64(^uint64(0)>>1) - 1
}

// ComputeRentWriteFeePer1KB mirrors
// soroban_env_host::fees::compute_rent_write_fee_per_1kb.
func ComputeRentWriteFeePer1KB(stateSizeBytes int64, cfg RentWriteFeeConfiguration) int64 {
	multiplier := clampFee(new(big.Int).Sub(big.NewInt(cfg.RentFee1KBStateSizeHigh), big.NewInt(cfg.RentFee1KBStateSizeLow)))
	target := cfg.StateTargetSizeBytes
	if target < 1 {
		target = 1
	}
	targetBig := big.NewInt(target)

	var fee int64
	if stateSizeBytes < cfg.StateTargetSizeBytes {
		num := new(big.Int).Mul(big.NewInt(multiplier), big.NewInt(stateSizeBytes))
		fee = clampFee(divCeil(num, targetBig))
		fee = saturatingAdd(fee, cfg.RentFee1KBStateSizeLow)
	} else {
		fee = cfg.RentFee1KBStateSizeHigh
		after := stateSizeBytes - cfg.StateTargetSizeBytes
		num := new(big.Int).Mul(big.NewInt(multiplier), big.NewInt(after))
		num.Mul(num, big.NewInt(int64(cfg.StateSizeRentFeeGrowthFactor)))
		fee = saturatingAdd(fee, clampFee(divCeil(num, targetBig)))
	}
	if fee < MinimumRentWriteFeePer1KB {
		return MinimumRentWriteFeePer1KB
	}
	return fee
}
