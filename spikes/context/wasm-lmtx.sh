#!/bin/bash
# ConTeXt LMTX on LuaMetaTeX compiled to WebAssembly (not TeXforge's engine interface: a plain
# Emscripten build with NODERAWFS, so the program reads and writes the host's files directly).
#
#   build-lmtx-wasm.sh <scratch>                       # first: <scratch>/lmtx-build/raw/luametatex.js
#   wasm-lmtx.sh <scratch> generate make run rerun
#
# Every cache and output goes under <scratch>/wasm-lmtx; TeX Live is read-only.
set -eu
S=$1; shift
TL=${TL:-/usr/local/texlive/2025}
HERE=$(cd "$(dirname "$0")" && pwd)
LMT="$(command -v node) $S/lmtx-build/raw/luametatex.js"
OUT=$S/wasm-lmtx; mkdir -p "$OUT/cache" "$OUT/fmt" "$OUT/job" "$OUT/home" "$OUT/none"
MKXL=$TL/texmf-dist/tex/context/base/mkxl
export TEXMFCNF=$TL/texmf-dist/web2c TEXMFDIST=$TL/texmf-dist TEXMFLOCAL=$OUT/none TEXMFSYSCONFIG=$OUT/none \
  TEXMFSYSVAR=$OUT/none TEXMFHOME=$OUT/none TEXMFCONFIG=$OUT/none TEXMFVAR=$OUT/none TEXMFCACHE=$OUT/cache \
  OSFONTDIR=$OUT/none HOME=$OUT/home PATH=/usr/bin:/bin LANG=C
exec 3>&2
now() { perl -MTime::HiRes=time -e 'printf "%.3f", time'; }
t() { local label=$1 s=$(now); shift; "$@"; local r=$?; echo "TIME $(perl -e "printf '%.2f', $(now)-$s") s (exit $r): $label" >&3; return $r; }
md5of() { [ -f "$1" ] && /sbin/md5 -q "$1" || echo none; }
passes() {
  local label=$1 s=$(now)
  for run in 1 2 3 4 5 6 7 8 9; do
    local before=$(md5of hello.tuc) kind=2; [ $run = 1 ] && kind=1
    t "$label pass $run" $LMT --jobname=hello --socket --fmt="$OUT/fmt/cont-en.fmt" --lua="$OUT/fmt/cont-en.lui" \
      --c:currentrun=$run --c:fulljobname=./hello.tex --c:input=./hello.tex --c:kindofrun=$kind \
      --c:maxnofruns=9 --c:synctex > "$OUT/$label-$run.out" 2>&1 || { tail -20 "$OUT/$label-$run.out"; return 1; }
    [ -f hello.tua ] && mv hello.tua hello.tuc
    [ "$(md5of hello.tuc)" = "$before" ] && break
  done
  echo "$label: $run passes, $(perl -e "printf '%.2f', $(now)-$s") s" >&3
}
for step in "$@"; do
  case $step in
    generate) t generate $LMT --luaonly "$TL/texmf-dist/scripts/context/lua/mtxrun.lua" --generate > "$OUT/generate.out" 2>&1 ;;
    make) (cd "$OUT/fmt" && t make $LMT --ini --socket --lua="$MKXL/luat-cod.lmt" "$MKXL/cont-en.mkxl" > "$OUT/make.out" 2>&1) || tail -20 "$OUT/make.out" ;;
    run) cp "$HERE/hello.tex" "$OUT/job/"; (cd "$OUT/job" && rm -f hello.tuc hello.pdf && passes run) ;;
    rerun) (cd "$OUT/job" && sed -i '' 's/This paragraph/This one paragraph/' hello.tex && passes rerun) ;;
  esac
done
