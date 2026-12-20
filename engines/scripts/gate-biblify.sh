#!/usr/bin/env bash
# gate-biblify.sh <dir> -- the gate for a biblify.wasm that build-biblify.sh made in <dir>, then
# its installation into engines/dist, the one way a module gets there (handover/biblify.md).
#
#   engines/scripts/gate-biblify.sh engines/build/biblify/out
#
# 1. The files: <dir>/biblify.wasm, biblify-notice.txt and biblify.json; the module's sha256 is the
#    `biblify` line of engines/SOURCES.lock and biblify.json's buildId, the notice's is its
#    noticeSha256.
# 2. The tests that run biblify, on this module (TEXFORGE_BIBLIFY=<dir>/biblify.wasm), one file at
#    a time: texdist's biblify.test.ts (byte-identical .bbl against native bibtex, biber and
#    citeproc-lua; the host functions; the runner), tools.test.ts (the bibliography tools) and
#    native-windows.test.ts, and core's integration tools.test.ts, outside.test.ts and beta.test.ts
#    (whole documents with BibTeX and biber through the rerun loop). They need MPTIKZ_DIR (makeindex
#    and the old BibTeX route) and a TeX Live; TEXFORGE_DATA_DIR defaults to a scratch folder.
# 3. What engines/dist holds of biblify is moved to engines/build/biblify/dist-backup-<time>, and
#    the three files are copied in.
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
[ $# -eq 1 ] || { echo "usage: $0 <dir with biblify.wasm, biblify-notice.txt, biblify.json>" >&2; exit 2; }
DIR="$(cd "$1" && pwd)"
DIST="$ENG/dist"
case "$DIR/" in "$DIST/"*) echo "error: the gate takes a module from outside engines/dist" >&2; exit 1 ;; esac

# ---- 1. the files -------------------------------------------------------------------------------
for f in biblify.wasm biblify-notice.txt biblify.json; do
  [ -s "$DIR/$f" ] || { echo "error: $DIR/$f is missing" >&2; exit 1; }
done
sum="$(shasum -a 256 "$DIR/biblify.wasm" | cut -c1-64)"
locked="$(awk '$1 == "biblify" { print $2; exit }' "$ENG/SOURCES.lock")"
[ "$sum" = "$locked" ] || { echo "error: biblify.wasm is $sum, SOURCES.lock pins ${locked:-nothing}" >&2; exit 1; }
grep -q "\"buildId\": \"$sum\"" "$DIR/biblify.json" || { echo "error: biblify.json is not this module's record" >&2; exit 1; }
notice="$(shasum -a 256 "$DIR/biblify-notice.txt" | cut -c1-64)"
grep -q "\"noticeSha256\": \"$notice\"" "$DIR/biblify.json" || { echo "error: biblify-notice.txt is not the notice biblify.json records" >&2; exit 1; }
echo "==> biblify.wasm $sum, as SOURCES.lock pins it"

# ---- 2. the tests -------------------------------------------------------------------------------
[ -n "${MPTIKZ_DIR:-}" ] || { echo "error: set MPTIKZ_DIR (an mp-tikz-wasm checkout with dist/)" >&2; exit 1; }
export TEXFORGE_BIBLIFY="$DIR/biblify.wasm"
export TEXFORGE_DATA_DIR="${TEXFORGE_DATA_DIR:-$ENG/build/biblify/gate-data}"
mkdir -p "$TEXFORGE_DATA_DIR"
tests=(
  packages/texdist/test/biblify.test.ts
  packages/texdist/test/tools.test.ts
  packages/texdist/test/native-windows.test.ts
  packages/core/test/integration/tools.test.ts
  packages/core/test/integration/outside.test.ts
  packages/core/test/integration/beta.test.ts
)
cd "$ROOT"
log="$ENG/build/biblify/gate.log"
: > "$log"
for t in "${tests[@]}"; do
  echo "==> $t"
  status=0
  npx vitest run "$t" > "$log.one" 2>&1 || status=$?
  cat "$log.one" >> "$log"
  grep -E '^ +(Test Files|Tests) ' "$log.one" || true
  [ "$status" = 0 ] || { grep -E 'FAIL|×' "$log.one" | head -20; echo "error: $t failed on this module (log: $log); engines/dist is unchanged" >&2; exit 1; }
done
rm -f "$log.one"

# ---- 3. install ---------------------------------------------------------------------------------
mkdir -p "$DIST"
if ls "$DIST"/biblify.* >/dev/null 2>&1 || [ -e "$DIST/biblify-notice.txt" ]; then
  backup="$ENG/build/biblify/dist-backup-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$backup"
  mv "$DIST"/biblify.* "$DIST"/biblify-notice.txt "$backup"/ 2>/dev/null || true
  echo "==> the previous module is in $backup"
fi
cp "$DIR/biblify.wasm" "$DIR/biblify-notice.txt" "$DIR/biblify.json" "$DIST/"
echo "==> engines/dist: biblify.wasm $sum, biblify-notice.txt, biblify.json"
