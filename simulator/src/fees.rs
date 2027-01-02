// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! Soroban resource fee computation.
//!
//! Mirrors what the network charges for a Soroban transaction:
//!
//! * the **non-refundable** fee is computed up front from the resources the
//!   transaction *declares* in its `SorobanTransactionData` (instructions,
//!   footprint, read/write bytes, transaction size);
//! * the **refundable** fee is computed after execution from what the
//!   transaction *actually produced*: rent for TTL extensions / entry growth
//!   and the size of the emitted contract events (plus the return value).
//!
//! The network rejects the transaction with `txSOROBAN_INVALID` when the
//! declared `resourceFee` doesn't even cover the non-refundable part, and fails
//! the invocation with `INVOKE_HOST_FUNCTION_INSUFFICIENT_REFUNDABLE_FEE` when
//! what is left after the non-refundable part doesn't cover the refundable one.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use soroban_env_host::budget::Budget;
use soroban_env_host::e2e_invoke::{
    entry_size_for_rent, extract_rent_changes, LedgerEntryChange, LedgerEntryLiveUntilChange,
};
use soroban_env_host::events::Events;
use soroban_env_host::fees::{
    compute_rent_fee, compute_transaction_resource_fee, FeeConfiguration, LedgerEntryRentChange,
    RentFeeConfiguration, TransactionResources,
};
use soroban_env_host::storage::EntryWithLiveUntil;
use soroban_env_host::xdr::{
    ContractDataDurability, ContractEventType, FeeBumpTransactionInnerTx, LedgerEntry,
    LedgerEntryData, LedgerEntryType, LedgerKey, LedgerKeyTtl, Limits, SorobanTransactionData,
    SorobanTransactionDataExt, TransactionEnvelope, TransactionExt, WriteXdr,
};
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

/// Error code reported when the declared resource fee is too small, matching
/// the network's `INVOKE_HOST_FUNCTION_INSUFFICIENT_REFUNDABLE_FEE`.
pub const ERR_INSUFFICIENT_REFUNDABLE_FEE: &str = "insufficient_refundable_fee";

/// JSON mirror of `soroban_env_host::fees::FeeConfiguration`.
///
/// Built on the Go side from the `CONFIG_SETTING_CONTRACT_COMPUTE_V0`,
/// `..._LEDGER_COST_V0` (+ `..._LEDGER_COST_EXT_V0`), `..._HISTORICAL_DATA_V0`,
/// `..._EVENTS_V0` and `..._BANDWIDTH_V0` config settings.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct FeeConfigurationJson {
    pub fee_per_instruction_increment: i64,
    pub fee_per_disk_read_entry: i64,
    pub fee_per_write_entry: i64,
    pub fee_per_disk_read_1kb: i64,
    pub fee_per_write_1kb: i64,
    pub fee_per_historical_1kb: i64,
    pub fee_per_contract_event_1kb: i64,
    pub fee_per_transaction_size_1kb: i64,
}

impl From<&FeeConfigurationJson> for FeeConfiguration {
    fn from(c: &FeeConfigurationJson) -> Self {
        Self {
            fee_per_instruction_increment: c.fee_per_instruction_increment,
            fee_per_disk_read_entry: c.fee_per_disk_read_entry,
            fee_per_write_entry: c.fee_per_write_entry,
            fee_per_disk_read_1kb: c.fee_per_disk_read_1kb,
            fee_per_write_1kb: c.fee_per_write_1kb,
            fee_per_historical_1kb: c.fee_per_historical_1kb,
            fee_per_contract_event_1kb: c.fee_per_contract_event_1kb,
            fee_per_transaction_size_1kb: c.fee_per_transaction_size_1kb,
        }
    }
}

/// JSON mirror of `soroban_env_host::fees::RentFeeConfiguration`.
///
/// `fee_per_rent_1kb` is the value returned by `compute_rent_write_fee_per_1kb`
/// for the current Soroban state size (computed on the Go side).
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct RentFeeConfigurationJson {
    pub fee_per_write_1kb: i64,
    pub fee_per_rent_1kb: i64,
    pub fee_per_write_entry: i64,
    pub persistent_rent_rate_denominator: i64,
    pub temporary_rent_rate_denominator: i64,
}

