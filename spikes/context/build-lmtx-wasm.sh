#!/bin/bash
# LuaMetaTeX (ConTeXt LMTX's engine) compiled to WebAssembly with the project's Emscripten, from
# the source zip TeX Live ships (texmf-dist/source/context/base/luametatex-<date>.src.zip, the same
# version as TeX Live's luametatex binary). Unchanged source, its own CMake build; only the link
# differs: NODERAWFS (the host's files, for this trial only), a growable memory, an 8 MiB stack and
# the host's environment (lmtx-pre.js).
#
#   build-lmtx-wasm.sh <scratch>     -> <scratch>/lmtx-build/raw/luametatex.{js,wasm}
set -eu
S=$1
TL=${TL:-/usr/local/texlive/2025}
export PATH="${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH"
ZIP=$(/bin/ls "$TL"/texmf-dist/source/context/base/luametatex-*.src.zip | tail -1)
rm -rf "$S/lmtx-src" && mkdir -p "$S/lmtx-src" "$S/lmtx-build/raw"
(cd "$S/lmtx-src" && unzip -q "$ZIP")
cat > "$S/lmtx-pre.js" <<'JS'
Module.preRun = Module.preRun || [];
Module.preRun.push(() => { for (const k of Object.keys(ENV)) delete ENV[k]; Object.assign(ENV, process.env); });
JS
cd "$S/lmtx-build"
emcmake cmake "$S/lmtx-src" -DCMAKE_BUILD_TYPE=Release > cmake.out
emmake make -j"${JOBS:-6}" > make.out 2>&1          # links luametatex.js with MEMFS; relinked below
# CMakeLists sets CMAKE_EXE_LINKER_FLAGS to "-s" (strip) off Darwin, so link by hand instead.
emcc -O3 -DNDEBUG @CMakeFiles/luametatex.dir/objects1.rsp -o raw/luametatex.js @CMakeFiles/luametatex.dir/linkLibs.rsp \
  -sNODERAWFS=1 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=8388608 \
  -sINITIAL_MEMORY=268435456 -sEXIT_RUNTIME=1 --pre-js "$S/lmtx-pre.js"
node raw/luametatex.js --version | head -1
