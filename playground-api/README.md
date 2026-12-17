# Erst playground API

The backend for [playground.erstt.xyz](https://playground.erstt.xyz). It takes a
single-file Soroban contract, compiles it with soroban-sdk 27.0.6 for
`wasm32v1-none`, runs one function through `erst-sim` (the Erst simulator,
soroban-env-host 30), and returns structured JSON: compiler diagnostics with
positions, the return value, contract and diagnostic events, the CPU and memory
budget, and errors with the contract error code.

## Run it locally

You need Docker. A local `cargo` is not enough: the API only builds offline,
against the dependency cache the image warms.

```sh
docker build -t erst-playground-api playground-api   # first build: ~10 min, ~3 GB
docker run --rm -p 8080:8080 \
  -e ALLOWED_ORIGINS=http://localhost:3002 \
  erst-playground-api
```

Then start the frontend (`cd erst-playground && npm run dev`); it talks to
`http://localhost:8080` unless `NEXT_PUBLIC_PLAYGROUND_API_URL` says otherwise.

`npm test` runs the unit tests (source policy, cargo diagnostic parsing, request
and argument validation, simulator request and response handling). They need no
Rust toolchain.

## API

### `POST /api/run`

```json
{
  "code": "#![no_std]\nuse soroban_sdk::...",
  "function": "transfer",
  "args": [
    { "type": "address", "value": "GBWYZUYBRFA7FBPEZKP2ADBPR6QPECHI7TFUZEBNZSLRF2E2RHAIAJDM" },
    "i128:250"
  ]
}
```

Arguments are typed. Each is either `{ "type", "value" }` or the shorthand
string `"type:value"` (scalars only).

| type | value |
| --- | --- |
| `bool` | `true` / `false` |
| `void` | omitted |
| `u32` `i32` `u64` `i64` `u128` `i128` `u256` `i256` | decimal string (or a safe JS integer) |
| `symbol` (`sym`) | 1-32 chars of `[A-Za-z0-9_]` |
| `string` (`str`) | text, up to 4 KiB |
| `bytes` | hex, optional `0x`, up to 4 KiB |
| `address` (`addr`) | `G...` account or `C...` contract strkey |
| `vec` | array of arguments |
| `map` | array of `[key, value]` argument pairs |

Limits: 16 arguments, nesting depth 4, 256 values in total.

Responses (HTTP 200 unless noted), discriminated by `status`:

| status | meaning |
| --- | --- |
| `success` | ran; `returnValue`, `events`, `diagnosticEvents`, `logs`, `budget`, `wasm`, `timings`, `raw` |
| `runtime_error` | compiled, the call failed; `error: { kind, message, contractCode?, hostType?, hostCode?, sourceLocation?, stackTrace? }` plus whatever events and logs were captured |
| `compile_error` | `diagnostics[]` from rustc with `line`, `column`, `endLine`, `endColumn` in `src/lib.rs` |
| `timeout` | `phase: "compile" \| "run"`, `limitMs` |
| `rejected` (422) | the source policy refused the code; `diagnostics[]` point at each offending token |
| `invalid_request` (400/413) | bad body; `message` says what to fix |
| `busy` / `rate_limited` (429) | `retryAfterSeconds`, also sent as `Retry-After` |
| `unavailable` (503) | cargo or erst-sim missing (you are not running the image) |

`error.kind` is one of `contract` (the contract returned an error; map
`contractCode` with its `#[contracterror]` enum), `auth`, `budget`, `trap`,
`storage`, `host`, `timeout`. `budget` is only reported on success: erst-sim
does not return it for failed runs. `wasm` is `{ size, sha256 }`.

Add `?stream=1` to get progress: once a build slot is held the response becomes
NDJSON, `{"phase":"compiling"}`, `{"phase":"running"}`, then
`{"result": <body>, "httpStatus": n}`. Failures before a slot is held (400, 422,
429) stay plain JSON with their status code.

The wire types live in `src/types.ts`; `erst-playground/src/lib/api.ts` keeps a
copy.

### `POST /api/compile`

`{ "code" }` only. Returns `compiled` (with `diagnostics` and `wasm`),
`compile_error`, `timeout`, or `rejected`.

### `GET /api/health`

SDK version, target, slot usage and limits. The frontend uses it to tell
"backend down" from "backend busy".

## How a run works

`erst-sim` replays transactions: it reads a JSON request on stdin with a
transaction envelope plus the ledger entries the transaction touches, and
executes the envelope's `InvokeHostFunction` operations. The API builds that
request itself (`src/simulate.ts`), the same way the CLI's local mode
(`erst debug --wasm`, `erst run`) does:

- a `ContractCode` entry holding the compiled WASM, and a contract instance
  entry pointing at it, with TTL entries for both, as if the contract were
  deployed at a fixed contract id;
- an envelope with one `InvokeContract(contract, function, args)` operation.

Consequences worth knowing:

- Every run starts from empty contract storage, at ledger 1000.
- Storage is footprint-enforcing. The contract can read and write its
  **instance** storage, but creating a new persistent or temporary key fails
  with a storage error. The templates use instance storage.
- There are no signatures or authorization entries, so `require_auth` fails
  with `Error(Auth, ...)`. The auth template shows this on purpose.
- The return value comes from the host's `fn_return` diagnostic event.

## Configuration

| variable | default |
| --- | --- |
| `PORT` | `8080` |
| `ALLOWED_ORIGINS` | `https://playground.erstt.xyz,http://localhost:3002,http://127.0.0.1:3002` |
| `BUILD_SLOTS` | `2` (concurrent builds; the image warms this many target dirs) |
| `MAX_QUEUE` / `QUEUE_WAIT_MS` | `6` / `30000` (then 429) |
| `COMPILE_TIMEOUT_MS` / `RUN_TIMEOUT_MS` | `60000` / `10000` |
| `RATE_LIMIT_PER_MINUTE` | `12` per client IP, in memory |
| `TRUST_PROXY` | unset; set to the proxy hop count (e.g. `1`) behind a load balancer so rate limits see the real client IP |
| `MAX_BUILD_OUTPUT_BYTES` / `MAX_SIM_OUTPUT_BYTES` / `MAX_WASM_BYTES` | 4 MiB / 8 MiB / 2 MiB |

Raising `BUILD_SLOTS` at run time works, but the extra slots start cold (their
first build compiles soroban-sdk). Pass `--build-arg BUILD_SLOTS=n` to warm them
in the image.

### Pinning the dependency graph

`template/Cargo.toml` pins `soroban-sdk = "=27.0.6"`. Transitive versions are
resolved when the image is built, unless `template/Cargo.lock` exists. To pin
them, copy the lock out of a built image and commit it:

```sh
docker run --rm --entrypoint cat erst-playground-api /opt/playground/template/Cargo.lock > playground-api/template/Cargo.lock
```

## Deploying

### Render

GitHub Actions builds the image (`.github/workflows/playground-api-image.yml`)
and publishes it as `ghcr.io/dotandev/erst-playground-api`, on every push to
`main` that changes `playground-api/`. Render runs that image; it does not
build it. Compiling soroban-sdk while the image builds needs about 1 GB per
compiler process, more than Render's free builder has. The running service
only compiles the user's crate, about 120 MB and a few seconds, so the free
plan's 512 MB is enough.

1. Run the workflow once (Actions > Playground API image > Run workflow) and
   make the `erst-playground-api` package public in GitHub's package settings.
2. In Render, choose **New > Blueprint** and apply `render.yaml`. It runs the
   image on the free plan, checks `/api/health`, and sets `ALLOWED_ORIGINS`,
   `TRUST_PROXY`, one build slot and a longer compile timeout.
3. Copy the service's deploy hook URL (Settings > Deploy Hook) into the
   repository secret `RENDER_PLAYGROUND_API_DEPLOY_HOOK`, so each new image is
   deployed automatically.

The free instance sleeps after 15 idle minutes, so the first request after a
pause waits for it to start. Then add a custom domain such as
`api.playground.erstt.xyz` and set the playground's
`NEXT_PUBLIC_PLAYGROUND_API_URL` to it.

### Any container host

Any container host that can give the service about 2 CPUs and 3 GB of memory
works (Fly.io, Railway, Cloud Run with a min instance, a VM). Release-mode
Soroban builds with LTO do not fit in 512 MB, so free tiers of that size will
fail compiles. Run it with:

```sh
docker run -d -p 8080:8080 \
  --memory 3g --cpus 2 --pids-limit 256 \
  --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,size=256m \
  -e ALLOWED_ORIGINS=https://playground.erstt.xyz \
  -e TRUST_PROXY=1 \
  erst-playground-api
```

Put it behind TLS (the host's proxy or a reverse proxy). Give it no secrets,
credentials or cloud metadata access: it does not need any.

## Sandbox model and residual risk

The API compiles code written by anyone on the internet. Compiling Rust does not
run that code, but the compiler can still be made to read files, read
environment variables, and burn CPU, memory and disk on the user's behalf. The
defences, in order:

1. **Source policy** (`src/sourcePolicy.ts`). Before cargo runs, the source
   (with comments and string literals masked out) is rejected if it uses
   `include!`, `include_str!`, `include_bytes!`, `env!`, `option_env!`
   (including path-qualified, `r#` raw and `use ... as` aliased forms),
   `mod name;` file modules, `#[path]`, `#[link(...)]`,
   `#[debugger_visualizer]`, `asm!`/`global_asm!`, `extern crate`, `paste`,
   or soroban-sdk's `contractimport!`/`contractfile!`, which read files. Each
   rejection is returned as a positioned diagnostic explaining why.
2. **Fixed build.** Only `src/lib.rs` comes from the request. `Cargo.toml` is
   fixed (one dependency, no build script, fixed profile); `Cargo.lock` is
   fixed; the build is `cargo build --offline --locked` against crates fetched
   when the image was built, so a request cannot add dependencies or reach the
   network through cargo. The build sees a minimal environment (no inherited
   variables beyond `PATH`, `HOME` and the toolchain paths).
3. **Limits.** 64 KiB / 3000-line source; 160 KiB body; 60 s compile and 10 s
   run, enforced by killing the whole process group; capped compiler and
   simulator output; at most `BUILD_SLOTS` builds at once with a short queue,
   then 429; per-IP rate limit; per-slot work directories emptied before and
   after every build. A closed request aborts its build.
4. **Process.** Runs as an unprivileged user (uid 10001). The template and API
   code are read-only to that user. Compiler error text is scrubbed of server
   paths. CORS is limited to `ALLOWED_ORIGINS`.

What is **not** covered, honestly:

- **Network.** The container cannot run with `--network none`: it serves HTTP.
  Builds are offline by configuration, not by kernel enforcement, and compiled
  contracts only ever run inside the Soroban VM. Still, cargo and rustc share
  the container's network namespace. If your host supports it, deny the
  container all egress (it needs none after the image is built).
- **Compiler and proc-macro bugs.** The source policy is a deny list over a
  lexical scan, not a Rust parser. A rustc bug, or an unforeseen way to reach a
  file-reading macro through soroban-sdk's dependency graph, would bypass it.
  soroban-sdk's own proc macros run inside the build with the service user's
  permissions. The service user can read what any unprivileged user can read in
  the image, so keep the image free of secrets.
- **Resource exhaustion inside the limits.** A const-evaluation loop or a macro
  expansion bomb can use a full CPU and a lot of memory for up to 60 s per slot.
  Container memory, CPU and pids limits are the backstop; set them.
- **Shared cache.** All builds share the warmed cargo home and per-slot target
  directories, writable by the service user. A build cannot run code to tamper
  with them, but they are not isolated per request.
- **Rate limits are per process and per IP**, kept in memory. Behind several
  replicas, or against many IPs, they are a speed bump, not a quota.
- **erst-sim** runs with the same user and limits. It executes only WASM inside
  soroban-env-host's metered VM, with its own wall-clock timeout.

For stronger isolation, run each build in a throwaway gVisor or Firecracker
sandbox (for example Cloud Run's gen1 runtime or Fly Machines), or put
`bwrap --unshare-all` around the cargo call where user namespaces are allowed.
