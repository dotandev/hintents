// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"errors"
	"github.com/dotandev/hintents/internal/rpc"
	"github.com/dotandev/hintents/internal/simulator"
	"github.com/stellar/go-stellar-sdk/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
)

func TestLoadOverrideState(t *testing.T) {
	tests := []struct {
		name        string
		content     string
		wantEntries int
		wantErr     bool
	}{
		{
			name: "valid override with entries",
			content: `{
				"ledger_entries": {
					"key1": "value1",
					"key2": "value2"
				}
			}`,
			wantEntries: 2,
			wantErr:     false,
		},
		{
			name: "empty ledger entries",
			content: `{
				"ledger_entries": {}
			}`,
			wantEntries: 0,
			wantErr:     false,
		},
		{
			name: "null ledger entries",
			content: `{
				"ledger_entries": null
			}`,
			wantEntries: 0,
			wantErr:     false,
		},
		{
			name:        "invalid json",
			content:     `{invalid json}`,
			wantEntries: 0,
			wantErr:     true,
		},
		{
			name: "missing ledger_entries field",
			content: `{
				"other_field": "value"
			}`,
			wantEntries: 0,
			wantErr:     false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tmpFile := filepath.Join(t.TempDir(), "override.json")
			if err := os.WriteFile(tmpFile, []byte(tt.content), 0644); err != nil {
				t.Fatalf("failed to create temp file: %v", err)
			}

			entries, err := loadOverrideState(tmpFile)
			if (err != nil) != tt.wantErr {
				t.Errorf("loadOverrideState() error = %v, wantErr %v", err, tt.wantErr)
				return
			}

			if !tt.wantErr && len(entries) != tt.wantEntries {
				t.Errorf("loadOverrideState() got %d entries, want %d", len(entries), tt.wantEntries)
			}
		})
	}
}

func TestLoadOverrideState_FileNotFound(t *testing.T) {
	_, err := loadOverrideState("/nonexistent/path/to/file.json")
	if err == nil {
		t.Error("loadOverrideState() expected error for nonexistent file, got nil")
	}
}

func TestLoadOverrideState_RealWorldExample(t *testing.T) {
	tmpFile := filepath.Join(t.TempDir(), "override.json")

	override := OverrideData{
		LedgerEntries: map[string]string{
			"AAAAAAAAAAC6hsKutUTv8P4rkKBTPJIKJvhqEMH3L9sEqKnG9nT/bQ==": "AAAABgAAAAFv8F+E0D/BE04jR47s+JhGi1Q/T/yxfC8UgG88j68rAAAAAAAAAAB+SCAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAA=",
			"test_account_balance": "base64_encoded_balance_data",
		},
	}

	data, err := json.MarshalIndent(override, "", "  ")
	if err != nil {
		t.Fatalf("failed to marshal test data: %v", err)
	}

	if writeErr := os.WriteFile(tmpFile, data, 0644); writeErr != nil {
		t.Fatalf("failed to write test file: %v", writeErr)
	}

	entries, err := loadOverrideState(tmpFile)
	if err != nil {
		t.Fatalf("loadOverrideState() unexpected error: %v", err)
	}

	if len(entries) != 2 {
		t.Errorf("loadOverrideState() got %d entries, want 2", len(entries))
	}

	expectedKey := "AAAAAAAAAAC6hsKutUTv8P4rkKBTPJIKJvhqEMH3L9sEqKnG9nT/bQ=="
	if val, ok := entries[expectedKey]; !ok {
		t.Errorf("loadOverrideState() missing expected key %s", expectedKey)
	} else if val != "AAAABgAAAAFv8F+E0D/BE04jR47s+JhGi1Q/T/yxfC8UgG88j68rAAAAAAAAAAB+SCAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAA=" {
		t.Errorf("loadOverrideState() wrong value for key %s", expectedKey)
	}
}

func TestOverrideData_JSONMarshaling(t *testing.T) {
	original := OverrideData{
		LedgerEntries: map[string]string{
			"key1": "value1",
			"key2": "value2",
		},
	}

	jsonData, err := json.Marshal(original)
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}

	var decoded OverrideData
	if err := json.Unmarshal(jsonData, &decoded); err != nil {
		t.Fatalf("json.Unmarshal() error = %v", err)
	}

	if len(decoded.LedgerEntries) != len(original.LedgerEntries) {
		t.Errorf("decoded entries count = %d, want %d", len(decoded.LedgerEntries), len(original.LedgerEntries))
	}

	for key, val := range original.LedgerEntries {
		if decoded.LedgerEntries[key] != val {
			t.Errorf("decoded[%s] = %s, want %s", key, decoded.LedgerEntries[key], val)
		}
	}
}

