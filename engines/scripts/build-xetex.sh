#!/usr/bin/env bash
# build-xetex.sh -- build tfxetex.{mjs,wasm}: XeTeX with TeXforge's engine
# interface (docs/04-engine-abi.md, "XeTeX", §11).
#
#   scripts/locked.sh build bash engines/scripts/build-xetex.sh
#
# Reads a built mp-tikz-wasm checkout ($MPTIKZ_DIR, default ../mp-tikz-wasm
# beside this repository; its branch `xetex`, which builds XeTeX
# 3.141592653-2.6-0.999997 from TeX Live 2025 with scripts/build-xetex-wasm.sh)
# and never writes to it.  The sources the patches touch -- web2c's generated
# xetex0.c and xetexini.c, lib/texmfmp.c (compiled through xetexextra.c, which
# includes it), lib/openclose.c and xetexdir/XeTeX_ext.c -- are copied into
# engines/build/xetex/src and patched there with engines/patches/xetex/NNNN-*.py
# by engines/scripts/apply-patches.py.  Each is compiled with exactly the flags
# mp-tikz-wasm recorded for it (build/xetex/objects.mk, made from the native
# build's compile records); everything else is linked from mp-tikz-wasm's
# objects and libraries (build/xetex/obj, build/xetex/lib, the fontconfig and
# expat of build/xetex/prefix), less its system() stub and the openclose.o in
# its libw2c.a, which the patched one replaces.
#
# The PDF back end: xdvipdfmx, linked into the same module (engines/src/tf_xdv.h,
# docs/04-engine-abi.md §7.9).  In TF_MODE_PREVIEW XeTeX hands it each page's
# XDV; after an ordinary run the host calls tf_xdv_convert.  The library is
# engines/build/xdvipdfmx/libtfxdv.a (with TF_OUT: <dir>/xdvipdfmx/libtfxdv.a),
# made by engines/scripts/build-xdvipdfmx.sh, which this script runs first if
# the library is not there (run it again after changing engines/patches/xdvipdfmx);
# it is linked with mp-tikz-wasm's libpaper.a.  For tests, TF_XDV_LIB names the
# objects, archives or C sources to link in its place (space-separated):
# engines/src/tf_xdv_stub.c does nothing, engines/src/tf_xdv_probe.c hands the
# XDV to the host.
#
# The build id does not depend on where the build is made: the paths of the
# sources compiled here are mapped (-ffile-prefix-map) to fixed ones.
#
# Writes engines/build/xetex/ (intermediates) and engines/dist/:
#   tfxetex.mjs, tfxetex.wasm   the module
#   tfxetex.json                build id (sha256 of the wasm), patches, inputs
#
# Environment: MPTIKZ_DIR, EMSDK_BIN (default ~/emsdk/upstream/emscripten),
# JOBS (default 4), TF_IGNORE_LOCK=1 to build from inputs that differ from
# engines/SOURCES.lock, TF_OUT=<dir> to build somewhere else (the module and its
# record go to <dir>, the intermediates to <dir>/build; point
# TEXFORGE_ENGINE_DIR at <dir> to use the result), TF_XDV_LIB as above,
# TF_LINK_EXTRA=<flags> added to the link (for measurement builds only, with
# TF_OUT: --profiling-funcs keeps the function names a CPU profile shows).
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
REPO="$(cd "${MPTIKZ_DIR:-$ROOT/../mp-tikz-wasm}" && pwd)"
export PATH="${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH"
JOBS="${JOBS:-4}"
TL="$REPO/vendor/texlive-source"; W2C="$TL/texk/web2c"; NX="$REPO/vendor/native-xetex/texk/web2c"
OUT="$REPO/build/xetex"; MK="$OUT/objects.mk"
if [ -n "${TF_OUT:-}" ]; then
  mkdir -p "$TF_OUT"; DIST="$(cd "$TF_OUT" && pwd)"; B="$DIST/build"
else
  B="$ENG/build/xetex"; DIST="$ENG/dist"
fi
mkdir -p "$B/obj" "$DIST"
# What the compiled sources' paths (__FILE__) become: the same wherever the build is made.
PMAP=(-ffile-prefix-map="$B"=/tf/build/xetex -ffile-prefix-map="$ENG"=/tf/engines)

