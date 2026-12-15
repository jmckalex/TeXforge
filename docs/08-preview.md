# 08 — The preview

From the engine's PDF objects to pixels, and back from a click to a source
line.

The owner's idea was to keep the output in a parsed form and never write and
re-read a file. This is that: the engine's own PDF objects, captured as they
are produced, grouped by page, drawn by a PDF renderer that is given exactly
the objects one page needs. No document-sized PDF exists during editing.

## 1. The object store (core)

The engine writes its PDF into an overlay stream as always. The object hook
(`04-engine-abi.md` §7.2) tells the core where each object starts, so the
store is an index over that stream:

```ts
interface PdfObjectRecord { num: number; offset: number; length: number; kind: ObjKind; page: number | null }
```

- **By number.** The latest record for a number is the object. (An engine
  may reserve a number and write the object later; until then it is absent.)
- **Rollback** truncates the stream to the checkpoint's mark and drops the
  records beyond it. Nothing else.
- **Pages.** The page hook closes a page: its Page dictionary, its contents
  stream, its annotations, and anything else written since the previous page
  that only this page refers to.
- **Closure.** A page *needs* every object reachable from its dictionary
  other than through `/Parent`, and other than through another Page or
  page-tree node: a link may name another page by reference (pdfTeX's
  `goto page`, an explicit `/D [N 0 R …]`), and that must not pull the other
  page in. Reachability is found by scanning each object's dictionary part
  for `N 0 R`; the objects are uncompressed in preview mode, and stream
  bodies are skipped by their length. An object first reached from two pages
  is shared, and so is every font (`/Type /Font`) and everything reachable
  from a shared object, whatever its use, because fonts are sent once.
  M7a's splitter (`packages/preview/src/assemble/split.ts`) implements these
  rules over a stock PDF.

Objects are sent to the renderer as byte ranges of the stream, transferred,
not parsed further.

**As built (M5, `packages/core/src/objects/`).** `ObjectStore` takes the
three hooks (`pdfObject`, `page`, `destination`) and a `read()` that returns
the overlay's PDF stream (a view; the store copies what it returns). Rules
settled on the way:

- A page's bundle includes its Page dictionary. Shared status is acquired as
  pages ship: an object own to page 3 becomes shared when page 7 needs it;
  page 3's bundle, which carries its own copy, stays valid.
- `takeChanges()` returns, after each page, the shared objects whose bytes
  differ from the newest version already given out (one `Resources` at the
  current epoch) and the pages that are new or changed. After a rollback and
  re-run the fonts come back byte-identical and are not sent again.
- *Missing objects.* A number a page refers to that has no object yet is
  missing (`04-engine-abi.md` §7.8: pgf writes its ExtGState, Pattern and
  ColorSpace dictionaries at the end of the document). When it is written the
  waiting pages gain it as a shared object and are reported changed (Page and
  Pages nodes excepted). Until then a version given out earlier stands in for
  it in `needs` (`standIns`), so after the first complete run such pages draw
  correctly at their page hook, as long as the edit did not change the
  dictionary. In the first run they draw without it (no transparency or
  pattern) until the end of the document. Measured: on the TikZ test document
  each page waits for 3 objects; at the end every page is pixel-identical,
  and after a rollback every page is identical at its hook.
- `mark()`/`rollback()` follow checkpoints; an undo log covers
  classification, waiting pages and late arrivals. What has been given out is
  kept.

The session calls, per run: `pdfObject`/`page`/`destination` from the engine
events; after each `page`, `takeChanges()`, then sends `resources` (if any)
and `pageMessage(i, versions)` for each page in `pages`; `finish()` and
`takeChanges()` once more at the end of the job; `mark()` with each
checkpoint and `rollback(mark)` plus `epoch = e` on restore; `forgetGiven()`
on `clear-cache`; `object(num)` for a `resource` request; `destinations()`
for links.

**Shared objects and epochs.** A font's objects are megabytes and are sent
once. But after a rollback to before a font's first use, the engine may give
that object number to something else. So the renderer keeps shared objects by
number *and epoch*, and a page of epoch *e* resolves a number to the newest
version not later than *e*. Versions no kept page can reach are dropped.

## 2. A page as a small PDF

The renderer process holds the shared objects it has been sent. To draw page
*i* it assembles, in memory:

