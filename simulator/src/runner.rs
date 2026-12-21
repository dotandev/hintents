// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

use base64::Engine;
use crate::soroban_env_host::{
    budget::Budget,
    events::{Events, HostEvent},
    storage::{AccessType, Storage},
    xdr::{
        AccountId, ContractEvent, Hash, HostFunction, LedgerEntry, LedgerEntryData,
        LedgerEntryExt, LedgerKey, LedgerKeyTtl, Limits, ReadXdr, ScErrorCode, ScErrorType,
        ScVal, SorobanAuthorizationEntry, SorobanResources, TtlEntry, WriteXdr,
    },
    DiagnosticLevel, Error as EnvError, Host, HostError, TraceHook, TryIntoVal, Val,
};
use std::io::{Read, Write};
use std::process::{Command, ExitStatus, Stdio};
use std::rc::Rc;
use std::thread;
use std::time::{Duration, Instant};
use sha2::{Digest, Sha256};

use crate::memory;
use crate::snapshot::{LedgerSnapshot, SnapshotError};
use crate::time::ClockDrift;
use tracing::{debug, instrument, warn};

/// The highest ledger protocol version this build of the host understands.
///
/// Reading it from the host keeps the simulator's default in step with whatever
/// `soroban-env-host` the binary was compiled against, instead of a literal
/// that silently becomes "too old for host" after a dependency bump.
pub fn host_protocol_version() -> u32 {
    crate::soroban_env_host::meta::INTERFACE_VERSION.protocol
}

const DEFAULT_MIN_TEMP_ENTRY_TTL: u32 = 16;
const DEFAULT_MIN_PERSISTENT_ENTRY_TTL: u32 = 4096;
const DEFAULT_MAX_ENTRY_TTL: u32 = 6_312_000;
// Stellar's ledger header stores the network base reserve in stroops.
const DEFAULT_BASE_RESERVE: u32 = 5_000_000;

fn enforce_disk_read_bytes(
    resources: &SorobanResources,
    entries: &[(Option<Vec<u8>>, Option<crate::soroban_env_host::e2e_invoke::TtlLedgerEntryMeta>)],
) -> Result<(), HostError> {
    let keys = resources
        .footprint
        .read_only
        .iter()
        .chain(resources.footprint.read_write.iter());
    let read_bytes = keys
        .zip(entries)
        .filter_map(|(key, (entry, _))| {
            let is_disk_entry = !matches!(
                key,
                LedgerKey::ContractData(_) | LedgerKey::ContractCode(_) | LedgerKey::Ttl(_)
            );
            is_disk_entry
                .then(|| entry.as_ref().map_or(0, |bytes| bytes.len() as u64))
        })
        .fold(0u64, u64::saturating_add);
    if read_bytes > resources.disk_read_bytes as u64 {
        return Err((ScErrorType::Budget, ScErrorCode::ExceededLimit).into());
    }
    Ok(())
}

fn enforce_write_bytes(
    declared_limit: u32,
    changes: &[crate::soroban_env_host::e2e_invoke::LedgerEntryChange],
) -> Result<(), HostError> {
    let write_bytes = changes
        .iter()
        .filter(|change| !change.read_only)
        .filter_map(|change| change.encoded_new_value.as_ref())
        .map(|entry| entry.len() as u64)
        .fold(0u64, u64::saturating_add);
    if write_bytes > declared_limit as u64 {
        return Err((ScErrorType::Budget, ScErrorCode::ExceededLimit).into());
    }
    Ok(())
}

/// Rejects a ledger protocol override this host cannot run, with a reason a
/// user can act on.
///
/// A soroban-env-host release runs exactly one ledger protocol (its own) and
/// refuses older ones outright ("ledger protocol version too old for host").
/// Contracts built for older protocols still run: the ledger protocol is what
/// is fixed, not the contract's.
pub fn check_replay_protocol(version: u32) -> Result<(), SimHostError> {
    let host = host_protocol_version();
    if version == host {
        return Ok(());
    }
    Err(SimHostError::UnsupportedProtocol {
        requested: version,
        host,
    })
}

#[derive(Debug, thiserror::Error)]
pub enum SimHostError {
    #[error(transparent)]
    Host(#[from] HostError),
    #[error(transparent)]
    Snapshot(#[from] SnapshotError),
    #[error(transparent)]
    AuthDepthExceeded(#[from] crate::host::AuthDepthExceeded),
    #[error("host execution panicked: {0}")]
    Panic(String),
    #[error("simulation exceeded its {limit_ms} ms timeout after {elapsed_ms} ms")]
    Timeout { elapsed_ms: u64, limit_ms: u64 },
    #[error("simulation worker failed: {0}")]
    Worker(String),
    #[error(
        "ledger protocol {requested} is not supported by this erst-sim: it is built on \
         soroban-env-host {host} and replays every transaction under ledger protocol {host} \
         (contracts built for older protocols still run); drop the protocol override"
    )]
    UnsupportedProtocol { requested: u32, host: u32 },
}

/// Configuration for a complete simulator run.
#[derive(Debug, Clone, Copy)]
pub struct RunnerConfig {
    timeout: Duration,
}

#[derive(Debug)]
pub struct RunnerOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
}

impl Default for RunnerConfig {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(30),
        }
    }
}

impl RunnerConfig {
    /// Sets the wall-clock limit for one simulator run.
    #[must_use]
    pub const fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// Returns the configured wall-clock limit.
    #[must_use]
    pub const fn timeout(&self) -> Duration {
        self.timeout
    }
}

const TIMEOUT_WORKER_ENV: &str = "ERST_SIM_TIMEOUT_WORKER";

/// Whether this process was started as the isolated worker for a timed run.
#[must_use]
pub fn is_timeout_worker() -> bool {
    std::env::var_os(TIMEOUT_WORKER_ENV).is_some()
}

/// Runs this simulator executable in a child process and bounds the complete
/// request, including contract execution, by `config.timeout()`.
pub fn run_request_with_timeout(
    request: &str,
    config: RunnerConfig,
) -> Result<RunnerOutput, SimHostError> {
    let executable = std::env::current_exe()
        .map_err(|error| SimHostError::Worker(format!("could not locate simulator: {error}")))?;
    let mut command = Command::new(executable);
    command
        .args(std::env::args_os().skip(1))
        .env(TIMEOUT_WORKER_ENV, "1");

    run_command_with_timeout(command, request.as_bytes(), config.timeout())
}

