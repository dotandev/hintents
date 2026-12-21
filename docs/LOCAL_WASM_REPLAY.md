# Local WASM Replay Feature

## Overview

The local WASM replay feature allows developers to test and debug Stellar smart contracts locally without needing to deploy to any network or fetch mainnet data. This is particularly useful during rapid contract development.

## Usage

### Basic Local Replay

```bash
erst debug --wasm ./contract.wasm
```

### With Arguments

```bash
erst debug --wasm ./contract.wasm --args "arg1" --args "arg2" --args "arg3"
```

### With Verbose Output

```bash
erst debug --wasm ./contract.wasm --args "hello" --verbose
```

### Replaying a Real Transaction with a Local Build

`--wasm` runs a contract against mock state. To check that a fix works against
the exact ledger state that broke on the network, replay the real transaction
and swap in your local build:

```bash
erst debug <tx-hash> --network mainnet \
  --wasm-override CDL7...IGWA=./target/wasm32v1-none/release/my_contract.wasm
```

After fetching the transaction's replay state, erst:

1. hashes the local WASM and adds a `ContractCode` entry for it;
2. rewrites the contract's instance entry to point at that hash;
3. replays the transaction unchanged (same envelope, same footprint, same
   ledger state for everything else).

The deployed code entry stays in the replay state, so other contracts that
share it still run the deployed code.

The flag can be given more than once, once per contract:

```bash
erst debug <tx-hash> \
  --wasm-override CAAA...=./router.wasm \
  --wasm-override CBBB...=./pool.wasm
```

The result is marked so it is never mistaken for a replay of the deployed code:

```
[WARN]  Replayed with local WASM for CDL7…IGWA (hash 3f9a1c0b7e2d…), not the deployed code.
```

Restrictions:

- Only contracts the transaction uses can be overridden: the contract's
  instance must be in the replay state.
- Stellar Asset Contracts have no WASM and cannot be overridden.
- `--wasm-override` cannot be combined with `--wasm` (mock state) or
  `--compare-network`.
- The footprint report may list the deployed code key as unused, since the
  replay no longer reads it.

## Features

-  Load WASM files from local filesystem
-  Mock state provider (no network data required)
-  Support for mock arguments (Integer and Symbol/String)
-  Diagnostic logging and event capture
-  Clear warnings about mock state usage
-  Full WASM execution

## Warning

When using the `--wasm` flag, the execution uses **Mock State** and not mainnet data. This is clearly indicated in the output:

```
[WARN]  WARNING: Using Mock State (not mainnet data)
```

This mode is intended for:
- Rapid contract development
- Local testing before deployment
- Debugging contract logic without network overhead

## Architecture

Local code always reaches the simulator as ledger state; the simulator never
reads WASM files itself.

### CLI Layer (Go)
- `internal/cmd/debug.go`: Handles `--wasm` and `--wasm-override`.
- `internal/cmd/local_invoke.go` (`buildLocalInvocation`): for `--wasm`, builds
  an envelope invoking the contract plus mock ledger entries holding its code
  and instance.
- `internal/rpc/wasm_override.go`: for `--wasm-override`, adds the local code
  entry to the fetched replay state and repoints the contract's instance.

### Simulator Layer (Rust)
- `simulator/src/main.rs`: replays the envelope against the ledger entries it
  is given, like any other transaction.
- The request's `wasm_path` is only used as the source-file name in LCOV
  coverage reports.

### Soroban Compatibility & Determinism
- The simulator enforces Soroban VM compatibility by rejecting WASM binaries
  that contain floating-point instructions. This prevents non-deterministic
  execution traces during local replay and keeps behavior aligned with on-chain
  Soroban restrictions.

## Example Output

```
[WARN]  WARNING: Using Mock State (not mainnet data)

[TOOL] Local WASM Replay Mode
WASM File: ./contract.wasm
Arguments: [hello world]

[OK] Initialized Host with diagnostic level: Debug
[OK] Contract registered at: Contract(0000...)
▶ Invoking function: hello

[OK] Execution successful

[LIST] Logs:
  Host Budget: [budget details]
  Result: Symbol(world)
```

## Future Enhancements

1. **Complex Types**: Support for parsing more complex ScVal types (Maps, Vectors, etc.) via JSON
2. **State Persistence**: Allow saving/loading mock state
3. **Interactive Mode**: REPL-like interface for invoking multiple functions

## Testing

To test the feature:

```bash
# Create a simple test WASM file
echo "test" > /tmp/test.wasm

# Run local replay
./erst debug --wasm /tmp/test.wasm --args "test1" --args "test2"
```

