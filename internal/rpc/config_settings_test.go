// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package rpc

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stellar/go-stellar-sdk/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestClient_GetContractComputeLimits(t *testing.T) {
	key := xdr.LedgerKey{
		Type: xdr.LedgerEntryTypeConfigSetting,
		ConfigSetting: &xdr.LedgerKeyConfigSetting{
			ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractComputeV0,
		},
	}
	keyB64, err := EncodeLedgerKey(key)
	require.NoError(t, err)

	entryData := xdr.LedgerEntryData{
		Type: xdr.LedgerEntryTypeConfigSetting,
		ConfigSetting: &xdr.ConfigSettingEntry{
			ConfigSettingId: xdr.ConfigSettingIdConfigSettingContractComputeV0,
			ContractCompute: &xdr.ConfigSettingContractComputeV0{
				LedgerMaxInstructions:           1000000000,
				TxMaxInstructions:               100000000,
				FeeRatePerInstructionsIncrement: 25,
				TxMemoryLimit:                   41943040,
			},
		},
	}
	dataBytes, err := entryData.MarshalBinary()
	require.NoError(t, err)
	dataB64 := base64.StdEncoding.EncodeToString(dataBytes)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		resp := map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"result": map[string]any{
				"entries": []map[string]any{
					{
						"key":                keyB64,
						"xdr":                dataB64,
						"lastModifiedLedger": 123,
					},
				},
				"latestLedger": 123,
			},
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	}))
	defer srv.Close()

	client, err := NewClient(WithSorobanURL(srv.URL), WithCacheEnabled(false))
	require.NoError(t, err)

	limits, err := client.GetContractComputeLimits(context.Background())
	require.NoError(t, err)
	require.NotNil(t, limits)
	assert.Equal(t, uint64(100000000), limits.TxMaxInstructions)
	assert.Equal(t, uint64(41943040), limits.TxMemoryLimit)
}