```
%PDF-1.5
<the page's own objects, verbatim>
<the shared objects the page needs, verbatim>
P 0 obj << /Type /Pages /Kids [ <page> 0 R ] /Count 1 <inherited> >> endobj
C 0 obj << /Type /Catalog /Pages P 0 R >> endobj
xref … trailer << /Root C 0 R /Size … >> startxref … %%EOF
```

- `P` is the number the page names as its `/Parent`. The engine has reserved
  it and will not write it until the end of the job, so it is free.
- `C` is a number above every number the engine has allocated.
- `<inherited>` carries whatever the engine would put on its page-tree root
  (`\pdfpagesattr`), reported by the page hook.
- The cross-reference table is sparse: entry 0, then one subsection per run
  of consecutive object numbers present; numbers not listed are free. MuPDF
  opens it without repair. Object numbers are never rewritten, so no
  object's bytes are touched. Every object is taken to have generation 0,
  which is what both engines write.

This is a few hundred kilobytes with fonts (fonts embedded whole: 67–607 KB
for the test pages of M7a) and is built by concatenation in about 0.05 ms.

**Three ways to feed the renderer.** All sit behind the `Rasteriser`
interface of §3; all three are implemented in `packages/preview/src/raster/`
and all three draw every test page bit-identically to the whole PDF.

1. *A fresh document per page*, as above. Simplest. The renderer parses the
   fonts a page uses each time the page changes.
2. *One growing document with incremental updates.* Append new objects and a
   new cross-reference section; reopen. Parsing stays cheap, but loaded fonts
   are still lost at each reopen.
3. *One live document, mutated.* Keep a `PDFDocument` open per worker and
   insert or replace objects through the library's object API, so that loaded
   fonts and their glyph caches survive across keystrokes.

**Measured in M7a; (3) is recommended.** On the reference machine, a keystroke
on a text page at 2× (new content stream, same fonts; the visible
1191 × 1000 pixels drawn in one worker) costs 6.4 ms with (1), 6.5 ms with
(2) and 1.2 ms with (3), medians of 60. Mathematics: 7.1, 7.1, 1.0 ms. A
fresh document spends about 4.4 ms loading fonts and 1.2 ms rasterising
glyphs it has already rasterised before; (2) saves only the assembling,
which costs 0.05 ms. With (3) the update itself (parse the changed objects,
write them through the object API, reload the page) costs 0.02 ms. A TikZ
page with a shaded pgfplots surface costs 4.2 ms with (3), almost all of it
rasterising the shading. Tables and method: `handover/preview.md`.

What the live document needs from MuPDF's JavaScript API (`mupdf` 1.28),
as found in M7a (the store behaviour is checked by
`packages/preview/test/live.test.ts`):

- There is no call that parses PDF source into an object. The renderer
  parses each object itself (`src/assemble/value.ts`) and rebuilds it with
  `newDictionary`, `newIndirect`, … ; `writeObject` replaces the object and
  `writeRawStream` its stream. An object number at or beyond the
  cross-reference length must first be allocated with `createObject`.
- **MuPDF's resource store is not invalidated by `writeObject`.** A font or
  a shading replaced in place is still drawn from the store with its old
  content (images, functions and colour spaces are cached the same way and
  are treated alike, untested). Replacing an object of such a kind must be
  followed by `emptyStore()`, which drops every cached resource of the
  worker; there is no targeted eviction. Page dictionaries, content streams,
  resource dictionaries and form XObjects are read afresh and need no purge.
  On the keystroke path only those change.
- One document serves every page: its page tree has a single node, the
  drawn page's `/Parent` number, pointed at whichever page is drawn
  (rewritten with `writeObject`, about 0.01 ms). The feeder destroys and
  loads the `PDFPage` again after any change, which costs about 0.01 ms (a
  changed content stream is drawn even without it).
- A document holds one version of each number. A page whose objects (by
  epoch) differ from those loaded has them written before it is drawn; two
  visible pages of different epochs that share a number make each other
  write their version on every switch (correct, but not free).

## 3. Rasterising

```ts
interface Rasteriser {
  setResources(epoch: number, objects: PdfObject[]): void;
  setPage(index: number, page: Page): void;                 // replaces any earlier version
  render(index: number, tile: Tile, scale: number): Promise<RasterBitmap>;
  text(index: number): Promise<TextLine[]>;                 // for selection and search
  links(index: number): Promise<LinkInfo[]>;
  drop(index: number): void;
}
```

