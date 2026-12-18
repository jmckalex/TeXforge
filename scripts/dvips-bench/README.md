# The dvips route's benchmark

How long the `latex` route (pdfTeX writing DVI, each page made into PDF by dvips and
Ghostscript in the converter's workers, docs/10 §6a) takes, on five made-up documents
(`documents.ts`):

| Name | What |
| --- | --- |
| `one-picture` | a 1-page PSTricks picture |
| `pictures-24` | 24 pages, a PSTricks picture on each |
| `plot-3d` | a heavy `pst-plot` and `pst-3dplot` page |
| `nodes` | `pst-node`: 100 nodes and their connections, then nodes in the text (3 pages) |
| `text-only` | ordinary text and equations on the dvips route (15 pages) |

```sh
export TEXFORGE_DATA_DIR=<a scratch folder>   # required: never the application's own
export MPTIKZ_DIR=<mp-tikz-wasm checkout with dist/dvips.* and dist/ghostscript-pdf/>
node --no-warnings scripts/dvips-bench/bench.ts [--work <dir>] [--only one-picture,nodes] [--runs 3] [--json out.json] [--no-split] [--no-session] [--shell-escape restricted|off|full]
```

It takes about a minute. The format and the trees' caches are made first, untimed. Other
programs on the computer change the numbers: each document's line gives the load average.

## What it measures

`session.ts`, a fresh process per document, through `Session` as the application opens it
(page 1 in view, shell escape `restricted` as the application's default unless
`--shell-escape` says otherwise):

- **open cold**: the first open in the process (the converter's workers started, the modules
  compiled, nothing converted yet; the project's cache folder empty): ms to the first page,
  and to `settled`.
- **edit page 1**, **edit last page**: one letter of a word on that page changed; ms from
  the change to that page sent with the new version, and to `settled`.
- **export**: the wasm export (whole DVI, `dvips`, `ps2pdf`).
- **open warm**: the document opened again in a new session of the same process, with the
  converter's workers still running.
- **conversions**: each page's request as the converter timed it (dvips, Ghostscript, waiting
  in the queue, and the handover: the rest, mostly moving the PDF back from the worker).

`split.ts`, on each page's DVI as the session gave it to the converter, in one thread, with
the converter's own code (`run.ts`, texdist's `WasmTools`, the PDF step), median of `--runs`:

- **dvips instance**: making a fresh dvips instance (the worker makes them ahead of time).
- **dvips start-up**, **Ghostscript start-up**: each program's time on a blank page (no
  fonts, no specials): kpathsea reading the trees' `ls-R`, `config.ps` and the font map;
  starting an interpreter and the pdfwrite device.
- **dvips work**, **Ghostscript work**: a page's time less the start-up.
- **drawing**: MuPDF opening the one-page PDF and drawing it at 2× (the preview's workers
  draw it so).

`--json` keeps everything, per page.
