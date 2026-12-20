# 07 — The conductor

From an edit to pixels: what runs, from where, how far, in what order. The
conductor owns no data structure of its own. It asks the journal what is
valid, the checkpoint store for a state, the engine host for slices, and
decides.

Its decisions affect only speed. Nothing it does can make a page wrong: a
page is produced by the engine from a valid checkpoint or not at all.

## 1. State

Per project:

- two **engine instances**, `A` and `B` (one until M12). Each has a base
  checkpoint and a status: *running* a timeline, *parked* at a checkpoint, or
  *dirty* (aborted or finished, to be restored before use);
- the **active timeline**: the instance that is the current run, its journal,
  its checkpoints, the epoch;
- the **view**: visible pages, cursor position, whether the preview follows;
- the **target**: the page the user is waiting for, if any;
- pending work: changes not yet applied, a rerun decision, tools to run.

## 2. A change arrives

Between slices the actor hands the conductor a batch of changes.

1. `world.apply(changes)` gives the first invalid journal index, or none.
2. **None:** the engine has not read that far. Nothing to restore. Update the
   stale horizon if needed and carry on.
3. **Otherwise** pick the latest checkpoint at or before that index. Call the
   distance from it to the target the *replay*.
4. If an instance is parked at that checkpoint, it becomes active at no cost.
   Otherwise restore one (the parked one if any, else the dirty one, else
   abort the running one).
5. Bump the epoch. Send `Invalidated { from }`, where `from` is the first
   page shipped after the checkpoint.
6. Set the target: the page that will contain the cursor, or the first
   visible page when the preview is not following.
7. Run.

The other instance, if it was running the previous timeline, is aborted at
its next slice end and becomes the next standby (§5).

**As built (M4).** Every applied batch of changes bumps the epoch, including
a batch that invalidates nothing (`from` is then the number of pages shipped
so far), so that `settled` after the last change always carries a newer epoch
(`03-session-api.md` §4). When the first invalid entry precedes the boot
checkpoint (an edit to what TeX read while booting, or the main file deleted)
the instance is booted again from nothing. Under the 50 ms rule (§4) a held
change is not applied (`world.apply` is not even called) until the target
has shipped.

## 3. Checkpoints near the cursor

A rollback is only as cheap as the nearest valid checkpoint is near. The
conductor keeps **line checkpoints** where edits are about to happen. This is
the hot zone, and it is a few checkpoints, not a region stored densely:

| Checkpoint | At the line boundary before | Why |
| --- | --- | --- |
| **cursor** | the cursor's line | typing on this line |
| **above** | the line before it | a re-fill pulls a word up; backspace joins lines |
| **paragraph** | the first line of the cursor's paragraph | hard wrap in fill mode rewrites from the edit to the paragraph's end, and occasionally a line or two higher |

They are made *in anticipation*, when the cursor comes to rest on a line (a
click, an arrow key, the newline just typed) and before the next keystroke:
restore the nearest earlier checkpoint, run with `tf.watch` on and the line
number as the stop, take the checkpoint at the boundary, and stay there. That
instance is now the standby. The cost is the replay from the nearest page
checkpoint, usually under a page, paid while the user is not typing.

When the cursor moves far (a jump to another chapter), the nearest checkpoint
may be many pages back. The standby is prepared in the background in the same
way; a keystroke that arrives first is served from wherever the nearest valid
checkpoint is, and is merely slower.

**As built (P1): a jump is prepared at once.** A cursor more than 256 bytes
from where the last change left the text (or in another file) is a jump, not
typing. The cursor is the place last heard, from a `View` or from a `forward`
request, which asks about the place the user is at (`03-session-protocol.md`,
"Following the cursor"). Its place is prepared without waiting for the cursor
to rest: as soon as no change is pending and the last keystroke's page has
shipped (a change always comes first). A run in its tail that is past the
jump's lines is repositioned at once and then continues to the end; so is a
finished run whose rerun pass waits to start (§6), and the pass's decision
is made again at that end. A place the engine has not read, because a
reposition parked it before that place, sets the engine running on from the
park; once it has read past the place, the place is prepared as a jump in a
tail is, from the checkpoints the run took on the way, and the engine parks
there again. The editor sends the
`View` 150 ms after the selection moves (packages/editor `#scheduleView`); the
application asks `forward` for the cursor at once when it moves without an
edit, so a key typed straight after a click finds its place being prepared.
A key that arrives before either is served from the nearest checkpoint
(inside a long page, a `time` checkpoint: `06-checkpoints.md` §3).

