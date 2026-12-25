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

**A whole PDF, shared** (2026-12-22, for the documentation window, docs/11
§5g). A `pdf-file` page names one page of a PDF file. Given one bytes object
for many pages, the controller sends each worker the file once (`file`, an id
of the controller's, by the object's identity) and the pages by that id with
no bytes; the worker opens the document once and keeps it while a page names
it (`forget-file` when none does). Without this each page carried the whole
file and opened its own document: a thousand-page manual a thousand times.
The project window's pages are unchanged (each has its own bytes, so its own
id).

**Before `ready`.** A raster worker is a module whose top level waits for
MuPDF; a message posted before its handler exists is lost. The pool
(`viewer/pool.ts`) holds each worker's messages until its `ready` and then
sends them in order; a replaced worker waits again. The project window never
posted so early; a viewer given a PDF as soon as it is made did, and drew
nothing.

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

**Caches.** Bitmaps by (page, epoch, scale, tile), capped by bytes (eight
screens of device pixels, 64–512 MiB; "Caches" below). The display list of
a page, kept while the page is visible, makes zooming and scrolling cheap.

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
- *Workers.* Two module workers (`defaultWorkerCount`; four, a quarter of
  the logical processors, made the window's process 100–120 MB larger on the
  reference machine and drew no faster when typing or scrolling), each with
  a `RasterCore`: one `MupdfRasteriser` with the live document, the shared
  objects by number and epoch, and a priority queue (keystroke, visible,
  ahead, text). Page *i* lives in worker *i* mod *n*. A worker yields to its message queue between jobs; a page
  message that carries a keystroke drawing runs it at once. A worker that
  dies is replaced and given the shared objects and its pages again.
- *Bitmaps.* The worker hands the view of wasm memory straight to
  `createImageBitmap(new ImageData(view), { premultiplyAlpha: 'none',
  colorSpaceConversion: 'none' })`, which copies it before it returns
  (checked in Electron 44): one copy, 0.3 ms for 1.2 Mpx instead of 1.1 ms
  with the default options. The bitmap is transferred to the UI thread and
  drawn onto a canvas the CPU draws (`willReadFrequently`), which the
  compositor shows from its one buffer. (A `bitmaprenderer` canvas, the first
  choice, is painted into the page's tiles as an image: the GPU process kept
  every bitmap shown in its image caches, about 1 GB while typing.)
  The canvas holds exactly MuPDF's pixels (end-to-end test, SHA-256).
- *Content-Security-Policy.* A dedicated worker runs under its own
  response's policy, so `'wasm-unsafe-eval'` is in the policy of
  `raster-worker.js` only; the page's policy is unchanged and no WebAssembly
  can run in the page.
