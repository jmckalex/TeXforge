#!/usr/bin/env bash
# make.sh -- make the figures of corpus/pdf-figures with native tools (TeX Live's pdfLaTeX,
# Ghostscript, qpdf, matplotlib, ImageMagick, sips).  They are stored in the corpus, so this runs
# only to remake them:
#
#   bash corpus/lib/pdf-figures/make.sh [outdir]      # default: corpus/pdf-figures
#
# Writes <outdir>/figures/*.pdf, *.png, *.jpg, figures/sub/inner20.pdf, and the regenerated
# versions the oracle's fuzzer swaps in (<outdir>/fuzz-variants/<project path>/<name>.pdf).
# Ghostscript and matplotlib write no date here, pdfTeX the fixed one; a remake is not byte for
# byte the stored files (tool versions), so remake only to change them.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUTDIR="$(mkdir -p "${1:-$HERE/../../pdf-figures}" && cd "${1:-$HERE/../../pdf-figures}" && pwd)"
export PATH="/Library/TeX/texbin:$PATH" SOURCE_DATE_EPOCH=1735732800 FORCE_SOURCE_DATE=1 TZ=UTC
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
cp "$HERE"/*.tex "$W/"
cd "$W"
tex() {   # jobname, prelude, file
  pdflatex -interaction=batchmode -jobname="$1" "\\pdftrailerid{}$2\\input{$3}" >/dev/null
}
mkdir -p "$OUTDIR/figures/sub" "$OUTDIR/fuzz-variants/figures/plot13.pdf" "$OUTDIR/fuzz-variants/figures/curve.pdf" "$OUTDIR/fuzz-variants/figures/bars17.pdf"
tex plot13 '' plot13;                        cp plot13.pdf "$OUTDIR/figures/plot13.pdf"
tex plot13b '\def\amplitude{0.6}\def\tfspan{6}' plot13; cp plot13b.pdf "$OUTDIR/fuzz-variants/figures/plot13.pdf/wider.pdf"
tex flow15 '' flow15;                        cp flow15.pdf "$OUTDIR/figures/flow15.pdf"
tex pages '' pages;                          cp pages.pdf "$OUTDIR/figures/pages.pdf"
tex inner20 '' inner20;                      cp inner20.pdf "$OUTDIR/figures/sub/inner20.pdf"
tex bars '' bars
tex barsb '\def\tfbars{2.0/red,1.1/orange,2.9/teal,0.7/violet}' bars
for b in bars barsb; do
  gs -q -dSAFER -dNOPAUSE -dBATCH -sDEVICE=pdfwrite -dCompatibilityLevel=1.7 -sOutputFile=$b-17.pdf $b.pdf
done
cp bars-17.pdf "$OUTDIR/figures/bars17.pdf"
cp barsb-17.pdf "$OUTDIR/fuzz-variants/figures/bars17.pdf/heights.pdf"
python3 "$HERE/curve.py" curve.pdf 0;        cp curve.pdf "$OUTDIR/figures/curve.pdf"
python3 "$HERE/curve.py" curve1.pdf 1;       cp curve1.pdf "$OUTDIR/fuzz-variants/figures/curve.pdf/damped.pdf"
# Bitmaps: a small colour field (PNG, palette-free RGB) and a JPEG of it.
magick -size 160x100 gradient:'#2a6f97'-'#f4d35e' -fill '#c1121f' -draw 'circle 80,50 80,20' \
  -define png:exclude-chunks=date,time -strip field.png
sips -s format jpeg -s formatOptions 80 field.png --out photo.jpg >/dev/null
cp field.png photo.jpg "$OUTDIR/figures/"
for f in "$OUTDIR"/figures/*.pdf "$OUTDIR"/figures/sub/*.pdf; do
  printf '%-28s %s\n' "${f#$OUTDIR/}" "$(head -c 8 "$f")"
done
