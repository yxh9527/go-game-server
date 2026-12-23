#!/usr/bin/env bash
# Deobfuscate + unpack a PG slot Cocos game bundle with webcrack.
#
#   ./deobfuscate.sh <game-bundle.js> <out-dir>
#
# Pinned version: the string-table decoder and module splitting are sensitive to
# obfuscator changes. Bump deliberately and re-check that the output contains both
# `givenName:` and `.api(` before trusting it.
set -euo pipefail

IN="${1:?Usage: deobfuscate.sh <game-bundle.js> <out-dir>}"
OUT="${2:?Usage: deobfuscate.sh <game-bundle.js> <out-dir>}"
WEBCRACK_VERSION="${WEBCRACK_VERSION:-2.16.0}"
# A root-owned shared npm cache (or a read-only HOME) breaks `npx`; keep our own.
export npm_config_cache="${npm_config_cache:-${TMPDIR:-/tmp}/pg-slot-proto-npm-cache}"

rm -rf "$OUT"
npx -y "webcrack@${WEBCRACK_VERSION}" "$IN" -o "$OUT"

BUNDLE="$OUT/deobfuscated.js"
if [[ ! -f "$BUNDLE" ]]; then
  echo "webcrack did not produce $BUNDLE" >&2
  exit 1
fi

if ! grep -q 'givenName:' "$BUNDLE" || ! grep -q '\.api(' "$BUNDLE"; then
  echo "Decode looks incomplete: no givenName/.api. The obfuscation changed; inspect $OUT." >&2
  exit 2
fi

echo "deobfuscated: $BUNDLE"
echo "module files: $(find "$OUT" -maxdepth 1 -name '*.js' | wc -l | tr -d ' ')"
