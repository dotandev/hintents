// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! Compares the footprint a transaction declared with the keys the host
//! actually touched.
//!
//! A declared footprint can be wrong in ways that cost fee or fail on chain
//! without the contract being at fault:
//!
//! - `unused`: declared but never accessed, paying read bytes for nothing;
//! - `downgradable`: declared read-write but only read, paying write fee and
//!   contention for nothing;
//! - `write_to_read_only`: declared read-only but written, which fails on
//!   chain with `Storage/ExceededLimit`.
//!
//! The keys actually accessed come from the host's recording footprint (see
//! `SimHost::record_footprint`): soroban-env-host 28+ keeps the enforcing
//! footprint crate-private, so the replayed host cannot be asked which of
//! its declared keys it used.

use base64::Engine as _;
use serde::Serialize;
use soroban_env_host::storage::AccessType;
use soroban_env_host::xdr::{
    AlphaNum12, AlphaNum4, LedgerFootprint, LedgerKey, Limits, ScVal, TrustLineAsset, WriteXdr,
};
use std::collections::BTreeSet;

/// One footprint key, decoded for display.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FootprintKey {
    /// Base64 XDR of the `LedgerKey`.
    pub key: String,
    /// `ContractData`, `ContractCode`, `Account`, `Trustline`, ...
    pub key_type: String,
    /// How the transaction declared it: `read_only` or `read_write`.
    pub declared_access: String,
    /// Contract strkey, for contract data.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract_id: Option<String>,
    /// Decoded `ScVal` key, for contract data.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_key: Option<String>,
    /// `persistent` or `temporary`, for contract data.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub durability: Option<String>,
    /// Account strkey, for accounts and trustlines.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// Asset (`CODE:ISSUER`, `native` or pool id), for trustlines.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset: Option<String>,
    /// One-line human-readable description.
    pub description: String,
}

/// Declared-footprint keys whose use did not match their declaration.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct FootprintReport {
    /// Declared keys the host never accessed.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unused: Vec<FootprintKey>,
    /// Declared read-write keys the host only read.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub downgradable: Vec<FootprintKey>,
    /// Declared read-only keys the host wrote (the write that failed).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub write_to_read_only: Vec<FootprintKey>,
}

impl FootprintReport {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.unused.is_empty() && self.downgradable.is_empty() && self.write_to_read_only.is_empty()
    }
}

/// Whether the invocation the report describes succeeded on replay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplayOutcome {
    Succeeded,
    Failed,
}

/// Compares the declared footprint with the one the host recorded.
///
/// After a successful replay every declared key is accounted for, so unused
/// and downgradable keys are reported. After a failure execution may have
/// stopped before reaching some keys, so only writes to read-only keys are
/// reported: those are what made it fail.
///
/// With `auth_recorded` (no network passphrase, so authorization was
/// recorded instead of enforced) signature nonces are never consumed; nonce
/// keys are then left out instead of being reported as unused.
#[must_use]
pub fn compare_footprints(
    declared: &[(LedgerKey, AccessType)],
    recorded: &LedgerFootprint,
    outcome: ReplayOutcome,
    auth_recorded: bool,
) -> FootprintReport {
    let recorded_ro: BTreeSet<&LedgerKey> = recorded.read_only.iter().collect();
    let recorded_rw: BTreeSet<&LedgerKey> = recorded.read_write.iter().collect();

    let mut report = FootprintReport::default();
    for (key, access) in declared {
        if matches!(key, LedgerKey::Ttl(_)) || (auth_recorded && is_nonce_key(key)) {
            continue;
        }
        let read = recorded_ro.contains(key);
        let written = recorded_rw.contains(key);
        match (outcome, access) {
            (ReplayOutcome::Succeeded, _) if !read && !written => {
                report.unused.push(describe_key(key, *access));
            }
            (ReplayOutcome::Succeeded, AccessType::ReadWrite) if read && !written => {
                report.downgradable.push(describe_key(key, *access));
            }
            (ReplayOutcome::Failed, AccessType::ReadOnly) if written => {
                report.write_to_read_only.push(describe_key(key, *access));
            }
            _ => {}
        }
    }
    report
}

fn is_nonce_key(key: &LedgerKey) -> bool {
    matches!(key, LedgerKey::ContractData(cd) if matches!(cd.key, ScVal::LedgerKeyNonce(_)))
}

fn access_name(access: AccessType) -> &'static str {
    match access {
        AccessType::ReadOnly => "read_only",
        AccessType::ReadWrite => "read_write",
    }
}