- *Caches.* Bitmaps are kept by the viewer in a byte-capped LRU. Those of
  the pages on screen, and those within a screen of the viewport in any
  direction, are pinned: never evicted, the cap giving way to them if it
  must. Recency alone is not enough: going back over cached pages, the next
  ones to come on screen are the cache's oldest, and a page drawn a screen
  ahead evicted the one about to show, which came on screen blank. The
  pins are taken from the viewport as it is when the cache trims (a bitmap
  can arrive after a scroll and before the viewer's update), all set before
  anything is evicted. The cap is eight screens of bitmaps (the viewport in
  device pixels), at least 64 MiB and at most 512 MiB (`screenCacheCap`),
  and follows the window to a display with another scale factor: what is
  drawn at a time is the pages on screen and a screen ahead, and a page
  far away is drawn again in a few milliseconds. (A fixed 512 MiB held 48
  pages of a 74-page article at fit-width in a 1680 × 1050 window, and the
  window's process 950 MB after scrolling through it; with 64 or 128 MiB it
  held 460–530 MB and scrolled as smoothly.) Display lists are kept for the
  visible pages only (the viewer tells each worker which).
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
  what the session's rollback leaves out at a new epoch is kept until the
  run has passed it (the page after the one it was reported on is current,
  or a page has material of its file after its lines) or ends (docs/03 §4):
  a fixed error goes as the run passes it, not seconds later at the run's
  end. A new warning is shown once it has been reported for 500 ms, a new
  error at once. What the session reports for an insertion whose fields are
  still being filled is held until they end unfilled (docs/09 §7).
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

**Before the first page** (2026-12-18, the owner's decision; `handover/
preview-progress.md`). While the pane has no page on screen, it says what is
being done, so that a first open (format, LuaLaTeX's fonts, XeLaTeX's font
list) does not look like a hang: a turning ring, a line of words, a second
line on how often and how long ("About 5 seconds. This happens once for each
TeX installation; …"), and after 5 s the seconds. The words are the status
bar's (`describeStatus`, with `lead`/`note` for the pane's two lines, and
`workWords` for the work a status's detail names: Metafont, TikZ figures, a
face's font cache, BibTeX, dvips). A run that stops before any page shows its
summary, its first error and where, and Show Problems / Show Log; a run with
no pages, and a project with no main file, a quiet line; the core restarting
is said. It follows §4's rule: shown 400 ms after the wait starts, a spinner
stays at least 600 ms, a failure does not give way to a spinner until the new
run has lasted 400 ms (typing in a document that stops before its first page
does not blink). It goes in the frame the first page is drawn: the pane says
when a page in view is drawn (`pagesShown`: empty / drawing / shown, from
`visibleCoverage`), and a page held but not drawn keeps the panel up to 3 s
at most. The state machine is the app's (`renderer/preview-progress.ts`,
unit-tested); the panel is the pane's (`viewer/progress.ts`, a sibling of the
scroller over it, so the bitmap cache and the pages' boxes are untouched). A
polite `role=status` region carries the words, set 50 ms after they change,
never the seconds; with Reduce Motion the ring is three still dots. The
seconds are not counted while the window is hidden.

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
  (a copy in the window and one in each worker), since every run that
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
  next keys will go. Since 2026-12-18 a move on the same line is followed
  too: forward search takes the cursor's column (§6), and a soft-wrapped
  paragraph is one source line set as many.
- *The session inspector* (View → Session Inspector; until 2026-12-18 the
  toolbar's ⓘ, moved to free the toolbar's room), while hidden, touches no DOM as messages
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
  again. The pane reports a changed zoom mode, spread, strip or horizontal
  lock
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
- *Horizontal lock.* View → Lock Horizontal Scrolling (and *Lock ↔* on the
  pane's toolbar), for a zoomed page wider than the pane, as on a small
  screen: the scroller's `overflow-x` is hidden, so the wheel's and the
  trackpad's sideways part, the arrow keys and a scroll bar move only up and
  down; the viewer's own moves (a link and Back/Forward, a find hit, a
  thumbnail, forward search) keep the horizontal position too. A zoom still
  keeps the point under the pointer (or the middle) still in both
  directions, and the view is locked where that leaves it
  (`ViewerController.setHorizontalLock`). Kept per project with the zoom;
  the horizontal position it holds comes back with the preview's place
  (docs/11 §5e).
  The menu item is a checkbox showing the focused window's lock
  (`Command.checkedView`; main hears of it with the project's view), as
  are Two-Page Spread, its First Page Alone and Page Thumbnails.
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
  The place a followed link leaves is kept, as a browser keeps it: *View → Go
  Back* and *Go Forward*, or ⌘[ and ⌘] while the preview has the focus (a
  click on a link gives it), move through those places. The menu shows the
  keys but does not take them: in the editor they indent.
- **Stray rectangles of a link cut by a page break.** pdfTeX (and LuaTeX)
  continue a link that a line break cuts on every later line box at the box
  depth where it started, until the link ends, and keep it open from one
  page to the next. A link cut by a page break inside a footnote therefore
  also covers the page's foot line, and on the next page the head line and
  every line of the main text, which come before the rest of the footnote at
  that depth (TeX Live's PDF is the same). The viewer leaves those out
  (`strayLinkRects`, `src/viewer/links.ts`): per target, in the order of the
  annotations, the rectangles are cut into runs of closely following lines,
  and a run made only of whole-width rectangles is dropped when another run
  of the same target holds the link's own start or end. The PDF itself, and
  an exported PDF, keep pdfTeX's rectangles; the lasting fix is in the
  engines.

**As built (M7).** The text layer is MuPDF's structured text, one transparent
span per line scaled to its box. Find folds case and diacritics and joins a
word hyphenated at a line end. Links are read by the viewer from the page's
own `/Annots` (`src/viewer/links.ts`): URI actions, `GoTo` and `/Dest` with
an explicit destination (resolved through the held pages' page-object
numbers) or a name. The protocol has no message for the destination table,
so the viewer accepts `{ type: 'destinations', epoch, names: { [name]: {
page, x, y } } }`, with page coordinates in points from the top left, and
replaces its table with each one; the fixture session sends it at the end of
each run, and the real session after the pages that placed or moved a name,
the whole table each time (docs/03, "Destinations"; from
`ObjectStore.destinations()`, converting from scaled points at the bottom
left). An external link asks first, in the pane; opening it needs the
shell (only the main process can), so `PreviewHost` would need an
`openExternal(url)`; without one the pane offers to copy the address.

**Pictures of targets (2026-12-19).** The editor's previews of references
(docs/09 §7, "Reference previews") come from the preview: `PreviewPane.peek`
(`src/viewer/peek.ts`) finds the target by a destination, the sync records
of the label's source lines, or a forward-search hit, chooses the part of the
page (`src/viewer/crop.ts`), and has the page's home worker draw only that
part at the picture's scale (`ViewerController.drawCrop`: a render request
of its own job, whose answer the controller takes before the tile path and
never caches; a timeout, a worker restart or disposal answers it with
nothing). The bitmap is drawn on a small CPU canvas (as the pages' layers
are; §4), cut to its ink, and closed; four finished pictures are kept and
dropped when their page's epoch changes. Hovering a link in the preview
itself does not show a picture yet.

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
- Lines the engines give text they did not write are corrected
  (2026-12-18, `strayCells` and `pageFurniture` in `synctex.ts`; pdfTeX,
  LuaTeX and XeTeX alike, the latex route too). The line where a paragraph
  ended (where `\par` was read, say the next `\item`) had the first cell of
  each typeset line of the paragraph but its first, and its
  `\parfillskip`: those cells take the line of the text after them, the fill
  gets line 0. The line being read when a page was shipped had the page's
  running head and page number, and in LuaTeX the font kerns of the page's
  text: what is outside the page's body box gets line 0, the kerns the line
  of their word. In pdfTeX the first piece of a source line's first word,
  inside a typeset line, had the line before. Following the cursor showed
  the top of the page before, or the start of the item before, for a tester
  on a list at the top of a page (`test/integration/follow.test.ts`).
  Records with line 0 are never an answer: forward search finds none for a
  line, inverse search and anchoring pass over them.
- Forward search returns the runs of cells with the file and line, merged
  along the baseline, those with an area first; with no exact line, the
  nearest line of the file. Inverse search takes the smallest record with an
  area that contains the point, else the nearest.
- The cursor's column (2026-12-18, `sync/column.ts`; `SessionOptions.
  forwardColumns`, on by default): when the line is set in several places (a
  soft-wrapped paragraph, a line broken across a page), the place where the
  cursor's share of what the line typesets falls comes first. The share
  counts what typesets something: control words, braces and comments count
  for nothing, and a footnote's text comes after the rest of the line (it
  is after the body in the page's records). Following after an edit looks
  at the pages up to the one delivered: those after it are the run
  before's. The oracle's follow check takes the column too. Measured with
  made-up documents (the word under the cursor inside the first hit): a
  soft-wrapped paragraph's words 5 % without the column, 94 % with it
  (pdfLaTeX, LuaLaTeX); the rest is the next or the previous typeset line,
  where a word falls at a line's end.
- Tables with footnotes (2026-12-18, the owner's request before 0.7.0).
  Following a cursor in a row with a footnote showed the end of the row
  before, or the footnote's place for the cells after the mark; in
  p-columns and longtables most rows' cells missed. Four causes, all
  fixed in `sync/`: a footnote in a `tabular` is dropped by LaTeX (or set
  after the table by `tablefootnote`, under the line of the table's end),
  so its text counts for nothing in the column (a cursor in it is at its
  mark); in a `longtable` or a minipage it is at the foot, with the line's
  records, and comes after the rest as before (`columnOf` reads the
  environments open from the paragraph's start). A row's box and last cell
  are closed once TeX has read the next row's line, and the cell's glue and
  kerns at its end had that line: they take the cell's text's line. A
  nested box's records (a footnote's mark, a cell) come before its line's,
  so a line came in pieces, misordered for the column: pieces of one line
  that touch side by side are one place (a superscript mark among them),
  and a place weighs in the column by the width of its text (a row of
  p-columns is its cells' lines side by side), not by its rectangle. And
  LuaTeX gives the shipped line's kerns to text in boxes of one line's text
  (a cell, a footnote's line), which now take that line; a paragraph's
  earlier line is taken only from the box just before (a longtable's row
  and a footnote under it share a box). Measured with made-up documents,
  words inside the first place, pdfLaTeX (LuaLaTeX the same after, about
  as bad before): cells after a footnote 1 -> 12 of 12 (tabular), 0 -> 21
  of 21 (p-columns), 0 -> 12 of 12 (threeparttable), 7 -> 21 of 21
  (longtable); other cells of p-columns and longtables 29 -> 60 and
  32 -> 60 of 60; a longtable's footnote 17 -> 25 of 30 (LuaLaTeX 8 ->
  25; the rest is a note's first word, which shows its mark's row);
  documents without tables no worse (LuaLaTeX's footnotes in paragraphs
  better: 30 -> 76 of 110). `tablefootnote`'s text cannot be found (its
  records have the line of `\end{table}`): a cursor in it shows its
  mark's row.
  `test/integration/follow.test.ts` (tables) and `sync.test.ts`.
- Arguments over several lines (2026-12-18, after 0.7.0). TeX reads a
  macro's argument whole before typesetting it, so an inline todo note, a
  `\parbox`'s text or a footnote over many lines has records of the line
  where the argument ends only. Forward search for its other lines took
  the nearest line with a record: the whole note's box, or the line of a
  spacing command (`\onehalfspacing`) just before it, whose only record
  can be a copy of `\strutbox` made there and used by a `\strut` in a
  display pages later. Now `readingOf` (`sync/column.ts`) finds the argument
  the cursor is in (a group after a control word, `}` or `]`; not
  `\hbox{` or `\small{`) and the line it ends on, with the cursor's share
  of what that line holds, and forward search goes there when its own line
  has no record (`insteadOf`). A record without an area counts only on a
  page with text of lines near it, and a box over several typeset lines
  (a note's frame) is left out unless it is a table's cell, so the note's
  typeset line comes first. Measured with made-up documents, words of
  multi-line arguments inside the first place, pdfLaTeX: todo notes 0 ->
  975 of 1056 (143 on another page before, none after), boxes and
  footnotes 97 -> 610 of 741 and 432 -> 698 of 864; LuaLaTeX alike; other
  words the same. Open: the line that opens a footnote over several lines,
  with text of its own, shows that line's places (the mark for a cursor in
  the footnote). `sync.test.ts` and `test/integration/follow.test.ts`
  (notes).
- Measured: the records split at the page hooks equal those of the ordinary
  run's `.synctex`; forward then inverse returns the line for every source
  line typeset as text (38 of 38, 18 of 18). Inside a TikZ picture the
  drawing commands' records coincide, so a click there cannot tell two
  `\shade` lines apart.

**From a drag on the pages (2026-12-23).** With the platform's modifier held
when the button goes down, a drag of more than 4 px highlights the pages' text
from the character where it began to the one under the pointer, and at the
release the editor selects the same words; the highlight stays until the next
press on a page or until its pages are drawn anew. A click with the modifier is
inverse search as before; a drag without it is the browser's own selection.

- *Preview* (`preview/src/viewer/drag-select.ts`; the pure parts in
  `page-select.ts`). Hit test and highlight use the structured text's
  quadrilaterals, not the browser's selection, whose text layer is set in
  another font; the highlight is drawn with the marks. A point outside a line
  takes its nearest character. The pages scroll while the pointer is past the
  pane's upper or lower edge. Escape ends the drag, and so does a page of the
  highlight drawn anew during it (the keyboard goes back to where it was).
  Nothing happens in the editor before the release. Then the highlighted text,
  with some around it, goes to the shell with the file and line of each word
  (the smallest sync record its middle lies in; line 0 for a running head) and
  the versions the page was typeset from.
- *Shell* (`shell.ts`, `#selectFromPage`). The file where the drag began is
  opened, and the preview is not made to follow the cursor. Where the text the
  drag began on has no place in the project's files (line 0, a file a run
  makes such as `.bbl`, a source line that only makes a list or takes a
  picture), the pane does what a click there does.
- *Editor* (`editor/src/from-page.ts`; the source read by
  `from-page-source.ts`). The source is read as its pages print it: one atom
  for each letter or sign, with its place, and atoms that may print anything
  for citations, references, formulas, numbers and unknown commands. Each end
  is found by a local alignment of the page's words on both sides of it
  against the source around SyncTeX's line, through that end; footnotes and
  floats may be passed over. A place counts only if most of the highlighted
  characters next to the end follow it there (what is left of the end's page
  line when the alignment gives up counts as not found). An atom that may print
  anything also needs words beside it, takes only characters whose lines
  SyncTeX gives close together, and yields to a character found as it is. Of
  the places that fit, the one with the most words in common, nearest the line.
  One more than a line after SyncTeX's is looked at only if nothing else fits
  (TeX reads on before it typesets, so the line is the printed word's or a
  later one), and so is a range that would print far more than was highlighted.
  An end on an atom that may print anything takes all of it, and the ends then
  go out over commands that print nothing until the braces balance.
- *Two orders.* A footnote at the page's foot, a float or a title printed again
  stands elsewhere in the source than on the page. When both ends are found
  clearly and the other way round, the highlight is shortened a page line at a
  time from its far end until the two agree: the part where the drag began, and
  the status bar says so. An end that is not found: whole lines, from the first
  SyncTeX gives to the last, said too. Whole lines, or words with an end in a
  float or on the title page, that would take much more than was highlighted are
  cut to where the drag began, and the status bar also says when one end is
  inside a footnote. In a text changed since the page was made, the words are
  found in the text of then and their two ends carried through the edits: that is
  the selection while its first and last characters still stand (`findSince`).
  Else they are looked for in the text now, and the status bar says so when that
  is another place. Nothing is read before a release; the source once read is
  kept for the next drag over the same text.
- *Measured.* `editor/test/from-page-random.test.ts` (made-up paragraphs whose
  page text and source are both known): 2,000 drags over paragraphs, headings
  and lists, 1,998 exactly; 600 with footnotes, `\enquote`, formulas, macros
  and tables, 578, the others off at an end or whole lines; none reaching
  another paragraph. `app/test/measure/select-paper.ts` drags over a whole
  project in the application: on a paper of 45 pages, 39 of 40 as highlighted
  (the other took only its first part, and said so), 30 ms from release to
  selection (median).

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

## 9. DVI documents (the `latex` route)

The engine `latex` is pdfTeX in DVI mode with TeX Live's `latex.fmt`, for
PSTricks and other documents written for dvips. In preview mode pdfTeX hands
each page over as it ships it (`EngineEvents.dviPage`, `04-engine-abi.md`
§7.10); the converter (`10-tex-distribution.md` §6a) makes it a one-page PDF,
sent as a `pdf-file` page with `pageInFile: 0`. There is no object store on
this route: the page records hold the DVI.

- **Page records.** The first page's record holds the DVI preamble and the
  page, each later record its page (bop to eop with the font definitions TeX
  wrote in it), so the records in order are the DVI file up to its postamble,
  and they roll back with checkpoints as PDF pages do. `\count0` from the
  bop gives the label; SyncTeX is split at the hand-over.
- **Conversion** (`conductor/dvi-delivery.ts`). A job per page not yet
  current at the client, in order, asked for as the engine ships the page,
  its DVI from `DviPages` kept in step with the records. Pages go out in
  index order as their PDF arrives, each with its Sync, in the epoch that is
  current then; the run's end (settled, failed) is told only after the last
  of its pages, and meanwhile the status says `dvips: converting page N of
  M`. A new epoch drops the jobs whose record the restore replaced: a
  conversion still waiting is cancelled; one a worker has begun (it runs to
  its end in any case) is kept for that page, and the new run's page takes it
  if it has the same key, else it is cancelled when that page comes or the run
  ends. Within an epoch a page shipped again after a reposition keeps its
  job. An invalidation never starts after the pages the client has current,
  since the others have not been sent.
- **Made pages** are kept by a key of what dvips's output for the page depends
  on, with what the conversion read of the project and outside it: a page the
  engine makes again with the same key, and the same figures and headers, is
  not converted again. The key (`DviFeed.key`) is the page whole (less its
  bop's back-pointer), its number, the preamble, and of each page before it
  what dvips carries over from a page it skips (dvipsk's `skippage` and
  `predospecial`): the `\count` registers, the font definitions, and every
  special except those whose only effect there is to note that specials are
  used, which count as one flag. So a picture's PostScript changed on one
  page (PSTricks's `ps:` and `"` specials) leaves the later pages' keys as
  they were, while a colour (the colour stack), a `header=`, `papersize`,
  `landscape`, `background` or `!` special changes them. A test changes those
  specials on real DVI files and checks the same key gives the same PDF
  (`core/test/dvips/page-key.test.ts`). The export and the oracle key a page
  by its DVI's own digest.
- **Before a page is sent** what its conversion read (the project's files,
  paths outside it such as `~/.dvipsrc`) is read again through the current
  view; if anything differs, the page is converted again. A file only dvips
  reads (a `header=` file, a `psfile=` figure) can change while its page is
  being converted; the conversion has then read the old one.
  A change to such a file makes the pages that read it again. Of the
  project's folder a page depends on the names dvips looked for there and
  did not find (the worker rules them out from the folder's listing; a name
  in another case counts as found), not on the whole listing: TeX's own
  `.aux` appearing after the first pass leaves the pages that pass made
  standing.
- **The oracle** (`12-testing.md`) converts the clean run's pages through the
  same converter and made pages and compares the client's PDF bytes, box,
  label and Sync with them (`conductor/oracle/dvi-check.ts`); conversions are
  waited for in the step that asks, so a replay does not depend on their time.
- **Export** runs the clean build in DVI mode and gives the whole DVI to the
  converter (`dvips`, then `ps2pdf`).
- **Limits.** Links between pages dangle in one-page PDFs (URI links and
  links within a page work; the export has them all). A page appears one
  conversion (about 0.1 s) after the engine ships it.

