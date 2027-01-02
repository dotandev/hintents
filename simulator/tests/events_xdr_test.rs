// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! End-to-end tests for the `events` response field: every entry must be a
//! `DiagnosticEvent` in XDR, matching the `diagnostic_events` entry beside it.

#![allow(clippy::pedantic, clippy::nursery)]

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use soroban_env_host::xdr::{
    AccountEntry, AccountEntryExt, AccountId, ContractDataDurability, ContractDataEntry,
    ContractEventBody, ContractEventType, ContractExecutable, ContractId, DiagnosticEvent,
    ExtensionPoint, Hash, HostFunction, Int128Parts, InvokeContractArgs, InvokeHostFunctionOp,
    LedgerEntry, LedgerEntryData, LedgerEntryExt, LedgerKey, LedgerKeyAccount,
    LedgerKeyContractData, Limits, MuxedAccount, Operation, OperationBody, PublicKey, ReadXdr,
    ScAddress, ScContractInstance, ScMap, ScMapEntry, ScString, ScSymbol, ScVal, SequenceNumber,
    Thresholds, TransactionEnvelope, TransactionV1Envelope, Uint256, WriteXdr,
};
use std::io::Write as _;
use std::process::{Command, Stdio};

const TOKEN: ContractId = ContractId(Hash([7; 32]));
const SENDER: [u8; 32] = [1; 32];
const RECEIVER: [u8; 32] = [2; 32];

fn b64(value: &impl WriteXdr) -> String {
    STANDARD.encode(value.to_xdr(Limits::none()).expect("XDR should encode"))
}

fn account_id(key: [u8; 32]) -> AccountId {
    AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(key)))
}

fn sym(name: &str) -> ScVal {
    ScVal::Symbol(ScSymbol(name.try_into().unwrap()))
}

fn sc_map(fields: Vec<(ScVal, ScVal)>) -> ScMap {
    let entries: Vec<ScMapEntry> = fields
        .into_iter()
        .map(|(key, val)| ScMapEntry { key, val })
        .collect();
    ScMap(entries.try_into().unwrap())
}

fn ledger_entry(data: LedgerEntryData) -> String {
    b64(&LedgerEntry {
        last_modified_ledger_seq: 1,
        data,
        ext: LedgerEntryExt::V0,
    })
}

fn account(key: [u8; 32]) -> (String, String) {
    (
        b64(&LedgerKey::Account(LedgerKeyAccount {
            account_id: account_id(key),
        })),
        ledger_entry(LedgerEntryData::Account(AccountEntry {
            account_id: account_id(key),
            balance: 1_000_000_000,
            seq_num: SequenceNumber(1),
            num_sub_entries: 0,
            inflation_dest: None,
            flags: 0,
            home_domain: Default::default(),
            thresholds: Thresholds([1, 0, 0, 0]),
            signers: Default::default(),
            ext: AccountEntryExt::V0,
        })),
    )
}

/// The instance of the native Stellar Asset Contract, deployed at `TOKEN`.
fn native_token() -> (String, String) {
    let native = || ScVal::String(ScString("native".try_into().unwrap()));
    let variant = |name: &str| ScVal::Vec(Some(vec![sym(name)].try_into().unwrap()));
    let metadata = sc_map(vec![
        (sym("decimal"), ScVal::U32(7)),
        (sym("name"), native()),
        (sym("symbol"), native()),
    ]);
    let contract = ScAddress::Contract(TOKEN);
    let key = ScVal::LedgerKeyContractInstance;
    let durability = ContractDataDurability::Persistent;
    (
        b64(&LedgerKey::ContractData(LedgerKeyContractData {
            contract: contract.clone(),
            key: key.clone(),
            durability,
        })),
        ledger_entry(LedgerEntryData::ContractData(ContractDataEntry {
            ext: ExtensionPoint::V0,
            contract,
            key,
            durability,
            val: ScVal::ContractInstance(ScContractInstance {
                executable: ContractExecutable::StellarAsset,
                storage: Some(sc_map(vec![
                    (sym("METADATA"), ScVal::Map(Some(metadata))),
                    (variant("AssetInfo"), variant("Native")),
                ])),
            }),
        })),
    )
}