impl From<&RentFeeConfigurationJson> for RentFeeConfiguration {
    fn from(c: &RentFeeConfigurationJson) -> Self {
        Self {
            fee_per_write_1kb: c.fee_per_write_1kb,
            fee_per_rent_1kb: c.fee_per_rent_1kb,
            fee_per_write_entry: c.fee_per_write_entry,
            persistent_rent_rate_denominator: c.persistent_rent_rate_denominator,
            temporary_rent_rate_denominator: c.temporary_rent_rate_denominator,
        }
    }
}

/// Optional network fee configuration attached to a simulation request.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct ResourceFeeConfig {
    pub fee_configuration: FeeConfigurationJson,
    pub rent_fee_configuration: RentFeeConfigurationJson,
    /// Ledger sequence the transaction is applied in (used for rent).
    /// Falls back to the request's `ledger_sequence` when absent.
    #[serde(default)]
    pub ledger_sequence: Option<u32>,
}

/// Refundable part of the resource fee.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct RefundableFee {
    /// Rent for TTL extensions and entry size increases.
    pub rent: i64,
    /// Fee for emitted contract events (and the return value).
    pub events: i64,
    /// `rent + events`.
    pub total: i64,
}

/// Resources used for the fee computation, exposed so users can see where
/// their fee went.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct FeeResources {
    pub instructions: u32,
    pub disk_read_entries: u32,
    pub write_entries: u32,
    pub disk_read_bytes: u32,
    pub write_bytes: u32,
    pub transaction_size_bytes: u32,
    pub contract_events_size_bytes: u32,
    pub rent_changes: usize,
}

/// `resource_fee` block of the simulation response.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct ResourceFeeReport {
    pub non_refundable: i64,
    pub refundable: RefundableFee,
    /// `non_refundable + refundable.total`.
    pub required: i64,
    /// `SorobanTransactionData.resource_fee` from the envelope.
    pub declared: i64,
    pub sufficient: bool,
    pub resources: FeeResources,
}

impl ResourceFeeReport {
    /// Human-readable failure message when the fee is insufficient.
    pub fn failure_message(&self) -> Option<String> {
        if self.sufficient {
            return None;
        }
        if self.declared < self.non_refundable {
            Some(format!(
                "insufficient resource fee: declared resourceFee {} stroops does not cover the non-refundable fee of {} stroops (txSOROBAN_INVALID)",
                self.declared, self.non_refundable
            ))
        } else {
            Some(format!(
                "{ERR_INSUFFICIENT_REFUNDABLE_FEE}: declared resourceFee {} stroops, required {} stroops (non-refundable {} + rent {} + events {}); short by {} stroops",
                self.declared,
                self.required,
                self.non_refundable,
                self.refundable.rent,
                self.refundable.events,
                self.required.saturating_sub(self.declared)
            ))
        }
    }
}

/// Returns the Soroban transaction data declared in the envelope, if any.
pub fn soroban_data(envelope: &TransactionEnvelope) -> Option<&SorobanTransactionData> {
    let ext = match envelope {
        TransactionEnvelope::Tx(v1) => &v1.tx.ext,
        TransactionEnvelope::TxFeeBump(bump) => match &bump.tx.inner_tx {
            FeeBumpTransactionInnerTx::Tx(v1) => &v1.tx.ext,
        },
        TransactionEnvelope::TxV0(_) => return None,
    };
    match ext {
        TransactionExt::V1(data) => Some(data),
        TransactionExt::V0 => None,
    }
}

