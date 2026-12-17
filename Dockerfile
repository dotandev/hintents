# Stage 1: Build Rust simulator
FROM --platform=$BUILDPLATFORM rust:alpine AS builder-rust

ARG TARGETPLATFORM
ARG BUILDPLATFORM
ARG TARGETARCH

WORKDIR /app/simulator

# Copy Rust project files
COPY simulator/Cargo.toml simulator/Cargo.lock ./
COPY simulator/src ./src
# The simulator embeds the IPC JSON schemas with include_str!("../../../docs/schema/…"),
# which resolves to /app/docs/schema from /app/simulator/src/ipc.
COPY docs/schema/*.json /app/docs/schema/

# Install build dependencies for cross-compilation
# clang and lld are used as cross-linkers
# Build release binary (statically linked by default on Alpine)
# We use cross-compilation if TARGETARCH is arm64 to keep build times fast
RUN apk add --no-cache musl-dev gcc clang lld llvm && \
  if [ "$TARGETARCH" = "arm64" ]; then \
  rustup target add aarch64-unknown-linux-musl && \
  CC_aarch64_unknown_linux_musl=clang \
  AR_aarch64_unknown_linux_musl=llvm-ar \
  CFLAGS_aarch64_unknown_linux_musl="--target=aarch64-unknown-linux-musl" \
  CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=clang \
  RUSTFLAGS="-C linker=clang -C link-arg=-fuse-ld=lld -C link-arg=--target=aarch64-unknown-linux-musl -C target-feature=+crt-static" \
  cargo build --release --target aarch64-unknown-linux-musl && \
  mkdir -p target/release && cp target/aarch64-unknown-linux-musl/release/erst-sim target/release/erst-sim; \
  else \
  cargo build --release; \
  fi

# Stage 2: Build Go CLI
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS builder-go

ARG TARGETPLATFORM
ARG BUILDPLATFORM
ARG TARGETOS
ARG TARGETARCH

WORKDIR /app

# Copy Go dependency files
COPY go.mod go.sum ./
RUN go mod download

# Copy Go source
COPY . .

# Build Go binary statically for target architecture
ARG VERSION=0.0.0-dev
ENV CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH}
RUN go build -trimpath \
  -ldflags="-s -w -X github.com/dotandev/hintents/internal/version.Version=${VERSION}" \
  -o erst ./cmd/erst

# Stage 3: Final Runtime Image
FROM alpine:latest

ARG VERSION
ARG COMMIT_SHA
ARG BUILD_DATE

LABEL org.opencontainers.image.title="erst"
LABEL org.opencontainers.image.description="Erst: glass-box debugging for Stellar Soroban smart contracts (CLI + simulator)"
LABEL org.opencontainers.image.version="${VERSION}"
LABEL org.opencontainers.image.revision="${COMMIT_SHA}"
LABEL org.opencontainers.image.created="${BUILD_DATE}"
LABEL org.opencontainers.image.source="https://github.com/dotandev/hintents"
LABEL org.opencontainers.image.licenses="Apache-2.0"

# Install runtime dependencies
RUN apk add --no-cache ca-certificates && \
  adduser -D -u 10001 erst

# erst and erst-sim sit side by side on PATH, so erst finds the simulator
# from any working directory (mount your project at /work).
COPY --from=builder-go /app/erst /usr/local/bin/erst
COPY --from=builder-rust /app/simulator/target/release/erst-sim /usr/local/bin/erst-sim

USER erst
WORKDIR /work

ENTRYPOINT ["erst"]
CMD ["--help"]
