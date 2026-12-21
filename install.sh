#!/bin/sh
# Copyright 2026 Erst Users
# SPDX-License-Identifier: Apache-2.0
#
# Install Erst (the erst CLI and the erst-sim simulator) from GitHub releases.
#
#   curl -fsSL https://raw.githubusercontent.com/dotandev/hintents/main/install.sh | sh
#
# Environment:
#   ERST_VERSION      Release tag to install (default: latest), e.g. v1.0.0
#   ERST_INSTALL_DIR  Where to put the binaries (default: /usr/local/bin if
#                     writable, otherwise ~/.local/bin)
#   ERST_DOWNLOAD_BASE  Base URL holding the release assets, for mirrors
#                     (default: the GitHub release for ERST_VERSION)
#
# The script never uses sudo. Every download is checked against the release's
# SHA256SUMS before anything is installed.

set -eu

REPO="dotandev/hintents"
VERSION="${ERST_VERSION:-latest}"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'erst install: %s\n' "$*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "'$1' is required but not installed"
}

need uname
need tar
need mktemp
if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -q --https-only -O "$2" "$1"; }
else
  fail "curl or wget is required"
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | awk '{print $1}'; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | awk '{print $1}'; }
else
  fail "sha256sum or shasum is required to verify the download"
fi

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  MINGW* | MSYS* | CYGWIN*)
    fail "on Windows, download erst_windows_amd64.zip from https://github.com/${REPO}/releases" ;;
  *) fail "unsupported operating system: $(uname -s)" ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "unsupported architecture: $(uname -m)" ;;
esac

asset="erst_${os}_${arch}.tar.gz"
if [ -n "${ERST_DOWNLOAD_BASE:-}" ]; then
  base="${ERST_DOWNLOAD_BASE%/}"
elif [ "$VERSION" = "latest" ]; then
  base="https://github.com/${REPO}/releases/latest/download"
else
  base="https://github.com/${REPO}/releases/download/${VERSION}"
fi

if [ -n "${ERST_INSTALL_DIR:-}" ]; then
  dest="$ERST_INSTALL_DIR"
elif [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
  dest=/usr/local/bin
else
  dest="$HOME/.local/bin"
fi

tmp=$(mktemp -d 2>/dev/null || mktemp -d -t erst)
trap 'rm -rf "$tmp"' EXIT INT TERM

say "Downloading Erst ${VERSION} for ${os}/${arch}..."
if ! fetch "${base}/${asset}" "${tmp}/${asset}"; then
  fail "could not download ${base}/${asset}
No release matches. See https://github.com/${REPO}/releases, or build from source:
  https://github.com/${REPO}#install"
fi
fetch "${base}/SHA256SUMS" "${tmp}/SHA256SUMS" || fail "could not download SHA256SUMS"

expected=$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1 }' "${tmp}/SHA256SUMS")
[ -n "$expected" ] || fail "${asset} is not listed in SHA256SUMS"
actual=$(sha256 "${tmp}/${asset}")
[ "$expected" = "$actual" ] || fail "checksum mismatch for ${asset} (expected ${expected}, got ${actual})"

# Extract the whole archive: members are stored as ./erst and ./erst-sim,
# which GNU tar does not match against the bare names.
mkdir -p "${tmp}/pkg"
tar -xzf "${tmp}/${asset}" -C "${tmp}/pkg" || fail "could not extract ${asset}"
for bin in erst erst-sim; do
  [ -f "${tmp}/pkg/${bin}" ] || fail "archive is missing ${bin}"
done
installed="erst and erst-sim"
if [ -f "${tmp}/pkg/erst-sim-p29" ]; then
  installed="erst, erst-sim, and erst-sim-p29"
fi

mkdir -p "$dest" || fail "cannot create ${dest}; set ERST_INSTALL_DIR to a writable directory"
for bin in erst erst-sim; do
  # Write to a temporary name and rename, so a running erst is never
  # replaced with a half-written file.
  cp "${tmp}/pkg/${bin}" "${dest}/.${bin}.new" || fail "cannot write to ${dest}; set ERST_INSTALL_DIR to a writable directory"
  chmod 755 "${dest}/.${bin}.new"
  mv -f "${dest}/.${bin}.new" "${dest}/${bin}"
done
if [ -f "${tmp}/pkg/erst-sim-p29" ]; then
  cp "${tmp}/pkg/erst-sim-p29" "${dest}/.erst-sim-p29.new" || fail "cannot write to ${dest}; set ERST_INSTALL_DIR to a writable directory"
  chmod 755 "${dest}/.erst-sim-p29.new"
  mv -f "${dest}/.erst-sim-p29.new" "${dest}/erst-sim-p29"
else
  rm -f "${dest}/erst-sim-p29"
fi

say "Installed ${installed} to ${dest}"
"${dest}/erst" version 2>/dev/null | tail -n 1 || true

case ":${PATH}:" in
  *":${dest}:"*) ;;
  *)
    say ""
    say "${dest} is not on your PATH. Add it with:"
    say "  export PATH=\"${dest}:\$PATH\""
    ;;
esac

say ""
say "Next: erst doctor"
say "Use from an AI agent: erst mcp --print-config"
