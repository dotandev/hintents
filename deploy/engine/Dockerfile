# Copyright 2026 Erst Users
# SPDX-License-Identifier: Apache-2.0
#
# The Erst engine API (`erst serve`) for hosting, e.g. on Render. It is the
# released CLI image with `serve` as its command: nothing is compiled here,
# so the build fits any free builder. Bump ERST_VERSION with each release.

ARG ERST_VERSION=0.1.2
FROM ghcr.io/dotandev/hintents:${ERST_VERSION}

# The image's entrypoint is `erst`. `serve` listens on $PORT when it is set.
# mainnet.sorobanrpc.com serves the ledger history replays need.
CMD ["serve", "--networks", "mainnet,testnet", "--mainnet-rpc", "https://mainnet.sorobanrpc.com", "--allowed-origins", "https://guard.erstt.xyz,https://explorer.erstt.xyz", "--trust-proxy", "--max-concurrent", "1"]
