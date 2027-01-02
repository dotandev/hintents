// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! Checks the token movements a replay emitted against the balances its ledger
//! entries recorded beforehand.
//!
//! Movements come from the SEP-41 / CAP-67 `transfer`, `mint`, `burn` and
//! `clawback` events. A holder is only judged when the replay state contains
//! its starting balance; without one there is nothing to compare against, so
//! the movement is recorded and no anomaly is reported.

use serde::{Deserialize, Serialize, Serializer};
use soroban_env_host::events::HostEvent;
use soroban_env_host::xdr::{
    AccountId, AlphaNum12, AlphaNum4, AssetCode12, AssetCode4, ContractDataEntry,
    ContractEventBody, ContractEventType, ContractExecutable, ContractId, LedgerEntryData,
    PublicKey, ScAddress, ScMap, ScVal, TrustLineAsset, Uint256,
};
use std::collections::HashMap;

/// AnomalyType represents the mathematical or logic violations detected
/// by the AssetTracker during simulation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum AnomalyType {
    /// Token was created out of thin air (without explicit mint authorization)
    UnauthorizedMint,
    /// Token balance decreased without a valid transfer or burn event
    BalanceLeak,
    /// Double-spending detected (spend exceeds tracked balance)
    DoubleSpend,
}

/// AssetAnomaly represents a Move-level safety violation detected in Rust code.
#[derive(Debug, Clone, Serialize)]
pub struct AssetAnomaly {
    pub anomaly_type: AnomalyType,
    /// Strkey (`C...`) of the token contract.
    pub contract_id: String,
    /// Written as a decimal string: an i128 does not fit the integer types
    /// JSON consumers decode numbers into.
    #[serde(serialize_with = "as_decimal_string")]
    pub amount: i128,
    pub message: String,
}

fn as_decimal_string<S: Serializer>(amount: &i128, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(amount)
}

/// A balance change announced by a token event.
#[derive(Debug, Clone, PartialEq, Eq)]
enum TokenMovement {
    Transfer {
        from: ScAddress,
        to: ScAddress,
        amount: i128,
    },
    Mint {
        to: ScAddress,
        amount: i128,
    },
    Burn {
        from: ScAddress,
        amount: i128,
    },
    Clawback {
        from: ScAddress,
        amount: i128,
    },
}

impl TokenMovement {
    /// Decodes a token event, or returns `None` if it is not one.
    fn decode(topics: &[ScVal], data: &ScVal) -> Option<Self> {
        let (ScVal::Symbol(name), args) = topics.split_first()? else {
            return None;
        };
        let amount = event_amount(data)?;

        match (name.0.as_slice(), args) {
            (b"transfer", [ScVal::Address(from), ScVal::Address(to), ..]) => Some(Self::Transfer {
                from: from.clone(),
                to: to.clone(),
                amount,
            }),
            // Before CAP-67, mint and clawback put the admin ahead of the
            // holder. Contracts built with older SDKs still do.
            (b"mint", [ScVal::Address(_), ScVal::Address(to), ..] | [ScVal::Address(to), ..]) => {
                Some(Self::Mint {
                    to: to.clone(),
                    amount,
                })
            }
            (
                b"clawback",
                [ScVal::Address(_), ScVal::Address(from), ..] | [ScVal::Address(from), ..],
            ) => Some(Self::Clawback {
                from: from.clone(),
                amount,
            }),
            (b"burn", [ScVal::Address(from), ..]) => Some(Self::Burn {
                from: from.clone(),
                amount,
            }),
            _ => None,
        }
    }
}

/// Reads an event amount: a bare i128, or a map carrying it under `amount`
/// (CAP-67 uses the map to add the destination's muxed id).
fn event_amount(data: &ScVal) -> Option<i128> {
    amount_value(data).filter(|amount| *amount >= 0)
}

/// Reads an i128 stored either bare or in the `amount` field of a map.
fn amount_value(value: &ScVal) -> Option<i128> {
    match value {
        ScVal::I128(parts) => Some((i128::from(parts.hi) << 64) | i128::from(parts.lo)),
        ScVal::Map(Some(map)) => match map_field(map, "amount")? {
            amount @ ScVal::I128(_) => amount_value(amount),
            _ => None,
        },
        _ => None,
    }
}

fn map_field<'a>(map: &'a ScMap, name: &str) -> Option<&'a ScVal> {
    map.iter()
        .find(|entry| is_symbol(&entry.key, name))
        .map(|entry| &entry.val)
}

