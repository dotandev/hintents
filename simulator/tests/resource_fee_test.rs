// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! End-to-end checks of the Soroban resource fee computation: the simulator
//! binary is fed a fixture whose declared `resourceFee` is one stroop short of
//! what the network would charge and must report `insufficient_refundable_fee`.

use base64::Engine as _;
use serde_json::Value;
use soroban_env_host::xdr::{Limits, ReadXdr, TransactionEnvelope, TransactionExt, WriteXdr};
use std::io::Write;
use std::process::{Command, Stdio};

const FIXTURE: &str = include_str!("fixtures/resource_fee_one_stroop_short.json");

fn run_simulator(request: &Value) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_erst-sim"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn simulator");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(request.to_string().as_bytes())
        .unwrap();
    let out = child.wait_with_output().expect("simulator output");
    let stdout = String::from_utf8_lossy(&out.stdout);
    let line = stdout
        .lines()
        .rev()
        .find(|l| l.trim_start().starts_with('{'))
        .expect("JSON response on stdout");
    serde_json::from_str(line).expect("valid JSON response")
}

fn with_resource_fee(request: &Value, resource_fee: i64) -> Value {
    let b64 = request["envelope_xdr"].as_str().unwrap();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .unwrap();
    let mut env = TransactionEnvelope::from_xdr(bytes, Limits::none()).unwrap();
    if let TransactionEnvelope::Tx(v1) = &mut env {
        if let TransactionExt::V1(data) = &mut v1.tx.ext {
            data.resource_fee = resource_fee;
        }
    }
    let mut req = request.clone();
    req["envelope_xdr"] = Value::String(
        base64::engine::general_purpose::STANDARD.encode(env.to_xdr(Limits::none()).unwrap()),
    );
    req
}

#[test]
fn declared_fee_one_stroop_short_fails_with_insufficient_refundable_fee() {
    let request: Value = serde_json::from_str(FIXTURE).unwrap();
    let resp = run_simulator(&request);

    assert_eq!(resp["status"], "error", "{resp}");
    assert_eq!(resp["error_code"], "insufficient_refundable_fee", "{resp}");
    let fee = &resp["resource_fee"];
    assert_eq!(fee["sufficient"], false, "{resp}");
    let declared = fee["declared"].as_i64().unwrap();
    let required = fee["required"].as_i64().unwrap();
    assert_eq!(
        required - declared,
        1,
        "fixture must be exactly one stroop short"
    );
    assert_eq!(
        required,
        fee["non_refundable"].as_i64().unwrap() + fee["refundable"]["total"].as_i64().unwrap()
    );
    assert!(fee["non_refundable"].as_i64().unwrap() > 0);
}

#[test]
fn declared_fee_covering_requirement_succeeds() {
    let request: Value = serde_json::from_str(FIXTURE).unwrap();
    let short = run_simulator(&request);
    let required = short["resource_fee"]["required"].as_i64().unwrap();

    let resp = run_simulator(&with_resource_fee(&request, required));
    assert_eq!(resp["status"], "success", "{resp}");
    assert_eq!(resp["resource_fee"]["sufficient"], true, "{resp}");
    assert_eq!(resp["resource_fee"]["declared"].as_i64().unwrap(), required);
}

#[test]
fn no_fee_config_means_no_resource_fee_block() {
    let mut request: Value = serde_json::from_str(FIXTURE).unwrap();
    request
        .as_object_mut()
        .unwrap()
        .remove("resource_fee_config");
    let resp = run_simulator(&request);
    assert_eq!(resp["status"], "success", "{resp}");
    assert!(resp.get("resource_fee").is_none(), "{resp}");
}