fn run_command_with_timeout(
    mut command: Command,
    request: &[u8],
    timeout: Duration,
) -> Result<RunnerOutput, SimHostError> {
    let started = Instant::now();
    if timeout.is_zero() {
        return Err(SimHostError::Timeout {
            elapsed_ms: 0,
            limit_ms: 0,
        });
    }

    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let mut child = command
        .spawn()
        .map_err(|error| SimHostError::Worker(format!("could not start simulator: {error}")))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| SimHostError::Worker("simulator stdout was not captured".to_owned()))?;
    let output_reader = thread::Builder::new()
        .name("erst-sim-output".to_owned())
        .spawn(move || {
            let mut output = Vec::new();
            let mut stdout = stdout;
            stdout.read_to_end(&mut output).map(|_| output)
        })
        .map_err(|error| {
            let _ = child.kill();
            let _ = child.wait();
            SimHostError::Worker(format!("could not capture simulator output: {error}"))
        })?;

    let stdin = match child.stdin.take() {
        Some(stdin) => stdin,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = output_reader.join();
            return Err(SimHostError::Worker(
                "simulator stdin was not captured".to_owned(),
            ));
        }
    };
    let request = request.to_vec();
    let request_writer = thread::Builder::new()
        .name("erst-sim-input".to_owned())
        .spawn(move || {
            let mut stdin = stdin;
            stdin.write_all(&request)
        });
    let request_writer = match request_writer {
        Ok(writer) => writer,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = output_reader.join();
            return Err(SimHostError::Worker(format!(
                "could not send request to simulator: {error}"
            )));
        }
    };

    let status = loop {
        let elapsed = started.elapsed();
        if elapsed >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            let _ = request_writer.join();
            let _ = output_reader.join();
            return Err(SimHostError::Timeout {
                elapsed_ms: duration_millis(elapsed),
                limit_ms: duration_millis(timeout),
            });
        }

        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(
                timeout
                    .saturating_sub(elapsed)
                    .min(Duration::from_millis(10)),
            ),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = request_writer.join();
                let _ = output_reader.join();
                return Err(SimHostError::Worker(format!(
                    "could not wait for simulator: {error}"
                )));
            }
        }
    };

    let request_result = request_writer
        .join()
        .map_err(|_| SimHostError::Worker("simulator input writer panicked".to_owned()))?;
    if let Err(error) = request_result {
        let _ = output_reader.join();
        return Err(SimHostError::Worker(format!(
            "could not send request to simulator: {error}"
        )));
    }

    let stdout = output_reader
        .join()
        .map_err(|_| SimHostError::Worker("simulator output reader panicked".to_owned()))?
        .map_err(|error| {
            SimHostError::Worker(format!("could not read simulator output: {error}"))
        })?;
    if stdout.is_empty() {
        return Err(SimHostError::Worker(format!(
            "simulator exited with {status} without a response"
        )));
    }

    Ok(RunnerOutput { status, stdout })
}

fn duration_millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn encode_xdr<T: WriteXdr>(value: &T) -> Result<Vec<u8>, SimHostError> {
    value
        .to_xdr(Limits::none())
        .map_err(|error| SnapshotError::XdrEncoding(error.to_string()).into())
}

fn scval_to_xdr_base64(val: &ScVal) -> String {
    base64::engine::general_purpose::STANDARD.encode(
        val.to_xdr(Limits::none())
            .unwrap_or_default(),
    )
}

#[derive(Debug, Clone, Default)]
pub struct HostConfig {
    budget_limits: Option<(u64, u64)>,
    calibration: Option<crate::types::ResourceCalibration>,
    memory_limit: Option<u64>,
}

impl HostConfig {
    // The budget-specific builder is also used by the standalone fuzz target.
    #[allow(dead_code)]
    #[must_use]
    pub fn with_budget_limits(mut self, budget_limits: Option<(u64, u64)>) -> Self {
        self.budget_limits = budget_limits;
        self
    }

    #[must_use]
    pub fn with_calibration(
        mut self,
        calibration: Option<crate::types::ResourceCalibration>,
    ) -> Self {
        self.calibration = calibration;
        self
    }

    #[must_use]
    pub fn with_memory_limit(mut self, memory_limit: Option<u64>) -> Self {
        self.memory_limit = memory_limit;
        self
    }
}

pub struct SimHost {
    pub inner: Host,
    ledger_snapshot: LedgerSnapshot,
    config: HostConfig,
    pending_events: Vec<String>,
    clock: ClockDrift,
    /// The footprint the replayed transaction declared, with its access types.
    /// Kept outside the Soroban `Host` because every ledger-entry injection
    /// rebuilds that host from the snapshot.
    declared_footprint: Rc<Vec<(Rc<LedgerKey>, AccessType)>>,
    transaction_budget: Option<Budget>,
    trace_hook: Option<TraceHook>,
}

/// Seed for the host's base PRNG. stellar-core derives it from the
/// transaction set, which a replay does not have; a fixed seed at least keeps
/// `prng_*` host functions working and replays deterministic.
const REPLAY_PRNG_SEED: [u8; 32] = [0u8; 32];

