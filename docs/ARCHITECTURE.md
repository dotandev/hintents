# Erstt Technical Architecture

## Overview

**Erstt** is a Soroban debugging and error decoding tool for the Stellar network. It bridges the gap between opaque XDR error codes and developer-friendly transaction analysis through transaction replay and local simulation.

The architecture consists of three core components:
1. **Go CLI** (`erst`): Command-line interface for user interaction
2. **RPC Client**: Stellar network data fetching via Horizon API and JSON-RPC
3. **Rust Simulator** (`erst-sim`): Soroban transaction execution and diagnostics

---

## System Architecture Diagram

```mermaid
graph TB
    subgraph User["User Environment"]
        CLI["Go CLI<br/>(erst)"]
    end
    
    subgraph StellarNetwork["Stellar Network"]
        Horizon["Horizon REST API<br/>(State & Ledger Data)"]
        RPC["JSON-RPC<br/>(Advanced Queries)"]
    end
    
    subgraph LocalProcessing["Local Processing"]
        GoClient["RPC Client<br/>(Go)"]
        Runner["Simulator Runner<br/>(Process Manager)"]
    end
    
    subgraph Simulator["Rust Simulator<br/>(erst-sim)"]
        XDRDecoder["XDR Decoder"]
        Host["Soroban Host<br/>(VM)"]
        DiagnosticEngine["Diagnostic Engine"]
    end
    
    subgraph Output["Output & Analysis"]
        Events["Execution Events"]
        Logs["Diagnostic Logs"]
        ErrorTrace["Error Trace"]
    end
    
    CLI -->|User Input<br/>tx-hash| GoClient
    GoClient -->|Fetch EnvelopeXDR<br/>ResultMetaXDR<br/>LedgerEntries| Horizon
    GoClient -->|Advanced Queries| RPC
    GoClient -->|JSON Request<br/>stdin| Runner
    Runner -->|Spawn Process| Simulator
    XDRDecoder -->|Base64 Decode| Host
    Host -->|Execute WASM| DiagnosticEngine
    DiagnosticEngine --> Events
    DiagnosticEngine --> Logs
    DiagnosticEngine --> ErrorTrace
    Simulator -->|JSON Response<br/>stdout| Runner
    Runner -->|Parse Results| GoClient
    GoClient -->|Display| CLI
    CLI -->|Output| Output
```

---

## Data Flow: Transaction Debugging Workflow

```mermaid
sequenceDiagram
    participant User as Developer
    participant CLI as Go CLI
    participant Network as Stellar Network
    participant RPC as RPC Client
    participant Runner as Simulator Runner
    participant Sim as Rust Simulator
    
    User->>CLI: erst debug <tx-hash>
    activate CLI
    
    CLI->>RPC: Fetch transaction envelope
    activate RPC
    RPC->>Network: GET /transactions/<tx-hash>
    Network-->>RPC: TransactionEnvelope XDR
    RPC->>Network: Get result meta & ledger state
    Network-->>RPC: ResultMetaXDR, LedgerEntries
    RPC-->>CLI: Complete transaction context
    deactivate RPC
    
    CLI->>Runner: Create SimulationRequest
    Note over CLI,Runner: envelope_xdr, result_meta_xdr,<br/>ledger_entries (key→entry map)
    
    Runner->>Runner: Serialize to JSON
    Runner->>Sim: Pass JSON via stdin
    activate Sim
    
    Sim->>Sim: Decode EnvelopeXDR (Base64)
    Sim->>Sim: Decode ResultMetaXDR
    Sim->>Sim: Load LedgerEntries into Host Storage
    Sim->>Sim: Initialize Soroban Host VM
    Sim->>Sim: Execute Transaction
    
    Sim->>Sim: Capture diagnostic_events
    Sim->>Sim: Capture execution logs
    Sim->>Sim: Build execution trace
    
    Sim->>Runner: Output JSON (events, logs, status)
    deactivate Sim
    
    Runner->>CLI: Parse SimulationResponse
    CLI->>User: Display results & errors
    deactivate CLI
```

---

## IPC Protocol: Go ↔ Rust Communication

### Communication Method: stdin/stdout JSON Serialization

