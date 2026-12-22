# tikz-editor

Spikes for `docs/22-tikz-editor.md`: can TeXforge read a TikZ picture from a
paper well enough to edit it by hand on a canvas, and write the edit back as
a small change to the source? Made-up pictures only (`pictures/paper.tex`).
Nothing here is product code.

```sh
export MPTIKZ_DIR=<a built mp-tikz-wasm checkout>   # the built-in tree, pgf 3.1.11
export TEXFORGE_DATA_DIR=<a scratch folder>
node --no-warnings spikes/tikz-editor/read.ts        # 1: read four pictures
node --no-warnings spikes/tikz-editor/roundtrip.ts   # 2: nine edits, there and back
node --no-warnings spikes/tikz-editor/latency.ts     # 3: what a picture costs
node --no-warnings spikes/tikz-editor/argument.ts    # 4: a picture inside an argument
```

All four typeset with TeXforge's own pdfTeX (`tfpdftex`, in an `EngineHost`
over an in-memory project), not with the computer's TeX.

| File | Is |
| --- | --- |
| `tex/tfcapture.tex` | The instrumentation: wrappers round seventeen PGF and TikZ macros, read where the marked picture is (the job's first line defines `\tfthis` to read the file, then to mark), so the paper needs no hook and no line of it moves. The picture marked with `\tfthis` reports each statement, each token TikZ's dispatcher looked at with the point the path had reached and the transformation in force, each node (shape, anchors, text box), each soft path, and its box; a copy of the picture is shipped as a page of exactly its size. |
| `pictures/paper.tex` | A made-up two-page paper with four pictures: plain paths; nodes placed with `positioning` and joined by `to`, `edge`, `-|`; scopes, a loop, a macro and a style defined in the body, at `\footnotesize`; a decoration, a plot and a matrix. |
| `run.ts` | Typesets the paper with one picture marked, stops when the picture's page is out. |
| `parse.ts` | A parser of a TikZ subset: statements, scopes, operations, coordinates, options, each with its source span; the rest opaque. |
| `match.ts` | Reads the capture, matches it to the parse, checks the parse against it. |

## What they showed (2026-12-22, Apple M4 Max, load average 6 to 11)

**1. Reading.** Of the 33 items of the four pictures, 28 were read whole and
confirmed by the run, 5 were left opaque (two calls of the paper's own
macro, a `\foreach`, a `plot`, a `matrix`) and still attributed to their
source: the run says how many paths and nodes each made and where. "Confirmed"
is two checks: the tokens TikZ's dispatcher looked at are the ones the parse
predicts, and every coordinate written as plain numbers lands, by the frame
the run reported, where TeX put it (0.02 pt). 28 of 46 path points were such
coordinates; the others follow a node, an anchor or a `calc` expression and
are shown where TeX resolved them. Every node's resolved centre, anchors and
text box came back, the unnamed ones too, and those placed by `right=of`.

Four things the design needs came out of it:

- **The macros can be read at the picture itself**, inside whatever groups
  it is in (a float, `center` at `\footnotesize`), if every definition is
  global and the file is read with no end-of-line character. Nothing is
  added to the preamble, so the same text could be injected at a checkpoint.
- **A file being written is not readable while open.** The capture file's
  last lines sit in the engine's buffer. The macros open it as the picture
  begins and close it before the page is shipped.
- **`\inputlineno` at `\begin{tikzpicture}` may be the next line** (TikZ
  looks ahead for `[`). The host knows the line; the record is not used.
- **The capture macros change nothing the paper typesets.** Its streams are
  byte for byte the same with them as without, except that when the
  picture's page is the first to use a font shared between sizes, pdfTeX
  names that font resource differently (picture 2). The picture's page puts
  the canvas origin where the captured box says, to 0.0005 bp.

**2. The round trip.** Nine edits, each made as the editor would make it,
written back, typeset again and checked (23 checks, all pass): a Bézier
control point; a node placed with `at` (the arrow that starts at its anchor
follows, its source untouched); a corner inside `[shift={(1,2)}, rotate=20]`
with `x=8mm`; a point two scopes deep; a relative point `++(…)` moved alone
(the next relative point is rewritten so that it stays); a node's text (TeX
lays out the nodes placed relative to it again); a node placed by
`right=of idle` dragged further (`right=27.3mm of idle`); a new statement; a
colour and an added option. Each replaces at most 16 characters, in 1 to 4
spans, and nothing else in the source.

**3. Cost** (medians of 9, pdfLaTeX, capture on):

| Picture | Cold: boot, preamble, body before it, picture | The picture alone |
| --- | --- | --- |
| 1 (10 statements, plain paths) | 174 ms | 11 ms |
| 2 (10 statements, 8 nodes, `to` paths) | 216 ms | 39 ms |
| 3 (scopes, a loop, `calc`) | 231 ms | 23 ms |
| 4 (decoration, plot, matrix) | 261 ms | 34 ms |

"Alone" is from the slice in which the picture began to its page: what an
edit costs from a checkpoint just before the picture, the restore (5 to
16 ms, `docs/15` §4) apart. The whole paper to its end takes 264 to 276 ms
without the capture macros and 261 to 284 ms with them over three rounds:
the instrumentation is within the noise. For comparison, a key typed inside
a picture in the paper's own session today (`core/bench/mid-document/keys.ts
--find`, the real conductor) reaches its first changed page in 60 to 77 ms
for pictures 1 to 3, which share a page with the others and the text, and
18.5 ms for picture 4, nearly alone on its page.

**4. A picture inside an argument** (`\resizebox{…}{!}{…}`; a beamer frame is
the same case): every statement reports one line, so lines cannot match
them. With a mark (`\tfmark{i}`) written before each item, each item is
followed by exactly its own statement in the capture, and the picture's page
is byte-identical to the one without marks.

## Not tried

LuaLaTeX and XeLaTeX (the macros use `\pdfpagewidth`; LuaTeX's names
differ); plain TeX; `\tikz` inline; `pgfonlayer`; `remember picture`;
pgfplots; a session with checkpoints (the times for "the picture alone" are
measured in whole runs); pgf 3.1.10 and earlier.