impl SimHost {
    fn panic_payload_to_string(panic_info: &(dyn std::any::Any + Send)) -> String {
        if let Some(s) = panic_info.downcast_ref::<String>() {
            s.clone()
        } else if let Some(s) = panic_info.downcast_ref::<&'static str>() {
            (*s).to_string()
        } else if let Some(s) = panic_info.downcast_ref::<&str>() {
            (*s).to_string()
        } else {
            "Unknown panic".to_string()
        }
    }

    pub fn with_panic_recovery<T, F>(&self, f: F) -> Result<T, SimHostError>
    where
        F: FnOnce() -> T,
    {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
            Ok(result) => Ok(result),
            Err(panic_info) => {
                let message = Self::panic_payload_to_string(panic_info.as_ref());
                Err(SimHostError::Panic(message))
            }
        }
    }

    pub fn invoke_function(&self, host_function: HostFunction) -> Result<ScVal, SimHostError> {
        self.with_panic_recovery(|| self.inner.invoke_function(host_function))
            .and_then(|result| result.map_err(SimHostError::Host))
    }

    /// Invokes one operation through the same resource-enforcing entry point
    /// used by stellar-core.
    pub fn invoke_transaction_function(
        &mut self,
        host_function: HostFunction,
        resources: &SorobanResources,
        source_account: AccountId,
        auth_entries: &[SorobanAuthorizationEntry],
        enforce_auth: bool,
    ) -> Result<crate::types::InvocationEvents, SimHostError> {
        let budget = match &self.transaction_budget {
            Some(budget) => budget.clone(),
            None => {
                let budget = Budget::default();
                let memory_limit = self
                    .config
                    .budget_limits
                    .map(|(_, mem)| mem)
                    .or(self.config.memory_limit)
                    .unwrap_or(u32::MAX as u64);
                budget.reset_limits(resources.instructions as u64, memory_limit)?;
                self.transaction_budget = Some(budget.clone());
                budget
            }
        };
        let ledger_info = self.ledger_info()?;
        let encoded_host_function = encode_xdr(&host_function)?;
        let encoded_resources = encode_xdr(resources)?;
        let encoded_source_account = encode_xdr(&source_account)?;
        let encoded_auth_entries = auth_entries
            .iter()
            .map(encode_xdr)
            .collect::<Result<Vec<_>, _>>()?;
        let encoded_ledger_entries = self.encoded_ledger_entries(resources)?;
        enforce_disk_read_bytes(resources, &encoded_ledger_entries)?;

        let mut diagnostic_xdr = Vec::new();
        let trace_hook = if enforce_auth {
            self.trace_hook.clone()
        } else {
            let existing_hook = self.trace_hook.clone();
            Some(Rc::new(move |host: &Host, event| {
                if matches!(&event, crate::soroban_env_host::TraceEvent::Begin) {
                    host.switch_to_recording_auth(false)?;
                }
                if let Some(trace_hook) = &existing_hook {
                    trace_hook(host, event)?;
                }
                Ok(())
            }) as TraceHook)
        };
        let result = self.with_panic_recovery(|| {
            crate::soroban_env_host::e2e_invoke::invoke_host_function(
                &budget,
                true,
                encoded_host_function,
                encoded_resources,
                &[],
                encoded_source_account,
                encoded_auth_entries.into_iter(),
                ledger_info,
                encoded_ledger_entries.into_iter(),
                REPLAY_PRNG_SEED.to_vec(),
                &mut diagnostic_xdr,
                trace_hook,
                None,
            )
        })??;

        if result.encoded_invoke_result.is_ok() {
            enforce_write_bytes(resources.write_bytes, &result.ledger_changes)?;
        }
        let value_xdr = result
            .encoded_invoke_result
            .map_err(SimHostError::Host)?;
        let value = ScVal::from_xdr(value_xdr, Limits::none()).map_err(|error| {
            SimHostError::Snapshot(SnapshotError::XdrParse(format!(
                "invoke result: {error}"
            )))
        })?;

        self.apply_ledger_changes(&result.ledger_changes)?;
        let value_log = format!("Result: {value:?}");
        let cpu = budget.get_cpu_insns_consumed().unwrap_or(0);
        let mem = budget.get_mem_bytes_consumed().unwrap_or(0);
        let mut output = crate::types::InvocationEvents::default();
        let host_events = diagnostic_xdr
            .iter()
            .map(|event| HostEvent {
                event: event.event.clone(),
                failed_call: !event.in_successful_contract_call,
            })
            .collect();
        output.logs.extend(
            crate::debug_host_fn::extract_debug_logs(&Events(host_events))
                .into_iter()
                .map(|message| format!("[debug] {message}")),
        );
        for event_xdr in result.encoded_contract_events {
            let event = ContractEvent::from_xdr(event_xdr, Limits::none()).map_err(|error| {
                SimHostError::Snapshot(SnapshotError::XdrParse(format!(
                    "contract event: {error}"
                )))
            })?;
            output.events.push(format!("{event:?}"));
        }
        for event in diagnostic_xdr {
            let event_type = match event.event.type_ {
                crate::soroban_env_host::xdr::ContractEventType::Contract => "contract",
                crate::soroban_env_host::xdr::ContractEventType::System => "system",
                crate::soroban_env_host::xdr::ContractEventType::Diagnostic => "diagnostic",
            };
            let contract_id = event
                .event
                .contract_id
                .as_ref()
                .map(|id| hex::encode(&id.0 .0[..]));
            let (topics, data) = match &event.event.body {
                crate::soroban_env_host::xdr::ContractEventBody::V0(body) => (
                    body.topics
                        .iter()
                        .map(scval_to_xdr_base64)
                        .collect::<Vec<_>>(),
                    scval_to_xdr_base64(&body.data),
                ),
            };
            let metadata =
                crate::events::build_snapshot_metadata(cpu, topics.len() as u32);
            if event.event.type_ == crate::soroban_env_host::xdr::ContractEventType::Diagnostic {
                output.events.push(format!(
                    "{:?} [snapshot_id={}]",
                    event.event, metadata.id
                ));
            }
            let diagnostic = crate::types::DiagnosticEvent {
                event_type: event_type.to_owned(),
                contract_id,
                topics,
                data,
                in_successful_contract_call: event.in_successful_contract_call,
                snapshot_id: Some(metadata.id.clone()),
                snapshot_metadata: Some(metadata),
                wasm_instruction: None,
                cpu: Some(cpu),
                mem: Some(mem),
            };
            let category = match event_type {
                "contract" => "Contract",
                "system" => "System",
                _ => "Diagnostic",
            };
            output.categorized_events.push(crate::types::CategorizedEvent {
                category: category.to_owned(),
                event: diagnostic.clone(),
            });
            output.diagnostic_events.push(diagnostic);
        }
        output.logs.push(value_log);
        Ok(output)
    }

    fn encoded_ledger_entries(
        &self,
        resources: &SorobanResources,
    ) -> Result<
        Vec<(
            Option<Vec<u8>>,
            Option<crate::soroban_env_host::e2e_invoke::TtlLedgerEntryMeta>,
        )>,
        SimHostError,
    > {
        let rent_budget = Budget::default();
        let mut entries = std::collections::HashMap::new();
        let mut ttl_by_hash = std::collections::HashMap::new();
        for (key_bytes, entry) in self.ledger_snapshot.iter() {
            if let LedgerEntryData::Ttl(ttl) = &entry.data {
                ttl_by_hash.insert(ttl.key_hash.clone(), ttl.live_until_ledger_seq);
            } else {
                entries.insert(key_bytes, entry);
            }
        }
        let replay_sequence = self.get_ledger_sequence().unwrap_or(0);

        resources
            .footprint
            .read_only
            .iter()
            .chain(resources.footprint.read_write.iter())
            .map(|key| {
                let key_bytes = key
                    .to_xdr(Limits::none())
                    .map_err(|error| SnapshotError::XdrEncoding(error.to_string()))?;
                let Some(entry) = entries.get(&key_bytes) else {
                    return Ok((None, None));
                };
                let encoded_entry = encode_xdr(entry)?;
                let ttl_meta = match &entry.data {
                    LedgerEntryData::ContractData(_) | LedgerEntryData::ContractCode(_) => {
                        let key_hash = Hash(Sha256::digest(&key_bytes).into());
                        let live_until_ledger = ttl_by_hash
                            .get(&key_hash)
                            .copied()
                            .unwrap_or(replay_sequence);
                        Some({
                            let encoded_len =
                                u32::try_from(encoded_entry.len()).unwrap_or(u32::MAX);
                            crate::soroban_env_host::e2e_invoke::entry_size_for_rent(
                                &rent_budget,
                                entry,
                                encoded_len,
                            )
                            .map(|entry_size_for_rent| {
                                crate::soroban_env_host::e2e_invoke::TtlLedgerEntryMeta {
                                    live_until_ledger,
                                    entry_size_for_rent,
                                }
                            })
                        })
                    }
                    _ => None,
                };
                let ttl_meta = match ttl_meta {
                    Some(result) => Some(result.map_err(SimHostError::Host)?),
                    None => None,
                };
                Ok((Some(encoded_entry), ttl_meta))
            })
            .collect()
    }

    fn apply_ledger_changes(
        &mut self,
        changes: &[crate::soroban_env_host::e2e_invoke::LedgerEntryChange],
    ) -> Result<(), SimHostError> {
        for change in changes {
            if !change.read_only {
                if let Some(entry_xdr) = &change.encoded_new_value {
                    let entry = LedgerEntry::from_xdr(entry_xdr, Limits::none()).map_err(
                        |error| SnapshotError::XdrParse(format!("ledger change entry: {error}")),
                    )?;
                    self.ledger_snapshot.insert(change.encoded_key.clone(), entry);
                } else {
                    self.ledger_snapshot.delete(&change.encoded_key);
                }
            }

            if let Some(ttl_change) = &change.ttl_change {
                let key_hash: [u8; 32] = ttl_change.key_hash.as_slice().try_into().map_err(|_| {
                    SnapshotError::XdrParse("ledger change TTL hash has invalid length".to_owned())
                })?;
                let ttl_key = LedgerKey::Ttl(LedgerKeyTtl {
                    key_hash: Hash(key_hash),
                });
                let ttl_key_xdr = encode_xdr(&ttl_key)?;
                if !change.read_only && change.encoded_new_value.is_none() {
                    self.ledger_snapshot.delete(&ttl_key_xdr);
                } else {
                    let sequence = self.get_ledger_sequence().unwrap_or(0);
                    let ttl_entry = LedgerEntry {
                        last_modified_ledger_seq: sequence,
                        data: LedgerEntryData::Ttl(TtlEntry {
                            key_hash: Hash(key_hash),
                            live_until_ledger_seq: ttl_change.new_live_until_ledger,
                        }),
                        ext: LedgerEntryExt::V0,
                    };
                    self.ledger_snapshot.insert(ttl_key_xdr, ttl_entry);
                }
            }
        }
        Ok(())
    }

    /// Returns the budget used for this invocation, if one has been created.
    pub fn invocation_budget(&self) -> Budget {
        self.transaction_budget
            .clone()
            .unwrap_or_else(|| self.inner.budget_cloned())
    }

    /// Sets the trace hook forwarded to the transaction-level invocation API.
    pub fn set_trace_hook(&mut self, trace_hook: Option<TraceHook>) {
        self.trace_hook = trace_hook;
    }

    /// Declares the replayed transaction's footprint and rebuilds host storage
    /// so it is enforced (see [`Self::load_snapshot_into_host`]).
    pub fn set_declared_footprint(
        &mut self,
        footprint: Vec<(LedgerKey, AccessType)>,
    ) -> Result<(), SimHostError> {
        self.declared_footprint = Rc::new(
            footprint
                .into_iter()
                .map(|(key, access)| (Rc::new(key), access))
                .collect(),
        );
        let snapshot = self.ledger_snapshot.fork();
        self.restore_from_snapshot(&snapshot)
    }

    /// Gives the host what stellar-core gives it before invoking an operation:
    /// the source account (for `SourceAccount` credentials) and the
    /// operation's authorization entries.
    ///
    /// With `enforce` the entries are checked like on chain, signatures
    /// included, which needs the real network id in the ledger info. Without
    /// it authorization is recorded instead, so `require_auth` succeeds and
    /// the call can still be stepped through.
    pub fn prepare_invocation(
        &self,
        source_account: AccountId,
        auth_entries: Vec<SorobanAuthorizationEntry>,
        enforce: bool,
    ) -> Result<(), SimHostError> {
        self.inner.set_source_account(source_account)?;
        if enforce {
            self.inner.set_authorization_entries(auth_entries)?;
        } else {
            self.inner.switch_to_recording_auth(false)?;
        }
        Ok(())
    }

    /// Sets the network id signatures are verified against.
    pub fn set_network_id(&self, network_id: [u8; 32]) -> Result<(), SimHostError> {
        self.inner
            .with_mut_ledger_info(|li| li.network_id = network_id)
            .map_err(SimHostError::Host)
    }

    /// Initialize a new Host with optional budget settings and resource calibration.
    #[instrument(
        level = "debug",
        fields(config = ?config)
    )]
    pub fn new(config: HostConfig) -> Self {
        debug!("initializing simulator host");
        let budget = Budget::default();

        if let Some((cpu, mem)) = config.budget_limits {
            let _ = budget.reset_limits(cpu, mem);
        } else if let Some(mem) = config.memory_limit {
            // soroban sdk uses u32::MAX for no limit but casted to u64, or u64::MAX.
            let _ = budget.reset_unlimited();
            let _ = budget.reset_limits(
                budget
                    .get_cpu_insns_consumed()
                    .unwrap_or(0)
                    .saturating_add(u32::MAX as u64),
                mem,
            );
        }

        // Host::with_storage_and_budget is available in recent versions
        let host = Host::with_storage_and_budget(Storage::default(), budget);

        host.set_diagnostic_level(DiagnosticLevel::Debug)
            .expect("failed to set diagnostic level");
        host.set_base_prng_seed(REPLAY_PRNG_SEED)
            .expect("failed to seed host PRNG");

        debug!("simulator host initialized");

        Self {
            inner: host,
            ledger_snapshot: LedgerSnapshot::new(),
            config,
            pending_events: Vec::new(),
            clock: ClockDrift::new(),
            declared_footprint: Rc::default(),
            transaction_budget: None,
            trace_hook: None,
        }
    }

    /// Creates a new host initialized with the provided snapshot contents.
    #[instrument(
        level = "debug",
        fields(config = ?config, snapshot_len = snapshot.len())
    )]
    #[allow(dead_code)]
    pub fn from_snapshot(
        config: HostConfig,
        snapshot: &LedgerSnapshot,
    ) -> Result<Self, SimHostError> {
        Self::from_snapshot_with_footprint(config, snapshot, Rc::default(), None)
    }

    fn from_snapshot_with_footprint(
        config: HostConfig,
        snapshot: &LedgerSnapshot,
        declared_footprint: Rc<Vec<(Rc<LedgerKey>, AccessType)>>,
        replay_sequence: Option<u32>,
    ) -> Result<Self, SimHostError> {
        debug!("restoring simulator host from snapshot");
        let budget = Budget::default();

        if let Some((cpu, mem)) = config.budget_limits {
            let _ = budget.reset_limits(cpu, mem);
        } else if let Some(mem) = config.memory_limit {
            let _ = budget.reset_unlimited();
            let _ = budget.reset_limits(
                budget
                    .get_cpu_insns_consumed()
                    .unwrap_or(0)
                    .saturating_add(u32::MAX as u64),
                mem,
            );
        }

        let host = Host::with_storage_and_budget(Storage::default(), budget);
        Self::load_snapshot_into_host(&host, snapshot, &declared_footprint, replay_sequence)?;
        host.set_diagnostic_level(DiagnosticLevel::Debug)?;
        host.set_base_prng_seed(REPLAY_PRNG_SEED)?;

        debug!("simulator host restored from snapshot");

        Ok(Self {
            inner: host,
            ledger_snapshot: snapshot.fork(),
            config,
            pending_events: Vec::new(),
            clock: ClockDrift::new(),
            declared_footprint,
            transaction_budget: None,
            trace_hook: None,
        })
    }

    /// Checks whether the current memory consumption exceeds the configured limit.
    ///
    /// # Panics
    ///
    /// Panics with `ERR_MEMORY_LIMIT_EXCEEDED` when the Budget reports more
    /// memory consumed than the configured `memory_limit`.
    pub fn check_memory_limit(&self) {
        if let Some(limit) = self.config.memory_limit {
            if let Ok(consumed) = self.invocation_budget().get_mem_bytes_consumed() {
                memory::check_memory_limit(consumed, limit);
            }
        }
    }

    /// Replaces the current host with a freshly initialized host loaded from the snapshot.
    ///
    /// # Allocator Safety
    ///
    /// This method drops the old [`SimHost`] (including the Soroban `Host` and its
    /// `Budget`) and moves a newly constructed `SimHost` into place.  Rust's standard
    /// drop semantics guarantee that:
    ///
    /// 1. All allocations owned by the old `Host` (Wasm linear memory, storage maps,
    ///    event buffers, etc.) are freed before the move.
    /// 2. The new `Host` starts with a fresh `Budget` whose limits match the original
    ///    `SimHost`'s configuration, ensuring post-rollback memory accounting is
    ///    consistent with the snapshot point.
    /// 3. `Arc`-based sharing in [`LedgerSnapshot`](crate::snapshot::LedgerSnapshot)
    ///    is properly reference-counted, so forked snapshots that are still alive
    ///    elsewhere are not affected.
    #[instrument(level = "debug", fields(snapshot_len = snapshot.len()), skip(self))]
    pub fn restore_from_snapshot(&mut self, snapshot: &LedgerSnapshot) -> Result<(), SimHostError> {
        debug!("restoring current host from snapshot");
        let preserved_ledger_info = self.inner.with_ledger_info(|li| Ok(li.clone())).ok();
        let mut restored = Self::from_snapshot_with_footprint(
            self.config.clone(),
            snapshot,
            Rc::clone(&self.declared_footprint),
            preserved_ledger_info
                .as_ref()
                .map(|li| li.sequence_number)
                .filter(|seq| *seq > 0),
        )?;
        // `*self = restored` drops the old SimHost (including the old Soroban Host
        // and its Budget) and moves the freshly-constructed SimHost into place.
        // The old Host's Drop impl frees all its allocations — this is the key
        // guarantee that prevents dangling pointers and double-frees after rollback.
        // NOTE: We preserve the clock state across rollback so that time progression
        // continues even when rewinding ledger state.
        let preserved_clock = self.clock.clone();
        // The ledger context belongs to the replay, not to any one snapshot of
        // storage. Entries are injected one at a time and every injection comes
        // through here, so without this a ledger context established before
        // loading state would be discarded by the very first entry and the host
        // would fail execution with "missing ledger info".
        restored.trace_hook = self.trace_hook.clone();
        *self = restored;
        self.clock = preserved_clock;
        if let Some(info) = preserved_ledger_info {
            self.inner
                .set_ledger_info(info)
                .map_err(SimHostError::Host)?;
        }
        Ok(())
    }

    /// Captures the current host storage as a reusable ledger snapshot.
    #[instrument(level = "debug", skip(self))]
    pub fn capture_snapshot(&self) -> Result<LedgerSnapshot, SimHostError> {
        debug!(
            snapshot_len = self.ledger_snapshot.len(),
            "capturing ledger snapshot"
        );
        Ok(self.ledger_snapshot.fork())
    }

    /// Returns the host events that have been emitted so far.
    #[instrument(level = "debug", skip(self))]
    pub fn events(&self) -> Result<Events, SimHostError> {
        debug!("fetching host events");
        Ok(self.inner.get_events()?)
    }

    /// Returns the host events as a cloned vector for external history tracking.
    #[instrument(level = "debug", skip(self))]
    pub fn event_log(&self) -> Result<Vec<HostEvent>, SimHostError> {
        debug!("fetching host event log");
        Ok(self.events()?.0)
    }

    /// Stores or replaces a ledger entry by rebuilding the host from the updated snapshot.
    #[instrument(level = "debug", skip(self, entry))]
    pub fn set_ledger_entry(
        &mut self,
        key: crate::soroban_env_host::xdr::LedgerKey,
        entry: crate::soroban_env_host::xdr::LedgerEntry,
    ) -> Result<(), SimHostError> {
        debug!("setting ledger entry");
        let key_bytes = key
            .to_xdr(Limits::none())
            .map_err(|e| SnapshotError::XdrEncoding(format!("Failed to encode key: {e}")))?;
        self.ledger_snapshot.insert(key_bytes, entry);
        let snapshot = self.ledger_snapshot.fork();
        self.restore_from_snapshot(&snapshot)
    }

    /// Loads every snapshot entry into the host's enforcing-mode storage.
    ///
    /// soroban-env-host 28+ made `Footprint`, `FootprintMap`, `StorageMap`
    /// and `Storage::with_enforcing_footprint_and_map` crate-private, so the
    /// footprint can no longer be assembled outside the host. The supported
    /// entry point is `Host::setup_storage_entry` (testutils), which records
    /// the key in the enforcing footprint with the given access type and puts
    /// the entry (plus its live-until ledger) into the storage map. The result
    /// is:
    ///
    /// - keys the transaction declared in its footprint get the declared
    ///   access type, so a write to a read-only key fails with
    ///   `Storage/ExceededLimit` exactly as it does on chain;
    /// - declared keys the snapshot has no entry for are registered as absent,
    ///   so the transaction can create them (nonces, new balances) instead of
    ///   failing as "outside of the footprint";
    /// - snapshot entries the transaction did not declare (mock overrides,
    ///   hand-built requests without a Soroban footprint) stay read-write;
    /// - keys in neither fail with `Storage/ExceededLimit`;
    /// - TTL entries are folded into the live-until ledger of the contract
    ///   entry they belong to, so archived (expired) persistent entries are
    ///   still reported as archived by the host;
    /// - a contract entry supplied without its TTL entry is taken to be live
    ///   at the replay ledger (`replay_sequence`): it is in the replay's
    ///   pre-state, so the transaction could access it, and without any TTL
    ///   the host refuses to write it ("unexpected contract entry without
    ///   TTL"). This happens when the entry's TTL was not in the metadata and
    ///   the entry no longer exists on the network to fetch one for.
    #[instrument(
        level = "debug",
        fields(snapshot_len = snapshot.len(), footprint_len = declared_footprint.len()),
        skip(host, declared_footprint)
    )]
    fn load_snapshot_into_host(
        host: &Host,
        snapshot: &LedgerSnapshot,
        declared_footprint: &[(Rc<LedgerKey>, AccessType)],
        replay_sequence: Option<u32>,
    ) -> Result<(), SimHostError> {
        debug!("loading snapshot into host storage");

        let mut undeclared_or_absent: std::collections::BTreeMap<Rc<LedgerKey>, AccessType> =
            declared_footprint.iter().cloned().collect();

        let mut ttl_by_hash = std::collections::HashMap::new();
        for (_, entry) in snapshot.iter() {
            if let crate::soroban_env_host::xdr::LedgerEntryData::Ttl(ref ttl) = entry.data {
                ttl_by_hash.insert(ttl.key_hash.clone(), ttl.live_until_ledger_seq);
            }
        }

        for (key_bytes, entry) in snapshot.iter() {
            let key = Rc::new(crate::snapshot::decode_ledger_key(
                &base64::engine::general_purpose::STANDARD.encode(key_bytes),
            )?);
            // LedgerKey::Ttl is metadata used for TTL tracking and is attached to contract entries,
            // not stored directly in host storage map.
            if matches!(entry.data, crate::soroban_env_host::xdr::LedgerEntryData::Ttl(_))
                || matches!(*key, crate::soroban_env_host::xdr::LedgerKey::Ttl(_))
            {
                continue;
            }
            let live_until = match &entry.data {
                crate::soroban_env_host::xdr::LedgerEntryData::ContractData(_)
                | crate::soroban_env_host::xdr::LedgerEntryData::ContractCode(_) => {
                    crate::state::compute_key_hash(&key)
                        .ok()
                        .and_then(|h| ttl_by_hash.get(&h).copied())
                        .or(replay_sequence)
                }
                _ => None,
            };
            let access = undeclared_or_absent
                .remove(&key)
                .unwrap_or(AccessType::ReadWrite);
            host.setup_storage_entry(key, Some((Rc::new(entry.clone()), live_until)), access)?;
        }

        // Declared keys with no entry: the transaction found them absent.
        for (key, access) in undeclared_or_absent {
            if matches!(*key, LedgerKey::Ttl(_)) {
                continue;
            }
            host.setup_storage_entry(key, None, access)?;
        }

        debug!("snapshot loaded into host storage");
        Ok(())
    }

    /// Set the contract ID for execution context.
    #[allow(dead_code)]
    pub fn set_contract_id(&mut self, _id: Hash) {}

    /// Set the function name to invoke.
    #[allow(dead_code)]
    pub fn set_fn_name(&mut self, _name: &str) -> Result<(), HostError> {
        Ok(())
    }

    /// Convert a u32 to a Soroban Val.
    #[allow(dead_code)]
    pub fn val_from_u32(&self, v: u32) -> Val {
        Val::from_u32(v).into()
    }

    /// Convert a Val back to u32.
    #[allow(dead_code)]
    pub fn val_to_u32(&self, v: Val) -> Result<u32, HostError> {
        v.try_into_val(&self.inner).map_err(|_| {
            EnvError::from_type_and_code(ScErrorType::Value, ScErrorCode::InvalidInput).into()
        })
    }

    /// Buffer a contract event for inclusion in the next snapshot.
    ///
    /// Call this from the simulation loop each time an event is emitted so that
    /// `drain_events_for_snapshot` can associate the right events with each
    /// snapshot window.
    #[allow(dead_code)]
    pub fn push_event(&mut self, event: String) {
        debug!(event = %event, "buffering pending simulator event");
        self.pending_events.push(event);
    }

    /// Return all events buffered since the last snapshot and clear the buffer.
    ///
    /// The returned `Vec` is moved into the `events` field of the `StateSnapshot`
    /// being constructed.  After this call the buffer is empty and ready for the
    /// next snapshot window.
    #[allow(dead_code)]
    #[instrument(level = "debug", skip(self))]
    pub fn drain_events_for_snapshot(&mut self) -> Vec<String> {
        let drained = std::mem::take(&mut self.pending_events);
        debug!(drained = drained.len(), "drained pending simulator events");
        drained
    }

    // ========== Clock Drift API ==========

    /// Advances the simulated ledger clock by the specified number of seconds.
    ///
    /// This is useful for testing time-bound contracts. The clock advancement
    /// is preserved across snapshot capture/restore operations, allowing tests
    /// to advance time during rollback-and-resume scenarios.
    ///
    /// # Arguments
    /// * `seconds` - Number of seconds to advance (can be negative to go backwards)
    ///
    /// # Example
    /// ```ignore
    /// host.advance_clock(3600); // Advance by 1 hour
    /// ```
    #[allow(dead_code)]
    pub fn advance_clock(&mut self, seconds: i64) {
        self.clock.advance_clock(seconds);
        debug!(seconds = seconds, "advanced simulator clock");
    }

    /// Sets the simulated ledger clock to an absolute timestamp.
    ///
    /// This overrides any previous base timestamp and accumulated drift,
    /// useful for jump-to-time test scenarios.
    ///
    /// # Arguments
    /// * `timestamp` - Absolute ledger timestamp in seconds since Unix epoch
    ///
    /// # Example
    /// ```ignore
    /// host.set_clock(1700000000); // Set to Nov 15, 2023
    /// ```
    #[allow(dead_code)]
    pub fn set_clock(&mut self, timestamp: u64) {
        self.clock.set_clock(timestamp);
        debug!(
            timestamp = timestamp,
            "set simulator clock to absolute value"
        );
    }

    /// Returns the current simulated ledger clock timestamp.
    ///
    /// Returns the ledger timestamp in seconds since Unix epoch.
    /// If no base was set, returns system time plus any accumulated drift.
    ///
    /// # Returns
    /// Ledger timestamp in seconds since Unix epoch
    #[allow(dead_code)]
    pub fn get_clock(&self) -> u64 {
        self.clock.get_clock()
    }

    /// Initializes the clock to a specific base timestamp.
    ///
    /// This is typically called during simulator setup to establish a
    /// consistent starting time for test scenarios.
    ///
    /// # Arguments
    /// * `timestamp` - Base ledger timestamp in seconds since Unix epoch
    #[allow(dead_code)]
    pub fn init_clock(&mut self, timestamp: u64) {
        self.clock = ClockDrift::with_timestamp(timestamp);
        debug!(timestamp = timestamp, "initialized simulator clock");
    }

    /// Resets the clock to its initial state (no drift, no override).
    #[allow(dead_code)]
    pub fn reset_clock(&mut self) {
        self.clock.reset();
        debug!("reset simulator clock");
    }

    /// Sets the replay ledger sequence number on the host's ledger info.
    #[allow(dead_code)]
    pub fn set_ledger_sequence(&self, sequence: u32) -> Result<(), SimHostError> {
        self.set_ledger_context(sequence, None, None, None)
    }

    /// Establishes the ledger a replay runs against.
    ///
    /// The host refuses to execute without ledger info at all ("missing ledger
    /// info"), and refuses a protocol older than its own floor ("ledger
    /// protocol version too old for host"). Defaulting to the protocol this
    /// build of the host understands keeps the default working across host
    /// upgrades, where a pinned number quietly ages out.
    pub fn set_ledger_context(
        &self,
        sequence: u32,
        timestamp: Option<u64>,
        protocol_version: Option<u32>,
        request: Option<&crate::types::SimulationRequest>,
    ) -> Result<(), SimHostError> {
        let existing_info = self.inner.with_ledger_info(|li| Ok(li.clone())).ok();
        if existing_info.is_none()
            && request.map_or(true, |request| {
                request.min_temp_entry_ttl.is_none()
                    || request.min_persistent_entry_ttl.is_none()
                    || request.max_entry_ttl.is_none()
            })
        {
            warn!(
                "state archival TTL settings were not supplied; using simulator fallback values"
            );
        }
        let mut info = existing_info.unwrap_or_else(|| crate::soroban_env_host::LedgerInfo {
            protocol_version: host_protocol_version(),
            sequence_number: sequence,
            timestamp: timestamp.unwrap_or_else(|| self.clock.get_clock()),
            network_id: [0u8; 32],
            base_reserve: DEFAULT_BASE_RESERVE,
            min_temp_entry_ttl: DEFAULT_MIN_TEMP_ENTRY_TTL,
            min_persistent_entry_ttl: DEFAULT_MIN_PERSISTENT_ENTRY_TTL,
            max_entry_ttl: DEFAULT_MAX_ENTRY_TTL,
        });

        info.sequence_number = sequence;
        if let Some(ts) = timestamp {
            info.timestamp = ts;
        }
        if let Some(version) = protocol_version {
            info.protocol_version = version;
        }
        if let Some(base_reserve) = request.and_then(|request| request.base_reserve) {
            info.base_reserve = base_reserve;
        }
        if let Some(min_temp_entry_ttl) = request.and_then(|request| request.min_temp_entry_ttl) {
            info.min_temp_entry_ttl = min_temp_entry_ttl;
        }
        if let Some(min_persistent_entry_ttl) =
            request.and_then(|request| request.min_persistent_entry_ttl)
        {
            info.min_persistent_entry_ttl = min_persistent_entry_ttl;
        }
        if let Some(max_entry_ttl) = request.and_then(|request| request.max_entry_ttl) {
            info.max_entry_ttl = max_entry_ttl;
        }

        self.inner.set_ledger_info(info).map_err(SimHostError::Host)
    }

    /// Returns the current simulated ledger sequence, if configured.
    #[allow(dead_code)]
    pub fn get_ledger_sequence(&self) -> Option<u32> {
        self.inner
            .with_ledger_info(|li| Ok(li.sequence_number))
            .ok()
    }

    /// Returns a clone of the host's configured `LedgerInfo`.
    #[allow(dead_code)]
    pub fn ledger_info(&self) -> Result<crate::soroban_env_host::LedgerInfo, SimHostError> {
        self.inner
            .with_ledger_info(|li| Ok(li.clone()))
            .map_err(SimHostError::Host)
    }

    /// Applies ledger sequence, clock initialization/drift, and protocol version
    /// from a deserialized [`SimulationRequest`](crate::types::SimulationRequest).
    pub fn apply_request_ledger_context(
        &mut self,
        request: &crate::types::SimulationRequest,
    ) -> Result<(), SimHostError> {
        if let Some(ts) = request.ledger_timestamp {
            self.init_clock(ts);
        }
        if let Some(seconds) = request.clock_advance_seconds {
            self.advance_clock(seconds);
        }

        if request.ledger_sequence.is_some()
            || request.ledger_timestamp.is_some()
            || request.clock_advance_seconds.is_some()
            || request.protocol_version.is_some()
            || request.network_passphrase.is_some()
            || request.min_temp_entry_ttl.is_some()
            || request.min_persistent_entry_ttl.is_some()
            || request.max_entry_ttl.is_some()
            || self.get_ledger_sequence().is_none()
        {
            let seq = request
                .ledger_sequence
                .or_else(|| self.get_ledger_sequence())
                .unwrap_or(0);
            let effective_timestamp =
                if request.ledger_timestamp.is_some() || request.clock_advance_seconds.is_some() {
                    Some(self.get_clock())
                } else {
                    None
                };
            if let Some(version) = request.protocol_version {
                check_replay_protocol(version)?;
            }
            self.set_ledger_context(
                seq,
                effective_timestamp,
                request.protocol_version,
                Some(request),
            )?;
            if let Some(passphrase) = &request.network_passphrase {
                self.set_network_id(crate::replay::network_id(passphrase))?;
            }
        }

        Ok(())
    }
}