/// Replays a native token transfer with the simulator at `log_level`.
fn replay_transfer(log_level: &str) -> Value {
    let address = |key| ScVal::Address(ScAddress::Account(account_id(key)));
    let mut envelope = TransactionV1Envelope::default();
    envelope.tx.source_account = MuxedAccount::Ed25519(Uint256(SENDER));
    envelope.tx.operations = vec![Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(InvokeContractArgs {
                contract_address: ScAddress::Contract(TOKEN),
                function_name: ScSymbol("transfer".try_into().unwrap()),
                args: vec![
                    address(SENDER),
                    address(RECEIVER),
                    ScVal::I128(Int128Parts { hi: 0, lo: 100 }),
                ]
                .try_into()
                .unwrap(),
            }),
            auth: Default::default(),
        }),
    }]
    .try_into()
    .unwrap();

    let entries: serde_json::Map<String, Value> =
        [native_token(), account(SENDER), account(RECEIVER)]
            .into_iter()
            .map(|(key, entry)| (key, Value::String(entry)))
            .collect();
    let request = json!({
        "envelope_xdr": b64(&TransactionEnvelope::Tx(envelope)),
        "result_meta_xdr": "",
        "enable_optimization_advisor": false,
        "ledger_sequence": 100,
        "ledger_entries": entries,
    });

    let mut child = Command::new(env!("CARGO_BIN_EXE_erst-sim"))
        .env("RUST_LOG", log_level)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("failed to spawn erst-sim binary");
    child
        .stdin
        .take()
        .expect("stdin pipe should exist")
        .write_all(request.to_string().as_bytes())
        .expect("failed to write request");
    let output = child
        .wait_with_output()
        .expect("failed to wait on erst-sim");
    let response: Value =
        serde_json::from_slice(&output.stdout).expect("response should be valid JSON");
    assert_eq!(response["status"], "success", "replay failed: {response}");
    response
}

fn debug_event_logs(response: &Value) -> usize {
    let logs = response["logs"].as_array().unwrap();
    logs.iter()
        .filter(|log| log.as_str().unwrap().starts_with("[event] "))
        .count()
}

#[test]
fn events_decode_to_the_matching_diagnostic_events() {
    let response = replay_transfer("info");
    let events = response["events"].as_array().unwrap();
    let diagnostic_events = response["diagnostic_events"].as_array().unwrap();
    assert_eq!(events.len(), diagnostic_events.len());

    let mut saw_transfer = false;
    for (encoded, diagnostic) in events.iter().zip(diagnostic_events) {
        let bytes = STANDARD
            .decode(encoded.as_str().unwrap())
            .expect("entry should be base64");
        let decoded = DiagnosticEvent::from_xdr(bytes, Limits::none())
            .expect("entry should be DiagnosticEvent XDR");

        let event_type = match decoded.event.type_ {
            ContractEventType::Contract => "contract",
            ContractEventType::System => "system",
            ContractEventType::Diagnostic => "diagnostic",
        };
        assert_eq!(diagnostic["event_type"], event_type);
        assert_eq!(
            diagnostic["contract_id"].as_str().map(str::to_string),
            decoded.event.contract_id.map(|id| hex::encode(id.0 .0))
        );
        assert_eq!(
            diagnostic["in_successful_contract_call"],
            decoded.in_successful_contract_call
        );
        let ContractEventBody::V0(body) = decoded.event.body;
        let topics: Vec<String> = body.topics.iter().map(b64).collect();
        assert_eq!(diagnostic["topics"], json!(topics));
        assert_eq!(diagnostic["data"], b64(&body.data));
        assert!(diagnostic["snapshot_id"].is_string());

        saw_transfer |= event_type == "contract" && body.topics.first() == Some(&sym("transfer"));
    }
    assert!(
        saw_transfer,
        "the replay should emit a transfer: {response}"
    );
}

#[test]
fn debug_text_is_logged_only_at_debug_level() {
    assert_eq!(debug_event_logs(&replay_transfer("info")), 0);

    let verbose = replay_transfer("debug");
    let events = verbose["events"].as_array().unwrap();
    assert_eq!(debug_event_logs(&verbose), events.len());
}
