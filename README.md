# Erstt

**Glass-box debugging for Stellar smart contracts.**

A failed Soroban transaction gives you an error code. Erstt gives you the reason:
it replays the transaction locally against the real ledger state, decodes every
host call and diagnostic event, maps WASM traps back to your Rust source, and
tells you what to fix.

```bash
erst explain 5c0a…90ab --network testnet
```

**Website:** [erstt.xyz](https://erstt.xyz) · **Playground:** [playground.erstt.xyz](https://playground.erstt.xyz) · **Docs:** [docs.erstt.xyz](https://docs.erstt.xyz) · **Explorer:** [explorer.erstt.xyz](https://explorer.erstt.xyz)

---

## Why Erstt

- **Replay, not guesswork.** Erstt re-executes the failed transaction in a local
  Soroban host built on `soroban-env-host` (protocol 30 by default, with a
  protocol-29 host available for matching ledger replay) and shows you exactly
  where it stopped.
- **Answers in plain English.** `erst explain` turns `Error(Contract, #6)` into a
  root cause, and the suggestion engine proposes the fix for common failures.
- **Built for AI agents.** `erst mcp` exposes Erstt to Claude, Cursor, VS Code and
  any other Model Context Protocol client, so your agent debugs with real
  replays instead of reading error codes.
- **Quantum-ready audit trails.** Signed audit logs can carry a hybrid Ed25519 +
  ML-DSA-65 (FIPS 204) signature, so they stay verifiable after Ed25519 stops
  being safe.
- **Local-first.** Offline replay from snapshots, local WASM replay with no
  network, no account required, and crash reporting is strictly opt-in.

## Install

Erstt is a Go CLI (`erst`) plus a Rust simulator (`erst-sim`). Every install
method below gives you both.

```bash
# macOS and Linux: prebuilt binaries, checksum-verified, no sudo
curl -fsSL https://raw.githubusercontent.com/dotandev/hintents/main/install.sh | sh

# Homebrew
brew tap dotandev/hintents https://github.com/dotandev/hintents
brew install erst

# Docker (linux/amd64, linux/arm64)
docker run --rm ghcr.io/dotandev/hintents debug <tx-hash> --network testnet

# Check everything is wired up
erst doctor
```

Windows: download `erst_windows_amd64.zip` from
[Releases](https://github.com/dotandev/hintents/releases). Prebuilt binaries
and the Homebrew formula are produced from the first tagged release onward.

<details>
<summary>With Go and Cargo</summary>

```bash
go install github.com/dotandev/hintents/cmd/erst@latest                # Go 1.26+
cargo install --git https://github.com/dotandev/hintents erst-sim      # Rust 1.88+
```

</details>

<details>
<summary>Build from source</summary>

```bash
git clone https://github.com/dotandev/hintents.git
cd hintents
cd simulator && cargo build --release && cd ..
go build -o erst ./cmd/erst
./erst doctor
```

</details>

## Quick start

```bash
# Why did it fail?
erst explain <tx-hash> --network testnet

# Full replay: decoded trace, events, budget and fix suggestions
erst debug <tx-hash> --network testnet

# Explore the trace interactively (/ to search, ? for help)
erst debug <tx-hash> -i

# Authorization and multi-sig threshold failures
erst auth-debug <tx-hash> --detailed

# Estimate cost before submitting
erst dry-run tx.xdr --network testnet

# Replay a local contract with no network
erst debug --wasm ./target/wasm32-unknown-unknown/release/contract.wasm
```

Run `erst --help` for all commands, or see [docs/CLI.md](docs/CLI.md).

## Use Erstt from your AI agent (MCP)

```bash
claude mcp add erst -- erst mcp
```

Then ask: *"Why did transaction 5c0a… fail on testnet?"* Your agent calls Erstt's
`explain_transaction` and `debug_transaction` tools and answers from a real
replay.

For Claude Desktop, Cursor, Windsurf and other clients, `erst mcp --print-config`
prints the `mcpServers` JSON. Tools, security model and protocol details are in
[docs/MCP.md](docs/MCP.md).

## Features

| | |
|---|---|
| **Transaction replay** | Fetch envelope, result meta and ledger state from RPC and re-execute locally |
| **Trace decoding** | Host calls, contract calls and diagnostic events, as a tree or an interactive TUI |
| **Source mapping** | WASM traps mapped to Rust file and line via DWARF, with GitHub links |
| **Error suggestions** | Heuristics for the common Soroban failures ([docs](docs/ERROR_SUGGESTIONS.md)) |
| **Auth tracing** | Required vs. provided signers and thresholds |
| **Profiling** | Interactive CPU and memory flamegraphs: `erst debug --profile` ([docs](docs/INTERACTIVE_FLAMEGRAPH.md)) |
| **Time travel** | Replay at any ledger, save and share sessions ([docs](docs/TIME_TRAVEL_GUIDE.md)) |
| **Token flow and security** | Trace token movement and flag risky patterns |
| **Signed audit logs** | Ed25519, PKCS#11 HSM / YubiKey, ML-DSA-65 co-signing ([docs](docs/QUANTUM.md)); AWS KMS in the TypeScript SDK |
| **Editor integration** | VS Code extension and LSP server |
| **Observability** | OpenTelemetry tracing and Prometheus metrics |
| **Deep links** | `erst://debug/<hash>?network=testnet` from browsers and dashboards |

## Quantum readiness

```bash
erst audit:keygen --algorithm ed25519   --out audit.pem
erst audit:keygen --algorithm ml-dsa-65 --out audit-pq.key
erst audit:sign --payload-file trace.json --software-private-key audit.pem --pq-key audit-pq.key > signed.json
erst audit:verify --require-pq signed.json
```

Both signatures cover the same trace hash and both must verify, so a log stays
trustworthy if either scheme falls. Stellar account signatures themselves are
still Ed25519; [docs/QUANTUM.md](docs/QUANTUM.md) explains exactly what is and
isn't protected.

For HSM signing (PKCS#11, YubiKey PIV) see
[docs/HSM_INTEGRATION.md](docs/HSM_INTEGRATION.md) and
[docs/pkcs11-yubikey.md](docs/pkcs11-yubikey.md).

## How it works

```
 erst (Go CLI)  ──fetch──▶  Stellar RPC   envelope, result meta, ledger entries
      │
      │ JSON over stdio
      ▼
 erst-sim (Rust)  ──▶  soroban-env-host   re-executes the transaction
      │
      ▼
 diagnostic events, budget, trap  ──▶  decoder + source map + heuristics  ──▶  you
```

Stellar's host sanitizes trap details out of the on-chain result to keep the
ledger small. Erstt restores them by running the same host locally with
diagnostics enabled. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/REPLAY_FIDELITY.md](docs/REPLAY_FIDELITY.md) for the details and current
limits.

## Surfaces

| Surface | Where |
|---|---|
| CLI | `cmd/erst`, `internal/` |
| Simulator | `simulator/` |
| MCP server | `erst mcp` · `internal/mcp` |
| VS Code extension | `erst_extension/` |
| Web playground | [playground.erstt.xyz](https://playground.erstt.xyz) · `erst-playground/` |
| Packages explorer | `packages-explorer/` |
| TypeScript SDK | `src/` |

## Status

Erstt is in active development. [ROADMAP.md](ROADMAP.md) lists everything known
to be unfinished, ordered by impact.

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, code
standards, commit conventions and the PR process. Report security issues as
described in [SECURITY.md](SECURITY.md), not in public issues.

## Contributors

Thanks goes to these wonderful people:

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/dotandev"><img src="https://avatars.githubusercontent.com/u/105521093?v=4" width="100px;" alt="dotdev."/><br /><sub><b>dotdev.</b></sub></a><br /><a href="#code-dotandev" title="Code">Code</a> <a href="#doc-dotandev" title="Documentation">Documentation</a> <a href="#ideas-dotandev" title="Ideas & Planning">Ideas & Planning</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

This project follows the [all-contributors](https://github.com/all-contributors/all-contributors) specification.

## License

Apache 2.0. See [LICENSE](LICENSE).