/// Transaction size the network charges for. A fee-bump transaction is charged
/// for its inner transaction's envelope, not for the fee-bump wrapper.
fn transaction_size_bytes(envelope: &TransactionEnvelope) -> u32 {
    let encoded = match envelope {
        TransactionEnvelope::TxFeeBump(bump) => match &bump.tx.inner_tx {
            FeeBumpTransactionInnerTx::Tx(inner) => {
                TransactionEnvelope::Tx(inner.clone()).to_xdr(Limits::none())
            }
        },
        _ => envelope.to_xdr(Limits::none()),
    };
    encoded
        .map(|b| u32::try_from(b.len()).unwrap_or(u32::MAX))
        .unwrap_or(0)
}

fn is_soroban_key(key: &LedgerKey) -> bool {
    matches!(
        key,
        LedgerKey::ContractData(_) | LedgerKey::ContractCode(_) | LedgerKey::Ttl(_)
    )
}

/// Builds the declared resources the network uses for the non-refundable fee.
///
/// Since protocol 23 live Soroban state is kept in memory, so only classic
/// entries in the footprint and archived Soroban entries being restored count
/// as disk reads.
pub fn declared_resources(
    data: &SorobanTransactionData,
    transaction_size_bytes: u32,
    contract_events_size_bytes: u32,
) -> TransactionResources {
    let fp = &data.resources.footprint;
    let classic_reads = fp
        .read_only
        .iter()
        .chain(fp.read_write.iter())
        .filter(|k| !is_soroban_key(k))
        .count();
    let archived = match &data.ext {
        SorobanTransactionDataExt::V1(ext) => ext.archived_soroban_entries.len(),
        SorobanTransactionDataExt::V0 => 0,
    };
    TransactionResources {
        instructions: data.resources.instructions,
        disk_read_entries: u32::try_from(classic_reads + archived).unwrap_or(u32::MAX),
        write_entries: u32::try_from(fp.read_write.len()).unwrap_or(u32::MAX),
        disk_read_bytes: data.resources.disk_read_bytes,
        write_bytes: data.resources.write_bytes,
        contract_events_size_bytes,
        transaction_size_bytes,
    }
}

/// Size of the contract events counted against the events fee: every
/// non-diagnostic event from a successful call, plus the return values.
pub fn contract_events_size_bytes(events: &Events, return_values_size_bytes: u32) -> u32 {
    let events_size: usize = events
        .0
        .iter()
        .filter(|e| !e.failed_call && e.event.type_ != ContractEventType::Diagnostic)
        .filter_map(|e| e.event.to_xdr(Limits::none()).ok())
        .map(|b| b.len())
        .sum();
    u32::try_from(events_size)
        .unwrap_or(u32::MAX)
        .saturating_add(return_values_size_bytes)
}

fn key_hash(key: &LedgerKey) -> Option<Vec<u8>> {
    let bytes = key.to_xdr(Limits::none()).ok()?;
    Some(Sha256::digest(bytes).to_vec())
}

fn ttl_key(hash: &[u8]) -> Option<LedgerKey> {
    let arr: [u8; 32] = hash.try_into().ok()?;
    Some(LedgerKey::Ttl(LedgerKeyTtl {
        key_hash: soroban_env_host::xdr::Hash(arr),
    }))
}

fn live_until_from_entry(entry: &LedgerEntry) -> Option<u32> {
    match &entry.data {
        LedgerEntryData::Ttl(ttl) => Some(ttl.live_until_ledger_seq),
        _ => None,
    }
}

fn rent_size(budget: &Budget, entry: &LedgerEntry) -> u32 {
    let xdr_size = entry
        .to_xdr(Limits::none())
        .map(|b| u32::try_from(b.len()).unwrap_or(u32::MAX))
        .unwrap_or(0);
    entry_size_for_rent(budget, entry, xdr_size).unwrap_or(xdr_size)
}

/// State of a Soroban entry after execution.
pub enum FinalEntry {
    /// The entry still exists; `live_until` is the TTL tracked by the host,
    /// if any.
    Live {
        entry: Box<LedgerEntry>,
        live_until: Option<u32>,
    },
    /// The entry was deleted.
    Removed,
}

