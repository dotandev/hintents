// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

#[cfg(test)]
mod restore_preamble_tests {
    use super::*;
    use crate::types::SimulationRequest;
    use base64::Engine as _;
    use serde_json::json;
    use soroban_env_host::xdr::{
        ContractDataDurability, ContractDataEntry, Hash, LedgerEntry, LedgerEntryData,
        LedgerEntryExt, LedgerKey, LedgerKeyContractData, ScAddress, ScVal, WriteXdr,
    };

    fn encode_xdr<T: WriteXdr>(value: &T) -> Result<String, Box<dyn std::error::Error>> {
        let bytes = value.to_xdr(soroban_env_host::xdr::Limits::none())?;
        Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
    }

    #[test]
    fn test_restore_preamble_injection() -> Result<(), Box<dyn std::error::Error>> {
        // Create a ContractData key and entry
        let contract_id = Hash([9u8; 32]);
        let key_val = ScVal::U32(123);
        let val = ScVal::U64(456);
        let key = LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(contract_id.clone()),
            key: key_val.clone(),
            durability: ContractDataDurability::Persistent,
        });
        let entry = LedgerEntry {
            last_modified_ledger_seq: 999,
            data: LedgerEntryData::ContractData(ContractDataEntry {
                ext: soroban_env_host::xdr::ExtensionPoint::V0,
                contract: ScAddress::Contract(contract_id),
                key: key_val,
                durability: ContractDataDurability::Persistent,
                val,
            }),
            ext: LedgerEntryExt::V0,
        };
        let key_b64 = encode_xdr(&key)?;
        let entry_b64 = encode_xdr(&entry)?;
        let restore_preamble = json!({
            "ledger_entries": {
                key_b64.clone(): entry_b64.clone()
            }
        });
        let req = SimulationRequest {
            envelope_xdr: "".to_string(),
            result_meta_xdr: "".to_string(),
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
            resource_calibration: None,
            mock_base_fee: None,
            mock_gas_price: None,
            mock_signature_verification: None,
            enable_coverage: false,
            coverage_lcov_path: None,
            memory_limit: None,
            budget_limits: None,
            restore_preamble: Some(restore_preamble),
            include_linear_memory: false,
            enable_asset_safety: false,
            pprof_output_path: None,
            ledger_timestamp: None,
            clock_advance_seconds: None,
            ledger_sequence: None,
            protocol_version: None,
        };
        // Simulate main logic: inject restore_preamble into host storage
        let sim_host = crate::runner::SimHost::new(crate::runner::HostConfig::default());
        let host = sim_host.inner;
        if let Some(ref preamble) = req.restore_preamble {
            if let Some(obj) = preamble.as_object() {
                if let Some(entries) = obj.get("ledger_entries") {
                    if let Some(map) = entries.as_object() {
                        for (key_xdr, entry_xdr_val) in map {
                            if let Some(entry_xdr) = entry_xdr_val.as_str() {
                                let key = crate::snapshot::decode_ledger_key(key_xdr)?;
                                let entry = crate::snapshot::decode_ledger_entry(entry_xdr)?;
                                let result = host.put_ledger_entry(key.clone(), entry.clone());
                                assert!(result.is_ok(), "Injection should succeed");
                            }
                        }
                    }
                }
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod budget_limits_tests {
    use crate::host_config_from_request;
    use crate::runner::SimHost;
    use crate::types::SimulationRequest;

    #[test]
    fn test_request_budget_limits_configure_host_budget() -> Result<(), Box<dyn std::error::Error>> {
        let json = serde_json::json!({
            "envelope_xdr": "",
            "result_meta_xdr": "",
            "enable_optimization_advisor": false,
            "budget_limits": {
                "cpu_instructions": 123_456_789u64,
                "memory_bytes": 33_554_432u64
            }
        });
        let req: SimulationRequest = serde_json::from_value(json)?;
        let sim_host = SimHost::new(host_config_from_request(&req));
        let budget = sim_host.inner.budget_cloned();
        assert_eq!(budget.get_cpu_insns_remaining()?, 123_456_789);
        assert_eq!(budget.get_mem_bytes_remaining()?, 33_554_432);
        Ok(())
    }
}