The Go CLI and Rust simulator communicate through a simple but effective protocol:

#### Request Format (Go → Rust)

```json
{
  "envelope_xdr": "base64-encoded-transaction-envelope",
  "result_meta_xdr": "base64-encoded-transaction-result-meta",
  "ledger_entries": {
    "base64-key-1": "base64-ledger-entry-1",
    "base64-key-2": "base64-ledger-entry-2"
  }
}
```

**Field Descriptions:**

| Field | Type | Purpose |
|-------|------|---------|
| `envelope_xdr` | String (Base64) | Complete signed transaction envelope ready for execution |
| `result_meta_xdr` | String (Base64) | Transaction result metadata from the blockchain (optional) |
| `ledger_entries` | Map (Base64 → Base64) | Read/write set of ledger entries at transaction time |

#### Response Format (Rust → Go)

```json
{
  "status": "success|error",
  "error": null or "error message",
  "events": ["<base64 DiagnosticEvent XDR>"],
  "logs": ["log1", "log2"]
}
```

**Field Descriptions:**

| Field | Type | Purpose |
|-------|------|---------|
| `status` | String | Execution status: "success" or "error" |
| `error` | String \| Null | Error message if status is "error" |
| `events` | Array (Base64) | XDR `DiagnosticEvent`s, one per event in emission order |
| `logs` | Array | Detailed execution logs for debugging |

### Process Flow

```mermaid
graph LR
    A["Go Client<br/>Serialize"] -->|stdin| B["Rust Process<br/>std input"]
    B -->|Deserialize| C["Parse JSON"]
    C -->|Validate| D["Prepare Simulation"]
    D -->|Execute| E["Run VM"]
    E -->|Collect| F["Events & Logs"]
    F -->|Serialize| G["Format JSON"]
    G -->|stdout| H["Go Client<br/>Receives"] -->|Deserialize| I["Parse Results"]
    I -->|Display| J["User Output"]
    
    style A fill:#4A90E2
    style B fill:#E74C3C
    style I fill:#4A90E2
    style J fill:#2ECC71
```

### 4.2 Streaming IPC Protocol (NDJSON)

While standard simulation requests use a single request/response pair, the **Time-Travel** and **Interactive** modes utilize a streaming protocol based on **Newline-Delimited JSON (NDJSON)**. This allows the simulator to emit intermediate state frames before the final execution result is ready, significantly reducing the **Time-to-First-Interactive (TTFI)**.

#### Streaming Protocol Flow

```mermaid
graph TD
    subgraph GoBridge["Go CLI (Bridge)"]
        Scanner["Stdout Scanner<br/>(Background Goroutine)"]
        FrameParser["NDJSON Frame Parser"]
        UIEmitter["UI State Emitter"]
    end
    
    subgraph RustSimulator["Rust Simulator (erst-sim)"]
        SimEngine["Simulation Engine"]
        HostCoW["CoW Snapshot Manager"]
        FrameEmitter["StreamFrame Emitter"]
    end
    
    SimEngine -->|Snapshot at T=0| HostCoW
    HostCoW -->|Frame: {type: 'snapshot'}| FrameEmitter
    FrameEmitter -->|stdout <line 1>| Scanner
    
    SimEngine -->|Execute WASM| SimEngine
    
    SimEngine -->|Snapshot at T=N| HostCoW
    HostCoW -->|Frame: {type: 'snapshot'}| FrameEmitter
    FrameEmitter -->|stdout <line 2>| Scanner
    
    Scanner --> FrameParser
    FrameParser --> UIEmitter
    UIEmitter -->|Populate Trace| UserUI["Interactive UI"]
```

**Key Advantages:**
- **Asymmetric Processing**: The Go CLI can begin rendering the transaction trace while the Rust simulator is still executing intensive WASM or fetching subsequent ledger state.
- **Low Latency**: NDJSON provides a lightweight, line-buffered stream that bypasses the overhead of parsing a monolithic JSON array.
- **Reliability**: Frame sequence numbers (`seq`) ensure the consumer can detect dropped frames or out-of-order delivery across the pipe.

---

## Component Details

### 1. Go RPC Client

