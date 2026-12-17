// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! Tests for signature verification mocking functionality

use simulator::types::SimulationRequest;

#[test]
fn test_signature_verification_mock_true() {
    let request = SimulationRequest {
        envelope_xdr: String::new(),
        result_meta_xdr: String::new(),
        ledger_entries: None,
        control_command: None,
        rewind_step: None,
        fork_params: None,
        harness_reset: false,
        ledger_entries_zstd: None,
        contract_wasm: None,
        wasm_path: None,
        no_cache: false,
        enable_optimization_advisor: false,
        profile: None,
        mock_base_fee: None,
        mock_gas_price: None,
        mock_signature_verification: Some(true),
        enable_coverage: false,
        coverage_lcov_path: None,
        resource_calibration: None,
        memory_limit: None,
        restore_preamble: None,
        include_linear_memory: false,
        enable_asset_safety: false,
        pprof_output_path: None,
        ledger_timestamp: None,
        clock_advance_seconds: None,
        ledger_sequence: None,
        protocol_version: None,
        network_passphrase: None,
        resource_fee_config: None,
    };

    assert!(request.mock_signature_verification.is_some());
    assert_eq!(request.mock_signature_verification.unwrap(), true);
}

#[test]
fn test_signature_verification_mock_false() {
    let request = SimulationRequest {
        envelope_xdr: String::new(),
        result_meta_xdr: String::new(),
        ledger_entries: None,
        control_command: None,
        rewind_step: None,
        fork_params: None,
        harness_reset: false,
        ledger_entries_zstd: None,
        contract_wasm: None,
        wasm_path: None,
        no_cache: false,
        enable_optimization_advisor: false,
        profile: None,
        mock_base_fee: None,
        mock_gas_price: None,
        mock_signature_verification: Some(false),
        enable_coverage: false,
        coverage_lcov_path: None,
        resource_calibration: None,
        memory_limit: None,
        restore_preamble: None,
        include_linear_memory: false,
        enable_asset_safety: false,
        pprof_output_path: None,
        ledger_timestamp: None,
        clock_advance_seconds: None,
        ledger_sequence: None,
        protocol_version: None,
        network_passphrase: None,
        resource_fee_config: None,
    };

    assert!(request.mock_signature_verification.is_some());
    assert_eq!(request.mock_signature_verification.unwrap(), false);
}

#[test]
fn test_signature_verification_mock_disabled() {
    let request = SimulationRequest {
        envelope_xdr: String::new(),
        result_meta_xdr: String::new(),
        ledger_entries: None,
        control_command: None,
        rewind_step: None,
        fork_params: None,
        harness_reset: false,
        ledger_entries_zstd: None,
        contract_wasm: None,
        wasm_path: None,
        no_cache: false,
        enable_optimization_advisor: false,
        profile: None,
        mock_base_fee: None,
        mock_gas_price: None,
        mock_signature_verification: None,
        enable_coverage: false,
        coverage_lcov_path: None,
        resource_calibration: None,
        memory_limit: None,
        restore_preamble: None,
        include_linear_memory: false,
        enable_asset_safety: false,
        pprof_output_path: None,
        ledger_timestamp: None,
        clock_advance_seconds: None,
        ledger_sequence: None,
        protocol_version: None,
        network_passphrase: None,
        resource_fee_config: None,
    };

    assert!(request.mock_signature_verification.is_none());
}
