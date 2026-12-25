# 03 — The session protocol

The interface between the application and whatever typesets. It is
engine-neutral: it speaks of files, pages and source positions, never of
memory images or WebAssembly. The first implementation is `core` driving the
WebAssembly engines. The owner's TeX+ could be a second (§6).

The types below are the specification of the `protocol` package. They are
written as TypeScript; on the wire they are structured-clone messages over a
`MessagePort`. Byte arrays are transferred where the channel allows it.
Electron's utility-process ports can transfer only other ports, so between
the core and the renderer they are copied (found in M6; a page's objects are
tens of kilobytes, and fonts are sent once).

## 1. The model

A **session** typesets one document: a main file, an engine, a world of files.
The client tells it how the world changes and what it is looking at. The
session keeps the typeset document as close to the world as it can and reports
pages as they become current.

Three guarantees define a conforming session:

1. **Exact.** A page delivered with epoch *e* is the page a clean build would
   produce from the world at the moment epoch *e* began, given the generated
   files (`.aux` and so on) of the generation in force. When the session
   reports `settled`, every page is what a complete, converged clean build of
   the current world produces.
2. **Monotone.** Within an epoch, pages are delivered in increasing index,
   each at most once, with one exception: a page sent `provisional` is sent
   again, in the same epoch, when the objects it waits for arrive (§5). After
   `Invalidated { from }`, the client holds pages `from…` as stale until
   replaced or dropped.
3. **Responsive.** A change or a new view is acted on within a bounded time
   (for the wasm back end, one slice), whatever the session was doing.

## 2. Client to session

```ts
type FileId = string;                 // project-relative path, '/' separators
type Version = number;                // per file, strictly increasing

interface OpenProject {
  type: 'open';
  root: string;                       // absolute path of the project folder
  main: FileId;
  engine: 'pdflatex' | 'lualatex' | 'pdftex' | 'luatex';
  settings: BuildSettings;            // shell escape, bibliography tool, date policy, index style
}

/** The world changed. Ranges are in the old version's offsets, in ascending order. */
interface FilesChanged {
  type: 'files';
  changes: Array<{
    file: FileId;
    version: Version;
    /** absent: the whole text is in `text` (file created, or changed on disk) */
    edits?: Array<{ from: number; to: number; insert: Uint8Array }>;
    text?: Uint8Array;                // UTF-8, as it will be on disk
    deleted?: true;
  }>;
}

/** Project files another program may have changed, made or deleted on disk. */
interface DiskChanged {
  type: 'disk';
  files: FileId[];                    // as the client's watcher saw them; none it has sent
}

/** What the user is looking at. Drives priority only; never correctness. */
interface View {
  type: 'view';
  pages: { first: number; last: number } | null;   // visible pages, 0-based
  cursor: { file: FileId; offset: number } | null;
  follow: boolean;                    // the preview follows the cursor
}

type Request =
  | { type: 'settle' }                                        // run to a fixpoint now
  | { type: 'forward'; file: FileId; offset: number; id: number }
  | { type: 'inverse'; page: number; x: number; y: number; id: number }
  | { type: 'export'; to: string; engine: 'wasm' | 'native'; id: number }
  | { type: 'resource'; objects: number[] }                   // the renderer lacks these
  | { type: 'clear-cache' };
```

Offsets are bytes of the file as it is, or will be, on disk, because that is
what the engine reads: UTF-8 for nearly every file, the file's own encoding
otherwise. The editor converts.

Only files the client edits are sent. Files on disk that the client has not
opened are read by the session itself; a change on disk to an open file is the
client's to resolve and then report.

