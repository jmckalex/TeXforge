# 14 — Risks and open questions

Ordered by how much of the design each could change.

## 1. Risks

### R1. Eager, whole font embedding fights the engines' font writers — *retired for pdfTeX*

**Done in M5:** pdfTeX's own writers are called at the end of the first
shipout that uses a font; the fallback was not needed; streams and pixels
are identical to the ordinary back end. LuaTeX's writers are M9's to do.

**What.** Both engines write fonts at the end of the job. The preview needs
them at first use (`04-engine-abi.md` §7.4).
**If it goes wrong.** Pages cannot be drawn until the run ends.
**Mitigation.** The fallback is designed: the engine reports each font's
identity and widths and the core writes the font objects itself. Either way
the engine's text operators are unchanged. M5 decides after trying the
writers.
**Confidence the risk is manageable:** high. pdfTeX already has full
embedding (`<<` in a map line) and LuaTeX has `embedding = "full"`; what is
new is only *when*.
**Found since (M7a):** pdfTeX's full embedding fails for fonts with a
built-in encoding while ToUnicode generation is on, which is LaTeX's default
(`04-engine-abi.md` §7.4). The preview patch has to fix that path.

### R2. Rasterising is the slowest step — *retired by measurement*

**Measured in M7a:** 1.2 ms for a text page's visible region with one live
MuPDF document per worker, against a 15 ms target
(`15-verified-findings.md` §7.2). Kept here for the record.

**What.** A 2× text page is several megapixels. The budget gives the
renderer about half of the keystroke.
**Mitigation.** Measure first (M7a, before anything is built on it); draw
only visible tiles, in parallel; keep fonts loaded across keystrokes;
PDFium as an alternative. If none meets the budget, draw the changed band of
the page first, located through the sync records.

### R3. The size probe in `\input` (verified to exist)

**What.** LaTeX observes the size of every `\input` file
(`05-vfs-and-journal.md` §5), so in a multi-file document a strictly
conservative journal re-typesets from the start of the chapter on each
keystroke.
**Mitigation.** Level 0 is correct and merely slower, and for pdfTeX a
30-page chapter is about 60 ms. Level 1 (narrowing for the known kernel
macro) restores the fast path and is guarded by the master oracle. Level 2
(early cut-off) is general.
**Watch for** other observations of the same kind: `\pdffilemoddate`,
`\pdfmdfivesum`, packages that check file dates. The journal makes them
visible: `tf doctor --journal` lists every entry that an edit to a given file
would invalidate.

### R4. LuaTeX memory and garbage collection

**What.** 400 to 650 MiB images; a collection cycle can dirty 80 MiB.
**Mitigation.** Time-spaced checkpoints; a full collection before the
`preamble` checkpoint; one instance instead of two on small machines; cold
storage. LuaLaTeX's budgets are already twice pdfLaTeX's.

### R5. Material read without returning to the main loop

**What.** A line inside a multi-line macro argument has no line boundary
(`07-conductor.md` §3). Typing in a three-page `\footnote` or inside a long
`\begin{tabular}` body replays from where the argument began.
**Mitigation.** It is exact, only slower. Most running text is not inside an
argument. For environments that collect their body (`tabularx`, `align`,
`tcolorbox` with `lrbox`), replay from the environment's start is inherent
to TeX. Measure on the owner's documents before doing more.

### R6. Documents that never converge, or converge slowly

**What.** Some documents need four passes; a few oscillate.
**Mitigation.** The pass limit and the `settled` warning
(`05-vfs-and-journal.md` §6). The page in view is always exact for the
generation in force.

### R7. Slower machines

**What.** Every number is from an M4 Max.
**Mitigation.** The budgets allow three times as long on a 2019 laptop.
Measure early on one (M4's benchmark is a command anyone can run). The design
degrades by getting slower, not by breaking.

### R8. Anchored patches on generated C

**What.** pdfTeX's patches match text in `pdftex0.c`, which web2c generates.
A TeX Live update changes numbers in it (`eqtb[27165]`).
**Mitigation.** The source is pinned; the patcher fails loudly on a missed
anchor; moving to a change file removes the problem. Budget a day per TeX
Live year.

### R9. Emscripten's file-system layer

**What.** TFFS must present correct POSIX semantics to musl through
Emscripten's `FS`, including positions, append mode, and seeks on the PDF.
**Mitigation.** The parity tests exercise it on every engine run. WasmFS is
not used; the JavaScript `FS` with a custom mount is the documented, stable
route.

### R10. A second engine instance is not free

**What.** Double the memory, and the restore work moves rather than
disappears.
**Mitigation.** It is stage 2. One instance with a restore on the path is
already inside the pdfLaTeX budget on the reference machine.

### R10a. Writing into the project folder

**What.** TikZ's figures are the one write into a project folder TeXforge
makes (`19-tikz-externalisation.md` §6), and the project's own TeX code
chooses the names: a document could try to have TeXforge overwrite a file
it did not make, or write through a link out of the folder.
**Mitigation.** Only bytes TeXforge's own figure jobs made, at a settled
state; never over a file whose content is not in TeXforge's ledger as one it
wrote under that name; never through a link, into a hidden folder or out of
the project; the folder never created; `O_EXCL` temporary files renamed into
place, `.md5` last. A user setting turns it off. What remains is another
process of the user's swapping the folder between the last check and the
rename.

### R11. The licence

**What.** MuPDF makes the application AGPL.
**Mitigation.** A decision for the owner, with PDFium as the exit
(`11-app-shell.md` §6). No code depends on the answer.

## 2. Open questions for the owner

1. **AGPL or swap the renderer?** (R11.)
2. **Which of your documents should be the acceptance corpus?** A book with
   `\include`d chapters, heavy mathematics, TikZ, biblatex. They would stay
   outside the repository, referenced by a manifest.
3. **LuaHBTeX.** If your own LuaLaTeX documents use `Renderer=HarfBuzz` (or
   need complex scripts), it moves from stage 3 to stage 1. It needs
   HarfBuzz built to wasm and linked into the engine.
4. **PDF inclusion under pdfTeX** needs the real `pdftoepdf` in the wasm
   build. The design assumes TeXforge builds it; would you rather it went
   into mp-tikz-wasm, so both projects have it?
5. **The date.** The default tells the engine it is local noon today. If you
   prefer `\today` frozen per project until asked, say so.
6. **Sentence mode's defaults.** Whether an over-long sentence is broken at
   the column by default, and the abbreviation list, are matters of taste
   that are yours.

## 3. Things deliberately not done

- **No model of TeX's semantics** (dependency graphs of paragraphs, a
  parser that decides what an edit affects). The engine is the only authority
  on what a document means.
- **No approximate preview** (re-flowing a paragraph outside TeX and patching
  the bitmap). It would be faster and it would be wrong.
- **No automatic `\includeonly`.** It changes the output.
- **No shared-memory engine threads.** One actor per project is simpler than
  any locking scheme and fast enough.
