// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

// Warm-up contract. The image builds this once per build slot so that
// request builds only recompile the user's crate, never soroban-sdk.
#![no_std]
use soroban_sdk::{contract, contractimpl, symbol_short, vec, Env, Symbol, Vec};

#[contract]
pub struct HelloContract;

#[contractimpl]
impl HelloContract {
    pub fn hello(env: Env, to: Symbol) -> Vec<Symbol> {
        vec![&env, symbol_short!("Hello"), to]
    }
}