impl Drop for SimHost {
    /// Clean up resources when the SimHost is dropped.
    /// This ensures temp files, sockets, and other resources are properly released.
    fn drop(&mut self) {
        // 1. Clear pending events to release any references
        self.pending_events.clear();

        // 2. The inner Host will be dropped automatically, but we can explicitly release resources
        // The Host's storage and budget will be cleaned up when it's dropped

        // 3. Clear the ledger snapshot to release any held references
        // LedgerSnapshot holds Rc pointers that need to be released
        // The fork() method creates clones, so clearing the snapshot helps with memory
        // We use std::mem::take to clear it without causing a double borrow
        let _ = std::mem::take(&mut self.ledger_snapshot);

        // HostConfig contains only configuration values and does not require
        // explicit cleanup.
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::soroban_env_host::xdr::{
        AccountEntry, AccountEntryExt, AccountId, Asset, ContractDataDurability,
        ContractDataEntry, ContractId, Hash, Int128Parts, InvokeContractArgs, LedgerEntry,
        LedgerEntryData, LedgerEntryExt, LedgerFootprint, LedgerKey, LedgerKeyAccount,
        LedgerKeyContractData, PublicKey, ScAddress, ScSymbol, ScVal, SequenceNumber,
        SorobanResources, String32, StringM, Thresholds, Uint256,
    };
    use crate::soroban_env_host::EnvBase;
    use std::str::FromStr;

    const TIMEOUT_TEST_SLEEP_ENV: &str = "ERST_SIM_TIMEOUT_TEST_SLEEP";

    #[test]
    fn declared_disk_read_bytes_must_cover_footprint_entries() {
        let account_key = LedgerKey::Account(LedgerKeyAccount {
            account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([1; 32]))),
        });
        let entry_bytes = vec![0; 128];
        let footprint = LedgerFootprint {
            read_only: vec![account_key].try_into().unwrap(),
            read_write: Default::default(),
        };
        let entries = vec![(Some(entry_bytes.clone()), None)];
        let mut resources = SorobanResources {
            footprint,
            instructions: 1_000_000,
            disk_read_bytes: (entry_bytes.len() - 1) as u32,
            write_bytes: 0,
        };

