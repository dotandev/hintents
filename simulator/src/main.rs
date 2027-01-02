// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

#![allow(clippy::pedantic, clippy::nursery)]
mod asset_tracker;
mod config;
mod context;
mod debug_host_fn;
mod events;
mod footprint_report;
mod gas_optimizer;
mod git_detector;
mod host;
mod indexer;
mod ipc;
mod memory;
mod profiler;
mod replay;
mod runner;
mod snapshot;
mod source_map_cache;
mod source_mapper;
mod stack_trace;
#[allow(dead_code)]
mod state;
mod storage;
mod time;
mod types;
mod vm;
mod wasm;

use crate::gas_optimizer::{BudgetMetrics, GasOptimizationAdvisor, CPU_LIMIT, MEMORY_LIMIT};
use crate::runner::HostConfig;
use crate::source_mapper::SourceMapper;
use crate::stack_trace::WasmStackTrace;
use crate::types::*;
use base64::Engine as _;
use soroban_env_host::xdr::{Operation, OperationBody};
use soroban_env_host::xdr::{ReadXdr, WriteXdr};
use std::any::Any;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{self, Read, Write};
use std::time::Duration;
use tracing_subscriber::{fmt, EnvFilter};

// Use types::SimulationRequest directly

const ERR_MEMORY_LIMIT_EXCEEDED: &str = "ERR_MEMORY_LIMIT_EXCEEDED";

fn init_logger() {
    let use_json = env::var("ERST_LOG_FORMAT")
        .map(|val| val.to_lowercase() == "json")
        .unwrap_or(false);

    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    let subscriber = fmt::Subscriber::builder()
        .with_env_filter(filter)
        .with_writer(std::io::stderr);

    if use_json {
        subscriber.json().flatten_event(true).init();
    } else {
        subscriber.compact().init();
    }
}

fn send_error(msg: String) {
    let trace = WasmStackTrace::from_host_error(&msg, None);
    let res = SimulationResponse {
        status: "error".to_string(),
        error: Some(msg),
        error_code: None,
        lcov_report: None,
        lcov_report_path: None,
        events: vec![],
        diagnostic_events: vec![],
        categorized_events: vec![],
        logs: vec![],
        flamegraph: None,
        optimization_report: None,
        budget_usage: None,
        source_location: None,
        stack_trace: Some(trace),
        wasm_offset: None,
        linear_memory_dump: None,
        asset_anomalies: vec![],
        pprof_profile: None,
        ledger_changes: vec![],
        footprint_report: None,
    };
    ipc::response::emit_response(&res);
    std::process::exit(1);
}

fn emit_runner_error(error: runner::SimHostError) {
    let error_code = if matches!(error, runner::SimHostError::Timeout { .. }) {
        "TIMEOUT"
    } else {
        "RUNNER_ERROR"
    };
    let response = SimulationResponse {
        status: "error".to_string(),
        error: Some(error.to_string()),
        error_code: Some(error_code.to_string()),
        lcov_report: None,
        lcov_report_path: None,
        events: vec![],
        diagnostic_events: vec![],
        categorized_events: vec![],
        logs: vec![],
        flamegraph: None,
        optimization_report: None,
        budget_usage: None,
        source_location: None,
        stack_trace: None,
        wasm_offset: None,
        linear_memory_dump: None,
        asset_anomalies: vec![],
        pprof_profile: None,
        ledger_changes: vec![],
        footprint_report: None,
    };
    ipc::response::emit_response(&response);
}

fn panic_info_to_string(panic_info: &(dyn Any + Send)) -> String {
    if let Some(s) = panic_info.downcast_ref::<&str>() {
        s.to_string()
    } else if let Some(s) = panic_info.downcast_ref::<String>() {
        s.clone()
    } else {
        "Unknown panic".to_string()
    }
}

fn catch_unwind_safe<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce() -> T,
{
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
        .map_err(|panic_info| panic_info_to_string(&panic_info))
}

fn emit_panic_response(
    panic_msg: String,
    source_mapper: Option<&SourceMapper>,
    harness_logs: &[String],
    lcov_report: &Option<String>,
    lcov_report_path: &Option<String>,
) {
    let mut wasm_trace = WasmStackTrace::from_panic(&panic_msg);
    if let Some(mapper) = source_mapper {
        eprintln!("Attempting to resolve sources for Panic trace...");
        wasm_trace.resolve_sources(mapper);
        if wasm_trace
            .frames
            .iter()
            .any(|f| f.source_location.is_some())
        {
            eprintln!("Source locations resolved for Panic trace.");
        } else {
            eprintln!("No source locations resolved for Panic trace.");
        }
    }

    let memory_limit_exceeded = panic_msg.contains(ERR_MEMORY_LIMIT_EXCEEDED);

    let response = SimulationResponse {
        status: "error".to_string(),
        error: Some(if memory_limit_exceeded {
            panic_msg.clone()
        } else {
            format!("Simulator panicked: {panic_msg}")
        }),
        error_code: if memory_limit_exceeded {
            Some(ERR_MEMORY_LIMIT_EXCEEDED.to_string())
        } else {
            None
        },
        lcov_report: lcov_report.clone(),
        lcov_report_path: lcov_report_path.clone(),
        events: vec![],
        diagnostic_events: vec![],
        categorized_events: vec![],
        logs: {
            let mut logs = vec![format!("PANIC: {panic_msg}")];
            logs.extend_from_slice(harness_logs);
            logs
        },
        flamegraph: None,
        optimization_report: None,
        budget_usage: None,
        source_location: None,
        stack_trace: Some(wasm_trace),
        wasm_offset: None,
        linear_memory_dump: None,
        asset_anomalies: vec![],
        pprof_profile: None,
        ledger_changes: vec![],
        footprint_report: None,
    };
    ipc::response::emit_response(&response);
}

#[derive(Default)]
struct CoverageTracker {
    invoked_functions: HashMap<String, u64>,
}

impl CoverageTracker {
    fn record_operation(&mut self, op: &Operation) {
        if let OperationBody::InvokeHostFunction(invoke_op) = &op.body {
            let function_label = match &invoke_op.host_function {
                soroban_env_host::xdr::HostFunction::InvokeContract(args) => {
                    format!("InvokeContract::{:?}", args.function_name)
                }
                other => other.name().to_string(),
            };
            let entry = self.invoked_functions.entry(function_label).or_insert(0);
            *entry = entry.saturating_add(1);
        }
    }
}

fn generate_lcov_report(coverage: &CoverageTracker, source_file: &str) -> String {
    let mut functions: Vec<(&str, u64)> = coverage
        .invoked_functions
        .iter()
        .map(|(name, count)| (name.as_str(), *count))
        .collect();
    functions.sort_by_key(|&(a, _)| a);

    let mut report = String::new();
    report.push_str("TN:simulator\n");
    report.push_str(&format!("SF:{source_file}\n"));

    for (idx, (name, _)) in functions.iter().enumerate() {
        let sanitized = name.replace(['\n', ','], "_");
        report.push_str(&format!("FN:{},{}\n", idx + 1, sanitized));
    }
    for (name, count) in &functions {
        let sanitized = name.replace(['\n', ','], "_");
        report.push_str(&format!("FNDA:{count},{sanitized}\n"));
    }

    let fnf = functions.len();
    let fnh = functions.iter().filter(|(_, count)| *count > 0).count();
    report.push_str(&format!("FNF:{fnf}\n"));
    report.push_str(&format!("FNH:{fnh}\n"));

    // Keep a minimal line section so generic LCOV consumers can parse this file.
    report.push_str("DA:1,1\n");
    report.push_str("LF:1\n");
    report.push_str("LH:1\n");
    report.push_str("end_of_record\n");
    report
}

fn load_ledger_entries(
    sim_host: &mut runner::SimHost,
    entries: &HashMap<String, String>,
    replay_sequence: Option<u32>,
) -> Result<usize, String> {
    crate::state::load_ledger_entries(sim_host, entries, replay_sequence).map_err(|e| e.to_string())
}

/// What replaying a transaction's operations produced.
#[derive(Debug, Default)]
struct ExecutionOutput {
    logs: Vec<String>,
    /// TTL entries written by `ExtendFootprintTtl` and `RestoreFootprint`.
    ledger_changes: Vec<storage::TtlChange>,
}

fn log_ttl_changes(logs: &mut Vec<String>, op_name: &str, changes: &[storage::TtlChange]) {
    if changes.is_empty() {
        logs.push(format!("{op_name}: no TTL entries changed"));
        return;
    }
    logs.push(format!("{op_name}: {} TTL entries changed", changes.len()));
    for change in changes {
        let before = change
            .live_until_before
            .map_or_else(|| "none".to_string(), |seq| seq.to_string());
        logs.push(format!(
            "  {}: live_until {} -> {}",
            change.key_hash, before, change.live_until_after
        ));
    }
}

fn execute_operations(
    sim_host: &mut runner::SimHost,
    operations: &[Operation],
    footprint: Option<&soroban_env_host::xdr::LedgerFootprint>,
    tx_source: &soroban_env_host::xdr::AccountId,
    request: &SimulationRequest,
    coverage: &mut CoverageTracker,
) -> Result<ExecutionOutput, crate::runner::SimHostError> {
    // Signatures can only be checked against the real network id; without
    // the passphrase, record authorization instead of failing every
    // address-credential entry on its signature.
    let enforce_auth = request.network_passphrase.is_some();
    let mut logs = Vec::new();
    let mut ledger_changes = Vec::new();
    sim_host.check_memory_limit();
    for op in operations {
        coverage.record_operation(op);
        match &op.body {
            OperationBody::InvokeHostFunction(invoke_op) => {
                logs.push("Executing InvokeHostFunction...".to_string());

                // Reject over-deep authorization trees before executing anything.
                host::verify_contract_auth(&invoke_op.auth)
                    .map_err(crate::runner::SimHostError::from)?;

                // Check for signature verification mock
                if let Some(mock_result) =
                    check_signature_verification_mocks(request, &invoke_op.host_function)
                {
                    logs.push(format!("Mock signature verification: {:?}", mock_result));
                    if !mock_result {
                        return Err(crate::runner::SimHostError::Host(
                            soroban_env_host::HostError::from((
                                soroban_env_host::xdr::ScErrorType::Context,
                                soroban_env_host::xdr::ScErrorCode::InvalidInput,
                            )),
                        ));
                    }
                }

                sim_host.prepare_invocation(
                    replay::operation_source_account(op.source_account.as_ref(), tx_source),
                    invoke_op.auth.to_vec(),
                    enforce_auth,
                )?;
                let val = sim_host.invoke_function(invoke_op.host_function.clone())?;
                logs.push(format!("Result: {val:?}"));
                sim_host.check_memory_limit();
            }
            OperationBody::ExtendFootprintTtl(extend_op) => {
                const OP: &str = storage::EXTEND_FOOTPRINT_TTL;
                logs.push(format!(
                    "Executing {OP} (extend_to = {})...",
                    extend_op.extend_to
                ));
                let footprint = footprint
                    .ok_or(storage::FootprintOpError::MissingFootprint { operation: OP })?;
                let changes = sim_host.extend_footprint_ttl(footprint, extend_op.extend_to)?;
                log_ttl_changes(&mut logs, OP, &changes);
                ledger_changes.extend(changes);
                sim_host.check_memory_limit();
            }
            OperationBody::RestoreFootprint(_) => {
                const OP: &str = storage::RESTORE_FOOTPRINT;
                logs.push(format!("Executing {OP}..."));
                let footprint = footprint
                    .ok_or(storage::FootprintOpError::MissingFootprint { operation: OP })?;
                let changes = sim_host.restore_footprint(footprint)?;
                log_ttl_changes(&mut logs, OP, &changes);
                ledger_changes.extend(changes);
                sim_host.check_memory_limit();
            }
            _ => {
                logs.push(format!(
                    "Skipping {}: classic operation, not replayed",
                    op.body.name()
                ));
                sim_host.check_memory_limit();
            }
        }
    }
    Ok(ExecutionOutput {
        logs,
        ledger_changes,
    })
}