/// Decodes a ledger key for display.
#[must_use]
pub fn describe_key(key: &LedgerKey, access: AccessType) -> FootprintKey {
    let mut out = FootprintKey {
        key: key
            .to_xdr(Limits::none())
            .map(|b| base64::engine::general_purpose::STANDARD.encode(b))
            .unwrap_or_default(),
        key_type: key.name().to_string(),
        declared_access: access_name(access).to_string(),
        contract_id: None,
        data_key: None,
        durability: None,
        account: None,
        asset: None,
        description: String::new(),
    };
    out.description = match key {
        LedgerKey::ContractData(cd) => {
            let contract = cd.contract.to_string();
            let data_key = describe_scval(&cd.key);
            let durability = format!("{:?}", cd.durability).to_lowercase();
            let description = format!("contract data {contract} [{data_key}] ({durability})");
            out.contract_id = Some(contract);
            out.data_key = Some(data_key);
            out.durability = Some(durability);
            description
        }
        LedgerKey::ContractCode(cc) => format!("contract code {}", hex::encode(cc.hash.0)),
        LedgerKey::Account(a) => {
            let account = a.account_id.to_string();
            let description = format!("account {account}");
            out.account = Some(account);
            description
        }
        LedgerKey::Trustline(t) => {
            let account = t.account_id.to_string();
            let asset = describe_asset(&t.asset);
            let description = format!("trustline {asset} of {account}");
            out.account = Some(account);
            out.asset = Some(asset);
            description
        }
        other => other.name().to_string(),
    };
    out
}

fn asset_code(code: &[u8]) -> String {
    String::from_utf8_lossy(code)
        .trim_end_matches('\0')
        .to_string()
}

fn describe_asset(asset: &TrustLineAsset) -> String {
    match asset {
        TrustLineAsset::Native => "native".to_string(),
        TrustLineAsset::CreditAlphanum4(AlphaNum4 {
            asset_code: c,
            issuer,
        }) => {
            format!("{}:{issuer}", asset_code(&c.0))
        }
        TrustLineAsset::CreditAlphanum12(AlphaNum12 {
            asset_code: c,
            issuer,
        }) => {
            format!("{}:{issuer}", asset_code(&c.0))
        }
        TrustLineAsset::PoolShare(id) => format!("pool {}", hex::encode(id.0 .0)),
    }
}

