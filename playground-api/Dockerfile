# Copyright 2026 Erst Users
# SPDX-License-Identifier: Apache-2.0
#
# Erst playground API: compiles a Soroban contract (soroban-sdk 27.0.6,
# wasm32v1-none) and runs one function through erst-sim.
#
#   docker build -t erst-playground-api playground-api
#   docker run --rm -p 8080:8080 erst-playground-api
#
# See README.md for the sandbox model and the recommended run flags.

ARG RUST_VERSION=1.91.1
ARG NODE_VERSION=24
ARG ERST_VERSION=v0.1.1

# ---------- erst-sim from the release archive ----------
FROM debian:bookworm-slim AS erst-sim
ARG ERST_VERSION
ARG TARGETARCH
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /dl
# The archive is checked against the release's SHA256SUMS before use. It is
# extracted whole: release archives store members as ./erst-sim, which GNU tar
# does not match against the bare name erst-sim.
RUN set -eu; \
    asset="erst_linux_${TARGETARCH:-amd64}.tar.gz"; \
    base="https://github.com/dotandev/hintents/releases/download/${ERST_VERSION}"; \
    curl -fsSLO "${base}/${asset}"; \
    curl -fsSLO "${base}/SHA256SUMS"; \
    grep " ${asset}\$" SHA256SUMS > expected; \
    test -s expected; \
    sha256sum -c expected; \
    tar -xzf "${asset}"; \
    test -f erst-sim; \
    chmod 0755 erst-sim

# ---------- API (TypeScript -> JavaScript) ----------
FROM node:${NODE_VERSION}-bookworm-slim AS api
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
# npm ci installs exactly what the lockfile pins; --ignore-scripts because
# nothing in this tree needs an install hook.
RUN npm ci --ignore-scripts
COPY src ./src
RUN npx tsc -p tsconfig.json \
 && npm prune --omit=dev --ignore-scripts

FROM node:${NODE_VERSION}-bookworm-slim AS node-bin

# ---------- runtime: rust toolchain + warmed, offline cargo cache ----------
FROM rust:${RUST_VERSION}-slim-bookworm
ARG BUILD_SLOTS=2

COPY --from=node-bin /usr/local/bin/node /usr/local/bin/node

# soroban-sdk >= 23 targets wasm32v1-none (Rust >= 1.84; soroban-sdk 27
# needs >= 1.91): the MVP feature set the Soroban VM accepts, without the
# newer features recent wasm32-unknown-unknown builds emit by default.
RUN rustup target add wasm32v1-none \
 && useradd --system --uid 10001 --create-home --home-dir /home/play --shell /usr/sbin/nologin play \
 && mkdir -p /opt/playground/cargo-home /opt/playground/slots \
 && chown -R play:play /opt/playground

ENV CARGO_HOME=/opt/playground/cargo-home \
    PATH=/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin \
    TEMPLATE_DIR=/opt/playground/template \
    SLOTS_DIR=/opt/playground/slots \
    BUILD_SLOTS=${BUILD_SLOTS} \
    ERST_SIM_BIN=/usr/local/bin/erst-sim \
    WASM_TARGET=wasm32v1-none \
    CARGO_TERM_COLOR=never \
    CARGO_INCREMENTAL=0 \
    NODE_ENV=production \
    PORT=8080

COPY --chown=play:play template/ /opt/playground/template/

USER play
WORKDIR /opt/playground/template

# 1. Resolve and fetch every crate once, at image build time. This is the
#    only step with network access. A committed template/Cargo.lock is used
#    as-is; without one, cargo resolves it here (see README). Fetch for all
#    targets, not only wasm32v1-none: proc macros and their dependencies
#    (ahash and others) build for the host, and the offline build needs them.
RUN if [ ! -f Cargo.lock ]; then cargo generate-lockfile; fi \
 && cargo fetch --locked

# 2. Warm one target directory per build slot, building from the same
#    per-slot work path request builds use, so requests only recompile the
#    user's crate. Slot 0 is built from scratch; the others start from a
#    copy and rebuild whatever cargo decides it cannot reuse.
RUN set -eu; \
    for s in $(seq 0 $((BUILD_SLOTS - 1))); do \
      work="/opt/playground/slots/$s/work"; \
      mkdir -p "$work/src"; \
      cp Cargo.toml Cargo.lock "$work/"; cp src/lib.rs "$work/src/"; \
      if [ "$s" -gt 0 ]; then cp -a /opt/playground/slots/0/target "/opt/playground/slots/$s/target"; fi; \
      (cd "$work" && CARGO_TARGET_DIR="/opt/playground/slots/$s/target" \
        cargo build --offline --locked --release --target wasm32v1-none); \
      rm -rf "$work"; \
    done

USER root
COPY --from=erst-sim /dl/erst-sim /usr/local/bin/erst-sim
COPY --from=api /app/node_modules /app/node_modules
COPY --from=api /app/dist /app/dist
COPY --from=api /app/package.json /app/package.json
# From here on the template and the API code are read-only reference data;
# only slots/ and the cargo home (package-cache lock) stay writable by the
# service user.
RUN chown -R root:root /opt/playground/template /app \
 && chmod -R a-w /opt/playground/template

USER play
WORKDIR /app
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/server.js"]
