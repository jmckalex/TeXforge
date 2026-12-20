#!/usr/bin/env bash
# build-xdvipdfmx.sh -- build libtfxdv.a, xdvipdfmx as a library for the XeTeX
# module (docs/04-engine-abi.md §7.9, §11), and tfxdvtest.{mjs,wasm}, a module
# that runs the library alone for its tests.
#
#   scripts/locked.sh build bash engines/scripts/build-xdvipdfmx.sh
#
# Reads a built mp-tikz-wasm checkout with its XeTeX build ($MPTIKZ_DIR,
# default ../mp-tikz-wasm beside this repository) and never writes to it.
# xdvipdfmx's 72 sources (TeX Live 2025's texk/dvipdfm-x, as mp-tikz-wasm's
# build-xetex-wasm.sh compiled them, less its system() stub) are compiled
# with the flags mp-tikz-wasm recorded (build/xetex/objects.mk), plus
# -include engines/src/tf_xdv_names.h, which renames the few functions XeTeX
# also defines.  The ones the patches touch (PATCHED) are copied into
# <B>/src and patched there with engines/patches/xdvipdfmx/NNNN-*.py.
#
# Writes <B> = engines/build/xdvipdfmx (TF_OUT=<dir>: <dir>/xdvipdfmx):
#   libtfxdv.a                the library; the XeTeX module links it with
#                             $MPTIKZ_DIR/build/xetex/lib/libpaper.a and its
#                             own kpathsea, zlib and libpng (engines/src/tf_xdv.h)
#   tfxdvtest.mjs, .wasm      the library with tf_glue.c, tf_xdv_test.c,
#                             kpathsea and libpaper: the tests' module
#   tfxdv.json                patches and inputs
# Nothing goes to engines/dist.  The library's bytes do not depend on where it
# is built: the sources' paths are mapped (-ffile-prefix-map) to fixed ones.
#
# Environment: MPTIKZ_DIR, EMSDK_BIN (default ~/emsdk/upstream/emscripten),
# JOBS (default 4), TF_IGNORE_LOCK=1 to build from inputs that differ from
# engines/SOURCES.lock, TF_OUT=<dir> to build somewhere else.
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
REPO="$(cd "${MPTIKZ_DIR:-$ROOT/../mp-tikz-wasm}" && pwd)"
export PATH="${EMSDK_BIN:-$HOME/emsdk/upstream/emscripten}:$PATH"
JOBS="${JOBS:-4}"
DPX="$REPO/vendor/texlive-source/texk/dvipdfm-x"; XB="$REPO/build/xetex"
if [ -n "${TF_OUT:-}" ]; then
  mkdir -p "$TF_OUT"; B="$(cd "$TF_OUT" && pwd)/xdvipdfmx"
else
  B="$ENG/build/xdvipdfmx"
fi
mkdir -p "$B/obj"
# What the compiled sources' paths (__FILE__) become: the same wherever the build is made.
PMAP=(-ffile-prefix-map="$B"=/tf/build/xdvipdfmx -ffile-prefix-map="$ENG"=/tf/engines)

PATCHED=(dvipdfmx.c error.c dvi.c dpxutil.c pdfobj.c pdfdoc.c pdffont.c pdfencoding.c pdfresource.c tfm.c cidtype0.c cidtype2.c fontmap.c agl.c tt_glyf.c sfnt.c)

# ---- 0. the inputs are the ones the patches were written for (the xdvipdfmx lines) -------------
want_emcc="$(awk '$1 == "emsdk" { print $2 }' "$ENG/SOURCES.lock")"
have_emcc="$(emcc --version | sed -n '1s/.* \([0-9][0-9.]*\) .*/\1/p')"
[ "$have_emcc" = "$want_emcc" ] || { echo "error: emcc $have_emcc, SOURCES.lock wants $want_emcc" >&2; exit 1; }
tree_sum() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256) | shasum -a 256 | cut -c1-64; }
bad=0
while read -r kind sum path; do
  case "$path" in vendor/texlive-source/texk/dvipdfm-x*|build/xetex/*|vendor/native-xetex/*) ;; *) continue ;; esac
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
specs=()
for f in "${PATCHED[@]}"; do specs+=("$f=$DPX/$f"); done
python3 "$ENG/scripts/apply-patches.py" --patches "$ENG/patches/xdvipdfmx" --out "$B/src" "${specs[@]}"

# ---- 2. compile every source with mp-tikz-wasm's recorded flags -------------------------------
# objects.mk: "<obj>: <src>", then a mkdir line, then "$(EMCC) <flags> -c -o $@ <src>".
LIST="$B/compile-list.tsv"
awk '/\/xdvipdfmx-objs\/[A-Za-z0-9_]+\.o: / { src = $2; getline; getline;
       sub(/^[ \t]*\$\(EMCC\) /, ""); sub(/ -c -o .*/, ""); print src "\t" $0 }' "$XB/objects.mk" \
  | grep -v '/nosystem\.c' > "$LIST"
