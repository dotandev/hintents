// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! Read-only [`SnapshotSource`] backed by a replay's loaded ledger entries and TTLs.

use crate::snapshot::{decode_ledger_entry, decode_ledger_key, LedgerSnapshot, SnapshotError};
use crate::state::compute_key_hash;
use soroban_env_host::storage::{EntryWithLiveUntil, SnapshotSource};
use soroban_env_host::xdr::{Hash, LedgerEntry, LedgerEntryData, LedgerKey, Limits, ReadXdr};
use soroban_env_host::HostError;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

/// Read-only [`SnapshotSource`] over a replay's loaded ledger entries and their
/// associated TTL entries.
///
/// Mirrors the storage map assembled by [`crate::runner::SimHost`]:
/// - `Ttl` entries are folded into the `live_until_ledger_seq` paired with their
///   matching `ContractData` / `ContractCode` entries rather than stored as
///   standalone entries.
/// - `ContractData` and `ContractCode` entries lacking a `Ttl` entry fall back
///   to `replay_sequence` (or `u32::MAX` when no non-zero replay sequence is
///   provided) so recording mode treats pre-state entries without TTLs as live
///   rather than failing with `"unexpected contract entry without TTL"`.
/// - Non-Soroban entries (`Account`, `Trustline`, etc.) carry `None` as their
///   live-until ledger.
#[derive(Debug, Clone, Default)]
pub struct ReplaySnapshot {
    entries: BTreeMap<Rc<LedgerKey>, EntryWithLiveUntil>,
}