`render` returns RGBA pixels (`packages/preview/src/raster/types.ts`), not
an `ImageBitmap`: the worker turns them into one
(`createImageBitmap(new ImageData(pixels, w, h))`) and transfers it, and
the same code runs under Node for the benchmark. The worker should copy
MuPDF's pixels into a buffer it reuses, or hand the view of wasm memory
straight to `ImageData`: a new array of several megabytes for every drawing
costs a garbage collection every frame or two.

**MuPDF** (the `mupdf` package: the official WebAssembly build,
AGPL-3.0-or-later) in two to four Web Workers of the renderer process. Reasons:
it is the fastest renderer available as wasm, it draws Type 1, CFF, TrueType
and Type 3 fonts and every PDF graphics operator TikZ emits, and it gives
structured text and links.

PDFium is the alternative if the licence or the measurements say so (the
owner has built it before); PDF.js is the fallback of last resort, being
several times slower at rasterising. The interface above is all the viewer
knows.

**Tiles.** A page is drawn in tiles of 512 device pixels square at the
current scale times the display's pixel ratio. Visible tiles first, then one
screen ahead in the scroll direction. Bitmaps are transferred to the UI
thread as `ImageBitmap` and drawn on canvases. Tiles are for scrolling,
zooming and the bitmap cache, not for the keystroke.

**The keystroke path** draws the visible part of the target page as one
pixmap (or a few full-width bands), in the worker that holds the page in its
live document: 1.0–1.2 ms for a text or mathematics page at 2× or 220 dpi
(M7a). Splitting it into tiles costs more, not less, in one worker: a 1400 ×
1000 viewport on a 512-pixel grid is six to nine tiles at 2× (the page's
1191-pixel width limits it to three columns) and up to twelve at 220 dpi,
they cover 50–100 % more pixels than the viewport, and each tile either
interprets the page again or replays a display list (on the text page at 2×,
5.6 and 3.2 times the single pixmap). Fanning tiles out to other workers
would need the page loaded, fonts and all, in each of them. So pages have a
home worker, and parallelism is across pages, not across the tiles of one
page.

A tile is bit-identical to the same tile from the whole PDF. For text and
line art it is also the whole-page drawing cut up. Shadings and scaled
images are sampled over the clipped area and differ slightly at the seams
(at most 17/255 on the TikZ test pages), and so does replaying a display
list at 220 dpi (at most 8/255). That is invisible in practice, but the
oracle must compare like with like.

**Workers.** The first drawing in a new wasm instance took 23–28 ms in M7a,
against 6–7 ms for a cold page later, while the code tiers up. Each worker
is warmed at start by drawing a small built-in page.

**Caches.** Bitmaps by (page, epoch, scale, tile), capped by bytes (default
512 MiB). The display list of a page, kept while the page is visible, makes
zooming and scrolling cheap.

**Zooming** shows the old bitmaps scaled until the new tiles arrive.

**As built (M7, `packages/preview/src/worker/`, `src/viewer/`).**

- *Pieces.* A page of at most 2400 × 2600 device pixels (an A4 page up to
  about 290 % at 2×) is drawn whole, in one pixmap; a larger one in tiles of
  1024 pixels square, from the page's display list. Not 512: measured in Node
  on the fixture's text, math and TikZ pages, a whole page at 2× costs
  1.3–1.7 ms, the same page in 1024-pixel tiles 1.8–1.9 ms and in 512-pixel
  tiles 4.2–4.6 ms; at 4× (2224 × 3146) 2.5–3.3, 5.7–6.1 and 12.3–13.7 ms.
  Each tile replays the whole list, so the cost grows with the number of
  tiles. The limit on whole pages is memory (a page at the limit is 25 MB of
  bitmap), not time.
- *Workers.* `min(4, max(2, logical processors / 4))` module workers (four
  on the reference machine), each with a `RasterCore`: one `MupdfRasteriser`
  with the live document, the shared objects by number and epoch, and a
  priority queue (keystroke, visible, ahead, text). Page *i* lives in worker
  *i* mod *n*. A worker yields to its message queue between jobs; a page
  message that carries a keystroke drawing runs it at once. A worker that
  dies is replaced and given the shared objects and its pages again.
