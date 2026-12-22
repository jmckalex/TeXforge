#!/usr/bin/env bash
# build-luatex.sh -- build tfluatex.{mjs,wasm}: LuaTeX with TeXforge's engine
# interface (docs/04-engine-abi.md §10, §11); with the argument `luahbtex`,
# tfluahbtex.{mjs,wasm}: LuaHBTeX (LuaTeX with HarfBuzz, TeX Live's engine for
# lualatex) with the same patches.
#
#   scripts/locked.sh build bash engines/scripts/build-luatex.sh
#   MPTIKZ_DIR=<a built checkout of mp-tikz-wasm's luahbtex-2> \
#     scripts/locked.sh build bash engines/scripts/build-luatex.sh luahbtex
#
# LuaHBTeX is LuaTeX's C plus luaharfbuzz, HarfBuzz and Graphite2: the patched
# sources are the same files, compiled with the flags mp-tikz-wasm recorded in
# build/luahbtex/compile-list.tsv (-DLUATEX_HARFBUZZ_ENABLED and HarfBuzz's
# headers), and linked with its build/luahbtex objects by em++ (HarfBuzz and
# Graphite2 are C++).  Its inputs are the `file` lines under vendor/texlive-source
# (the same TeX Live source in both checkouts) and the `luahbtex` lines of
# engines/SOURCES.lock; the luatex build checks every `file` line, as before.
#
# Reads a built mp-tikz-wasm checkout ($MPTIKZ_DIR, default ../mp-tikz-wasm
# beside this repository) and never writes to it.  The LuaTeX sources the
# patches touch (listed in PATCHED below) are copied into
# engines/build/luatex/src and patched there with
# engines/patches/luatex/NNNN-*.py by the same driver the pdfTeX build uses
# (engines/scripts/apply-patches.py).  A source that mp-tikz-wasm itself
# patched (its patches/luatex/0001, the rule-slot arity fix) is taken from its
# patched copy under build/luatex/patched, so that fix stays in.  Each patched
# file is compiled with exactly the flags mp-tikz-wasm's
# scripts/build-luatex-wasm.sh recorded for it (build/luatex/compile-list.tsv);
# everything else is linked from mp-tikz-wasm's existing objects
# (build/luatex/obj), except its system() stub, which engines/src/tf_glue_luatex.c
# replaces with one that asks the host.
#
# Writes engines/build/luatex/ (intermediates) and engines/dist/ (luahbtex:
# engines/build/luahbtex/ and tfluahbtex.*):
#   tfluatex.mjs, tfluatex.wasm   the module
#   tfluatex.json                 build id (sha256 of the wasm), patches, inputs
#
# Environment: MPTIKZ_DIR, EMSDK_BIN (default ~/emsdk/upstream/emscripten),
# JOBS (default 4), TF_IGNORE_LOCK=1 to build from inputs that differ from
# engines/SOURCES.lock, TF_OUT=<dir> to build somewhere else (the module and its
# record go to <dir>, the intermediates to <dir>/build; point
# TEXFORGE_ENGINE_DIR at <dir> to use the result), TF_LINK_EXTRA=<flags> added
# to the link (for measurement builds only, with TF_OUT: --profiling-funcs keeps
# the function names a CPU profile shows).
set -euo pipefail
V="${1:-luatex}"
case "$V" in luatex|luahbtex) ;; *) echo "usage: $0 [luatex|luahbtex]" >&2; exit 2;; esac
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
REPO="$(cd "${MPTIKZ_DIR:-$ROOT/../mp-tikz-wasm}" && pwd)"
export PATH="${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH"
JOBS="${JOBS:-4}"
TL="$REPO/vendor/texlive-source"; OUT="$REPO/build/$V"; W2C="$TL/texk/web2c"; LUA="$TL/libs/lua53/lua53-src/src"
if [ -n "${TF_OUT:-}" ]; then
  mkdir -p "$TF_OUT"; DIST="$(cd "$TF_OUT" && pwd)"; B="$DIST/build"
else
  B="$ENG/build/$V"; DIST="$ENG/dist"
fi
if [ "$V" = luahbtex ]; then
  CC=em++; EXPORT_NAME=createTfLuahbtex
  # mp-tikz-wasm compiled build/luahbtex with the checkout mapped to /mp-tikz-wasm; so are these.
  RMAP="-ffile-prefix-map=$REPO=/mp-tikz-wasm"
