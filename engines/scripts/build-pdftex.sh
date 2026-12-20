#!/usr/bin/env bash
# build-pdftex.sh -- build tfpdftex.{mjs,wasm}: pdfTeX with TeXforge's engine
# interface (docs/04-engine-abi.md §11).
#
#   scripts/locked.sh build bash engines/scripts/build-pdftex.sh
#
# Reads a built mp-tikz-wasm checkout ($MPTIKZ_DIR, default ../mp-tikz-wasm
# beside this repository) and never writes to it: the files the patches
# touch (web2c's generated pdftex0.c and pdftexini.c, lib/texmfmp.c,
# lib/openclose.c, the font writers pdftexdir/writefont.c, writeenc.c and
# writet1.c, the map file reader pdftexdir/mapfile.c, and
# pdftexdir/pdftoepdf.cc) are copied into
# engines/build/pdftex/src and patched there with
# engines/patches/pdftex/NNNN-*.py; they (texmfmp.c through pdftexextra.c,
# which includes it) and engines/src/tf_glue.c are compiled with
# mp-tikz-wasm's flags; everything else is linked from mp-tikz-wasm's existing
# objects, as its scripts/build-tex-wasm.sh compiled them.
#
# PDF image inclusion (docs/04-engine-abi.md §9, patch 0014): mp-tikz-wasm
# ran pdfTeX in DVI mode and linked a stub for pdftoepdf.cc; TeXforge runs it
# in PDF mode, so the stub object is left out and pdfTeX's real pdftoepdf.cc
# is compiled, with the xpdf TeX Live ships for it (libs/xpdf: goo, fofi and
# xpdf, the sources of libxpdf.a, -DPDF_PARSER_ONLY, the aconf.h of the
# native build), into engines/build/pdftex/xpdf and libxpdf.a there.  xpdf is
# only a parser here: it opens the included file and reads it; it runs no
# program and reaches no network.
#
# Writes engines/build/pdftex/ (intermediates) and engines/dist/:
#   tfpdftex.mjs, tfpdftex.wasm   the module
#   tfpdftex.json                 build id (sha256 of the wasm), patches, inputs
#
# Environment: MPTIKZ_DIR, EMSDK_BIN (default ~/emsdk/upstream/emscripten),
# JOBS (default 4), TF_IGNORE_LOCK=1 to build from inputs that differ from
# engines/SOURCES.lock, TF_OUT=<dir> to build somewhere else: the module and
# its record go to <dir>, the intermediates to <dir>/build (for trying patches
# without touching engines/dist, which other work runs against; point
# TEXFORGE_ENGINE_DIR at <dir> to use the result), TF_LINK_EXTRA=<flags> added
# to the link (for measurement builds only, with TF_OUT: --profiling-funcs keeps
# the function names a CPU profile shows).
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
REPO="$(cd "${MPTIKZ_DIR:-$ROOT/../mp-tikz-wasm}" && pwd)"
export PATH="${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH"
JOBS="${JOBS:-4}"
TL="$REPO/vendor/texlive-source"; NB="$REPO/vendor/native-build"; OUT="$REPO/build/tex"; W2C="$TL/texk/web2c"
XS="$TL/libs/xpdf/xpdf-src"; XNB="$NB/libs/xpdf"   # xpdf's sources; the native build's aconf.h
if [ -n "${TF_OUT:-}" ]; then
  mkdir -p "$TF_OUT"; DIST="$(cd "$TF_OUT" && pwd)"; B="$DIST/build"
else
  B="$ENG/build/pdftex"; DIST="$ENG/dist"
fi
mkdir -p "$B/obj" "$B/xpdf" "$DIST"

# ---- 0. the inputs are the ones the patches were written for -------------------------------------
want_emcc="$(awk '$1 == "emsdk" { print $2 }' "$ENG/SOURCES.lock")"
have_emcc="$(emcc --version | sed -n '1s/.* \([0-9][0-9.]*\) .*/\1/p')"
[ "$have_emcc" = "$want_emcc" ] || { echo "error: emcc $have_emcc, SOURCES.lock wants $want_emcc" >&2; exit 1; }
# A `tree` line is the sha256 of `shasum -a 256` over every file below the directory, by sorted
# relative path (the whole xpdf source tree, headers included, in one line).
tree_sum() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256) | shasum -a 256 | cut -c1-64; }
bad=0
while read -r kind sum path; do
  case "$kind" in
    file) got="$(shasum -a 256 "$REPO/$path" 2>/dev/null | cut -d' ' -f1 || true)" ;;
    tree) got="$( [ -d "$REPO/$path" ] && tree_sum "$REPO/$path" || true)" ;;
    *) continue ;;
  esac
  if [ "$got" != "$sum" ]; then echo "SOURCES.lock: $path differs (${got:-missing})" >&2; bad=1; fi
done < "$ENG/SOURCES.lock"
if [ $bad = 1 ] && [ "${TF_IGNORE_LOCK:-0}" != 1 ]; then
  echo "error: inputs differ from engines/SOURCES.lock (TF_IGNORE_LOCK=1 to build anyway)" >&2; exit 1