// MockRunner implements simulator.RunnerInterface for testing
type MockRunner struct {
	mock.Mock
}

func (m *MockRunner) Run(ctx context.Context, req *simulator.SimulationRequest) (*simulator.SimulationResponse, error) {
	args := m.Called(ctx, req)
	return args.Get(0).(*simulator.SimulationResponse), args.Error(1)
}

func (m *MockRunner) Close() error {
	args := m.Called()
	return args.Error(0)
}

func TestDebugCommand_Setup(t *testing.T) {
	// Test that the debugCmd is properly initialized
	assert.NotNil(t, debugCmd)
	assert.Equal(t, "debug", debugCmd.Use[:5])

	// Verify flags are properly set up
	networkFlag := debugCmd.Flags().Lookup("network")
	assert.NotNil(t, networkFlag)

	rpcURLFlag := debugCmd.Flags().Lookup("rpc-url")
	assert.NotNil(t, rpcURLFlag)

	mockBaseFee := debugCmd.Flags().Lookup("mock-base-fee")
	assert.NotNil(t, mockBaseFee)

	mockGasPrice := debugCmd.Flags().Lookup("mock-gas-price")
	assert.NotNil(t, mockGasPrice)

	mockLedgerEntry := debugCmd.Flags().Lookup("mock-ledger-entry")
	assert.NotNil(t, mockLedgerEntry)

	mockLedgerManifest := debugCmd.Flags().Lookup("mock-ledger-manifest")
	assert.NotNil(t, mockLedgerManifest)

	snapshots := debugCmd.Flags().Lookup("snapshots")
	assert.NotNil(t, snapshots)
	assert.Equal(t, "false", snapshots.DefValue)
}

func TestApplySimulationFeeMocks(t *testing.T) {
	prevBaseFee := mockBaseFeeFlag
	prevGasPrice := mockGasPriceFlag
	t.Cleanup(func() {
		mockBaseFeeFlag = prevBaseFee
		mockGasPriceFlag = prevGasPrice
	})

	mockBaseFeeFlag = 321
	mockGasPriceFlag = 99

	req := &simulator.SimulationRequest{}
	applySimulationFeeMocks(req)

	if assert.NotNil(t, req.MockBaseFee) {
		assert.Equal(t, uint32(321), *req.MockBaseFee)
	}
	if assert.NotNil(t, req.MockGasPrice) {
		assert.Equal(t, uint64(99), *req.MockGasPrice)
	}
}

func TestDeprecatedHostFunctionDetection(t *testing.T) {
	name, ok := findDeprecatedHostFunction(`topic: Symbol("vec_unpack_to_linear_memory")`)
	assert.True(t, ok)
	assert.Equal(t, "vec_unpack_to_linear_memory", name)

	_, ok = findDeprecatedHostFunction(`topic: Symbol("require_auth")`)
	assert.False(t, ok)

	event := simulator.DiagnosticEvent{
		Topics: []string{`Symbol("fn_call")`},
		Data:   `Symbol("bytes_copy_to_linear_memory")`,
	}
	name, ok = deprecatedHostFunctionInDiagnosticEvent(event)
	assert.True(t, ok)
	assert.Equal(t, "bytes_copy_to_linear_memory", name)
}

func TestMockRunner_ImplementsInterface(t *testing.T) {
	// Verify MockRunner implements the interface
	var _ simulator.RunnerInterface = (*MockRunner)(nil)

	// Test mock functionality
	mockRunner := new(MockRunner)

	req := &simulator.SimulationRequest{
		EnvelopeXdr:   "test-envelope",
		ResultMetaXdr: "test-meta",
	}
	expectedResp := &simulator.SimulationResponse{
		Status: "success",
		Events: []string{"test-event"},
	}

	ctx := context.Background()
	mockRunner.On("Run", ctx, req).Return(expectedResp, nil)
	mockRunner.On("Close").Return(nil)

	// Call the mock
	resp, err := mockRunner.Run(ctx, req)

	// Verify results
	assert.NoError(t, err)
	assert.Equal(t, expectedResp, resp)
	assert.NoError(t, mockRunner.Close())
	mockRunner.AssertExpectations(t)
}

