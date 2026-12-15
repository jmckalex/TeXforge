#!/usr/bin/env bash
# Build the pdfTeX spike engine: mp-tikz-wasm's existing objects, with pdftex0.c replaced by a patched copy.
# Reads $MPTIKZ_DIR (default ../../../../mp-tikz-wasm); writes only into ./build.
set -euo pipefail
export PATH=${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH
HERE="$(cd "$(dirname "$0")" && pwd)"; B="$HERE/build"; mkdir -p "$B"
REPO="$(cd "${MPTIKZ_DIR:-$HERE/../../../../mp-tikz-wasm}" && pwd)"
TL=$REPO/vendor/texlive-source; NB=$REPO/vendor/native-build; OUT=$REPO/build/tex; W2C=$TL/texk/web2c
python3 "$HERE/patch-pdftex0.py" "$NB/texk/web2c/pdftex0.c" "$B/pdftex0.c"
INC="-I$OUT/include -I$TL/libs/xpdf/xpdf-src -I$OUT/include/w2c -I$NB/texk/web2c -I$W2C -I$TL/texk -I$W2C/libmd5 -I$W2C/pdftexdir -I$W2C/synctexdir -I$NB/texk"
emcc -O2 -w -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -fno-strict-aliasing -DHAVE_CONFIG_H -DPDF_PARSER_ONLY -D__SyncTeX__ '-DSYNCTEX_ENGINE_H="synctex-pdftex.h"' $INC -c -o "$B/pdftex0-tf.o" "$B/pdftex0.c"
emcc -O2 -c -o "$B/tf_glue.o" "$HERE/tf_glue.c"
OBJS=$(ls $OUT/obj/*.o | grep -v '/web2c-pdftex0\.o$')
emcc -O2 -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -o "$B/tex-tf.mjs" $OBJS "$B/pdftex0-tf.o" "$B/tf_glue.o" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createTex -sENVIRONMENT=node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=134217728 -sMAXIMUM_MEMORY=2147483648 -sSTACK_SIZE=8388608 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 \
  -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_tf_resume,_tf_set_countdown,_tf_get_qp,_tf_get_sp_base \
  -sEXPORTED_RUNTIME_METHODS=FS,callMain,ENV,NODEFS,MEMFS,HEAPU8,stackSave,stackRestore \
  -sINCOMING_MODULE_JS_API=arguments,thisProgram,preRun,postRun,print,printErr,locateFile,wasmBinary,noInitialRun,onRuntimeInitialized,instantiateWasm,onExit,quit \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 -lnodefs.js -Wno-unused-command-line-argument
ls -la "$B/tex-tf.mjs" "$B/tex-tf.wasm"
