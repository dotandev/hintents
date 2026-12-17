// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import type { RunResponse } from './api';

// Starter contracts. Every run starts from empty storage at ledger 1000,
// without signatures, and only instance storage can take new keys (see
// playground-api/README.md, "How a run works"). The templates are written
// for those rules.

export const ALICE = 'GBWYZUYBRFA7FBPEZKP2ADBPR6QPECHI7TFUZEBNZSLRF2E2RHAIAJDM';
export const BOB = 'GCXWOFYMCCVN3CE22AEME6PZGTS4EDJF5NU73RL3C6REYSKJO65GNZ4P';

export interface Template {
  id: string;
  name: string;
  summary: string;
  code: string;
  fn: string;
  args: Record<string, string>;
  /** A static, hand-written illustration of what a run returns. Never shown as a real result. */
  example: RunResponse;
}

const HELLO = `#![no_std]
use soroban_sdk::{contract, contractimpl, log, symbol_short, vec, Env, Symbol, Vec};

#[contract]
pub struct HelloContract;

#[contractimpl]
impl HelloContract {
    /// Returns ["Hello", to] and writes a debug log line.
    pub fn hello(env: Env, to: Symbol) -> Vec<Symbol> {
        log!(&env, "saying hello to {}", to);
        vec![&env, symbol_short!("Hello"), to]
    }
}
`;

const TOKEN = `#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TokenError {
    InsufficientBalance = 1,
    InvalidAmount = 2,
}

#[contracttype]
pub enum DataKey {
    Balance(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transfer {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

const STARTING_BALANCE: i128 = 100;

#[contract]
pub struct Token;

#[contractimpl]
impl Token {
    /// Every run starts from empty storage, so the sender is funded with
    /// 100 first. Transfer more than 100 to see InsufficientBalance.
    /// (Auth is left out here; see the require_auth template.)
    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) -> Result<i128, TokenError> {
        if amount <= 0 {
            return Err(TokenError::InvalidAmount);
        }
        let store = env.storage().instance();
        store.set(&DataKey::Balance(from.clone()), &STARTING_BALANCE);

        let from_balance: i128 = store.get(&DataKey::Balance(from.clone())).unwrap_or(0);
        if from_balance < amount {
            return Err(TokenError::InsufficientBalance);
        }
        let to_balance: i128 = store.get(&DataKey::Balance(to.clone())).unwrap_or(0);

        store.set(&DataKey::Balance(from.clone()), &(from_balance - amount));
        store.set(&DataKey::Balance(to.clone()), &(to_balance + amount));
        Transfer { from, to, amount }.publish(&env);
        Ok(to_balance + amount)
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage().instance().get(&DataKey::Balance(id)).unwrap_or(0)
    }
}
`;

const AUTH = `#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

#[contracttype]
pub enum DataKey {
    Count(Address),
}

#[contract]
pub struct Counter;

#[contractimpl]
impl Counter {
    /// Requires a signature from \`user\`. The playground runs without
    /// signatures or auth entries, so this fails with Error(Auth, ...):
    /// exactly what a missing signature looks like on chain.
    pub fn increment(env: Env, user: Address) -> u32 {
        user.require_auth();
        let key = DataKey::Count(user);
        let count: u32 = env.storage().instance().get(&key).unwrap_or(0) + 1;
        env.storage().instance().set(&key, &count);
        count
    }

    /// The same counter without an auth check, to compare.
    pub fn peek(env: Env, user: Address) -> u32 {
        env.storage().instance().get(&DataKey::Count(user)).unwrap_or(0)
    }
}
`;

const STORAGE = `#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, Env, Symbol};

const DAY_IN_LEDGERS: u32 = 17_280;
const EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;
const THRESHOLD: u32 = EXTEND_TO - DAY_IN_LEDGERS;

const STATE: Symbol = symbol_short!("STATE");

#[contracttype]
#[derive(Clone)]
pub struct State {
    pub count: u32,
    pub last_ledger: u32,
}

#[contract]
pub struct StorageDemo;

#[contractimpl]
impl StorageDemo {
    /// Counts up \`times\` times in instance storage, then extends the
    /// instance TTL to 30 days. A very large \`times\` runs out of CPU budget.
    pub fn bump(env: Env, times: u32) -> State {
        let storage = env.storage().instance();
        let mut state: State = storage
            .get(&STATE)
            .unwrap_or(State { count: 0, last_ledger: 0 });
        for _ in 0..times {
            state.count += 1;
        }
        state.last_ledger = env.ledger().sequence();
        storage.set(&STATE, &state);
        storage.extend_ttl(THRESHOLD, EXTEND_TO);
        state
    }
}
`;