Line checkpoints are possible only in files the engine reads line by line as
TeX source, and at lines it reaches at the top level of its main loop. A line
inside a macro argument that spans lines (a long `\footnote{…}`) is read by
the scanner without returning to the main loop, so no boundary occurs there;
the checkpoint falls at the last boundary before the argument began. That is
still exact, only earlier.

**As built (M4): journal clocks instead of `watch`.** Every journal entry
carries the engine clock (quiescent-point count) at which it was made, and a
checkpoint at the quiescent point with that clock precedes the entry. So "the
line boundary before line *n*" is simply a stop at the clock of the journal
entry that read line *n*, reached exactly with `run(countdown)`; no `watch`
is needed, and the boundary exists whenever the engine read the line at all
(a line read inside a macro argument gets the clock of the main-loop return
before it, which is the earlier, still exact, checkpoint described above).
The same mechanism gives the **edit point**: when a change invalidates
journal entry *j* and the replay from the restored checkpoint to *j* is long
(over 4 ms), a checkpoint is taken at entry *j*'s clock on the way, so the
next keystroke at the same place restores right there. For an `\input` or
`\include`d file, *j* is LaTeX's size probe of the file (`05-vfs-and-journal.md`;
correct, and kept), so the edit point sits just before the `\include` and
every keystroke in a chapter replays the chapter from its first line to the
target page; the hot zone cannot do better there, and `hotzone.ts` asks for
only that checkpoint (`observed`) when the file's probe precedes the
paragraph. `watch` is used for one thing only: the `preamble` checkpoint at
the `\begin{document}` line, found with a cheap inner loop that passes over
boundaries of other files. The line is looked for in the main file first,
then in the files it reads with `\input` or `\include`, three levels deep
(`corpus/includeonly/full.tex` has it in `preamble.tex`); the watch matches
the file by its path as well as by its handle, since that file is opened
only after the boot (as built, session beta).

With one instance there is no standby: the hot zone is prepared by
**repositioning** the active instance (restore the latest checkpoint before
the first wanted point, run to the stops, take them). A run that had finished
**parks** after the last stop instead of running its tail again; the next
change is then usually *ahead* of the engine and costs no restore at all. A
run still in its tail or a pass is not interrupted for this: preparation waits
until the run is decided (§6). A reposition does not change the world, so it
keeps the epoch and does not send again the pages the client has. (As built,
P1: a jump is the exception, above.)

## 4. Running, and being interrupted

The active instance runs in slices. After each slice the conductor drains the
engine's events (pages, objects, diagnostics) and looks at the message queue.

**The target ships.** The page bundle is sent at once. The conductor then
continues the same run at background priority: the tail (§6).

**A new change arrives mid-run.**

- If it invalidates nothing (it is ahead of the engine), keep running.
- If the run is the keystroke run and its target has not shipped: normally
  abandon it and start again from the checkpoint (§2). But if nothing newer
  than what is on screen has been delivered for 50 ms, let the current target
  ship first. Without this rule, key repeat at 30 Hz against a 40 ms page
  would show nothing until the key was released. With it the preview updates
  at least twenty times a second, one keystroke behind at worst.
- If the run is the tail: abandon.

**The view changes.** Only priorities change. Pages are produced in document
order by the one timeline; scrolling to a stale page far ahead does not
reorder anything. It only tells the renderer which bundles to draw first.

**The engine stops.** A fatal error: report the diagnostic, mark the instance
dirty, leave later pages stale with the error attached to the first of them.
A watchdog abort: the same, with the watchdog's own diagnostic.

**As built (M4).** "Nothing newer than what is on screen has been delivered
for 50 ms" is measured from the first change the screen does not yet show (a
change arriving after a long pause starts the clock then, not at the last
delivery), and a hold lasts at most 1 s. Both watchdogs are deterministic, so
a clean reference run is cut off at the same point: an endless expansion is
stopped after a fixed number of `poll` calls at one engine clock (default
120,000, about 5 s), and a loop that does return to the main loop after a
fixed number of quiescent points with no journal entry and no page (default
50 million, about 30 s). A run stopped by either, or by a fatal error
(`history` 3), is *failed*: its outputs are not promoted to a generation.

## 5. The standby

From M12 there are two instances, and after each keystroke run starts, the
*other* one is restored to the checkpoint most likely to be needed next,
which is nearly always the one just used. It is done right after the target
ships, in the slice-sized gap while the renderer is busy.

So in steady typing on one line: `A` runs from the cursor checkpoint and
ships the page; `B` is restored to the cursor checkpoint; the next keystroke
activates `B` at once and `A`'s tail is abandoned; `A` is restored; and so
on. Each keystroke starts with no restore on its path.

