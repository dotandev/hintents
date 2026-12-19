// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

use crate::snapshot::LedgerSnapshot;
use base64::Engine as _;
use serde::Serialize;
use sha2::{Digest, Sha256};
use soroban_env_host::xdr::{
    ContractDataDurability, Hash, LedgerEntry, LedgerEntryChange, LedgerEntryData, LedgerEntryExt,
    LedgerFootprint, LedgerKey, LedgerKeyTtl, Limits, TtlEntry, WriteXdr,
};
use std::collections::HashMap;

// Not used by the binary yet; kept for library consumers.
#[allow(dead_code)]
pub fn merge_storage_state(
    before: &[LedgerEntry],
    changes: &[LedgerEntryChange],
) -> Vec<LedgerEntry> {
    let mut state: HashMap<String, LedgerEntry> = HashMap::new();

    // Load BEFORE state
    for entry in before {
        state.insert(format!("{:?}", entry.data), entry.clone());
    }

    // Apply ResultMeta changes
    for change in changes {
        match change {
            LedgerEntryChange::Created(e) | LedgerEntryChange::Updated(e) => {
                state.insert(format!("{:?}", e.data), e.clone());
            }
            LedgerEntryChange::Removed(key) => {
                state.remove(&format!("{:?}", key));
            }
            _ => {}
        }
    }

    state.into_values().collect()
}

#[allow(dead_code)]
pub fn garbage_collect(state: &mut HashMap<String, LedgerEntry>, active_keys: &[String]) {
    state.retain(|key, _| active_keys.contains(key));
}

// ---------------------------------------------------------------------------
// ExtendFootprintTtl / RestoreFootprint replay
// ---------------------------------------------------------------------------

/// Operation name used in logs and in [`TtlChange::operation`].
pub const EXTEND_FOOTPRINT_TTL: &str = "ExtendFootprintTtl";
/// Operation name used in logs and in [`TtlChange::operation`].
pub const RESTORE_FOOTPRINT: &str = "RestoreFootprint";

/// The state-archival settings a TTL operation is evaluated against.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TtlSettings {
    pub ledger_seq: u32,
    pub min_persistent_entry_ttl: u32,
    pub max_entry_ttl: u32,
}

impl From<&soroban_env_host::LedgerInfo> for TtlSettings {
    fn from(li: &soroban_env_host::LedgerInfo) -> Self {
        Self {
            ledger_seq: li.sequence_number,
            min_persistent_entry_ttl: li.min_persistent_entry_ttl,
            max_entry_ttl: li.max_entry_ttl,
        }
    }
}

/// One TTL entry an `ExtendFootprintTtl` or `RestoreFootprint` replay wrote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TtlChange {
    /// `ExtendFootprintTtl` or `RestoreFootprint`.
    pub operation: String,
    /// Base64 XDR of the contract data/code key whose TTL changed.
    pub key: String,
    /// Hex SHA-256 of that key's XDR, the `key_hash` of its TTL entry.
    pub key_hash: String,
    /// The entry's live-until ledger before the operation; `None` when the
    /// snapshot had no TTL entry for it.
    pub live_until_before: Option<u32>,
    pub live_until_after: u32,
}

/// Why a TTL operation failed, mirroring stellar-core's result codes.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FootprintOpError {
    /// `EXTEND_FOOTPRINT_TTL_MALFORMED` / `RESTORE_FOOTPRINT_MALFORMED`.
    #[error("{operation} malformed: {reason}")]
    Malformed {
        operation: &'static str,
        reason: String,
    },
    #[error("{operation} needs the transaction's Soroban footprint, but it has none")]
    MissingFootprint { operation: &'static str },
    #[error("failed to encode ledger key: {0}")]
    Xdr(String),
}

fn malformed(operation: &'static str, reason: impl Into<String>) -> FootprintOpError {
    FootprintOpError::Malformed {
        operation,
        reason: reason.into(),
    }
}

fn key_xdr(key: &LedgerKey) -> Result<Vec<u8>, FootprintOpError> {
    key.to_xdr(Limits::none())
        .map_err(|e| FootprintOpError::Xdr(e.to_string()))
}

fn is_soroban_key(key: &LedgerKey) -> bool {
    matches!(key, LedgerKey::ContractData(_) | LedgerKey::ContractCode(_))
}

