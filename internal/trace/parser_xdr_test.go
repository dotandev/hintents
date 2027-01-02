// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package trace

import (
	"testing"

	"github.com/dotandev/hintents/internal/compare"
	"github.com/dotandev/hintents/internal/heuristic"
	"github.com/dotandev/hintents/internal/security"
	"github.com/dotandev/hintents/internal/simulator"
	"github.com/stellar/go-stellar-sdk/xdr"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func xdrEvent(t *testing.T, topics ...xdr.ScVal) string {
	t.Helper()
	id := xdr.ContractId{7}
	encoded, err := xdr.MarshalBase64(xdr.DiagnosticEvent{Event: xdr.ContractEvent{
		ContractId: &id,
		Type:       xdr.ContractEventTypeDiagnostic,
		Body: xdr.ContractEventBody{V0: &xdr.ContractEventV0{
			Topics: topics,
			Data:   xdr.ScVal{Type: xdr.ScValTypeScvVoid},
		}},
	}})
	require.NoError(t, err)
	return encoded
}

func symbol(name string) xdr.ScVal {
	sym := xdr.ScSymbol(name)
	return xdr.ScVal{Type: xdr.ScValTypeScvSymbol, Sym: &sym}
}

func authFailure() xdr.ScVal {
	code := xdr.ScErrorCodeScecInvalidAction
	return xdr.ScVal{Type: xdr.ScValTypeScvError, Error: &xdr.ScError{Type: xdr.ScErrorTypeSceAuth, Code: &code}}
}

func TestParseEvent_XDR(t *testing.T) {
	callee := xdr.ScBytes(make([]byte, 32))
	call := parseEvent("e", xdrEvent(t, symbol("fn_call"), xdr.ScVal{Type: xdr.ScValTypeScvBytes, Bytes: &callee}, symbol("mint")))
	assert.Equal(t, "event", call.Type)
	assert.Equal(t, "mint", call.Function)
	assert.Equal(t, byte('C'), call.ContractID[0])
	assert.Contains(t, call.EventData, "topics=[fn_call")

	assert.Equal(t, "mint", parseEvent("e", xdrEvent(t, symbol("fn_return"), symbol("mint"))).Function)

	failure := parseEvent("e", xdrEvent(t, symbol("error"), authFailure()))
	assert.Equal(t, "error", failure.Type)
	assert.Equal(t, "Error(Auth, InvalidAction)", failure.Error)

	assert.NotPanics(t, func() { parseEvent("e", xdrEvent(t)) })
}

// The analyses match on text, so they must see through the XDR encoding.
func TestAnalysesReadXDREvents(t *testing.T) {
	events := []string{xdrEvent(t, symbol("error"), authFailure())}

	findings := security.NewDetector().Analyze("", "", events, nil)
	require.Len(t, findings, 1)
	assert.Equal(t, "Authorization Failure", findings[0].Title)
	assert.Contains(t, findings[0].Evidence, "Error(Auth, InvalidAction)")

	verbose := security.NewDetector().Analyze("", "", events, []string{"[event] admin overflow"})
	assert.Equal(t, findings, verbose, "findings must not depend on the log level")

	summary := heuristic.Summarize(heuristic.Input{Status: "error", Events: events})
	assert.Contains(t, summary, "authorization failure")

	other := &simulator.SimulationResponse{Events: []string{xdrEvent(t, symbol("ok"))}}
	diff := compare.Diff(&simulator.SimulationResponse{Events: events}, other).EventDiffs[0]
	assert.True(t, diff.Divergent)
	assert.Contains(t, diff.OnChainEvent, "topics=[ok]")
}
