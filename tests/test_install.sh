#!/usr/bin/env bash
# Copyright 2026 Erst Users
# SPDX-License-Identifier: Apache-2.0
#
# Tests for install.sh and scripts/render-homebrew-formula.sh.
#
# A stub `curl` on PATH serves a fake release from a temp directory, so the
# installer runs end to end without network access.
#
# Run locally with:
#   bash tests/test_install.sh

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

pass() { echo "PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL + 1)); }

case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) echo "SKIP: unsupported OS"; exit 0 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) ARCH=amd64 ;;
  arm64 | aarch64) ARCH=arm64 ;;
  *) echo "SKIP: unsupported arch"; exit 0 ;;
esac
ASSET="erst_${OS}_${ARCH}.tar.gz"

sha() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Fake release: erst and the simulators are stubs.
make_release() {
  versioned="${1:-yes}"
  rm -rf "$WORK/rel" "$WORK/stage"
  mkdir -p "$WORK/rel" "$WORK/stage"
  printf '#!/bin/sh\necho "erst version 9.9.9"\n' > "$WORK/stage/erst"
  printf '#!/bin/sh\necho erst-sim\n' > "$WORK/stage/erst-sim"
  chmod +x "$WORK/stage/erst" "$WORK/stage/erst-sim"
  if [ "$versioned" = yes ]; then
    printf '#!/bin/sh\necho erst-sim-p29\n' > "$WORK/stage/erst-sim-p29"
    chmod +x "$WORK/stage/erst-sim-p29"
    tar -czf "$WORK/rel/$ASSET" -C "$WORK/stage" erst erst-sim erst-sim-p29
  else
    tar -czf "$WORK/rel/$ASSET" -C "$WORK/stage" erst erst-sim
  fi
  (cd "$WORK/rel" && sha "$ASSET" > SHA256SUMS)
}

# Stub curl: copy https://mirror.test/<file> from $WORK/rel.
mkdir -p "$WORK/shim"
cat > "$WORK/shim/curl" <<EOF
#!/bin/sh
out=""
while [ \$# -gt 1 ]; do
  case "\$1" in
    -o) out="\$2"; shift 2 ;;
    --proto) shift 2 ;;
    *) shift ;;
  esac
done
src="$WORK/rel/\${1##*/}"
[ -f "\$src" ] || exit 22
cp "\$src" "\$out"
EOF
chmod +x "$WORK/shim/curl"

run_install() {
  PATH="$WORK/shim:$PATH" ERST_DOWNLOAD_BASE=https://mirror.test ERST_INSTALL_DIR="$1" \
    sh "$ROOT/install.sh" > "$WORK/out.txt" 2>&1
}

# 1. Happy path installs the CLI and both simulators, executable.
make_release
if run_install "$WORK/dest1" && [ -x "$WORK/dest1/erst" ] && [ -x "$WORK/dest1/erst-sim" ] && [ -x "$WORK/dest1/erst-sim-p29" ]; then
  pass "installs default and protocol-29 simulators"
else
  fail "installs default and protocol-29 simulators"; cat "$WORK/out.txt"
fi

# 2. Archives from older releases without a protocol-specific binary still install.
make_release no
mkdir -p "$WORK/dest-legacy"
printf 'stale protocol binary\n' > "$WORK/dest-legacy/erst-sim-p29"
if run_install "$WORK/dest-legacy" && [ -x "$WORK/dest-legacy/erst" ] && [ -x "$WORK/dest-legacy/erst-sim" ] && [ ! -e "$WORK/dest-legacy/erst-sim-p29" ]; then
  pass "installs legacy archives without protocol-specific simulators"
else
  fail "installs legacy archives without protocol-specific simulators"; cat "$WORK/out.txt"
fi

# 3. Checksum mismatch installs nothing.
make_release
echo tampered >> "$WORK/rel/$ASSET"
if ! run_install "$WORK/dest2" && [ ! -e "$WORK/dest2/erst" ] && grep -q "checksum mismatch" "$WORK/out.txt"; then
  pass "rejects a tampered archive"
else
  fail "rejects a tampered archive"; cat "$WORK/out.txt"
fi

# 4. Missing release fails with guidance.
rm -rf "$WORK/rel"; mkdir -p "$WORK/rel"
if ! run_install "$WORK/dest3" && grep -q "build from source" "$WORK/out.txt"; then
  pass "explains a missing release"
else
  fail "explains a missing release"; cat "$WORK/out.txt"
fi

# 5. Asset absent from SHA256SUMS is rejected.
make_release
: > "$WORK/rel/SHA256SUMS"
if ! run_install "$WORK/dest4" && grep -q "not listed in SHA256SUMS" "$WORK/out.txt"; then
  pass "rejects an asset missing from SHA256SUMS"
else
  fail "rejects an asset missing from SHA256SUMS"; cat "$WORK/out.txt"
fi

# 6. Formula renders with every platform checksum.
SUMS="$WORK/sums"
: > "$SUMS"
for a in darwin_arm64 darwin_amd64 linux_arm64 linux_amd64; do
  printf '%064d  erst_%s.tar.gz\n' 0 "$a" >> "$SUMS"
done
if bash "$ROOT/scripts/render-homebrew-formula.sh" v1.2.3 "$SUMS" > "$WORK/erst.rb" \
  && grep -q 'version "1.2.3"' "$WORK/erst.rb" \
  && grep -q 'bin.install "erst", "erst-sim", "erst-sim-p29"' "$WORK/erst.rb" \
  && [ "$(grep -c 'sha256 "' "$WORK/erst.rb")" -eq 4 ]; then
  pass "renders the Homebrew formula"
else
  fail "renders the Homebrew formula"
fi
if command -v ruby >/dev/null 2>&1; then
  if ruby -c "$WORK/erst.rb" > /dev/null; then pass "formula is valid Ruby"; else fail "formula is valid Ruby"; fi
fi

# 7. Formula refuses to render with a missing checksum.
grep -v linux_amd64 "$SUMS" > "$WORK/sums2"
if ! bash "$ROOT/scripts/render-homebrew-formula.sh" v1.2.3 "$WORK/sums2" > /dev/null 2>&1; then
  pass "formula requires every platform checksum"
else
  fail "formula requires every platform checksum"
fi

echo ""
echo "Results: ${PASS} passed, ${FAIL} failed."
[ "$FAIL" -eq 0 ]
