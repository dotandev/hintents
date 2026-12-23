// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! End-to-end tests for `enable_asset_safety`: a real transaction goes in over
//! stdin, and `asset_anomalies` is read from the response.

#![allow(clippy::pedantic, clippy::nursery)]

use base64::Engine as _;
use serde_json::{json, Value};
use soroban_env_host::xdr::{
    AccountEntry, AccountEntryExt, AccountId, ContractCodeEntry, ContractCodeEntryExt,
    ContractDataDurability, ContractDataEntry, ContractExecutable, ContractId, ExtensionPoint,
    Hash, HostFunction, Int128Parts, InvokeContractArgs, InvokeHostFunctionOp, LedgerEntry,
    LedgerEntryData, LedgerEntryExt, LedgerKey, LedgerKeyAccount, LedgerKeyContractCode,
    LedgerKeyContractData, Limits, MuxedAccount, Operation, OperationBody, PublicKey, ScAddress,
    ScContractInstance, ScMap, ScMapEntry, ScString, ScSymbol, ScVal, SequenceNumber, Thresholds,
    TransactionEnvelope, TransactionV1Envelope, Uint256, WriteXdr,
};
use std::collections::HashMap;
use std::io::Write as _;
use std::process::{Command, Stdio};

const TOKEN: ContractId = ContractId(Hash([7; 32]));
const CODE_HASH: Hash = Hash([5; 32]);
const SENDER: [u8; 32] = [1; 32];
const RECEIVER: [u8; 32] = [2; 32];

fn b64(value: &impl WriteXdr) -> String {
    let xdr = value.to_xdr(Limits::none()).expect("XDR should encode");
    base64::engine::general_purpose::STANDARD.encode(xdr)
}

fn account_id(key: [u8; 32]) -> AccountId {
    AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(key)))
}

fn sym(name: &str) -> ScVal {
    ScVal::Symbol(ScSymbol(name.try_into().unwrap()))
}

fn string(text: &str) -> ScVal {
    ScVal::String(ScString(text.try_into().unwrap()))
}

fn i128_val(amount: i128) -> ScVal {
    ScVal::I128(Int128Parts {
        hi: (amount >> 64) as i64,
        lo: amount as u64,
    })
}

fn vec_val(items: Vec<ScVal>) -> ScVal {
    ScVal::Vec(Some(items.try_into().unwrap()))
}

fn sc_map(fields: Vec<(ScVal, ScVal)>) -> ScMap {
    let entries: Vec<ScMapEntry> = fields
        .into_iter()
        .map(|(key, val)| ScMapEntry { key, val })
        .collect();
    ScMap(entries.try_into().unwrap())
}

fn ledger_entry(data: LedgerEntryData) -> LedgerEntry {
    LedgerEntry {
        last_modified_ledger_seq: 1,
        data,
        ext: LedgerEntryExt::V0,
    }
}

fn contract_data(key: ScVal, val: ScVal) -> (String, String) {
    let contract = ScAddress::Contract(TOKEN);
    let durability = ContractDataDurability::Persistent;
    (
        b64(&LedgerKey::ContractData(LedgerKeyContractData {
            contract: contract.clone(),
            key: key.clone(),
            durability,
        })),
        b64(&ledger_entry(LedgerEntryData::ContractData(
            ContractDataEntry {
                ext: ExtensionPoint::V0,
                contract,
                key,
                durability,
                val,
            },
        ))),
    )
}

fn instance(executable: ContractExecutable, storage: Option<ScMap>) -> (String, String) {
    contract_data(
        ScVal::LedgerKeyContractInstance,
        ScVal::ContractInstance(ScContractInstance {
            executable,
            storage,
        }),
    )
}

fn account(key: [u8; 32], balance: i64) -> (String, String) {
    (
        b64(&LedgerKey::Account(LedgerKeyAccount {
            account_id: account_id(key),
        })),
        b64(&ledger_entry(LedgerEntryData::Account(AccountEntry {
            account_id: account_id(key),
            balance,
            seq_num: SequenceNumber(1),
            num_sub_entries: 0,
            inflation_dest: None,
            flags: 0,
            home_domain: Default::default(),
            thresholds: Thresholds([1, 0, 0, 0]),
            signers: Default::default(),
            ext: AccountEntryExt::V0,
        }))),
    )
}

/// Replays `TOKEN.function(args)` with asset safety on.
fn replay(function: &str, args: Vec<ScVal>, entries: Vec<(String, String)>) -> Value {
    let mut envelope = TransactionV1Envelope::default();
    envelope.tx.source_account = MuxedAccount::Ed25519(Uint256(SENDER));
    envelope.tx.operations = vec![Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(InvokeContractArgs {
                contract_address: ScAddress::Contract(TOKEN),
                function_name: ScSymbol(function.try_into().unwrap()),
                args: args.try_into().unwrap(),
            }),
            auth: Default::default(),
        }),
    }]
    .try_into()
    .unwrap();

    let request = json!({
        "envelope_xdr": b64(&TransactionEnvelope::Tx(envelope)),
        "result_meta_xdr": "",
        "enable_optimization_advisor": false,
        "enable_asset_safety": true,
        "ledger_sequence": 100,
        "ledger_entries": entries.into_iter().collect::<HashMap<_, _>>(),
    });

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
        .write_all(request.to_string().as_bytes())
        .expect("failed to write request");
    let output = child
        .wait_with_output()
        .expect("failed to wait on erst-sim");
    let response: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|err| {
        panic!(
            "invalid JSON from erst-sim ({err}): {}",
            String::from_utf8_lossy(&output.stderr)
        )
    });
    assert_eq!(response["status"], "success", "replay failed: {response}");
    response
}