/// Compact rendering of an `ScVal` used as a contract data key.
#[must_use]
pub fn describe_scval(val: &ScVal) -> String {
    match val {
        ScVal::Bool(b) => b.to_string(),
        ScVal::Void => "void".to_string(),
        ScVal::U32(v) => format!("{v}u32"),
        ScVal::I32(v) => format!("{v}i32"),
        ScVal::U64(v) => format!("{v}u64"),
        ScVal::I64(v) => format!("{v}i64"),
        ScVal::U128(v) => format!("{}u128", (u128::from(v.hi) << 64) | u128::from(v.lo)),
        ScVal::I128(v) => format!("{}i128", (i128::from(v.hi) << 64) | i128::from(v.lo)),
        ScVal::Symbol(s) => s.to_utf8_string_lossy(),
        ScVal::String(s) => format!("{:?}", s.to_utf8_string_lossy()),
        ScVal::Bytes(b) => format!("0x{}", hex::encode(b.as_slice())),
        ScVal::Address(a) => a.to_string(),
        ScVal::Vec(Some(items)) => format!(
            "[{}]",
            items
                .iter()
                .map(describe_scval)
                .collect::<Vec<_>>()
                .join(", ")
        ),
        ScVal::Map(Some(entries)) => format!(
            "{{{}}}",
            entries
                .iter()
                .map(|e| format!("{}: {}", describe_scval(&e.key), describe_scval(&e.val)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        ScVal::LedgerKeyContractInstance => "instance".to_string(),
        ScVal::LedgerKeyNonce(n) => format!("nonce {}", n.nonce),
        other => format!("{other:?}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_env_host::xdr::{
        AccountId, AssetCode4, ContractDataDurability, ContractId, Hash, LedgerKeyAccount,
        LedgerKeyContractCode, LedgerKeyContractData, LedgerKeyTrustLine, PublicKey, ScAddress,
        ScNonceKey, ScSymbol, Uint256,
    };

    fn data_key(id: u8, sym: &str) -> LedgerKey {
        LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([id; 32]))),
            key: ScVal::Symbol(ScSymbol(sym.try_into().unwrap())),
            durability: ContractDataDurability::Persistent,
        })
    }

    fn code_key(id: u8) -> LedgerKey {
        LedgerKey::ContractCode(LedgerKeyContractCode {
            hash: Hash([id; 32]),
        })
    }

    fn footprint(read_only: Vec<LedgerKey>, read_write: Vec<LedgerKey>) -> LedgerFootprint {
        LedgerFootprint {
            read_only: read_only.try_into().unwrap(),
            read_write: read_write.try_into().unwrap(),
        }
    }

    #[test]
    fn reports_unused_and_downgradable_keys_after_success() {
        let code = code_key(1);
        let config = data_key(2, "Config");
        let extra = data_key(3, "Extra");
        let balance = data_key(4, "Balance");
        let declared = vec![
            (code.clone(), AccessType::ReadOnly),
            (config.clone(), AccessType::ReadOnly),
            (extra.clone(), AccessType::ReadOnly),
            (balance.clone(), AccessType::ReadWrite),
        ];
        // The host read the code, the config and the balance, and wrote nothing.
        let recorded = footprint(vec![code, config, balance.clone()], vec![]);

        let report = compare_footprints(&declared, &recorded, ReplayOutcome::Succeeded, false);

        assert_eq!(report.unused.len(), 1);
        assert_eq!(report.unused[0].data_key.as_deref(), Some("Extra"));
        assert_eq!(report.unused[0].declared_access, "read_only");
        assert_eq!(report.downgradable.len(), 1);
        assert_eq!(report.downgradable[0].data_key.as_deref(), Some("Balance"));
        assert_eq!(report.downgradable[0].declared_access, "read_write");
        assert!(report.write_to_read_only.is_empty());
    }

    #[test]
    fn a_matching_footprint_gives_an_empty_report() {
        let code = code_key(1);
        let balance = data_key(4, "Balance");
        let declared = vec![
            (code.clone(), AccessType::ReadOnly),
            (balance.clone(), AccessType::ReadWrite),
        ];
        let recorded = footprint(vec![code], vec![balance]);

        let report = compare_footprints(&declared, &recorded, ReplayOutcome::Succeeded, false);

        assert!(report.is_empty());
    }

    #[test]
    fn reports_only_writes_to_read_only_keys_after_failure() {
        let config = data_key(2, "Config");
        let extra = data_key(3, "Extra");
        let declared = vec![
            (config.clone(), AccessType::ReadOnly),
            (extra.clone(), AccessType::ReadOnly),
        ];
        let recorded = footprint(vec![], vec![config]);

        let report = compare_footprints(&declared, &recorded, ReplayOutcome::Failed, false);

        assert!(
            report.unused.is_empty(),
            "failure can stop before keys are reached"
        );
        assert_eq!(report.write_to_read_only.len(), 1);
        assert_eq!(
            report.write_to_read_only[0].data_key.as_deref(),
            Some("Config")
        );
    }

    #[test]
    fn nonce_keys_are_skipped_when_auth_was_recorded() {
        let nonce = LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([9; 32]))),
            key: ScVal::LedgerKeyNonce(ScNonceKey { nonce: 42 }),
            durability: ContractDataDurability::Temporary,
        });
        let declared = vec![(nonce, AccessType::ReadWrite)];
        let recorded = footprint(vec![], vec![]);

        assert!(
            compare_footprints(&declared, &recorded, ReplayOutcome::Succeeded, true).is_empty()
        );
        assert_eq!(
            compare_footprints(&declared, &recorded, ReplayOutcome::Succeeded, false)
                .unused
                .len(),
            1
        );
    }

    #[test]
    fn keys_are_decoded_for_display() {
        let data = describe_key(&data_key(2, "Config"), AccessType::ReadOnly);
        assert_eq!(data.key_type, "ContractData");
        assert!(data.contract_id.as_deref().unwrap().starts_with('C'));
        assert_eq!(data.durability.as_deref(), Some("persistent"));
        assert!(
            data.description.contains("[Config]"),
            "{}",
            data.description
        );

        let issuer = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([5; 32])));
        let holder = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([6; 32])));
        let trustline = describe_key(
            &LedgerKey::Trustline(LedgerKeyTrustLine {
                account_id: holder.clone(),
                asset: TrustLineAsset::CreditAlphanum4(AlphaNum4 {
                    asset_code: AssetCode4(*b"USDC"),
                    issuer: issuer.clone(),
                }),
            }),
            AccessType::ReadWrite,
        );
        assert_eq!(
            trustline.account.as_deref(),
            Some(holder.to_string().as_str())
        );
        assert_eq!(trustline.asset, Some(format!("USDC:{issuer}")));

        let account = describe_key(
            &LedgerKey::Account(LedgerKeyAccount { account_id: holder }),
            AccessType::ReadOnly,
        );
        assert!(account.account.as_deref().unwrap().starts_with('G'));
    }
}
