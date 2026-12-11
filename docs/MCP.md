# Erstt for AI agents (MCP)

`erst mcp` runs Erstt as a [Model Context Protocol](https://modelcontextprotocol.io)
server. Any MCP client — Claude Code, Claude Desktop, Cursor, Windsurf, VS Code,
Zed — can then call Erstt directly. Ask your agent *"why did transaction 5c0a… fail
on testnet?"* and it replays the transaction with Erstt's simulator instead of
guessing from the error code.

## Set up

Claude Code:

```bash
claude mcp add erst -- erst mcp
```

Any client that takes an `mcpServers` JSON block (Claude Desktop, Cursor,
Windsurf, ...):

```json
{
  "mcpServers": {
    "erst": { "command": "erst", "args": ["mcp"] }
  }
}
```

`erst mcp --print-config` prints both snippets with the absolute path of your
installed binary filled in.

## Tools

| Tool | What it does | Network |
|---|---|---|
| `explain_transaction` | Plain-English root cause of a failed transaction | yes |
| `debug_transaction` | Full local replay: decoded trace, diagnostic events, budget, fix suggestions | yes |
| `debug_auth` | Authorization and multi-sig threshold analysis, as JSON | yes |
| `decode_xdr` | Base64 ledger-entry or diagnostic-event XDR to JSON | no |
| `inspect_contract_abi` | Functions, types and events from a local `.wasm` | no |
| `estimate_cost` | Dry-run an unsubmitted envelope and estimate its fee | yes |
| `verify_audit_log` | Check a signed audit log's hash, Ed25519 and ML-DSA-65 signatures ([QUANTUM.md](QUANTUM.md)) | no |
| `doctor` | Diagnose the Erstt installation | yes |
| `version` | Installed version and build info | no |

Every tool is read-only: none of them signs or submits a transaction.

## Options

| Flag | Default | Meaning |
|---|---|---|
| `--timeout` | `3m` | Maximum run time for a single tool call |
| `--print-config` | | Print client configuration and exit |

## Security model

- **Credentials stay in the environment.** RPC tokens are read from
  `ERST_RPC_TOKEN` (and the rest of [environment-variables.md](environment-variables.md)),
  never from tool arguments, so they are not echoed into model context.
  `rpc_url` values that embed `user:password` are rejected.
- **Arguments are validated before anything runs.** Hashes must be 64 hex
  characters, networks come from a fixed list, URLs must be `http(s)`, XDR must be
  valid base64, and file paths must exist. Positional paths are passed after `--`
  so they can never be read as flags.
- **Each call is an isolated child process** of the same `erst` binary, with
  colour and interactive prompts disabled and output capped at 96 KiB per stream.
- **stdout carries only JSON-RPC.** Logs go to stderr.

## Protocol

JSON-RPC 2.0 over newline-delimited stdio. Supported protocol revisions:
`2025-06-18` (preferred), `2025-03-26`, `2024-11-05`. The server implements
`initialize`, `ping`, `tools/list` and `tools/call`. It has no third-party
dependencies; see `internal/mcp`.

## Try it by hand

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"version","arguments":{}}}' \
  | erst mcp
```