fn is_persistent_key(key: &LedgerKey) -> bool {
    match key {
        LedgerKey::ContractCode(_) => true,
        LedgerKey::ContractData(cd) => cd.durability == ContractDataDurability::Persistent,
        _ => false,
    }
}

/// Live-until ledger of every TTL entry in the snapshot, by key hash, with the
/// snapshot key it is stored under.
fn ttl_index(snapshot: &LedgerSnapshot) -> HashMap<Hash, (Vec<u8>, u32)> {
    snapshot
        .iter()
        .filter_map(|(key_bytes, entry)| match entry.data {
            LedgerEntryData::Ttl(ttl) => {
                Some((ttl.key_hash, (key_bytes, ttl.live_until_ledger_seq)))
            }
            _ => None,
        })
        .collect()
}

/// A footprint key's XDR and key hash, and its current TTL, for an entry that
/// exists in the snapshot.
struct FootprintEntry {
    key_bytes: Vec<u8>,
    key_hash: Hash,
    /// Snapshot key of the TTL entry and its live-until ledger, if any.
    ttl: Option<(Vec<u8>, u32)>,
}

fn lookup_entry(
    snapshot: &LedgerSnapshot,
    ttls: &HashMap<Hash, (Vec<u8>, u32)>,
    key: &LedgerKey,
) -> Result<Option<FootprintEntry>, FootprintOpError> {
    let key_bytes = key_xdr(key)?;
    if snapshot.get(&key_bytes).is_none() {
        return Ok(None);
    }
    let key_hash = Hash(Sha256::digest(&key_bytes).into());
    let ttl = ttls.get(&key_hash).cloned();
    Ok(Some(FootprintEntry {
        key_bytes,
        key_hash,
        ttl,
    }))
}

fn write_ttl(
    snapshot: &mut LedgerSnapshot,
    operation: &'static str,
    entry: &FootprintEntry,
    live_until_before: Option<u32>,
    live_until_after: u32,
    ledger_seq: u32,
) -> Result<TtlChange, FootprintOpError> {
    let ttl_key_bytes = match &entry.ttl {
        Some((bytes, _)) => bytes.clone(),
        None => key_xdr(&LedgerKey::Ttl(LedgerKeyTtl {
            key_hash: entry.key_hash.clone(),
        }))?,
    };
    snapshot.insert(
        ttl_key_bytes,
        LedgerEntry {
            last_modified_ledger_seq: ledger_seq,
            data: LedgerEntryData::Ttl(TtlEntry {
                key_hash: entry.key_hash.clone(),
                live_until_ledger_seq: live_until_after,
            }),
            ext: LedgerEntryExt::V0,
        },
    );
    Ok(TtlChange {
        operation: operation.to_string(),
        key: base64::engine::general_purpose::STANDARD.encode(&entry.key_bytes),
        key_hash: hex::encode(entry.key_hash.0),
        live_until_before,
        live_until_after,
    })
}

/// Replays `ExtendFootprintTtl` against the snapshot, the way stellar-core
/// applies it:
///
/// - the operation is malformed if the footprint has read-write keys, if a
///   read-only key is not contract data or code, or if `extend_to` exceeds
///   `max_entry_ttl - 1`;
/// - every read-only entry that exists and is live gets
///   `live_until = max(current, ledger_seq + extend_to)`, never past the
///   network's maximum TTL (`ledger_seq + max_entry_ttl - 1`);
/// - entries that do not exist or are archived are skipped, as on chain.
///
/// A contract entry with no TTL entry in the snapshot is taken to be live at
/// the replay ledger, matching how the host storage is loaded.
///
/// # Errors
/// [`FootprintOpError::Malformed`] when core would reject the operation.
pub fn extend_footprint_ttl(
    snapshot: &mut LedgerSnapshot,
    footprint: &LedgerFootprint,
    extend_to: u32,
    settings: &TtlSettings,
) -> Result<Vec<TtlChange>, FootprintOpError> {
    const OP: &str = EXTEND_FOOTPRINT_TTL;
    if !footprint.read_write.is_empty() {
        return Err(malformed(
            OP,
            "the footprint's read-write set must be empty",
        ));
    }
    if let Some(key) = footprint.read_only.iter().find(|k| !is_soroban_key(k)) {
        return Err(malformed(
            OP,
            format!("{} is not a contract data or contract code key", key.name()),
        ));
    }
    let max_extension = settings.max_entry_ttl.saturating_sub(1);
    if extend_to > max_extension {
        return Err(malformed(
            OP,
            format!("extend_to {extend_to} exceeds the maximum of {max_extension} ledgers"),
        ));
    }

    let ledger_seq = settings.ledger_seq;
    let target = ledger_seq
        .saturating_add(extend_to)
        .min(ledger_seq.saturating_add(max_extension));
    let ttls = ttl_index(snapshot);
    let mut changes = Vec::new();
    for key in footprint.read_only.iter() {
        let Some(entry) = lookup_entry(snapshot, &ttls, key)? else {
            continue;
        };
        let before = entry.ttl.as_ref().map(|(_, live_until)| *live_until);
        let current = before.unwrap_or(ledger_seq);
        if current < ledger_seq || current >= target {
            // Archived (or expired temporary) entries are not extended, and
            // a TTL already at or past the target is left alone.
            continue;
        }
        changes.push(write_ttl(snapshot, OP, &entry, before, target, ledger_seq)?);
    }
    Ok(changes)
}

