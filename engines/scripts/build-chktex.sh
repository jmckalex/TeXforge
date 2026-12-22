#!/usr/bin/env bash
# build-chktex.sh -- build chktex.{mjs,wasm}: ChkTeX 1.7.9, the LaTeX lint, compiled to WebAssembly
# with Emscripten, for the editor's lint (docs/09 §7 "Lint", docs/04 §11).
#
#   bash engines/scripts/build-chktex.sh                       # into engines/build/chktex/out
#   TF_OUT=<dir> bash engines/scripts/build-chktex.sh          # into <dir>
#   MPTIKZ_DIR=... engines/scripts/gate-chktex.sh <dir>        # the gate, then engines/dist
#
# The source: ChkTeX's release tarball, pinned by its sha256 in engines/SOURCES.lock (`chktex-src`:
# sha256, file name, URL). CHKTEX_TARBALL=<file> names a copy; otherwise it is downloaded from the
# lock's URL into an empty folder of its own (<build>/download). Nothing in it is run: its sha256 is
# checked before it is unpacked (into <build>/src, emptied first), its `configure` is replaced by
# engines/src/chktex/config.h, and its chktexrc.in is turned into the global chktexrc by
# engines/scripts/chktex-rc.ts (as its MakeChkTeXRC.pl would; TeX Live's chktexrc is the same
# file). The five C files are compiled from here, with the tree only on the include path.
#
# No patches: ChkTeX runs no programs (no system, popen, exec or fork anywhere in it), and the
# module's file system is Emscripten's in-memory one (no NODEFS, no NODERAWFS), so the only files it
# can open are those its runner (packages/app/src/main/assist/chktex-run.ts) writes into that memory
# before it starts: the file to check, its .chktexrc files and the global chktexrc. What it writes
# (only with -o, which TeXforge never passes) stays in that memory and is dropped with the instance.
#
# The link (Emscripten, the version engines/SOURCES.lock pins): an ES module factory for Node
# (MODULARIZE, EXPORT_ES6, ENVIRONMENT=node), run with callMain and a fresh instance per check;
# memory grows to at most 64 MB (the limit of a check, besides its time limit in the runner); no
# eval in the glue (DYNAMIC_EXECUTION=0); only the module options the runner sets are read.
#
# Reproducible: fixed flags, no debug information, the build folders mapped out of the output
# (-ffile-prefix-map), SOURCE_DATE_EPOCH fixed; two builds in different folders are byte-identical.
# The result is checked against the lock's `chktex` lines (chktex.wasm, chktex.mjs, chktexrc);
# CHKTEX_UPDATE_LOCK=1 writes the new sums there instead (after a change to the flags or the pin).
#
# Writes <build> (TF_BUILD, default engines/build/chktex: download/, src/, obj/) and, in the output
# folder (TF_OUT, default <build>/out; never engines/dist, which only gate-chktex.sh writes):
#   chktex.mjs, chktex.wasm   the module
#   chktexrc                  the global chktexrc (SYSCONFDIR/chktexrc in the module: /chktex/chktexrc)
#   chktex-notice.txt         ChkTeX's copyright and licence notice, and where its source is
#   chktex.json               build id (sha256 of the wasm), the other files' sha256, source, flags, sizes
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCK="$ENG/SOURCES.lock"
export PATH="${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH"
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1714176000}"   # the release's date, 2024-04-27
JOBS="${JOBS:-2}"
B="${TF_BUILD:-$ENG/build/chktex}"
mkdir -p "$B"; B="$(cd "$B" && pwd)"
OUT="${TF_OUT:-$B/out}"
mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
case "$OUT/" in "$ENG/dist/"*) echo "error: build-chktex.sh does not write engines/dist; gate-chktex.sh installs a gated module" >&2; exit 1 ;; esac
DIST_REAL="$(cd "$ENG/dist" 2>/dev/null && pwd -P || true)"
case "$(cd "$OUT" && pwd -P)/" in "${DIST_REAL:-/nonexistent}/"*) echo "error: $OUT is engines/dist" >&2; exit 1 ;; esac

