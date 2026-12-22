# 19. TikZ externalisation

How `\tikzexternalize` works in TeXforge: each picture made by a sub-job of
TeXforge's own engine, reused while TikZ's `.md5` says it is current, kept
exact under rollback, and written into the project folder. Status: built on
the branch `agent/tikz-extern` (2026-12-18): `texdist/src/shell/figure.ts`,
`core/src/figures/` (`figure-work.ts`, `job.ts`, `write.ts`); the owner's
decisions on the design's questions are in §12, and what was not done in §11.
The master oracle covers the figures since the owner's decision of
2026-12-18 (§5.5, branch `agent/oracle-figures`).

Writing the figures into the project is the owner's decision, and the only
write into a project folder that TeXforge makes (§6). Everything else in this
document keeps the rules of `03-session-protocol.md` and
`10-tex-distribution.md` §6: no native program runs, and the engine itself
still writes only into the overlay.

## 1. What TikZ does (pgf 3.1.11, TeX Live 2025)

From `tikzexternalshared.code.tex` and `pgfcoreexternal.code.tex`:

- **The main job**, at each `tikzpicture`, in `mode=convert with system call`
  (the default):
  1. computes the MD5 of the picture's tokens (`\pdfmdfivesum`, or
     pdftexcmds' `\pdf@mdfivesum` under LuaTeX and XeTeX) and reads
     `<N>.md5` (`N` is the prefix and the figure's name, as
     `figures/main-figure3`);
  2. if they are equal and an image `<N>.pdf` exists, includes it, reading
     `<N>.dpth` for the depth and trim (`\pgfexternalreaddpth`); no program
     runs;
  3. otherwise writes `<N>.md5` itself (`\immediate\openout`), sets
     `<main>.auxlock` to 1, runs the system call through `\write18` (LuaTeX:
     `os.execute`), sets the lock to 0, and includes `<N>.pdf` if it now
     exists. If none exists it says "Sorry, the system call … did NOT result
     in a usable output file" (an error) and typesets the picture inline
     (`\scantokens`, which fails for a picture containing `#`).
- **The system call** is chosen by the driver: `pdflatex`, `lualatex` or
  `xelatex`, then

  ```
  \tikzexternalcheckshellescape -halt-on-error -interaction=batchmode
    -jobname "<N>" "\def\tikzexternalrealjob{<main>}\input{<main>}"
  ```

  (one line). `\tikzexternalcheckshellescape` is `-shell-escape` only when
  the main job has full shell escape (`\pdfshellescape` = 1). The dvips
  driver's call is `latex … && dvips …`. A document may set its own
  (`system call=`).
