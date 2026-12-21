// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

#![allow(clippy::pedantic, clippy::nursery, dead_code)]

#[cfg(all(feature = "protocol-29", feature = "protocol-30"))]
compile_error!("enable only one Soroban host protocol feature");
#[cfg(not(any(feature = "protocol-29", feature = "protocol-30")))]
compile_error!("enable one Soroban host protocol feature");

#[cfg(feature = "protocol-29")]
pub use ::soroban_env_host_29 as soroban_env_host;
#[cfg(feature = "protocol-30")]
pub use ::soroban_env_host as soroban_env_host;

pub mod asset_tracker;
pub mod context;
pub mod gas_optimizer;
pub mod git_detector;
pub mod host;
pub mod hsm;
pub mod indexer;
pub mod ipc;
pub mod memory;
pub mod metering;
pub mod replay;
pub mod runner;
pub mod snapshot;
pub mod source_map_cache;
pub mod source_mapper;
pub mod stack_trace;
pub mod state;
pub mod time;
pub mod types;
pub mod wasm_types;

#[cfg(test)]
mod memory_limit_test;

#[cfg(test)]
mod tests;