/// Collects the final state of the Soroban entries from host storage
/// (as returned by `Host::get_stored_entries`).
pub fn final_entries_from_storage(
    entries: &[(Rc<LedgerKey>, Option<EntryWithLiveUntil>)],
) -> BTreeMap<LedgerKey, FinalEntry> {
    let mut out = BTreeMap::new();
    for (key, value) in entries {
        if !matches!(
            key.as_ref(),
            LedgerKey::ContractData(_) | LedgerKey::ContractCode(_)
        ) {
            continue;
        }
        let state = match value {
            Some((entry, live_until)) => FinalEntry::Live {
                entry: Box::new(entry.as_ref().clone()),
                live_until: *live_until,
            },
            None => FinalEntry::Removed,
        };
        out.insert(key.as_ref().clone(), state);
    }
    out
}

/// Computes the rent-relevant changes between the pre-execution entries and
/// the post-execution state, using the host's `extract_rent_changes`.
///
/// TTLs of pre-existing entries come from the `Ttl` entries in `initial`; an
/// entry without a known TTL is treated as not extended.
pub fn rent_changes(
    initial: &HashMap<LedgerKey, LedgerEntry>,
    finals: &BTreeMap<LedgerKey, FinalEntry>,
    budget: &Budget,
) -> Vec<LedgerEntryRentChange> {
    let mut changes = Vec::new();
    for (key, final_state) in finals {
        let (durability, entry_type) = match key {
            LedgerKey::ContractData(cd) => (cd.durability, LedgerEntryType::ContractData),
            LedgerKey::ContractCode(_) => (
                ContractDataDurability::Persistent,
                LedgerEntryType::ContractCode,
            ),
            _ => continue,
        };
        let Some(hash) = key_hash(key) else { continue };
        let old_entry = initial.get(key);
        let old_live_until = ttl_key(&hash)
            .and_then(|k| initial.get(&k))
            .and_then(live_until_from_entry);
        let old_size = old_entry.map_or(0, |e| rent_size(budget, e));

        let (encoded_new_value, new_size, new_live_until) = match final_state {
            FinalEntry::Live { entry, live_until } => {
                let encoded = entry.to_xdr(Limits::none()).ok();
                (
                    encoded,
                    rent_size(budget, entry),
                    live_until.or(old_live_until),
                )
            }
            FinalEntry::Removed => (None, 0, None),
        };

        let ttl_change = match (old_entry, old_live_until, new_live_until) {
            // Entry existed: compare against its known TTL (or assume it was
            // not extended when the TTL is unknown).
            (Some(_), old, Some(new)) => {
                let old = old.unwrap_or(new);
                Some(LedgerEntryLiveUntilChange {
                    key_hash: hash,
                    durability,
                    entry_type,
                    old_live_until_ledger: old,
                    new_live_until_ledger: new.max(old),
                })
            }
            // Newly created entry.
            (None, _, Some(new)) => Some(LedgerEntryLiveUntilChange {
                key_hash: hash,
                durability,
                entry_type,
                old_live_until_ledger: 0,
                new_live_until_ledger: new,
            }),
            _ => None,
        };

        changes.push(LedgerEntryChange {
            read_only: false,
            encoded_key: key.to_xdr(Limits::none()).unwrap_or_default(),
            old_entry_size_bytes_for_rent: old_size,
            encoded_new_value,
            new_entry_size_bytes_for_rent: new_size,
            ttl_change,
        });
    }
    extract_rent_changes(&changes)
}