impl ReplaySnapshot {
    /// Creates an empty [`ReplaySnapshot`].
    #[must_use]
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns the number of non-TTL entries held by this snapshot.
    #[must_use]
    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` when this snapshot holds no entries.
    #[must_use]
    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Builds a [`ReplaySnapshot`] from the base64-encoded `(LedgerKey, LedgerEntry)`
    /// map passed into the simulator.
    ///
    /// # Errors
    ///
    /// Returns a [`SnapshotError`] if any key or entry fails base64 decoding or XDR parsing,
    /// or if hashing a contract key fails.
    #[allow(dead_code)]
    pub fn from_base64_map(
        entries: &HashMap<String, String>,
        replay_sequence: Option<u32>,
    ) -> Result<Self, SnapshotError> {
        let mut decoded = Vec::with_capacity(entries.len());
        for (key_xdr, entry_xdr) in entries {
            let key = decode_ledger_key(key_xdr)?;
            let entry = decode_ledger_entry(entry_xdr)?;
            decoded.push((key, entry));
        }
        Self::from_decoded_entries(decoded, replay_sequence)
    }

    /// Builds a [`ReplaySnapshot`] from an already-decoded [`LedgerSnapshot`].
    ///
    /// # Errors
    ///
    /// Returns a [`SnapshotError`] if any stored key fails XDR decoding or hashing.
    pub fn from_ledger_snapshot(
        snapshot: &LedgerSnapshot,
        replay_sequence: Option<u32>,
    ) -> Result<Self, SnapshotError> {
        let mut decoded = Vec::with_capacity(snapshot.len());
        for (key_bytes, entry) in snapshot.iter() {
            let key = LedgerKey::from_xdr(&key_bytes, Limits::none())
                .map_err(|e| SnapshotError::XdrParse(format!("LedgerKey: {e}")))?;
            decoded.push((key, entry));
        }
        Self::from_decoded_entries(decoded, replay_sequence)
    }

    /// Builds a [`ReplaySnapshot`] from decoded `(LedgerKey, LedgerEntry)` pairs.
    ///
    /// # Errors
    ///
    /// Returns a [`SnapshotError`] if hashing a contract key fails.
    #[allow(dead_code)]
    pub fn from_entries<I>(entries: I, replay_sequence: Option<u32>) -> Result<Self, SnapshotError>
    where
        I: IntoIterator<Item = (LedgerKey, LedgerEntry)>,
    {
        let decoded: Vec<(LedgerKey, LedgerEntry)> = entries.into_iter().collect();
        Self::from_decoded_entries(decoded, replay_sequence)
    }

    fn from_decoded_entries(
        decoded: Vec<(LedgerKey, LedgerEntry)>,
        replay_sequence: Option<u32>,
    ) -> Result<Self, SnapshotError> {
        let mut ttl_by_hash: HashMap<Hash, u32> = HashMap::new();
        for (key, entry) in &decoded {
            if let LedgerEntryData::Ttl(ref ttl) = entry.data {
                ttl_by_hash.insert(ttl.key_hash.clone(), ttl.live_until_ledger_seq);
                if let LedgerKey::Ttl(ref ttl_key) = key {
                    ttl_by_hash.insert(ttl_key.key_hash.clone(), ttl.live_until_ledger_seq);
                }
            }
        }

        let fallback_ttl = replay_sequence.filter(|&seq| seq > 0);
        let mut entries = BTreeMap::new();

        for (key, entry) in decoded {
            if matches!(entry.data, LedgerEntryData::Ttl(_)) || matches!(key, LedgerKey::Ttl(_)) {
                continue;
            }

            let live_until = match &entry.data {
                LedgerEntryData::ContractData(_) | LedgerEntryData::ContractCode(_) => {
                    let key_hash = compute_key_hash(&key)
                        .map_err(|e| SnapshotError::XdrEncoding(e.to_string()))?;
                    Some(
                        ttl_by_hash
                            .get(&key_hash)
                            .copied()
                            .or(fallback_ttl)
                            .unwrap_or(u32::MAX),
                    )
                }
                _ => None,
            };

            entries.insert(Rc::new(key), (Rc::new(entry), live_until));
        }

        Ok(Self { entries })
    }
}

impl SnapshotSource for ReplaySnapshot {
    fn get(&self, key: &Rc<LedgerKey>) -> Result<Option<EntryWithLiveUntil>, HostError> {
        Ok(self
            .entries
            .get(key)
            .map(|(entry, live_until)| (Rc::clone(entry), *live_until)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;
    use soroban_env_host::budget::Budget;
    use soroban_env_host::storage::Storage;
    use soroban_env_host::xdr::{
        AccountEntry, AccountId, ContractCodeEntry, ContractCodeEntryExt, ContractDataDurability,
        ContractDataEntry, ContractId, ExtensionPoint, LedgerEntryExt, LedgerKeyAccount,
        LedgerKeyContractCode, LedgerKeyContractData, LedgerKeyTtl, PublicKey, ScAddress, ScVal,
        SequenceNumber, Thresholds, TtlEntry, Uint256, WriteXdr,
    };
    use soroban_env_host::{Host, LedgerInfo};

    fn encode_b64<T: WriteXdr>(value: &T) -> String {
        let bytes = value.to_xdr(Limits::none()).expect("XDR encoding");
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn contract_data_pair(
        contract_byte: u8,
        key_num: u32,
        val_num: u64,
        durability: ContractDataDurability,
    ) -> (LedgerKey, LedgerEntry) {
        let contract = ScAddress::Contract(ContractId(Hash([contract_byte; 32])));
        let key = LedgerKey::ContractData(LedgerKeyContractData {
            contract: contract.clone(),
            key: ScVal::U32(key_num),
            durability,
        });
        let entry = LedgerEntry {
            last_modified_ledger_seq: 100,
            data: LedgerEntryData::ContractData(ContractDataEntry {
                ext: ExtensionPoint::V0,
                contract,
                key: ScVal::U32(key_num),
                durability,
                val: ScVal::U64(val_num),
            }),
            ext: LedgerEntryExt::V0,
        };
        (key, entry)
    }

    fn ttl_pair(target_key: &LedgerKey, live_until_ledger_seq: u32) -> (LedgerKey, LedgerEntry) {
        let key_hash = compute_key_hash(target_key).expect("hash key");
        let key = LedgerKey::Ttl(LedgerKeyTtl {
            key_hash: key_hash.clone(),
        });
        let entry = LedgerEntry {
            last_modified_ledger_seq: 100,
            data: LedgerEntryData::Ttl(TtlEntry {
                key_hash,
                live_until_ledger_seq,
            }),
            ext: LedgerEntryExt::V0,
        };
        (key, entry)
    }

    fn account_pair(byte: u8) -> (LedgerKey, LedgerEntry) {
        let account_id = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([byte; 32])));
        let key = LedgerKey::Account(LedgerKeyAccount {
            account_id: account_id.clone(),
        });
        let entry = LedgerEntry {
            last_modified_ledger_seq: 50,
            data: LedgerEntryData::Account(AccountEntry {
                account_id,
                balance: 1_000_000,
                seq_num: SequenceNumber(1),
                num_sub_entries: 0,
                inflation_dest: None,
                flags: 0,
                home_domain: Default::default(),
                thresholds: Thresholds([1, 0, 0, 0]),
                signers: Default::default(),
                ext: Default::default(),
            }),
            ext: LedgerEntryExt::V0,
        };
        (key, entry)
    }

    #[test]
    fn folds_ttl_entries_and_excludes_standalone_ttl_keys() {
        let (data_key, data_entry) =
            contract_data_pair(1, 7, 42, ContractDataDurability::Persistent);
        let (ttl_key, ttl_entry) = ttl_pair(&data_key, 999);

        let code_hash = Hash([2u8; 32]);
        let code_key = LedgerKey::ContractCode(LedgerKeyContractCode {
            hash: code_hash.clone(),
        });
        let code_entry = LedgerEntry {
            last_modified_ledger_seq: 100,
            data: LedgerEntryData::ContractCode(ContractCodeEntry {
                ext: ContractCodeEntryExt::V0,
                hash: code_hash,
                code: vec![0x00, 0x61, 0x73, 0x6d].try_into().unwrap(),
            }),
            ext: LedgerEntryExt::V0,
        };
        let (code_ttl_key, code_ttl_entry) = ttl_pair(&code_key, 1234);
        let (acc_key, acc_entry) = account_pair(3);

        // Deliberately insert TTL entries before and after target entries.
        let mut raw_map = HashMap::new();
        raw_map.insert(encode_b64(&ttl_key), encode_b64(&ttl_entry));
        raw_map.insert(encode_b64(&data_key), encode_b64(&data_entry));
        raw_map.insert(encode_b64(&code_key), encode_b64(&code_entry));
        raw_map.insert(encode_b64(&code_ttl_key), encode_b64(&code_ttl_entry));
        raw_map.insert(encode_b64(&acc_key), encode_b64(&acc_entry));

        let snapshot =
            ReplaySnapshot::from_base64_map(&raw_map, Some(500)).expect("snapshot should build");
        assert_eq!(snapshot.len(), 3);

        let (_, data_ttl) = snapshot
            .get(&Rc::new(data_key))
            .unwrap()
            .expect("data entry present");
        assert_eq!(data_ttl, Some(999));

        let (_, code_ttl) = snapshot
            .get(&Rc::new(code_key))
            .unwrap()
            .expect("code entry present");
        assert_eq!(code_ttl, Some(1234));

        let (_, acc_ttl) = snapshot
            .get(&Rc::new(acc_key))
            .unwrap()
            .expect("account entry present");
        assert_eq!(acc_ttl, None);

        assert!(snapshot.get(&Rc::new(ttl_key)).unwrap().is_none());
    }

    #[test]
    fn falls_back_to_replay_sequence_when_ttl_is_absent() {
        let (data_key, data_entry) =
            contract_data_pair(4, 1, 10, ContractDataDurability::Persistent);

        let with_seq =
            ReplaySnapshot::from_entries(vec![(data_key.clone(), data_entry.clone())], Some(555))
                .unwrap();
        assert_eq!(
            with_seq
                .get(&Rc::new(data_key.clone()))
                .unwrap()
                .expect("entry present")
                .1,
            Some(555)
        );

        let without_seq =
            ReplaySnapshot::from_entries(vec![(data_key.clone(), data_entry)], None).unwrap();
        assert_eq!(
            without_seq
                .get(&Rc::new(data_key))
                .unwrap()
                .expect("entry present")
                .1,
            Some(u32::MAX)
        );
    }

    #[test]
    fn from_ledger_snapshot_matches_base64_map() {
        let (data_key, data_entry) =
            contract_data_pair(5, 9, 88, ContractDataDurability::Temporary);
        let (ttl_key, ttl_entry) = ttl_pair(&data_key, 777);

        let mut raw_map = HashMap::new();
        raw_map.insert(encode_b64(&data_key), encode_b64(&data_entry));
        raw_map.insert(encode_b64(&ttl_key), encode_b64(&ttl_entry));

        let ledger_snap = LedgerSnapshot::from_base64_map(&raw_map).unwrap();
        let from_snap = ReplaySnapshot::from_ledger_snapshot(&ledger_snap, Some(500)).unwrap();

        let (entry, ttl) = from_snap
            .get(&Rc::new(data_key))
            .unwrap()
            .expect("entry present");
        assert_eq!(*entry, data_entry);
        assert_eq!(ttl, Some(777));
    }

    #[test]
    fn works_with_storage_recording_footprint() {
        let (acc_key, acc_entry) = account_pair(9);
        let missing_key = account_pair(10).0;
        let snapshot =
            ReplaySnapshot::from_entries(vec![(acc_key.clone(), acc_entry)], Some(100)).unwrap();

        let storage = Storage::with_recording_footprint(Rc::new(snapshot));
        let host = Host::with_storage_and_budget(storage, Budget::default());
        host.set_ledger_info(LedgerInfo {
            protocol_version: soroban_env_host::meta::INTERFACE_VERSION.protocol,
            sequence_number: 100,
            timestamp: 1_700_000_000,
            network_id: [0u8; 32],
            base_reserve: 10,
            min_temp_entry_ttl: 16,
            min_persistent_entry_ttl: 4096,
            max_entry_ttl: 6_312_000,
        })
        .unwrap();

        assert!(host.get_ledger_entry(&Rc::new(acc_key)).unwrap().is_some());
        assert!(host
            .get_ledger_entry(&Rc::new(missing_key))
            .unwrap()
            .is_none());
    }
}
