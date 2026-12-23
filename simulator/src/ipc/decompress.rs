// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

//! Bounded Zstd decompression for ledger snapshot payloads sent over IPC.
//!
//! The Go side compresses `ledger_entries` with Zstd and base64-encodes the
//! result into `ledger_entries_zstd`. This module decodes that field back into
//! the plain `HashMap<String, String>` the simulator expects without allowing
//! a compressed payload to allocate an unbounded decompressed buffer.

use base64::Engine as _;
use std::collections::HashMap;
use std::io::Read;

use super::types::IpcError;

pub const DEFAULT_MAX_LEDGER_ENTRIES_BYTES: usize = 256 * 1024 * 1024;
const MAX_LEDGER_ENTRIES_BYTES_ENV: &str = "ERST_SIM_MAX_LEDGER_ENTRIES_BYTES";

fn max_ledger_entries_bytes() -> Result<usize, IpcError> {
    let limit = match std::env::var(MAX_LEDGER_ENTRIES_BYTES_ENV) {
        Ok(value) => value.parse::<usize>().map_err(|error| {
            IpcError::Decompress(format!(
                "invalid {MAX_LEDGER_ENTRIES_BYTES_ENV} value {value:?}: {error}"
            ))
        })?,
        Err(std::env::VarError::NotPresent) => DEFAULT_MAX_LEDGER_ENTRIES_BYTES,
        Err(error) => {
            return Err(IpcError::Decompress(format!(
                "could not read {MAX_LEDGER_ENTRIES_BYTES_ENV}: {error}"
            )))
        }
    };

    if limit == 0 {
        return Err(IpcError::Decompress(format!(
            "{MAX_LEDGER_ENTRIES_BYTES_ENV} must be greater than zero"
        )));
    }

    // The streaming guard reads one byte past the configured limit so that an
    // exact-limit payload remains valid. Reject a value that cannot represent
    // that extra byte instead of allowing the limit check to wrap.
    if limit.checked_add(1).is_none() {
        return Err(IpcError::Decompress(format!(
            "{MAX_LEDGER_ENTRIES_BYTES_ENV} is too large"
        )));
    }

    Ok(limit)
}

fn oversized_error(limit: usize) -> IpcError {
    IpcError::Decompress(format!("ledger entries exceed {limit} bytes"))
}

fn decompress_bytes(compressed: &[u8], limit: usize) -> Result<Vec<u8>, IpcError> {
    match zstd::zstd_safe::get_frame_content_size(compressed) {
        Ok(Some(size)) if size > limit as u64 => return Err(oversized_error(limit)),
        Ok(_) => {}
        Err(error) => return Err(IpcError::Decompress(format!("zstd frame header: {error}"))),
    }

    let decoder = zstd::stream::read::Decoder::new(compressed)
        .map_err(|error| IpcError::Decompress(format!("zstd decoder: {error}")))?;
    let mut raw = Vec::new();
    decoder
        .take(limit.checked_add(1).expect("checked above") as u64)
        .read_to_end(&mut raw)
        .map_err(|error| IpcError::Decompress(format!("zstd decode: {error}")))?;

    if raw.len() > limit {
        return Err(oversized_error(limit));
    }
    Ok(raw)
}

