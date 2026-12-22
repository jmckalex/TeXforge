#!/bin/bash
# Native ConTeXt from TeX Live, read-only: every cache and output goes under $OUT.
# usage: native.sh <out-dir> <mkiv|lmtx> <step...>   steps: make, run, rerun (edit one word, run again)
set -eu
OUT=$1; ENGINE=$2; shift 2
TL=${TL:-/usr/local/texlive/2025}
HERE=$(cd "$(dirname "$0")" && pwd)
export PATH="$TL/bin/universal-darwin:/usr/bin:/bin"
mkdir -p "$OUT/home" "$OUT/cache" "$OUT/var" "$OUT/config" "$OUT/job"
export HOME="$OUT/home" TEXMFCACHE="$OUT/cache" TEXMFVAR="$OUT/var" TEXMFCONFIG="$OUT/config"
# MkIV: TeX Live 2025's trac-vis.lua does not compile under LuaTeX's Lua 5.3 (over 200 locals in
# one function); $OVERRIDE (a tree holding a fixed copy, made by fix-mkiv.sh) goes first as TEXMFHOME.
[ -n "${OVERRIDE:-}" ] && export TEXMFHOME="$OVERRIDE"
# `context --luatex` redirects through luametatex's mtxrun and then finds no mtx-context.lua: call
# LuaTeX's own mtxrun.
ctx() { if [ "$ENGINE" = mkiv ]; then luatex --luaonly "$TL/bin/universal-darwin/mtxrun.lua" --script context --luatex "$@"; else context "$@"; fi; }
exec 3>&2
t() { local s=$(perl -MTime::HiRes=time -e 'printf "%.3f", time'); "$@"; local e=$(perl -MTime::HiRes=time -e 'printf "%.3f", time'); echo "TIME $(perl -e "printf '%.2f', $e-$s") s: $*" >&3; }
for step in "$@"; do
  case $step in
    generate) if [ "$ENGINE" = mkiv ]; then t luatex --luaonly "$TL/bin/universal-darwin/mtxrun.lua" --generate; else t mtxrun --generate; fi > "$OUT/generate-$ENGINE.out" 2>&1 ;;
    make) t ctx --make > "$OUT/make-$ENGINE.out" 2>&1 ;;
    run) cp "$HERE/hello.tex" "$OUT/job/hello.tex"; (cd "$OUT/job" && t ctx --synctex hello.tex > "../run-$ENGINE.out" 2>&1) ;;
    rerun) sed -i '' 's/This paragraph/This one paragraph/' "$OUT/job/hello.tex"; (cd "$OUT/job" && t ctx --synctex hello.tex > "../rerun-$ENGINE.out" 2>&1) ;;
  esac
  [ -f "$OUT/job/hello.syncctx" ] && mv "$OUT/job/hello.syncctx" "$OUT/job/hello.synctex"
  true
done