**Location:** `internal/rpc/client.go`

**Responsibilities:**
- Establish connections to Stellar Horizon API
- Fetch transaction envelopes and metadata
- Query ledger state at specific transaction points
- Support multiple networks (Mainnet, Testnet, Futurenet)
- **Standardized Middleware**: Support custom interceptors for requests/responses

**Key Functions:**

```go
// Client manages Stellar network interactions
type Client struct {
    Horizon horizonclient.ClientInterface
    Network Network
}

// NewClient creates network-specific RPC client with functional options
func NewClient(opts ...ClientOption) (*Client, error)

// WithMiddleware adds custom RoundTripper middleware
func WithMiddleware(middlewares ...Middleware) ClientOption

// Fetch transaction context
func (c *Client) GetTransaction(ctx context.Context, txHash string) (*TransactionResponse, error)
```

**Network Support:**

```mermaid
graph TD
    Client["RPC Client"]
    Client -->|Mainnet| HorizonMain["https://horizon.stellar.org"]
    Client -->|Testnet| HorizonTest["https://horizon-testnet.stellar.org"]
    Client -->|Futurenet| HorizonFuture["https://horizon-futurenet.stellar.org"]
    
    Client -->|JSON-RPC| RPCAPI["Stellar RPC API<br/>(Future Enhancement)"]
```

### 1.1 Go RPC Client — Protocol V2 Standardization

The following changes were made as part of issue #540 to align the Go RPC client
with the upcoming Protocol V2 specifications and clean up structural inconsistencies.

#### Shared Retry Logic (`internal/rpc/retry.go`)

`Retrier` and `RetryTransport` previously duplicated four methods
(`shouldRetry`, `getRetryAfter`, `nextBackoff`, `waitWithContext`) with no shared
implementation.  The two copies had already started to drift.

**Fix:** a `retryLogic` struct holds the shared behavior; both types embed it.
Method promotion makes the public API identical to before while eliminating
~100 lines of duplicated code.

```
retryLogic          ← single source of truth for backoff/jitter/shouldRetry
  ↑           ↑
Retrier   RetryTransport
```

#### Middleware Transport Chain (`internal/rpc/client.go` — `createHTTPClient`)

The previous implementation looped over the middleware slice **twice** — once
before `NewRetryTransport` and once after — causing every middleware to intercept
each request twice.

**Fix:** middlewares are applied **once**, outermost around `RetryTransport`.
Each middleware now sees only the final resolved response (after all retry
attempts), which is the standard behavior described in the SDK middleware docs.

```
DefaultTransport → [authTransport] → RetryTransport → mw[0] → … → mw[n-1]
```

#### URL Failover Consistency (`internal/rpc/client.go` — `rotateURL`)

`rotateURL` contained two dead `SorobanURL` assignments (one conditional, one
unconditional) that were both overwritten by a third assignment at the end of
the function.

**Fix:** the dead assignments are removed.  `SorobanURL` is set exactly once to
`AltURLs[currIndex]`, the same value as `HorizonURL`, preserving the invariant
that both URLs always point to the same active failover node.

#### Ledger Entry Verification (`internal/rpc/verification.go`)

`VerifyLedgerEntries` called `VerifyLedgerEntryHash(key, key)` — passing the
same value as both arguments.  This made the key-equality branch permanently
unreachable and obscured the function's intent.

**Fix:** a private `validateLedgerKeyXDR` helper encapsulates the base64 decode
→ XDR unmarshal → SHA-256 log pipeline.  `VerifyLedgerEntryHash` calls it after
the equality check.  `VerifyLedgerEntries` calls it directly; the presence check
(`returnedEntries[requestedKey]`) already guarantees key equality so a
self-comparison is not needed.

### 1.2 TypeScript RPC Client (Protocol V2)

**Location:** `src/rpc/`

**Overview:**
The TypeScript RPC client provides Protocol V2 enhancements for the Stellar SDK, including type-safe methods, batch request support, and request/response validation.

**Key Features:**

