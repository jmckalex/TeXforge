#!/usr/bin/env bash
# build-luametatex.sh -- build tfluametatex.{mjs,wasm}: LuaMetaTeX, the engine of ConTeXt LMTX,
# with TeXforge's engine interface (docs/04-engine-abi.md §12, docs/20-context.md).
#
#   scripts/locked.sh build bash engines/scripts/build-luametatex.sh
#
# The source is the zip TeX Live ships beside its luametatex binary
# (texmf-dist/source/context/base/luametatex-<date>.src.zip, the same version), pinned by its
# sha256 in engines/SOURCES.lock (`luametatex-src`). It is read from the TeX Live tree
# ($TEXLIVE, default /usr/local/texlive/2025), never written, and unpacked into
# engines/build/luametatex/src. If engines/patches/luametatex/ holds a series (NNNN-*.py), the
# sources it touches (named one per line in its FILES, else PATCHED below) are replaced by copies
# patched through engines/scripts/apply-patches.py, as tfluatex's are; with no series it is the
# stock program, run whole. LuaMetaTeX's own CMake build compiles it with Emscripten; the link is
# TeXforge's own:
#   - TFFS and the engine glue (engines/src/tf_glue.c: the control block the host checks), not
#     NODERAWFS: the engine sees only what the host mounts (/p, /t, /v, /tmp);
#   - engines/src/tf_system.c: system() and popen() ask the host (Emscripten's own system() would
#     start a process through Node's child_process);
#   - LuaMetaTeX's socket library stays linked (ConTeXt's code expects it), and the host refuses
#     every socket call (engine-wasm luatex-imports.ts, `SOCKET_SYSCALLS`).
#
# Writes engines/build/luametatex/ (intermediates) and engines/dist/:
#   tfluametatex.mjs, tfluametatex.wasm   the module
#   tfluametatex.json                     build id (sha256 of the wasm), patches, inputs
#   tfluametatex-notice.txt               its licence and its libraries' (luametatex-notice.py)
#   tf-lmtx.lua                           TeXforge's Lua module for ConTeXt (engines/src), which a
#                                         live run loads with --lua (docs/04, "LuaMetaTeX")
# engines/dist takes only a gated module (engines/scripts/gate-luametatex.sh): build into
# TF_OUT=<dir> first, gate it there, then copy it in.
#
# Environment: TEXLIVE, EMSDK_BIN (default ~/emsdk/upstream/emscripten), JOBS (default 4),
# TF_IGNORE_LOCK=1 to build from a source zip that differs from engines/SOURCES.lock, TF_OUT=<dir>
# to build somewhere else (the module and its record go to <dir>, the intermediates to
# <dir>/build; point TEXFORGE_ENGINE_DIR at <dir> to use the result).
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEXLIVE="${TEXLIVE:-/usr/local/texlive/2025}"
export PATH="${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH"
JOBS="${JOBS:-4}"
# The program prints its build date (__DATE__, __TIME__): fixed, so that the build id depends on the
# inputs only (the source zip's date, 2025-08-16).
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1755302400}"
if [ -n "${TF_OUT:-}" ]; then
  mkdir -p "$TF_OUT"; DIST="$(cd "$TF_OUT" && pwd)"; B="$DIST/build"
else
  B="$ENG/build/luametatex"; DIST="$ENG/dist"
fi
mkdir -p "$B" "$DIST"

# The sources a patch series touches, relative to the unpacked zip, when the series has no FILES.
PATCHED=(
  source/tex/texmainbody.c
)

# ---- 0. the inputs are the pinned ones ---------------------------------------------------------
want_emcc="$(awk '$1 == "emsdk" { print $2 }' "$ENG/SOURCES.lock")"
have_emcc="$(emcc --version | sed -n '1s/.* \([0-9][0-9.]*\) .*/\1/p')"
[ "$have_emcc" = "$want_emcc" ] || { echo "error: emcc $have_emcc, SOURCES.lock wants $want_emcc" >&2; exit 1; }
read -r want_zip zip_rel < <(awk '$1 == "luametatex-src" { print $2, $3 }' "$ENG/SOURCES.lock")
[ -n "${zip_rel:-}" ] || { echo "error: engines/SOURCES.lock has no luametatex-src line" >&2; exit 1; }
ZIP="$TEXLIVE/$zip_rel"
got_zip="$(shasum -a 256 "$ZIP" 2>/dev/null | cut -d' ' -f1 || true)"
if [ "$got_zip" != "$want_zip" ]; then
  echo "SOURCES.lock: $ZIP differs (${got_zip:-missing})" >&2
  [ "${TF_IGNORE_LOCK:-0}" = 1 ] || { echo "error: the source differs from engines/SOURCES.lock (TF_IGNORE_LOCK=1 to build anyway)" >&2; exit 1; }