# ---- 0. the pinned inputs ------------------------------------------------------------------------
want_emcc="$(awk '$1 == "emsdk" { print $2 }' "$LOCK")"
have_emcc="$(emcc --version | sed -n '1s/.* \([0-9][0-9.]*\) .*/\1/p')"
[ "$have_emcc" = "$want_emcc" ] || { echo "error: emcc $have_emcc, SOURCES.lock wants $want_emcc" >&2; exit 1; }
read -r want_tar tar_name tar_url < <(awk '$1 == "chktex-src" { print $2, $3, $4 }' "$LOCK")
[ -n "${tar_url:-}" ] || { echo "error: engines/SOURCES.lock has no chktex-src line" >&2; exit 1; }
if [ -n "${CHKTEX_TARBALL:-}" ]; then
  TAR="$CHKTEX_TARBALL"
else
  TAR="$B/download/$tar_name"
  if [ ! -f "$TAR" ] || [ "$(shasum -a 256 "$TAR" | cut -c1-64)" != "$want_tar" ]; then
    rm -rf "$B/download"; mkdir -p "$B/download"
    echo "==> downloading $tar_url"
    curl -sSfL --proto '=https' --max-filesize 10000000 -o "$TAR" "$tar_url"
  fi
fi
got_tar="$(shasum -a 256 "$TAR" | cut -c1-64)"
[ "$got_tar" = "$want_tar" ] || { echo "error: $TAR is $got_tar, SOURCES.lock wants $want_tar" >&2; exit 1; }

# ---- 1. unpack ------------------------------------------------------------------------------------
rm -rf "$B/src" "$B/obj"; mkdir -p "$B/src" "$B/obj"
tar -xzf "$TAR" -C "$B/src" --no-same-owner --no-same-permissions
SRC="$B/src/${tar_name%.tar.gz}"
for f in ChkTeX.c FindErrs.c OpSys.c Resource.c Utility.c chktexrc.in COPYING; do
  [ -f "$SRC/$f" ] && [ ! -L "$SRC/$f" ] || { echo "error: $SRC/$f is missing or not a plain file" >&2; exit 1; }
done
echo "==> ChkTeX from $tar_name ($got_tar)"

# ---- 2. compile and link --------------------------------------------------------------------------
CFLAGS=(-O2 -g0 -w -DHAVE_CONFIG_H -DSYSCONFDIR='"/chktex"' -I"$ENG/src/chktex" -I"$SRC"
  -ffile-prefix-map="$SRC"=/chktex -ffile-prefix-map="$B"=/build -ffile-prefix-map="$ENG"=/engines)
cd "$B/obj"
printf '%s\n' ChkTeX FindErrs OpSys Resource Utility | xargs -P "$JOBS" -I{} nice -n 10 emcc "${CFLAGS[@]}" -c "$SRC/{}.c" -o "$B/obj/{}.o"
LDFLAGS=(-O2 -g0
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createChktex -sENVIRONMENT=node
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sFORCE_FILESYSTEM=1
  -sEXPORTED_RUNTIME_METHODS=FS,callMain,ENV
  -sINCOMING_MODULE_JS_API=instantiateWasm,noInitialRun,onAbort,onExit,preRun,print,printErr,stdin,thisProgram
  -sINITIAL_MEMORY=16MB -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=64MB -sSTACK_SIZE=1MB
  -sDYNAMIC_EXECUTION=0 -sASSERTIONS=0
  -ffile-prefix-map="$B"=/build)
nice -n 10 emcc "${LDFLAGS[@]}" "$B"/obj/{ChkTeX,FindErrs,OpSys,Resource,Utility}.o -o "$B/obj/chktex.mjs"
cp "$B/obj/chktex.mjs" "$B/obj/chktex.wasm" "$OUT/"

# what the glue may not hold: a way to start a process or to reach the computer's files
if grep -Eq 'child_process|NODERAWFS|NODEFS|execSync|spawnSync' "$OUT/chktex.mjs"; then
  echo "error: chktex.mjs refers to processes or the computer's file system" >&2; exit 1