# ---- 0. the inputs are the ones the patches were written for -------------------------------------
want_emcc="$(awk '$1 == "emsdk" { print $2 }' "$ENG/SOURCES.lock")"
have_emcc="$(emcc --version | sed -n '1s/.* \([0-9][0-9.]*\) .*/\1/p')"
[ "$have_emcc" = "$want_emcc" ] || { echo "error: emcc $have_emcc, SOURCES.lock wants $want_emcc" >&2; exit 1; }
bad=0
while read -r kind sum p; do
  [ "$kind" = file ] || continue
  got="$(shasum -a 256 "$REPO/$p" 2>/dev/null | cut -d' ' -f1 || true)"
  if [ "$got" != "$sum" ]; then echo "SOURCES.lock: $p differs (${got:-missing})" >&2; bad=1; fi
done < "$ENG/SOURCES.lock"
if [ $bad = 1 ] && [ "${TF_IGNORE_LOCK:-0}" != 1 ]; then
  echo "error: inputs differ from engines/SOURCES.lock (TF_IGNORE_LOCK=1 to build anyway)" >&2; exit 1
fi

# ---- 1. patch copies of the sources ------------------------------------------------------------
rm -rf "$B/src"
python3 "$ENG/scripts/apply-patches.py" --patches "$ENG/patches/xetex" --out "$B/src" \
  --pool "$NX/xetex.pool" --pool-base 65536 \
  "xetex0.c=$NX/xetex0.c" \
  "xetexini.c=$NX/xetexini.c" \
  "lib/texmfmp.c=$W2C/lib/texmfmp.c" \
  "lib/openclose.c=$W2C/lib/openclose.c" \
  "xetexdir/XeTeX_ext.c=$W2C/xetexdir/XeTeX_ext.c"