- *Bitmaps.* The worker hands the view of wasm memory straight to
  `createImageBitmap(new ImageData(view), { premultiplyAlpha: 'none',
  colorSpaceConversion: 'none' })`, which copies it before it returns
  (checked in Electron 44): one copy, 0.3 ms for 1.2 Mpx instead of 1.1 ms
  with the default options. The bitmap is transferred to the UI thread and
  shown by a canvas with a `bitmaprenderer` context, without a further copy.
  The canvas holds exactly MuPDF's pixels (end-to-end test, SHA-256).
- *Content-Security-Policy.* A dedicated worker runs under its own
  response's policy, so `'wasm-unsafe-eval'` is in the policy of
  `raster-worker.js` only; the page's policy is unchanged and no WebAssembly
  can run in the page.
- *Caches.* Bitmaps are kept by the viewer in a byte-capped LRU (512 MiB);
  those of the pages on screen are pinned. Display lists are kept for the
  visible pages only (the viewer tells each worker which). A page of the
  60-page fixture document at fit-width on a 1400-pixel window is 6.9 MB, so
  the whole document stays cached (400 MiB).
- *Pages that refer to objects they do not carry* (a provisional page's late
  ExtGState, a link naming another page) must not find what another page left
  in the live document under that number: the feeder writes `null` there
  before drawing (`danglingRefs` in `src/raster/feed.ts`).

## 4. The viewer

A virtualised vertical list of pages (optionally two-up, or horizontal). Each
page is a positioned box with its tiles, a text layer and a link layer.

**No flashes.** A page's old tiles stay until all the visible new ones are
ready, then swap in one frame. A stale page is drawn as it is, **with no
mark of its own**: whether the document is up to date is said in the
application's status bar ("Typesetting…", "Updating cross-references…",
"Up to date"; docs/11), and nowhere in the preview. (Until 2026-12-15 a
thin marker stood in the gutter beside a page that had stayed stale for a
second; it was removed, because what it meant was not evident and a state
belongs in the status bar.) The rule for anything that reports state in
the preview or the status bar: nothing may appear and disappear within one
keystroke's round trip. A page that failed to typeset
shows the last good bitmap with an error badge.

As built (2026-12-13), the rule's other cases, each checked frame by frame
while typing by the application's `e2e:blink` (an A → B → A within 400 ms
of anything visible is a failure):
- *Diagnostics* (editor markers and underlines, Problems rows and count):
  what the session's rollback leaves out at a new epoch is kept until that
  epoch's run ends (docs/03 §4); a new warning is shown once it has been
  reported for 500 ms, a new error at once.
- *The status bar's words:* a busy state is shown after 400 ms and then
  stays at least 600 ms; the pages field is the document's page count, the
  pages already current are in its tooltip (that count starts again with
  every key).
- *The follow mark* marks a jump (another page, or more than 40 points from
  the last hit), not each keystroke's forward reply.

**Scroll anchoring.** When pages before the viewport change in number or
size, the viewport's content must not jump. The anchor is a source position,
not a pixel offset: the viewer remembers what it is showing in source terms
(through the sync records, §6) and restores that after an update. When the
preview follows the cursor, the anchor is the cursor.

**Following the cursor.** After a keystroke, the cursor's position on the page
is found by forward search. If it is outside the middle 60 % of the viewport,
the view scrolls, smoothly and only as far as needed. A cursor that has moved
to a new page is followed to it. The brief mark that shows where the cursor is
marks a jump, not a keystroke: typing in one place does not mark it again.

**Page count.** The scroll extent uses the last known page count and sizes;
stale pages hold their place.

**As built (M7).** `ViewerController` (`src/viewer/controller.ts`) holds the
logic without the DOM; `ViewerView` (`view.ts`) is the DOM; `src/pane.ts` is
the shell's `PreviewPane`.

- *The swap rule.* A page's bitmaps are layers, newest on top. A new bitmap
  that is entirely off screen is shown at once. One that is on screen waits
  until the waiting and shown bitmaps of the page's current version and
  scale cover its whole visible part; then all of them go on top in one task,
  so one frame shows the change. Layers that the current ones cover are
  released. Sampling the canvas composite every frame through eight edits
  shows only the two versions of the page, eight changes, no blank area.
