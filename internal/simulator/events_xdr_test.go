// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func encodeTestEvent(t *testing.T, successful bool, data xdr.ScVal, topics ...xdr.ScVal) string {
	t.Helper()
	var id xdr.ContractId
	for i := range id {
		id[i] = 7
	}
	encoded, err := xdr.MarshalBase64(xdr.DiagnosticEvent{
		InSuccessfulContractCall: successful,
		Event: xdr.ContractEvent{
			ContractId: &id,
			Type:       xdr.ContractEventTypeContract,
			Body:       xdr.ContractEventBody{V: 0, V0: &xdr.ContractEventV0{Topics: topics, Data: data}},
		},
	})
	require.NoError(t, err)
	return encoded
}

func testSymbol(name string) xdr.ScVal {
	sym := xdr.ScSymbol(name)
	return xdr.ScVal{Type: xdr.ScValTypeScvSymbol, Sym: &sym}
}

func testU32(n uint32) xdr.ScVal {
	u := xdr.Uint32(n)
	return xdr.ScVal{Type: xdr.ScValTypeScvU32, U32: &u}
}

func TestSimulationResponse_UnmarshalsXDREvents(t *testing.T) {
	encoded := encodeTestEvent(t, true, testU32(5), testSymbol("transfer"))
	raw, err := json.Marshal(map[string]any{
		"status": "success",
		"events": []string{encoded},
		"diagnostic_events": []map[string]any{{
			"event_type": "contract", "topics": []string{}, "data": "",
			"in_successful_contract_call": true, "snapshot_id": "snap-1",
		}},
	})
	require.NoError(t, err)

	var resp SimulationResponse
	require.NoError(t, json.Unmarshal(raw, &resp))
	require.Len(t, resp.Events, 1)
	require.Len(t, resp.DiagnosticEvents, 1)
	require.NotNil(t, resp.DiagnosticEvents[0].SnapshotID)
	assert.Equal(t, "snap-1", *resp.DiagnosticEvents[0].SnapshotID)

	event, err := DecodeEventXDR(resp.Events[0])
	require.NoError(t, err)
	assert.True(t, event.InSuccessfulContractCall)
	assert.Equal(t, "transfer", string(event.Event.Body.V0.Topics[0].MustSym()))
}

func TestEventText(t *testing.T) {
	address, err := strkey.Encode(strkey.VersionByteContract, bytes.Repeat([]byte{7}, 32))
	require.NoError(t, err)

	invalidAction := xdr.ScErrorCodeScecInvalidAction
	authError := xdr.ScVal{Type: xdr.ScValTypeScvError, Error: &xdr.ScError{Type: xdr.ScErrorTypeSceAuth, Code: &invalidAction}}
	contractCode := xdr.Uint32(9)
	contractError := xdr.ScVal{Type: xdr.ScValTypeScvError, Error: &xdr.ScError{Type: xdr.ScErrorTypeSceContract, ContractCode: &contractCode}}

	assert.Equal(t,
		"contract "+address+" topics=[transfer, 1] data=5",
		EventText(encodeTestEvent(t, true, testU32(5), testSymbol("transfer"), testU32(1))))
	assert.Equal(t,
		"contract "+address+" topics=[error, Error(Auth, InvalidAction)] data=Error(Contract, #9) (call rolled back)",
		EventText(encodeTestEvent(t, false, contractError, testSymbol("error"), authError)))

	for _, plain := range []string{"", "event1", "test-event", "noop", "contract: CABC fn: mint"} {
		assert.Equal(t, plain, EventText(plain), "text from older sessions passes through")
	}
}

func TestWithoutEventLogs(t *testing.T) {
	assert.Equal(t, []string{"a", "b"}, WithoutEventLogs([]string{"a", "[event] HostEvent {}", "b"}))
}