# ---- 2. compile what changed, with mp-tikz-wasm's recorded flags ----------------------------------
# The flags objects.mk records for the object `group/stem.o` (between the compiler and `-c -o`),
# shell-quoted as there; make's `$$` is `$`.
flags_of() {   # group/stem
  local f
  f="$(awk -v t="$OUT/obj/$1.o:" 'found { print; exit } $1 == t { getline; found = 1 }' "$MK")"
  [ -n "$f" ] || { echo "error: no rule for $1.o in $MK" >&2; exit 1; }
  f="${f#*\$(EMCC) }"; f="${f#*\$(EMXX) }"; f="${f%% -c -o *}"
  printf '%s' "${f//\$\$/\$}"
}
compile() {   # group/stem, source, extra flags...
  local key="$1" src="$2" fl; shift 2
  fl="$(flags_of "$key")"
  # $B/src and engines/src first: xetexextra.c's `#include <lib/texmfmp.c>` finds the patched copy,
  # and the patches' `#include "tf_abi.h"` finds TeXforge's headers.
  eval "emcc \"\${PMAP[@]}\" -I\"\$ENG/src\" -I\"\$B/src\" $fl \"\$@\" -c -o \"\$B/obj/\${key##*/}.o\" \"\$src\""
}
echo "==> compiling 5 files (at most $JOBS at a time)"
rm -f "$B"/obj/*.o
pids=()
for job in \
  "xetex-objs/xetex0|$B/src/xetex0.c" \
  "xetex-objs/xetexini|$B/src/xetexini.c" \
  "xetex-objs/xetexextra|$W2C/xetexdir/xetexextra.c" \
  "xetex-objs/XeTeX_ext|$B/src/xetexdir/XeTeX_ext.c|-iquote $W2C/xetexdir" \
  "w2c/openclose|$B/src/lib/openclose.c|-iquote $W2C/lib"; do
  IFS='|' read -r key src extra <<< "$job"
  # shellcheck disable=SC2086
  compile "$key" "$src" $extra & pids+=($!)
  if [ ${#pids[@]} -ge "$JOBS" ]; then wait "${pids[0]}"; pids=("${pids[@]:1}"); fi
done
for p in ${pids[@]+"${pids[@]}"}; do wait "$p"; done
for f in tf_glue tf_system; do
  emcc "${PMAP[@]}" -O2 -I"$ENG/src" -c -o "$B/obj/$f.o" "$ENG/src/$f.c"
done
# The back end (tf_xdv.h): xdvipdfmx and libpaper, or what TF_XDV_LIB names for tests.  C sources
# among them are compiled here.
if [ -n "${TF_XDV_LIB:-}" ]; then
  xdv_in="$TF_XDV_LIB"
else
  XDVA="$ENG/build/xdvipdfmx/libtfxdv.a"; [ -n "${TF_OUT:-}" ] && XDVA="$DIST/xdvipdfmx/libtfxdv.a"
  if [ ! -f "$XDVA" ]; then
    echo "==> $XDVA is missing: building it with build-xdvipdfmx.sh"
    TF_OUT="${TF_OUT:+$DIST}" bash "$ENG/scripts/build-xdvipdfmx.sh"
    [ -f "$XDVA" ] || { echo "error: build-xdvipdfmx.sh did not make $XDVA" >&2; exit 1; }
  fi
  xdv_in="$XDVA $OUT/lib/libpaper.a"
fi
XDV=()
rm -rf "$B/xdv"; mkdir -p "$B/xdv"
for x in $xdv_in; do
  case "$x" in
    *.c) o="$B/xdv/$(basename "${x%.c}").o"; emcc "${PMAP[@]}" -O2 -I"$ENG/src" -c -o "$o" "$x"; XDV+=("$o") ;;
    *) [ -f "$x" ] || { echo "error: $x is missing" >&2; exit 1; }; XDV+=("$x") ;;
  esac
done

# ---- 3. link with mp-tikz-wasm's other objects ---------------------------------------------------
# nosystem.o goes: tf_system.c defines system() and popen() to ask the host.  openclose.o is taken
# out of a copy of libw2c.a: the patched one is linked instead.
REPLACED='/(xetex0|xetexini|xetexextra|XeTeX_ext|nosystem)\.o$'
OBJS=$(grep -Ev "$REPLACED" "$OUT/xetex-objs.txt")
[ "$(echo "$OBJS" | wc -l)" -eq "$(( $(wc -l < "$OUT/xetex-objs.txt") - 5 ))" ] || { echo "error: expected to replace 5 objects" >&2; exit 1; }
mkdir -p "$B/lib"
cp "$OUT/lib/libw2c.a" "$B/lib/libw2c.a"
emar d "$B/lib/libw2c.a" openclose.o
emar t "$B/lib/libw2c.a" | grep -qx openclose.o && { echo "error: openclose.o still in libw2c.a" >&2; exit 1; }
LIBS=("$B/lib/libw2c.a")
for l in kpathsea harfbuzz graphite2 teckit icu pplib freetype; do LIBS+=("$OUT/lib/lib$l.a"); done
LIBS+=("$OUT/prefix/lib/libfontconfig.a" "$OUT/prefix/lib/libexpat.a")
echo "==> linking $DIST/tfxetex.mjs"
# shellcheck disable=SC2086
em++ -O2 -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -o "$DIST/tfxetex.mjs" $OBJS "$B"/obj/*.o "${XDV[@]}" "${LIBS[@]}" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createTfXetex -sENVIRONMENT=node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=134217728 -sMAXIMUM_MEMORY=2147483648 \
  -sSTACK_SIZE=8388608 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
  -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_tf_ctl,_tf_run,_tf_finish,_tf_ensure_memory,_tf_set_now,_tf_inject,_tf_uses,_tf_xdv_convert \
  -sEXPORTED_RUNTIME_METHODS=FS,ENV,stackSave,stackRestore \
  -sINCOMING_MODULE_JS_API=arguments,thisProgram,preRun,postRun,print,printErr,locateFile,wasmBinary,noInitialRun,onRuntimeInitialized,instantiateWasm,onExit,quit \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 \
  -Wno-unused-command-line-argument ${TF_LINK_EXTRA:-}

# ---- 4. build record ------------------------------------------------------------------------------
build_id="$(shasum -a 256 "$DIST/tfxetex.wasm" | cut -c1-64)"
objs_id="$(cat $OBJS "${LIBS[@]:1}" | shasum -a 256 | cut -c1-64)"
patches="$(sed 's/.*/"&"/' "$B/src/PATCHES" | paste -sd, -)"
# What was linked as the back end: "stub" for the stub alone (no preview), else each file's name
# and the start of its sha256.
xdv=""
for x in "${XDV[@]}"; do xdv="$xdv${xdv:+ }$(basename "$x"):$(shasum -a 256 "$x" | cut -c1-16)"; done
[ "${#XDV[@]}" = 1 ] && [ "$(basename "${XDV[0]}")" = tf_xdv_stub.o ] && xdv="stub"
cat > "$DIST/tfxetex.json" <<EOF
{
  "engine": "xetex",
  "buildId": "$build_id",
  "abi": 1,
  "patches": [$patches],
  "mptikz": "$(cd "$REPO" && git rev-parse HEAD 2>/dev/null || echo unknown)",
  "linkedObjectsSha256": "$objs_id",
  "xdv": "$xdv",
  "emscripten": "$have_emcc"
}
EOF
ls -l "$DIST/tfxetex.mjs" "$DIST/tfxetex.wasm"
echo "build id $build_id"