/// Computes the full resource fee report for a transaction.
///
/// Returns `None` when the envelope carries no `SorobanTransactionData`.
pub fn compute_resource_fee_report(
    envelope: &TransactionEnvelope,
    config: &ResourceFeeConfig,
    rent_changes: &[LedgerEntryRentChange],
    contract_events_size_bytes: u32,
    ledger_sequence: u32,
) -> Option<ResourceFeeReport> {
    let data = soroban_data(envelope)?;
    let tx_size = transaction_size_bytes(envelope);
    let fee_config = FeeConfiguration::from(&config.fee_configuration);
    let rent_config = RentFeeConfiguration::from(&config.rent_fee_configuration);

    // Non-refundable part: declared resources, no events.
    let declared = declared_resources(data, tx_size, 0);
    let (non_refundable, _) = compute_transaction_resource_fee(&declared, &fee_config);

    // Refundable part: actual events + actual rent.
    let events_only = TransactionResources {
        instructions: 0,
        disk_read_entries: 0,
        write_entries: 0,
        disk_read_bytes: 0,
        write_bytes: 0,
        contract_events_size_bytes,
        transaction_size_bytes: 0,
    };
    let (_, events_fee) = compute_transaction_resource_fee(&events_only, &fee_config);
    let rent_fee = compute_rent_fee(rent_changes, &rent_config, ledger_sequence);
    let refundable_total = events_fee.saturating_add(rent_fee);
    let required = non_refundable.saturating_add(refundable_total);
    let declared_fee = data.resource_fee;

    Some(ResourceFeeReport {
        non_refundable,
        refundable: RefundableFee {
            rent: rent_fee,
            events: events_fee,
            total: refundable_total,
        },
        required,
        declared: declared_fee,
        sufficient: declared_fee >= required,
        resources: FeeResources {
            instructions: declared.instructions,
            disk_read_entries: declared.disk_read_entries,
            write_entries: declared.write_entries,
            disk_read_bytes: declared.disk_read_bytes,
            write_bytes: declared.write_bytes,
            transaction_size_bytes: declared.transaction_size_bytes,
            contract_events_size_bytes,
            rent_changes: rent_changes.len(),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_env_host::xdr::{
        ContractDataEntry, ContractId, ExtensionPoint, Hash, LedgerEntryExt, LedgerFootprint,
        LedgerKeyContractData, Memo, MuxedAccount, Preconditions, ScAddress, ScVal, SequenceNumber,
        SorobanResources, Transaction, TransactionV1Envelope, TtlEntry, Uint256,
    };

    fn fee_config() -> ResourceFeeConfig {
        ResourceFeeConfig {
            fee_configuration: FeeConfigurationJson {
                fee_per_instruction_increment: 25,
                fee_per_disk_read_entry: 6_250,
                fee_per_write_entry: 10_000,
                fee_per_disk_read_1kb: 1_786,
                fee_per_write_1kb: 3_500,
                fee_per_historical_1kb: 16_235,
                fee_per_contract_event_1kb: 10_000,
                fee_per_transaction_size_1kb: 1_624,
            },
            rent_fee_configuration: RentFeeConfigurationJson {
                fee_per_write_1kb: 3_500,
                fee_per_rent_1kb: 11_800,
                fee_per_write_entry: 10_000,
                persistent_rent_rate_denominator: 1_215,
                temporary_rent_rate_denominator: 2_430,
            },
            ledger_sequence: Some(1_000),
        }
    }

    fn data_key() -> LedgerKey {
        LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([7; 32]))),
            key: ScVal::Symbol("counter".try_into().unwrap()),
            durability: ContractDataDurability::Persistent,
        })
    }

    fn data_entry(val: u32) -> LedgerEntry {
        LedgerEntry {
            last_modified_ledger_seq: 1,
            data: LedgerEntryData::ContractData(ContractDataEntry {
                ext: ExtensionPoint::V0,
                contract: ScAddress::Contract(ContractId(Hash([7; 32]))),
                key: ScVal::Symbol("counter".try_into().unwrap()),
                durability: ContractDataDurability::Persistent,
                val: ScVal::U32(val),
            }),
            ext: LedgerEntryExt::V0,
        }
    }

    fn envelope_with_resource_fee(resource_fee: i64) -> TransactionEnvelope {
        let data = SorobanTransactionData {
            ext: SorobanTransactionDataExt::V0,
            resources: SorobanResources {
                footprint: LedgerFootprint {
                    read_only: vec![].try_into().unwrap(),
                    read_write: vec![data_key()].try_into().unwrap(),
                },
                instructions: 1_000_000,
                disk_read_bytes: 0,
                write_bytes: 200,
            },
            resource_fee,
        };
        TransactionEnvelope::Tx(TransactionV1Envelope {
            tx: Transaction {
                source_account: MuxedAccount::Ed25519(Uint256([1; 32])),
                fee: 1_000_000,
                seq_num: SequenceNumber(1),
                cond: Preconditions::None,
                memo: Memo::None,
                operations: vec![].try_into().unwrap(),
                ext: TransactionExt::V1(data),
            },
            signatures: vec![].try_into().unwrap(),
        })
    }

    /// One persistent entry extended from ledger 1_100 to 1_000 + 100_000.
    fn sample_rent_changes() -> Vec<LedgerEntryRentChange> {
        let key = data_key();
        let hash = key_hash(&key).unwrap();
        let mut initial = HashMap::new();
        initial.insert(key.clone(), data_entry(1));
        initial.insert(
            ttl_key(&hash).unwrap(),
            LedgerEntry {
                last_modified_ledger_seq: 1,
                data: LedgerEntryData::Ttl(TtlEntry {
                    key_hash: Hash(hash.clone().try_into().unwrap()),
                    live_until_ledger_seq: 1_100,
                }),
                ext: LedgerEntryExt::V0,
            },
        );
        let mut finals = BTreeMap::new();
        finals.insert(
            key,
            FinalEntry::Live {
                entry: Box::new(data_entry(2)),
                live_until: Some(101_000),
            },
        );
        rent_changes(&initial, &finals, &Budget::default())
    }

    #[test]
    fn rent_changes_detect_ttl_extension() {
        let changes = sample_rent_changes();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].old_live_until_ledger, 1_100);
        assert_eq!(changes[0].new_live_until_ledger, 101_000);
        assert!(changes[0].is_persistent);
    }

    #[test]
    fn unchanged_entry_produces_no_rent_change() {
        let key = data_key();
        let mut initial = HashMap::new();
        initial.insert(key.clone(), data_entry(1));
        let mut finals = BTreeMap::new();
        finals.insert(
            key,
            FinalEntry::Live {
                entry: Box::new(data_entry(1)),
                live_until: None,
            },
        );
        assert!(rent_changes(&initial, &finals, &Budget::default()).is_empty());
    }

    #[test]
    fn breakdown_matches_host_fee_functions() {
        let cfg = fee_config();
        let changes = sample_rent_changes();
        let env = envelope_with_resource_fee(0);
        let report = compute_resource_fee_report(&env, &cfg, &changes, 300, 1_000).unwrap();

        let tx_size = env.to_xdr(Limits::none()).unwrap().len() as u32;
        let data = soroban_data(&env).unwrap();
        let (expected_nr, _) = compute_transaction_resource_fee(
            &declared_resources(data, tx_size, 0),
            &FeeConfiguration::from(&cfg.fee_configuration),
        );
        let expected_rent = compute_rent_fee(
            &changes,
            &RentFeeConfiguration::from(&cfg.rent_fee_configuration),
            1_000,
        );

        assert_eq!(report.non_refundable, expected_nr);
        assert_eq!(report.refundable.rent, expected_rent);
        assert!(report.refundable.rent > 0);
        // Events are charged pro rata per byte: ceil(300 * 10_000 / 1024).
        assert_eq!(report.refundable.events, 2_930);
        assert_eq!(
            report.required,
            expected_nr + expected_rent + report.refundable.events
        );
        assert_eq!(report.resources.write_entries, 1);
        assert_eq!(report.resources.disk_read_entries, 0);
    }

    /// Fixture whose declared `resourceFee` is exactly one stroop short of
    /// what the network would charge: must be reported as
    /// `insufficient_refundable_fee`.
    #[test]
    fn declared_fee_one_stroop_short_is_insufficient() {
        let cfg = fee_config();
        let changes = sample_rent_changes();

        // First pass: learn the required fee. The envelope size does not
        // depend on the resource_fee value (fixed-size i64), so the required
        // amount is the same for every declared value.
        let probe =
            compute_resource_fee_report(&envelope_with_resource_fee(0), &cfg, &changes, 300, 1_000)
                .unwrap();
        let required = probe.required;

        let short = compute_resource_fee_report(
            &envelope_with_resource_fee(required - 1),
            &cfg,
            &changes,
            300,
            1_000,
        )
        .unwrap();
        assert_eq!(short.required, required);
        assert_eq!(short.declared, required - 1);
        assert!(!short.sufficient);
        let msg = short.failure_message().unwrap();
        assert!(msg.contains(ERR_INSUFFICIENT_REFUNDABLE_FEE), "{msg}");
        assert!(msg.contains("short by 1 stroops"), "{msg}");

        let exact = compute_resource_fee_report(
            &envelope_with_resource_fee(required),
            &cfg,
            &changes,
            300,
            1_000,
        )
        .unwrap();
        assert!(exact.sufficient);
        assert!(exact.failure_message().is_none());
    }

    #[test]
    fn declared_below_non_refundable_reports_soroban_invalid() {
        let cfg = fee_config();
        let report =
            compute_resource_fee_report(&envelope_with_resource_fee(1), &cfg, &[], 0, 1_000)
                .unwrap();
        assert!(!report.sufficient);
        assert!(report
            .failure_message()
            .unwrap()
            .contains("txSOROBAN_INVALID"));
    }

    #[test]
    fn fee_bump_is_charged_for_the_inner_transaction() {
        use soroban_env_host::xdr::{
            FeeBumpTransaction, FeeBumpTransactionEnvelope, FeeBumpTransactionExt, MuxedAccount,
            Uint256, VecM,
        };
        let inner = envelope_with_resource_fee(1_000_000);
        let TransactionEnvelope::Tx(v1) = &inner else {
            unreachable!()
        };
        let bump = TransactionEnvelope::TxFeeBump(FeeBumpTransactionEnvelope {
            tx: FeeBumpTransaction {
                fee_source: MuxedAccount::Ed25519(Uint256([9u8; 32])),
                fee: 2_000_000,
                inner_tx: FeeBumpTransactionInnerTx::Tx(v1.clone()),
                ext: FeeBumpTransactionExt::V0,
            },
            signatures: VecM::default(),
        });
        assert_eq!(
            compute_resource_fee_report(&bump, &fee_config(), &[], 0, 1),
            compute_resource_fee_report(&inner, &fee_config(), &[], 0, 1)
        );
    }

    #[test]
    fn classic_envelope_has_no_report() {
        let mut env = envelope_with_resource_fee(0);
        if let TransactionEnvelope::Tx(v1) = &mut env {
            v1.tx.ext = TransactionExt::V0;
        }
        assert!(compute_resource_fee_report(&env, &fee_config(), &[], 0, 1).is_none());
    }

    #[test]
    fn fee_config_deserializes_from_json() {
        let json = r#"{
            "fee_configuration": {
                "fee_per_instruction_increment": 25, "fee_per_disk_read_entry": 1,
                "fee_per_write_entry": 2, "fee_per_disk_read_1kb": 3, "fee_per_write_1kb": 4,
                "fee_per_historical_1kb": 5, "fee_per_contract_event_1kb": 6,
                "fee_per_transaction_size_1kb": 7
            },
            "rent_fee_configuration": {
                "fee_per_write_1kb": 4, "fee_per_rent_1kb": 8, "fee_per_write_entry": 2,
                "persistent_rent_rate_denominator": 9, "temporary_rent_rate_denominator": 10
            }
        }"#;
        let cfg: ResourceFeeConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.fee_configuration.fee_per_transaction_size_1kb, 7);
        assert_eq!(cfg.rent_fee_configuration.fee_per_rent_1kb, 8);
        assert!(cfg.ledger_sequence.is_none());
    }
}