fi

# ---- 3. the global chktexrc and the notice --------------------------------------------------------
node --no-warnings "$ENG/scripts/chktex-rc.ts" "$SRC/chktexrc.in" "$OUT/chktexrc"
{
  echo "ChkTeX 1.7.9, finds typographic errors in (La)TeX files."
  echo "Copyright (C) 1995-96 Jens T. Berger Thielemann; maintained by Ivan Andrus."
  echo
  echo "This program is free software; you can redistribute it and/or modify it under the terms of"
  echo "the GNU General Public License as published by the Free Software Foundation; either version 2"
  echo "of the License, or (at your option) any later version. This program is distributed in the"
  echo "hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of"
  echo "MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for"
  echo "more details."
  echo
  echo "Its corresponding source: $tar_name (sha256 $got_tar),"
  echo "$tar_url,"
  echo "compiled unchanged with TeXforge's config.h and build (engines/src/chktex/config.h,"
  echo "engines/scripts/build-chktex.sh in TeXforge's source, pinned in engines/SOURCES.lock)."
  echo "chktexrc is made from its chktexrc.in (engines/scripts/chktex-rc.ts)."
} > "$OUT/chktex-notice.txt"

# ---- 4. check against the lock, and the record ----------------------------------------------------
sum_of() { shasum -a 256 "$1" | cut -c1-64; }
wasm_sum="$(sum_of "$OUT/chktex.wasm")"; mjs_sum="$(sum_of "$OUT/chktex.mjs")"; rc_sum="$(sum_of "$OUT/chktexrc")"
locked() { awk -v f="$1" '$1 == "chktex" && $3 == f { print $2; exit }' "$LOCK"; }
if [ "${CHKTEX_UPDATE_LOCK:-0}" = 1 ]; then
  awk '!($1 == "chktex" && ($3 == "chktex.wasm" || $3 == "chktex.mjs" || $3 == "chktexrc"))' "$LOCK" > "$LOCK.new"
  printf 'chktex      %s  chktex.wasm\nchktex      %s  chktex.mjs\nchktex      %s  chktexrc\n' "$wasm_sum" "$mjs_sum" "$rc_sum" >> "$LOCK.new"
  mv "$LOCK.new" "$LOCK"
  echo "==> SOURCES.lock: chktex.wasm $wasm_sum, chktex.mjs $mjs_sum, chktexrc $rc_sum"
else
  for pair in "chktex.wasm:$wasm_sum" "chktex.mjs:$mjs_sum" "chktexrc:$rc_sum"; do
    f="${pair%%:*}"; s="${pair#*:}"; l="$(locked "$f")"
    [ "$s" = "$l" ] || { echo "error: $f is $s, SOURCES.lock wants ${l:-nothing} (CHKTEX_UPDATE_LOCK=1 after a change to the flags or the pin)" >&2; exit 1; }
  done
fi
notice_sum="$(sum_of "$OUT/chktex-notice.txt")"
size="$(wc -c < "$OUT/chktex.wasm" | tr -d ' ')"
gz="$(gzip -9 -c "$OUT/chktex.wasm" | wc -c | tr -d ' ')"
cat > "$OUT/chktex.json" <<EOF
{
  "tool": "chktex",
  "version": "1.7.9",
  "buildId": "$wasm_sum",
  "mjsSha256": "$mjs_sum",
  "chktexrcSha256": "$rc_sum",
  "noticeSha256": "$notice_sum",
  "source": "$tar_name",
  "sourceSha256": "$got_tar",
  "sourceUrl": "$tar_url",
  "emcc": "$have_emcc",
  "config": "engines/src/chktex/config.h",
  "maximumMemory": "64MB",
  "bytes": $size,
  "gzipBytes": $gz
}
EOF
ls -l "$OUT/chktex.wasm" "$OUT/chktex.mjs"
echo "build id $wasm_sum ($size bytes, $gz gzipped)"