- **Fallback Support**: Automatic failover across multiple RPC endpoints
- **Circuit Breaker**: Prevents cascading failures with configurable threshold and timeout
- **Batch Requests**: Execute multiple RPC calls in a single request (Protocol V2)
- **Type-Safe Methods**: Full TypeScript support for all RPC methods
- **Request/Response Validation**: Built-in validation for RPC requests and responses
- **Performance Metrics**: Real-time endpoint health monitoring

**Core Components:**

```
src/rpc/
├── fallback-client.ts    # Main RPC client with fallback & circuit breaker
├── types-v2.ts          # Protocol V2 type definitions
├── validator.ts         # Request/response validation
└── __tests__/
    ├── fallback-client.spec.ts        # Core tests
    └── fallback-client.benchmark.spec.ts  # Performance benchmarks
```

**Type-Safe Methods (Protocol V2):**

```typescript
const client = new FallbackRPCClient(config);

// Individual type-safe calls
const health = await client.getHealth();
const tx = await client.getTransaction(hash);
const result = await client.simulateTransaction(xdr);

// Batch requests (Protocol V2)
const results = await client.batchRequest([
    { id: 1, method: 'getHealth', params: {} },
    { id: 2, method: 'getLatestLedger', params: {} },
]);

// Parallel requests with concurrency control
await client.parallelRequests(requests, 5);
```

**Validation:**

```typescript
import { RPCRequestValidator, RPCResponseValidator } from './validator';

const errors = RPCRequestValidator.validate(request);
if (errors.length > 0) {
    // Handle validation errors
}
```

**Configuration:**

```typescript
interface RPCClientConfig {
    urls: string[];
    timeout?: number;
    retries?: number;
    circuitBreakerThreshold?: number;
    circuitBreakerTimeout?: number;
    validateRequests?: boolean;
    validateResponses?: boolean;
    enableMetrics?: boolean;
}
```

### 2. Simulator Runner

**Location:** `internal/simulator/runner.go`

**Responsibilities:**
- Locate and execute the `erst-sim` Rust binary
- Validate simulation requests before processing
- Manage subprocess lifecycle
- Handle IPC communication via stdin/stdout
- Deserialize simulation results

**Key Functions:**

```go
// Runner manages simulator subprocess execution
type Runner struct {
    BinaryPath string
    Debug      bool
    Validator  *Validator
}

// NewRunner creates runner with binary discovery
func NewRunner() (*Runner, error)

// Run executes simulation with request (includes validation)
func (r *Runner) Run(req *SimulationRequest) (*SimulationResponse, error)
```

**Validation Integration:**

The Runner now includes a `Validator` that performs comprehensive schema validation before processing:
- Validates all required fields (envelope_xdr, result_meta_xdr)
- Checks base64 encoding for XDR fields
- Validates ledger entries, protocol versions, timestamps
- Provides structured error codes for debugging
- Supports strict mode for enhanced validation

See `internal/simulator/validator.go` for detailed validation logic.

**Binary Discovery Priority:**

```
1. ERST_SIMULATOR_PATH environment variable
2. ./erst-sim (current working directory)
3. ./simulator/target/release/erst-sim (development)
4. erst-sim (global PATH)
```

### 3. Rust Simulator (erst-sim)

**Location:** `simulator/src/main.rs`

**Responsibilities:**
- Decode XDR structures from Base64
- Initialize Soroban Host VM with ledger state
- Execute transaction and capture diagnostics
- Generate execution trace and error information

**Execution Pipeline:**

```mermaid
graph TD
    A["Read stdin<br/>JSON"] -->|Deserialize| B["SimulationRequest"]
    B -->|Extract| C["envelope_xdr<br/>result_meta_xdr<br/>ledger_entries"]
    C -->|Base64 Decode| D["TransactionEnvelope<br/>TransactionResultMeta"]
    D -->|Initialize| E["Soroban Host"]
    F["ledger_entries Map"] -->|Load| E
    E -->|Set DiagnosticLevel| G["Debug Mode"]
    G -->|Execute| H["Transaction VM"]
    H -->|Emit Events| I["diagnostic_events"]
    H -->|Emit Logs| J["execution_logs"]
    I --> K["SimulationResponse"]
    J --> K
    H -->|Capture| L["Status & Errors"]
    L --> K
    K -->|Serialize| M["JSON to stdout"]
```

