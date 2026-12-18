# Compatibility sweep

Real, public LaTeX documents typeset by TeX Live and by TeXforge's session, and the two PDFs
compared. It finds documents that TeXforge fails on, hangs on, or typesets differently, and
measures how long each takes to settle and how much memory it uses.

The documents are not in the repository. The manifests name them:

- `manifest-arxiv.txt`: arXiv identifiers, with the category and year they were drawn from.
- `manifest-texlive.txt`: documentation sources under TeX Live's `texmf-dist`, with the group
  they were chosen for (beamer, TikZ, biblatex, fontspec, PSTricks…).

## Running it

Everything goes into a work folder outside the repository (`$W`). Downloaded sources are
untrusted: each is unpacked into a folder of its own, nothing in them is run except by TeX, and
latexmk is run with `-norc` so that no `latexmkrc` of theirs is read.

```sh
W=/some/scratch/compat-sweep
export TEXFORGE_DATA_DIR=$W/data MPTIKZ_DIR=../mp-tikz-wasm   # a scratch data folder, never a real one

# The documents: arXiv e-prints (one request every 3 s), TeX Live's own sources (copied).
python3 -I scripts/compat-sweep/fetch_arxiv.py $W --manifest scripts/compat-sweep/manifest-arxiv.txt
python3 -I scripts/compat-sweep/pick_texlive.py $W --manifest scripts/compat-sweep/manifest-texlive.txt

# Each document through TeX Live (latexmk) and TeXforge (run-texforge.ts), then compared.
python3 -I scripts/compat-sweep/sweep.py $W --jobs-high 2 --jobs-low 4
python3 -I scripts/compat-sweep/summary.py $W --failures
```

Without `--manifest`, `fetch_arxiv.py --plan` draws a new sample from the arXiv API, and
`pick_texlive.py` a new sample from `texmf-dist/doc`.

`results.jsonl` has one line per document, with these fields:

- `choose`: the main file and engine, as the application picks them.
- `ref`: latexmk's exit code and time, and the first errors in its log.
- `tf`: the session's phases, open-to-first-page and open-to-settled times, page count, errors,
  the export's outcome and the peak resident memory of the whole process.
- The comparison: page counts, the lowest word-sequence similarity of a page, and the share of
  differing pixels on the worst page at 12 dpi.
- `class`: `pass`, `visible`, `page-count`, `texforge-fails`, `hang`, `crash`,
  `reference-fails` or `both-fail`.

A document that passes keeps only its line. The others keep both PDFs and both logs under
`$W/runs/`.