- *The keystroke path.* A page whose content changes while something of it is
  on screen is sent to its home worker together with a request for exactly
  its visible rectangle, in one message, before anything else is done with
  the message; the rest of the page follows at a lower priority and replaces
  the partial drawing. A page re-sent in a new epoch with the same objects
  (as resolved by epoch) keeps its content version and is not drawn again.
- *While keys arrive* (a page on screen changed through the keystroke path
  less than 300 ms ago) only what is on screen is drawn: the visible part of
  the edited page first, then visible pages that have nothing at the current
  scale; the rest of a changed page and the screen ahead wait until the
  typing pauses (2026-12-13: they were 2.3 whole-page drawings a key in the
  article, most of them superseded by the next key before anyone scrolled to
  them; `handover/perf-app.md`). 300 ms is under the thumbnails' 400 ms, so
  the thumbnails still come after all of it.
- *Shared objects* are kept by number and epoch in the model and in each
  worker, and pruned whenever a new epoch begins (and at `settled`): kept
  are the versions that the epochs of the held pages, the newest epoch and
  the epoch of the page each worker holds resolve to. Pruned only at
  `settled`, they grew by 15 MB a copy per 250 keys of typing without a pause
  (five copies: the window's and four workers'), since every run that
  reaches the end brings that epoch's fonts again.
- *Staleness* is exactly §5 of `03-session-protocol.md`, plus `provisional`
  pages, which are stale whatever their epoch until the page comes again
  without the flag. Shared objects a page needs that the viewer does not have
  are asked for with `resource`, and the page is drawn again when they come.
- *Anchoring.* The anchor is taken when the user scrolls (not when the viewer
  does): the viewport's top edge as a page and fraction, and a source line
  with the offset from it when the page has sync records. After a change of
  page count or size it is restored by line if the line is found on the pages
  around (records of a line's new version may need `mapLine`, which the
  editor can provide), else by page and fraction. When sync records arrive
  near the anchor it is restored again, but only if the line is found, so
  that pages arriving one by one do not make the view jump back and forth.
  The anchor keeps the top of the line's box it was taken from, and on its
  own page is restored to the line's box nearest that top: a source line set
  as several output lines, or with a figure, has boxes at several heights,
  and taking its first box moved the view by the distance between them on
  every re-delivery (680 px a key in the PDF-figures document). The rule,
  tested: pages delivered again unchanged move the view by 0 px.
- *The viewer's own smooth scroll* (the follow, a link) owns the scroll until
  it arrives: the anchor is taken at its end when it starts, its steps do not
  move the anchor, and a restore meanwhile moves its end (still smoothly, or
  by a jump if the end is now more than two screens away) instead of cutting
  it short with a jump, which is what left the view 1,300 px above the
  cursor in the PDF-figures document. The user takes it over by scrolling (a
  wheel, a touch, a pointer on the scroller, a scrolling key), by a step away
  from its end, or when it has not moved for 400 ms.
