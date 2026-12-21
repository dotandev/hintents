// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"context"
	"encoding/base64"
	"fmt"

	"github.com/stellar/go-stellar-sdk/xdr"
)

type StateArchivalSettings struct {
	MinTempEntryTTL       uint32
	MinPersistentEntryTTL uint32
	MaxEntryTTL           uint32
}

func (c *Client) GetStateArchivalSettings(ctx context.Context) (*StateArchivalSettings, error) {
	configSetting, err := c.getConfigSettingEntry(ctx, xdr.ConfigSettingIdConfigSettingStateArchival)
	if err != nil {
		return nil, fmt.Errorf("fetch state archival config setting: %w", err)
	}
	return decodeStateArchivalSettings(configSetting)
}

func (c *Client) getConfigSettingEntry(ctx context.Context, id xdr.ConfigSettingId) (*xdr.ConfigSettingEntry, error) {
	key, err := EncodeLedgerKey(xdr.LedgerKey{
		Type: xdr.LedgerEntryTypeConfigSetting,
		ConfigSetting: &xdr.LedgerKeyConfigSetting{
			ConfigSettingId: id,
		},
	})
	if err != nil {
		return nil, fmt.Errorf("encode config setting key: %w", err)
	}

	entries, err := c.GetLedgerEntries(ctx, []string{key})
	if err != nil {
		return nil, err
	}
	encodedEntry, ok := entries[key]
	if !ok {
		return nil, fmt.Errorf("config setting ledger entry %d was not returned", id)
	}
	return decodeConfigSettingEntry(encodedEntry, id)
}

func decodeConfigSettingEntry(encodedEntry string, expectedID xdr.ConfigSettingId) (*xdr.ConfigSettingEntry, error) {
	entryBytes, err := base64.StdEncoding.DecodeString(encodedEntry)
	if err != nil {
		return nil, fmt.Errorf("decode config setting ledger entry base64: %w", err)
	}

	var entry xdr.LedgerEntry
	if err := entry.UnmarshalBinary(entryBytes); err != nil {
		return nil, fmt.Errorf("decode config setting ledger entry XDR: %w", err)
	}
	if entry.Data.Type != xdr.LedgerEntryTypeConfigSetting || entry.Data.ConfigSetting == nil {
		return nil, fmt.Errorf("ledger entry is not a config setting")
	}
	configSetting := entry.Data.ConfigSetting
	if configSetting.ConfigSettingId != expectedID {
		return nil, fmt.Errorf("config setting ledger entry has ID %d, expected %d", configSetting.ConfigSettingId, expectedID)
	}
	return configSetting, nil
}

func decodeStateArchivalSettings(configSetting *xdr.ConfigSettingEntry) (*StateArchivalSettings, error) {
	if configSetting == nil {
		return nil, fmt.Errorf("state archival config setting is nil")
	}
	if configSetting.StateArchivalSettings == nil {
		return nil, fmt.Errorf("state archival config setting has no settings payload")
	}

	settings := configSetting.StateArchivalSettings
	return &StateArchivalSettings{
		MinTempEntryTTL:       uint32(settings.MinTemporaryTtl),
		MinPersistentEntryTTL: uint32(settings.MinPersistentTtl),
		MaxEntryTTL:           uint32(settings.MaxEntryTtl),
	}, nil
}
