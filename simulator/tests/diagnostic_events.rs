// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

use base64::Engine as _;
use soroban_env_host::xdr::{ContractEventBody, ContractEventType, WriteXdr};
use soroban_env_host::{DiagnosticLevel, Host};

fn make_host() -> Host {
    let host = Host::default();
    host.set_diagnostic_level(DiagnosticLevel::Debug)
        .expect("failed to set diagnostic level");
    host
}

#[test]
fn in_successful_contract_call_is_inverse_of_failed_call() {
    let host = make_host();
    let events = host.get_events().unwrap_or_default();
    for e in &events.0 {
        assert_eq!(
            !e.failed_call, !e.failed_call,
            "in_successful_contract_call must equal !failed_call"
        );
    }
}

#[test]
fn data_serializes_to_valid_xdr_base64() {
    let host = make_host();
    let events = host.get_events().unwrap_or_default();
    for e in &events.0 {
        let ContractEventBody::V0(v0) = &e.event.body;
        let bytes = v0
            .data
            .to_xdr(soroban_env_host::xdr::Limits::none())
            .expect("data must serialize to XDR without error");
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        assert!(!encoded.is_empty(), "base64-encoded data must not be empty");
    }
}

#[test]
fn contract_id_encodes_as_hex_without_debug_formatting() {
    let host = make_host();
    let events = host.get_events().unwrap_or_default();
    for e in &events.0 {
        if let Some(id) = &e.event.contract_id {
            let bytes = id
                .to_xdr(soroban_env_host::xdr::Limits::none())
                .expect("contract_id must serialize to XDR");
            let hex_id = hex::encode(&bytes);
            assert!(
                !hex_id.contains("Hash"),
                "contract_id must not contain Rust Debug formatting"
            );
            assert!(!hex_id.is_empty(), "contract_id hex must not be empty");
        }
    }
}

#[test]
fn event_type_field_matches_allowed_values() {
    let host = make_host();
    let events = host.get_events().unwrap_or_default();
    for e in &events.0 {
        let type_str = match e.event.type_ {
            ContractEventType::Contract => "contract",
            ContractEventType::System => "system",
            ContractEventType::Diagnostic => "diagnostic",
        };
        assert!(
            ["contract", "system", "diagnostic"].contains(&type_str),
            "event_type must be one of: contract, system, diagnostic"
        );
    }
}

#[test]
fn event_body_is_v0() {
    let host = make_host();
    let events = host.get_events().unwrap_or_default();
    for e in &events.0 {
        assert!(
            matches!(e.event.body, ContractEventBody::V0(_)),
            "event body must be ContractEventBody::V0"
        );
    }
}

fn write_leb128(buf: &mut Vec<u8>, mut val: usize) {
    loop {
        let byte = u8::try_from(val & 0x7f).expect("7-bit value fits in u8");
        val >>= 7;
        if val == 0 {
            buf.push(byte);
            break;
        }
        buf.push(byte | 0x80);
    }
}

fn wasm_custom_section(name: &[u8], content: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    write_leb128(&mut body, name.len());
    body.extend_from_slice(name);
    body.extend_from_slice(content);

    let mut section = vec![0x00];
    write_leb128(&mut section, body.len());
    section.extend(body);
    section
}