- *Following the cursor.* The viewer does not know the cursor (the shell
  merges the editor's cursor into `View`). The session, which does, sends a
  `forward` reply with `id: 0`, unasked, after the page the cursor is on has
  shipped, if `View.follow` is set (the fixture session does this). The
  viewer shows a reply to its own request always, an unasked one only when
  following and not within 600 ms of the user scrolling the preview (the
  follow does not fight the user): it scrolls if the hit is outside the
  middle 60 % of the viewport (of where the view is going, if a smooth
  scroll is on its way), as far as needed, and marks the hit for 0.9 s if it
  is a jump.
- *A cursor move without an edit* (2026-12-13; the shell, `#followCursor`).
  The session's own follow only comes after an edit, so after a click or a
  jump in the source the preview stayed where it was until the first key's
  pages came (the first key after a jump p95 1.1-1.7 s in the TikZ, figures
  and book documents). Now, with Follow on, when the editor's cursor moves to
  another line by anything but an edit (a click, the arrow keys, Go to Line,
  the outline, a problem, the Log panel: the editor's `moved`), the shell
  sends `forward { file, offset, id }` (id ≥ 1,000,000) at once, before the
  editor's `View` with the new cursor, which follows 150 ms after the move as
  before; while the cursor keeps moving, at most one every 300 ms and one
  more for where it rests. Not for a cursor moved by an edit (typing, a
  refill, undo), and not within 1 s of an inverse search revealing the line
  (the preview is there already). The reply is given to the preview as an
  `id: 0` reply, so it is shown under the follow's rules above (once marked,
  as a jump). For the session this request is the earliest sign of where the
  next keys will go.
- *The session inspector* (ⓘ), while hidden, touches no DOM as messages
  come (it did 360-3,000 changes a key): it keeps the last 200 lines as text
  and which rows changed, and brings its DOM up to date once the messages
  have paused for 300 ms, or at once when opened; meanwhile its element
  carries `data-pending`.
- *Zoom* is fit width, fit page or a percentage (10–800 %), with ctrl-wheel
  and trackpad pinch around the pointer; during a pinch nothing is drawn
  until it has rested for 150 ms. Two-up shows pairs. A page that failed
  (status `failed`, a fatal diagnostic with a page, or a drawing error) keeps
  its last bitmap and gets a badge.

**As built (project tools, 2026-12-13; `handover/project-tools.md`).**

- *Fit and zoom per project.* View → Fit Width (⌘9), Fit Page (⌘8), Actual
  Size (⌘0). The mode, not the zoom it gives, is what is kept: a pane that is
  resized (the splitter, the window, the thumbnails strip opening) is fitted
  again. The pane reports a changed zoom mode, spread or strip
  (`PreviewViewApi.onViewChange`, `src/viewer/layout/view-state.ts`); the
  shell keeps them per project in main's `project-view.json` beside the user
  settings (never in the project) and gives them back when the project is
  opened again.
- *Spreads.* View → Two-Page Spread (pages 1–2, 3–4, …) and Two-Page Spread,
  First Page Alone (the `book` layout: page 1 alone on the right, then
  2–3, 4–5, …, odd pages on the right, as a printed book). Fit width and fit
  page fit two pages across. Forward and inverse search, the follow mark,
  and anchoring are the controller's and do not depend on
  the layout.
- *Thumbnails.* View → Page Thumbnails (⌥⌘P, and *Pages* on the pane's
  toolbar) shows a strip of every page beside the pages
  (`src/viewer/layout/thumbnails.ts`): the pages on screen marked, a click
  goes there, the strip grows and shrinks with the document and follows the
  scroll. Thumbnails are drawn lazily by the same raster workers (each page's
  home worker, which already holds its latest version) at 104 CSS pixels
  wide, at a priority after every other (4; `PRIORITY` is 0–3), and only
  while the viewer has no drawing pending and no page has arrived for
  400 ms, one at a time per worker, those in the strip's view first: typing
  draws none, and a keystroke's page waits at most for one small drawing in
  progress. A page's thumbnail is drawn again when its content version
  changes, into the same canvas, which is never cleared first (§4, no
  flashes); a page never drawn shows its outline and number. Measured on the
  300-page book (16 cores, the machine 60–80 % idle; keydown to the frame
  presenting the visible page's new bitmap, 60 keys each): 300 ms between
  keys, strip closed p50 96.0 / p95 106.6 ms, open 97.9 / 109.9; 700 ms
  between keys, closed 97.1 / 107.7, open 100.1 / 110.3 (two thumbnails
  drawn during the run: pages kept arriving); 1300 ms between keys (40 keys,
  a thumbnail redrawn after every key), closed 113.7 / 121.1, open
  102.4 / 119.2. The differences are within the run-to-run spread
  (`packages/app/test/measure/thumbnails.ts`).

## 5. Text, search, links

- **Selection and copy** use MuPDF's structured text for the page: runs with
  quads, laid over the bitmap as transparent selectable text.
- **Find in preview** searches the structured text of all loaded pages.
- **Links.** Annotations come from the page's own objects. An internal link
  names a destination; the core has the destination table from the engine's
  hook (`04-engine-abi.md` §7.6) and resolves it to a page and position. A
  click scrolls there, and, with a modifier, moves the editor to the source of
  the target. External links open in the system browser after confirmation.

**As built (M7).** The text layer is MuPDF's structured text, one transparent
span per line scaled to its box. Find folds case and diacritics and joins a
word hyphenated at a line end. Links are read by the viewer from the page's
own `/Annots` (`src/viewer/links.ts`): URI actions, `GoTo` and `/Dest` with
an explicit destination (resolved through the held pages' page-object
numbers) or a name. The protocol has no message for the destination table,
so the viewer accepts `{ type: 'destinations', epoch, names: { [name]: {
page, x, y } } }`, with page coordinates in points from the top left; the
fixture session sends it at the end of each run, and the real session must
(from `ObjectStore.destinations()`, converting from scaled points at the
bottom left). An external link asks first, in the pane; opening it needs the
shell (only the main process can), so `PreviewHost` would need an
`openExternal(url)`; without one the pane offers to copy the address.

## 6. Source and preview in step

**The data.** SyncTeX, which both engines already contain. It is written
uncompressed to an overlay stream; the core splits it by page and turns each
page's records into the flat array of `Sync` (`03-session-protocol.md` §3):
boxes with a file and a line. SyncTeX gives lines, not columns.

**Inverse search** (click in the preview): the smallest box containing the
point gives file and line. The column is recovered by matching: take the
structured text around the click, and find the clicked word in that source
line. The page may be stale, so the line is carried through the editor's
change history from the version the page was typeset from (`Page.versions`)
to the current text.

**Forward search** (cursor to preview): the records for the cursor's file and
line give boxes on a page; the cursor's column picks the word, by the same
matching in the other direction.

**While typing**, forward search runs on the page that just shipped, so the
preview can show where the cursor is: a faint caret or a highlight of the
current line, for a moment.

**Macros.** Text produced by a macro maps to the line of the macro's use.
That is SyncTeX's behaviour and it is the right one for an editor.

TeX+ records provenance to the glyph; if it becomes a back end, `Sync` gains
columns and the matching step goes away.

**As built (M5, `packages/core/src/sync/`).** `SyncSplitter` reads
`<job>.synctex(busy)` (SyncTeX's name for the file until the end of the job)
at each page hook and turns the page's sheet into records. Units: PDF points
from the page's top-left corner, y downward; y is the baseline, height up,
depth down; a forward hit's rectangle is `[left, top, right, bottom]`.

- SyncTeX writes a point record (`x`, `k`, `g`, `$`) where its item *ends*: a
  kern at x with width w spans x − w to x. Each point becomes a cell from the
  previous point (or nested box, or the hbox's left edge) to its own x, with
  the hbox's height and depth, so a line's cells tile it.
- Void boxes are records; an hbox is a record only if it has no points of its
  own; vboxes are not (they span lines and carry the line where they began).
- Forward search returns the runs of cells with the file and line, merged
  along the baseline, those with an area first; with no exact line, the
  nearest line of the file. Inverse search takes the smallest record with an
  area that contains the point, else the nearest.
- Measured: the records split at the page hooks equal those of the ordinary
  run's `.synctex`; forward then inverse returns the line for every source
  line typeset as text (38 of 38, 18 of 18). Inside a TikZ picture the
  drawing commands' records coincide, so a click there cannot tell two
  `\shade` lines apart.

## 7. Exactness

The preview must show the pages a clean build shows. The checks
(`12-testing.md` §3):

- each page's content stream in preview mode is byte-identical to the same
  page's stream from the unmodified engine with compression off;
- a page drawn from its bundle is pixel-identical to the same page drawn by
  the same renderer from the engine's complete, ordinary PDF. Fully embedded
  and subset fonts hold the same outlines, so any difference is a bug.

## 8. Budget

For a text page at 2× on the reference machine. The M7a column is the
keystroke case in Node with the live document (`handover/preview.md`). The M7
column is medians of 100 edits in the real renderer (Electron 44, hidden
window at 2×, 120 Hz) on the fixture's text page, the visible 1112 × 1539
pixels drawn (`handover/viewer.md`); the clock starts when the pane receives
the `Page` message, so the transfer from the core is not in it.

| Step | Budget | Measured (M7a) | Measured (M7) |
| --- | --- | --- | --- |
| Bundle transfer, core to renderer to worker | 1 ms | not measured | renderer to worker: ≤ 0.1 ms |
| Assemble and open (live: update the document) | 2 ms | 0.02 ms (fresh document: 0.15 ms) | 0.1 ms |
| Draw the visible part (one worker) | 12 ms | 1.15 ms (fresh document: 6.2 ms) | 1.7 ms (with the bitmap copy) |
| Transfer and present | 2 ms | not measured | 0.1 ms to the UI thread; then 5.6 ms to the next frame |

Page message to frame produced: median 7.8 ms, p95 10.9 ms (text); 7.7 and
10.7 ms (mathematics), 7.7 and 11.3 ms (TikZ). Waiting for the next frame is
most of it.
