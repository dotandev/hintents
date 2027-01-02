// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

#![allow(
    clippy::doc_markdown,
    clippy::uninlined_format_args,
    clippy::cast_possible_truncation,
    clippy::redundant_closure_for_method_calls,
    clippy::unreadable_literal
)]

//! Integration tests asserting that a known crashing WASM resolves to exactly
//! "src/test.rs:42" across compiler versions (Rust stable and 1.78).
//!
//! The fixture WASM is synthesised in-memory using `gimli::write` so no binary
//! file needs to be committed and no external toolchain is required at test time.

use base64::Engine as _;
use erst_sim::source_mapper::SourceMapper;
use gimli::write::{
    Address, DebugLineStrOffsets, DebugStrOffsets, EndianVec, LineProgram, LineString, Sections,
};
use gimli::{EndianSlice, LineEncoding, LittleEndian, SectionId};
use object::{Object, ObjectSection};
use serde_json::{json, Value};
use soroban_env_host::xdr::{Limits, TransactionEnvelope, TransactionV1Envelope, WriteXdr};
use std::io::Write as _;
use std::process::{Command, Stdio};

// Address in the fixture that maps to src/test.rs:42
const CRASH_ADDR: u64 = 0x1000;

// ─── Fixture builder ────────────────────────────────────────────────────────