- **The figure job** reads the whole document. Its job name differs from
  `\tikzexternalrealjob`, so pgf turns on `\nofiles`, grabs `\shipout`
  (pages go into a box and are dropped), optimises away the other pictures,
  ships the one named `<N>` as the only page, and writes `<N>.dpth` (always,
  since convert mode turns on `aux in dpth`). It reads `<main>.auxlock`; while
  the lock is 1 it does not read `<main>.aux`, so references inside an
  externalised picture are not resolved (TikZ's documented limit), except
  for a picture whose `.dpth` asks for a second call at `\AtVeryEndDocument`,
  when the lock is 0. Its outputs: `<N>.pdf`, `<N>.dpth`, `<N>.log`. With
  `-halt-on-error`, an error anywhere in the document, even after the
  picture, ends it without a PDF (pdfTeX removes the output on a fatal
  error; checked with TeX Live 2025's pdflatex).
- **Nothing reads `<N>.log`** but a person; TikZ's message names it.
- **A failed figure job leaves the new `.md5`** beside the old `.pdf`, so the
  next run finds them equal and includes the old picture silently. This is
  TikZ's behaviour, and TeXforge keeps it inside the session (§4.6) but never
  writes such a pair to disk (§6).
- **`mode=list and make`** runs no program. It writes `<main>.figlist` and
  `<main>.makefile` (one rule per picture, `FORCEREMAKE` when the MD5 check
  failed), includes an existing image even if out of date, and puts "Image
  Discarded" text where none exists; the user runs `make -f <main>.makefile`.
  `list only`, `only graphics` and `graphics if exists` run nothing.

## 2. Interception

The request takes the path every shell-escape request takes (`10` §6): the
engine applies TeX Live's own check, `tf_system` (`engines/src/tf_system.c`,
all three engines) reaches the session's `system` handler, and the
`ShellEscapeRunner` decides. What changes:

1. **The engine's check.** Under `restricted`, pdfTeX, LuaTeX and XeTeX
   refuse any program not in `shell_escape_commands` before the host hears of
   it. TeXforge's generated `texmf.cnf` (`texdist/src/trees.ts`) appends
   `pdflatex`, `lualatex`, `xelatex`, `pdftex`, `luatex` and `xetex` to TeX
   Live's list. All six, always, so that the file changes once. The
   generated file is part of the configuration tree's fingerprint
   (`trees.ts`), so the formats, and everything else cached against the
   trees' fingerprint, are built again once after the change. Under `off`
   nothing reaches the host and TikZ falls back as on the command line (§7).
   The owner's condition: the six names never run natively, at any level,
   `full` with the programs grant included (`texdist/test/figure.test.ts`
   checks each level, with and without the grant).
2. **The runner.** `request()` looks at the first word before `decide()`
   (whose argument checks would refuse `\def…`, which starts with a
   backslash). A command whose first word is one of the six names is a
   figure request and goes to `FigureWork` (§3, §4) at every level, `full`
   with the grant included: such a command never runs natively. A command
   with one of those names that is not a figure request in the form below is
   refused, with a diagnostic saying what was not accepted.
3. **The form accepted** (after `tokenize`, which reads restricted mode's
   single-quoted arguments and `full`'s double quotes alike):

   ```
   ENGINE OPTION* -jobname[= ]N OPTION* SOURCE
   ```

   - `ENGINE` is the program of the document's own format: `pdflatex` for
     pdfLaTeX, `lualatex`, `xelatex`, and `pdftex`, `luatex`, `xetex` for the
     plain formats. Another engine is refused: the figure is made by the
     document's own engine or not at all, and a document that names another
     engine asked for a figure TeXforge would make differently. The `latex`
     route (dvips) is not supported: its call is a pipeline.
   - `OPTION`, with one or two dashes: `halt-on-error`,
     `interaction=batchmode|nonstopmode|scrollmode|errorstopmode`,
     `shell-escape`, `enable-write18`, `no-shell-escape`, `disable-write18`,
     `shell-restricted`, `file-line-error`, `no-file-line-error`, and, ignored,
     `recorder` and `synctex=N`. Anything else (`-output-directory`,
     `-fmt`, `-ini`, `-output-format=dvi`, …) is refused.
   - `N`, the figure's name: relative, `/`-separated, each component
     non-empty, not `.` or `..`, not starting with `.`, with no `\`, NUL or
     control character; not the session's job name `J`, and not a name whose
     files would be `J`'s.
   - `SOURCE` is `\def\tikzexternalrealjob{J}\input{J}` or `J` (the form of
     `\tikzexternalize{J}`), where `J` is the session's job name.
   - Nothing else: no `&&`, `;`, `|` or redirection.
4. **A custom `system call`** works if it reduces to that form (a different
   option order, `-interaction=nonstopmode`, no `-halt-on-error`); otherwise
   it is refused and TikZ typesets the picture inline, as it does natively
   when the call fails. There is no native fall-back, even with `full` and
   the programs grant: the owner's decision is that figures are TeXforge's
   own sub-jobs, and a native `pdflatex` would in any case get only the
   files its command names (`populate: 'named'`).
5. **Modes.** `convert with system call` is the design's subject.
   `list only`, `only graphics`, `graphics if exists` need nothing.
   `list and make` is a later step (§11, step 7): a rerun-loop tool
   (`05` §7) that does what `make -f <J>.makefile` would. After a run it
   reads the makefile from the run's outputs; for each rule whose target is
   absent from the world or marked `FORCEREMAKE`, it runs the rule's
   command through the same figure jobs, whose outputs go into the
   candidate generation like any tool's. Dependency files (`.dep`, from
   `\tikzpicturedependsonfile`) are make's modification times, which the
   world does not have: the figure job's own reads (§5.1) stand in for
   them. Until then a `list and make` document shows TikZ's "Image
   Discarded" text, with one info diagnostic that says why.

## 3. The figure job

- **Engine.** The document's own engine and format, in an `EngineHost` of
  its own for each job (`figures/job.ts`), booted once, in the ordinary
  mode the export uses (no preview mode, no SyncTeX), and disposed of when
  the job ends. XeTeX writes XDV and `xdvipdfmxInModule` makes `<N>.pdf`, as
  for the export. Arguments: `engineArgs(format, SOURCE, N)` with the
  command's `-interaction` and `-halt-on-error`. `-shell-escape` is never
  passed: the job's engine reads the same `texmf.cnf` as the main run's, so
  it has the session's level.
- **What it sees.** Its own `Vfs` with its own journal and overlay, over the
  world as the main job sees it at the moment of the request: the main
  run's overlay as flushed at that moment (frozen: its byte arrays are
  immutable, so this is a map, not a copy; it holds `<J>.auxlock` = 1 and
  the new `<N>.md5`), then the generation the main run reads, the buffers
  at their versions (unsaved text included, as the main job sees it), the
  disk, the files outside the project under the session's `OutsideAccess`,
  the trees, and the cache tree `/v` as the session sees it (the session's
  view, shared with the main run and the export: read-only on disk, its
  writes kept in memory for the session; `04-engine-abi.md` §10). The clock is the session's `tf.now`, so `\today` agrees. The
  project folder is read through the main run's cache of it
  (`CachedTree.asRead`), and the main job's own files (`<J>.log`, …) are
  generated for the job's VFS as for the main run's (`VfsOptions.otherJobs`),
  so that a path resolves in the job as in the main run.
- **What it may do.** Write only into its own overlay. Its own shell escape
  goes to a runner with the session's level and grant (latexminted inside a
  picture works), except that a figure request from a figure job is
  refused: no nesting.
- **What comes back.** `<N>.pdf` and `<N>.dpth` (if it wrote one), and
  nothing else it wrote: its `.log` is kept with the result for Problems and
  the log view, in memory only; any other file (a package's `\jobname.xyz`)
  is dropped. On the command line those would land in the folder; dropping
  them is safer and changes nothing the main job reads in convert mode.
- **Its record.** With the outputs, every path its VFS resolved outside its
  own overlay and the trees (opens, probes, stats, listings, in the main
  overlay, the generation, the project, outside) with the content hash it
  found or "absent", and whether it read the clock. Tree reads need no
  record: a tree change invalidates the main run from the tree's first entry.

The job runs to the end of the document, as on the command line, and an
error anywhere means no figure. Stopping it after its picture ships would
make it cheaper and its record shorter, but would change what a figure
depends on (an error after the picture no longer loses it) and needs a clean
end in the middle of a document (pgf writes transparency and pattern
resources at `\end{document}`; `\end` inside a box is an error that, with
`-halt-on-error`, deletes the PDF). The owner's decision: not now; native
semantics.

## 4. Live typesetting

`FigureWork` (`packages/core/src/figures/`, after `conductor/font-work.ts`)
holds the session's figure results, the queue of jobs and the figure
engine.

### 4.1 A request

At a figure request the runner asks `FigureWork` for a result for `N` that
is **valid now**: every path in its record has the same hash in the runner's
view (`runView`: the main overlay over the world) and, if it read the clock,
`tf.now` is the same.

- **Found:** the runner puts `<N>.pdf` and `<N>.dpth` into the main overlay
  (`#apply`, as for latexminted), records a `tool` journal entry with the
  record's paths that are not in the overlay, and returns 0. TikZ includes
  the figure.
- **Not found:** the job is queued (one per `N`: a newer request replaces an
  older one still queued; a job already running for `N` goes on, its result
  checked at use like any other), a **pending** `tool` entry is recorded
  (its only input the key `figure:<N>`, which no change to the world
  touches), and the runner returns 1. TikZ then typesets the picture inline.

### 4.2 Running jobs

The conductor steps the figure jobs (`conductor.ts`, `FigureWork.step`), one
bounded slice per step, one job at a time, earliest request first. In the app
(background mode) a slice runs only when the conductor has nothing else to
do (the run, its passes and its keystroke targets come first) and no change
has come for `PASS_DELAY_MS`, so that no figure is made per keystroke while a
picture is typed; meanwhile the picture is typeset inline, live.

A change to the world (an edit, a file changed on disk) stops the job running
and drops those queued: they were given the world as it was, so their
results would fail the check at use. Their requests are asked again once
changes pause: their keys land with no result (§4.3), the run goes back to
them and finds the world as it is now.

### 4.3 A job lands

Every job that ends, with a figure or without, lands its key: the conductor
applies `Vfs.toolChanged` to it in its next batch of changes, which
invalidates the pending entries for it, and rolls back to the latest
checkpoint before the first of them, as after an edit. The run comes to the
request again and is answered from the result, or queues a new job if the
result does not hold. A landing is a change to the world for the rerun loop:
its count of passes starts again. Keys that land in one step make one batch.

### 4.4 Wait mode

For `tf watch` (`SessionOptions.figureMode: 'wait'`) and the figures'
oracle, a request that finds no result stops the run at the end of the
slice that made it: the conductor's next step runs every queued job to its
end, and the step after applies the landing of §4.3. A page shipped later in
that slice may be sent with the picture inline; it is replaced, and no
settled state ever holds one, so every comparison sees what a synchronous
`\write18` would have given. Nothing runs an engine inside `tf_system`.

### 4.5 Diagnostics and status

While `N` is pending, TikZ's "Sorry, the system call … did NOT result in a
usable output file" error naming `N` is not shown; the status says
`settling` with detail "Making TikZ figures: k of n". When a job made no
figure, TikZ's error shows the job's first error in its place, with its file
and line (they point into the project). Without figure jobs (shell escape
off) TikZ's error stays, and its help says what makes figures.

### 4.6 Settling

- **No settled state while a request is pending.** The rerun loop runs its
  passes as usual (cross-references need not wait for figures), but
  `settled` waits until no pending entry is in the journal and no job is
  queued, running or landed and not applied. A pending entry no job will
  answer (a timeline brought back after its job landed) is asked again.
- **No `.md5` ahead of its figure.** The candidate generation leaves out a
  `<N>.md5` that the run wrote for a request still pending at its end
  (`Vfs.candidateOutputs`, the outputs held back by `recordPendingTool`), so
  that a promoted `.md5` never claims a picture that does not exist yet
  (with the old `<N>.pdf` present, TikZ would include it without asking).
- **Speculation** (`conductor/speculate.ts`) is off while a request is
  pending.
- **The pass after a figure.** A run that made `N` wrote a new `<N>.md5`;
  promoting it invalidates the run's read of the old one, so one pass runs
  from before the picture, finds the MD5s equal and includes the figure from
  the generation. Its pages are the same.

### 4.7 The export

The export is seeded with the session's generation, so once settled it asks
for no figure. A request it does make goes to the session's `FigureWork`
(same results), checked against the export's own view (`hookFor`); a run
that had to wait runs every queued job to its end and starts again from its
boot checkpoint. Any other shell-escape request of the export's is refused,
as before.

## 5. Exactness

### 5.1 The statement

A settled state equals what a clean run from the same world and generation
gives when each figure request is answered by a figure job run at that
moment. It rests on three things:

1. a request is answered from a result only if every file the job read has
   the same bytes now (§4.1): whole-file hashes, exact and conservative;
2. nothing settles while a request is pending, and no `.md5` is promoted
   ahead of its figure (§4.6);
3. the job is deterministic: same engine, same format, same world, same
   clock.

TikZ's MD5 rule is the document's own semantics, evaluated by TeX in both
runs on the same files. Figures in the generation (or, before a generation
holds them, on disk) are state, as a shipped `.bbl` is (`05` §1): a clean run
with the same generation reuses them exactly as the live run does. So a
picture whose body is unchanged keeps its figure after an edit to the
preamble, in TeXforge as on the command line; `force remake` or deleting the
figure's files makes it again (§6.5).

### 5.2 Checkpoints and the journal

- The request is a journal `tool` entry. A **made** request's inputs are the
  job's record; an edit to one of them invalidates it, the conductor rolls
  back before it, and the request is asked again (found if the edit did not
  touch the job's reads after all, made again otherwise). A **pending**
  request depends on nothing in the world (its outcome is "not yet"), so
  typing elsewhere never rolls back to it; only `toolChanged` does.
- The overlay files the runner applies are ordinary overlay writes: rollback
  truncates them with everything else (`05` §3), and the request answers
  again on the way forward.
- Figure jobs take no checkpoints. The main run's checkpoints are untouched.
- The window between a figure landing and its promotion is the one place
  where whole-file hashes cost something: the made request depends on all
  of the main file, so the first keystroke anywhere in it sends the run back
  to the picture once (then the request is pending again, and depends on
  nothing). After the pass of §4.6 the picture asks for nothing and edits
  elsewhere never touch it. A finer record (each file's bytes up to the
  job's frontier in it) would only pay with an early stop (§3).

### 5.3 When is a figure stale

Exactly when TikZ says so in the main job: `<N>.md5` (overlay, generation,
then disk) differs from the picture's MD5, no image `<N>.pdf` is found, or
`force remake`/`remake next` is set. TeXforge computes no MD5 of its own,
except to tie the `.md5` it writes to the job that answered it (§6). A
result already made is used again, with no job, whenever its record still
holds, which is why `force remake` costs no job per run.

### 5.4 A picture edited while its job runs

The job reads a snapshot: versions are immutable, so the edit does not
reach it. The edit invalidates the main run's reads of the picture, the run
rolls back before it, and the request comes again with a new MD5 and the
same command; it replaces the queued job. The running job has read the edited
file and is cancelled (§4.2). Should it finish first, its result fails the
check of §4.3 and is dropped. A stale figure can never be used: the check at
use is the guarantee, the cancellation only saves time.

### 5.5 The oracle

The master oracle (`12` §2) covers the figures (the owner's decision). An
edit script says the shell-escape level its session is opened with
(`EditScript.shellEscape`; absent, `off`, as every script before). At
`restricted` or `full`:

- **The session** gets the distribution's runner, as the application's does,
  and makes its figures in wait mode (§4.4; `figureMode: 'background'` in
  the script, `tf fuzz --figure-mode background`, for the application's).
- **The reference** (`reference.ts`, `oracle/figures.ts`): each run's
  `system` handler is the same runner over that run's VFS, its refusals the
  run's `shell` diagnostics, and its figure requests are answered by figure
  jobs of the reference's own, with the session's options, in wait mode.
  Nothing made for one world is used in another: each world's figures are
  made afresh, so a figure the session reuses is checked against one made
  anew. A run that asked for a figure not made yet goes to its end, its
  figures are made, and it is thrown away and started again from nothing,
  until a run asks for none (five rounds at most): the reference never shows
  a picture inline that a synchronous `\write18` would have made.
- **The step check** is not made while a figure is pending in the session (a
  request without its answer, a job queued or landed and not applied): the
  session shows the picture inline meanwhile, by design (§4.4), and no clean
  run does. `tf fuzz` reports how many were not made (`figures`).
- **Diagnostics:** the reference's are compared as the session shows them,
  through its own `FigureWork.shown` (§4.5).
- **Figures made anew.** Seeded with the session's generation, the reference
  takes the figures in it as state (§5.1: TikZ's MD5 rule), so a figure the
  session promoted that its picture does not make would pass every check
  above: a mutant `FigureWork` that skips the validity check of §4.1 passes
  the settled check. So each settled state whose generation holds figures is
  also compared, page for page, with a clean run from that generation
  without its figure files (each `<N>.md5`, `.pdf`, `.dpth`), every figure
  made by a job in the world as it is (`anew` in `tf fuzz`'s counts). Only
  where every such job made its figure: one that made none (an error
  anywhere in the document) leaves TikZ the older picture, the MD5 rule's own
  case (§1). The mutant fails at its first settled state.

`compare.ts` is unchanged. What the fuzzer generates is unchanged for every
document that does not externalise its pictures (its scripts compared byte
for byte); for one that does (`\tikzexternalize` in a line not commented
out) it also edits the pictures as such: a number or a colour in a picture's
code changed, a picture added (from `PICTURES`, one broken), removed, copied
(two figures of one MD5, or one name asked for twice) or named with
`\tikzsetnextfilename`; and even seeds let the opening make its figures
before the first edit (§5.2: until a pass promotes them, every edit to a file
the jobs read makes them again). The corpus document is
`corpus/tikz-external` (§9.3).

## 6. Writing to disk

### 6.1 The rule

The **writer** (`packages/core/src/figures/write.ts`, pure checks apart from
the file operations) is called by the session when the conductor reports
`settled`. For each figure name `N` it applies W1 to W7; a figure that fails
any of them is not written at all, keeps working from memory, and gets one
warning naming the file and the reason.

- **W1, what.** For an `N` made by a figure job of this session that
  succeeded: `<N>.pdf` and `<N>.dpth` (if the job wrote one) with the job's
  bytes, and `<N>.md5` with the bytes the main job had written when it asked
  for that job. Only while the settled generation holds exactly those bytes
  at those three paths. Nothing else: not a job's log or other files, not
  the main job's files (`.auxlock`, `.figlist`, `.makefile`, `.aux`, …), no
  directory, no deletion. The only other name that ever exists in the folder
  is W6's temporary file, for the duration of one rename.
- **W2, when.** At `settled`, never during typing or passes; only files whose
  bytes differ from the disk's.
- **W3, where.** `R` is the project folder the session was opened with.
  `RR = realpath(R)`; `RD = realpath(R/dirname(N))` must exist, be a
  directory, and be `RR` or below it (`RD + '/'` starts with `RR + '/'`), and
  no component of `RD` below `RR` may start with `.`. So a prefix folder that
  is a link out of the project, or into a hidden folder, is not written to.
  The folder is never created; TikZ needs it to exist on the command line
  too.
- **W4, names.** `N` is as §2.3 requires (checked again here); each file name
  is at most 255 bytes.
- **W5, files already there.** For each target `T = RD/<basename>`, by
  `lstat`:
  - absent: it may be created;
  - a symbolic link, a directory or anything but a regular file: refused;
  - a regular file with exactly the bytes to be written: left alone;
  - any other regular file: replaced only if its SHA-256 is in TeXforge's
    ledger (W7) as a figure file TeXforge wrote under that basename;
    otherwise refused. Every such file of the figure is named in one
    warning, which says plainly what to do: delete them once, and TeXforge
    keeps them up to date from then on. Each file is warned of once per
    session; the warning stays in Problems until the figure is saved.
- **W6, how.** `.dpth`, then `.pdf`, then `.md5` last, so that an interrupted
  write leaves an old `.md5`, which no longer matches, and never a new
  `.md5` beside an old picture. Each file: create
  `RD/.<basename>.texforge-<16 hex>.tmp` with `O_CREAT|O_EXCL` (flag `wx`;
  it never follows a link), mode `0666` less the umask; write; `fsync`;
  close; check again that `realpath(R/dirname(N))` is `RD` and that `T`'s
  `lstat` is what W5 saw (absent, or the same device, inode, size and time);
  `rename` it over `T` (atomic within a folder); on any failure unlink the
  temporary file and stop that figure. Then add the file's SHA-256 and
  basename to the ledger.
- **W7, the ledger.** `<data folder>/tikz-figures.json`, in TeXforge's data
  folder and never in a project: SHA-256 → basenames of every file W6 wrote,
  written atomically (temporary file and rename), at most 50,000 entries,
  oldest dropped. One writer per core process, so sessions of the same
  project do not race on it.

### 6.2 Why this rule for a file already there

**TeXforge replaces only bytes it wrote itself.** The threat is the project's
own TeX code, which chooses `N` and the prefix: without W5 a document could
name a figure after any PDF in its folder (a scan the user included, the
`main.pdf` TeXforge's export wrote, a co-author's figure) and have TeXforge
replace it. Judging by content rather than by path keeps that promise when
the project folder is moved, renamed or cloned on the same computer, and a
project cannot forge it: only TeXforge's own output has a hash in the
ledger. Rejected: replacing a file because a TikZ-looking `<N>.md5` sits
beside it, since a project can ship such a file next to a PDF whose name it
guesses.

The cost is that figures made earlier by `pdflatex` are not replaced when
their picture changes: TeXforge uses them while their `.md5` matches, makes
its own when it does not, shows its own, and says which files to delete to
let it save them. Identical files (the same `.md5` and `.dpth` TikZ would
write) are no obstacle.

### 6.3 Links and races

W3 resolves every link in the folder's path; W5 never writes through or
replaces a link; W6 creates with `O_EXCL` and checks again just before the
rename. What remains is another process on the computer swapping the folder
for a link between that check and the rename; that is an attacker already
inside the user's account, outside what this guards against (a project's
contents).

### 6.4 The watcher

The app's watcher sees the new files, and the side bar lists them. The
session does not read them again: a path a generation has held is generated
(`05` §1). Another document of the same project that includes one sees an
ordinary change on disk.

### 6.5 Figure files changed on disk

Deleting or replacing a figure file during a session (by hand, by `git
pull`; sent as `files`, or named in `disk` by the application's watcher,
docs/03 §2) with other bytes than the generation holds removes that figure's three
paths from the generation, as if no generation had held them
(`Generation.without`), a change to the world like a promotion: what read
them is invalidated, and the paths resolve to the disk again. The writer's
own files, seen by a watcher, hold the generation's bytes and change
nothing. So deleting a figure makes it again, and a figure brought
in from elsewhere is used if its `.md5` matches, as on the command line. No
generation is kept between openings today; if one is (`05` §3), written
figures are to be left out of it, so that the folder is what counts on
reopening.

## 7. Settings

- **Shell escape** must be `restricted` (the default) or `full`. Under
  `off`, TikZ falls back to inline pictures with its own error for each, as
  on the command line, and that error's help says that TeXforge makes the
  figures under `restricted` or `full`. No figure job runs, nothing is
  written.
- **The programs grant** is not needed: nothing native runs. A figure job's
  own native requests need it as anywhere.
- **Writing.** `BuildSettings.figures?: 'write' | 'memory'`; absent means
  `'memory'`, so tests and tools write nothing unless asked. The application
  sends what the user setting `tikzFigures` says (a boolean, default `true`;
  "Save TikZ figures in the project folder" in the Settings window); a
  change applies to every open project at once. The owner's decision: the
  user setting only, no project key for now. `tf watch` writes with
  `--write-figures`.
- Under `'memory'` everything works the same, except §6, and the figures stay
  in the session's generation.

## 8. Cost

- **Jobs.** A document with n pictures and no figure files: n jobs, one at a
  time, in the background, each a boot and a run of the whole document with
  the other pictures optimised away (pgf's default `optimize`). Reopened
  with its figures on disk: none. Editing one picture: one job per pause.
  Editing anything else: none (§5.1). `force remake`: none per run (§5.3).
  Inserting an unnamed picture renumbers the later ones (`main-figure3`
  becomes `main-figure4`), and every later picture is made again, as on the
  command line; the help recommends `\tikzsetnextfilename`.
- **Memory.** One more engine instance per session while a job runs,
  released when it ends: its linear memory is what the document needs
  (pdfLaTeX about 128 MB; LuaLaTeX with `fontspec` about 382 MB,
  `11-app-shell.md` §2); the LuaTeX instance is renewed after a large font
  cache build as the main one is. Figure jobs take no checkpoints, so the
  store does not grow. With an export running, three instances at most (the
  export's figures are the session's jobs). The session's `memory()` counts
  the figure instance, so the app's budget sees it.
- **Bounded per job.** One job at a time whatever n is; a job's memory is at
  most what the main run needs; its overlay holds what the document writes
  in one run; its result keeps `<N>.pdf`, `<N>.dpth` and hashes. Results
  are capped at 64 MiB, least recently used first (a figure whose `.md5`
  matches the generation is not asked for again, so its result is rarely
  needed after the pass of §4.6).
- **Time.** Measured in the build (the made-up one-page document of §9.2,
  this machine, `15-verified-findings.md` §7.3): a job is about 230 ms with
  pdfLaTeX, 320 ms with XeLaTeX (xdvipdfmx included) and 380 ms with
  LuaLaTeX, boot and TikZ's preamble included. A job runs the whole
  document, so for dozens of pictures in a long document this is minutes of
  background work on the first opening, as it is natively; what would cut it
  is jobs in worker threads (§11).

## 9. Tests

### 9.1 Without an engine (`packages/core/test/figures/`)

- **Recognising requests:** TikZ's calls as they reach `tf_system`
  (restricted's quoted form, `full`'s, LuaTeX's `os.execute`) for the three
  engines and the plain formats; `\tikzexternalize{J}`; custom calls
  accepted and refused (another engine, `&&`, `-output-directory`, the job's
  own name, `..`, absolute, dot names, control characters).
- **The write rule** in a scratch folder, one case per clause: create;
  replace its own; refuse a foreign file, a link, a directory, a dangling
  link at the name; identical foreign files left alone; a prefix folder that
  is missing, a link out of the project, a hidden folder; a failure after
  `.pdf` leaves the old `.md5`; temporary files never left behind; the
  ledger across a moved project folder; letter case on APFS.
- **`FigureWork`:** one job per name, newest wins, earliest first,
  cancellation on a change to a path read, debounce, the validity check,
  landings batched.
- **VFS:** a pending `tool` entry is invalidated by `toolChanged` and by
  nothing else; the candidate leaves out a pending figure's `.md5`; figure
  paths dropped from the generation resolve to the disk again.

### 9.2 Integration (`packages/core/test/integration/tikz-external.test.ts`)

A made-up document with four pictures under `prefix=figures/`: one named by
`\tikzsetnextfilename`, one with a depth (`baseline`), one with opacity
(pgf's resources written at `\end{document}`), one in a float. For
pdfLaTeX, LuaLaTeX and XeLaTeX:

- wait mode: four jobs, the pages include the figures (image XObjects), the
  three files of each on disk after `settled`;
- reopened: no job, the same pages;
- one picture edited: one job; text edited elsewhere: none; the preamble
  edited: none;
- background mode: the picture inline while pending, then the figure; the
  settled pages equal wait mode's;
- a picture edited while its job runs: the job cancelled, its result never
  used;
- figures made by native `pdflatex` beforehand: used while they match; not
  replaced when the picture changes (one warning naming the file); written
  once deleted;
- an error in a picture: no figure, the job's error in Problems, the old
  files on disk unchanged;
- `off`: no job, inline pictures, the info diagnostic;
- the figure engine released after the queue empties; `memory()` counts it
  while it lives.

### 9.3 Oracle

- **The master oracle** (§5.5): `corpus/tikz-external`, a made-up document
  with seven pictures under `prefix=figures/`: one named in the page head
  (one figure on every page), a named one in a macro used on both pages, an
  inline one with a depth, one in a float, one with opacity (pgf's resources
  at `\end{document}`), one reading `\today`. Its `.texforge.toml` asks for
  `restricted`, which `tf fuzz` takes (`--shell-escape` overrides). Natively
  the figures need `-shell-escape`, so its manifest says `full`. In
  `oracle.test.ts`: a scripted run (a picture changed, one added before the
  unnamed ones, the named one used twice and the one in the page head
  changed, one removed, text elsewhere; every settled state also with its
  figures made anew), a 24-change fuzz, and the minimised case of the first
  bug it found (`regressions/tikz-external-figure-error-version.json`: a
  failed figure's error told with the file version its job saw, not the
  current one, once the same text came back; and `shown` took the last
  failed job for the name rather than the one that answered).
- **The figures' own harness** (`tikz-external.oracle.test.ts`), in
  background mode with the writer: scripted edits on the made-up document
  (inside pictures, outside, in the preamble, renaming with
  `\tikzsetnextfilename`), and at each settled state the pages compared, pixel
  for pixel, with a fresh session seeded with the live session's generation
  (§5.1's statement); a fresh session with an empty generation over the
  folder the writer left (reopening, no job); and a fresh session with no
  figure files, every figure made anew.

### 9.4 Against TeX Live 2025

`core/test/integration/tikz-native.test.ts`, skipped without
`/usr/local/texlive/2025`. The made-up document copied into two scratch
folders; natively `pdflatex -shell-escape` twice, with `SOURCE_DATE_EPOCH`
and `FORCE_SOURCE_DATE=1`; TeXforge `tf watch --once --write-figures` with
the same fixed date. Compared: the same figure files; `.md5` and `.dpth`
byte for byte; each figure's page and the document's pages drawn by MuPDF
and compared pixel for pixel (the figure PDFs need not be byte-identical:
producer, IDs). Then one picture edited in both: only that figure's files
change in either. LuaLaTeX and XeLaTeX likewise.

## 10. Help and documents

- **Help.** A subsection "TikZ figures" (`#tikz-figures`) under Shell escape
  in `08-engines.md`: figures made inside TeXforge, reused while TikZ's
  `.md5` matches, written to the prefix's folder (which must exist), never
  over a file TeXforge did not make (delete it to let TeXforge save its
  own), name pictures to avoid renumbering, `list and make`, no dvips route.
  `12-permissions.md` "In short" no longer says a document cannot write
  anything to the disk: it can have its TikZ figures written into its own
  folder, and nothing else. A troubleshooting entry for figures not written.
  If the setting and the key are adopted: their rows in `11-projects.md`
  and the settings documentation, and the Settings and Project Settings
  pictures taken again in both appearances (a new row is in view). No other
  picture changes: the status detail is passing text.
- **Documents.** This file, and in the build: `03` (`BuildSettings.figures`;
  the paragraph on writing); `05` §1 and §3 (the one exception to "nothing
  in the overlay is written to the project folder"), §4 (pending `tool`
  entries), §6 (§4.6 here), §7 (figure jobs and the make tool); `10` §6 (a
  figure request is built in; the sentence on TikZ's `pdflatex` not getting
  its files goes); `11` §4 (the setting); `12` (§9 here); `14` (the write as a
  risk); `15` (the measurements of §8).

## 11. Order of work

Steps 1 to 6 are built, in this order:

1. Recognition and refusal in the runner, the engine names in the generated
   `texmf.cnf`; unit tests (§9.1).
2. The figure job, its VFS over a frozen view, its record; wait mode end to
   end with pdfLaTeX, results in memory only.
3. Background mode: pending entries, `toolChanged`, landing, cancellation,
   diagnostics and status, the settling rules.
4. The writer and the ledger, `BuildSettings.figures`; §6.5.
5. LuaLaTeX and XeLaTeX; the export; memory accounting.
6. The integration tests, the figures oracle, the native comparison; help
   and documents.
7. Not done; later, each measured first: `list and make`; jobs in worker
   threads. The early stop is not to be done (§3).

## 12. The owner's decisions

1. **Background figures:** yes. In the app a picture is typeset inline
   until its figure is made; wait mode is for `tf`, the export and the
   figures' oracle.
2. **The oracle:** the master oracle covers the figures (decided
   2026-12-18; §5.5, §9.3). `reference.ts` and what the fuzzer generates for
   a document that externalises changed for it; `compare.ts` did not. The
   figures' own harness stays (§9.3).
3. **Settings:** the user setting `tikzFigures` only (§7), default on; no
   project key for now.
4. **Files already there:** the content rule of §6.2 as stated; the prefix
   folder is never created; the warning names the files and says to delete
   them once, at most once per file per session, and the help's
   troubleshooting says the same.
5. **The engine names in `texmf.cnf`:** accepted, on the condition that the
   six names never run natively at any level, `full` with the programs grant
   included; tested at each level.
6. **The early stop:** not now; an error anywhere means no figure, as with
   `pdflatex -halt-on-error`.