/// Compares the transaction's declared footprint with the keys the host
/// touched (see [`footprint_report`]). Only for a single
/// `InvokeHostFunction` operation with a declared footprint; `None` when
/// there is nothing to report or the recording run fails.
fn build_footprint_report(
    sim_host: &runner::SimHost,
    envelope: &soroban_env_host::xdr::TransactionEnvelope,
    operations: &[Operation],
    tx_source: &soroban_env_host::xdr::AccountId,
    request: &SimulationRequest,
    outcome: footprint_report::ReplayOutcome,
) -> Option<footprint_report::FootprintReport> {
    let declared = replay::declared_footprint(envelope);
    if declared.is_empty() {
        return None;
    }
    let [op] = operations else {
        return None;
    };
    let OperationBody::InvokeHostFunction(invoke_op) = &op.body else {
        return None;
    };
    // Mirror the replay: enforce authorization only with the real network id.
    let enforce_auth = request.network_passphrase.is_some();
    let source = replay::operation_source_account(op.source_account.as_ref(), tx_source);
    let recorded = match sim_host.record_footprint(
        &invoke_op.host_function,
        &source,
        enforce_auth.then(|| invoke_op.auth.to_vec()),
    ) {
        Ok(footprint) => footprint,
        Err(error) => {
            tracing::warn!(%error, "footprint recording run failed; no footprint report");
            return None;
        }
    };
    let report = footprint_report::compare_footprints(&declared, &recorded, outcome, !enforce_auth);
    (!report.is_empty()).then_some(report)
}

fn rollback_failed_execution(
    sim_host: &mut runner::SimHost,
    before: &snapshot::LedgerSnapshot,
    failed: bool,
) -> Result<(), runner::SimHostError> {
    if failed {
        sim_host.restore_from_snapshot(before)?;
    }
    Ok(())
}

/// Encode an ScVal to base64-encoded XDR, matching Soroban CLI output format.
fn scval_to_xdr_base64(val: &soroban_env_host::xdr::ScVal) -> String {
    base64::engine::general_purpose::STANDARD.encode(
        val.to_xdr(soroban_env_host::xdr::Limits::none())
            .unwrap_or_default(),
    )
}

/// Encode a host event as base64 `DiagnosticEvent` XDR, the form SDKs decode
/// with `xdr.DiagnosticEvent.fromXDR`.
fn event_to_xdr_base64(event: &soroban_env_host::events::HostEvent) -> String {
    let diagnostic = soroban_env_host::xdr::DiagnosticEvent {
        in_successful_contract_call: !event.failed_call,
        event: event.event.clone(),
    };
    base64::engine::general_purpose::STANDARD.encode(
        diagnostic
            .to_xdr(soroban_env_host::xdr::Limits::none())
            .unwrap_or_default(),
    )
}

/// Encode a contract ID to lowercase hex, matching Soroban CLI output format.
fn contract_id_to_hex(id: &soroban_env_host::xdr::ContractId) -> String {
    hex::encode(&id.0 .0[..])
}

fn transaction_fee_stroops(envelope: &soroban_env_host::xdr::TransactionEnvelope) -> u64 {
    match envelope {
        soroban_env_host::xdr::TransactionEnvelope::Tx(tx_v1) => tx_v1.tx.fee as u64,
        soroban_env_host::xdr::TransactionEnvelope::TxV0(tx_v0) => tx_v0.tx.fee as u64,
        soroban_env_host::xdr::TransactionEnvelope::TxFeeBump(bump) => bump.tx.fee as u64,
    }
}

fn mocked_required_fee_stroops(
    request: &SimulationRequest,
    operations_count: usize,
    cpu_insns: u64,
    mem_bytes: u64,
) -> Option<u64> {
    let mut required_fee = 0u64;
    let mut enabled = false;

    if let Some(base_fee) = request.mock_base_fee {
        enabled = true;
        required_fee =
            required_fee.saturating_add((base_fee as u64).saturating_mul(operations_count as u64));
    }

    if let Some(gas_price) = request.mock_gas_price {
        enabled = true;
        // Keep the unit small enough to be predictable in local replay while still driven by observed usage.
        let cpu_units = cpu_insns.saturating_add(9_999) / 10_000;
        let mem_units = mem_bytes.saturating_add(1_023) / 1_024;
        let resource_units = cpu_units.saturating_add(mem_units).max(1);
        required_fee = required_fee.saturating_add(gas_price.saturating_mul(resource_units));
    }

    if enabled {
        Some(required_fee)
    } else {
        None
    }
}

fn check_signature_verification_mocks(
    request: &SimulationRequest,
    host_function: &soroban_env_host::xdr::HostFunction,
) -> Option<bool> {
    // Check if signature verification mocking is enabled
    let mock_result = request.mock_signature_verification?;

    // Check if the function name contains signature verification related terms
    let function_name = host_function.name();
    if function_name.contains("Verify")
        || function_name.contains("Signature")
        || function_name.contains("Ed25519")
    {
        Some(mock_result)
    } else {
        None
    }
}

fn categorize_events(
    events: &soroban_env_host::events::Events,
    cpu: Option<u64>,
    mem: Option<u64>,
) -> Vec<CategorizedEvent> {
    events
        .0
        .iter()
        .map(|e| {
            let category = match e.event.type_ {
                soroban_env_host::xdr::ContractEventType::Contract => "Contract",
                soroban_env_host::xdr::ContractEventType::System => "System",
                soroban_env_host::xdr::ContractEventType::Diagnostic => "Diagnostic",
            }
            .to_string();

            let contract_id = e.event.contract_id.as_ref().map(|id| format!("{id:?}"));
            let (topics, data) = match &e.event.body {
                soroban_env_host::xdr::ContractEventBody::V0(v0) => {
                    let topics = v0
                        .topics
                        .iter()
                        .map(|t| format!("{t:?}"))
                        .collect::<Vec<String>>();
                    let data = format!("{:?}", v0.data);
                    (topics, data)
                }
            };

            let wasm_instruction = extract_wasm_instruction(&topics, &data);
            let metadata = events::build_snapshot_metadata(0, topics.len() as u32);
            let snapshot_id = Some(metadata.id.clone());
            CategorizedEvent {
                category,
                event: DiagnosticEvent {
                    event_type: match e.event.type_ {
                        soroban_env_host::xdr::ContractEventType::Contract => {
                            "contract".to_string()
                        }
                        soroban_env_host::xdr::ContractEventType::System => "system".to_string(),
                        soroban_env_host::xdr::ContractEventType::Diagnostic => {
                            "diagnostic".to_string()
                        }
                    },
                    contract_id,
                    topics,
                    data,
                    wasm_instruction,
                    in_successful_contract_call: !e.failed_call,
                    cpu,
                    mem,
                    snapshot_id,
                    snapshot_metadata: Some(metadata),
                },
            }
        })
        .collect()
}

/// Main entry point for the erst simulator.
///
/// Reads a JSON `SimulationRequest` from stdin,
/// initializes a Soroban host environment, and outputs a JSON
/// `SimulationResponse` with simulation results or errors.
///
/// # Panics
///
/// May panic if JSON serialization of the response fails (should not happen
/// with valid `SimulationResponse` structures).
/// Folded stacks for the `--profile` flamegraph: CPU instructions charged to
/// each host cost type (Wasm execution, memory, crypto, serialization, host
/// objects), grouped into broad areas, so the graph shows where the budget
/// went. Cost types that charged nothing are left out. Falls back to a single
/// total when the host's per-type trackers are unavailable.
fn budget_folded_stacks(budget: &soroban_env_host::budget::Budget, cpu_insns: u64) -> String {
    use soroban_env_host::xdr::ContractCostType;

    let mut folded = String::new();
    for ty in ContractCostType::VARIANTS {
        let Ok(tracker) = budget.get_tracker(ty) else {
            continue;
        };
        if tracker.cpu == 0 {
            continue;
        }
        let name = ty.name();
        let area = cost_type_area(name);
        let cpu = tracker.cpu;
        folded.push_str(&format!("budget;{area};{name} {cpu}\n"));
    }
    if folded.is_empty() {
        folded = format!("budget;total {cpu_insns}\n");
    }
    folded
}

/// Broad area a host cost type belongs to, from its XDR name.
fn cost_type_area(name: &str) -> &'static str {
    const CRYPTO: [&str; 12] = [
        "Sha256", "Keccak", "Ed25519", "Ecdsa", "Secp256", "Bls12", "Bn254", "Poseidon", "Recover",
        "Verify", "Sec1", "MlDsa",
    ];
    if name.starts_with("Wasm")
        || name.starts_with("Vm")
        || name.starts_with("Parse")
        || name.starts_with("Instantiate")
    {
        "wasm"
    } else if name.starts_with("Mem") {
        "memory"
    } else if CRYPTO.iter().any(|k| name.contains(k)) {
        "crypto"
    } else if name.starts_with("Val") {
        "serialization"
    } else {
        "host"
    }
}