fi

# ---- 1. patch copies of the sources ------------------------------------------------------------
rm -rf "$B/src"
python3 "$ENG/scripts/apply-patches.py" --patches "$ENG/patches/pdftex" --out "$B/src" \
  --pool "$NB/texk/web2c/pdftex.pool" \
  "pdftex0.c=$NB/texk/web2c/pdftex0.c" \
  "pdftexini.c=$NB/texk/web2c/pdftexini.c" \
  "lib/texmfmp.c=$W2C/lib/texmfmp.c" \
  "lib/openclose.c=$W2C/lib/openclose.c" \
  "pdftexdir/writefont.c=$W2C/pdftexdir/writefont.c" \
  "pdftexdir/writeenc.c=$W2C/pdftexdir/writeenc.c" \
  "pdftexdir/writet1.c=$W2C/pdftexdir/writet1.c" \
  "pdftexdir/mapfile.c=$W2C/pdftexdir/mapfile.c" \
  "pdftexdir/pdftoepdf.cc=$W2C/pdftexdir/pdftoepdf.cc"

# ---- 2. compile what changed, with mp-tikz-wasm's flags -----------------------------------------
# $B/src comes first so that pdftexextra.c's `#include <lib/texmfmp.c>` finds the patched copy.
INC="-I$ENG/src -I$B/src -I$OUT/include -I$TL/libs/xpdf/xpdf-src -I$OUT/include/w2c -I$NB/texk/web2c -I$W2C -I$TL/texk -I$W2C/libmd5 -I$W2C/pdftexdir -I$W2C/synctexdir -I$NB/texk"
DEFS=(-DHAVE_CONFIG_H -DPDF_PARSER_ONLY -D__SyncTeX__ '-DSYNCTEX_ENGINE_H="synctex-pdftex.h"')
# The compiled sources' paths (__FILE__, in assertions' messages) are mapped to fixed ones, so
# that the build id does not depend on where the build is made.
PMAP="-ffile-prefix-map=$B=/tf/build/pdftex -ffile-prefix-map=$ENG=/tf/engines"
CFLAGS="-O2 -w -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -fno-strict-aliasing $PMAP"
compile() {   # output, source, extra flags...
  local o="$1" s="$2"; shift 2
  emcc $CFLAGS "${DEFS[@]}" "$@" $INC -c -o "$o" "$s"
}
# xpdf, for pdftoepdf.cc and libxpdf.a: the native build's aconf.h (it has no setting that differs
# for wasm32 and is used by nothing but xpdf), then xpdf's own directories, as libs/xpdf/Makefile.am
# has them (its AM_CPPFLAGS name build-tree copies of the same headers first).
XINC="-I$XNB -I$XS/goo -I$XS/fofi -I$XS/splash -I$XS/xpdf"
CXXFLAGS="-O2 -w -fno-strict-aliasing $PMAP"
compile_cxx() {   # output, source, extra flags...
  local o="$1" s="$2"; shift 2
  em++ $CXXFLAGS -DHAVE_CONFIG_H -DPDF_PARSER_ONLY "$@" $XINC -c -o "$o" "$s"
}
# Run the commands given as "output|source|extra flags" lines, at most $JOBS at a time.
run_jobs() {   # function, then the job lines
  local fn="$1" pids=() j o s extra; shift
  for j in "$@"; do
    IFS='|' read -r o s extra <<< "$j"
    # shellcheck disable=SC2086
    "$fn" "$o" "$s" $extra & pids+=($!)
    if [ ${#pids[@]} -ge "$JOBS" ]; then wait "${pids[0]}"; pids=("${pids[@]:1}"); fi
  done
  for j in ${pids[@]+"${pids[@]}"}; do wait "$j"; done
}
# The font writers and the map file reader include "ptexlib.h", found through -I$W2C/pdftexdir.
echo "==> compiling 11 files (at most $JOBS at a time)"
rm -f "$B"/obj/*.o
run_jobs compile \
  "$B/obj/web2c-pdftex0.o|$B/src/pdftex0.c" \
  "$B/obj/web2c-pdftexini.o|$B/src/pdftexini.c" \
  "$B/obj/pdftexdir-pdftexextra.o|$W2C/pdftexdir/pdftexextra.c" \
  "$B/obj/lib-openclose.o|$B/src/lib/openclose.c|-iquote $W2C/lib" \
  "$B/obj/pdftexdir-writefont.o|$B/src/pdftexdir/writefont.c" \
  "$B/obj/pdftexdir-writeenc.o|$B/src/pdftexdir/writeenc.c" \
  "$B/obj/pdftexdir-writet1.o|$B/src/pdftexdir/writet1.c" \
  "$B/obj/pdftexdir-mapfile.o|$B/src/pdftexdir/mapfile.c"
# pdftoepdf.cc, with the C includes of pdfTeX and xpdf's after them (native: pdftex_cppflags).
em++ $CXXFLAGS "${DEFS[@]}" $INC $XINC -c -o "$B/obj/pdftexdir-pdftoepdf.o" "$B/src/pdftexdir/pdftoepdf.cc"
emcc -O2 -I"$ENG/src" -c -o "$B/obj/tf_glue.o" "$ENG/src/tf_glue.c"
emcc -O2 -I"$ENG/src" -c -o "$B/obj/tf_system.o" "$ENG/src/tf_system.c"

# libxpdf.a: goo, fofi and xpdf, the list of libs/xpdf/Makefile.am (nodist_libxpdf_a_SOURCES).
XPDF_GOO="FixedPoint GHash GList GString Trace gfile gmem gmempp"
XPDF_FOFI="FoFiBase FoFiEncodings FoFiIdentifier FoFiTrueType FoFiType1 FoFiType1C"
XPDF_XPDF="AcroForm Annot Array BuiltinFont BuiltinFontTables CMap Catalog CharCodeToUnicode Decrypt Dict Error FontEncodingTables Function Gfx GfxFont GfxState GlobalParams JArithmeticDecoder JBIG2Stream JPXStream Lexer Link NameToCharCode Object OptionalContent Outline OutputDev PDF417Barcode PDFDoc PDFDocEncoding PSTokenizer Page Parser SecurityHandler Stream TextString UnicodeMap UnicodeRemapping UTF8 XFAScanner XRef Zoox"
xjobs=()
for f in $XPDF_GOO;  do xjobs+=("$B/xpdf/goo-$f.o|$XS/goo/$f.cc"); done
for f in $XPDF_FOFI; do xjobs+=("$B/xpdf/fofi-$f.o|$XS/fofi/$f.cc"); done
for f in $XPDF_XPDF; do xjobs+=("$B/xpdf/xpdf-$f.o|$XS/xpdf/$f.cc"); done
echo "==> compiling xpdf: ${#xjobs[@]} files"
rm -f "$B"/xpdf/*.o "$B/libxpdf.a"
run_jobs compile_cxx "${xjobs[@]}"
emar rcsD "$B/libxpdf.a" "$B"/xpdf/*.o

# ---- 3. link with mp-tikz-wasm's other objects ---------------------------------------------------
# tex-pdftoepdf-stub.o is mp-tikz-wasm's stand-in for pdftoepdf.cc (DVI mode only); it goes, and
# the real one comes in with libxpdf.a. c-nosystem.o goes too: tf_system.c defines system() (and
# popen()) to ask the host, so that \write18 reaches TeXforge's shell-escape policy (docs/10 §6).
REPLACED='/(web2c-pdftex0|web2c-pdftexini|pdftexdir-pdftexextra|lib-openclose|pdftexdir-writefont|pdftexdir-writeenc|pdftexdir-writet1|pdftexdir-mapfile|tex-pdftoepdf-stub|c-nosystem)\.o$'
OBJS=$(ls "$OUT"/obj/*.o | grep -Ev "$REPLACED")
[ "$(echo "$OBJS" | wc -l)" -eq "$(( $(ls "$OUT"/obj/*.o | wc -l) - 10 ))" ] || { echo "error: expected to replace 10 objects" >&2; exit 1; }
echo "==> linking $DIST/tfpdftex.mjs"
em++ -O2 -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -o "$DIST/tfpdftex.mjs" $OBJS "$B"/obj/*.o "$B/libxpdf.a" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createTfPdftex -sENVIRONMENT=node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=134217728 -sMAXIMUM_MEMORY=2147483648 \
  -sSTACK_SIZE=8388608 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
  -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_tf_ctl,_tf_run,_tf_finish,_tf_ensure_memory,_tf_set_now,_tf_inject,_tf_uses \
  -sEXPORTED_RUNTIME_METHODS=FS,ENV,stackSave,stackRestore \
  -sINCOMING_MODULE_JS_API=arguments,thisProgram,preRun,postRun,print,printErr,locateFile,wasmBinary,noInitialRun,onRuntimeInitialized,instantiateWasm,onExit,quit \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 \
  -Wno-unused-command-line-argument ${TF_LINK_EXTRA:-}

# ---- 4. build record ------------------------------------------------------------------------------
build_id="$(shasum -a 256 "$DIST/tfpdftex.wasm" | cut -c1-64)"
objs_id="$(cat $OBJS | shasum -a 256 | cut -c1-64)"
patches="$(sed 's/.*/"&"/' "$B/src/PATCHES" | paste -sd, -)"
cat > "$DIST/tfpdftex.json" <<EOF
{
  "engine": "pdftex",
  "buildId": "$build_id",
  "abi": 1,
  "patches": [$patches],
  "mptikz": "$(cd "$REPO" && git rev-parse HEAD 2>/dev/null || echo unknown)",
  "linkedObjectsSha256": "$objs_id",
  "pdfInclusion": "pdftoepdf.cc with xpdf $(sed -n 's/^#define XPDF_PACKAGE_VERSION "\(.*\)"/\1/p' "$XNB/aconf.h") (TeX Live), PDF_PARSER_ONLY",
  "emscripten": "$have_emcc"
}
EOF
ls -l "$DIST/tfpdftex.mjs" "$DIST/tfpdftex.wasm"
echo "build id $build_id"