else
  CC=emcc; EXPORT_NAME=createTfLuatex; RMAP=""
fi
mkdir -p "$B/obj" "$DIST"

# The sources the patches touch: paths under texk/web2c, or lua53/<file> for Lua's own library.
PATCHED=(
  luatexdir/tex/maincontrol.c
  luatexdir/tex/mainbody.c
  luatexdir/tex/expand.c
  luatexdir/tex/inputstack.c
  luatexdir/tex/conditional.c
  luatexdir/tex/primitive.c
  luatexdir/tex/textoken.c
  luatexdir/tex/errors.c
  luatexdir/tex/printing.c
  luatexdir/tex/packaging.c
  luatexdir/tex/scanning.c
  luatexdir/tex/texfileio.c
  luatexdir/luatex.c
  luatexdir/lua/luastuff.c
  luatexdir/lua/lpdflib.c
  luatexdir/lua/loslibext.c
  luatexdir/luafilesystem/src/lfs.c
  luatexdir/pdf/pdfgen.c
  luatexdir/pdf/pdfshipout.c
  luatexdir/pdf/pdfdest.c
  luatexdir/font/writefont.c
  luatexdir/font/writeenc.c
  luatexdir/font/writet1.c
  luatexdir/font/tounicode.c
  luatexdir/font/mapfile.c
  luatexdir/font/writetype0.c
  luatexdir/font/writetype2.c
)