fn main() {
    init_logger();

    tracing::info!(event = "simulator_started", "Simulator initializing...");

    let mut buffer = String::new();
    if let Err(e) = io::stdin().read_to_string(&mut buffer) {
        let res = SimulationResponse {
            status: "error".to_string(),
            error: Some(format!("Failed to read stdin: {e}")),
            error_code: None,
            lcov_report: None,
            lcov_report_path: None,
            events: vec![],
            diagnostic_events: vec![],
            categorized_events: vec![],
            logs: vec![],
            flamegraph: None,
            optimization_report: None,
            budget_usage: None,
            source_location: None,
            stack_trace: None,
            wasm_offset: None,
            linear_memory_dump: None,
            asset_anomalies: vec![],
            pprof_profile: None,
            ledger_changes: vec![],
            footprint_report: None,
        };
        tracing::error!("Failed to read stdin: {}", e);
        ipc::response::emit_response(&res);
        return;
    }

    if !runner::is_timeout_worker() {
        let timeout = env::var("ERST_SIM_TIMEOUT_MS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .map(Duration::from_millis)
            .unwrap_or_else(|| runner::RunnerConfig::default().timeout());
        let config = runner::RunnerConfig::default().with_timeout(timeout);

        match runner::run_request_with_timeout(&buffer, config) {
            Ok(output) => {
                if let Err(error) = io::stdout().lock().write_all(&output.stdout) {
                    eprintln!("failed to forward simulator response: {error}");
                    std::process::exit(1);
                }
                if !output.status.success() {
                    std::process::exit(output.status.code().unwrap_or(1));
                }
            }
            Err(error) => {
                emit_runner_error(error);
                std::process::exit(1);
            }
        }
        return;
    }

    let mut pprof_guard = profiler::PprofGuard::start(99);

    let request: SimulationRequest = match serde_json::from_str(&buffer) {
        Ok(req) => req,
        Err(e) => {
            let pprof_b64 = pprof_guard
                .stop()
                .map(|bytes| base64::engine::general_purpose::STANDARD.encode(&bytes));
            let res = SimulationResponse {
                status: "error".to_string(),
                error: Some(format!("Invalid JSON: {e}")),
                error_code: None,
                lcov_report: None,
                lcov_report_path: None,
                events: vec![],
                diagnostic_events: vec![],
                categorized_events: vec![],
                logs: vec![],
                flamegraph: None,
                optimization_report: None,
                budget_usage: None,
                source_location: None,
                stack_trace: None,
                wasm_offset: None,
                linear_memory_dump: None,
                asset_anomalies: vec![],
                pprof_profile: pprof_b64,
                ledger_changes: vec![],
                footprint_report: None,
            };
            ipc::response::emit_response(&res);
            return;
        }
    };

    let mut harness_ctx = context::HarnessContext::default();
    let harness_logs = match harness_ctx.apply_control_command(&request) {
        Ok(logs) => logs,
        Err(e) => {
            send_error(format!("Harness context error: {}", e));
            return;
        }
    };

    let envelope = match base64::engine::general_purpose::STANDARD.decode(&request.envelope_xdr) {
        Ok(bytes) => match soroban_env_host::xdr::TransactionEnvelope::from_xdr(
            bytes,
            // Depth-bounded: a crafted, deeply nested authorization tree must
            // fail to parse rather than overflow the stack during decoding.
            host::untrusted_xdr_limits(),
        ) {
            Ok(env) => env,
            Err(e) => {
                send_error(format!("Failed to parse Envelope XDR: {}", e));
                return;
            }
        },
        Err(e) => {
            send_error(format!("Failed to decode Envelope Base64: {}", e));
            return;
        }
    };

    // Validate ResultMeta XDR is well-formed base64. Ledger-entry extraction
    // from it already happens on the Go side (rpc.ExtractPostStateLedgerEntries,
    // ResolveReplayState) before the request reaches here, so this is a
    // diagnostic check only — nothing in this process consumes the decoded
    // TransactionMeta.
    if request.result_meta_xdr.is_empty() {
        tracing::warn!("ResultMetaXdr is empty; host storage will be empty");
    } else if let Err(e) =
        base64::engine::general_purpose::STANDARD.decode(&request.result_meta_xdr)
    {
        tracing::warn!(
            "Failed to decode ResultMeta base64, proceeding with empty storage: {}",
            e
        );
    }

    // Initialize source mapper if WASM is provided
    let source_mapper = if let Some(wasm_base64) = &request.contract_wasm {
        match base64::engine::general_purpose::STANDARD.decode(wasm_base64) {
            Ok(wasm_bytes) => {
                if let Err(e) = vm::enforce_soroban_compatibility(&wasm_bytes) {
                    return send_error(format!("Strict VM enforcement failed: {}", e));
                }
                let mapper = SourceMapper::new_with_options(wasm_bytes, request.no_cache);
                if mapper.has_debug_symbols() {
                    tracing::info!("Debug symbols found in WASM");
                    Some(mapper)
                } else {
                    tracing::info!("No debug symbols found in WASM");
                    None
                }
            }
            Err(e) => {
                tracing::warn!("Failed to decode WASM base64: {}", e);
                None
            }
        }
    } else {
        None
    };

    // Initialize Host
    let host_config = HostConfig::default()
        .with_calibration(request.resource_calibration.clone())
        .with_memory_limit(request.memory_limit);
    let mut sim_host = runner::SimHost::new(host_config);
    if let Err(e) = sim_host.apply_request_ledger_context(&request) {
        send_error(format!("Failed to set ledger context: {e}"));
        return;
    }

    // Populate Host Storage
    // Populate Host Storage — resolve ledger entries (plain or zstd-compressed).
    let resolved_entries: Option<std::collections::HashMap<String, String>> =
        if let Some(b64) = &request.ledger_entries_zstd {
            match ipc::decompress::decompress_ledger_entries(b64) {
                Ok(entries) => Some(entries),
                Err(e) => {
                    send_error(format!("Failed to decompress ledger entries: {e}"));
                    return;
                }
            }
        } else {
            request.ledger_entries.clone()
        };

    let mut loaded_entries_count = 0;
    if let Some(entries) = &resolved_entries {
        match load_ledger_entries(&mut sim_host, entries, request.ledger_sequence) {
            Ok(count) => {
                loaded_entries_count = count;
            }
            Err(err) => {
                send_error(err);
                return;
            }
        }
    }
    // Enforce the transaction's declared footprint (read-only vs read-write,
    // keys it was about to create) the way stellar-core does.
    let declared_footprint = replay::declared_footprint(&envelope);
    if !declared_footprint.is_empty() {
        if let Err(e) = sim_host.set_declared_footprint(declared_footprint) {
            send_error(format!("Failed to apply the transaction footprint: {e}"));
            return;
        }
    }
    let tx_source = replay::transaction_source_account(&envelope);

    let operations = match &envelope {
        soroban_env_host::xdr::TransactionEnvelope::Tx(tx_v1) => &tx_v1.tx.operations,
        soroban_env_host::xdr::TransactionEnvelope::TxV0(tx_v0) => &tx_v0.tx.operations,
        soroban_env_host::xdr::TransactionEnvelope::TxFeeBump(bump) => match &bump.tx.inner_tx {
            soroban_env_host::xdr::FeeBumpTransactionInnerTx::Tx(tx_v1) => &tx_v1.tx.operations,
        },
    };

    // A multi-operation transaction must be atomic even if a later operation
    // fails after an earlier one has changed the host's storage.
    let transaction_snapshot = match sim_host.capture_snapshot() {
        Ok(snapshot) => snapshot,
        Err(error) => {
            send_error(format!("Failed to snapshot transaction state: {error}"));
            return;
        }
    };

    // Wrap the operation execution in panic protection.
    let mut coverage = CoverageTracker::default();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        execute_operations(
            &mut sim_host,
            operations,
            replay::soroban_footprint(&envelope),
            &tx_source,
            &request,
            &mut coverage,
        )
    }));

    let mut lcov_report = None;
    let mut lcov_report_path = None;

    let budget_result = catch_unwind_safe(|| {
        let budget = sim_host.inner.budget_cloned();
        let cpu_insns = budget.get_cpu_insns_consumed().unwrap_or(0);
        let mem_bytes = budget.get_mem_bytes_consumed().unwrap_or(0);
        (budget, cpu_insns, mem_bytes)
    });

    // Capture resource use before discarding the failed host. This also runs
    // when budget inspection panics, so no error path leaves mutated state.
    if let Err(error) = rollback_failed_execution(
        &mut sim_host,
        &transaction_snapshot,
        !matches!(&result, Ok(Ok(_))) || budget_result.is_err(),
    ) {
        send_error(format!("Failed to roll back transaction state: {error}"));
        return;
    }

    // Runs after the rollback: the recording pass starts from the pre-state.
    let replay_footprint_report = match &result {
        Ok(Ok(_)) => Some(footprint_report::ReplayOutcome::Succeeded),
        Ok(Err(_)) => Some(footprint_report::ReplayOutcome::Failed),
        Err(_) => None,
    }
    .and_then(|outcome| {
        build_footprint_report(
            &sim_host, &envelope, operations, &tx_source, &request, outcome,
        )
    });

    let (budget, cpu_insns, mem_bytes) = match budget_result {
        Ok(values) => values,
        Err(panic_msg) => {
            emit_panic_response(
                panic_msg,
                source_mapper.as_ref(),
                &harness_logs,
                &lcov_report,
                &lcov_report_path,
            );
            return;
        }
    };

    let cpu_usage_percent = (cpu_insns as f64 / CPU_LIMIT as f64) * 100.0;
    let memory_usage_percent = (mem_bytes as f64 / MEMORY_LIMIT as f64) * 100.0;

    let budget_usage = BudgetUsage {
        cpu_instructions: cpu_insns,
        memory_bytes: mem_bytes,
        operations_count: operations.len(),
        cpu_limit: CPU_LIMIT,
        memory_limit: MEMORY_LIMIT,
        cpu_usage_percent,
        memory_usage_percent,
    };

    let optimization_report = if request.enable_optimization_advisor {
        let advisor = GasOptimizationAdvisor::new();
        let metrics = BudgetMetrics {
            cpu_instructions: budget_usage.cpu_instructions,
            memory_bytes: budget_usage.memory_bytes,
            total_operations: budget_usage.operations_count,
        };
        Some(advisor.analyze(&metrics))
    } else {
        None
    };

    let mut pprof_profile_b64 = None;
    if let Some(ref output_path) = request.pprof_output_path {
        if let Some(bytes) = pprof_guard.stop() {
            if let Err(e) = profiler::write_file(&bytes, output_path.as_ref()) {
                eprintln!("Failed to write pprof file: {e}");
            } else {
                tracing::info!(event = "pprof_written", path = %output_path, "pprof profile written");
                pprof_profile_b64 = Some(base64::engine::general_purpose::STANDARD.encode(&bytes));
            }
        }
    }

    let mut flamegraph_svg = None;
    if request.profile.unwrap_or(false) {
        let folded_data = budget_folded_stacks(&budget, cpu_insns);
        let mut result_vec = Vec::new();
        let mut options = inferno::flamegraph::Options::default();
        options.title = "CPU instructions by host cost type".to_string();
        options.count_name = "instructions".to_string();

        if let Err(e) =
            inferno::flamegraph::from_reader(&mut options, folded_data.as_bytes(), &mut result_vec)
        {
            tracing::warn!("Failed to generate flamegraph: {}", e);
            eprintln!("Failed to generate flamegraph: {e}");
        } else {
            flamegraph_svg = Some(String::from_utf8_lossy(&result_vec).to_string());
        }
    }

    if request.enable_coverage {
        let source_file = request
            .wasm_path
            .clone()
            .unwrap_or_else(|| "contract.wasm".to_string());
        let report = generate_lcov_report(&coverage, &source_file);
        if let Some(path) = request.coverage_lcov_path.clone() {
            match fs::write(&path, &report) {
                Ok(()) => {
                    lcov_report_path = Some(path);
                }
                Err(e) => {
                    eprintln!("Failed to write LCOV report: {e}");
                }
            }
        }
        lcov_report = Some(report);
    }

    let diagnostic_events: Vec<DiagnosticEvent> = vec![];

    match result {
        Ok(Ok(exec_output)) => {
            let ExecutionOutput {
                logs: exec_logs,
                ledger_changes,
            } = exec_output;
            let mut asset_tracker = asset_tracker::AssetTracker::new(
                request.enable_asset_safety,
                resolved_entries.as_ref(),
            );

            // The Debug text of each event is only useful to a person reading a
            // verbose run, so it goes to the logs and only at debug level.
            let verbose_events = tracing::enabled!(tracing::Level::DEBUG);
            let mut event_debug_logs: Vec<String> = Vec::new();

            let (events, diagnostic_events): (Vec<String>, Vec<DiagnosticEvent>) =
                match catch_unwind_safe(|| sim_host.events().map_err(|err| format!("{err:?}"))) {
                    Ok(Ok(evs)) => {
                        let mut raw_events: Vec<String> = Vec::with_capacity(evs.0.len());
                        let diag_events: Vec<DiagnosticEvent> = (evs.0)
                            .iter()
                            .map(|event| {
                                asset_tracker.record_event(event);

                                let event_type = match event.event.type_ {
                                    soroban_env_host::xdr::ContractEventType::Contract => {
                                        "contract".to_string()
                                    }
                                    soroban_env_host::xdr::ContractEventType::System => {
                                        "system".to_string()
                                    }
                                    soroban_env_host::xdr::ContractEventType::Diagnostic => {
                                        "diagnostic".to_string()
                                    }
                                };

                                let contract_id =
                                    event.event.contract_id.as_ref().map(contract_id_to_hex);

                                let (topics, data) = match &event.event.body {
                                    soroban_env_host::xdr::ContractEventBody::V0(v0) => {
                                        let topics: Vec<String> =
                                            v0.topics.iter().map(scval_to_xdr_base64).collect();
                                        let data = scval_to_xdr_base64(&v0.data);

                                        (topics, data)
                                    }
                                };

                                let wasm_instruction = extract_wasm_instruction(&topics, &data);
                                let metadata =
                                    events::build_snapshot_metadata(cpu_insns, topics.len() as u32);
                                raw_events.push(event_to_xdr_base64(event));
                                if verbose_events {
                                    event_debug_logs.push(format!("[event] {event:?}"));
                                }
                                DiagnosticEvent {
                                    event_type,
                                    contract_id,
                                    topics,
                                    data,
                                    in_successful_contract_call: !event.failed_call,
                                    snapshot_id: Some(metadata.id.clone()),
                                    snapshot_metadata: Some(metadata),
                                    wasm_instruction,
                                    cpu: Some(cpu_insns),
                                    mem: Some(mem_bytes),
                                }
                            })
                            .collect();
                        (raw_events, diag_events)
                    }
                    Ok(Err(err_msg)) => {
                        emit_panic_response(
                            format!("Host event retrieval failed: {err_msg}"),
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                    Err(panic_msg) => {
                        emit_panic_response(
                            panic_msg,
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                };

            let categorized_events =
                match catch_unwind_safe(|| sim_host.events().map_err(|err| format!("{err:?}"))) {
                    Ok(Ok(evs)) => categorize_events(&evs, Some(cpu_insns), Some(mem_bytes)),
                    Ok(Err(err_msg)) => {
                        emit_panic_response(
                            format!("Host event retrieval failed: {err_msg}"),
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                    Err(panic_msg) => {
                        emit_panic_response(
                            panic_msg,
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                };

            let mut final_logs = vec![
                format!("Host Initialized with Budget: {:?}", budget),
                format!("Loaded {} Ledger Entries", loaded_entries_count),
                format!("Captured {} diagnostic events", diagnostic_events.len()),
                format!("CPU Instructions Used: {}", cpu_insns),
                format!("Memory Bytes Used: {}", mem_bytes),
            ];
            final_logs.extend(harness_logs.clone());
            if let Some(first) = diagnostic_events.first() {
                if let Some(snapshot_id) = &first.snapshot_id {
                    final_logs.push(format!("First linked SnapshotID: {snapshot_id}"));
                }
            }
            let contract_debug_logs: Vec<String> =
                match catch_unwind_safe(|| sim_host.events().map_err(|err| format!("{err:?}"))) {
                    Ok(Ok(evs)) => debug_host_fn::extract_debug_logs(&evs)
                        .into_iter()
                        .map(|msg| format!("[debug] {}", msg))
                        .collect(),
                    Ok(Err(err_msg)) => {
                        emit_panic_response(
                            format!("Host event retrieval failed: {err_msg}"),
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                    Err(panic_msg) => {
                        emit_panic_response(
                            panic_msg,
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                };
            final_logs.extend(contract_debug_logs);
            final_logs.extend(event_debug_logs);
            final_logs.extend(exec_logs);

            if let Some(required_fee) = mocked_required_fee_stroops(
                &request,
                operations.as_slice().len(),
                cpu_insns,
                mem_bytes,
            ) {
                let declared_fee = transaction_fee_stroops(&envelope);
                final_logs.push(format!(
                    "Mock fee check: declared={} required={}",
                    declared_fee, required_fee
                ));

                if declared_fee < required_fee {
                    let response = SimulationResponse {
                        status: "error".to_string(),
                        error: Some(format!(
                            "insufficient fee (mocked): declared {} stroops, required {} stroops",
                            declared_fee, required_fee
                        )),
                        error_code: None,
                        lcov_report: lcov_report.clone(),
                        lcov_report_path: lcov_report_path.clone(),
                        events,
                        diagnostic_events,
                        categorized_events,
                        logs: final_logs,
                        flamegraph: flamegraph_svg,
                        optimization_report,
                        budget_usage: Some(budget_usage),
                        source_location: None,
                        stack_trace: None,
                        wasm_offset: None,
                        linear_memory_dump: None,
                        asset_anomalies: vec![],
                        pprof_profile: pprof_profile_b64.clone(),
                        ledger_changes: vec![],
                        footprint_report: None,
                    };

                    ipc::response::emit_response(&response);
                    return;
                }
            }

            let response = SimulationResponse {
                status: "success".to_string(),
                error: None,
                error_code: None,
                lcov_report,
                lcov_report_path,
                events,
                diagnostic_events,
                categorized_events,
                logs: final_logs,
                flamegraph: flamegraph_svg,
                optimization_report,
                budget_usage: Some(budget_usage),
                stack_trace: None,
                wasm_offset: None,
                source_location: None,
                linear_memory_dump: None,
                asset_anomalies: asset_tracker.finalize(),
                pprof_profile: pprof_profile_b64.clone(),
                ledger_changes,
                footprint_report: replay_footprint_report,
            };

            ipc::response::emit_response(&response);
        }
        Ok(Err(host_error)) => {
            // Host error during execution (e.g., contract trap, validation failure)
            let error_debug = format!("{:?}", host_error);
            let _error_msg = format!("{:?}", host_error);
            let decoded_msg = decode_error(&error_debug);

            let wasm_trace = WasmStackTrace::from_host_error(&error_debug, source_mapper.as_ref());

            if wasm_trace
                .frames
                .iter()
                .any(|f| f.source_location.is_some())
            {
                eprintln!("Source locations resolved for HostError trace.");
            } else {
                eprintln!("No source locations resolved for HostError trace.");
            }

            let trace_display = wasm_trace.display();

            let _structured_error = StructuredError {
                error_type: "HostError".to_string(),
                message: decoded_msg.clone(),
                details: Some(format!(
                    "Contract execution failed with host error: {}",
                    decoded_msg
                )),
            };

            let _source_location = wasm_trace.offset().and_then(|offset| {
                source_mapper
                    .as_ref()
                    .and_then(|m| m.map_wasm_offset_to_source(offset))
            });

            let _final_logs = [
                format!("Host execution failed: {:?}", decoded_msg),
                format!("Trace: {}", trace_display),
                format!("Host Budget at failure: {:?}", budget),
                format!("CPU Instructions Used: {}", cpu_insns),
                format!("Memory Bytes Used: {}", mem_bytes),
            ];

            let _categorized_events =
                match catch_unwind_safe(|| sim_host.events().map_err(|err| format!("{err:?}"))) {
                    Ok(Ok(evs)) => categorize_events(&evs, Some(cpu_insns), Some(mem_bytes)),
                    Ok(Err(err_msg)) => {
                        emit_panic_response(
                            format!("Host event retrieval failed: {err_msg}"),
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                    Err(panic_msg) => {
                        emit_panic_response(
                            panic_msg,
                            source_mapper.as_ref(),
                            &harness_logs,
                            &lcov_report,
                            &lcov_report_path,
                        );
                        return;
                    }
                };

            // Heuristic to ignore Rust stdlib panic wrappers and find the actual source point
            let mut user_panic_point = None;
            for event in &diagnostic_events {
                let mut combined_text = event.data.clone();
                for topic in &event.topics {
                    combined_text.push(' ');
                    combined_text.push_str(topic);
                }

                if combined_text.contains("panicked")
                    || combined_text.contains("Error")
                    || combined_text.contains("Trap")
                {
                    // Ignore known Rust stdlib wrappers commonly seen in Backtrace/Diagnostic events
                    if combined_text.contains("core/src/panicking.rs")
                        || combined_text.contains("core::panicking")
                        || combined_text.contains("rust_begin_unwind")
                        || combined_text.contains("std::rt::lang_start")
                        || combined_text.contains("compiler_builtins")
                        || combined_text.contains("rustc_std_workspace")
                    {
                        continue;
                    }

                    // Look for common user paths (like src/lib.rs, etc)
                    if combined_text.contains(".rs") && !combined_text.contains("soroban-env-host")
                    {
                        user_panic_point = Some(combined_text.replace("\"", ""));
                        // Break after finding the first valid panic point so we don't overwrite it with deeper arbitrary ones
                        break;
                    }
                }
            }

            let details = if let Some(ref point) = user_panic_point {
                format!(
                    "Contract execution failed with host error: {:?}. Panic point: {}",
                    host_error, point
                )
            } else {
                format!(
                    "Contract execution failed with host error: {:?}",
                    host_error
                )
            };

            let structured_error = StructuredError {
                error_type: "HostError".to_string(),
                message: format!("{:?}", host_error),
                details: Some(details),
            };

            let error_msg = format!("{:?}", host_error);
            let wasm_offset = extract_wasm_offset(&error_msg);

            let source_location =
                if let (Some(offset), Some(mapper)) = (wasm_offset, &source_mapper) {
                    mapper.map_wasm_offset_to_source(offset)
                } else {
                    None
                };

            let error_msg = format!("{:?}", host_error);
            let wasm_offset = extract_wasm_offset(&error_msg);

            let response = SimulationResponse {
                status: "error".to_string(),
                error: Some(
                    serde_json::to_string(&structured_error).unwrap_or_else(|e| {
                        eprintln!("Failed to serialize structured error: {}", e);
                        format!("Internal error during error serialization: {}", e)
                    }),
                ),
                error_code: None,
                lcov_report: lcov_report.clone(),
                lcov_report_path: lcov_report_path.clone(),
                events: vec![],
                diagnostic_events: vec![],
                categorized_events: vec![],
                logs: {
                    let mut logs = vec![format!("Stack trace:\n{}", trace_display)];
                    logs.extend(harness_logs.clone());
                    logs
                },
                flamegraph: None,
                optimization_report: None,
                budget_usage: None,
                source_location,
                stack_trace: Some(wasm_trace),
                wasm_offset,
                linear_memory_dump: None,
                asset_anomalies: vec![],
                pprof_profile: pprof_profile_b64.clone(),
                ledger_changes: vec![],
                footprint_report: replay_footprint_report,
            };
            ipc::response::emit_response(&response);
        }
        Err(panic_info) => {
            let panic_msg = if let Some(s) = panic_info.downcast_ref::<&str>() {
                s.to_string()
            } else if let Some(s) = panic_info.downcast_ref::<String>() {
                s.clone()
            } else {
                "Unknown panic".to_string()
            };

            let mut wasm_trace = WasmStackTrace::from_panic(&panic_msg);
            if let Some(ref mapper) = source_mapper {
                eprintln!("Attempting to resolve sources for Panic trace...");
                wasm_trace.resolve_sources(mapper);
                if wasm_trace
                    .frames
                    .iter()
                    .any(|f| f.source_location.is_some())
                {
                    eprintln!("Source locations resolved for Panic trace.");
                } else {
                    eprintln!("No source locations resolved for Panic trace.");
                }
            }
            let memory_limit_exceeded = panic_msg.contains(ERR_MEMORY_LIMIT_EXCEEDED);

            let response = SimulationResponse {
                status: "error".to_string(),
                error: Some(if memory_limit_exceeded {
                    panic_msg.clone()
                } else {
                    format!("Simulator panicked: {panic_msg}")
                }),
                error_code: if memory_limit_exceeded {
                    Some(ERR_MEMORY_LIMIT_EXCEEDED.to_string())
                } else {
                    None
                },
                lcov_report: lcov_report.clone(),
                lcov_report_path: lcov_report_path.clone(),
                events: vec![],
                diagnostic_events: vec![],
                categorized_events: vec![],
                logs: {
                    let mut logs = vec![format!("PANIC: {}", panic_msg)];
                    logs.extend(harness_logs.clone());
                    logs
                },
                flamegraph: None,
                optimization_report: None,
                budget_usage: None,
                source_location: None,
                stack_trace: Some(wasm_trace),
                wasm_offset: None,
                linear_memory_dump: None,
                asset_anomalies: vec![],
                pprof_profile: pprof_profile_b64.clone(),
                ledger_changes: vec![],
                footprint_report: None,
            };
            ipc::response::emit_response(&response);
        }
    }
}

fn extract_wasm_instruction(topics: &[String], data: &str) -> Option<String> {
    let has_budget_topic = topics.iter().any(|topic| {
        let lower = topic.to_lowercase();
        lower.contains("budget") || lower.contains("instruction")
    });
    if !has_budget_topic {
        return None;
    }

    let marker = "Instruction:";
    let idx = data.find(marker)?;
    let mut instr = data[idx + marker.len()..].trim().to_string();
    instr = instr.trim_matches('"').trim_matches('\'').to_string();
    if instr.is_empty() {
        None
    } else {
        Some(instr)
    }
}

fn extract_wasm_offset(error_msg: &str) -> Option<u64> {
    // Look for patterns like "@ 0x[HEX]" in the error message
    // Soroban/Wasmi errors often contain stack traces like:
    // "  0: func[42] @ 0xa3c"

    for line in error_msg.lines() {
        if let Some(pos) = line.find("@ 0x") {
            let hex_part = &line[pos + 4..];
            let end = hex_part
                .find(|c: char| !c.is_ascii_hexdigit())
                .unwrap_or(hex_part.len());
            if let Ok(offset) = u64::from_str_radix(&hex_part[..end], 16) {
                return Some(offset);
            }
        }
    }
    None
}
/// Attempts to extract a Key ID from a raw soroban HostError string.
///
/// Soroban host errors for missing storage entries typically contain the
/// LedgerKey in their debug output, e.g.:
///   `HostError: ... storage get ... LedgerKey(ContractData(...))`
///   `key = "GABC.../some_key"`
///
/// Returns `Some(key_string)` if a recognisable key pattern is found,
/// `None` otherwise.
fn extract_missing_key_id(raw: &str) -> Option<String> {
    // Pattern 1: LedgerKey(...) — soroban debug output
    if let Some(start) = raw.find("LedgerKey(") {
        let rest = &raw[start..];
        // Find the matching closing paren
        let mut depth = 0usize;
        let mut end = 0usize;
        for (i, ch) in rest.char_indices() {
            match ch {
                '(' => depth += 1,
                ')' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        end = i + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        if end > 0 {
            return Some(rest[..end].to_string());
        }
    }

    // Pattern 2: key = "..." — explicit key label in error
    if let Some(start) = raw.find("key = \"") {
        let rest = &raw[start + 7..];
        if let Some(end) = rest.find('"') {
            return Some(rest[..end].to_string());
        }
    }

    // Pattern 3: ContractData(...) without LedgerKey wrapper
    if let Some(start) = raw.find("ContractData(") {
        let rest = &raw[start..];
        let mut depth = 0usize;
        let mut end = 0usize;
        for (i, ch) in rest.char_indices() {
            match ch {
                '(' => depth += 1,
                ')' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        end = i + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        if end > 0 {
            return Some(rest[..end].to_string());
        }
    }

    None
}

/// Translate a raw soroban / WASM error string into a user-friendly description.
///
/// Protocol 21 standardised the set of VM trap codes emitted by the host.
/// This function maps those codes to clear English phrases so that
/// upper-level diagnostics (e.g. `erst explain`) can display them directly.
pub fn decode_error(raw: &str) -> String {
    let lower = raw.to_lowercase();

    if lower.contains("wasm trap") || lower.contains("vm trap") {
        if lower.contains("out of bounds") || lower.contains("memory access") {
            return "VM Trap: Out of Bounds Access (VM Trap: Out of bounds memory access) — the contract read or wrote outside its allocated memory region.".to_string();
        }
        if lower.contains("stack overflow") || lower.contains("call stack") {
            return "VM Trap: Stack Overflow — the contract exceeded the maximum call-stack depth."
                .to_string();
        }
        if lower.contains("integer overflow") {
            return "VM Trap: Integer Overflow — arithmetic exceeded integer bounds.".to_string();
        }
        if lower.contains("divide by zero") || lower.contains("division by zero") {
            return "VM Trap: Division by Zero — attempted integer division by zero.".to_string();
        }
        if lower.contains("unreachable") {
            return "VM Trap: Unreachable Instruction — the contract executed an explicit trap or reached dead code.".to_string();
        }
        if lower.contains("indirect call") || lower.contains("table") {
            return "VM Trap: Indirect-Call Type Mismatch — wrong function signature in call_indirect.".to_string();
        }
        return format!("VM Trap: {}", raw);
    }

    if lower.contains("unreachable") {
        return "VM Trap: Unreachable Instruction — the contract executed an explicit trap or reached dead code.".to_string();
    }
    if lower.contains("divide by zero") || lower.contains("division by zero") {
        return "VM Trap: Division by Zero — attempted integer division by zero.".to_string();
    }
    if lower.contains("integer overflow") {
        return "VM Trap: Integer Overflow — arithmetic exceeded integer bounds.".to_string();
    }
    if lower.contains("stack overflow") || lower.contains("call stack") {
        return "VM Trap: Stack Overflow — the contract exceeded the maximum call-stack depth."
            .to_string();
    }

    if lower.contains("auth") || lower.contains("unauthorized") {
        return "Authorization failure — a required signer or policy check was not satisfied."
            .to_string();
    }

    if lower.contains("budget") || lower.contains("cpu limit") || lower.contains("mem limit") {
        return "Resource limit exceeded — the transaction consumed more CPU instructions or memory than the protocol-21 budget allows.".to_string();
    }

    if lower.contains("missing")
        || lower.contains("not found")
        || lower.contains("storage get failed")
    {
        let key_hint = extract_missing_key_id(raw);
        if let Some(key) = key_hint {
            return format!(
                "Missing ledger entry — Key ID: {} — the contract referenced a key that does not exist in the current ledger state.",
                key
            );
        }
        return "Missing ledger entry — the contract referenced a key that does not exist in the current ledger state.".to_string();
    }

    // Fallback: return the raw message unchanged.
    raw.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_decode_vm_traps() {
        assert!(
            decode_error("Error: Wasm Trap: out of bounds memory access")
                .contains("VM Trap: Out of Bounds Access")
        );
        assert!(decode_error("Panic: unreachable").contains("VM Trap: Unreachable Instruction"));
        assert!(decode_error("integer divide by zero").contains("VM Trap: Division by Zero"));
        assert!(decode_error("stack overflow occurred").contains("VM Trap: Stack Overflow"));
        assert_eq!(decode_error("normal error"), "normal error");
    }

    #[test]
    fn test_extract_wasm_instruction() {
        let topics = vec!["budget".to_string(), "tick".to_string()];
        let data = "\"Instruction: i32.add\"".to_string();
        let instr = extract_wasm_instruction(&topics, &data);
        assert_eq!(instr, Some("i32.add".to_string()));

        let data2 = "\"Instruction: call 12\"".to_string();
        let instr2 = extract_wasm_instruction(&topics, &data2);
        assert_eq!(instr2, Some("call 12".to_string()));

        let topics_none = vec!["other".to_string()];
        let instr3 = extract_wasm_instruction(&topics_none, &data);
        assert_eq!(instr3, None);
    }

    #[test]
    fn test_decode_unreachable() {
        let msg = decode_error("wasm trap: unreachable");
        assert!(msg.contains("VM Trap: Unreachable"));
    }

    #[test]
    fn test_enforce_soroban_compatibility_rejects_floats() {
        let wat = r#"
            (module
                (func (export "f") (result f32)
                    f32.const 0.0
                )
            )
        "#;

        let wasm = wat::parse_str(wat).expect("failed to compile WAT");
        let result = vm::enforce_soroban_compatibility(&wasm);
        assert!(result.is_err());
    }

    // ── Protocol-21 host-trait correctness ─────────────────────────────────

    /// `HostEvent.failed_call == true` means the call that emitted the event
    /// *failed*.  `in_successful_contract_call` must therefore be the inverse.
    /// This was silently backwards before the protocol-21 fix.
    #[test]
    fn test_in_successful_contract_call_is_negation_of_failed_call() {
        use soroban_env_host::events::{Events, HostEvent};
        use soroban_env_host::xdr::{
            ContractEvent, ContractEventBody, ContractEventType, ContractEventV0, ExtensionPoint,
            VecM,
        };

        let make_event = |failed: bool| -> HostEvent {
            HostEvent {
                failed_call: failed,
                event: ContractEvent {
                    ext: ExtensionPoint::V0,
                    contract_id: None,
                    type_: ContractEventType::Diagnostic,
                    body: ContractEventBody::V0(ContractEventV0 {
                        topics: VecM::default(),
                        data: soroban_env_host::xdr::ScVal::Void,
                    }),
                },
            }
        };

        // failed_call = true  →  in_successful_contract_call must be false
        let evs_failed = Events(vec![make_event(true)]);
        let categorized = categorize_events(&evs_failed, None, None);
        assert_eq!(categorized.len(), 1);
        assert!(
            !categorized[0].event.in_successful_contract_call,
            "a failed call should NOT be marked as a successful contract call"
        );

        // failed_call = false  →  in_successful_contract_call must be true
        let evs_ok = Events(vec![make_event(false)]);
        let categorized = categorize_events(&evs_ok, None, None);
        assert_eq!(categorized.len(), 1);
        assert!(
            categorized[0].event.in_successful_contract_call,
            "a successful call MUST be marked as a successful contract call"
        );
    }

    #[test]
    fn test_event_to_xdr_base64_round_trips() {
        use soroban_env_host::events::HostEvent;
        use soroban_env_host::xdr::{
            ContractEvent, ContractEventBody, ContractEventType, ContractEventV0, ContractId,
            DiagnosticEvent, ExtensionPoint, Hash, Limits, ScVal,
        };

        for failed_call in [false, true] {
            let host_event = HostEvent {
                failed_call,
                event: ContractEvent {
                    ext: ExtensionPoint::V0,
                    contract_id: Some(ContractId(Hash([7; 32]))),
                    type_: ContractEventType::Contract,
                    body: ContractEventBody::V0(ContractEventV0 {
                        topics: vec![ScVal::U32(1)].try_into().unwrap(),
                        data: ScVal::Bool(true),
                    }),
                },
            };

            let bytes = base64::engine::general_purpose::STANDARD
                .decode(event_to_xdr_base64(&host_event))
                .expect("events entry should be base64");
            let decoded = DiagnosticEvent::from_xdr(bytes, Limits::none())
                .expect("events entry should be DiagnosticEvent XDR");
            assert_eq!(decoded.in_successful_contract_call, !failed_call);
            assert_eq!(decoded.event, host_event.event);
        }
    }

    /// categorize_events must correctly map ContractEventType variants to their
    /// lowercase string representations.
    #[test]
    fn test_categorize_events_type_labels() {
        use soroban_env_host::events::{Events, HostEvent};
        use soroban_env_host::xdr::{
            ContractEvent, ContractEventBody, ContractEventType, ContractEventV0, ExtensionPoint,
            VecM,
        };

        let make_typed_event = |t: ContractEventType| HostEvent {
            failed_call: false,
            event: ContractEvent {
                ext: ExtensionPoint::V0,
                contract_id: None,
                type_: t,
                body: ContractEventBody::V0(ContractEventV0 {
                    topics: VecM::default(),
                    data: soroban_env_host::xdr::ScVal::Void,
                }),
            },
        };

        let evs = Events(vec![
            make_typed_event(ContractEventType::Contract),
            make_typed_event(ContractEventType::System),
            make_typed_event(ContractEventType::Diagnostic),
        ]);

        let cats = categorize_events(&evs, None, None);
        assert_eq!(cats[0].category, "Contract");
        assert_eq!(cats[1].category, "System");
        assert_eq!(cats[2].category, "Diagnostic");

        // DiagnosticEvent.event_type should be lowercase
        assert_eq!(cats[0].event.event_type, "contract");
        assert_eq!(cats[1].event.event_type, "system");
        assert_eq!(cats[2].event.event_type, "diagnostic");
    }

    /// SourceMapper without debug symbols must return None for source locations,
    /// and the `source_location` field stays absent in serialized JSON.
    #[test]
    fn test_source_mapper_no_symbols_gives_no_location() {
        use crate::source_mapper::SourceMapper;

        let wasm_bytes = vec![0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]; // WASM magic + version
        let mapper = SourceMapper::new_with_options(wasm_bytes, false);
        assert!(!mapper.has_debug_symbols());
        assert!(
            mapper.map_wasm_offset_to_source(0).is_none(),
            "WASM without .debug_info should yield no source location"
        );
    }

    #[test]
    fn test_missing_ledger_entry_includes_key_id() {
        let raw = "HostError: storage get failed LedgerKey(ContractData(hash=abc123, key=Symbol(\"balance\")))";
        let msg = decode_error(raw);
        assert!(
            msg.contains("Key ID:"),
            "expected Key ID in message, got: {}",
            msg
        );
        assert!(
            msg.contains("LedgerKey(ContractData"),
            "expected key content in message, got: {}",
            msg
        );
        assert!(msg.contains("Missing ledger entry"));
    }

    #[test]
    fn test_missing_ledger_entry_no_key_falls_back() {
        let msg = decode_error("some missing entry error without key info");
        assert_eq!(msg, "Missing ledger entry — the contract referenced a key that does not exist in the current ledger state.");
    }

    #[test]
    fn test_missing_ledger_entry_contract_data_pattern() {
        let raw = "error: not found ContractData(contract=GABC, key=Bytes(deadbeef))";
        let msg = decode_error(raw);
        assert!(msg.contains("Key ID:"));
        assert!(msg.contains("ContractData("));
    }

    #[test]
    fn test_extract_missing_key_id_ledger_key() {
        let raw = "HostError LedgerKey(ContractData(abc))";
        assert_eq!(
            extract_missing_key_id(raw),
            Some("LedgerKey(ContractData(abc))".to_string())
        );
    }

    #[test]
    fn test_extract_missing_key_id_explicit_key_label() {
        let raw = "error: not found, key = \"GABC123/balance\"";
        assert_eq!(
            extract_missing_key_id(raw),
            Some("GABC123/balance".to_string())
        );
    }

    #[test]
    fn test_extract_missing_key_id_none_when_absent() {
        assert_eq!(extract_missing_key_id("generic error with no key"), None);
    }

    #[test]
    fn test_generate_lcov_report_contains_function_hits() {
        let mut coverage = CoverageTracker::default();
        coverage
            .invoked_functions
            .insert("InvokeContract::\"transfer\"".to_string(), 3);
        coverage
            .invoked_functions
            .insert("InvokeContract::\"init\"".to_string(), 1);

        let report = generate_lcov_report(&coverage, "/tmp/contract.wasm");
        assert!(report.contains("SF:/tmp/contract.wasm"));
        assert!(report.contains("FNDA:3,InvokeContract::\"transfer\""));
        assert!(report.contains("FNDA:1,InvokeContract::\"init\""));
        assert!(report.contains("FNF:2"));
        assert!(report.contains("FNH:2"));
    }

    #[test]
    fn test_load_ledger_entries_injects_into_host() {
        use base64::engine::general_purpose::STANDARD;
        use soroban_env_host::xdr::{
            ContractDataDurability, ContractDataEntry, Hash, LedgerEntry, LedgerEntryData,
            LedgerEntryExt, LedgerKey, LedgerKeyContractData, ScAddress, ScVal, WriteXdr,
        };

        let contract_id = Hash([7u8; 32]);
        let key = LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(soroban_env_host::xdr::ContractId(contract_id.clone())),
            key: ScVal::U32(5),
            durability: ContractDataDurability::Persistent,
        });
        let entry = LedgerEntry {
            last_modified_ledger_seq: 99,
            data: LedgerEntryData::ContractData(ContractDataEntry {
                ext: soroban_env_host::xdr::ExtensionPoint::V0,
                contract: ScAddress::Contract(soroban_env_host::xdr::ContractId(contract_id)),
                key: ScVal::U32(5),
                durability: ContractDataDurability::Persistent,
                val: ScVal::U64(9),
            }),
            ext: LedgerEntryExt::V0,
        };

        let mut entries = HashMap::new();
        entries.insert(
            STANDARD.encode(key.to_xdr(soroban_env_host::xdr::Limits::none()).unwrap()),
            STANDARD.encode(entry.to_xdr(soroban_env_host::xdr::Limits::none()).unwrap()),
        );

        let mut sim_host = runner::SimHost::new(HostConfig::default());
        let count =
            load_ledger_entries(&mut sim_host, &entries, None).expect("failed to load entries");
        assert_eq!(count, 1);
    }

    #[test]
    fn test_load_ledger_entries_archived_entry_fails() {
        use base64::engine::general_purpose::STANDARD;
        use base64::Engine;
        use sha2::Digest;
        use soroban_env_host::xdr::{
            ContractDataDurability, ContractDataEntry, ContractId, Hash, LedgerEntry,
            LedgerEntryData, LedgerEntryExt, LedgerKey, LedgerKeyContractData, LedgerKeyTtl,
            Limits, ScAddress, ScVal, TtlEntry, WriteXdr,
        };

        let contract_id = Hash([12u8; 32]);
        let instance_key = LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(contract_id.clone())),
            key: ScVal::LedgerKeyContractInstance,
            durability: ContractDataDurability::Persistent,
        });
        let instance_entry = LedgerEntry {
            last_modified_ledger_seq: 100,
            data: LedgerEntryData::ContractData(ContractDataEntry {
                ext: soroban_env_host::xdr::ExtensionPoint::V0,
                contract: ScAddress::Contract(ContractId(contract_id)),
                key: ScVal::LedgerKeyContractInstance,
                durability: ContractDataDurability::Persistent,
                val: ScVal::U32(1),
            }),
            ext: LedgerEntryExt::V0,
        };

        let instance_key_xdr = instance_key.to_xdr(Limits::none()).unwrap();
        let key_hash: [u8; 32] = sha2::Sha256::digest(&instance_key_xdr).into();
        let ttl_key = LedgerKey::Ttl(LedgerKeyTtl {
            key_hash: Hash(key_hash),
        });
        let ttl_entry = LedgerEntry {
            last_modified_ledger_seq: 100,
            data: LedgerEntryData::Ttl(TtlEntry {
                key_hash: Hash(key_hash),
                live_until_ledger_seq: 150,
            }),
            ext: LedgerEntryExt::V0,
        };

        let mut entries = HashMap::new();
        entries.insert(
            STANDARD.encode(instance_key_xdr),
            STANDARD.encode(instance_entry.to_xdr(Limits::none()).unwrap()),
        );
        entries.insert(
            STANDARD.encode(ttl_key.to_xdr(Limits::none()).unwrap()),
            STANDARD.encode(ttl_entry.to_xdr(Limits::none()).unwrap()),
        );

        let mut sim_host = runner::SimHost::new(HostConfig::default());
        let result = load_ledger_entries(&mut sim_host, &entries, Some(200));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.contains(crate::state::INVOKE_HOST_FUNCTION_ENTRY_ARCHIVED));
    }

    #[test]
    fn failed_transaction_restores_prior_ledger_and_discards_partial_writes() {
        use soroban_env_host::xdr::{
            ContractDataDurability, ContractDataEntry, ContractId, Hash, LedgerEntry,
            LedgerEntryData, LedgerEntryExt, LedgerKey, LedgerKeyContractData, Limits, ScAddress,
            ScVal, WriteXdr,
        };

        let entry = |id: u8| {
            let contract = ScAddress::Contract(ContractId(Hash([id; 32])));
            let key = LedgerKey::ContractData(LedgerKeyContractData {
                contract: contract.clone(),
                key: ScVal::U32(id as u32),
                durability: ContractDataDurability::Persistent,
            });
            let value = LedgerEntry {
                last_modified_ledger_seq: 1,
                data: LedgerEntryData::ContractData(ContractDataEntry {
                    ext: soroban_env_host::xdr::ExtensionPoint::V0,
                    contract,
                    key: ScVal::U32(id as u32),
                    durability: ContractDataDurability::Persistent,
                    val: ScVal::U32(id as u32),
                }),
                ext: LedgerEntryExt::V0,
            };
            (key, value)
        };

        let mut host = runner::SimHost::new(HostConfig::default());
        let (original_key, original_entry) = entry(1);
        host.set_ledger_entry(original_key.clone(), original_entry)
            .expect("initial state should load");
        let before = host.capture_snapshot().expect("snapshot should succeed");

        let (partial_key, partial_entry) = entry(2);
        host.set_ledger_entry(partial_key.clone(), partial_entry)
            .expect("first operation should write");
        host.push_event("partial event".to_string());
        rollback_failed_execution(&mut host, &before, true).expect("rollback should succeed");

        let restored = host
            .capture_snapshot()
            .expect("restored state should capture");
        assert!(restored
            .get(&original_key.to_xdr(Limits::none()).unwrap())
            .is_some());
        assert!(restored
            .get(&partial_key.to_xdr(Limits::none()).unwrap())
            .is_none());
        assert!(host.drain_events_for_snapshot().is_empty());

        let (_, successful_entry) = entry(2);
        host.set_ledger_entry(partial_key.clone(), successful_entry)
            .expect("successful operation should write");
        rollback_failed_execution(&mut host, &before, false)
            .expect("successful transaction should keep its changes");
        assert!(host
            .capture_snapshot()
            .unwrap()
            .get(&partial_key.to_xdr(Limits::none()).unwrap())
            .is_some());
    }
}

#[cfg(test)]
mod test;

#[cfg(test)]
mod auth_depth_tests {
    use super::*;
    use crate::host::test_support::{chain, entry};
    use crate::host::MAX_AUTH_DEPTH;
    use crate::runner::SimHostError;
    use soroban_env_host::xdr::{
        ContractId, Hash, HostFunction, InvokeContractArgs, InvokeHostFunctionOp, ScAddress,
        ScSymbol, SorobanAuthorizationEntry, VecM,
    };

    fn request() -> SimulationRequest {
        serde_json::from_value(serde_json::json!({
            "envelope_xdr": "",
            "result_meta_xdr": "",
            "enable_optimization_advisor": false,
        }))
        .expect("minimal request should deserialize")
    }

    fn invoke_op(auth: Vec<SorobanAuthorizationEntry>) -> Operation {
        Operation {
            source_account: None,
            body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                host_function: HostFunction::InvokeContract(InvokeContractArgs {
                    contract_address: ScAddress::Contract(ContractId(Hash([1u8; 32]))),
                    function_name: ScSymbol("f".try_into().unwrap()),
                    args: VecM::default(),
                }),
                auth: auth.try_into().unwrap(),
            }),
        }
    }

    fn run(op: Operation) -> Result<Vec<String>, SimHostError> {
        let mut sim_host = runner::SimHost::new(HostConfig::default());
        execute_operations(
            &mut sim_host,
            &[op],
            None,
            &soroban_env_host::xdr::AccountId(
                soroban_env_host::xdr::PublicKey::PublicKeyTypeEd25519(
                    soroban_env_host::xdr::Uint256([0u8; 32]),
                ),
            ),
            &request(),
            &mut CoverageTracker::default(),
        )
        .map(|output| output.logs)
    }

    #[test]
    fn over_depth_auth_is_rejected_before_execution() {
        let err = run(invoke_op(vec![entry(chain(MAX_AUTH_DEPTH + 1))]))
            .expect_err("over-depth tree must fail");
        // The target contract does not exist, so reaching the host would yield
        // SimHostError::Host; getting this variant proves the check ran first.
        assert!(
            matches!(err, SimHostError::AuthDepthExceeded(_)),
            "unexpected error: {err:?}"
        );
        assert!(err.to_string().contains("maximum of 4 levels"));
    }

    #[test]
    fn max_depth_auth_is_not_rejected_by_the_depth_check() {
        // The missing contract still makes execution fail, but with a host
        // error rather than an auth-depth error.
        let err = run(invoke_op(vec![entry(chain(MAX_AUTH_DEPTH))]))
            .expect_err("nonexistent contract should fail in the host");
        assert!(
            !matches!(err, SimHostError::AuthDepthExceeded(_)),
            "valid-depth tree was rejected: {err:?}"
        );
    }
}

#[cfg(test)]
mod ttl_operation_tests {
    use super::*;
    use crate::runner::SimHostError;
    use crate::storage::FootprintOpError;
    use sha2::{Digest, Sha256};
    use soroban_env_host::xdr::{
        AccountId, ContractDataDurability, ContractDataEntry, ContractId, ExtendFootprintTtlOp,
        ExtensionPoint, Hash, LedgerEntry, LedgerEntryData, LedgerEntryExt, LedgerFootprint,
        LedgerKey, LedgerKeyContractData, LedgerKeyTtl, Limits, PublicKey, RestoreFootprintOp,
        ScAddress, ScVal, TtlEntry, Uint256,
    };

    const LEDGER: u32 = 1_000;

    fn request() -> SimulationRequest {
        serde_json::from_value(serde_json::json!({
            "envelope_xdr": "",
            "result_meta_xdr": "",
            "enable_optimization_advisor": false,
        }))
        .expect("minimal request should deserialize")
    }

    fn data_key(id: u8, durability: ContractDataDurability) -> LedgerKey {
        LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([id; 32]))),
            key: ScVal::U32(u32::from(id)),
            durability,
        })
    }

    fn ttl_key(key: &LedgerKey) -> LedgerKey {
        LedgerKey::Ttl(LedgerKeyTtl {
            key_hash: Hash(Sha256::digest(key.to_xdr(Limits::none()).unwrap()).into()),
        })
    }

    /// A host at ledger [`LEDGER`] holding `key` with the given live-until ledger.
    fn host_with_entry(key: &LedgerKey, live_until: u32) -> runner::SimHost {
        let mut sim_host = runner::SimHost::new(HostConfig::default());
        sim_host.set_ledger_context(LEDGER, None, None).unwrap();
        let LedgerKey::ContractData(k) = key else {
            unreachable!("tests only use contract data keys")
        };
        sim_host
            .set_ledger_entry(
                key.clone(),
                LedgerEntry {
                    last_modified_ledger_seq: 1,
                    data: LedgerEntryData::ContractData(ContractDataEntry {
                        ext: ExtensionPoint::V0,
                        contract: k.contract.clone(),
                        key: k.key.clone(),
                        durability: k.durability,
                        val: ScVal::U32(7),
                    }),
                    ext: LedgerEntryExt::V0,
                },
            )
            .unwrap();
        let LedgerKey::Ttl(ttl) = ttl_key(key) else {
            unreachable!()
        };
        sim_host
            .set_ledger_entry(
                ttl_key(key),
                LedgerEntry {
                    last_modified_ledger_seq: 1,
                    data: LedgerEntryData::Ttl(TtlEntry {
                        key_hash: ttl.key_hash,
                        live_until_ledger_seq: live_until,
                    }),
                    ext: LedgerEntryExt::V0,
                },
            )
            .unwrap();
        sim_host
    }

    /// The live-until ledger of `key`'s TTL entry in the host's ledger state.
    fn stored_live_until(sim_host: &runner::SimHost, key: &LedgerKey) -> Option<u32> {
        let snapshot = sim_host.capture_snapshot().unwrap();
        let entry = snapshot.get(&ttl_key(key).to_xdr(Limits::none()).unwrap())?;
        match entry.data {
            LedgerEntryData::Ttl(ttl) => Some(ttl.live_until_ledger_seq),
            _ => None,
        }
    }

    fn run(
        sim_host: &mut runner::SimHost,
        body: OperationBody,
        footprint: Option<&LedgerFootprint>,
    ) -> Result<ExecutionOutput, SimHostError> {
        execute_operations(
            sim_host,
            &[Operation {
                source_account: None,
                body,
            }],
            footprint,
            &AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([0u8; 32]))),
            &request(),
            &mut CoverageTracker::default(),
        )
    }

    fn footprint(read_only: Vec<LedgerKey>, read_write: Vec<LedgerKey>) -> LedgerFootprint {
        LedgerFootprint {
            read_only: read_only.try_into().unwrap(),
            read_write: read_write.try_into().unwrap(),
        }
    }

    fn extend(extend_to: u32) -> OperationBody {
        OperationBody::ExtendFootprintTtl(ExtendFootprintTtlOp {
            ext: ExtensionPoint::V0,
            extend_to,
        })
    }

    fn restore() -> OperationBody {
        OperationBody::RestoreFootprint(RestoreFootprintOp {
            ext: ExtensionPoint::V0,
        })
    }

    #[test]
    fn extend_footprint_ttl_updates_the_ttl_entry() {
        let key = data_key(1, ContractDataDurability::Persistent);
        let mut sim_host = host_with_entry(&key, 1_200);

        let output = run(
            &mut sim_host,
            extend(5_000),
            Some(&footprint(vec![key.clone()], vec![])),
        )
        .expect("extend should replay");

        assert_eq!(stored_live_until(&sim_host, &key), Some(LEDGER + 5_000));
        assert_eq!(output.ledger_changes.len(), 1);
        let change = &output.ledger_changes[0];
        assert_eq!(change.operation, storage::EXTEND_FOOTPRINT_TTL);
        assert_eq!(change.live_until_before, Some(1_200));
        assert_eq!(change.live_until_after, LEDGER + 5_000);
        assert!(output
            .logs
            .iter()
            .any(|l| l.starts_with("Executing ExtendFootprintTtl")));
        assert!(!output.logs.iter().any(|l| l.contains("Skipping")));
    }

    #[test]
    fn restore_footprint_restores_an_archived_entry() {
        let key = data_key(1, ContractDataDurability::Persistent);
        let mut sim_host = host_with_entry(&key, 10);

        let output = run(
            &mut sim_host,
            restore(),
            Some(&footprint(vec![], vec![key.clone()])),
        )
        .expect("restore should replay");

        // min_persistent_entry_ttl defaults to 4096 in the replay ledger info.
        let expected = LEDGER + 4_096 - 1;
        assert_eq!(stored_live_until(&sim_host, &key), Some(expected));
        assert_eq!(output.ledger_changes.len(), 1);
        assert_eq!(
            output.ledger_changes[0].operation,
            storage::RESTORE_FOOTPRINT
        );
        assert_eq!(output.ledger_changes[0].live_until_before, Some(10));
        assert_eq!(output.ledger_changes[0].live_until_after, expected);
    }

    #[test]
    fn restore_of_a_temporary_entry_fails_as_malformed() {
        let key = data_key(1, ContractDataDurability::Temporary);
        let mut sim_host = host_with_entry(&key, 10);

        let err = run(
            &mut sim_host,
            restore(),
            Some(&footprint(vec![], vec![key.clone()])),
        )
        .expect_err("a temporary entry cannot be restored");

        assert!(
            matches!(
                err,
                SimHostError::FootprintOp(FootprintOpError::Malformed { .. })
            ),
            "{err}"
        );
        assert_eq!(stored_live_until(&sim_host, &key), Some(10));
    }

    #[test]
    fn ttl_operations_need_a_footprint() {
        let key = data_key(1, ContractDataDurability::Persistent);
        let mut sim_host = host_with_entry(&key, 1_200);

        let err = run(&mut sim_host, extend(100), None).expect_err("no footprint");

        assert!(
            matches!(
                err,
                SimHostError::FootprintOp(FootprintOpError::MissingFootprint { .. })
            ),
            "{err}"
        );
    }

    #[test]
    fn classic_operations_are_reported_as_not_replayed() {
        let mut sim_host = runner::SimHost::new(HostConfig::default());

        let output = run(&mut sim_host, OperationBody::Inflation, None).unwrap();

        assert_eq!(
            output.logs,
            vec!["Skipping Inflation: classic operation, not replayed".to_string()]
        );
        assert!(output.ledger_changes.is_empty());
    }
}

#[cfg(test)]
mod footprint_report_tests {
    use super::*;
    use footprint_report::ReplayOutcome;
    use sha2::{Digest, Sha256};
    use soroban_env_host::xdr::{
        AccountId, ContractCodeCostInputs, ContractCodeEntry, ContractCodeEntryExt,
        ContractCodeEntryV1, ContractDataDurability, ContractId, ExtensionPoint, Hash,
        HostFunction, InvokeHostFunctionOp, LedgerEntry, LedgerEntryData, LedgerEntryExt,
        LedgerFootprint, LedgerKey, LedgerKeyContractCode, LedgerKeyContractData, Limits, Memo,
        MuxedAccount, Preconditions, PublicKey, ScAddress, ScEnvMetaEntry,
        ScEnvMetaEntryInterfaceVersion, ScSymbol, ScVal, SequenceNumber, SorobanResources,
        SorobanTransactionData, SorobanTransactionDataExt, Transaction, TransactionEnvelope,
        TransactionExt, TransactionV1Envelope, Uint256, VecM,
    };

    const LEDGER: u32 = 1_000;

    fn request() -> SimulationRequest {
        serde_json::from_value(serde_json::json!({
            "envelope_xdr": "",
            "result_meta_xdr": "",
            "enable_optimization_advisor": false,
        }))
        .expect("minimal request should deserialize")
    }

    fn source() -> AccountId {
        AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([7u8; 32])))
    }

    /// The smallest module the host accepts as contract code: no functions,
    /// only the `contractenvmetav0` section naming this host's protocol.
    fn minimal_contract_wasm() -> Vec<u8> {
        let meta = ScEnvMetaEntry::ScEnvMetaKindInterfaceVersion(ScEnvMetaEntryInterfaceVersion {
            protocol: runner::host_protocol_version(),
            pre_release: 0,
        })
        .to_xdr(Limits::none())
        .unwrap();
        let name = b"contractenvmetav0";
        let mut section = vec![u8::try_from(name.len()).unwrap()];
        section.extend_from_slice(name);
        section.extend_from_slice(&meta);
        let mut wasm = b"\0asm\x01\0\0\0".to_vec();
        wasm.push(0); // custom section
        wasm.push(u8::try_from(section.len()).unwrap());
        wasm.extend_from_slice(&section);
        wasm
    }

    fn code_key(wasm: &[u8]) -> LedgerKey {
        LedgerKey::ContractCode(LedgerKeyContractCode {
            hash: Hash(Sha256::digest(wasm).into()),
        })
    }

    fn config_key() -> LedgerKey {
        LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([3u8; 32]))),
            key: ScVal::Symbol(ScSymbol("Config".try_into().unwrap())),
            durability: ContractDataDurability::Persistent,
        })
    }

    fn upload_op(wasm: &[u8]) -> Operation {
        Operation {
            source_account: None,
            body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                host_function: HostFunction::UploadContractWasm(wasm.to_vec().try_into().unwrap()),
                auth: VecM::default(),
            }),
        }
    }

    fn envelope(
        op: Operation,
        read_only: Vec<LedgerKey>,
        read_write: Vec<LedgerKey>,
    ) -> TransactionEnvelope {
        TransactionEnvelope::Tx(TransactionV1Envelope {
            tx: Transaction {
                source_account: MuxedAccount::Ed25519(Uint256([7u8; 32])),
                fee: 1_000_000,
                seq_num: SequenceNumber(1),
                cond: Preconditions::None,
                memo: Memo::None,
                operations: vec![op].try_into().unwrap(),
                ext: TransactionExt::V1(SorobanTransactionData {
                    ext: SorobanTransactionDataExt::V0,
                    resources: SorobanResources {
                        footprint: LedgerFootprint {
                            read_only: read_only.try_into().unwrap(),
                            read_write: read_write.try_into().unwrap(),
                        },
                        instructions: 0,
                        disk_read_bytes: 0,
                        write_bytes: 0,
                    },
                    resource_fee: 0,
                }),
            },
            signatures: VecM::default(),
        })
    }

    fn host(existing_code: Option<&[u8]>) -> runner::SimHost {
        let mut sim_host = runner::SimHost::new(HostConfig::default());
        sim_host.set_ledger_context(LEDGER, None, None).unwrap();
        if let Some(wasm) = existing_code {
            let LedgerKey::ContractCode(k) = code_key(wasm) else {
                unreachable!()
            };
            sim_host
                .set_ledger_entry(
                    code_key(wasm),
                    LedgerEntry {
                        last_modified_ledger_seq: 1,
                        // Stored the way the host stores it (V1 with the cost
                        // inputs it parses from this module, which counts the
                        // meta section as one data segment), so uploading it
                        // again has nothing to rewrite.
                        data: LedgerEntryData::ContractCode(ContractCodeEntry {
                            ext: ContractCodeEntryExt::V1(ContractCodeEntryV1 {
                                ext: ExtensionPoint::V0,
                                cost_inputs: ContractCodeCostInputs {
                                    ext: ExtensionPoint::V0,
                                    n_instructions: 0,
                                    n_functions: 0,
                                    n_globals: 0,
                                    n_table_entries: 0,
                                    n_types: 0,
                                    n_data_segments: 1,
                                    n_elem_segments: 0,
                                    n_imports: 0,
                                    n_exports: 0,
                                    n_data_segment_bytes: 29,
                                },
                            }),
                            hash: k.hash,
                            code: wasm.to_vec().try_into().unwrap(),
                        }),
                        ext: LedgerEntryExt::V0,
                    },
                )
                .unwrap();
        }
        sim_host
    }

    fn replay(
        sim_host: &mut runner::SimHost,
        env: &TransactionEnvelope,
    ) -> Result<ExecutionOutput, runner::SimHostError> {
        sim_host
            .set_declared_footprint(replay::declared_footprint(env))
            .unwrap();
        let TransactionEnvelope::Tx(tx) = env else {
            unreachable!()
        };
        execute_operations(
            sim_host,
            &tx.tx.operations,
            replay::soroban_footprint(env),
            &source(),
            &request(),
            &mut CoverageTracker::default(),
        )
    }

    #[test]
    fn reports_an_extra_read_only_key_and_a_read_write_key_that_is_only_read() {
        let wasm = minimal_contract_wasm();
        // The code already exists, so uploading it again only reads its key,
        // and nothing reads the Config entry.
        let mut sim_host = host(Some(&wasm));
        let env = envelope(upload_op(&wasm), vec![config_key()], vec![code_key(&wasm)]);
        replay(&mut sim_host, &env).expect("the over-declared upload still succeeds");

        let TransactionEnvelope::Tx(tx) = &env else {
            unreachable!()
        };
        let report = build_footprint_report(
            &sim_host,
            &env,
            &tx.tx.operations,
            &source(),
            &request(),
            ReplayOutcome::Succeeded,
        )
        .expect("the footprint is wrong, so there is a report");

        assert_eq!(report.unused.len(), 1);
        assert_eq!(report.unused[0].key_type, "ContractData");
        assert_eq!(report.unused[0].data_key.as_deref(), Some("Config"));
        assert_eq!(report.unused[0].declared_access, "read_only");
        assert_eq!(report.downgradable.len(), 1);
        assert_eq!(report.downgradable[0].key_type, "ContractCode");
        assert_eq!(report.downgradable[0].declared_access, "read_write");
        assert!(report.write_to_read_only.is_empty());
    }

    #[test]
    fn reports_the_read_only_key_whose_write_failed() {
        let wasm = minimal_contract_wasm();
        // New code is written, but the footprint declares its key read-only.
        let mut sim_host = host(None);
        let env = envelope(upload_op(&wasm), vec![code_key(&wasm)], vec![]);
        replay(&mut sim_host, &env).expect_err("writing a read-only key fails on chain");

        let TransactionEnvelope::Tx(tx) = &env else {
            unreachable!()
        };
        let report = build_footprint_report(
            &sim_host,
            &env,
            &tx.tx.operations,
            &source(),
            &request(),
            ReplayOutcome::Failed,
        )
        .expect("the failed write is reported");

        assert_eq!(report.write_to_read_only.len(), 1);
        assert_eq!(report.write_to_read_only[0].key_type, "ContractCode");
        assert!(report.unused.is_empty() && report.downgradable.is_empty());
    }

    #[test]
    fn an_exact_footprint_gives_no_report() {
        let wasm = minimal_contract_wasm();
        let mut sim_host = host(None);
        let env = envelope(upload_op(&wasm), vec![], vec![code_key(&wasm)]);
        replay(&mut sim_host, &env).expect("upload succeeds");

        let TransactionEnvelope::Tx(tx) = &env else {
            unreachable!()
        };
        assert!(build_footprint_report(
            &sim_host,
            &env,
            &tx.tx.operations,
            &source(),
            &request(),
            ReplayOutcome::Succeeded,
        )
        .is_none());
    }
}