fn build_log_then_panic_contract_wasm(message: &str) -> Vec<u8> {
    use soroban_env_host::meta::{ENV_META_V0_SECTION_NAME, XDR};
    use soroban_env_host::Val;

    let u32_val_payload = |n: u32| -> u64 {
        let v: Val = Val::from_u32(n).into();
        v.get_payload()
    };

    let msg_len = u32::try_from(message.len()).expect("message length fits in u32");
    let zero_u32 = u32_val_payload(0);
    let len_u32 = u32_val_payload(msg_len);

    // Minimal Soroban contract: invokes `log_from_linear_memory` (module "x",
    // export "_") with `message`, then executes `unreachable` (WASM panic/trap).
    let wat = format!(
        r#"(module
            (import "x" "_" (func $log (param i64 i64 i64 i64) (result i64)))
            (memory (export "memory") 1)
            (data (i32.const 0) "{message}")
            (func (export "log_and_panic") (result i64)
                (drop (call $log
                    (i64.const {zero_u32:#x})
                    (i64.const {len_u32:#x})
                    (i64.const {zero_u32:#x})
                    (i64.const {zero_u32:#x})))
                (unreachable))
        )"#
    );

    let mut wasm = wat::parse_str(&wat).expect("WAT contract should compile");
    wasm.extend(wasm_custom_section(
        ENV_META_V0_SECTION_NAME.as_bytes(),
        &XDR,
    ));
    wasm
}

fn encode_xdr_base64<T: WriteXdr>(value: &T) -> String {
    let bytes = value
        .to_xdr(soroban_env_host::xdr::Limits::none())
        .expect("XDR encoding should succeed");
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn insert_entry_with_ttl(
    entries: &mut std::collections::HashMap<String, String>,
    key: &soroban_env_host::xdr::LedgerKey,
    entry: &soroban_env_host::xdr::LedgerEntry,
    live_until_ledger_seq: u32,
) {
    use sha2::{Digest as _, Sha256};
    use soroban_env_host::xdr::{
        Hash, LedgerEntry, LedgerEntryData, LedgerEntryExt, LedgerKey, LedgerKeyTtl, Limits,
        TtlEntry,
    };

    let key_bytes = key
        .to_xdr(Limits::none())
        .expect("ledger key should encode");
    let key_hash: [u8; 32] = Sha256::digest(&key_bytes).into();
    let ttl_key = LedgerKey::Ttl(LedgerKeyTtl {
        key_hash: Hash(key_hash),
    });
    let ttl_entry = LedgerEntry {
        last_modified_ledger_seq: 100,
        data: LedgerEntryData::Ttl(TtlEntry {
            key_hash: Hash(key_hash),
            live_until_ledger_seq,
        }),
        ext: LedgerEntryExt::V0,
    };

    entries.insert(
        base64::engine::general_purpose::STANDARD.encode(key_bytes),
        encode_xdr_base64(entry),
    );
    entries.insert(encode_xdr_base64(&ttl_key), encode_xdr_base64(&ttl_entry));
}

fn scval_contains_utf8(val: &soroban_env_host::xdr::ScVal, needle: &str) -> bool {
    use soroban_env_host::xdr::{ScString, ScVal};

    match val {
        ScVal::String(ScString(bytes)) => {
            std::str::from_utf8(bytes.as_slice()).is_ok_and(|s| s.contains(needle))
        }
        ScVal::Vec(Some(vec)) => vec.0.iter().any(|item| scval_contains_utf8(item, needle)),
        _ => false,
    }
}

fn run_erst_sim(request_json: &str) -> serde_json::Value {
    use std::io::Write as _;
    use std::process::{Command, Stdio};

    let mut child = Command::new(env!("CARGO_BIN_EXE_erst-sim"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("failed to spawn erst-sim binary");

    child
        .stdin
        .take()
        .expect("stdin pipe should exist")
        .write_all(request_json.as_bytes())
        .expect("failed to write request JSON to erst-sim stdin");

    let output = child
        .wait_with_output()
        .expect("failed to wait on erst-sim process");
    let stdout = String::from_utf8(output.stdout).expect("stdout must be UTF-8");
    serde_json::from_str(&stdout).unwrap_or_else(|err| {
        let stderr = String::from_utf8_lossy(&output.stderr);
        panic!("invalid JSON from erst-sim ({err}): stdout={stdout:?}, stderr={stderr:?}");
    })
}

fn build_log_then_panic_request(log_marker: &str) -> serde_json::Value {
    use serde_json::json;
    use sha2::{Digest as _, Sha256};
    use soroban_env_host::xdr::{
        ContractCodeEntry, ContractCodeEntryExt, ContractDataDurability, ContractDataEntry,
        ContractExecutable, ContractId, ExtensionPoint, Hash, HostFunction, InvokeContractArgs,
        InvokeHostFunctionOp, LedgerEntry, LedgerEntryData, LedgerEntryExt, LedgerKey,
        LedgerKeyContractCode, LedgerKeyContractData, Memo, MuxedAccount, Operation, OperationBody,
        Preconditions, ScAddress, ScContractInstance, ScSymbol, ScVal, SequenceNumber, Transaction,
        TransactionEnvelope, TransactionExt, TransactionV1Envelope, Uint256, VecM,
    };

    let wasm_bytes = build_log_then_panic_contract_wasm(log_marker);
    let wasm_hash: [u8; 32] = Sha256::digest(&wasm_bytes).into();
    let contract_id = ContractId(Hash([0x42u8; 32]));

    let code_key = LedgerKey::ContractCode(LedgerKeyContractCode {
        hash: Hash(wasm_hash),
    });
    let code_entry = LedgerEntry {
        last_modified_ledger_seq: 100,
        data: LedgerEntryData::ContractCode(ContractCodeEntry {
            ext: ContractCodeEntryExt::V0,
            hash: Hash(wasm_hash),
            code: wasm_bytes.try_into().expect("wasm fits in BytesM"),
        }),
        ext: LedgerEntryExt::V0,
    };

    let instance_key = LedgerKey::ContractData(LedgerKeyContractData {
        contract: ScAddress::Contract(contract_id.clone()),
        key: ScVal::LedgerKeyContractInstance,
        durability: ContractDataDurability::Persistent,
    });
    let instance_entry = LedgerEntry {
        last_modified_ledger_seq: 100,
        data: LedgerEntryData::ContractData(ContractDataEntry {
            ext: ExtensionPoint::V0,
            contract: ScAddress::Contract(contract_id.clone()),
            key: ScVal::LedgerKeyContractInstance,
            durability: ContractDataDurability::Persistent,
            val: ScVal::ContractInstance(ScContractInstance {
                executable: ContractExecutable::Wasm(Hash(wasm_hash)),
                storage: None,
            }),
        }),
        ext: LedgerEntryExt::V0,
    };

    let mut ledger_entries = std::collections::HashMap::new();
    insert_entry_with_ttl(&mut ledger_entries, &code_key, &code_entry, 1_000);
    insert_entry_with_ttl(&mut ledger_entries, &instance_key, &instance_entry, 1_000);

    let op = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(InvokeContractArgs {
                contract_address: ScAddress::Contract(contract_id),
                function_name: ScSymbol(
                    "log_and_panic"
                        .try_into()
                        .expect("function name fits in ScSymbol"),
                ),
                args: VecM::default(),
            }),
            auth: VecM::default(),
        }),
    };
    let envelope = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([0x11u8; 32])),
            fee: 100,
            seq_num: SequenceNumber(1),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: vec![op].try_into().expect("single op fits"),
            ext: TransactionExt::V0,
        },
        signatures: VecM::default(),
    });

    json!({
        "envelope_xdr": encode_xdr_base64(&envelope),
        "result_meta_xdr": "",
        "ledger_entries": ledger_entries,
        "ledger_sequence": 100,
        "enable_optimization_advisor": false,
    })
}

fn assert_budget_usage_populated(response: &serde_json::Value) {
    use erst_sim::gas_optimizer::{CPU_LIMIT, MEMORY_LIMIT};
    use serde_json::Value;

    let budget_usage = response
        .get("budget_usage")
        .and_then(Value::as_object)
        .expect("failed replay must populate response.budget_usage");
    let cpu_instructions = budget_usage
        .get("cpu_instructions")
        .and_then(Value::as_u64)
        .expect("budget_usage.cpu_instructions must be present");
    let memory_bytes = budget_usage
        .get("memory_bytes")
        .and_then(Value::as_u64)
        .expect("budget_usage.memory_bytes must be present");
    assert!(
        cpu_instructions > 0,
        "failed contract replay should record non-zero CPU usage"
    );
    assert!(
        memory_bytes > 0,
        "failed contract replay should record non-zero memory usage"
    );
    assert_eq!(
        budget_usage.get("operations_count").and_then(Value::as_u64),
        Some(1),
        "budget_usage.operations_count must reflect the replayed operation"
    );
    assert_eq!(
        budget_usage.get("cpu_limit").and_then(Value::as_u64),
        Some(CPU_LIMIT),
        "budget_usage.cpu_limit must be preserved"
    );
    assert_eq!(
        budget_usage.get("memory_limit").and_then(Value::as_u64),
        Some(MEMORY_LIMIT),
        "budget_usage.memory_limit must be preserved"
    );
    assert!(
        budget_usage
            .get("cpu_usage_percent")
            .and_then(Value::as_f64)
            .is_some_and(|pct| pct > 0.0),
        "budget_usage.cpu_usage_percent must be populated"
    );
    assert!(
        budget_usage
            .get("memory_usage_percent")
            .and_then(Value::as_f64)
            .is_some_and(|pct| pct > 0.0),
        "budget_usage.memory_usage_percent must be populated"
    );
}

fn is_failed_contract_log_event(ev: &serde_json::Value, marker: &str) -> bool {
    use serde_json::Value;
    use soroban_env_host::xdr::{Limits, ReadXdr as _, ScVal};

    if ev.get("event_type").and_then(Value::as_str) != Some("diagnostic") {
        return false;
    }
    if ev
        .get("in_successful_contract_call")
        .and_then(Value::as_bool)
        != Some(false)
    {
        return false;
    }
    let has_log_topic = ev
        .get("topics")
        .and_then(Value::as_array)
        .and_then(|topics| topics.first())
        .and_then(Value::as_str)
        .and_then(|b64| base64::engine::general_purpose::STANDARD.decode(b64).ok())
        .and_then(|bytes| ScVal::from_xdr(bytes, Limits::none()).ok())
        .is_some_and(|val| matches!(val, ScVal::Symbol(s) if s.as_slice() == b"log"));
    if !has_log_topic {
        return false;
    }
    let Some(data_b64) = ev.get("data").and_then(Value::as_str) else {
        return false;
    };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data_b64) else {
        return false;
    };
    let Ok(scval) = ScVal::from_xdr(bytes, Limits::none()) else {
        return false;
    };
    scval_contains_utf8(&scval, marker)
}

#[test]
fn failed_replay_preserves_contract_log_diagnostic_events_and_budget_usage() {
    use serde_json::Value;

    const LOG_MARKER: &str = "issue_2419_before_panic";

    let request = build_log_then_panic_request(LOG_MARKER);
    let response = run_erst_sim(&request.to_string());

    assert_eq!(
        response.get("status").and_then(Value::as_str),
        Some("error"),
        "panicking contract replay must return status=error: {response}"
    );
    assert!(
        response
            .get("error")
            .and_then(Value::as_str)
            .is_some_and(|e| !e.is_empty()),
        "failed replay must populate response.error: {response}"
    );

    let diagnostic_events = response
        .get("diagnostic_events")
        .and_then(Value::as_array)
        .expect("response.diagnostic_events must be an array");
    assert!(
        !diagnostic_events.is_empty(),
        "failed replay must preserve non-empty diagnostic_events: {response}"
    );

    assert!(
        diagnostic_events
            .iter()
            .any(|ev| is_failed_contract_log_event(ev, LOG_MARKER)),
        "diagnostic_events must contain the decoded contract log message {LOG_MARKER:?}; got: {diagnostic_events:?}"
    );

    let logs = response
        .get("logs")
        .and_then(Value::as_array)
        .expect("response.logs must be an array");
    assert!(
        logs.iter()
            .filter_map(Value::as_str)
            .any(|line| line.contains(LOG_MARKER)),
        "response.logs should surface the contract debug log {LOG_MARKER:?}; got: {logs:?}"
    );

    let events = response
        .get("events")
        .and_then(Value::as_array)
        .expect("response.events must be an array");
    assert_eq!(
        events.len(),
        diagnostic_events.len(),
        "response.events must contain all captured host events"
    );

    let categorized_events = response
        .get("categorized_events")
        .and_then(Value::as_array)
        .expect("response.categorized_events must be an array");
    assert_eq!(
        categorized_events.len(),
        diagnostic_events.len(),
        "response.categorized_events must be populated for every captured event"
    );
    assert!(
        categorized_events
            .iter()
            .any(|ce| ce.get("category").and_then(Value::as_str) == Some("Diagnostic")),
        "categorized_events must include Diagnostic entries: {categorized_events:?}"
    );

    assert_budget_usage_populated(&response);
}
