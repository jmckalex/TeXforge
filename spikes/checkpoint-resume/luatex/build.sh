#!/usr/bin/env bash
# Build the LuaTeX spike engine: mp-tikz-wasm's existing objects, with maincontrol.c and pdfshipout.c
# replaced by patched copies. Reads $MPTIKZ_DIR (default ../../../../mp-tikz-wasm); writes only into ./build.
set -euo pipefail
export PATH=${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH
HERE="$(cd "$(dirname "$0")" && pwd)"; B="$HERE/build"; rm -rf "$B/src"; mkdir -p "$B/src/luatexdir/tex" "$B/src/luatexdir/pdf"
REPO="$(cd "${MPTIKZ_DIR:-$HERE/../../../../mp-tikz-wasm}" && pwd)"; OUT=$REPO/build/luatex; W2C=$REPO/vendor/texlive-source/texk/web2c
cp "$W2C/luatexdir/tex/maincontrol.c" "$B/src/luatexdir/tex/"; cp "$W2C/luatexdir/pdf/pdfshipout.c" "$B/src/luatexdir/pdf/"
for p in "$HERE"/*.patch; do patch -s -p1 -d "$B/src" < "$p"; done
COMMON="-O2 -w -fno-strict-aliasing -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -I$OUT/include"
flags_of() { awk -F'\t' -v n="$1" '$1==n{print $3}' "$OUT/compile-list.tsv"; }
emcc $COMMON $(flags_of luatexdir-tex-maincontrol) -c -o "$B/maincontrol-tf.o" "$B/src/luatexdir/tex/maincontrol.c"
emcc $COMMON $(flags_of luatexdir-pdf-pdfshipout) -c -o "$B/pdfshipout-tf.o" "$B/src/luatexdir/pdf/pdfshipout.c"
emcc -O2 -c -o "$B/tf_glue.o" "$HERE/tf_glue.c"
OBJS=$(ls $OUT/obj/*.o | grep -v -e '/luatexdir-tex-maincontrol\.o$' -e '/luatexdir-pdf-pdfshipout\.o$')
emcc -O2 -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -o "$B/luatex-tf.mjs" $OBJS "$B/maincontrol-tf.o" "$B/pdfshipout-tf.o" "$B/tf_glue.o" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createLuaTeX -sENVIRONMENT=node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=134217728 -sMAXIMUM_MEMORY=2147483648 -sSTACK_SIZE=8388608 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 \
  -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_tf_resume,_tf_set_countdown,_tf_get_qp,_tf_get_sp_base,_tf_get_blocked \
  -sEXPORTED_RUNTIME_METHODS=FS,callMain,ENV,NODEFS,MEMFS,HEAPU8,stackSave,stackRestore \
  -sINCOMING_MODULE_JS_API=arguments,thisProgram,preRun,postRun,print,printErr,locateFile,wasmBinary,noInitialRun,onRuntimeInitialized,instantiateWasm,onExit,quit \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 -lnodefs.js -Wno-unused-command-line-argument
ls -la "$B/luatex-tf.mjs" "$B/luatex-tf.wasm"