/// Decodes a base64-encoded Zstd blob produced by `bridge.CompressRequest`
/// and returns the original `ledger_entries` map.
pub fn decompress_ledger_entries(b64: &str) -> Result<HashMap<String, String>, IpcError> {
    let compressed = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|error| IpcError::Decompress(format!("base64 decode: {error}")))?;
    let raw = decompress_bytes(&compressed, max_ledger_entries_bytes()?)?;
    serde_json::from_slice(&raw).map_err(IpcError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::{Mutex, OnceLock};

    static ENV_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

    fn compressed_json(value: &[u8]) -> Vec<u8> {
        zstd::bulk::compress(value, 0).unwrap()
    }

    fn unknown_size_frame(value: &[u8]) -> Vec<u8> {
        let mut encoder = zstd::stream::write::Encoder::new(Vec::new(), 0).unwrap();
        encoder.include_contentsize(false).unwrap();
        encoder.write_all(value).unwrap();
        encoder.finish().unwrap()
    }

    fn valid_json(size: usize) -> Vec<u8> {
        serde_json::to_vec(&HashMap::from([("entry".to_string(), "x".repeat(size))])).unwrap()
    }

    fn with_limit_env<T>(value: &str, f: impl FnOnce() -> T) -> T {
        let _lock = ENV_LOCK.get_or_init(|| Mutex::new(())).lock().unwrap();
        let previous = std::env::var_os(MAX_LEDGER_ENTRIES_BYTES_ENV);
        std::env::set_var(MAX_LEDGER_ENTRIES_BYTES_ENV, value);
        let result = f();
        match previous {
            Some(value) => std::env::set_var(MAX_LEDGER_ENTRIES_BYTES_ENV, value),
            None => std::env::remove_var(MAX_LEDGER_ENTRIES_BYTES_ENV),
        }
        result
    }

    #[test]
    fn valid_payload_decodes() {
        let raw = br#"{"entry":"value"}"#;
        let encoded = base64::engine::general_purpose::STANDARD.encode(compressed_json(raw));
        let decoded = with_limit_env("1024", || decompress_ledger_entries(&encoded)).unwrap();
        assert_eq!(decoded.get("entry"), Some(&"value".to_string()));
    }

    #[test]
    fn exact_limit_succeeds_and_one_byte_over_is_rejected() {
        let exact = b"x".repeat(128);
        assert_eq!(
            decompress_bytes(&compressed_json(&exact), exact.len()).unwrap(),
            exact
        );

        let over = b"x".repeat(129);
        let error = decompress_bytes(&compressed_json(&over), 128).unwrap_err();
        assert!(error
            .to_string()
            .contains("ledger entries exceed 128 bytes"));
    }

    #[test]
    fn highly_compressible_oversized_stream_is_bounded() {
        let compressed = compressed_json(&vec![0u8; 8 * 1024 * 1024]);
        let error = decompress_bytes(&compressed, 1024 * 1024).unwrap_err();
        assert!(error
            .to_string()
            .contains("ledger entries exceed 1048576 bytes"));
    }

    #[test]
    fn declared_content_size_is_rejected_before_streaming() {
        let compressed = compressed_json(&vec![0u8; 4096]);
        assert_eq!(
            zstd::zstd_safe::get_frame_content_size(&compressed).unwrap(),
            Some(4096)
        );
        let error = decompress_bytes(&compressed, 1024).unwrap_err();
        assert!(error
            .to_string()
            .contains("ledger entries exceed 1024 bytes"));
    }

    #[test]
    fn unknown_content_size_is_still_bounded() {
        let raw = vec![0u8; 4096];
        let compressed = unknown_size_frame(&raw);
        assert_eq!(
            zstd::zstd_safe::get_frame_content_size(&compressed).unwrap(),
            None
        );
        let error = decompress_bytes(&compressed, 1024).unwrap_err();
        assert!(error
            .to_string()
            .contains("ledger entries exceed 1024 bytes"));
    }

    #[test]
    fn truncated_payload_returns_decompression_error() {
        let compressed = compressed_json(br#"{"entry":"value"}"#);
        let truncated = &compressed[..compressed.len() - 1];
        let error = decompress_bytes(truncated, 1024).unwrap_err();
        assert!(error.to_string().contains("zstd"));
    }

    #[test]
    fn default_limit_is_256_mib() {
        assert_eq!(DEFAULT_MAX_LEDGER_ENTRIES_BYTES, 256 * 1024 * 1024);
    }

    #[test]
    fn custom_limit_is_respected() {
        let raw = valid_json(128);
        let encoded = base64::engine::general_purpose::STANDARD.encode(compressed_json(&raw));
        let error = with_limit_env("64", || decompress_ledger_entries(&encoded)).unwrap_err();
        assert!(error.to_string().contains("ledger entries exceed 64 bytes"));
    }

    #[test]
    fn invalid_and_zero_limits_are_rejected() {
        let invalid = with_limit_env("not-a-number", max_ledger_entries_bytes).unwrap_err();
        assert!(invalid
            .to_string()
            .contains("invalid ERST_SIM_MAX_LEDGER_ENTRIES_BYTES"));

        let zero = with_limit_env("0", max_ledger_entries_bytes).unwrap_err();
        assert!(zero.to_string().contains("must be greater than zero"));
    }
}