fi

# ---- 1. unpack, and patch copies of the sources ---------------------------------------------------
rm -rf "$B/src" "$B/patched" "$B/cmake"
mkdir -p "$B/src" "$B/cmake"
(cd "$B/src" && unzip -q "$ZIP")
PATCHES="$ENG/patches/luametatex"
mkdir -p "$B/patched"; : > "$B/patched/PATCHES"
if /bin/ls "$PATCHES" 2>/dev/null | grep -Eq '^[0-9]{4}-.*\.py$'; then
  if [ -f "$PATCHES/FILES" ]; then
    PATCHED=()
    while read -r f; do case "$f" in ''|'#'*) ;; *) PATCHED+=("$f") ;; esac; done < "$PATCHES/FILES"
  fi
  specs=()
  for f in "${PATCHED[@]}"; do specs+=("$f=$B/src/$f"); done
  python3 -I "$ENG/scripts/apply-patches.py" --patches "$PATCHES" --out "$B/patched" "${specs[@]}"
  for f in "${PATCHED[@]}"; do cp "$B/patched/$f" "$B/src/$f"; done
else
  echo "==> no patches in $PATCHES: the stock program"
fi

# ---- 2. compile: LuaMetaTeX's libraries and its main object with its own CMake; our glue -----------
# The sources' paths (__FILE__, in assertions' messages) are mapped to fixed ones, so that the build
# id does not depend on where the build is made.
PMAP="-ffile-prefix-map=$B/src=/tf/build/luametatex/src"
echo "==> compiling (at most $JOBS at a time)"
# -I engines/src: the patched sources include tf_luametatex.h.
(cd "$B/cmake" && emcmake cmake "$B/src" -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS="$PMAP -I$ENG/src" > cmake.out)
OBJS="$B/cmake/CMakeFiles/luametatex.dir/objects1.rsp"   # the program's own objects (luametatex.c.o)
LIBS="$B/cmake/CMakeFiles/luametatex.dir/linkLibs.rsp"   # its libraries, in link order
[ -f "$OBJS" ] && [ -f "$LIBS" ] || { echo "error: CMake left no $OBJS or $LIBS" >&2; exit 1; }
# The library targets are the libraries the program links; CMake's own link of the program is not
# made (CMakeLists links for a shell): the link is step 3's.
read -r -a LIB_TARGETS <<< "$(grep -oE '\blib[A-Za-z0-9_]+\.a\b' "$LIBS" | sed -E 's/^lib(.*)\.a$/\1/' | paste -sd' ' -)"
(cd "$B/cmake" && emmake make -j"$JOBS" "${LIB_TARGETS[@]}" source/luametatex.c.o > make.out 2>&1) || { tail -30 "$B/cmake/make.out" >&2; exit 1; }
# TeXforge's glue (engines/src, `-I engines/src`): the control block, and system() asking the host;
# with the patch series, LuaMetaTeX's own (tf_glue_luametatex.c: the library `texforge`, line
# streams, diagnostics), compiled with LuaMetaTeX's include paths and definitions as CMake has them.
GLUE=(tf_glue.c tf_system.c)
GLUE_OBJS=()
for c in "${GLUE[@]}"; do
  emcc -O2 -I"$ENG/src" -c -o "$B/${c%.c}.o" "$ENG/src/$c"
  GLUE_OBJS+=("$B/${c%.c}.o")