**Files changed on disk** (as built, 2026-12-19). The client watches the
project folder anyway (for its open files and its file list), so it tells the
session the names of the files another program changed that it has not sent
(`disk`), without knowing which the document reads. The session looks again
only at those it has looked at on the disk: read, stated, found absent, or in a
folder whose names it listed (`Vfs.diskPaths`). Of those, one whose bytes or
presence differ from what was read is a change to the world, as a file outside
the project is (`outsideDiffers`, `outsideChanged`): the first journal entry it
answers differently is invalid, and a tool's input (a `.bib`) is decided again
by the rerun loop. A file the document never looked at is not read, however
large; a file the client has sent is the client's; a generated path is never
the disk's, except that a TikZ figure's file the generation holds, replaced or
deleted, takes its figure out of the generation (docs/19 §6.5). Names are
gathered until none has come for 250 ms, and at most 2 s after the first, so
that a burst (a script writing ten figures, a save by rename) is one change.
The application sends `disk` from main's watcher of the project folder (one
recursive watch, the app's own saves recognised there); a hidden document's
session gets the names when its document is shown, after its kept edits.
`tf watch` sends `disk` for every change it sees. Files outside the project
are still watched by the session itself (§ "Files outside the project").

## 3. Session to client

```ts
type Epoch = number;                  // bumped at every rollback

interface Page {
  type: 'page';
  index: number;                      // 0-based position in the document
  epoch: Epoch;
  label: string;                      // the printed page number: 'iv', '12'
  box: [number, number, number, number];   // media box, PDF points
  output: PageOutput;
  /** worlds this page is exact for: the file versions it was typeset from */
  versions: Record<FileId, Version>;
  /** refers to objects not written yet; shown as stale, and sent again when they arrive */
  provisional?: true;
}

type PageOutput =
  | { kind: 'pdf-objects';
      page: number;                   // object number of the Page dictionary
      parent: number;                 // the number it names as /Parent (docs/08 §2)
      own: PdfObject[];               // objects that belong to this page only
      needs: number[];                // shared resources, by object number
      inherited: string }             // attributes of the page-tree root, or ''
  | { kind: 'pdf-file'; bytes: Uint8Array; pageInFile: number }   // a whole PDF; used until M5
  | { kind: 'svg'; svg: Uint8Array }; // reserved for other back ends

interface PdfObject { num: number; bytes: Uint8Array }   // "N 0 obj … endobj"

interface Resources { type: 'resources'; epoch: Epoch; objects: PdfObject[] }

/** Pages from `from` on are stale. `total` is the new page count once known. */
interface Invalidated { type: 'invalidated'; epoch: Epoch; from: number; total?: number }

interface Sync {
  type: 'sync';
  index: number; epoch: Epoch;
  /** boxes of typeset material with the source position that produced them */
  records: Float32Array;              // x, y, width, height, depth, fileRef, line, column
  files: FileId[];                    // fileRef indexes this
}

interface Diagnostics {
  type: 'diagnostics';
  epoch: Epoch;
  /** replaces every diagnostic at or after this source position in run order */
  from: number;                       // journal index; 0 replaces all
  items: Diagnostic[];
}
interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  kind: 'tex' | 'latex' | 'package' | 'box' | 'font' | 'file' | 'tool' | 'internal';
  message: string; help?: string;
  file?: FileId; line?: number; lineTo?: number; version?: Version;
  page?: number;
  order?: number;                     // position in run order; what `Diagnostics.from` compares with
  fatal?: true;                       // the run stopped here
  context?: ContextLevel[];           // an error's context as the terminal showed it, innermost first, to `l.N`
}
interface ContextLevel {
  where: string;                      // 'l.12', '<argument>', '<recently read>', '<inserted text>', '\foo #1->', '...'
  before: string;                     // read, up to the error (cut at its start with '...')
  after: string;                      // still to be read (cut at its end with '...')
}

interface Status {
  type: 'status';
  phase: 'booting' | 'typesetting' | 'settling' | 'settled' | 'failed' | 'installing';
  epoch: Epoch;
  current: number;                    // pages current in this epoch
  total?: number;
  detail?: string;                    // 'bibtex', 'pass 2', a package name
  ms?: { keystrokeToPage?: number; pass?: number };
}

interface Structure {
  type: 'structure';
  outline: Array<{ level: number; title: string; page: number; file?: FileId; line?: number }>;
  labels: Array<{ key: string; text: string; page: string; kind?: string }>;
  citations: Array<{ key: string; label?: string }>;
  inputs: FileId[];                   // every project file the document reads
}

type Reply =
  | { type: 'forward'; id: number; hits: Array<{ page: number; rect: [number, number, number, number] }> }
  | { type: 'inverse'; id: number; file: FileId; line: number; column?: number; version: Version }
  | { type: 'export'; id: number; ok: boolean; path?: string; diagnostics: Diagnostic[] };
```