        let error = enforce_disk_read_bytes(&resources, &entries)
            .expect_err("undersized disk-read declaration must fail");
        assert!(format!("{error:?}").contains("Budget"));
        assert!(format!("{error:?}").contains("ExceededLimit"));

        resources.disk_read_bytes = entry_bytes.len() as u32;
        enforce_disk_read_bytes(&resources, &entries)
            .expect("exact disk-read declaration must succeed");
    }

    #[test]
    fn timeout_test_worker() {
        if std::env::var_os(TIMEOUT_TEST_SLEEP_ENV).is_some() {
            loop {
                std::hint::spin_loop();
            }
        }
    }

    #[test]
    fn test_runner_timeout_configuration() {
        assert_eq!(RunnerConfig::default().timeout(), Duration::from_secs(30));
        assert_eq!(
            RunnerConfig::default()
                .with_timeout(Duration::from_millis(250))
                .timeout(),
            Duration::from_millis(250)
        );
    }

    #[test]
    fn test_timed_out_worker_returns_timeout_error() {
        let executable = std::env::current_exe().expect("test executable should be available");
        let mut command = Command::new(executable);
        command
            .args([
                "--exact",
                "runner::tests::timeout_test_worker",
                "--nocapture",
            ])
            .env(TIMEOUT_TEST_SLEEP_ENV, "1");

        let result = run_command_with_timeout(command, b"", Duration::from_millis(100));
        assert!(matches!(
            result,
            Err(SimHostError::Timeout { limit_ms: 100, .. })
        ));
    }

    #[test]
    fn test_host_initialization() {
        let host = SimHost::new(HostConfig::default());
        // Basic assertion that host is functional
        assert!(host.inner.budget_cloned().get_cpu_insns_consumed().is_ok());
    }

    #[test]
    fn request_without_ledger_overrides_gets_default_ledger_context() {
        let mut host = SimHost::new(HostConfig::default());
        let request: crate::types::SimulationRequest = serde_json::from_value(serde_json::json!({
            "envelope_xdr": "",
            "result_meta_xdr": "",
            "enable_optimization_advisor": false,
        }))
        .expect("minimal request should deserialize");

        host.apply_request_ledger_context(&request)
            .expect("default ledger context should be initialized");

        let info = host.ledger_info().expect("ledger info should be available");
        assert_eq!(info.sequence_number, 0);
        assert_eq!(info.protocol_version, host_protocol_version());
        assert_eq!(info.base_reserve, DEFAULT_BASE_RESERVE);
    }

    #[test]
    fn request_archival_ttl_settings_are_applied_to_ledger_info() {
        let mut host = SimHost::new(HostConfig::default());
        let request: crate::types::SimulationRequest = serde_json::from_value(serde_json::json!({
            "envelope_xdr": "",
            "result_meta_xdr": "",
            "enable_optimization_advisor": false,
            "min_temp_entry_ttl": 23,
            "min_persistent_entry_ttl": 4567,
            "max_entry_ttl": 7654321,
        }))
        .expect("request with archival TTL settings should deserialize");

        host.apply_request_ledger_context(&request)
            .expect("request ledger context should be applied");

        let info = host.ledger_info().expect("ledger info should be available");
        assert_eq!(info.min_temp_entry_ttl, 23);
        assert_eq!(info.min_persistent_entry_ttl, 4567);
        assert_eq!(info.max_entry_ttl, 7_654_321);
    }

    #[test]
    fn request_base_reserve_is_applied_to_ledger_info() {
        for expected_base_reserve in [5_000_000, 10] {
            let mut host = SimHost::new(HostConfig::default());
            let request: crate::types::SimulationRequest =
                serde_json::from_value(serde_json::json!({
                    "envelope_xdr": "",
                    "result_meta_xdr": "",
                    "enable_optimization_advisor": false,
                    "base_reserve": expected_base_reserve,
                }))
                .expect("request with base reserve should deserialize");

            host.apply_request_ledger_context(&request)
                .expect("request ledger context should be applied");

            let info = host.ledger_info().expect("ledger info should be available");
            assert_eq!(info.base_reserve, expected_base_reserve);
        }
    }

    fn add_test_account(host: &Host, account_id: AccountId, balance: i64) {
        let key = Rc::new(LedgerKey::Account(LedgerKeyAccount {
            account_id: account_id.clone(),
        }));
        let entry = Rc::new(LedgerEntry {
            last_modified_ledger_seq: 1,
            data: LedgerEntryData::Account(AccountEntry {
                account_id,
                balance,
                seq_num: SequenceNumber(0),
                num_sub_entries: 0,
                inflation_dest: None,
                flags: 0,
                home_domain: String32(StringM::from_str("").unwrap()),
                thresholds: Thresholds([1, 0, 0, 0]),
                signers: Default::default(),
                ext: AccountEntryExt::V0,
            }),
            ext: LedgerEntryExt::V0,
        });
        host.setup_storage_entry(key, Some((entry, None)), AccessType::ReadWrite)
            .expect("test account should be stored");
    }

    fn run_native_sac_transfer(base_reserve: u32) -> Result<ScVal, HostError> {
        let host = Host::test_host_with_recording_footprint();
        host.with_mut_ledger_info(|info| info.base_reserve = base_reserve)?;

        let sender = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([1; 32])));
        let recipient = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([2; 32])));
        add_test_account(&host, sender.clone(), 11_000_000);
        add_test_account(&host, recipient.clone(), 20_000_000);

        let asset_xdr = Asset::Native
            .to_xdr(Limits::none())
            .expect("native asset should serialize");
        let asset = host.bytes_new_from_slice(&asset_xdr)?;
        let sac_address = host.create_asset_contract(asset)?;
        let contract_address = host.scaddress_from_address(sac_address)?;
        host.set_source_account(sender.clone())?;
        host.switch_to_recording_auth(false)?;

        host.invoke_function(HostFunction::InvokeContract(InvokeContractArgs {
            contract_address,
            function_name: ScSymbol("transfer".try_into().unwrap()),
            args: vec![
                ScVal::Address(ScAddress::Account(sender)),
                ScVal::Address(ScAddress::Account(recipient)),
                ScVal::I128(Int128Parts {
                    hi: 0,
                    lo: 2_000_000,
                }),
            ]
            .try_into()
            .unwrap(),
        }))
    }

    #[test]
    fn sac_native_transfer_respects_ledger_base_reserve() {
        assert!(
            run_native_sac_transfer(5_000_000).is_err(),
            "transfer below the two-reserve minimum must fail"
        );
        assert!(
            run_native_sac_transfer(10).is_ok(),
            "the same transfer should pass with a 10-stroop reserve"
        );
    }

    #[test]
    fn test_panic_recovery_wraps_host_execution() {
        let host = SimHost::new(HostConfig::default());
        let result = host.with_panic_recovery(|| panic!("memory violation"));

        assert!(
            matches!(result, Err(SimHostError::Panic(message)) if message.contains("memory violation"))
        );
    }

    #[test]
    fn test_configuration() {
        let mut host = SimHost::new(HostConfig::default());
        // Test setting contract ID (dummy hash)
        let hash = Hash([0u8; 32]);
        host.set_contract_id(hash);

        host.set_fn_name("add")
            .expect("failed to set function name");
    }

    #[test]
    fn test_simple_value_handling() {
        let host = SimHost::new(HostConfig::default());

        let val_a = host.val_from_u32(10);
        let val_b = host.val_from_u32(20);

        let res_a = host.val_to_u32(val_a).expect("conversion failed");
        let res_b = host.val_to_u32(val_b).expect("conversion failed");

        assert_eq!(res_a + res_b, 30);
    }

    #[test]
    fn test_restore_from_snapshot_replaces_mutated_storage_and_clears_host_events() {
        let mut host = SimHost::new(HostConfig::default());
        let first_key = Rc::new(LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([1u8; 32]))),
            key: ScVal::U32(1),
            durability: ContractDataDurability::Persistent,
        }));
        let first_entry = Rc::new(LedgerEntry {
            last_modified_ledger_seq: 1,
            data: LedgerEntryData::ContractData(ContractDataEntry {
                ext: crate::soroban_env_host::xdr::ExtensionPoint::V0,
                contract: ScAddress::Contract(ContractId(Hash([1u8; 32]))),
                key: ScVal::U32(1),
                durability: ContractDataDurability::Persistent,
                val: ScVal::U32(10),
            }),
            ext: LedgerEntryExt::V0,
        });
        host.set_ledger_entry(first_key.as_ref().clone(), first_entry.as_ref().clone())
            .expect("initial entry should be stored");
        host.inner
            .log_from_slice("before snapshot", &[])
            .expect("diagnostic event should be recorded");

        let snapshot = host.capture_snapshot().expect("snapshot should capture");

        let second_key = Rc::new(LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([2u8; 32]))),
            key: ScVal::U32(2),
            durability: ContractDataDurability::Persistent,
        }));
        let second_entry = Rc::new(LedgerEntry {
            last_modified_ledger_seq: 2,
            data: LedgerEntryData::ContractData(ContractDataEntry {
                ext: crate::soroban_env_host::xdr::ExtensionPoint::V0,
                contract: ScAddress::Contract(ContractId(Hash([2u8; 32]))),
                key: ScVal::U32(2),
                durability: ContractDataDurability::Persistent,
                val: ScVal::U32(20),
            }),
            ext: LedgerEntryExt::V0,
        });
        host.set_ledger_entry(second_key.as_ref().clone(), second_entry.as_ref().clone())
            .expect("mutated entry should be stored");
        host.inner
            .log_from_slice("after snapshot", &[])
            .expect("later event should be recorded");

        host.restore_from_snapshot(&snapshot)
            .expect("restoring snapshot should succeed");

        let restored = host
            .capture_snapshot()
            .expect("restored snapshot should capture");
        assert_eq!(restored.len(), 1);
        assert!(restored
            .get(&first_key.to_xdr(Limits::none()).unwrap())
            .is_some());
        assert!(restored
            .get(&second_key.to_xdr(Limits::none()).unwrap())
            .is_none());
        assert!(
            host.events().expect("events should read").0.is_empty(),
            "fresh host should not retain post-rollback host events"
        );
    }

    #[test]
    fn test_clock_advance() {
        let mut host = SimHost::new(HostConfig::default());
        host.init_clock(1700000000);
        assert_eq!(host.get_clock(), 1700000000);

        host.advance_clock(3600);
        assert_eq!(host.get_clock(), 1700003600);

        host.advance_clock(3600);
        assert_eq!(host.get_clock(), 1700007200);
    }

    #[test]
    fn test_clock_set_absolute() {
        let mut host = SimHost::new(HostConfig::default());
        host.init_clock(1700000000);
        host.advance_clock(5000);
        assert_eq!(host.get_clock(), 1700005000);

        host.set_clock(1800000000);
        assert_eq!(host.get_clock(), 1800000000);
    }

    #[test]
    fn test_clock_preserved_across_snapshot_restore() {
        let mut host = SimHost::new(HostConfig::default());
        host.init_clock(1700000000);

        let snapshot = host.capture_snapshot().expect("snapshot should capture");

        // Advance clock after snapshot
        host.advance_clock(3600);
        assert_eq!(host.get_clock(), 1700003600);

        // Restore from snapshot (ledger state resets but clock continues)
        host.restore_from_snapshot(&snapshot)
            .expect("restore should succeed");

        // Clock should be preserved with the advancement
        assert_eq!(host.get_clock(), 1700003600);
    }

    #[test]
    fn test_clock_reset() {
        let mut host = SimHost::new(HostConfig::default());
        host.init_clock(1700000000);
        host.advance_clock(5000);
        assert_eq!(host.get_clock(), 1700005000);

        host.reset_clock();
        // After reset, should be system time (approximately now)
        let current = host.get_clock();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        // Should be within 1 second
        assert!((current as i64 - now as i64).abs() <= 1);
    }
}