fn is_symbol(value: &ScVal, name: &str) -> bool {
    matches!(value, ScVal::Symbol(symbol) if symbol.0.as_slice() == name.as_bytes())
}

/// Balances found in the ledger entries a replay starts from.
#[derive(Default)]
struct RecordedBalances {
    /// `Balance(holder)` contract data, by token contract and holder.
    contract_data: HashMap<(ContractId, ScAddress), i128>,
    /// Account and trustline balances, by account and asset.
    classic: HashMap<(AccountId, TrustLineAsset), i128>,
    /// The asset behind each Stellar Asset Contract.
    sac_assets: HashMap<ContractId, TrustLineAsset>,
}

impl RecordedBalances {
    fn from_ledger_entries(entries: &HashMap<String, String>) -> Self {
        let mut recorded = Self::default();
        for encoded in entries.values() {
            match crate::snapshot::decode_ledger_entry(encoded) {
                Ok(entry) => recorded.add(entry.data),
                Err(error) => {
                    tracing::warn!("Asset safety: skipping undecodable ledger entry: {error}");
                }
            }
        }
        recorded
    }

    fn add(&mut self, data: LedgerEntryData) {
        match data {
            LedgerEntryData::Account(account) => {
                self.classic.insert(
                    (account.account_id, TrustLineAsset::Native),
                    i128::from(account.balance),
                );
            }
            LedgerEntryData::Trustline(line) => {
                self.classic
                    .insert((line.account_id, line.asset), i128::from(line.balance));
            }
            LedgerEntryData::ContractData(data) => self.add_contract_data(data),
            _ => {}
        }
    }