# ---- 0. the inputs are the ones the patches were written for -------------------------------------
want_emcc="$(awk '$1 == "emsdk" { print $2 }' "$ENG/SOURCES.lock")"
have_emcc="$(emcc --version | sed -n '1s/.* \([0-9][0-9.]*\) .*/\1/p')"
[ "$have_emcc" = "$want_emcc" ] || { echo "error: emcc $have_emcc, SOURCES.lock wants $want_emcc" >&2; exit 1; }
bad=0
while read -r kind sum path; do
  if [ "$V" = luahbtex ]; then
    case "$kind:$path" in file:vendor/texlive-source/*|luahbtex:*) ;; *) continue;; esac
  else
    [ "$kind" = file ] || continue
  fi
  got="$(shasum -a 256 "$REPO/$path" 2>/dev/null | cut -d' ' -f1 || true)"
  if [ "$got" != "$sum" ]; then echo "SOURCES.lock: $path differs (${got:-missing})" >&2; bad=1; fi
done < "$ENG/SOURCES.lock"
if [ $bad = 1 ] && [ "${TF_IGNORE_LOCK:-0}" != 1 ]; then
  echo "error: inputs differ from engines/SOURCES.lock (TF_IGNORE_LOCK=1 to build anyway)" >&2; exit 1
fi

# The pristine source of NAME as mp-tikz-wasm compiled it (its patched copy if it has one), and the
# path its compile-list records (the vendored original, which keys the flags).
orig_of() { case "$1" in lua53/*) echo "$LUA/${1#lua53/}";; *) echo "$W2C/$1";; esac; }
src_of() { local o; o="$(orig_of "$1")"; if [ -f "$OUT/patched/$1" ]; then echo "$OUT/patched/$1"; else echo "$o"; fi; }

# ---- 1. patch copies of the sources ------------------------------------------------------------
rm -rf "$B/src"
specs=()
for f in "${PATCHED[@]}"; do specs+=("$f=$(src_of "$f")"); done
python3 "$ENG/scripts/apply-patches.py" --patches "$ENG/patches/luatex" --out "$B/src" "${specs[@]}"

# ---- 2. compile what changed, with mp-tikz-wasm's recorded flags ----------------------------------
# The compiled sources' paths (__FILE__, in assertions' messages) are mapped to fixed ones, so
# that the build id does not depend on where the build is made.
PMAP="-ffile-prefix-map=$B=/tf/build/$V -ffile-prefix-map=$ENG=/tf/engines${RMAP:+ $RMAP}"
COMMON="-O2 -w -fno-strict-aliasing -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -I$OUT/include $PMAP"
LIST="$OUT/compile-list.tsv"
echo "==> compiling ${#PATCHED[@]} files (at most $JOBS at a time)"
rm -f "$B"/obj/*.o
names=()
pids=()
for f in "${PATCHED[@]}"; do
  o="$(orig_of "$f")"
  row="$(awk -F'\t' -v s="$o" '$2 == s' "$LIST")"
  [ "$(printf '%s\n' "$row" | grep -c .)" = 1 ] || { echo "error: $o is not in $LIST exactly once" >&2; exit 1; }
  name="$(printf '%s' "$row" | cut -f1)"; flags="$(printf '%s' "$row" | cut -f3)"
  names+=("$name")
  # -iquote: the copy's quoted includes still find the headers beside the original.
  # shellcheck disable=SC2086
  emcc $COMMON $flags -iquote "$(dirname "$o")" -I"$ENG/src" -c -o "$B/obj/$name.o" "$B/src/$f" & pids+=($!)
  if [ ${#pids[@]} -ge "$JOBS" ]; then wait "${pids[0]}"; pids=("${pids[@]:1}"); fi
done
for p in ${pids[@]+"${pids[@]}"}; do wait "$p"; done
emcc -O2 -I"$ENG/src" -c -o "$B/obj/tf_glue.o" "$ENG/src/tf_glue.c"
emcc -O2 -I"$ENG/src" -c -o "$B/obj/tf_glue_luatex.o" "$ENG/src/tf_glue_luatex.c"
emcc -O2 -I"$ENG/src" -c -o "$B/obj/tf_system.o" "$ENG/src/tf_system.c"
# tf_lua_gc.c reads the collector's state from lstate.h: compiled with lstate.c's own flags.
lstate_flags="$(awk -F'\t' -v s="$LUA/lstate.c" '$2 == s { print $3 }' "$LIST")"
[ -n "$lstate_flags" ] || { echo "error: $LUA/lstate.c is not in $LIST" >&2; exit 1; }
# shellcheck disable=SC2086
emcc $COMMON $lstate_flags -I"$LUA" -I"$ENG/src" -c -o "$B/obj/tf_lua_gc.o" "$ENG/src/tf_lua_gc.c"

# ---- 3. link with mp-tikz-wasm's other objects ---------------------------------------------------
# stub-nosystem is replaced: tf_system.c defines system() (and popen()) to ask the host.
REPLACED="$(printf '%s\n' "${names[@]}" stub-nosystem | sed 's/.*/\/&.o$/' | paste -sd'|' -)"
OBJS=$(ls "$OUT"/obj/*.o | grep -Ev "$REPLACED")
want=$(( $(ls "$OUT"/obj/*.o | wc -l) - ${#names[@]} - 1 ))
[ "$(echo "$OBJS" | wc -l)" -eq "$want" ] || { echo "error: expected to replace $(( ${#names[@]} + 1 )) objects" >&2; exit 1; }
echo "==> linking $DIST/tf$V.mjs"
# shellcheck disable=SC2086
$CC -O2 -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -o "$DIST/tf$V.mjs" $OBJS "$B"/obj/*.o \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=$EXPORT_NAME -sENVIRONMENT=node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=134217728 -sMAXIMUM_MEMORY=2147483648 \
  -sSTACK_SIZE=8388608 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
  -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_tf_ctl,_tf_run,_tf_finish,_tf_ensure_memory,_tf_set_now,_tf_clock_known,_tf_lua_gc,_tf_inject,_tf_uses \
  -sEXPORTED_RUNTIME_METHODS=FS,ENV,stackSave,stackRestore \
  -sINCOMING_MODULE_JS_API=arguments,thisProgram,preRun,postRun,print,printErr,locateFile,wasmBinary,noInitialRun,onRuntimeInitialized,instantiateWasm,onExit,quit,stdin \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 \
  -Wno-unused-command-line-argument ${TF_LINK_EXTRA:-}

# ---- 4. build record ------------------------------------------------------------------------------
build_id="$(shasum -a 256 "$DIST/tf$V.wasm" | cut -c1-64)"
objs_id="$(cat $OBJS | shasum -a 256 | cut -c1-64)"
patches="$(sed 's/.*/"&"/' "$B/src/PATCHES" | paste -sd, -)"
cat > "$DIST/tf$V.json" <<EOF
{
  "engine": "$V",
  "buildId": "$build_id",
  "abi": 1,
  "patches": [$patches],
  "mptikz": "$(cd "$REPO" && git rev-parse HEAD 2>/dev/null || echo unknown)",
  "linkedObjectsSha256": "$objs_id",
  "emscripten": "$have_emcc"
}
EOF
ls -l "$DIST/tf$V.mjs" "$DIST/tf$V.wasm"
echo "build id $build_id"