---

## JSON-RPC vs Horizon API Usage

### When to Use Horizon API

**Strengths:**
-  Simple REST interface with standard HTTP
-  Broad ecosystem support and documentation
-  Well-established for common queries

**Use Cases in Erstt:**
- Fetching transaction details and envelopes
- Querying account information
- Accessing transaction history

**Endpoints:**
- `GET /transactions/{id}` — Get transaction by hash
- `GET /ledger_entries` — Query ledger state
- `GET /accounts/{account}` — Account details

### When to Use JSON-RPC (Future Enhancement)

**Strengths:**
-  More granular access to ledger state
-  Better support for historical queries
-  Optimized for simulator needs

**Planned Use Cases:**
- Direct ledger entry queries by key
- Snapshot state at specific ledger close time
- Reduced payload sizes with selective field queries

**Implementation Plan:**
```
Phase 1: Current — Horizon API (stable, mature)
Phase 2: Hybrid — JSON-RPC for ledger queries
Phase 3: Future — JSON-RPC as primary data source
```

---

## State Fetching & Management

### Ledger State Snapshot

When debugging a transaction, Erstt must capture the exact ledger state at the point of execution:

```mermaid
graph TB
    subgraph Blockchain["Blockchain State"]
        LC1["Ledger Close 1"]
        LC2["Ledger Close 2"]
        TxBlock["Ledger Close N<br/>(Transaction Block)"]
        LC3["Ledger Close N+1"]
    end
    
    subgraph Capture["State Capture"]
        TxHash["Transaction Hash"]
        LedgerSeq["Ledger Sequence"]
        ReadSet["Read Set<br/>(account, contract, storage)"]
        WriteSet["Write Set<br/>(post-transaction state)"]
    end
    
    TxBlock -->|Extract| TxHash
    TxBlock -->|Extract| LedgerSeq
    TxBlock -->|Extract| ReadSet
    TxBlock -->|Extract| WriteSet
    
    TxHash -->|Pass to Rust Sim| ReadSet
    ReadSet -->|Load into Host| WriteSet
```

### State Consistency Requirements

| State Element | Source | Purpose |
|---------------|--------|---------|
| Account Balance | Horizon API | Verify sender has funds |
| Contract State | Ledger Entries | Execute contract logic |
| Sequence Numbers | Account Query | Validate transaction ordering |
| Fee Pool | Ledger Query | Calculate fee impacts |

### 7.2 Time-Travel Architecture (Magic Rewind)

"Time-Travel" (Magic Rewind) allows developers to observe contract behavior changes by overriding the ledger timestamp (`env.ledger().timestamp()`) while keeping all other state and metadata constant.

#### 7.2.1 Snapshot Memory Management (Copy-on-Write)

When running multiple simulations in a sequence (e.g., across a `--window`), Erstt utilizes a **Copy-on-Write (CoW)** strategy to manage ledger state memory efficiently.

- **Shared Base State**: The initial ledger load is stored in an `Arc<HashMap>` (Atomic Reference Count). `Arc::clone` is O(1) and allows multiple snapshots to share the same underlying memory.
- **Delta Overlay**: Each individual simulation run maintains a private `delta` map. Only entries that are inserted, modified, or deleted during that specific run are stored here.
- **Tombstones**: Deletions in the delta layer are represented as `None` values, effectively masking the entry in the base layer.

**Justification:** This strategy reduces memory consumption by **>70%** for typical Soroban transactions. Instead of duplicating thousands of ledger entries (often several megabytes) for each point in a time-window, we only store the handful of entries actually mutated by the contract.

#### 7.2.2 State-Diffing

Erstt implements **Byte-wise State-Diffing** to provide precise visibility into how a transaction affects the ledger state at different points in time.

- **Mechanism**: The diff engine iterates over the merged (Base + Delta) views of two snapshots.
- **Integrity**: Comparison is performed on the raw XDR bytes of each `LedgerEntry`, ensuring that even metadata changes (like TTL or sequence numbers) are captured accurately.
- **Output**: Diffs are categorized into `Inserted`, `Modified`, and `Deleted` sets.

---

## Event Correlation & Error Tracing