n="$(grep -c . "$LIST")"
[ "$n" = 72 ] || { echo "error: expected 72 xdvipdfmx sources in objects.mk, found $n" >&2; exit 1; }
echo "==> compiling $n files (at most $JOBS at a time)"
rm -f "$B"/obj/*.o
pids=()
while IFS=$'\t' read -r src flags; do
  name="$(basename "$src" .c)"
  [ "$(dirname "$src")" = "$DPX" ] || { echo "error: $src is not under $DPX" >&2; exit 1; }
  in="$src"; [ -f "$B/src/$name.c" ] && in="$B/src/$name.c"
  # shellcheck disable=SC2086
  emcc "${PMAP[@]}" $flags -include "$ENG/src/tf_xdv_names.h" -I"$ENG/src" -c -o "$B/obj/$name.o" "$in" & pids+=($!)
  if [ ${#pids[@]} -ge "$JOBS" ]; then wait "${pids[0]}"; pids=("${pids[@]:1}"); fi
done < "$LIST"
for p in ${pids[@]+"${pids[@]}"}; do wait "$p"; done
[ "$(ls "$B"/obj/*.o | wc -l | tr -d ' ')" = 72 ] || { echo "error: not every source compiled" >&2; exit 1; }
for f in "${PATCHED[@]}"; do grep -q "^${f%.c}\.o\$" <(ls "$B/obj") || { echo "error: $f not compiled" >&2; exit 1; }; done
rm -f "$B/libtfxdv.a"
emar rcs "$B/libtfxdv.a" "$B"/obj/*.o
echo "==> $B/libtfxdv.a"

# ---- 3. the test module -------------------------------------------------------------------------
emcc -O2 -I"$ENG/src" -c -o "$B/tf_glue.o" "$ENG/src/tf_glue.c"
# tf_xdv_test.c includes kpathsea's headers: compiled with the flags of xdvipdfmx's own sources.
flags1="$(head -1 "$LIST" | cut -f2)"
# shellcheck disable=SC2086
emcc $flags1 -I"$ENG/src" -c -o "$B/tf_xdv_test.o" "$ENG/src/tf_xdv_test.c"
emcc -O2 -sUSE_ZLIB=1 -sUSE_LIBPNG=1 -o "$B/tfxdvtest.mjs" "$B/tf_xdv_test.o" "$B/tf_glue.o" "$B/libtfxdv.a" \
  "$XB/lib/libkpathsea.a" "$XB/lib/libpaper.a" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createTfXdvTest -sENVIRONMENT=node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=2147483648 -sSTACK_SIZE=4194304 \
  -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 -lnodefs.js -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
  -sEXPORTED_FUNCTIONS=_malloc,_free,_tf_ctl,_tf_xdv_test_init,_tf_xdv_open,_tf_xdv_pre,_tf_xdv_page,_tf_xdv_close,_tf_xdv_convert \
  -sEXPORTED_RUNTIME_METHODS=FS,NODEFS,ENV,HEAPU8 \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 -Wno-unused-command-line-argument

# ---- 4. record --------------------------------------------------------------------------------------
patches="$(sed 's/.*/"&"/' "$B/src/PATCHES" | paste -sd, -)"
cat > "$B/tfxdv.json" <<EOF
{
  "library": "libtfxdv.a",
  "libSha256": "$(shasum -a 256 "$B/libtfxdv.a" | cut -c1-64)",
  "patches": [$patches],
  "mptikz": "$(cd "$REPO" && git rev-parse HEAD 2>/dev/null || echo unknown)",
  "emscripten": "$have_emcc"
}
EOF
ls -l "$B/libtfxdv.a" "$B/tfxdvtest.mjs" "$B/tfxdvtest.wasm"