const exampleTimings = { queueMs: 4, compileMs: 6800, runMs: 140 };
const exampleWasm = (size: number) => ({ size, sha256: 'example' });
const fnEvents = (fn: string, ret: { type: string; display: string }) => [
  { kind: 'diagnostic' as const, topics: [{ type: 'symbol', display: 'fn_call' }, { type: 'bytes', display: 'contract' }, { type: 'symbol', display: fn }], data: { type: 'vec', display: '[…]' }, inSuccessfulCall: true },
  { kind: 'diagnostic' as const, topics: [{ type: 'symbol', display: 'fn_return' }, { type: 'symbol', display: fn }], data: ret, inSuccessfulCall: true },
];

export const TEMPLATES: Template[] = [
  {
    id: 'hello',
    name: 'Hello world',
    summary: 'Return a value and write a log line',
    code: HELLO,
    fn: 'hello',
    args: { to: 'world' },
    example: {
      status: 'success',
      function: 'hello',
      diagnostics: [],
      returnValue: { type: 'vec', display: '[Hello, world]' },
      events: [],
      diagnosticEvents: [
        ...fnEvents('hello', { type: 'vec', display: '[Hello, world]' }).slice(0, 1),
        { kind: 'diagnostic', topics: [{ type: 'symbol', display: 'log' }], data: { type: 'vec', display: '["saying hello to {}", world]' }, inSuccessfulCall: true },
        ...fnEvents('hello', { type: 'vec', display: '[Hello, world]' }).slice(1),
      ],
      logs: ['Executing InvokeHostFunction...', 'Result: Vec(Some(ScVec([Symbol(Hello), Symbol(world)])))'],
      budget: { cpuInstructions: 1_412_000, memoryBytes: 1_096_000, cpuLimit: 100_000_000, memoryLimit: 50_000_000 },
      wasm: exampleWasm(1_420),
      timings: exampleTimings,
      raw: { note: 'Example only. Run the contract to see the simulator response.' },
    },
  },
  {
    id: 'token',
    name: 'Token transfer',
    summary: 'A contract error you can trace to its enum',
    code: TOKEN,
    fn: 'transfer',
    args: { from: ALICE, to: BOB, amount: '250' },
    example: {
      status: 'runtime_error',
      function: 'transfer',
      diagnostics: [],
      error: {
        kind: 'contract',
        message: 'HostError: Error(Contract, #1)',
        contractCode: 1,
        hostType: 'Contract',
      },
      events: [],
      diagnosticEvents: [],
      logs: ['Stack trace:\n  (no wasm frames captured)'],
      budget: null,
      wasm: exampleWasm(4_310),
      timings: exampleTimings,
      raw: { note: 'Example only. Run the contract to see the simulator response.' },
    },
  },
  {
    id: 'auth',
    name: 'require_auth',
    summary: 'What a missing signature looks like',
    code: AUTH,
    fn: 'increment',
    args: { user: ALICE },
    example: {
      status: 'runtime_error',
      function: 'increment',
      diagnostics: [],
      error: {
        kind: 'auth',
        message: 'HostError: Error(Auth, InvalidAction)',
        hostType: 'Auth',
        hostCode: 'InvalidAction',
      },
      events: [],
      diagnosticEvents: [],
      logs: [],
      budget: null,
      wasm: exampleWasm(2_960),
      timings: exampleTimings,
      raw: { note: 'Example only. Run the contract to see the simulator response.' },
    },
  },
  {
    id: 'storage',
    name: 'Storage and TTL',
    summary: 'Instance storage, a struct return, extend_ttl',
    code: STORAGE,
    fn: 'bump',
    args: { times: '3' },
    example: {
      status: 'success',
      function: 'bump',
      diagnostics: [],
      returnValue: { type: 'map', display: '{count: 3, last_ledger: 1000}' },
      events: [],
      diagnosticEvents: fnEvents('bump', { type: 'map', display: '{count: 3, last_ledger: 1000}' }),
      logs: ['Executing InvokeHostFunction...'],
      budget: { cpuInstructions: 2_180_000, memoryBytes: 1_530_000, cpuLimit: 100_000_000, memoryLimit: 50_000_000 },
      wasm: exampleWasm(3_150),
      timings: exampleTimings,
      raw: { note: 'Example only. Run the contract to see the simulator response.' },
    },
  },
];

export const DEFAULT_TEMPLATE = TEMPLATES[0];