#[cfg(test)]
mod budget_flamegraph_tests {
    use super::{budget_folded_stacks, cost_type_area};
    use soroban_env_host::budget::Budget;
    use soroban_env_host::xdr::ContractCostType;

    #[test]
    fn folded_stacks_attribute_cpu_to_cost_types() {
        let budget = Budget::default();
        budget.charge(ContractCostType::WasmInsnExec, None).unwrap();
        budget
            .charge(ContractCostType::VerifyEd25519Sig, Some(64))
            .unwrap();
        budget
            .charge(ContractCostType::MemAlloc, Some(256))
            .unwrap();

        let folded = budget_folded_stacks(&budget, 0);
        let wasm = budget
            .get_tracker(ContractCostType::WasmInsnExec)
            .unwrap()
            .cpu;
        assert!(wasm > 0);
        assert!(folded.contains(&format!("budget;wasm;WasmInsnExec {wasm}\n")));
        assert!(folded
            .lines()
            .any(|l| l.starts_with("budget;crypto;VerifyEd25519Sig ")));
        assert!(folded
            .lines()
            .any(|l| l.starts_with("budget;memory;MemAlloc ")));
        assert!(
            !folded.contains("Bls12381Pairing"),
            "uncharged types are left out"
        );
    }

    #[test]
    fn empty_budget_falls_back_to_total() {
        assert_eq!(
            budget_folded_stacks(&Budget::default(), 42),
            "budget;total 42\n"
        );
    }