/// Builds a minimal but valid WASM binary carrying two custom sections:
/// - `.debug_info` — a bare DWARF32/v4 compilation-unit header (satisfies the
///   symbol-detection check in `SourceMapper`).
/// - `.debug_line` — a DWARF32/v4 line program mapping `CRASH_ADDR` to
///   `src/test.rs` line 42.
fn build_wasm_fixture() -> Vec<u8> {
    let mut wasm = vec![0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    append_debug_sections(&mut wasm, CRASH_ADDR, "src/test.rs", 42);
    wasm
}

fn append_debug_sections(wasm: &mut Vec<u8>, addr: u64, file: &str, line: u64) {
    let debug_line_bytes = build_debug_line_section(addr, file, line);
    let debug_abbrev_bytes = build_debug_abbrev_section();
    let debug_info_bytes = build_debug_info_section();

    wasm.extend(wasm_custom_section(b".debug_abbrev", &debug_abbrev_bytes));
    wasm.extend(wasm_custom_section(b".debug_info", &debug_info_bytes));
    wasm.extend(wasm_custom_section(b".debug_line", &debug_line_bytes));
}

/// Emits a DWARF32/v4 `.debug_line` section using `gimli::write` where
/// `addr` → `file` line `line`.
fn build_debug_line_section(addr: u64, file: &str, line: u64) -> Vec<u8> {
    let encoding = gimli::Encoding {
        format: gimli::Format::Dwarf32,
        version: 4,
        address_size: 4,
    };

    // The compilation directory is empty; the comp_file carries the full relative path.
    let comp_dir = LineString::String(b"".to_vec());
    let comp_file = LineString::String(file.as_bytes().to_vec());

    let mut program =
        LineProgram::new(encoding, LineEncoding::default(), comp_dir, comp_file, None);

    // Explicitly add `file` to the file names table.
    // comp_file in LineProgram::new is not written to the file_names section
    // automatically; only files added via add_file appear in the header.
    let dir_id = program.default_directory();
    let file_id = program.add_file(LineString::String(file.as_bytes().to_vec()), dir_id, None);

    // Emit one sequence: addr → file:line.
    // end_sequence takes an address_offset relative to the sequence start,
    // not an absolute address.
    program.begin_sequence(Some(Address::Constant(addr)));
    program.row().file = file_id;
    program.row().line = line;
    program.generate_row();
    program.end_sequence(4); // sequence spans 4 bytes past the first instruction

    // Write into a Sections container and extract the debug_line bytes.
    let mut sections = Sections::new(EndianVec::new(LittleEndian));
    program
        .write(
            &mut sections.debug_line,
            encoding,
            &DebugLineStrOffsets::none(),
            &DebugStrOffsets::none(),
        )
        .expect("gimli::write failed to serialize line program");

    let mut debug_line_bytes = Vec::new();
    sections
        .for_each(|id, writer| {
            if id == SectionId::DebugLine {
                debug_line_bytes = writer.slice().to_vec();
            }
            Ok::<_, gimli::write::Error>(())
        })
        .expect("sections.for_each failed");

    debug_line_bytes
}

/// Returns a `.debug_abbrev` section containing one abbreviation:
///   abbrev code 1 = DW_TAG_compile_unit with a single DW_AT_stmt_list (DW_FORM_sec_offset).
/// This is needed so the CU DIE in `.debug_info` can reference the `.debug_line` section.
fn build_debug_abbrev_section() -> Vec<u8> {
    vec![
        0x01, // abbreviation code = 1
        0x11, // DW_TAG_compile_unit (uleb128)
        0x00, // DW_CHILDREN_no
        0x10, // DW_AT_stmt_list (uleb128)
        0x17, // DW_FORM_sec_offset
        0x00, 0x00, // end of attribute list
        0x00, // end of abbreviation table
    ]
}

/// Returns a `.debug_info` section with a CU header and a single DIE that
/// references the `.debug_line` section at offset 0 via DW_AT_stmt_list.
fn build_debug_info_section() -> Vec<u8> {
    // CU header (DWARF32 v4):
    //   unit_length: 4 bytes (length of everything after this field)
    //   version: 2 bytes (= 4)
    //   debug_abbrev_offset: 4 bytes (= 0)
    //   address_size: 1 byte (= 4)
    // DIE:
    //   abbrev code: 1 (uleb128)
    //   DW_AT_stmt_list value: 4 bytes (= 0, offset into .debug_line)
    //
    // Total after unit_length field = 2 + 4 + 1 + 1 + 4 = 12
    vec![
        0x0c, 0x00, 0x00, 0x00, // unit_length = 12
        0x04, 0x00, // version = 4
        0x00, 0x00, 0x00, 0x00, // debug_abbrev_offset = 0
        0x04, // address_size = 4
        0x01, // abbrev code = 1 (DW_TAG_compile_unit)
        0x00, 0x00, 0x00, 0x00, // DW_AT_stmt_list = 0 (offset into .debug_line)
    ]
}

/// Encodes `content` as a WASM custom section with the given `name`.
/// Format: [section_id=0x00] [section_size: uleb128] [name_len: uleb128] [name] [content]
fn wasm_custom_section(name: &[u8], content: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    write_leb128(&mut body, name.len() as u64);
    body.extend_from_slice(name);
    body.extend_from_slice(content);

    let mut section = vec![0x00]; // custom section ID
    write_leb128(&mut section, body.len() as u64);
    section.extend(body);
    section
}

/// Unsigned LEB128 encoder (stdlib only).
fn write_leb128(buf: &mut Vec<u8>, mut val: u64) {
    loop {
        let byte = (val & 0x7f) as u8;
        val >>= 7;
        if val == 0 {
            buf.push(byte);
            break;
        }
        buf.push(byte | 0x80);
    }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

/// Primary assertion: the full SourceMapper pipeline resolves the known crash
/// address to exactly "src/test.rs" line 42.
#[test]
fn source_map_known_crash_wasm_yields_src_test_rs_42() {
    let wasm = build_wasm_fixture();
    let mapper = SourceMapper::new(wasm);

    assert!(
        mapper.has_debug_symbols(),
        "fixture WASM must be detected as carrying debug symbols"
    );

    let loc = mapper
        .map_wasm_offset_to_source(CRASH_ADDR)
        .expect("must resolve a source location for the known crash offset");

    assert_eq!(loc.file, "src/test.rs", "wrong source file");
    assert_eq!(loc.line, 42, "wrong line number");
}

/// Cross-validation: parse the fixture's DWARF content directly with `gimli`
/// to confirm that what `gimli::write` emits matches the assertion above.
/// This catches any drift between what the fixture builder emits and what the
/// inline DWARF parser in `source_mapper.rs` reads.
#[test]
fn wasm_fixture_dwarf_content_is_canonical() {
    let wasm = build_wasm_fixture();

    let obj = object::File::parse(wasm.as_slice()).expect("fixture must be a valid WASM binary");
    let section = obj
        .section_by_name(".debug_line")
        .expect("fixture must have a .debug_line section");
    let data = section.data().expect(".debug_line data must be readable");

    let debug_line = gimli::DebugLine::new(data, LittleEndian);
    let program = debug_line
        .program(
            gimli::DebugLineOffset(0),
            4u8,
            None::<EndianSlice<'_, LittleEndian>>,
            None::<EndianSlice<'_, LittleEndian>>,
        )
        .expect("must parse line program at offset 0");

    let mut rows = program.rows();
    let mut found = false;

    while let Some((header, row)) = rows.next_row().expect("row iteration must not fail") {
        if row.address() == CRASH_ADDR {
            let file_entry = header
                .file(row.file_index())
                .expect("row must reference a valid file entry");
            let raw_name = match file_entry.path_name() {
                gimli::AttributeValue::String(s) => s.slice(),
                other => panic!("unexpected path_name form: {:?}", other),
            };
            let file_name = std::str::from_utf8(raw_name).expect("file name must be valid UTF-8");

            assert!(
                file_name.contains("test.rs"),
                "expected file name to contain 'test.rs', got '{}'",
                file_name
            );
            assert_eq!(
                row.line().map(|l| l.get()),
                Some(42u64),
                "expected line 42 at address {:#x}",
                CRASH_ADDR
            );

            found = true;
            break;
        }
    }

    assert!(
        found,
        "address {:#x} not found in the .debug_line table",
        CRASH_ADDR
    );
}

/// Control: a WASM without debug sections must yield `None` from both
/// `has_debug_symbols` and `map_wasm_offset_to_source`.
#[test]
fn source_map_wasm_without_symbols_yields_none() {
    // Bare WASM header, no sections
    let wasm = vec![0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    let mapper = SourceMapper::new(wasm);

    assert!(
        !mapper.has_debug_symbols(),
        "WASM without debug sections must not be detected as having symbols"
    );
    assert!(
        mapper.map_wasm_offset_to_source(CRASH_ADDR).is_none(),
        "lookup on a symbol-free WASM must return None"
    );
}

#[test]
fn successful_replay_with_debug_symbols_returns_null_source_location() {
    let mut wasm = wat::parse_str(r#"(module (func (export "ok") (result i32) i32.const 1))"#)
        .expect("valid WAT module");
    append_debug_sections(&mut wasm, 0, "src/lib.rs", 10);

    // Confirm the fixture maps WASM offset 0 so the test actually exercises
    // the former offset-0 fallback on success.
    let mapper = SourceMapper::new_with_options(wasm.clone(), true);
    assert!(mapper.has_debug_symbols());
    assert!(
        mapper.map_wasm_offset_to_source(0).is_some(),
        "fixture must map offset 0 to a source line"
    );

    let envelope = TransactionEnvelope::Tx(TransactionV1Envelope::default());
    let envelope_bytes = envelope
        .to_xdr(Limits::none())
        .expect("default TransactionEnvelope should encode to XDR");

    let request = json!({
        "envelope_xdr": base64::engine::general_purpose::STANDARD.encode(envelope_bytes),
        "result_meta_xdr": "",
        "enable_optimization_advisor": false,
        "contract_wasm": base64::engine::general_purpose::STANDARD.encode(&wasm),
        "no_cache": true,
    });

    let mut child = Command::new(env!("CARGO_BIN_EXE_erst-sim"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("failed to spawn erst-sim binary");

    child
        .stdin
        .take()
        .expect("stdin pipe should exist")
        .write_all(request.to_string().as_bytes())
        .expect("failed to write request JSON to erst-sim stdin");

    let output = child
        .wait_with_output()
        .expect("failed to wait on erst-sim process");
    let stdout = String::from_utf8(output.stdout).expect("stdout must be UTF-8");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success(),
        "expected erst-sim to succeed, status={:?}, stdout={stdout:?}, stderr={stderr:?}",
        output.status
    );

    let resp: Value = serde_json::from_str(&stdout).unwrap_or_else(|err| {
        panic!("invalid JSON from erst-sim ({err}): stdout={stdout:?}, stderr={stderr:?}");
    });

    assert_eq!(
        resp.get("status").and_then(Value::as_str),
        Some("success"),
        "expected successful status: {resp}"
    );
    assert!(
        resp["source_location"].is_null(),
        "successful replay must return source_location: null, got: {}",
        resp["source_location"]
    );
}