done
EXPORTS=(_main _malloc _free _tf_ctl _tf_ensure_memory)
if [ -s "$B/patched/PATCHES" ]; then
  flags="$B/cmake/CMakeFiles/tex.dir/flags.make"
  read -r -a LMT_INC <<< "$(sed -n 's/^C_INCLUDES = //p' "$flags")"
  read -r -a LMT_DEF <<< "$(sed -n 's/^C_DEFINES = //p' "$flags")"
  # (C_INCLUDES may be a response file, relative to CMake's folder.)
  (cd "$B/cmake" && emcc -O2 -w "$PMAP" "${LMT_DEF[@]}" "${LMT_INC[@]}" -I"$ENG/src" -c -o "$B/tf_glue_luametatex.o" "$ENG/src/tf_glue_luametatex.c")
  GLUE_OBJS+=("$B/tf_glue_luametatex.o")
  EXPORTS+=(_tf_run _tf_finish _tf_set_now)
fi

# ---- 3. link: TFFS (the host's mounts), the glue, the exports -------------------------------------
echo "==> linking $DIST/tfluametatex.mjs"
(cd "$B/cmake" && emcc -O2 -o "$DIST/tfluametatex.mjs" @"$OBJS" "${GLUE_OBJS[@]}" @"$LIBS" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createTfLuametatex -sENVIRONMENT=node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=134217728 -sMAXIMUM_MEMORY=4294967296 \
  -sSTACK_SIZE=8388608 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
  -sEXPORTED_FUNCTIONS="$(IFS=,; echo "${EXPORTS[*]}")" \
  -sEXPORTED_RUNTIME_METHODS=FS,ENV,stackSave,stackRestore \
  -sINCOMING_MODULE_JS_API=arguments,thisProgram,preRun,postRun,print,printErr,locateFile,wasmBinary,noInitialRun,onRuntimeInitialized,instantiateWasm,onExit,quit,stdin \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 \
  -Wno-unused-command-line-argument)
# -O2, not -O3, at the link: -O3 renames the module's imports, and the host finds the clock's and
# the sockets' by name to stand the clock still and refuse every socket (luatex-imports.ts).
names="$(node -e "const m=new WebAssembly.Module(require('fs').readFileSync(process.argv[1]));console.log(WebAssembly.Module.imports(m).map(i=>i.name).join(' '))" "$DIST/tfluametatex.wasm")"
for want in emscripten_date_now clock_time_get __syscall_socket __syscall_connect; do
  case " $names " in *" $want "*) ;; *) echo "error: tfluametatex.wasm imports no $want by name (the host's clock and socket refusal need it)" >&2; exit 1 ;; esac
done
# Nothing in the module may start a process itself: system() is tf_system.c's.
if grep -q "child_process" "$DIST/tfluametatex.mjs"; then
  echo "error: tfluametatex.mjs can reach child_process (Emscripten's system() was linked)" >&2; exit 1
fi

# The module a live run loads (engines/src/tf-lmtx.lua), beside the engine it was made for.
cp "$ENG/src/tf-lmtx.lua" "$DIST/tf-lmtx.lua"

# ---- 4. the notice: LuaMetaTeX's licence and each linked library's (packaging's NOTICES) -----------
python3 -I "$ENG/scripts/luametatex-notice.py" "$B/src" "$B/cmake" "$DIST/tfluametatex-notice.txt"

# ---- 5. build record ------------------------------------------------------------------------------
build_id="$(shasum -a 256 "$DIST/tfluametatex.wasm" | cut -c1-64)"
patches="$(sed 's/.*/"&"/' "$B/patched/PATCHES" 2>/dev/null | paste -sd, - || true)"
lua_sha="$(shasum -a 256 "$DIST/tf-lmtx.lua" | cut -c1-64)"
version="$(cd "$B/src" && sed -n 's/^#define luametatex_version_string *"\(.*\)".*/\1/p' source/luametatex.h | head -1)"
cat > "$DIST/tfluametatex.json" <<EOF
{
  "engine": "luametatex",
  "buildId": "$build_id",
  "abi": 1,
  "patches": [$patches],
  "version": "$version",
  "source": "$zip_rel",
  "sourceSha256": "$got_zip",
  "emscripten": "$have_emcc",
  "luaModuleSha256": "$lua_sha"
}
EOF
ls -l "$DIST/tfluametatex.mjs" "$DIST/tfluametatex.wasm"
echo "build id $build_id"