With version 1 checkpoints a restore is a full copy (8 ms pdfTeX, up to 16 ms
LuaTeX). At 30 keystrokes a second that is still half the actor's time, so
during a burst the tail is not run at all between keystrokes: only the
keystroke run and the standby's restore. With write tracking the restore is
under a millisecond and the question disappears.

Memory: two instances are 256 MiB for pdfTeX and up to 1.3 GiB for LuaTeX
with large fonts. On a machine with less than 8 GiB, or when the engine's
memory exceeds 512 MiB, run one instance and accept the restore on the
keystroke path.

Before M12 there is one instance and every keystroke pays the restore.
Nothing else changes.

## 6. The tail, the rerun loop, and idle work

When no target is pending, in this order:

1. **Prepare the standby** (§3, §5), if the cursor's checkpoints are missing
   and the user is not mid-burst (no keystroke for 120 ms). With one
   instance (M4) this waits until steps 2 and 3 are done, unless the engine
   has not yet reached the cursor, in which case the checkpoints are taken on
   the way, or the cursor jumped (§3), in which case it is done at once.
2. **Run the tail**: continue the active run to the end of the document,
   taking page checkpoints by the spacing rule (`06-checkpoints.md` §3). Each
   page that ships replaces a stale one. When the run has resynchronised with
   the last finished one and its pass is certain, it stops at a page and the
   pass starts from a predicted generation (speculation,
   `05-vfs-and-journal.md` §6; `ConductorOptions.speculate`, default on).
   With an engine that has the `.aux` hooks (`ConductorOptions.auxInject`,
   default on), after each page of an ordinary run the label and citation
   lines written so far that differ from the generation's, and that the run
   has just used, are taken into the generation: the engine goes back at most
   150 ms of its time, is given the lines, and runs on, and the page is sent
   with its reference right (`#fixRefs`; `05-vfs-and-journal.md` §6
   "Injectable lines"). A page after which the run has written a new
   `\citation` is held back while BibTeX runs on the predicted `.aux`, in the
   same step; its `.bbl` and the new entry's predicted `\bibcite` line then
   make the page right the same way (`#earlyCite`, `ConductorOptions.auxCite`).
3. **At the end**, `timeline.finishRun()`: tools, comparison, and either
   `settled` or a new pass (`05-vfs-and-journal.md` §6). The pass starts
   once no change has arrived for `PASS_DELAY_MS` (0.3 s; the status says
   `settling` meanwhile, and the timeline before the decision stays in
   force). A pass is a run like any other, with the visible page as its
   first target so that corrected cross-references show there first. A
   pass for a difference of injectable `.aux` lines starts from the
   checkpoint before the first use of a changed name, not from page 1, and a
   checkpoint made under an older `.aux` is brought up to date when restored;
   when no changed name was used there is no pass.
4. **Housekeeping** when settled and idle: compress cold checkpoints, trim to
   the cap; after 3 s of quiet, save the session's typesetting (every
   checkpoint, a slice at a time: `06-checkpoints.md` §7).

Operations that cannot be sliced are placed where a delay costs nothing: a
checkpoint take right after a page ships (the renderer is busy anyway); a
standby restore likewise; a wasm tool (tens of milliseconds) only in step 3,
after 150 ms without a keystroke. Native tools and package installation run
outside the actor and report back by message.

A pass and typing do not chase each other: a pass starts only after a pause
of `PASS_DELAY_MS`, and a keystroke during it abandons it and is served from
the timeline the pass made way for, kept with its checkpoints
(`05-vfs-and-journal.md` §6). The page being typed on is always current for
the generation in force, and the pass completes in the first pause of a
second. (Before P1 a pass started as soon as the run reached the end,
released the checkpoints after its start, and the next keystroke replayed
from there; after five abandoned passes one was let run to the visible page
before a keystroke. That rule is gone: no pass holds a keystroke.)

## 7. Opening a project

1. Find a persisted checkpoint valid for the world as found
   (`06-checkpoints.md` §7): ideally the one before the cursor, else
   `preamble`, else `boot`, else none.
2. Restore it into `A`, or boot `A` from scratch (and if the format is
   missing, build it first, `10-tex-distribution.md` §3).
3. Target: the page of the saved cursor position, else page 1.
4. Meanwhile show the cached page bitmaps from the last session, marked
   stale, so the window is never empty.

**As built (M4):** no persisted checkpoints yet (M7); a project opens by
booting, with page 1 as the target. kpathsea's case-insensitive fallback
search (`texmf_casefold_search`) is turned off in the session's `texmf.cnf`:
it lists the project folder after every miss, so the first pass's new `.aux`
invalidated everything back to boot. The `.log` is not promoted into the
generation for the same reason (TeX probes it at boot).

