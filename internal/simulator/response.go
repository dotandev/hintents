// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import "github.com/dotandev/hintents/internal/authtrace"

type SimulationResponse struct {
	Status         string `json:"status"`
	Error          string `json:"error,omitempty"`
	ErrorCode      string `json:"error_code,omitempty"`
	LCOVReport     string `json:"lcov_report,omitempty"`
	LCOVReportPath string `json:"lcov_report_path,omitempty"`
	// Events holds base64 DiagnosticEvent XDR, one per event in emission order.
	// Entry i is the same event as DiagnosticEvents[i]. Decode an entry with
	// DecodeEventXDR, or use EventText to show it to a person.
	Events             []string             `json:"events,omitempty"`
	DiagnosticEvents   []DiagnosticEvent    `json:"diagnostic_events,omitempty"`
	Logs               []string             `json:"logs,omitempty"`
	Flamegraph         string               `json:"flamegraph,omitempty"`
	AuthTrace          *authtrace.AuthTrace `json:"auth_trace,omitempty"`
	OptimizationReport *OptimizationReport  `json:"optimization_report,omitempty"`
	BudgetUsage        *BudgetUsage         `json:"budget_usage,omitempty"`
	CategorizedEvents  []CategorizedEvent   `json:"categorized_events,omitempty"`
	ProtocolVersion    *uint32              `json:"protocol_version,omitempty"`
	StackTrace         *WasmStackTrace      `json:"stack_trace,omitempty"`
	SourceLocation     *SourceLocation      `json:"source_location,omitempty"`
	WasmOffset         *uint64              `json:"wasm_offset,omitempty"`
	LinearMemoryDump   string               `json:"linear_memory_dump,omitempty"`
	AssetAnomalies     []AssetAnomaly       `json:"asset_anomalies,omitempty"`
	ResourceFee        *ResourceFeeReport   `json:"resource_fee,omitempty"`
	FootprintReport    *FootprintReport     `json:"footprint_report,omitempty"`
}

// ErrCodeInsufficientRefundableFee is the error_code reported when the
// declared resourceFee does not cover the computed resource fee.
const ErrCodeInsufficientRefundableFee = "insufficient_refundable_fee"

// RefundableFee is the refundable part of the Soroban resource fee.
type RefundableFee struct {
	Rent   int64 `json:"rent"`
	Events int64 `json:"events"`
	Total  int64 `json:"total"`
}

// FeeResources lists the resources the fee was computed from.
type FeeResources struct {
	Instructions            uint32 `json:"instructions"`
	DiskReadEntries         uint32 `json:"disk_read_entries"`
	WriteEntries            uint32 `json:"write_entries"`
	DiskReadBytes           uint32 `json:"disk_read_bytes"`
	WriteBytes              uint32 `json:"write_bytes"`
	TransactionSizeBytes    uint32 `json:"transaction_size_bytes"`
	ContractEventsSizeBytes uint32 `json:"contract_events_size_bytes"`
	RentChanges             int    `json:"rent_changes"`
}

// ResourceFeeReport is the computed Soroban resource fee compared with the
// declared SorobanTransactionData.resourceFee.
type ResourceFeeReport struct {
	NonRefundable int64         `json:"non_refundable"`
	Refundable    RefundableFee `json:"refundable"`
	Required      int64         `json:"required"`
	Declared      int64         `json:"declared"`
	Sufficient    bool          `json:"sufficient"`
	Resources     FeeResources  `json:"resources"`
}

// FootprintReport lists declared footprint keys whose use during the replay
// did not match their declaration. The simulator omits it when there are none.
type FootprintReport struct {
	// Unused are declared keys the host never accessed: read bytes and fee
	// paid for nothing.
	Unused []FootprintKey `json:"unused,omitempty"`
	// Downgradable are keys declared read-write that were only read: write
	// fee and contention paid for nothing.
	Downgradable []FootprintKey `json:"downgradable,omitempty"`
	// WriteToReadOnly are keys declared read-only that the transaction wrote,
	// which fails on chain. Only reported for failed replays.
	WriteToReadOnly []FootprintKey `json:"write_to_read_only,omitempty"`
}

// IsEmpty reports whether the report has no findings.
func (r *FootprintReport) IsEmpty() bool {
	return r == nil || len(r.Unused)+len(r.Downgradable)+len(r.WriteToReadOnly) == 0
}

// FootprintKey is one footprint ledger key, decoded for display.
type FootprintKey struct {
	Key            string `json:"key"`
	KeyType        string `json:"key_type"`
	DeclaredAccess string `json:"declared_access"`
	ContractID     string `json:"contract_id,omitempty"`
	DataKey        string `json:"data_key,omitempty"`
	Durability     string `json:"durability,omitempty"`
	Account        string `json:"account,omitempty"`
	Asset          string `json:"asset,omitempty"`
	Description    string `json:"description"`
}

type AssetAnomaly struct {
	AnomalyType string `json:"anomaly_type"`
	ContractID  string `json:"contract_id"`
	// Amount is a decimal string: SEP-41 amounts are i128 and overflow int64.
	Amount  string `json:"amount"`
	Message string `json:"message"`
}

type OptimizationTip struct {
	Category         string  `json:"category"`
	Severity         string  `json:"severity"`
	Message          string  `json:"message"`
	EstimatedSavings string  `json:"estimated_savings"`
	CodeLocation     *string `json:"code_location,omitempty"`
}

type OptimizationReport struct {
	OverallEfficiency    float64            `json:"overall_efficiency"`
	Tips                 []OptimizationTip  `json:"tips"`
	BudgetBreakdown      map[string]float64 `json:"budget_breakdown"`
	ComparisonToBaseline string             `json:"comparison_to_baseline"`
	Snapshots            *SnapshotsPayload  `json:"snapshots,omitempty"`
}

// GetDiagnosticEventsByContractID returns diagnostic events matching the contract ID.
func (r *SimulationResponse) GetDiagnosticEventsByContractID(contractID string) []DiagnosticEvent {
	var events []DiagnosticEvent
	for _, e := range r.DiagnosticEvents {
		if e.ContractID != nil && *e.ContractID == contractID {
			events = append(events, e)
		}
	}
	return events
}

// GetDiagnosticEventsByTopic returns diagnostic events containing the exactly matching base64 topic.
func (r *SimulationResponse) GetDiagnosticEventsByTopic(topic string) []DiagnosticEvent {
	var events []DiagnosticEvent
	for _, e := range r.DiagnosticEvents {
		for _, t := range e.Topics {
			if t == topic {
				events = append(events, e)
				break
			}
		}
	}
	return events
}

type BudgetUsage struct {
	CPUInstructions    uint64  `json:"cpu_instructions"`
	MemoryBytes        uint64  `json:"memory_bytes"`
	OperationsCount    int     `json:"operations_count"`
	CPULimit           uint64  `json:"cpu_limit"`
	MemoryLimit        uint64  `json:"memory_limit"`
	CPUUsagePercent    float64 `json:"cpu_usage_percent"`
	MemoryUsagePercent float64 `json:"memory_usage_percent"`
}

// SnapshotsPayload carries optional inline and lazy-resolved snapshot handles
// returned by the simulator.
type SnapshotsPayload struct {
	Inline map[string]InlineSnapshot `json:"inline,omitempty"`
	IDs    []string                  `json:"ids,omitempty"`
}

// InlineSnapshot is the in-band snapshot representation used on the simulator
// response channel.
type InlineSnapshot struct {
	LedgerEntries [][]string `json:"ledger_entries,omitempty"`
	LinearMemory  string     `json:"linear_memory,omitempty"`
}