### Diagnostic Events Flow

The Soroban Host emits structured diagnostic events during execution. Erstt correlates these with transaction failures:

```mermaid
graph LR
    A["Transaction<br/>Execution"] -->|Event 1| B["Function Entry"]
    A -->|Event 2| C["Memory Access"]
    A -->|Event 3| D["Contract Call"]
    A -->|Event 4| E["Trap/Error"]
    A -->|Event 5| F["Host Rejection"]
    
    B --> G["Diagnostic<br/>Pipeline"]
    C --> G
    D --> G
    E --> G
    F --> G
    
    G -->|Filter| H["Relevant Events"]
    H -->|Trace| I["Error Cause"]
    I -->|Map to| J["Source Code"]
    J -->|Display| K["Developer"]
    
    style E fill:#FF6B6B
    style F fill:#FF6B6B
    style I fill:#FFE066
    style K fill:#51CF66
```

### Error Classification

```
┌─ Execution Errors
│  ├─ Trap/Panic
│  ├─ Assertion Failure
│  └─ Out of Bounds
│
├─ Logic Errors
│  ├─ Invalid State Transition
│  ├─ Permission Denied
│  └─ Contract Violation
│
├─ Resource Errors
│  ├─ Out of Gas
│  ├─ Memory Exceeded
│  └─ Instruction Limit
│
└─ Network Errors
   ├─ Invalid Signature
   ├─ Bad Sequence
   └─ Insufficient Balance
```

---

## Data Flow: Detailed Examples

### Example 1: Simple Contract Call

```mermaid
sequenceDiagram
    participant User
    participant Horizon as Horizon API
    participant CLI as Erstt CLI
    participant Sim as Rust Simulator
    
    User->>CLI: erst debug abc123def
    
    Note over CLI: Fetch transaction
    CLI->>Horizon: GET /transactions/abc123def
    Horizon-->>CLI: TransactionEnvelope
    
    Note over CLI: Fetch ledger entries
    CLI->>Horizon: GET /ledger_entries?keys=[...]
    Horizon-->>CLI: LedgerEntries (accounts, contracts, storage)
    
    Note over CLI: Prepare simulation
    CLI->>Sim: {envelope_xdr, result_meta_xdr, ledger_entries}
    
    activate Sim
    Note over Sim: Decode XDR structures
    Note over Sim: Load state into Host VM
    Note over Sim: Execute contract WASM
    Note over Sim: Emit diagnostic events
    deactivate Sim
    
    Sim-->>CLI: {status, events, logs}
    
    CLI->>User: Display: [OK] Success<br/>Events: [...]<br/>Logs: [...]
```

### Example 2: Failed Transaction with Error

```mermaid
sequenceDiagram
    participant User
    participant CLI as Erstt CLI
    participant Sim as Rust Simulator
    
    User->>CLI: erst debug failed_tx_hash
    
    CLI->>Sim: Execute simulation request
    
    activate Sim
    Note over Sim: Load state
    Note over Sim: Execute WASM bytecode
    Note over Sim: Hit: Assertion failed (user balance < amount)
    Note over Sim: Emit: "assertion_failure" event
    Note over Sim: Capture stack trace
    deactivate Sim
    
    Sim-->>CLI: {<br/>  status: "error",<br/>  error: "assertion at line 42",<br/>  events: [...],<br/>  logs: [...traceback...]<br/>}
    
    CLI->>User: Display error with:<br/>- Failure reason<br/>- Stack trace<br/>- Contract state at failure
```

---

## Integration Points & Extensibility

### Current Integration Points

```mermaid
graph TB
    Erstt["Erstt Core"]
    
    Erstt -->|Horizon Client| HorizonAPI["Stellar Horizon API"]
    Erstt -->|spf13/cobra| CLI["Command Framework"]
    Erstt -->|zap| Logger["Logging System"]
    Erstt -->|serde_json| JSONSerde["JSON Serialization"]
    Erstt -->|soroban-env-host| Soroban["Soroban Host VM"]
    Erstt -->|base64| Encoding["XDR Encoding"]
    
    style Erstt fill:#4A90E2
    style HorizonAPI fill:#E74C3C
    style Soroban fill:#F39C12
```