**As built (2026-12-19), step 4:** the window, not the core, shows the
last session's pages while a project opened again is typeset from boot: the
page messages its last settled run left (kept by the app per project, not
bitmaps), marked stale and replaced as the new run sends each page
(`11-app-shell.md` §5e).

**As built (2026-12-19), steps 1–3, saved typesetting** (`06-checkpoints.md`
§7): the session saved at rest is read back in place of the boot
(`Session.#adopt`), its checkpoints cold in the store and the engine held
finished. `Conductor.adopt(saved, checkpoints, {settle, upTo})` sets the
checkpoints, preamble, spacing, rerun decision and what the run read, opens a
new epoch and delivers the pages before `upTo` (for the `latex` route, the DVI
pages are converted again up to it: `#dviLimit`); with nothing invalid it is
settled at once (destinations, `#settled`), otherwise `reapply` runs the
change from the latest good checkpoint as any edit does. The status bar is a
warm session's (*Up to date*); the window's last-session pages are replaced by
the live ones as they come. Not saved (a fresh run next time): a session not
settled, a failed phase, a pass kept or waiting, figure or DVI jobs out.

## 8. Slices and the countdown

`tf.countdown` is adapted so that a slice takes about 2 ms: after each slice,
scale the countdown by `2 ms / measured`, clamped to a factor of two per step
and to `[64, 65536]`. Around a target the slice is shortened to 1 ms so that
the page is sent the moment it ships.

`tf.watch` is on only while the `preamble` checkpoint is being sought (§3, as
built), since it adds a test to every quiescent point. An edit to the
preamble takes the `preamble` checkpoint away; after the restore that
follows, if there is none, the line is found again and watched for, so the
next run makes a new one (2026-12-19; the defined names, docs/03 "Defined
names", are listed from it). An edit at the checkpoint's own line (text
added at the end of the preamble) restores to the checkpoint itself and so
does not take it away: the conductor keeps the byte offset the line began
at, and when the text there no longer begins with `\begin{document}` the
checkpoint becomes an ordinary one (`line`) and the line is sought again.
An edit that comes ahead of the engine while the line is watched for (one
made during the boot) finds the line again too, so the watch does not wait
at a line that has moved. The offset is saved with the preamble for saved
typesetting (absent from older saves: the checkpoint is then taken as
still good).

**As built (M4).** On a virtual clock (tests, the fuzzer) slice times come
from a cost model, so a replay is a function of its script. A slice also
ends exactly at the clock of the next planned checkpoint (an edit point, a
hot-zone stop), and early at every page (`TF_EV_PAGE`), where pages are cut
from the PDF stream.

## 9. What is measured

The conductor timestamps every stage of every keystroke: change received,
checkpoint chosen, restore done, first slice, target shipped, bundle posted;
and the renderer adds bundle received, raster done, presented. `Status.ms`
carries the totals, the `tf bench` command prints the distribution, and the
performance gates (`12-testing.md` §5) read it.

As built (P1), `Status.ms.keystrokeToPage` is the time from the change
received to the first page sent whose bytes differ from the client's copy
(digests of the page message and of its `Sync`, `conductor/digest.ts`): the
first moment the screen can change. It is sent once per keystroke, when that
page goes out, in a status whose phase is the change's (`typesetting`, even
when the page is one sent again at the new epoch before the change's own
status); a keystroke that changes no page sends none. `tf bench` prints
it as `keystroke-to-changed`, beside `keystroke-to-target` (to the page that
holds the cursor's line shipped, changed or not, the measure before P1).

## 10. Tests

With a scripted engine (a fake that "typesets" a line into a fixed number of
quiescent points and ships a page every *n* lines), the conductor is tested
deterministically, with a virtual clock:

- every delivered page is from a valid checkpoint (the fake computes pages as
  a pure function of the text, so this is checkable);
- under any interleaving of changes and slices, the session settles when
  changes stop, and the settled pages equal the fake's clean output;
- the 50 ms rule holds: under continuous changes, the gap between deliveries
  is bounded;
- with one instance and with two, the delivered pages are the same.

With the real engine: the master oracle (`12-testing.md` §2).

**As built (M4):** `packages/core/test/conductor/` (the fake keeps all its
state in its WebAssembly memory, so the real checkpoint store and VFS serve
it, and the step and settled oracles run against it unchanged); the property
for two instances waits for M12. With the real engine: `packages/core/test/
{host,session,oracle}/` and `tf fuzz` (`handover/core-conductor.md`).