    fn add_contract_data(&mut self, data: ContractDataEntry) {
        let ScAddress::Contract(token) = data.contract else {
            return;
        };
        match (&data.key, &data.val) {
            (ScVal::LedgerKeyContractInstance, ScVal::ContractInstance(instance)) => {
                if instance.executable == ContractExecutable::StellarAsset {
                    if let Some(asset) = instance.storage.as_ref().and_then(sac_asset) {
                        self.sac_assets.insert(token, asset);
                    }
                }
            }
            (ScVal::Vec(Some(key)), value) => {
                if let [name, ScVal::Address(holder)] = key.as_slice() {
                    if is_symbol(name, "Balance") {
                        if let Some(amount) = amount_value(value) {
                            self.contract_data.insert((token, holder.clone()), amount);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    /// The balance `holder` started with, or `None` if the replay state does
    /// not say. An asset's issuer is always `None`: it holds no trustline and
    /// can spend without limit.
    fn get(&self, token: &ContractId, holder: &ScAddress) -> Option<i128> {
        if let (Some(asset), ScAddress::Account(account)) = (self.sac_assets.get(token), holder) {
            return self.classic.get(&(account.clone(), asset.clone())).copied();
        }
        self.contract_data
            .get(&(token.clone(), holder.clone()))
            .copied()
    }
}

/// Reads the asset a Stellar Asset Contract wraps from its instance storage.
fn sac_asset(storage: &ScMap) -> Option<TrustLineAsset> {
    let info = storage.iter().find_map(|entry| match &entry.key {
        ScVal::Vec(Some(key)) => match key.as_slice() {
            [name] if is_symbol(name, "AssetInfo") => Some(&entry.val),
            _ => None,
        },
        _ => None,
    })?;
    let ScVal::Vec(Some(info)) = info else {
        return None;
    };

    match info.as_slice() {
        [kind] if is_symbol(kind, "Native") => Some(TrustLineAsset::Native),
        [kind, ScVal::Map(Some(fields))] if is_symbol(kind, "AlphaNum4") => {
            Some(TrustLineAsset::CreditAlphanum4(AlphaNum4 {
                asset_code: AssetCode4(asset_code(fields)?),
                issuer: asset_issuer(fields)?,
            }))
        }
        [kind, ScVal::Map(Some(fields))] if is_symbol(kind, "AlphaNum12") => {
            Some(TrustLineAsset::CreditAlphanum12(AlphaNum12 {
                asset_code: AssetCode12(asset_code(fields)?),
                issuer: asset_issuer(fields)?,
            }))
        }
        _ => None,
    }
}

/// Reads an asset code, zero-padded to the width classic assets use.
fn asset_code<const N: usize>(fields: &ScMap) -> Option<[u8; N]> {
    let ScVal::String(code) = map_field(fields, "asset_code")? else {
        return None;
    };
    let mut padded = [0u8; N];
    padded
        .get_mut(..code.0.len())?
        .copy_from_slice(code.0.as_slice());
    Some(padded)
}

fn asset_issuer(fields: &ScMap) -> Option<AccountId> {
    let ScVal::Bytes(issuer) = map_field(fields, "issuer")? else {
        return None;
    };
    let key: [u8; 32] = issuer.0.as_slice().try_into().ok()?;
    Some(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(key))))
}

/// What is known about one holder's balance of one token.
struct TrackedBalance {
    /// Balance before the transaction, when the ledger entries record it.
    opening: Option<i128>,
    /// Net change from the movements seen so far.
    net: i128,
}

impl TrackedBalance {
    fn available(&self) -> Option<i128> {
        self.opening.map(|opening| opening.saturating_add(self.net))
    }
}

/// AssetTracker simulates Move's "resource safety" linear types by intercepting
/// and balancing token flows mathematically.
pub struct AssetTracker {
    enabled: bool,
    recorded: RecordedBalances,
    balances: HashMap<(ContractId, ScAddress), TrackedBalance>,
    anomalies: Vec<AssetAnomaly>,
}

impl AssetTracker {
    /// Creates a tracker whose starting balances come from `ledger_entries`,
    /// the base64 XDR entries the replay was loaded with.
    pub fn new(enabled: bool, ledger_entries: Option<&HashMap<String, String>>) -> Self {
        let recorded = match ledger_entries {
            Some(entries) if enabled => RecordedBalances::from_ledger_entries(entries),
            _ => RecordedBalances::default(),
        };
        Self {
            enabled,
            recorded,
            balances: HashMap::new(),
            anomalies: Vec::new(),
        }
    }

    /// Applies a host event if it reports a token movement that took effect.
    /// Events from failed calls are skipped because the host rolled them back.
    pub fn record_event(&mut self, event: &HostEvent) {
        if !self.enabled || event.failed_call || event.event.type_ != ContractEventType::Contract {
            return;
        }
        let Some(token) = &event.event.contract_id else {
            return;
        };
        let ContractEventBody::V0(body) = &event.event.body;

        match TokenMovement::decode(&body.topics, &body.data) {
            Some(TokenMovement::Transfer { from, to, amount }) => {
                self.debit(token, &from, amount, "transfer", Some(&to));
                self.credit(token, &to, amount);
            }
            Some(TokenMovement::Mint { to, amount }) => self.credit(token, &to, amount),
            Some(TokenMovement::Burn { from, amount }) => {
                self.debit(token, &from, amount, "burn", None)
            }
            Some(TokenMovement::Clawback { from, amount }) => {
                self.debit(token, &from, amount, "clawback", None);
            }
            None => {}
        }
    }

    /// Returns the anomalies found.
    pub fn finalize(self) -> Vec<AssetAnomaly> {
        self.anomalies
    }

    fn balance_mut(&mut self, token: &ContractId, holder: &ScAddress) -> &mut TrackedBalance {
        let recorded = &self.recorded;
        self.balances
            .entry((token.clone(), holder.clone()))
            .or_insert_with(|| TrackedBalance {
                opening: recorded.get(token, holder),
                net: 0,
            })
    }

    fn credit(&mut self, token: &ContractId, to: &ScAddress, amount: i128) {
        let balance = self.balance_mut(token, to);
        balance.net = balance.net.saturating_add(amount);
    }

    fn debit(
        &mut self,
        token: &ContractId,
        from: &ScAddress,
        amount: i128,
        action: &str,
        to: Option<&ScAddress>,
    ) {
        let balance = self.balance_mut(token, from);
        let available = balance.available();
        balance.net = balance.net.saturating_sub(amount);

        if let Some(available) = available.filter(|available| *available < amount) {
            let destination = to.map(|to| format!(" to {to}")).unwrap_or_default();
            self.anomalies.push(AssetAnomaly {
                anomaly_type: AnomalyType::DoubleSpend,
                contract_id: token.to_string(),
                amount,
                message: format!(
                    "Double spend detected: {action} of {amount} from {from}{destination}, but the balance was only {available}"
                ),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;
    use soroban_env_host::xdr::{
        AccountEntry, AccountEntryExt, ContractDataDurability, ContractEvent, ContractEventV0,
        ExtensionPoint, Hash, Int128Parts, LedgerEntry, LedgerEntryExt, Limits, ScContractInstance,
        ScMapEntry, ScString, ScSymbol, SequenceNumber, Thresholds, TrustLineEntry,
        TrustLineEntryExt, WriteXdr,
    };

    const TOKEN: ContractId = ContractId(Hash([7; 32]));
    const ISSUER: u8 = 9;

    fn account_id(byte: u8) -> AccountId {
        AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([byte; 32])))
    }

    fn account(byte: u8) -> ScAddress {
        ScAddress::Account(account_id(byte))
    }

    fn contract(byte: u8) -> ScAddress {
        ScAddress::Contract(ContractId(Hash([byte; 32])))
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

    fn map_val(fields: Vec<(ScVal, ScVal)>) -> ScVal {
        ScVal::Map(Some(sc_map(fields)))
    }

    fn sc_map(fields: Vec<(ScVal, ScVal)>) -> ScMap {
        let entries: Vec<ScMapEntry> = fields
            .into_iter()
            .map(|(key, val)| ScMapEntry { key, val })
            .collect();
        ScMap(entries.try_into().unwrap())
    }

    fn contract_data(key: ScVal, val: ScVal) -> LedgerEntryData {
        LedgerEntryData::ContractData(ContractDataEntry {
            ext: ExtensionPoint::V0,
            contract: ScAddress::Contract(TOKEN),
            key,
            durability: ContractDataDurability::Persistent,
            val,
        })
    }

    fn balance_entry(holder: ScAddress, val: ScVal) -> LedgerEntryData {
        contract_data(vec_val(vec![sym("Balance"), ScVal::Address(holder)]), val)
    }

    fn sac_instance(asset_info: ScVal) -> LedgerEntryData {
        contract_data(
            ScVal::LedgerKeyContractInstance,
            ScVal::ContractInstance(ScContractInstance {
                executable: ContractExecutable::StellarAsset,
                storage: Some(sc_map(vec![(vec_val(vec![sym("AssetInfo")]), asset_info)])),
            }),
        )
    }

    fn native_sac() -> LedgerEntryData {
        sac_instance(vec_val(vec![sym("Native")]))
    }

    fn credit_sac(kind: &str, code: &str) -> LedgerEntryData {
        sac_instance(vec_val(vec![
            sym(kind),
            map_val(vec![
                (sym("asset_code"), string(code)),
                (
                    sym("issuer"),
                    ScVal::Bytes(vec![ISSUER; 32].try_into().unwrap()),
                ),
            ]),
        ]))
    }

    fn account_entry(byte: u8, balance: i64) -> LedgerEntryData {
        LedgerEntryData::Account(AccountEntry {
            account_id: account_id(byte),
            balance,
            seq_num: SequenceNumber(1),
            num_sub_entries: 0,
            inflation_dest: None,
            flags: 0,
            home_domain: Default::default(),
            thresholds: Thresholds([1, 0, 0, 0]),
            signers: Default::default(),
            ext: AccountEntryExt::V0,
        })
    }

    fn trustline(byte: u8, asset: TrustLineAsset, balance: i64) -> LedgerEntryData {
        LedgerEntryData::Trustline(TrustLineEntry {
            account_id: account_id(byte),
            asset,
            balance,
            limit: i64::MAX,
            flags: 1,
            ext: TrustLineEntryExt::V0,
        })
    }

    fn usdc() -> TrustLineAsset {
        TrustLineAsset::CreditAlphanum4(AlphaNum4 {
            asset_code: AssetCode4(*b"USDC"),
            issuer: account_id(ISSUER),
        })
    }

    fn event(topics: Vec<ScVal>, data: ScVal) -> HostEvent {
        HostEvent {
            event: ContractEvent {
                ext: ExtensionPoint::V0,
                contract_id: Some(TOKEN),
                type_: ContractEventType::Contract,
                body: ContractEventBody::V0(ContractEventV0 {
                    topics: topics.try_into().unwrap(),
                    data,
                }),
            },
            failed_call: false,
        }
    }

    fn transfer(from: ScAddress, to: ScAddress, amount: i128) -> HostEvent {
        event(
            vec![
                sym("transfer"),
                ScVal::Address(from),
                ScVal::Address(to),
                string("native"),
            ],
            i128_val(amount),
        )
    }

    fn encode(state: Vec<LedgerEntryData>) -> HashMap<String, String> {
        state
            .into_iter()
            .enumerate()
            .map(|(index, data)| {
                let entry = LedgerEntry {
                    last_modified_ledger_seq: 1,
                    data,
                    ext: LedgerEntryExt::V0,
                };
                let xdr = entry.to_xdr(Limits::none()).unwrap();
                (
                    index.to_string(),
                    base64::engine::general_purpose::STANDARD.encode(xdr),
                )
            })
            .collect()
    }

    fn anomalies(state: Vec<LedgerEntryData>, events: &[HostEvent]) -> Vec<AssetAnomaly> {
        let mut tracker = AssetTracker::new(true, Some(&encode(state)));
        for event in events {
            tracker.record_event(event);
        }
        tracker.finalize()
    }

    #[test]
    fn sac_transfer_within_the_account_balance_is_clean() {
        let state = vec![native_sac(), account_entry(1, 500)];
        assert!(anomalies(state, &[transfer(account(1), account(2), 500)]).is_empty());
    }

    #[test]
    fn sac_transfer_over_the_account_balance_is_reported() {
        let state = vec![native_sac(), account_entry(1, 500)];
        let found = anomalies(state, &[transfer(account(1), account(2), 501)]);

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].anomaly_type, AnomalyType::DoubleSpend);
        assert_eq!(found[0].contract_id, TOKEN.to_string());
        assert!(found[0].contract_id.starts_with('C'));
        assert_eq!(found[0].amount, 501);
        assert_eq!(
            found[0].message,
            format!(
                "Double spend detected: transfer of 501 from {} to {}, but the balance was only 500",
                account(1),
                account(2)
            )
        );
        assert!(account(1).to_string().starts_with('G'));
    }

    #[test]
    fn issued_asset_is_checked_against_its_own_trustline() {
        let other = TrustLineAsset::CreditAlphanum4(AlphaNum4 {
            asset_code: AssetCode4(*b"EURC"),
            issuer: account_id(ISSUER),
        });
        let state = || {
            vec![
                credit_sac("AlphaNum4", "USDC"),
                account_entry(1, 1_000_000),
                trustline(1, usdc(), 40),
                trustline(1, other.clone(), 1_000_000),
            ]
        };
        assert!(anomalies(state(), &[transfer(account(1), account(2), 40)]).is_empty());
        assert_eq!(
            anomalies(state(), &[transfer(account(1), account(2), 41)]).len(),
            1
        );
    }

    #[test]
    fn long_asset_code_is_checked_against_its_trustline() {
        let asset = TrustLineAsset::CreditAlphanum12(AlphaNum12 {
            asset_code: AssetCode12(*b"LONGCODE\0\0\0\0"),
            issuer: account_id(ISSUER),
        });
        for stored_code in ["LONGCODE", "LONGCODE\0\0\0\0"] {
            let state = vec![
                credit_sac("AlphaNum12", stored_code),
                trustline(1, asset.clone(), 40),
            ];
            assert_eq!(
                anomalies(state, &[transfer(account(1), account(2), 41)]).len(),
                1
            );
        }
    }

    #[test]
    fn issuer_is_not_judged() {
        let state = vec![credit_sac("AlphaNum4", "USDC"), account_entry(ISSUER, 1)];
        let events = [transfer(account(ISSUER), account(ISSUER), 1_000)];
        assert!(anomalies(state, &events).is_empty());
    }

    #[test]
    fn balance_contract_data_is_read_as_i128_or_map() {
        let sac_value = map_val(vec![
            (sym("amount"), i128_val(30)),
            (sym("authorized"), ScVal::Bool(true)),
            (sym("clawback"), ScVal::Bool(false)),
        ]);
        for value in [i128_val(30), sac_value] {
            let state = || vec![balance_entry(contract(3), value.clone())];
            assert!(anomalies(state(), &[transfer(contract(3), account(2), 30)]).is_empty());
            assert_eq!(
                anomalies(state(), &[transfer(contract(3), account(2), 31)]).len(),
                1
            );
        }
    }

    #[test]
    fn unknown_starting_balance_is_not_judged() {
        // Neither a missing entry nor an earlier credit makes it known.
        let events = [
            transfer(account(1), account(2), 100),
            transfer(account(2), account(3), 1_000),
        ];
        assert!(anomalies(vec![], &events).is_empty());
        // An XLM balance says nothing about a token that is not a known SAC.
        assert!(anomalies(vec![account_entry(1, 5)], &events).is_empty());
    }

    #[test]
    fn earlier_movements_count_towards_the_balance() {
        let state = || {
            vec![
                balance_entry(contract(1), i128_val(100)),
                balance_entry(contract(2), i128_val(0)),
            ]
        };
        // Received tokens can be passed on.
        let forwarded = [
            transfer(contract(1), contract(2), 100),
            transfer(contract(2), contract(3), 100),
        ];
        assert!(anomalies(state(), &forwarded).is_empty());

        // The same tokens cannot be spent twice.
        let spent_twice = [
            transfer(contract(1), contract(2), 100),
            transfer(contract(1), contract(3), 100),
        ];
        let found = anomalies(state(), &spent_twice);
        assert_eq!(found.len(), 1);
        assert!(found[0].message.ends_with("the balance was only 0"));
    }

    #[test]
    fn balances_are_kept_per_token() {
        let state = vec![balance_entry(contract(1), i128_val(10))];
        let mut other_token = transfer(contract(1), contract(2), 1_000);
        other_token.event.contract_id = Some(ContractId(Hash([8; 32])));
        assert!(anomalies(state, &[other_token]).is_empty());
    }

    #[test]
    fn mint_burn_and_clawback_move_the_holder_balance() {
        let holder = || ScVal::Address(contract(1));
        let admin = || ScVal::Address(account(ISSUER));
        let state = || vec![balance_entry(contract(1), i128_val(10))];

        for mint_topics in [
            vec![sym("mint"), holder(), string("USDC:G")],
            vec![sym("mint"), holder()],
            vec![sym("mint"), admin(), holder()],
        ] {
            let events = [
                event(mint_topics, i128_val(5)),
                event(vec![sym("burn"), holder()], i128_val(15)),
            ];
            assert!(anomalies(state(), &events).is_empty());
        }

        for topics in [
            vec![sym("burn"), holder()],
            vec![sym("clawback"), holder(), string("USDC:G")],
            vec![sym("clawback"), admin(), holder()],
        ] {
            let found = anomalies(state(), &[event(topics, i128_val(11))]);
            assert_eq!(found.len(), 1);
            assert!(found[0].message.contains(&contract(1).to_string()));
        }
    }

    #[test]
    fn muxed_transfer_data_is_decoded() {
        let mut muxed = transfer(contract(1), account(2), 0);
        let ContractEventBody::V0(body) = &mut muxed.event.body;
        body.data = map_val(vec![
            (sym("amount"), i128_val(11)),
            (sym("to_muxed_id"), ScVal::U64(42)),
        ]);
        let state = vec![balance_entry(contract(1), i128_val(10))];
        let found = anomalies(state, &[muxed]);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].amount, 11);
    }

    #[test]
    fn events_that_moved_no_tokens_are_ignored() {
        let state = || vec![balance_entry(contract(1), i128_val(10))];
        let overspend = || transfer(contract(1), contract(2), 1_000);
        assert_eq!(anomalies(state(), &[overspend()]).len(), 1);

        let mut failed = overspend();
        failed.failed_call = true;
        let mut diagnostic = overspend();
        diagnostic.event.type_ = ContractEventType::Diagnostic;
        let addresses = || vec![ScVal::Address(contract(1)), ScVal::Address(contract(2))];
        let named = |name: &str| {
            let mut topics = vec![sym(name)];
            topics.extend(addresses());
            topics
        };
        let events = [
            failed,
            diagnostic,
            event(named("transfer_admin"), i128_val(1_000)),
            event(named("transfer"), ScVal::Void),
            event(named("transfer"), i128_val(-1_000)),
            event(vec![sym("transfer")], i128_val(1_000)),
        ];
        assert!(anomalies(state(), &events).is_empty());
    }

    #[test]
    fn amounts_beyond_64_bits_survive_decoding_and_json() {
        let balance = i128::MAX - 1;
        let state = vec![balance_entry(contract(1), i128_val(balance))];
        let found = anomalies(state, &[transfer(contract(1), contract(2), i128::MAX)]);
        assert_eq!(found.len(), 1);

        let json = serde_json::to_value(&found[0]).unwrap();
        assert_eq!(json["amount"], i128::MAX.to_string());
        assert_eq!(json["anomaly_type"], "DoubleSpend");
    }

    #[test]
    fn disabled_tracker_reports_nothing() {
        let entries = encode(vec![balance_entry(contract(1), i128_val(10))]);
        let mut tracker = AssetTracker::new(false, Some(&entries));
        tracker.record_event(&transfer(contract(1), contract(2), 1_000));
        assert!(tracker.finalize().is_empty());
    }
}
