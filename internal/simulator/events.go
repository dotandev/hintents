// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"encoding/base64"
	"fmt"
	"regexp"
	"strings"

	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/xdr"
)

type DiagnosticEvent struct {
	EventType                string   `json:"event_type"`
	ContractID               *string  `json:"contract_id,omitempty"`
	Topics                   []string `json:"topics"`
	Data                     string   `json:"data"`
	InSuccessfulContractCall bool     `json:"in_successful_contract_call"`
	WasmInstruction          *string  `json:"wasm_instruction,omitempty"`
	CPU                      *uint64  `json:"cpu,omitempty"`
	Memory                   *uint64  `json:"mem,omitempty"`
	SnapshotID               *string  `json:"snapshot_id,omitempty"`
}

// ParseData decodes the base64-encoded XDR Data into an xdr.ScVal
func (e *DiagnosticEvent) ParseData() (xdr.ScVal, error) {
	var val xdr.ScVal
	if e.Data == "" {
		return val, nil
	}
	raw, err := base64.StdEncoding.DecodeString(e.Data)
	if err != nil {
		return val, fmt.Errorf("decode data base64: %w", err)
	}
	if err := xdr.SafeUnmarshal(raw, &val); err != nil {
		return val, fmt.Errorf("unmarshal data xdr: %w", err)
	}
	return val, nil
}

// ParseTopics decodes the base64-encoded XDR Topics into a slice of xdr.ScVal
func (e *DiagnosticEvent) ParseTopics() ([]xdr.ScVal, error) {
	var vals []xdr.ScVal
	for i, t := range e.Topics {
		var val xdr.ScVal
		raw, err := base64.StdEncoding.DecodeString(t)
		if err != nil {
			return nil, fmt.Errorf("decode topic[%d] base64: %w", i, err)
		}
		if err := xdr.SafeUnmarshal(raw, &val); err != nil {
			return nil, fmt.Errorf("unmarshal topic[%d] xdr: %w", i, err)
		}
		vals = append(vals, val)
	}
	return vals, nil
}

type CategorizedEvent struct {
	Category                 string   `json:"category"`
	EventType                string   `json:"event_type"`
	ContractID               *string  `json:"contract_id,omitempty"`
	Topics                   []string `json:"topics"`
	Data                     string   `json:"data"`
	InSuccessfulContractCall bool     `json:"in_successful_contract_call"`
	WasmInstruction          *string  `json:"wasm_instruction,omitempty"`
	CPU                      *uint64  `json:"cpu,omitempty"`
	Memory                   *uint64  `json:"memory,omitempty"`
}

// eventLogPrefix marks the Debug text of an event in the simulator's logs,
// which it only writes at debug level.
const eventLogPrefix = "[event] "

var (
	contractErrorName = regexp.MustCompile(`ScErrorTypeSceContract\((\d+)\)`)
	hostErrorName     = regexp.MustCompile(`ScErrorTypeSce(\w+)\(ScErrorCodeScec(\w+)\)`)
)

// DecodeEventXDR decodes one entry of SimulationResponse.Events.
func DecodeEventXDR(encoded string) (xdr.DiagnosticEvent, error) {
	var event xdr.DiagnosticEvent
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return event, fmt.Errorf("decode event base64: %w", err)
	}
	if err := xdr.SafeUnmarshal(raw, &event); err != nil {
		return event, fmt.Errorf("unmarshal event xdr: %w", err)
	}
	if event.Event.Body.V0 == nil {
		return event, fmt.Errorf("unsupported event body version %d", event.Event.Body.V)
	}
	return event, nil
}

// EventText renders one entry of SimulationResponse.Events for display and text
// matching. An entry that is not event XDR is returned unchanged: sessions
// saved by older versions hold plain text.
func EventText(encoded string) string {
	event, err := DecodeEventXDR(encoded)
	if err != nil {
		return encoded
	}

	var b strings.Builder
	switch event.Event.Type {
	case xdr.ContractEventTypeContract:
		b.WriteString("contract")
	case xdr.ContractEventTypeSystem:
		b.WriteString("system")
	default:
		b.WriteString("diagnostic")
	}
	if id := event.Event.ContractId; id != nil {
		if address, err := strkey.Encode(strkey.VersionByteContract, id[:]); err == nil {
			b.WriteString(" " + address)
		}
	}
	topics := make([]string, len(event.Event.Body.V0.Topics))
	for i, topic := range event.Event.Body.V0.Topics {
		topics[i] = ScValText(topic)
	}
	fmt.Fprintf(&b, " topics=[%s] data=%s", strings.Join(topics, ", "), ScValText(event.Event.Body.V0.Data))
	if !event.InSuccessfulContractCall {
		b.WriteString(" (call rolled back)")
	}
	return b.String()
}

// EventTexts applies EventText to every entry.
func EventTexts(encoded []string) []string {
	texts := make([]string, len(encoded))
	for i, entry := range encoded {
		texts[i] = EventText(entry)
	}
	return texts
}

// ScValText renders a value for display, with errors written the way the host
// writes them, such as Error(Auth, InvalidAction).
func ScValText(val xdr.ScVal) string {
	text := contractErrorName.ReplaceAllString(val.String(), "Error(Contract, #$1)")
	return hostErrorName.ReplaceAllString(text, "Error($1, $2)")
}

// WithoutEventLogs drops the copies of events that a verbose run adds to logs.
func WithoutEventLogs(logs []string) []string {
	kept := make([]string, 0, len(logs))
	for _, log := range logs {
		if !strings.HasPrefix(log, eventLogPrefix) {
			kept = append(kept, log)
		}
	}
	return kept
}