/// Replays `RestoreFootprint` against the snapshot, the way stellar-core
/// applies it:
///
/// - the operation is malformed if the footprint has read-only keys or if a
///   read-write key is not a persistent contract entry (contract code, or
///   contract data with persistent durability);
/// - every read-write entry that is archived (`live_until < ledger_seq`) is
///   restored with `live_until = ledger_seq + min_persistent_entry_ttl - 1`;
/// - entries that are still live, or that the snapshot does not have, are
///   skipped, as on chain.
///
/// # Errors
/// [`FootprintOpError::Malformed`] when core would reject the operation.
pub fn restore_footprint(
    snapshot: &mut LedgerSnapshot,
    footprint: &LedgerFootprint,
    settings: &TtlSettings,
) -> Result<Vec<TtlChange>, FootprintOpError> {
    const OP: &str = RESTORE_FOOTPRINT;
    if !footprint.read_only.is_empty() {
        return Err(malformed(OP, "the footprint's read-only set must be empty"));
    }
    if let Some(key) = footprint.read_write.iter().find(|k| !is_persistent_key(k)) {
        return Err(malformed(
            OP,
            format!(
                "{} is not a persistent contract entry; only persistent contract data and contract code can be restored",
                key.name()
            ),
        ));
    }

    let ledger_seq = settings.ledger_seq;
    let restored_until = ledger_seq
        .saturating_add(settings.min_persistent_entry_ttl)
        .saturating_sub(1);
    let ttls = ttl_index(snapshot);
    let mut changes = Vec::new();
    for key in footprint.read_write.iter() {
        let Some(entry) = lookup_entry(snapshot, &ttls, key)? else {
            continue;
        };
        let Some(before) = entry.ttl.as_ref().map(|(_, live_until)| *live_until) else {
            // No TTL entry: the host loads it as live at the replay ledger.
            continue;
        };
        if before >= ledger_seq {
            continue;
        }
        changes.push(write_ttl(
            snapshot,
            OP,
            &entry,
            Some(before),
            restored_until,
            ledger_seq,
        )?);
    }
    Ok(changes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_env_host::xdr::{
        AccountId, ContractCodeEntry, ContractCodeEntryExt, ContractDataEntry, ContractId,
        ExtensionPoint, LedgerKeyAccount, LedgerKeyContractCode, LedgerKeyContractData, PublicKey,
        ScAddress, ScVal, Uint256,
    };

    const SETTINGS: TtlSettings = TtlSettings {
        ledger_seq: 1_000,
        min_persistent_entry_ttl: 4_096,
        max_entry_ttl: 6_312_000,
    };

    fn data_key(id: u8, durability: ContractDataDurability) -> LedgerKey {
        LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([id; 32]))),
            key: ScVal::U32(u32::from(id)),
            durability,
        })
    }

    fn code_key(id: u8) -> LedgerKey {
        LedgerKey::ContractCode(LedgerKeyContractCode {
            hash: Hash([id; 32]),
        })
    }

    fn entry_for(key: &LedgerKey) -> LedgerEntry {
        let data = match key {
            LedgerKey::ContractData(k) => LedgerEntryData::ContractData(ContractDataEntry {
                ext: ExtensionPoint::V0,
                contract: k.contract.clone(),
                key: k.key.clone(),
                durability: k.durability,
                val: ScVal::U32(7),
            }),
            LedgerKey::ContractCode(k) => LedgerEntryData::ContractCode(ContractCodeEntry {
                ext: ContractCodeEntryExt::V0,
                hash: k.hash.clone(),
                code: vec![0u8; 4].try_into().unwrap(),
            }),
            _ => unreachable!("tests only use contract keys"),
        };
        LedgerEntry {
            last_modified_ledger_seq: 1,
            data,
            ext: LedgerEntryExt::V0,
        }
    }

    fn hash_of(key: &LedgerKey) -> Hash {
        Hash(Sha256::digest(key_xdr(key).unwrap()).into())
    }

    /// Puts `key` in the snapshot, with a TTL entry when `live_until` is set.
    fn put(snapshot: &mut LedgerSnapshot, key: &LedgerKey, live_until: Option<u32>) {
        snapshot.insert(key_xdr(key).unwrap(), entry_for(key));
        if let Some(live_until) = live_until {
            let ttl_key = LedgerKey::Ttl(LedgerKeyTtl {
                key_hash: hash_of(key),
            });
            snapshot.insert(
                key_xdr(&ttl_key).unwrap(),
                LedgerEntry {
                    last_modified_ledger_seq: 1,
                    data: LedgerEntryData::Ttl(TtlEntry {
                        key_hash: hash_of(key),
                        live_until_ledger_seq: live_until,
                    }),
                    ext: LedgerEntryExt::V0,
                },
            );
        }
    }

    /// The live-until ledger the snapshot's TTL entry for `key` holds.
    fn live_until(snapshot: &LedgerSnapshot, key: &LedgerKey) -> Option<u32> {
        let ttl_key = LedgerKey::Ttl(LedgerKeyTtl {
            key_hash: hash_of(key),
        });
        match snapshot.get(&key_xdr(&ttl_key).unwrap())?.data {
            LedgerEntryData::Ttl(ttl) => Some(ttl.live_until_ledger_seq),
            _ => None,
        }
    }

    fn footprint(read_only: Vec<LedgerKey>, read_write: Vec<LedgerKey>) -> LedgerFootprint {
        LedgerFootprint {
            read_only: read_only.try_into().unwrap(),
            read_write: read_write.try_into().unwrap(),
        }
    }

    fn account_key() -> LedgerKey {
        LedgerKey::Account(LedgerKeyAccount {
            account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([3; 32]))),
        })
    }

    #[test]
    fn extend_raises_ttls_to_ledger_plus_extend_to() {
        let persistent = data_key(1, ContractDataDurability::Persistent);
        let code = code_key(2);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &persistent, Some(1_100));
        put(&mut snapshot, &code, Some(1_000));

        let changes = extend_footprint_ttl(
            &mut snapshot,
            &footprint(vec![persistent.clone(), code.clone()], vec![]),
            10_000,
            &SETTINGS,
        )
        .unwrap();

        assert_eq!(live_until(&snapshot, &persistent), Some(11_000));
        assert_eq!(live_until(&snapshot, &code), Some(11_000));
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].operation, EXTEND_FOOTPRINT_TTL);
        assert_eq!(changes[0].live_until_before, Some(1_100));
        assert_eq!(changes[0].live_until_after, 11_000);
        assert_eq!(changes[0].key_hash, hex::encode(hash_of(&persistent).0));
    }

    #[test]
    fn extend_keeps_longer_ttls_and_skips_archived_or_missing_entries() {
        let long_lived = data_key(1, ContractDataDurability::Persistent);
        let archived = data_key(2, ContractDataDurability::Persistent);
        let missing = data_key(3, ContractDataDurability::Temporary);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &long_lived, Some(50_000));
        put(&mut snapshot, &archived, Some(999));

        let changes = extend_footprint_ttl(
            &mut snapshot,
            &footprint(
                vec![long_lived.clone(), archived.clone(), missing.clone()],
                vec![],
            ),
            10_000,
            &SETTINGS,
        )
        .unwrap();

        assert!(changes.is_empty());
        assert_eq!(live_until(&snapshot, &long_lived), Some(50_000));
        assert_eq!(live_until(&snapshot, &archived), Some(999));
        assert_eq!(live_until(&snapshot, &missing), None);
    }

    #[test]
    fn extend_creates_a_ttl_for_an_entry_loaded_without_one() {
        let key = data_key(1, ContractDataDurability::Persistent);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &key, None);

        let changes = extend_footprint_ttl(
            &mut snapshot,
            &footprint(vec![key.clone()], vec![]),
            500,
            &SETTINGS,
        )
        .unwrap();

        assert_eq!(live_until(&snapshot, &key), Some(1_500));
        assert_eq!(changes[0].live_until_before, None);
    }

    #[test]
    fn extend_up_to_the_maximum_ttl_is_allowed() {
        let key = data_key(1, ContractDataDurability::Persistent);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &key, Some(1_000));

        extend_footprint_ttl(
            &mut snapshot,
            &footprint(vec![key.clone()], vec![]),
            SETTINGS.max_entry_ttl - 1,
            &SETTINGS,
        )
        .unwrap();

        assert_eq!(
            live_until(&snapshot, &key),
            Some(SETTINGS.ledger_seq + SETTINGS.max_entry_ttl - 1)
        );
    }

    #[test]
    fn extend_rejects_malformed_operations() {
        let key = data_key(1, ContractDataDurability::Persistent);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &key, Some(1_000));

        let cases = [
            (footprint(vec![], vec![key.clone()]), 100),
            (footprint(vec![account_key()], vec![]), 100),
            (footprint(vec![key.clone()], vec![]), SETTINGS.max_entry_ttl),
        ];
        for (fp, extend_to) in cases {
            let err = extend_footprint_ttl(&mut snapshot, &fp, extend_to, &SETTINGS).unwrap_err();
            assert!(
                matches!(
                    err,
                    FootprintOpError::Malformed {
                        operation: EXTEND_FOOTPRINT_TTL,
                        ..
                    }
                ),
                "{err}"
            );
        }
        assert_eq!(live_until(&snapshot, &key), Some(1_000));
    }

    #[test]
    fn restore_revives_archived_persistent_entries() {
        let data = data_key(1, ContractDataDurability::Persistent);
        let code = code_key(2);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &data, Some(10));
        put(&mut snapshot, &code, Some(999));

        let changes = restore_footprint(
            &mut snapshot,
            &footprint(vec![], vec![data.clone(), code.clone()]),
            &SETTINGS,
        )
        .unwrap();

        let expected = SETTINGS.ledger_seq + SETTINGS.min_persistent_entry_ttl - 1;
        assert_eq!(live_until(&snapshot, &data), Some(expected));
        assert_eq!(live_until(&snapshot, &code), Some(expected));
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].operation, RESTORE_FOOTPRINT);
        assert_eq!(changes[0].live_until_before, Some(10));
        assert_eq!(changes[1].live_until_before, Some(999));
        assert_eq!(changes[1].live_until_after, expected);
    }

    #[test]
    fn restore_skips_live_and_missing_entries() {
        let live = data_key(1, ContractDataDurability::Persistent);
        let missing = code_key(2);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &live, Some(1_000));

        let changes = restore_footprint(
            &mut snapshot,
            &footprint(vec![], vec![live.clone(), missing.clone()]),
            &SETTINGS,
        )
        .unwrap();

        assert!(changes.is_empty());
        assert_eq!(live_until(&snapshot, &live), Some(1_000));
        assert_eq!(live_until(&snapshot, &missing), None);
    }

    #[test]
    fn restore_rejects_temporary_and_classic_keys() {
        let temporary = data_key(1, ContractDataDurability::Temporary);
        let persistent = data_key(2, ContractDataDurability::Persistent);
        let mut snapshot = LedgerSnapshot::new();
        put(&mut snapshot, &temporary, Some(10));
        put(&mut snapshot, &persistent, Some(10));

        for fp in [
            footprint(vec![], vec![temporary.clone()]),
            footprint(vec![], vec![account_key()]),
            footprint(vec![persistent.clone()], vec![]),
        ] {
            let err = restore_footprint(&mut snapshot, &fp, &SETTINGS).unwrap_err();
            assert!(
                matches!(
                    err,
                    FootprintOpError::Malformed {
                        operation: RESTORE_FOOTPRINT,
                        ..
                    }
                ),
                "{err}"
            );
        }
        assert_eq!(live_until(&snapshot, &persistent), Some(10));
    }
}