### Future Integration Points

| Component | Purpose | Status |
|-----------|---------|--------|
| JSON-RPC Client | Direct ledger queries | Planned |
| WebAssembly Inspector | WASM-level debugging | Proposed |
| Source Map Integration | Map to Rust source | Phase 3 |
| Event Database | Persistent event logging | Future |
| Dashboard/Web UI | Visual debugging interface | Backlog |

---

## Performance Considerations

### Optimization Strategies

```mermaid
graph TD
    A["Optimization Goals"]
    
    A --> B["Minimize State Transfer"]
    B -->|Strategy| B1["Only fetch read/write set"]
    B -->|Strategy| B2["Use JSON-RPC pagination"]
    
    A --> C["Fast Local Execution"]
    C -->|Strategy| C1["Pre-compile WASM if needed"]
    C -->|Strategy| C2["Cache Host state"]
    
    A --> D["Efficient Data Format"]
    D -->|Strategy| D1["Base64 encoding (portable)"]
    D -->|Strategy| D2["Compressed XDR for large states"]
    D -->|Strategy| D3["Bincode for Cache Serialization"]
    
    style A fill:#FFE066
    style B fill:#51CF66
    style C fill:#51CF66
    style D fill:#51CF66
```

### 11.2 Snapshot & Cache Management (Pruning)

To prevent unbounded disk usage from repeated simulations, the **Source Map Cache** implements a **Last-Recently-Used (LRU)** pruning strategy.

- **Bincode Serialization**: Cache entries are stored in Bincode format, which is significantly faster and more compact than JSON for large source mapping tables.
- **Deterministic Hashing**: Files are indexed by the SHA256 hash of the WASM bytecode, ensuring that identical contracts across different transactions share a single cache entry.
- **Pruning**: When the cache directory exceeds the configured `max_cache_size`, the simulator automatically evicts the oldest entries based on their `created_at` timestamp. This keeps the disk footprint bounded while retaining the most relevant mappings.

### Benchmarking Metrics

- **State Fetch Time**: Horizon latency + payload size
- **Simulation Time**: WASM execution + event collection
- **Memory Usage**: Host VM state + ledger cache
- **End-to-End**: User request → result display

---

## Development Setup

### Building the Project

```bash
# Clone and navigate
git clone https://github.com/dotandev/hintents.git
cd hintents

# Build Rust simulator
cd simulator
cargo build --release
cd ..

# Build Go CLI
go build -o erst ./cmd/erst

# Run tests
go test ./...
```

### Environment Variables

```bash
# Simulator binary location (optional)
export ERST_SIMULATOR_PATH=/path/to/erst-sim

# Network selection
export STELLAR_NETWORK=testnet  # or mainnet, futurenet
```

---

## Testing Architecture

### Unit Testing

- **RPC Client Tests**: Mock Horizon API responses
- **Runner Tests**: Test subprocess execution and IPC
- **Serialization Tests**: Validate JSON encoding/decoding

### Integration Testing

```mermaid
graph LR
    A["Integration Tests"]
    
    A -->|Live Network| B["Testnet Transactions"]
    B -->|Fetch| C["Real Horizon Data"]
    C -->|Simulate| D["Rust VM Execution"]
    D -->|Verify| E["Expected Outputs"]
    
    A -->|Test Fixtures| F["Mocked Data"]
    F -->|Simulate| D
    D -->|Verify| E
```

### CI/CD & Pipeline Standardization

CI and automation are treated as part of the architecture:

- **Workflows**:
  - General CI: `.github/workflows/ci.yml`
  - Strict linting: `.github/workflows/strict-lint.yml`
  - CI robustness checks: `.github/workflows/ci-standardization.yml`
- **Helper scripts** (path-stable, independent of current working directory):
  - `scripts/validate-ci.sh` — validates CI configuration and versions
  - `scripts/test-ci-locally.sh` — mirrors CI checks locally
  - `scripts/lint-strict.sh` / `scripts/test-strict-linting.sh` — strict linting and verification

All scripts compute the repository root from their own location instead of assuming they are invoked from the project root, removing implicit global state dependencies from the CI/CD pipeline.