fn assert_emitted_transfer(response: &Value) {
    let transfer_topic = b64(&sym("transfer"));
    let events = response["diagnostic_events"].as_array().unwrap();
    assert!(
        events
            .iter()
            .any(|e| e["event_type"] == "contract" && e["topics"][0] == transfer_topic.as_str()),
        "the replay should have emitted a transfer event: {response}"
    );
}

#[test]
fn stellar_asset_contract_transfer_reports_no_anomaly() {
    let metadata = ScVal::Map(Some(sc_map(vec![
        (sym("decimal"), ScVal::U32(7)),
        (sym("name"), string("native")),
        (sym("symbol"), string("native")),
    ])));
    let storage = sc_map(vec![
        (sym("METADATA"), metadata),
        (
            vec_val(vec![sym("AssetInfo")]),
            vec_val(vec![sym("Native")]),
        ),
    ]);

    let response = replay(
        "transfer",
        vec![
            ScVal::Address(ScAddress::Account(account_id(SENDER))),
            ScVal::Address(ScAddress::Account(account_id(RECEIVER))),
            i128_val(100),
        ],
        vec![
            instance(ContractExecutable::StellarAsset, Some(storage)),
            account(SENDER, 1_000_000_000),
            account(RECEIVER, 1_000_000_000),
        ],
    );

    assert_emitted_transfer(&response);
    assert!(response.get("asset_anomalies").is_none(), "{response}");
}

/// A contract whose `emit(topics, data)` publishes exactly the event it is
/// given, standing in for a token that moves more than a holder has.
fn event_emitter_wasm() -> Vec<u8> {
    let mut wasm = wat::parse_str(
        r#"(module
            (import "x" "1" (func $contract_event (param i64 i64) (result i64)))
            (func (export "emit") (param i64 i64) (result i64)
                (call $contract_event (local.get 0) (local.get 1))))"#,
    )
    .expect("WAT should compile");

    // The host only runs modules that declare their interface version:
    // ScEnvMetaEntry { kind: 0, protocol: 22, pre_release: 0 }.
    let name = b"contractenvmetav0";
    let meta = [0, 0, 0, 0, 0, 0, 0, 22, 0, 0, 0, 0];
    wasm.push(0);
    wasm.push((1 + name.len() + meta.len()) as u8);
    wasm.push(name.len() as u8);
    wasm.extend_from_slice(name);
    wasm.extend_from_slice(&meta);
    wasm
}

#[test]
fn transfer_over_the_recorded_balance_is_reported_with_real_values() {
    let sender = ScAddress::Account(account_id(SENDER));
    let receiver = ScAddress::Account(account_id(RECEIVER));
    let code = (
        b64(&LedgerKey::ContractCode(LedgerKeyContractCode {
            hash: CODE_HASH,
        })),
        b64(&ledger_entry(LedgerEntryData::ContractCode(
            ContractCodeEntry {
                ext: ContractCodeEntryExt::V0,
                hash: CODE_HASH,
                code: event_emitter_wasm().try_into().unwrap(),
            },
        ))),
    );
    let replay_transfer = |amount: i128| {
        replay(
            "emit",
            vec![
                vec_val(vec![
                    sym("transfer"),
                    ScVal::Address(sender.clone()),
                    ScVal::Address(receiver.clone()),
                ]),
                i128_val(amount),
            ],
            vec![
                instance(ContractExecutable::Wasm(CODE_HASH), None),
                code.clone(),
                contract_data(
                    vec_val(vec![sym("Balance"), ScVal::Address(sender.clone())]),
                    i128_val(1_000),
                ),
            ],
        )
    };

    let within = replay_transfer(1_000);
    assert_emitted_transfer(&within);
    assert!(within.get("asset_anomalies").is_none(), "{within}");

    // Larger than an i64 can hold.
    let amount = 1_i128 << 80;
    let over = replay_transfer(amount);
    let anomalies = over["asset_anomalies"].as_array().expect("one anomaly");
    assert_eq!(anomalies.len(), 1, "{over}");
    assert_eq!(anomalies[0]["anomaly_type"], "DoubleSpend");
    assert_eq!(anomalies[0]["contract_id"], TOKEN.to_string());
    assert_eq!(anomalies[0]["amount"], amount.to_string());
    let message = anomalies[0]["message"].as_str().unwrap();
    assert!(message.contains(&sender.to_string()), "{message}");
    assert!(message.contains(&receiver.to_string()), "{message}");
}
