// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"context"
	"fmt"

	"github.com/dotandev/hintents/internal/errors"
	"github.com/stellar/go-stellar-sdk/xdr"
)

// ContractComputeLimits holds the per-transaction CPU and memory budget limits
// configured on a Soroban network via ConfigSettingContractComputeV0.
type ContractComputeLimits struct {
	TxMaxInstructions uint64
	TxMemoryLimit     uint64
}

// GetContractComputeLimits fetches ConfigSettingContractComputeV0 via
// getLedgerEntries and returns its per-transaction CPU and memory limits.
func (c *Client) GetContractComputeLimits(ctx context.Context) (*ContractComputeLimits, error) {
	key := xdr.LedgerKey{
		Type: xdr.LedgerEntryTypeConfigSetting,
		ConfigSetting: &xdr.LedgerKeyConfigSetting{
			ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractComputeV0,
		},
	}
	keyB64, err := EncodeLedgerKey(key)
	if err != nil {
		return nil, err
	}

	entries, err := c.GetLedgerEntries(ctx, []string{keyB64})
	if err != nil {
		return nil, err
	}
	entryB64, ok := entries[keyB64]
	if !ok || entryB64 == "" {
		return nil, errors.WrapValidationError("missing ConfigSettingContractComputeV0 ledger entry")
	}

	entry, err := LedgerEntryFromResult(LedgerEntryResult{Key: keyB64, Xdr: entryB64})
	if err != nil {
		return nil, err
	}
	if entry.Data.Type != xdr.LedgerEntryTypeConfigSetting || entry.Data.ConfigSetting == nil {
		return nil, errors.WrapValidationError("unexpected ledger entry type for ConfigSettingContractComputeV0")
	}
	cc, ok := entry.Data.ConfigSetting.GetContractCompute()
	if !ok {
		return nil, errors.WrapValidationError("ledger entry does not contain ContractCompute config setting")
	}
	if cc.TxMaxInstructions <= 0 {
		return nil, errors.WrapValidationError(fmt.Sprintf("invalid network tx_max_instructions: %d", cc.TxMaxInstructions))
	}
	if cc.TxMemoryLimit == 0 {
		return nil, errors.WrapValidationError("invalid network tx_memory_limit: 0")
	}

	return &ContractComputeLimits{
		TxMaxInstructions: uint64(cc.TxMaxInstructions),
		TxMemoryLimit:     uint64(cc.TxMemoryLimit),
	}, nil
}