---

## Troubleshooting Guide

### Common Issues

| Issue | Cause | Solution |
|-------|-------|----------|
| `erst-sim not found` | Binary not built or incorrect path | Run `cargo build --release` in simulator/ |
| `Invalid JSON` from simulator | Malformed request | Check XDR encoding is Base64-valid |
| `Ledger entry decode error` | Incorrect ledger state snapshot | Verify transaction block number |
| `Horizon API timeout` | Network latency or endpoint down | Use `--network futurenet` or check Horizon status |

---

## Future Enhancements

1. **Phase 2**: Source-level debugging with line mapping
2. **Phase 3**: Web dashboard for visual inspection
3. **Phase 4**: Machine learning for error pattern detection
4. **Phase 5**: Integration with IDEs and development tools

---

## Contributing

For architecture questions or to propose changes, see [CONTRIBUTING.md](../CONTRIBUTING.md).
# Architecture

Erstt follows a split-architecture design to leverage the best tools for each job:
1.  **Go CLI (`cmd/erst`)**: Provides a user-friendly interface, handles networking (Horizon RPC), and manages the user experience.
2.  **Rust Simulator (`simulator/`)**: Uses `soroban-env-host` to replay transactions with high fidelity.

## Inter-Process Communication (IPC)

The core validation and debugging logic happens in the Rust simulator. Since `soroban-env-host` is a Rust library, we wrap it in a standalone binary (`erst-sim`) and communicate with it from the Go CLI via standard input/output (Stdin/Stdout).

### Data Flow

```mermaid
sequenceDiagram
    participant User
    participant GoCLI as Go CLI (erst)
    participant RustSim as Rust Simulator (erst-sim)

    User->>GoCLI: erst debug <tx_hash>
    Note over GoCLI: Fetch Tx Envelope & ResultMeta from RPC
    GoCLI->>GoCLI: Construct SimulationRequest (JSON)
    GoCLI->>RustSim: Spawn Subprocess
    GoCLI->>RustSim: Write JSON to Stdin
    Note over RustSim: Parse Request
    Note over RustSim: Initialize soroban-env-host
    Note over RustSim: Replay Transaction
    RustSim->>GoCLI: Write SimulationResponse (JSON) to Stdout
    Note over GoCLI: Parse Response
    GoCLI->>User: Display Debug Info / Errors
```

### JSON Protocol

#### Request (Go -> Rust)

The Go CLI sends a JSON object containing the XDR envelopes required to reconstruct the transaction state.

```json
{
  "envelope_xdr": "AAAA...",
  "result_meta_xdr": "AAAA...",
  "ledger_entries": {
    "key_xdr_1": "entry_xdr_1"
  }
}
```

#### Response (Rust -> Go)

The Rust simulator returns a JSON object with the execution status, logs, and any events captured during the replay.

```json
{
  "status": "success",
  "error": null,
  "events": ["<base64 DiagnosticEvent XDR>"],
  "logs": ["Host Initialized", "Charged 100 fee"]
}
```

---

## SDK Middleware

The SDK type system supports custom middleware injection via `SDKMiddleware`.
Middleware functions intercept requests flowing through `FallbackRPCClient`,
following a composable `(ctx, next) => response` pattern.

### Types

| Type | Description |
|------|-------------|
| `SDKContext` | Request context carrying path, method, data, headers, and metadata |
| `SDKResponse<T>` | Response wrapper with data, status, duration, endpoint, and metadata |
| `SDKMiddleware<T>` | `(ctx: SDKContext, next: NextFn<T>) => Promise<SDKResponse<T>>` |
| `NextFn<T>` | Calls the next middleware or the core handler |
| `composeMiddleware` | Composes an array of middleware into a single chain |

### Registration

Middleware can be registered in two ways:

1. **Via config** — pass `middleware` array in `RPCConfig`
2. **Via `use()`** — call `client.use(mw)` on a `FallbackRPCClient` instance

### Execution Order

Middleware executes in registration order (first registered runs first).
Each middleware calls `next(ctx)` to pass control to the next in the chain.
Middleware may short-circuit by returning a response without calling `next`.
