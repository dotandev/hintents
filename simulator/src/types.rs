// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

#![allow(dead_code)]

pub mod symbol;

use crate::asset_tracker::AssetAnomaly;
use crate::gas_optimizer::OptimizationReport;
use crate::source_mapper::SourceLocation;
use crate::stack_trace::WasmStackTrace;
use serde::{Deserialize, Serialize};
use soroban_env_host::{
    xdr::{ScErrorCode, ScErrorType},
    Error as EnvError, HostError,
};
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
    /// Structured host error fields. Set when execution failed inside the
    /// Soroban host, so callers never have to parse the Rust `Debug` text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_error: Option<HostErrorInfo>,
    /// Base64-encoded pprof protobuf data when `pprof_output_path` is set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pprof_profile: Option<String>,
}

/// The host error as structured fields instead of a `Debug` string.
///
/// Mirrors the `host_error` block read by the Go CLI (`internal/errors`).
/// `type` is the `ScErrorType` name (`Contract`, `Budget`, `Auth`, ...);
/// `code` is the contract error number for `Contract` errors or the
/// `ScErrorCode` discriminant otherwise; `code_name` is the `ScErrorCode`
/// name (`ExceededLimit`, ...) for non-contract errors.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostErrorInfo {
    #[serde(rename = "type")]
    pub error_type: String,
    pub code: u32,
    pub code_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract_id: Option<String>,
}

impl HostErrorInfo {
    /// Reads the structured fields out of the host's `Error`, which is what
    /// `HostError.error` carries. `contract_id` is attached when known.
    #[must_use]
    pub fn from_env_error(error: &EnvError, contract_id: Option<String>) -> Self {
        let error_type = ScErrorType::VARIANTS
            .iter()
            .copied()
            .find(|t| error.is_type(*t));
        let code = error.get_code();
        match error_type {
            Some(ScErrorType::Contract) => Self {
                error_type: ScErrorType::Contract.name().to_string(),
                code,
                code_name: None,
                contract_id,
            },
            Some(t) => Self {
                error_type: t.name().to_string(),
                code,
                code_name: ScErrorCode::try_from(i32::try_from(code).unwrap_or(-1))
                    .ok()
                    .map(|c| c.name().to_string()),
                contract_id,
            },
            None => Self {
                error_type: "Unknown".to_string(),
                code,
                code_name: None,
                contract_id,
            },
        }
    }

    /// Reads the structured fields out of a `HostError`.
    #[must_use]
    pub fn from_host_error(host_error: &HostError, contract_id: Option<String>) -> Self {
        Self::from_env_error(&host_error.error, contract_id)
    }

    /// Stable `error_code` string: `Contract#9` for contract errors,
    /// `Budget.ExceededLimit` when the code has a name.
    #[must_use]
    pub fn stable_code(&self) -> String {
        match &self.code_name {
            Some(name) => format!("{}.{}", self.error_type, name),
            None => format!("{}#{}", self.error_type, self.code),
        }
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_env_host::HostError;

    fn info_for(error: EnvError, contract_id: Option<String>) -> HostErrorInfo {
        HostErrorInfo::from_host_error(&HostError::from(error), contract_id)
    }

    #[test]
    fn contract_error_reports_type_code_and_stable_code() {
        let info = info_for(EnvError::from_contract_error(9), None);
        assert_eq!(info.error_type, "Contract");
        assert_eq!(info.code, 9);
        assert_eq!(info.code_name, None);
        assert_eq!(info.stable_code(), "Contract#9");

        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["type"], "Contract");
        assert_eq!(json["code"], 9);
        assert!(json["code_name"].is_null());
    }

    #[test]
    fn contract_error_carries_contract_id_when_known() {
        let id = soroban_env_host::xdr::ContractId(soroban_env_host::xdr::Hash([7u8; 32]));
        let info = info_for(EnvError::from_contract_error(9), Some(id.to_string()));
        assert!(info
            .contract_id
            .as_deref()
            .is_some_and(|s| s.starts_with('C')));
        assert_eq!(info.stable_code(), "Contract#9");
    }

    #[test]
    fn budget_error_reports_type_code_name_and_stable_code() {
        let info = info_for(
            EnvError::from_type_and_code(ScErrorType::Budget, ScErrorCode::ExceededLimit),
            None,
        );
        assert_eq!(info.error_type, "Budget");
        assert_eq!(info.code, 5);
        assert_eq!(info.code_name.as_deref(), Some("ExceededLimit"));
        assert_eq!(info.stable_code(), "Budget.ExceededLimit");

        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["type"], "Budget");
        assert_eq!(json["code"], 5);
        assert_eq!(json["code_name"], "ExceededLimit");
    }

    #[test]
    fn auth_error_reports_type_code_name_and_stable_code() {
        let info = info_for(
            EnvError::from_type_and_code(ScErrorType::Auth, ScErrorCode::InvalidAction),
            None,
        );
        assert_eq!(info.error_type, "Auth");
        assert_eq!(info.code, 6);
        assert_eq!(info.code_name.as_deref(), Some("InvalidAction"));
        assert_eq!(info.stable_code(), "Auth.InvalidAction");
    }
}
