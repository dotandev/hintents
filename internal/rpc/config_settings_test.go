// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"encoding/base64"
	"testing"

	"github.com/stellar/go-stellar-sdk/xdr"
	"github.com/stretchr/testify/require"
)

func TestDecodeStateArchivalSettings(t *testing.T) {
	entry := xdr.LedgerEntry{
		LastModifiedLedgerSeq: 1,
		Data: xdr.LedgerEntryData{
			Type: xdr.LedgerEntryTypeConfigSetting,
			ConfigSetting: &xdr.ConfigSettingEntry{
				ConfigSettingId: xdr.ConfigSettingIdConfigSettingStateArchival,
				StateArchivalSettings: &xdr.StateArchivalSettings{
					MaxEntryTtl:       7_654_321,
					MinTemporaryTtl:   23,
					MinPersistentTtl:  4567,
				},
			},
		},
	}
	rawEntry, err := entry.MarshalBinary()
	require.NoError(t, err)

	configSetting, err := decodeConfigSettingEntry(
		base64.StdEncoding.EncodeToString(rawEntry),
		xdr.ConfigSettingIdConfigSettingStateArchival,
	)
	require.NoError(t, err)
	settings, err := decodeStateArchivalSettings(configSetting)
	require.NoError(t, err)
	require.Equal(t, &StateArchivalSettings{
		MinTempEntryTTL:       23,
		MinPersistentEntryTTL: 4567,
		MaxEntryTTL:           7_654_321,
	}, settings)
}