func TestExtractLedgerKeys(t *testing.T) {
	// Create a dummy LedgerEntry
	key := xdr.LedgerKey{
		Type: xdr.LedgerEntryTypeAccount,
		Account: &xdr.LedgerKeyAccount{
			AccountId: xdr.MustAddress("GCRRSYF5JBFPXHN5DCG65A4J3MUYE53QMQ4XMXZ3CNKWFJIJJTGMH6MZ"),
		},
	}

	entry := xdr.LedgerEntry{
		LastModifiedLedgerSeq: 1,
		Data: xdr.LedgerEntryData{
			Type: xdr.LedgerEntryTypeAccount,
			Account: &xdr.AccountEntry{
				AccountId: key.Account.AccountId,
				Balance:   100,
			},
		},
	}

	changes := xdr.LedgerEntryChanges{
		{
			Type:    xdr.LedgerEntryChangeTypeLedgerEntryCreated,
			Created: &entry,
		},
	}

	// Create meta structure matching the SDK
	txMeta, err := xdr.NewTransactionMeta(1, xdr.TransactionMetaV1{
		TxChanges: changes,
		Operations: []xdr.OperationMeta{
			{
				Changes: changes,
			},
		},
	})
	assert.NoError(t, err)

	// Horizon's result_meta_xdr decodes directly to TransactionMeta — not
	// wrapped in a TransactionResultMeta (that wrapper type belongs to
	// stellar-core's ledger-close-meta stream). extractLedgerKeys expects
	// the same shape Horizon actually sends.

	// Marshal to XDR then Base64
	metaBytes, err := txMeta.MarshalBinary()
	assert.NoError(t, err)
	metaB64 := base64.StdEncoding.EncodeToString(metaBytes)

	// Test extraction
	keys, err := extractLedgerKeys(metaB64)
	assert.NoError(t, err)

	// We should have at least one key (the one from FeeProcessing and one from Operations)
	// Both are the same, so map should de-duplicate.
	assert.GreaterOrEqual(t, len(keys), 1)

	// Verify key matches
	keyBytes, _ := key.MarshalBinary()
	keyB64 := base64.StdEncoding.EncodeToString(keyBytes)

	found := false
	for _, k := range keys {
		if k == keyB64 {
			found = true
			break
		}
	}
	assert.True(t, found, "Key not found in extracted keys")
}

func buildTestEnvelopeXdr(t *testing.T) string { //nolint:unused // Reserved for future test use
	t.Helper()

	sourceAccount := xdr.MustAddress("GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H")

	envelope := xdr.TransactionEnvelope{
		Type: xdr.EnvelopeTypeEnvelopeTypeTx,
		V1: &xdr.TransactionV1Envelope{
			Tx: xdr.Transaction{
				SourceAccount: sourceAccount.ToMuxedAccount(),
				Fee:           100,
				SeqNum:        1,
				Cond:          xdr.Preconditions{Type: xdr.PreconditionTypePrecondNone},
				Memo:          xdr.Memo{Type: xdr.MemoTypeMemoNone},
				Operations:    []xdr.Operation{},
				Ext:           xdr.TransactionExt{V: 0},
			},
			Signatures: []xdr.DecoratedSignature{},
		},
	}

	envelopeBytes, err := envelope.MarshalBinary()
	assert.NoError(t, err)

	return base64.StdEncoding.EncodeToString(envelopeBytes)
}

type stubLedgerHeaderFetcher struct {
	resp   *rpc.LedgerHeaderResponse
	err    error
	called int
}

func (s *stubLedgerHeaderFetcher) GetLedgerHeader(_ context.Context, _ uint32) (*rpc.LedgerHeaderResponse, error) {
	s.called++
	return s.resp, s.err
}

func TestResolveReplayProtocolVersion(t *testing.T) {
	ctx := context.Background()

	t.Run("explicit flag wins over header fetch", func(t *testing.T) {
		validVersion := simulator.Supported()[0]
		fetcher := &stubLedgerHeaderFetcher{
			resp: &rpc.LedgerHeaderResponse{ProtocolVersion: 22},
		}
		got, err := resolveReplayProtocolVersion(ctx, fetcher, 12345, validVersion)
		assert.NoError(t, err)
		if assert.NotNil(t, got) {
			assert.Equal(t, validVersion, *got)
		}
		assert.Equal(t, 0, fetcher.called)
	})

	t.Run("uses ledger header protocol version when flag is unset", func(t *testing.T) {
		fetcher := &stubLedgerHeaderFetcher{
			resp: &rpc.LedgerHeaderResponse{Sequence: 12345, ProtocolVersion: 22},
		}
		got, err := resolveReplayProtocolVersion(ctx, fetcher, 12345, 0)
		assert.NoError(t, err)
		if assert.NotNil(t, got) {
			assert.Equal(t, uint32(22), *got)
		}
		assert.Equal(t, 1, fetcher.called)
	})

	t.Run("falls back to host default when header lookup fails", func(t *testing.T) {
		fetcher := &stubLedgerHeaderFetcher{
			err: errors.New("rpc unavailable"),
		}
		got, err := resolveReplayProtocolVersion(ctx, fetcher, 12345, 0)
		assert.NoError(t, err)
		assert.Nil(t, got)
		assert.Equal(t, 1, fetcher.called)
	})
}