    #[test]
    fn folded_stacks_render_as_svg() {
        let budget = Budget::default();
        budget.charge(ContractCostType::WasmInsnExec, None).unwrap();
        let folded = budget_folded_stacks(&budget, 0);
        let mut svg = Vec::new();
        let mut options = inferno::flamegraph::Options::default();
        inferno::flamegraph::from_reader(&mut options, folded.as_bytes(), &mut svg).unwrap();
        let svg = String::from_utf8(svg).unwrap();
        assert!(svg.contains("<svg") && svg.contains("WasmInsnExec"));
    }

    #[test]
    fn cost_types_map_to_areas() {
        assert_eq!(cost_type_area("WasmInsnExec"), "wasm");
        assert_eq!(cost_type_area("ParseWasmFunctions"), "wasm");
        assert_eq!(cost_type_area("VmInstantiation"), "wasm");
        assert_eq!(cost_type_area("MemCpy"), "memory");
        assert_eq!(cost_type_area("ComputeSha256Hash"), "crypto");
        assert_eq!(cost_type_area("RecoverEcdsaSecp256k1Key"), "crypto");
        assert_eq!(cost_type_area("Bn254Pairing"), "crypto");
        assert_eq!(cost_type_area("ValSer"), "serialization");
        assert_eq!(cost_type_area("Int256Mul"), "host");
    }
}
