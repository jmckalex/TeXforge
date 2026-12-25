# TeXforge

A cross-platform editor for TeX and LaTeX with a live preview that follows
the text as it is typed, and source files that are hard-wrapped so that they
work with git.

The preview is produced by the real TeX Live engines (pdfTeX, LuaTeX),
compiled to WebAssembly and run incrementally: after each keystroke the
engine is rewound to a checkpoint just before the changed line and run
forward again, so what is shown is exactly what a clean build would show.

**Status:** 0.8.2. Built and tested on macOS (Apple silicon), with pdfLaTeX,
LuaLaTeX, XeLaTeX, LaTeX through dvips, plain TeX and plain LuaTeX, and
ConTeXt, all typeset live as you type; MetaPost, Metafont and PostScript
files are edited with a live preview. An editor for TikZ pictures (with
pgfplots plots and commutative diagrams) and a table editor are in the
source but switched off in this release (`packages/app/src/shared/features.ts`).
Signed and notarised disk images are attached to the GitHub release,
<https://github.com/jmckalex/TeXforge/releases/tag/v0.8.2>. The project's
page, with a film of it at work and the documentation, is
<https://jmckalex.org/software/TeXforge/>.

## Where to look

| | |
| --- | --- |
| `PLAN.md` | The idea, the decisions, the milestones |
| `docs/00-START-HERE.md` | Reading order, vocabulary, working rules |
| `docs/` | The design, one subsystem per document |
| `docs/15-verified-findings.md` | What has been measured |
| `spikes/` | Feasibility experiments, runnable |
| `packages/` | The code |
| `engines/` | Patches and build scripts for the WebAssembly engines |

## Requirements for development

- Node 23.6 or later
- Emscripten 6.0.9 (for engine builds), default location
  `~/emsdk/upstream/emscripten`, or set `EMSDK_BIN`
- A built checkout of `mp-tikz-wasm` beside this repository, or `MPTIKZ_DIR`
  pointing at one: TeXforge takes its pinned TeX Live sources, its compiled
  objects and its TeX tree from there, and never modifies it

```sh
npm install
npm run typecheck
npm test
```

## Licence

AGPL-3.0-or-later: see `LICENSE`, and `NOTICES` for every third-party
component and its licence. MuPDF, which draws the preview, is under the AGPL;
the TeX engines are GPL-2.0-or-later. `docs/11-app-shell.md` §6 has the
reasoning.

## A note on the documents

The design documents and some comments in the code refer to a working log
(`HANDOVER.md` and a `handover/` folder). That log is kept with the
development copy and is not part of this repository.
