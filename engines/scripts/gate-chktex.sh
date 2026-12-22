#!/usr/bin/env bash
# gate-chktex.sh <dir> -- the gate for a ChkTeX module that build-chktex.sh made in <dir>, then its
# installation into engines/dist, the one way it gets there (docs/04 §11).
#
#   MPTIKZ_DIR=... engines/scripts/gate-chktex.sh engines/build/chktex/out
#
# 1. The files: chktex.mjs, chktex.wasm, chktexrc, chktex-notice.txt and chktex.json in <dir>;
#    chktex.wasm, chktex.mjs and chktexrc are the `chktex` lines of engines/SOURCES.lock, and
#    chktex.json is their record (buildId, mjsSha256, chktexrcSha256, noticeSha256).
# 2. gate-chktex.ts: the module's imports and glue (nothing but file calls on its own memory), its
#    chktexrc against TeX Live's, and every made-up document of engines/test/chktex checked by the
#    module through the app's runner and by TeX Live's native chktex (read-only, if installed): the
#    same warnings at the same lines and columns; and against the recorded outputs.
# 3. The tests that run the module, on this one (TEXFORGE_CHKTEX_DIR=<dir>): the runner, the
#    worker and its time limit, main's answer (packages/app/test/chktex.test.ts).
# 4. What engines/dist holds of ChkTeX is moved to engines/build/chktex/dist-backup-<time>, and the
#    five files are copied in.
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
[ $# -eq 1 ] || { echo "usage: $0 <dir with chktex.mjs, chktex.wasm, chktexrc, chktex-notice.txt, chktex.json>" >&2; exit 2; }
DIR="$(cd "$1" && pwd)"
DIST="$ENG/dist"
DIST_REAL="$(cd "$DIST" 2>/dev/null && pwd -P || echo "$DIST")"
case "$(cd "$DIR" && pwd -P)/" in "$DIST_REAL/"*) echo "error: the gate takes a module from outside engines/dist" >&2; exit 1 ;; esac
FILES=(chktex.mjs chktex.wasm chktexrc chktex-notice.txt chktex.json)

# ---- 1. the files -------------------------------------------------------------------------------
for f in "${FILES[@]}"; do
  [ -s "$DIR/$f" ] || { echo "error: $DIR/$f is missing" >&2; exit 1; }
done
sum_of() { shasum -a 256 "$1" | cut -c1-64; }
for f in chktex.wasm chktex.mjs chktexrc; do
  s="$(sum_of "$DIR/$f")"
  l="$(awk -v f="$f" '$1 == "chktex" && $3 == f { print $2; exit }' "$ENG/SOURCES.lock")"
  [ "$s" = "$l" ] || { echo "error: $f is $s, SOURCES.lock pins ${l:-nothing}" >&2; exit 1; }
done
grep -q "\"buildId\": \"$(sum_of "$DIR/chktex.wasm")\"" "$DIR/chktex.json" || { echo "error: chktex.json is not this module's record" >&2; exit 1; }
grep -q "\"mjsSha256\": \"$(sum_of "$DIR/chktex.mjs")\"" "$DIR/chktex.json" || { echo "error: chktex.json does not record this chktex.mjs" >&2; exit 1; }
grep -q "\"chktexrcSha256\": \"$(sum_of "$DIR/chktexrc")\"" "$DIR/chktex.json" || { echo "error: chktex.json does not record this chktexrc" >&2; exit 1; }
grep -q "\"noticeSha256\": \"$(sum_of "$DIR/chktex-notice.txt")\"" "$DIR/chktex.json" || { echo "error: chktex.json does not record this chktex-notice.txt" >&2; exit 1; }
echo "==> chktex.wasm $(sum_of "$DIR/chktex.wasm"), chktex.mjs and chktexrc as SOURCES.lock pins them"

# ---- 2. against native ChkTeX ---------------------------------------------------------------------
mkdir -p "$ENG/build/chktex"
cd "$ROOT"
node --no-warnings "$ENG/scripts/gate-chktex.ts" "$DIR" "$ENG/build/chktex/gate" || { echo "error: the module differs from ChkTeX (above); engines/dist is unchanged" >&2; exit 1; }

# ---- 3. the tests ---------------------------------------------------------------------------------
export TEXFORGE_CHKTEX_DIR="$DIR"
export TEXFORGE_DATA_DIR="${TEXFORGE_DATA_DIR:-$ENG/build/chktex/gate-data}"
mkdir -p "$TEXFORGE_DATA_DIR"
log="$ENG/build/chktex/gate.log"
status=0
npx vitest run packages/app/test/chktex.test.ts > "$log" 2>&1 || status=$?
grep -E '^ +(Test Files|Tests) ' "$log" || true
# with TEXFORGE_CHKTEX_DIR set no test may be skipped: each one ran on this module
if grep -E '^ +Tests ' "$log" | grep -q skipped; then echo "error: tests were skipped" >&2; status=1; fi
[ "$status" = 0 ] || { grep -E 'FAIL|×' "$log" | head -20; echo "error: the tests failed on this module (log: $log); engines/dist is unchanged" >&2; exit 1; }

# ---- 4. install ---------------------------------------------------------------------------------
mkdir -p "$DIST"
if ls "$DIST"/chktex* >/dev/null 2>&1; then
  backup="$ENG/build/chktex/dist-backup-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$backup"
  mv "$DIST"/chktex* "$backup"/ 2>/dev/null || true
  echo "==> the previous module is in $backup"
fi
for f in "${FILES[@]}"; do cp "$DIR/$f" "$DIST/"; done
echo "==> engines/dist: ${FILES[*]}"
