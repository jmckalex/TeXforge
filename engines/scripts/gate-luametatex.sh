#!/usr/bin/env bash
# gate-luametatex.sh <dir> -- the gate for a tfluametatex that build-luametatex.sh made in <dir>
# (TF_OUT), then its installation into engines/dist, the one way it gets there (docs/20-context.md).
#
#   TF_OUT=/tmp/lmtx bash engines/scripts/build-luametatex.sh
#   bash engines/scripts/gate-luametatex.sh /tmp/lmtx
#
# 1. The files: <dir>/tfluametatex.{mjs,wasm,json}, tfluametatex-notice.txt and tf-lmtx.lua; the
#    module's sha256 is the `luametatex` line of engines/SOURCES.lock and tfluametatex.json's
#    buildId; tf-lmtx.lua is engines/src's and the record's; the module cannot reach child_process.
# 2. The runs (gate-luametatex.ts): each made-up document of engines/test/context typeset twice by
#    the module through core's ContextJob, clock fixed, byte-identical; and against TeX Live's own
#    `context` (same version, same dates), identical in qpdf's QDF form once what native ConTeXt
#    makes at random is masked. Needs a TeX Live with ConTeXt LMTX, `context` and `qpdf` on PATH.
#    Scratch: TF_GATE_SCRATCH, default a new temporary folder.
# 3. The five files are copied into engines/dist. A tfluametatex already there is never replaced:
#    the gate stops (take the old one out by hand first).
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
[ $# -eq 1 ] || { echo "usage: $0 <dir with tfluametatex.mjs, .wasm, .json, -notice.txt>" >&2; exit 2; }
DIR="$(cd "$1" && pwd)"
DIST="$ENG/dist"
case "$DIR/" in "$DIST/"*) echo "error: the gate takes a module from outside engines/dist" >&2; exit 1 ;; esac
FILES=(tfluametatex.mjs tfluametatex.wasm tfluametatex.json tfluametatex-notice.txt tf-lmtx.lua)

# ---- 1. the files -------------------------------------------------------------------------------
for f in "${FILES[@]}"; do [ -s "$DIR/$f" ] || { echo "error: $DIR/$f is missing" >&2; exit 1; }; done
sum="$(shasum -a 256 "$DIR/tfluametatex.wasm" | cut -c1-64)"
locked="$(awk '$1 == "luametatex" { print $2; exit }' "$ENG/SOURCES.lock")"
[ "$sum" = "$locked" ] || { echo "error: tfluametatex.wasm is $sum, SOURCES.lock pins ${locked:-nothing}" >&2; exit 1; }
grep -q "\"buildId\": \"$sum\"" "$DIR/tfluametatex.json" || { echo "error: tfluametatex.json is not this module's record" >&2; exit 1; }
if grep -q "child_process" "$DIR/tfluametatex.mjs"; then echo "error: tfluametatex.mjs can reach child_process" >&2; exit 1; fi
cmp -s "$DIR/tf-lmtx.lua" "$ENG/src/tf-lmtx.lua" || { echo "error: $DIR/tf-lmtx.lua is not engines/src/tf-lmtx.lua" >&2; exit 1; }
lua_sum="$(shasum -a 256 "$DIR/tf-lmtx.lua" | cut -c1-64)"
grep -q "\"luaModuleSha256\": \"$lua_sum\"" "$DIR/tfluametatex.json" || { echo "error: tfluametatex.json was not made with this tf-lmtx.lua" >&2; exit 1; }
echo "==> tfluametatex.wasm $sum, as SOURCES.lock pins it ($(wc -c < "$DIR/tfluametatex.wasm" | tr -d ' ') bytes)"

# ---- 2. the runs --------------------------------------------------------------------------------
command -v context > /dev/null || { echo "error: no context on PATH (TeX Live's ConTeXt)" >&2; exit 1; }
command -v qpdf > /dev/null || { echo "error: no qpdf on PATH" >&2; exit 1; }
SCRATCH="${TF_GATE_SCRATCH:-$(mktemp -d "${TMPDIR:-/tmp}/gate-luametatex.XXXXXX")}"
mkdir -p "$SCRATCH"
echo "==> runs in $SCRATCH"
(cd "$ROOT" && node --no-warnings engines/scripts/gate-luametatex.ts "$DIR" "$SCRATCH")

# ---- 3. installation ----------------------------------------------------------------------------
for f in "${FILES[@]}"; do
  if [ -e "$DIST/$f" ] || [ -L "$DIST/$f" ]; then echo "error: $DIST/$f is already there: not replaced" >&2; exit 1; fi
done
for f in "${FILES[@]}"; do cp "$DIR/$f" "$DIST/$f"; done
echo "==> installed in $DIST: ${FILES[*]}"