Notes on particular fields:

- **`Page.versions`** lets the client map a position on a page that was typeset
  from an older text to the current text, through the editor's own change
  history. It is what makes click-to-source right on a stale page.
- **`Diagnostic.version`** does the same for the line number.
- **`Diagnostic.context`** (2026-12-19) is what TeX's terminal showed of an
  error's context: the two-line pairs after the message, each level as where
  (`l.12`, `<argument>`, a macro and its parameters), what had been read up to
  the error and what was still to be read. The engine host keeps the terminal
  line each error began at and reads the pairs once TeX has printed them (at
  the next diagnostic or the slice's end; `terminal.ts` `errorContextOf`);
  none when they were cut from the transcript. The quick fixes read it
  (docs/09 §7): the column TeX stood at, the command it had just read.
- **`needs` and `Resources`.** A font is megabytes and every page of a chapter
  uses the same dozen. The session sends each shared object once per epoch in
  which it is new; the client keeps them by object number and asks with
  `resource` for any it lacks (after a reload, say). Shared objects are
  immutable for the life of a timeline: a rollback to before a font was first
  used simply makes its number unused until the engine assigns it again.
- **`Sync.records`** is a flat array because there are thousands per page and
  they are only ever searched.
- **`Status.phase`** after a change: `typesetting`, then `settled` a few
  milliseconds after the run reaches the end if the rerun loop wants no pass.
  If it wants one, `settling` with no `detail` at the end, and the pass
  starts only once no change has arrived for 1 s (`05-vfs-and-journal.md`
  §6): its `Invalidated`, `settling` with `detail` `pass 2` (and its
  diagnostics) come then; a change before it drops the pass. (As built, P1.)

**Programs outside the sandbox.** The engines, BibTeX, biber and CSL (biblify)
and makeindex run as WebAssembly and can touch nothing but what the session
hands them. The biber installed with TeX Live (`BuildSettings.biber:
'native'`), a native export and `full` shell escape are programs on the user's
computer,
steered by the project's files, and a project that can steer a program can
run anything. So none of them is ever started unless
`BuildSettings.nativePrograms` is true, which the application sets only from
a grant the user gave for that project, stored outside the project
(`10-tex-distribution.md` §6). Without it the session reports what was
needed as a diagnostic with `needs: 'native-programs'`, and the client
offers the grant. A granted project is trusted completely; there is no
half-way.

**TikZ's figures.** The one write into a project folder TeXforge makes: with
`BuildSettings.figures: 'write'` (the application sends it from the user
setting `tikzFigures`, default on), the figures TeXforge's own figure jobs
made for `\tikzexternalize` are saved beside the document at a settled
state, never over a file TeXforge did not write (a content ledger outside
every project) and never through a link or out of the folder
(`19-tikz-externalisation.md` §6). Absent or `'memory'`: nothing is written.
No program runs for them, and no grant is needed.

**Files outside the project.** Real documents name files that are not in
the project folder: a bibliography kept in one place for every paper and
named by its full path, a symbolic link to a shared folder of macros or
figures, the user's own `TEXMFHOME`. By the owner's decision (2026-12-13)
these simply work: unless the user has chosen otherwise, the application
sends `BuildSettings.outside: 'any'`, and the engine and its tools may read
any file the user can read, by absolute path or through symbolic links, as
TeX Live does by default (`openin_any = a`). Ease of use comes before
confinement here; a project the user opens can read what the user can.

For those who want it, the application can confine projects instead
(a user setting, never a project's): it then sends a list of allowed
absolute paths, kept outside the project from grants the user gave; a path
not on it is "not found" to the engine, and the session sends a diagnostic
with `needs: 'outside-file'` and the `path` so that the client can offer to
allow it.

In both modes reading is all that is allowed: the engine never writes
outside the project. And in both the outside files that were read are part
of the world: their reads are journalled, and the session watches them and
treats a change as an edit.

**A document in a subfolder** (as built, 2026-12-23; core
`session/paper-folder.ts`, `PaperSession`, which every host of sessions
uses: the core process, the MCP server, `tf watch`). When the main file of
`open` lies in a subfolder of `root`, the session is made for that
subfolder: its project is the main file's folder and its main file the name
in it, so that TeX, BibTeX, biber and makeindex find every name the document
gives relative to itself, as they do when run there (latexmk -cd,
Overleaf). The client keeps the folder it opened: each message's file names
are translated on the way in and on the way out (a table per message type,
which does not compile until a new field is in it). A picture's or a
table's session derived from it (`PaperSession.derive`) has its window's
messages translated the same way. To the session the rest
of the opened folder is outside the project (`shared/refs.bib` is
`../../shared/refs.bib`); it may always read it, and follows its changes. A
`files` change to such a file becomes a `disk` message: it is read as
saved, and an `inverse` reply for it has `version: -1`. The opened folder is
also the second place searched (`TEXINPUTS`, `BIBINPUTS`, `BSTINPUTS`,
`INDEXSTYLE`, and the tools' own lookups), so a document that names its
files from there (`\input{papers/one/part}`) still finds them. While the
paper has a picture of the same name with an ending graphicx tries later
(`fig.png` beside the paper, `fig.pdf` there), the one there is not found, not
even when the document names it with its ending or by a climbing path. What
another run left under a job's name at the top of the opened folder is not read,
and the bibliography's files (`resource` -6) keep the names the job gives
them. A main file at the top of `root` passes through unchanged.

**Destinations.** After a run in which they changed, the session sends the
document's named destinations, the targets of internal links:

```ts
interface Destinations {
  type: 'destinations';
  epoch: Epoch;
  /** PDF points from the top left of the page */
  names: Record<string, { page: number; x: number; y: number }>;
}
```

A name can be missing while its page is not yet typeset in this epoch; the
client keeps the older position until it arrives. (As built: the message
follows the `Page` messages that placed or moved a name and carries the whole
table: every name placed so far in the epoch where it is now, and every other
name the session has sent where it was last sent. The client replaces its
table with it; merging it into what it has gives the same. A table of only
the names placed so far lost every name past the place a run had reached
when one before it moved, the bibliography's after an edit above it, since
names that come back unchanged are not sent again. When a run settles,
having been through to the end of the document, the names it no longer
defines leave the table (a deleted `\hypertarget`, natbib's `cite.<key>`
after a switch to another bibliography package): before 2026-12-21 they kept
their last place for the rest of the session.)

**Defined names** (2026-12-19; core `src/names/`, docs/09 §7 "Names from the
engine"). With the session option `definedNames` (the app's; not `tf`'s),
after a settle (or a run that failed in the body) whose `preamble`
checkpoint is new the session sends the names defined there:

```ts
interface Names {
  type: 'names';
  engine: 'pdftex' | 'luatex' | 'xetex';
  /** User-facing names: no `@`, `_` or `:`; an environment once (`\endX` left out). */
  names: Array<{
    name: string;                     // without the backslash
    kind: 'command' | 'environment';
    origin: 'format' | 'preamble';    // defined at the boot checkpoint, or since
    how: 'macro' | 'robust' | 'document' | 'primitive' | 'register' | 'char' | 'font' | 'other';
    args?: string;                    // xparse's letters (`O{x} m`); absent: not known
  }>;
  internal: string[];                 // LaTeX's internal names, by name only
}
```

No epoch: it is about the preamble, not the pages. The client asks for one
name's definition with `{ type: 'definition', name, id }` and gets
`{ type: 'definition', id, name, definition }`, where `definition` is null
for a name not defined after the preamble, else `{ name, how, origin,
meaning, args?, spec?, inner? }`: `meaning` is `\meaning`'s text cut at 600
characters, `spec` ltcmd's argument specification, `inner` the macro that
does the work (`{ name, meaning }`) for a robust command, an optional
argument or ltcmd. An internal name's meaning is looked up when asked, in a
side instance of its own, when the session is quiet. Before the first list,
the answer is null.

**Following the cursor.** A `forward` reply with `id: 0` answers no request.
The session sends one when `View.follow` is set and the page that holds the
cursor's line has just been delivered. Request ids start at 1; what a client
means by them is its own. (As built: the page is the first one forward search
finds the line on, the reply is what a `forward` request for the cursor would
get, a cursor move alone sends nothing, and the same page and rectangle are
never sent twice in a row.)

A client may ask `forward` for the cursor whenever the cursor moves, ahead
of the `View` that reports the move. The session answers it from the pages it
has delivered, and takes the place asked about as where the user is: a place
far from the last edit is prepared for typing as a `View` that moved there
would have it (`07-conductor.md` §3), so a key typed straight after a click
does not wait for the replay from a distant checkpoint. The request changes
nothing else: what the session follows, and what it sends, stay the
`View`'s.

**When the engine stops.** A run that the engine ends before
`\end{document}` (a fatal TeX error, a `pdftex_fail`, LuaTeX's fatal errors,
`os.exit` from Lua, any non-zero exit) gives exactly one diagnostic, with
`fatal: true`:

- `severity: 'error'`; `kind: 'tex'` when the engine stopped the run itself,
  `'internal'` when the engine crashed (a WebAssembly trap, out of memory) or
  TeXforge stopped it (an endless loop);
- `message`: the engine's own words, without its program path: TeX's error
  line (`TeX capacity exceeded, sorry [input stack size=10000]`), or the text
  after `!pdfTeX error:` / LuaTeX's `error:`, led by the file it names when the
  text does not already name it (`./fig.jpg: reading JPEG image failed (no
  marker found)`); when the terminal shows no reason, it says so
  (`pdfTeX stopped (exit status 1) without saying why; …`); a crash says which
  (`the engine crashed (WebAssembly trap: memory access out of bounds)`, `the
  engine ran out of memory`);
- `file`, `line`, `version`: the project file and line the engine was reading
  when it stopped (the innermost project file on TeX's input stack, so an
  error inside a package points at the document line that led there);
- `help`: TeX's help text if it has one (without its echo of the prompt
  nonstop mode cannot answer, `*** (cannot \read from terminal in nonstop
  modes)`), or TeXforge's advice; short, since an editor's hover shows it;
- `terminal`: `Last lines of the terminal:` and up to 15 lines, for the
  Problems list's details (not the hover);
- `page`, `order` as for any diagnostic.

The `status` that follows is `phase: 'failed'` with `detail` in words, at
most 120 characters: `pdfTeX stopped: ./fig.jpg: reading JPEG image failed
(no marker found)`, `LuaTeX stopped: …`, `the engine crashed: …`, `the engine
ran out of memory`, `stopped: the document seems to be in an endless loop`.
The session recovers from a stop at the next change, without a restart.

**Logs.** The engine's log, its terminal transcript and the tools' logs are
read with the existing `resource` request, through object numbers below
zero, which no PDF object has. Number `-1` is the index:

```ts
{ type: 'resource', objects: [-1] }
// → { type: 'resources', epoch, objects: [{ num: -1, bytes: <UTF-8 JSON> }] }
interface LogIndex {
  logs: Array<{
    num: number;             // ask for it with { type: 'resource', objects: [num] }
    name: string;            // 'main.log', 'terminal', 'failed: main.log', 'main.blg'
    kind: 'engine' | 'terminal' | 'tool';
    tool?: 'bibtex' | 'biber' | 'makeindex' | 'citeproc';
    failed?: true;           // of the last run that stopped (kept until another does)
    epoch: number;           // the current epoch; for `failed`, the one it stopped in
    stamp: string;           // changes whenever its text changes
    size: number;            // bytes before any cut
    cut: boolean;            // the text served was cut (below)
  }>;
  /** Where diagnostics are in the logs: the 1-based line of the served text. */
  places: Array<{ order: number; message: string; log: string; line: number }>;
}
```

`{ type: 'resource', objects: [num, …] }` with numbers from the index
answers `{ num, bytes }` for each: the text as written (TeX's own bytes;
decode as UTF-8, replacing what is not). Fixed numbers: `-2` the terminal
transcript and `-3` the engine log (`<job>.log`) of the current timeline's
run, as far as it has gone in this epoch; `-4` and `-5` the same two of the
last run that stopped. When the session takes the engine back on its
timeline with nothing changed (the cursor's checkpoints, docs/07 §3: a
click on a problem's line parks the engine there), the epoch stays and so
do the two texts, their stamps and their places: those of where the
timeline had got to, whose pages and diagnostics the client has. Tool logs (`.blg` of BibTeX or biber, `.ilg` of makeindex, by file
name) get numbers from `-16` down, fixed for the session. A number not in
the index is left out of the reply, as an unknown object is. A stopped run's
engine log lacks what the engine had not yet written; its served text ends
with a `[TeXforge: …]` line saying so, and the terminal transcript has the
end. Any text over 1 MiB is served as its first 256 KiB, a line `[TeXforge:
<n> bytes left out]`, and its last 768 KiB, with `cut: true`.

Logs change only while a run goes on. The client asks for the index again
when a `status` with `phase` `settled` or `failed` arrives, and fetches the
logs whose `stamp` changed. `places` pairs each engine diagnostic it could
find (TeX errors as `! …` lines, found by the first line of their message,
box warnings, a stop) with a line in the engine log, or in the terminal
transcript for a stop the log never reached; a diagnostic not found has no
place.

**The bibliography's files.** Number `-6` (not in the log index; `-6` to
`-15` are otherwise unused) answers the bibliography of the latest run, for
the application's bibliography commands (`11-app-shell.md` §5f), as UTF-8
JSON (`BibliographyFiles` in `protocol/src/session.ts`):

```ts
{ type: 'resource', objects: [-6] }
// → { type: 'resources', epoch, objects: [{ num: -6, bytes: <UTF-8 JSON> }] }
interface BibliographyFiles {
  epoch: number;
  settled: boolean;   // settled in this epoch, no change waiting: a finished run's files
  job: string;        // 'main'
  program: 'bibtex' | 'biber' | 'citeproc' | null;  // a .bcf; \csl@aux@style; \bibdata
  current: boolean;   // <job>.bbl is that program's latest run's, on its inputs as they are now
  files: Array<{ name: string; bytes: string }>;    // one character per byte
}
```

`files` holds, from the generation in force (generated files are never on
disk), `<job>.aux` and the `.aux` files it `\@input`s, `<job>.bcf` and
`<job>.bbl`, those that exist. `current` comes from the rerun loop
(`RerunLoop.outputState`): the tool's fingerprint on the generation equals
the one it last ran on and the one that wrote the `.bbl`. It is false for a
`.bbl` kept because BibTeX could not find a `.bib` or `.bst` (its output not
taken), one that no run of TeXforge's made (a project's own), and before the
session has settled. The answer is made when asked; nothing is pushed.

## 4. Ordering

- `Invalidated` precedes any `Page` of its epoch.
- A `Page` of epoch *e* is never followed by a `Page` of an epoch less than
  *e*.
- `Resources` naming an object precede the first `Page` that needs it.
- `Status: settled` is sent only when no `FilesChanged` is unprocessed. A
  client that has sent changes since must not believe a `settled` whose epoch
  is older than its last change; the epoch is echoed for this.
- `Sync` and `Diagnostics` may trail their page. (As built, each `Sync`
  follows its `Page` immediately and carries the page's epoch; a re-sent page
  is followed by its `Sync` again.)
- At a new epoch the `Diagnostics` list is the one at the checkpoint the run
  restarts from, so the diagnostics after the edit are missing until the run
  reaches them again. A client keeps an earlier diagnostic it shows until the
  list has it again, or until the run of the newest epoch has passed it
  without reporting it again: the page after the one it was reported on
  (`Diagnostic.page`, the pages shipped then) is current in that epoch, or a
  page current in it has material of its file after its lines (`Sync`), or
  the run ended (`Status` settled or failed). Then it is gone (as built: the
  application's `held-diagnostics.ts`, docs/08 §4).
- A `Diagnostics` message with what the run reported before a page shipped
  precedes that page (and what dvips said of a page precedes the next page),
  so a client that has a page has heard everything the run reported before
  it.
- A page re-sent because its late objects arrived (§5) has the current epoch
  and may come after pages of higher index; it is the one exception to
  increasing index within an epoch. The client accepts a `Page` of the epoch
  it already holds for that index only if the one held is `provisional`.

## 5. What the client does with staleness

A page marked `provisional` is treated as stale whatever its epoch. Its
output refers to PDF objects the engine has not yet been given the content
of: pgf, for one, writes its transparency and pattern dictionaries at the
end of the document. The session sends the page again when they arrive:
`Resources` with the late objects, then the page, final, in the epoch then
current.

A rollback can make a page provisional again although the client holds it
final. Pages before `Invalidated.from` are not invalidated, but the late
objects they refer to are written at the end of the document, which the new
epoch has not reached: in the new epoch those objects are not yet written
(the integration found this with a fuzzed TikZ document: the client held page
0 final while a clean run at that point had it provisional). So at a new
epoch the session re-sends, as `provisional` in the new epoch, every page
before `from` that waits for late objects and that the client holds final;
it sends it final again when they arrive. `Resources` already given stay
given (objects are immutable for the life of a timeline, §3), but each re-send
is the whole page: its own objects and its `Sync` again, measured at 10 to 13
KB of page and 42 to 50 KB of `Sync` per page on a 63-page paper, 5 to 34
pages per keystroke (handover/perf-mid-document.md). The bytes are those the
client holds; it skips drawing them again, so the cost is traffic, not
latency. A document that loads TikZ has every page waiting so (pgf names its
page resources, written at the end, on every page), so every keystroke sends
every page twice: provisional, then final at the end.

For each page index the client keeps the newest `Page` it has. A page whose
epoch is less than the current epoch and whose index is at or after the last
`Invalidated.from` is stale. Stale pages are drawn as they are, with a marker.
When `Invalidated.total` or a `settled` status shows the document now has
fewer pages, the surplus is dropped.

A stale page is not wrong, only unconfirmed: most edits leave most pages
unchanged, and the page shown is usually the page that will be confirmed.

## 6. TeX+ as a back end

TeX+ (`~/Source/TeX+`) is a Rust implementation of TeX, e-TeX and pdfTeX,
byte-identical to pdfTeX on its corpus, with a LuaTeX port in progress. Its
incremental design (its `docs/design/11-incremental-and-convergence.md`, and
the work packages IN-1 to IN-4 and WT-1) covers the same ground as this
protocol's wasm implementation, natively:

| Here | In TeX+ |
| --- | --- |
| Checkpoint at a quiescent point | INC-6: VM checkpoint at outer `\par` and at shipout, resuming at `big_switch` |
| Journal and validity | INC-7: "the last checkpoint whose consumed input prefix is unchanged" |
| Overlay | VM-45: the `\openout` overlay |
| Generations and the rerun loop | INC-11: the `latexmk` emulation |
| Early cut-off (a later stage here) | INC-7: structural state hash, tail replay; implemented for pdfTeX |
| Sync records | Provenance, to the glyph |
| `Page`, `Diagnostics`, `Status`, forward and inverse search | TOOL-12: the preview protocol's `pages`, `diagnostics`, `status`, `goto`, `click` |

A TeX+ back end would be a native `texplus` process speaking this protocol
over its standard streams, in place of the actor. What it needs to supply is
listed here so that the protocol does not grow assumptions that exclude it:

- pages as `pdf-objects` (its PDF writer keeps an object log) or as another
  `PageOutput` kind;
- epochs and `Invalidated`, which follow from its restore;
- `settled`, from its rerun loop.

And what the protocol deliberately does not say, so that TeX+ is free to do
better: how checkpoints are stored, when they are taken, whether a re-run
stops early. A back end with early cut-off simply delivers fewer pages and
reports `settled` sooner.

Nothing in the first release depends on TeX+. The one use made of it now is as
a reference: its classification of pdfTeX's 638 state variables and its
structural hash are the starting point for early cut-off on the wasm pdfTeX
(`16-later-stages.md` §1).

## 7. Picture sessions

A picture session (`22-tikz-editor.md` §3.3; types in
`packages/protocol/src/picture.ts`, built in `core/src/picture/`) typesets
one TikZ picture of a paper for the picture window. It is a session of its
own over its own port, derived from the TeX session of the same project
window, its parent, whose world it reads; the host names the parent (main,
in the application), never the client. The client sends:

```ts
{ type: 'picture-open'; file: FileId; version: Version; from?: number; to?: number; at?: number; slide?: number }
                                     // the picture in the parent's text of file at version:
                                     // its range (UTF-8 bytes), or an offset inside it
{ type: 'picture-text'; id: number; text: string | null; slide?: number }
                                     // the candidate (at most 1 MiB); null: the paper's own text
                                     // slide: in a beamer frame, the slide to typeset (1 to 10000),
                                     // kept until another is named
{ type: 'picture-view'; visible: boolean }   // looked at: a change before the picture runs at once
{ type: 'resource'; objects: number[] }      // as in §2
```

and the session sends `status`, `page` (the picture's page, always index 0,
`pdf-objects` like the paper's own pages, its shared objects in `resources`),
`invalidated` (from 0: an error, the page held stays, stale), and:

```ts
{ type: 'picture-link'; state: 'open' | 'changed' | 'gone'; file; version; from; to; text }
                                     // the picture's range in the paper, at the open and when the
                                     // main window changes its text or removes it
{ type: 'picture'; id; epoch; outcome: 'ok' | 'error' | 'missing';
  capture: Uint8Array | null;        // what the capture macros wrote, as bytes
  box: [x0, y0, x1, y1] | null;      // the page's media box
  diagnostics: Array<Diagnostic & { at: 'picture' | 'paper' }>;  // picture: lines in the candidate
  ms: { total; restore; run; from: 'boot' | 'preamble' | 'page' | 'line' | 'none' };
  slides?: { slide; count: number | null; pauses;   // a picture in a beamer frame: the slide typeset,
             items?: Array<{ slides: number[] | null; spec: string | null; why?: string }> } }
                                     // the frame's count (null: not known yet), each item's slides
{ type: 'picture-slides'; id; epoch; slides }       // the count and items' slides for result id, once
                                     // the run has read on to the frame's end
```

On the `latex` route the picture's page is a `pdf-file` page made by dvips
and Ghostscript, as the paper's are. `22-tikz-editor.md` §8 "Stage 8b, as
built" has the slides and the routes.

The session opens from a checkpoint of its parent's when the parent is at
rest (`22-tikz-editor.md` §8 "Stage 7, as built"): the first `picture`
then gives as `restore` the time to copy it in and as `from` its kind; a
session that booted says `none`. Nothing in the messages changes.

Messages from the client are checked as they arrive
(`checkPictureMessage`): fixed shapes, whole numbers in range, a project
path, the candidate's length; what fails is refused with a reason.
