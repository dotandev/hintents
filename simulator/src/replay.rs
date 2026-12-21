// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! Inputs a faithful transaction replay needs from the envelope itself.
//!
//! stellar-core hands the host more than the host function: the transaction's
//! source account (for `SourceAccount` authorization credentials), its
//! authorization entries, the declared footprint with per-key access types, and
//! the network id that every address-credential signature is bound to. Without
//! them a successful on-chain call replays as `Error(Auth, InvalidAction)` at
//! its first `require_auth`.

use sha2::{Digest, Sha256};
use crate::soroban_env_host::storage::AccessType;
use crate::soroban_env_host::xdr::{
    AccountId, FeeBumpTransactionInnerTx, LedgerKey, MuxedAccount, PublicKey,
    SorobanResources, SorobanTransactionData, TransactionEnvelope, TransactionExt, Uint256,
};

/// Network id the host binds authorization signatures to: SHA-256 of the
/// network passphrase.
#[must_use]
pub fn network_id(passphrase: &str) -> [u8; 32] {
    Sha256::digest(passphrase.as_bytes()).into()
}

fn muxed_to_account_id(account: &MuxedAccount) -> AccountId {
    let key = match account {
        MuxedAccount::Ed25519(key) => key.clone(),
        MuxedAccount::MuxedEd25519(muxed) => muxed.ed25519.clone(),
    };
    AccountId(PublicKey::PublicKeyTypeEd25519(key))
}

/// The account a transaction runs as. For a fee bump this is the inner
/// transaction's source, not the fee payer: authorization is evaluated against
/// the inner transaction.
#[must_use]
pub fn transaction_source_account(envelope: &TransactionEnvelope) -> AccountId {
    match envelope {
        TransactionEnvelope::TxV0(v0) => AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(
            v0.tx.source_account_ed25519.0,
        ))),
        TransactionEnvelope::Tx(v1) => muxed_to_account_id(&v1.tx.source_account),
        TransactionEnvelope::TxFeeBump(bump) => match &bump.tx.inner_tx {
            FeeBumpTransactionInnerTx::Tx(inner) => muxed_to_account_id(&inner.tx.source_account),
        },
    }
}

/// The source account an operation runs as: its own, or the transaction's.
#[must_use]
pub fn operation_source_account(
    op_source: Option<&MuxedAccount>,
    tx_source: &AccountId,
) -> AccountId {
    op_source.map_or_else(|| tx_source.clone(), muxed_to_account_id)
}

fn soroban_data(envelope: &TransactionEnvelope) -> Option<&SorobanTransactionData> {
    let ext = match envelope {
        TransactionEnvelope::TxV0(_) => return None,
        TransactionEnvelope::Tx(v1) => &v1.tx.ext,
        TransactionEnvelope::TxFeeBump(bump) => match &bump.tx.inner_tx {
            FeeBumpTransactionInnerTx::Tx(inner) => &inner.tx.ext,
        },
    };
    match ext {
        TransactionExt::V1(data) => Some(data),
        TransactionExt::V0 => None,
    }
}

/// The transaction's declared Soroban resources, if it is a Soroban transaction.
#[must_use]
pub fn soroban_resources(envelope: &TransactionEnvelope) -> Option<&SorobanResources> {
    soroban_data(envelope).map(|data| &data.resources)
}

/// The footprint the transaction declared, read-only keys first. Empty for a
/// classic transaction.
#[must_use]
pub fn declared_footprint(envelope: &TransactionEnvelope) -> Vec<(LedgerKey, AccessType)> {
    let Some(data) = soroban_data(envelope) else {
        return Vec::new();
    };
    let footprint = &data.resources.footprint;
    footprint
        .read_only
        .iter()
        .map(|k| (k.clone(), AccessType::ReadOnly))
        .chain(
            footprint
                .read_write
                .iter()
                .map(|k| (k.clone(), AccessType::ReadWrite)),
        )
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::soroban_env_host::xdr::{
        LedgerFootprint, LedgerKeyAccount, Memo, MuxedAccountMed25519, Preconditions,
        SequenceNumber, SorobanResources, SorobanTransactionDataExt, Transaction,
        TransactionV1Envelope, VecM,
    };

    fn account_key(byte: u8) -> LedgerKey {
        LedgerKey::Account(LedgerKeyAccount {
            account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([byte; 32]))),
        })
    }

    fn envelope(source: MuxedAccount, ext: TransactionExt) -> TransactionEnvelope {
        TransactionEnvelope::Tx(TransactionV1Envelope {
            tx: Transaction {
                source_account: source,
                fee: 100,
                seq_num: SequenceNumber(1),
                cond: Preconditions::None,
                memo: Memo::None,
                operations: VecM::default(),
                ext,
            },
            signatures: VecM::default(),
        })
    }

    #[test]
    fn network_id_matches_testnet() {
        assert_eq!(
            hex::encode(network_id("Test SDF Network ; September 2015")),
            "cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd472"
        );
    }

    #[test]
    fn muxed_source_resolves_to_underlying_account() {
        let env = envelope(
            MuxedAccount::MuxedEd25519(MuxedAccountMed25519 {
                id: 7,
                ed25519: Uint256([9; 32]),
            }),
            TransactionExt::V0,
        );
        assert_eq!(
            transaction_source_account(&env),
            AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([9; 32])))
        );
        assert!(declared_footprint(&env).is_empty());
    }

    #[test]
    fn footprint_keeps_declared_access_types() {
        let data = SorobanTransactionData {
            ext: SorobanTransactionDataExt::V0,
            resources: SorobanResources {
                footprint: LedgerFootprint {
                    read_only: vec![account_key(1)].try_into().unwrap(),
                    read_write: vec![account_key(2)].try_into().unwrap(),
                },
                instructions: 0,
                disk_read_bytes: 0,
                write_bytes: 0,
            },
            resource_fee: 0,
        };
        let env = envelope(
            MuxedAccount::Ed25519(Uint256([1; 32])),
            TransactionExt::V1(data),
        );
        assert_eq!(
            declared_footprint(&env),
            vec![
                (account_key(1), AccessType::ReadOnly),
                (account_key(2), AccessType::ReadWrite),
            ]
        );
    }
}
