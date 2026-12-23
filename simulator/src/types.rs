// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

#![allow(dead_code)]

pub mod symbol;

use crate::asset_tracker::AssetAnomaly;
use crate::gas_optimizer::OptimizationReport;
use crate::source_mapper::SourceLocation;
use crate::stack_trace::WasmStackTrace;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Deserialize)]
pub struct SimulationRequest {
    pub envelope_xdr: String,
    pub result_meta_xdr: String,
    pub ledger_entries: Option<HashMap<String, String>>,
    #[serde(default)]
    pub control_command: Option<String>,
    #[serde(default)]
    pub rewind_step: Option<u32>,
    #[serde(default)]
    pub fork_params: Option<HashMap<String, String>>,
    #[serde(default)]
    pub harness_reset: bool,
    /// Zstd-compressed, base64-encoded ledger_entries produced by the Go bridge.
    /// When present, takes precedence over the plain `ledger_entries` field.
    #[serde(default)]
    pub ledger_entries_zstd: Option<String>,
    pub contract_wasm: Option<String>,
    pub wasm_path: Option<String>, // Added for local loading
    #[serde(default)]
    pub no_cache: bool,
    pub enable_optimization_advisor: bool,
    pub profile: Option<bool>,
    pub resource_calibration: Option<ResourceCalibration>,
    pub mock_base_fee: Option<u32>,
    pub mock_gas_price: Option<u64>,
    pub mock_signature_verification: Option<bool>,
    #[serde(default)]
    pub enable_coverage: bool,
    #[serde(default)]
    pub coverage_lcov_path: Option<String>,
    /// Optional hard memory limit in bytes. If set, the simulator will panic
    /// when memory consumption exceeds this limit, simulating live network constraints.
    pub memory_limit: Option<u64>,
    #[serde(default)]
    pub restore_preamble: Option<serde_json::Value>,
    #[serde(default)]
    pub include_linear_memory: bool,
    #[serde(default)]
    pub enable_asset_safety: bool,
    /// Optional path to write a pprof-compatible CPU profile (protobuf format).
    /// When set, the simulator profiles its own execution and writes the result
    /// to this path as a `.pb` file viewable with `go tool pprof`.
    #[serde(default)]
    pub pprof_output_path: Option<String>,
    /// Optional ledger timestamp in seconds since Unix epoch to initialize the
    /// simulated clock. If provided, the simulator's ledger clock will start at
    /// this timestamp instead of the current system time.
    /// Useful for testing time-bound contracts with a consistent time baseline.
    #[serde(default)]
    pub ledger_timestamp: Option<u64>,
    /// Optional number of seconds to advance the simulated clock before
    /// executing the simulation. Combined with `ledger_timestamp`, this allows
    /// tests to verify time-bound contract behavior.
    /// For example: timestamp=1700000000, advance_seconds=3600 means the
    /// clock will be at 1700003600 when simulation starts.
    #[serde(default)]
    pub clock_advance_seconds: Option<i64>,
    /// Optional replay ledger sequence number. When provided, the simulator
    /// compares contract instance and contract code entry TTLs against this
    /// sequence and raises an archived-entry error if expired.
    #[serde(default)]
    pub ledger_sequence: Option<u32>,
    /// Optional ledger protocol version to replay under. Defaults to the
    /// protocol this host build supports.
    #[serde(default)]
    pub protocol_version: Option<u32>,
    /// Passphrase of the network the transaction ran on. Its SHA-256 is the
    /// network id every address-credential signature is bound to, so with it
    /// the transaction's authorization entries are enforced exactly as on
    /// chain; without it authorization is recorded instead of enforced.
    #[serde(default)]
    pub network_passphrase: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct ResourceCalibration {
    pub sha256_fixed: u64,
    pub sha256_per_byte: u64,
    pub keccak256_fixed: u64,
    pub keccak256_per_byte: u64,
    pub ed25519_fixed: u64,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct SnapshotMetadata {
    pub id: String,
    pub gas_consumed: u64,
    pub call_stack_depth: u32,
}

#[derive(Debug, Serialize)]
pub struct SimulationResponse {
    pub status: String,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lcov_report: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lcov_report_path: Option<String>,
    pub events: Vec<String>,
    pub diagnostic_events: Vec<DiagnosticEvent>,
    pub categorized_events: Vec<CategorizedEvent>,
    pub logs: Vec<String>,
    pub flamegraph: Option<String>,
    pub optimization_report: Option<OptimizationReport>,
    pub budget_usage: Option<BudgetUsage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_location: Option<SourceLocation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stack_trace: Option<WasmStackTrace>,
    pub wasm_offset: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linear_memory_dump: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub asset_anomalies: Vec<AssetAnomaly>,
    /// Base64-encoded pprof protobuf data when `pprof_output_path` is set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pprof_profile: Option<String>,
    /// Whether authorization was checked against the supplied network
    /// passphrase or recorded for inspection.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_mode: Option<AuthMode>,
    /// Authorization payloads recorded during a recording pass.
    #[serde(default)]
    pub recorded_auth: Vec<RecordedAuth>,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuthMode {
    Enforced,
    Recorded,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct RecordedAuth {
    /// `None` identifies source-account authorization; otherwise this is the
    /// strkey address whose authorization payload was recorded.
    pub address: Option<String>,
    pub source_account: bool,
    /// Serialized as a string to avoid losing precision in JSON consumers.
    pub nonce: Option<String>,
    pub invocation: RecordedInvocation,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct RecordedInvocation {
    pub contract: Option<String>,
    pub function: Option<String>,
    pub args: Vec<String>,
    pub sub_invocations: Vec<RecordedInvocation>,
}

#[derive(Debug, Serialize)]
pub struct DiagnosticEvent {
    pub event_type: String,
    pub contract_id: Option<String>,
    pub topics: Vec<String>,
    pub data: String,
    pub in_successful_contract_call: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot_metadata: Option<SnapshotMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wasm_instruction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mem: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct CategorizedEvent {
    pub category: String,
    pub event: DiagnosticEvent,
}

#[derive(Debug, Serialize)]
pub struct BudgetUsage {
    pub cpu_instructions: u64,
    pub memory_bytes: u64,
    pub operations_count: usize,
    pub cpu_limit: u64,
    pub memory_limit: u64,
    pub cpu_usage_percent: f64,
    pub memory_usage_percent: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct StructuredError {
    pub error_type: String,
    pub message: String,
    pub details: Option<String>,
}

/// Captures the ledger state at a specific point in time during simulation.
///
/// Serves as the foundation for the rollback mechanism, allowing the simulator
/// to restore a prior state by replaying from a known-good snapshot.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StateSnapshot {
    /// Base64-encoded ledger entries (key → entry XDR) at the snapshot point.
    pub ledger_entries: HashMap<String, String>,
    /// Ledger timestamp (seconds since Unix epoch) at the snapshot point.
    pub timestamp: u64,
    /// Index of the WASM instruction at which the snapshot was taken.
    pub instruction_index: u32,
    /// Contract events emitted between the previous snapshot and this one.
    pub events: Vec<String>,
}
