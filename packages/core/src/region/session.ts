/**
 * A region session (docs/25 §5.1, docs/22 §3.3): one range of a paper (a table, a picture), typeset
 * in the paper by an engine instance of its own, for a window that edits it. What is the same for
 * every kind is here; what a kind's job adds to the paper and reads back is its `RegionKind`
 * (core table/ for tables).
 *
 * - **The world** is its parent's, the TeX session of the same project window (`Session.derivedWorld`):
 *   the buffers at their versions, the folder as the parent has read it, the trees, the generation,
 *   the engine and format. One range differs: it holds the candidate (the window's text), marked
 *   by the kind on the range's own lines; the main file may differ by what the kind puts on an
 *   existing line (packages a candidate needs). Nothing is written outside the instance's overlay.
 * - **The job** is the paper's main file, run to the region and stopped once the kind's record
 *   says the region's pages have shipped.
 * - **Opening** (picture/fork.ts): from the paper's latest checkpoint before the range, copied in,
 *   when the paper's session is at rest; else by booting and typesetting the paper up to it. Why
 *   not is told to the debug log and kept in `opening`.
 * - **Checkpoints**: boot (or the paper's), the preamble's end, a few pages on the way, and the line
 *   boundary before the range's first line. A candidate restores the last of them.
 * - **The main window**: the parent's changes are taken as they come (`Session.follow`) and the link
 *   mapped through them (picture/link.ts). A change before the range is typeset again after a pause
 *   (at once while the window is looked at); one in the range is told to the client; one after it
 *   costs nothing.
 * - **Results**: the region's pages (`page`, from index 0, with `resources`; on the latex route made
 *   by dvips and Ghostscript), then the kind's result message. A run with an error in the range
 *   sends `invalidated` instead: the client keeps its last good pages, stale. A kind may have the
 *   run read on past its pages (a picture in a beamer frame, for the frame's slide count) and send
 *   a message of its own when it has what it read on for.
 * - **The window's other files** (a picture's data files, docs/26 P5): as a `text` request gives
 *   them, the session's own copies from then on.
 *
 * It runs on the parent's thread, in slices, with an actor of its own.
 */
import type { ClientMessage, Diagnostic, Epoch, FileChange, SessionContext, SessionHost, SessionMemory, SessionMessage } from '@texforge/protocol';
import { Actor } from '../actor/actor.ts';
import { PagedCheckpointStore } from '../checkpoint/store.ts';
import type { StepResult } from '../conductor/conductor.ts';
import { diagnosticOf } from '../conductor/conductor.ts';
import { DviFeed, MadeCache, madePage } from '../conductor/dvi-delivery.ts';
import type { Generation } from '../generation/generation.ts';
import { EngineHost } from '../host/engine-host.ts';
import type { CheckpointKind, HostCheckpoint } from '../host/engine-host.ts';
import type { PdfObjectsOutput } from '../objects/index.ts';
import { NOT_AT_REST, forkFrom, forkRefusal, parentRefusal } from '../picture/fork.ts';
import type { Opening } from '../picture/fork.ts';
import { lineAt, mapPoint, mapRange, textEdit } from '../picture/link.ts';
import type { DerivedEvent, DerivedWorld, Session } from '../session/session.ts';
import { applyEdits } from '../vfs/content.ts';

/** Where a run started from, as a result names it. */
export type RunFrom = 'boot' | 'preamble' | 'page' | 'line' | 'none';

/** A diagnostic of a run, placed: `region` (while the range was typeset; `line` from its first line, 1, `file` left out) or `paper`. */
export type PlacedDiagnostic = Diagnostic & { at: 'region' | 'paper' };

/** What the kind's record says after a slice. */
export type RegionMarker =
  /** The region's page is the next one shipped; `shipped`: the pages shipped before it, when the macros know. */
  | { kind: 'page'; shipped: number | null }
  /** The region's pages are the paper's own from here (`shipped` before them) until `done`. */
  | { kind: 'pages'; shipped: number | null }
  /** The last of them has shipped; `shipped`: the pages shipped by then, when the macros know (pages shipped after it are not the region's). */
  | { kind: 'done'; shipped: number | null }
  /** No page will come (the macros declined the region). */
  | { kind: 'end' }
  | null;

/**
 * A candidate: the bytes that replace the range, and what the kind keeps with them. Null bytes:
 * the paper's own text of the range (a window following the paper, or none sent yet; `extra` is
 * null until the first `text` request).
 */
export interface Candidate<X> {
  id: number;
  bytes: Uint8Array | null;
  extra: X | null;
}

/** The link: the range in the parent's text of its file. */
export interface RegionLink {
  file: string;
  version: number;
  paper: Uint8Array;
  from: number;
  to: number;
  gone: boolean;
}

/** One finished run, for the kind's result message. */
export interface RegionRun<X> {
  id: number;
  epoch: Epoch;
  outcome: 'ok' | 'error' | 'missing';
  /** The engine's indices of the region's pages (empty unless `ok`), and the boxes sent for them. */
  pages: number[];
  boxes: Array<[number, number, number, number]>;
  diagnostics: PlacedDiagnostic[];
  ms: { total: number; restore: number; run: number; from: RunFrom };
  /** What the kind kept with the candidate typeset (null: none sent yet), and the text typeset in the range. */
  extra: X | null;
  body: Uint8Array;
  host: EngineHost;
  format: string;
  /** The range's file, and the line its range starts on there (1-based): SyncTeX's lines of the region are counted from it. */
  file: string;
  line: number;
}

/**
 * What a kind of region adds to the session. `M`: the kind's own messages to the client (its link
 * and result), sent on the session's port beside the session protocol's. A kind may keep state of
 * its own (one kind object per session, then).
 */
export interface RegionKind<X, M extends { type: string } = { type: string }> {
  /** Its name in messages: 'table', 'picture'. */
  readonly noun: string;
  /** The environment an `open` at an offset looks for, in words ('tikzpicture'). Default: the noun. */
  readonly envNoun?: string;
  /** The formats it can be typeset with, and the words that say so when the paper's is another. */
  readonly formats: ReadonlySet<string>;
  readonly formatWords: string;
  /**
   * The paper's own text of the range is typeset from the open, before any candidate, and again
   * when the main window changes it while the window follows the paper (a picture). Else nothing
   * is typeset before the first candidate (a table).
   */
  readonly paperFirst?: boolean;
  /** Why the session cannot open at all (its macros not installed), or null. */
  unready?(): string | null;
  /** Why the instance is never opened from the paper's checkpoint (the job's first line differs from the paper's), or null. */
  forkRefusal?(): string | null;
  /** Files of the kind's own in the session's copy of the project (its macros), if any. */
  files(): FileChange[];
  /**
   * The range as the session's copy has it: `body` (the candidate's bytes, or the paper's text of
   * the range) marked, on the same lines. `extra`: the candidate's, null before the first.
   */
  mark(body: Uint8Array, extra: X | null, l: RegionLink): Uint8Array;
  /** The session's copy of the main file, from the paper's (or the marked file, when the range is in it). */
  main(main: Uint8Array, body: Uint8Array, extra: X | null): Uint8Array;
  /** The region around offset `at` of a text (an `open` at an offset), or null. */
  around?(paper: Uint8Array, at: number): { from: number; to: number } | null;
  /**
   * A new region's place (an `open` with from = to, filled by the window's Apply): the region in
   * `[from, to)` of a text, what an edit inserted there, or null. Without it, an empty range is refused.
   */
  placeIn?(paper: Uint8Array, from: number, to: number): { from: number; to: number } | null;
  /** The kind's record, read after each slice. */
  marker(h: EngineHost): RegionMarker;
  /** The client's message, checked: what it asks of the session, or why it is refused. */
  check(data: unknown): RegionRequest<X> | string;
  /** The link message for the client. */
  link(state: 'open' | 'changed' | 'gone', l: RegionLink): M;
  /**
   * The result message of a run (with the buffers to transfer). `readOn`: the run goes on past the
   * region's pages (`readOn` below), when the engine can.
   */
  result(run: RegionRun<X>): { message: M; transfer?: ArrayBuffer[]; readOn?: boolean };
  /**
   * After one more slice past the region's pages: 'more' to read on (while the engine can), or
   * done: a message to send, and the last result as it now stands.
   */
  readOn?(h: EngineHost, last: M | null): 'more' | { emit?: M; last?: M };
  /**
   * The last result again, for a new candidate id whose text typesets the same (nothing the run
   * read changed); `total`: ms since it was asked for. Null: typeset it again all the same.
   */
  again(message: M, id: number, total: number): M | null;
  /** The world changed from journal entry `j` on: true when that loses what the kind read on for (its result is made again). */
  invalidated?(j: number): boolean;
  /**
   * Diagnostics reported while the region was typeset, before they are placed: changed by the
   * kind (an error in a beamer frame at its line, not the frame's end). `start`, `end`: the
   * range's lines in its file; `copy`: the session's copy of that file.
   */
  placed?(start: number, end: number, copy: Uint8Array | undefined, l: RegionLink, jobname: string): ((x: Diagnostic) => Diagnostic) | null;
  /** The instance went: what the kind read from it goes too. */
  reset?(): void;
}

/** `then`: what the kind keeps of the request, done when the session takes it (a text that is not newer is not taken). */
export type RegionRequest<X> =
  | { type: 'open'; file: string; version: number; from?: number; to?: number; at?: number; then?: () => void }
  | { type: 'text'; id: number; bytes: Uint8Array | null; extra: X; files?: ReadonlyArray<{ file: string; bytes: Uint8Array }>; then?: () => void }
  | { type: 'view'; visible: boolean }
  | { type: 'resource'; objects: number[] };

export interface RegionSessionOptions {
  /** Run the actor loop on the event loop (default). False: the caller drives `step()`. */
  autoRun?: boolean;
  /** Quiet time after a change before the range in the main window, while the window is not looked at. Default 600 ms. */
  pauseMs?: number;
  /** Quiescent points per slice. Default 4096. */
  slice?: number;
  /** Engine time between page checkpoints on the way. Default 50 ms. */
  pageSpacingMs?: number;
  /** How often to look again for a parent that is not ready. Default 50 ms. */
  pollMs?: number;
  /** Open from the paper's checkpoint when it can be. Default true. */
  fork?: boolean;
  /** How long to wait for the paper's session to come to rest before booting instead. Default 300 ms. */
  forkWaitMs?: number;
  /** The debug log. */
  log?: (line: string) => void;
}

const PAGE_CHECKPOINTS = 6;

interface Run {
  asked: number;
  id: number;
  from: RunFrom;
  restore: number;
  t0: number;
}

type Phase = 'waiting' | 'booting' | 'ready' | 'failed' | 'closed';

export class RegionSession<X, M extends { type: string } = { type: string }> implements SessionHost {
  readonly #ctx: SessionContext;
  readonly #parent: Session;
  readonly #kind: RegionKind<X, M>;
  readonly #o: RegionSessionOptions;
  readonly #actor: Actor | null;
  readonly #log: (line: string) => void;
  #phase: Phase = 'waiting';
  #disposed = false;
  #unfollow: (() => void) | null = null;

  #want: { file: string; version: number; from?: number; to?: number; at?: number } | null = null;
  #link: RegionLink | null = null;
  #candidate: Candidate<X> = { id: 0, bytes: null, extra: null };
  #mainFile = '';
  #main: { version: number; paper: Uint8Array } | null = null;
  #opening: Opening | null = null;
  #forked: { kind: CheckpointKind; ms: number } | null = null;
  #restWait: number | null = null;

  #world: DerivedWorld | null = null;
  #host: EngineHost | null = null;
  #system: ((command: string) => number) | null = null;
  #gen: Generation | null = null;
  #queued: DerivedEvent[] = [];
  /**
   * The session's copies of the main file (with what the kind puts on its lines), of the range's
   * file (the candidate, marked) and of the window's other files, as last put into the instance,
   * with the versions they have there (the session's own).
   */
  readonly #copies = new Map<string, { bytes: Uint8Array; version: number }>();
  /** The window's other files as it has them (a `text` request's `files`): copies of the session's own from then on. */
  readonly #overlay = new Map<string, Uint8Array>();

  #cps: HostCheckpoint[] = [];
  #lineCp: HostCheckpoint | null = null;
  #pageSpacing: number;
  #sinceCp = 0;
  #skipPreamble = false;
  #preamblePassed = false;
  #invalidAt: number | null = null;
  /** This run: the pages shipped when the record first said the region's page (or pages) come next. */
  #first: number | null = null;
  #atRegion = false;
  #regionJournal = 0;
  /** The run reads on past the region's pages for the kind (`RegionKind.readOn`); its result is sent. */
  #tail = false;

  #wanted: { id: number; asked: number } | null = null;
  #dueAt = 0;
  #run: Run | null = null;
  #visible = false;
  #epoch = 0;
  /** Pages the client holds from the last good run. */
  #shown = 0;
  #last: M | null = null;
  readonly #given = new Map<number, Uint8Array>();
  #dviFeed = new DviFeed();
  readonly #made = new MadeCache(16 * 1024 * 1024);

  constructor(context: SessionContext, parent: Session, kind: RegionKind<X, M>, o: RegionSessionOptions = {}) {
    this.#ctx = context;
    this.#parent = parent;
    this.#kind = kind;
    this.#o = o;
    this.#pageSpacing = o.pageSpacingMs ?? 50;
    this.#log = o.log ?? (process.env.TEXFORGE_DEBUG_REGION ? (line) => console.error(line) : () => {});
    this.#actor = o.autoRun === false ? null : new Actor(() => this.step(), parent.clock, (e) => this.#fail(`${kind.noun} session: ${e instanceof Error ? e.message : String(e)}`));
    this.#unfollow = parent.follow((e) => this.#heard(e));
  }

  /** The last result sent (tests). */
  get lastResult(): M | null {
    return this.#last;
  }
  /** The kinds of the checkpoints held, in run order (tests). */
  get checkpoints(): CheckpointKind[] {
    return this.#cps.map((c) => c.kind);
  }
  /** How the instance was last opened (tests). */
  get opening(): Opening | null {
    return this.#opening;
  }
  /** The engine instance (tests). */
  get host(): EngineHost | null {
    return this.#host;
  }

  #emit(m: SessionMessage | M, transfer?: ArrayBuffer[]): void {
    if (this.#disposed) return;
    // the kind's own messages travel the same port
    this.#ctx.emit(m as SessionMessage, transfer);
  }

  #status(phase: 'booting' | 'typesetting' | 'settled' | 'failed', detail?: string): void {
    this.#emit({ type: 'status', phase, epoch: this.#epoch, current: this.#shown > 0 ? 1 : 0, total: 1, ...(detail ? { detail } : {}) });
  }

  #fail(message: string): void {
    if (this.#phase === 'failed' || this.#disposed) return;
    this.#phase = 'failed';
    this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message, fatal: true }] });
    this.#status('failed', message.split('\n')[0]);
    this.#dropHost();
  }

  // ------------------------------------------------------------------ messages

  receive(data: ClientMessage | unknown): void {
    if (this.#disposed) return;
    const m = this.#kind.check(data);
    if (typeof m === 'string') {
      this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message: `${this.#kind.noun} session: refused: ${m}` }] });
      return;
    }
    switch (m.type) {
      case 'open':
        this.#want = m;
        m.then?.();
        // a candidate is of the range opened before it: the one for this range comes after (a kind
        // that typesets the paper's text first takes it when the open is resolved)
        if (!this.#kind.paperFirst) {
          this.#candidate = { id: 0, bytes: null, extra: null };
          this.#wanted = null;
        }
        if (this.#phase === 'failed') this.#phase = 'waiting';
        break;
      case 'text':
        if (m.id <= this.#candidate.id) return;
        m.then?.();
        this.#candidate = { id: m.id, bytes: m.bytes, extra: m.extra };
        for (const f of m.files ?? []) if (f.file !== this.#mainFile && f.file !== this.#link?.file) this.#overlay.set(f.file, f.bytes);
        this.#wanted = { id: m.id, asked: performance.now() };
        this.#dueAt = 0;
        if (this.#host && this.#link && !this.#link.gone && this.#phase === 'ready') this.#invalidate(this.#remark());
        break;
      case 'view':
        this.#visible = m.visible;
        if (m.visible) this.#dueAt = 0;
        break;
      case 'resource': {
        const objects = m.objects.map((n) => this.#host?.objects.object(n)).filter((x) => x !== undefined);
        for (const x of objects) this.#given.set(x.num, x.bytes);
        if (objects.length > 0) this.#emit({ type: 'resources', epoch: this.#epoch, objects }, objects.map((x) => x.bytes.buffer as ArrayBuffer));
        return;
      }
    }
    this.#actor?.kick();
  }

  #heard(e: DerivedEvent): void {
    if (this.#disposed) return;
    if (e.kind === 'closed') {
      this.#fail("the paper's session has closed");
      return;
    }
    if (e.kind === 'files') {
      this.#mapLink(e.changes);
      this.#mapMain(e.changes);
    }
    if (this.#phase === 'booting') this.#queued.push(e);
    else if (this.#phase === 'ready') this.#take(e);
    this.#actor?.kick();
  }

  // ------------------------------------------------------------------ the link

  #mapLink(changes: readonly FileChange[]): void {
    const l = this.#link;
    if (!l || l.gone) return;
    let touched = false;
    for (const c of changes) {
      if (c.file !== l.file || c.version <= l.version) continue;
      l.version = c.version;
      if (c.deleted) {
        l.gone = true;
        break;
      }
      const edits = c.edits ?? [textEdit(l.paper, c.text!)].filter((x) => x !== null);
      const next = c.edits ? applyEdits(l.paper, c.edits) : c.text!.slice();
      if (l.from === l.to) {
        // a new region's place: filled by its Apply, with the region somewhere in what it inserted
        const p = mapPoint(l.from, edits);
        l.paper = next;
        if (p.state === 'gone') {
          l.gone = true;
          break;
        }
        const found = p.state === 'filled' ? (this.#kind.placeIn?.(next, p.from, p.to) ?? null) : null;
        if (found) {
          l.from = found.from;
          l.to = found.to;
          touched = true;
        } else l.from = l.to = p.state === 'filled' ? p.from : p.at;
        continue;
      }
      const r = mapRange(l, edits);
      l.paper = next;
      if (r.state === 'gone') {
        l.gone = true;
        break;
      }
      l.from = r.from;
      l.to = r.to;
      if (r.state === 'changed') touched = true;
    }
    if (l.gone) {
      this.#emit(this.#kind.link('gone', l));
      this.#wanted = null;
      return;
    }
    if (touched) {
      this.#emit(this.#kind.link('changed', l));
      // following the paper: its new text is typeset
      if (this.#kind.paperFirst && this.#candidate.bytes === null) this.#wanted ??= { id: 0, asked: performance.now() };
    }
  }

  static #paperText(w: DerivedWorld, file: string): { bytes: Uint8Array | null; version: number | undefined } {
    let bytes = w.project.read(file);
    let version: number | undefined;
    for (const c of w.buffers) {
      if (c.file !== file) continue;
      version = c.version;
      if (c.deleted) bytes = null;
      else if (c.text) bytes = c.text;
      else if (c.edits && bytes) bytes = applyEdits(bytes, c.edits);
    }
    return { bytes, version };
  }

  #mapMain(changes: readonly FileChange[]): void {
    const m = this.#main;
    if (!m) return;
    for (const c of changes) {
      if (c.file !== this.#mainFile || c.version <= m.version) continue;
      m.version = c.version;
      m.paper = c.deleted ? new Uint8Array(0) : c.edits ? applyEdits(m.paper, c.edits) : c.text!.slice();
    }
  }

  /** The text typeset in the range: the candidate's, or the paper's when it has none. */
  #body(): Uint8Array {
    const l = this.#link!;
    return this.#candidate.bytes ?? l.paper.subarray(l.from, l.to);
  }

  /** Something to typeset: a candidate, or the paper's text for a kind that typesets it first. */
  #runnable(): boolean {
    return this.#candidate.bytes !== null || this.#kind.paperFirst === true;
  }

  /** The session's copy of a file it changes (the main file, the range's, the window's others), or null for another. */
  #copyText(file: string): Uint8Array | null {
    const l = this.#link!;
    const data = file !== l.file && file !== this.#mainFile ? this.#overlay.get(file) : undefined;
    if (data) return data;
    let bytes: Uint8Array;
    if (file === l.file) bytes = concat(l.paper.subarray(0, l.from), this.#kind.mark(this.#body(), this.#candidate.extra, l), l.paper.subarray(l.to));
    else if (file === this.#mainFile && this.#main) bytes = this.#main.paper;
    else return null;
    return file === this.#mainFile ? this.#kind.main(bytes, this.#body(), this.#candidate.extra) : bytes;
  }

  /** The session's copies made again and put into the instance as edits; what they invalidate. */
  #remark(): { journalIndex: number } | null {
    const h = this.#host!;
    const changes: FileChange[] = [];
    for (const file of new Set([this.#mainFile, this.#link!.file, ...this.#overlay.keys()])) {
      const next = this.#copyText(file);
      const old = this.#copies.get(file);
      if (!next) continue;
      if (!old) {
        // a file the window has just begun to edit: the session's own copy from now on, past the version the instance has
        const version = (h.vfs.project.versions.get(file) ?? 0) + 1;
        this.#copies.set(file, { bytes: next, version });
        changes.push({ file, version, text: next });
        continue;
      }
      const e = textEdit(old.bytes, next);
      if (!e) continue;
      this.#copies.set(file, { bytes: next, version: old.version + 1 });
      changes.push({ file, version: old.version + 1, edits: [e] });
    }
    return changes.length > 0 ? h.apply(changes) : null;
  }

  // ------------------------------------------------------------------ the world

  #take(e: DerivedEvent): void {
    const h = this.#host;
    if (!h) return;
    const lineCp = this.#lineCp;
    const invs: Array<{ journalIndex: number } | null> = [];
    if (e.kind === 'files') {
      const others = e.changes.filter((c) => !this.#copies.has(c.file) && c.version > (h.vfs.project.versions.get(c.file) ?? 0));
      if (others.length > 0) invs.push(h.apply(others));
      if (this.#link && !this.#link.gone && e.changes.some((c) => this.#copies.has(c.file))) invs.push(this.#remark());
    } else if (e.kind === 'outside') {
      const changed = h.vfs.outsideDiffers(e.paths);
      if (changed.length > 0) invs.push(h.outsideChanged(changed));
    } else if (e.kind === 'settled') {
      invs.push(this.#newGeneration());
    }
    const found = invs.filter((x) => x !== null);
    if (found.length === 0) return;
    const inv = Math.min(...found.map((x) => x.journalIndex));
    // what the kind read on for (a beamer frame's slide count) may be lost: then its result is made again
    const lost = this.#kind.invalidated?.(inv) ?? false;
    this.#invalidate({ journalIndex: inv });
    // what the run read after the region's pages changed: the region stands
    if (this.#atRegion && inv >= this.#regionJournal && !lost) return;
    // a change before the region waits for a pause (or the window's being looked at); in it, at once
    const before = (lineCp !== null && inv < lineCp.journalIndex) || (lost && inv >= this.#regionJournal);
    if (this.#link && !this.#link.gone && this.#runnable()) {
      this.#wanted ??= { id: this.#candidate.id, asked: performance.now() };
      this.#dueAt = before ? this.#parent.clock.now() + (this.#o.pauseMs ?? 600) : 0;
    }
  }

  #newGeneration(): { journalIndex: number } | null {
    const g = this.#parent.host?.vfs.generation;
    const h = this.#host;
    if (!g || !h || g === this.#gen) return null;
    this.#gen = g;
    return h.vfs.promote(g);
  }

  #invalidate(inv: { journalIndex: number } | null): void {
    if (!inv) return;
    const j = inv.journalIndex;
    this.#invalidAt = this.#invalidAt === null ? j : Math.min(this.#invalidAt, j);
    const keep = this.#cps.filter((c) => c.journalIndex <= j);
    const drop = this.#cps.filter((c) => c.journalIndex > j);
    if (drop.length === 0) return;
    this.#host?.release(drop);
    this.#cps = keep;
    if (this.#lineCp && !keep.includes(this.#lineCp)) this.#lineCp = null;
  }

  // ------------------------------------------------------------------ the step

  async step(): Promise<StepResult> {
    if (this.#disposed || this.#phase === 'failed' || this.#phase === 'closed') return { busy: false };
    const poll = (): StepResult => ({ busy: false, wakeAt: this.#parent.clock.now() + (this.#o.pollMs ?? 50) });
    if (this.#world && this.#parent.host !== this.#world.host) this.#dropHost();
    if (!this.#host) {
      const w = this.#parent.derivedWorld();
      if (!w) return this.#parent.disposed ? (this.#fail("the paper's session has closed"), { busy: false }) : poll();
      if (this.#want && !this.#resolve(w)) return { busy: false };
      if (!this.#link || !this.#runnable()) return { busy: false };
      // a change typed just before: the paper's session typesets it in a moment, and then serves
      if (this.#o.fork !== false && !this.#kind.forkRefusal?.() && parentRefusal(this.#parent) === NOT_AT_REST) {
        const now = this.#parent.clock.now();
        this.#restWait ??= now;
        if (now < this.#restWait + (this.#o.forkWaitMs ?? 300)) return poll();
      }
      this.#restWait = null;
      await this.#open(w);
      return { busy: true };
    }
    if (this.#want) {
      const w = this.#parent.derivedWorld();
      if (!w) return poll();
      const before = this.#link?.file;
      if (!this.#resolve(w)) return { busy: false };
      if (this.#link!.file !== before) {
        this.#dropHost();
        return { busy: true };
      }
      if (this.#lineCp) {
        this.#host.release([this.#lineCp]);
        this.#cps = this.#cps.filter((c) => c !== this.#lineCp);
        this.#lineCp = null;
      }
      this.#invalidate(this.#remark());
      this.#atRegion = false;
      return { busy: true };
    }
    if (this.#run) return this.#slice();
    const want = this.#wanted;
    if (!want || !this.#link || this.#link.gone || !this.#runnable()) return { busy: false };
    // a new region's place, no candidate yet: nothing to typeset
    if (this.#link.from === this.#link.to && this.#candidate.bytes === null) {
      this.#wanted = null;
      return { busy: false };
    }
    const now = this.#parent.clock.now();
    if (this.#dueAt > now && !this.#visible) return { busy: false, wakeAt: this.#dueAt };
    this.#invalidate(this.#newGeneration());
    this.#wanted = null;
    const h = this.#host;
    // nothing the region's run read has changed: the last result stands, for this id
    const again = this.#atRegion && (this.#invalidAt === null || this.#invalidAt >= this.#regionJournal) && this.#last ? this.#kind.again(this.#last, want.id, performance.now() - want.asked) : null;
    if (again) {
      this.#last = again;
      this.#emit(again);
      return { busy: false };
    }
    this.#epoch++;
    h.objects.epoch = this.#epoch;
    let from: RunFrom = 'none';
    let restore = 0;
    if (h.status !== 'ready' || this.#atRegion || (this.#invalidAt !== null && this.#invalidAt < h.journalLength)) {
      const cp = this.#cps.at(-1);
      if (!cp) {
        this.#dropHost();
        this.#wanted = want;
        return { busy: true };
      }
      restore = h.restore(cp);
      from = fromKind(cp.kind);
      this.#sinceCp = 0;
    } else if (this.#forked) {
      restore = this.#forked.ms;
      from = fromKind(this.#forked.kind);
    }
    this.#forked = null;
    this.#invalidAt = null;
    this.#atRegion = false;
    this.#first = null;
    this.#tail = false;
    this.#run = { asked: want.asked, id: want.id, from, restore, t0: performance.now() };
    this.#status('typesetting');
    return { busy: true };
  }

  #resolve(w: DerivedWorld): boolean {
    const m = this.#want!;
    this.#want = null;
    const { bytes, version } = RegionSession.#paperText(w, m.file);
    const refuse = (why: string) => {
      this.#link = { file: m.file, version: version ?? 0, paper: bytes ?? new Uint8Array(0), from: 0, to: 0, gone: true };
      this.#emit(this.#kind.link('gone', this.#link));
      this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'warning', kind: 'internal', message: `${this.#kind.noun} session: ${why}` }] });
      return false;
    };
    if (!bytes) return refuse(`${m.file} is not in the project`);
    if (version !== undefined && version !== m.version) return refuse(`${m.file} is at version ${version}, not ${m.version}: open the ${this.#kind.noun} again`);
    const r = m.at !== undefined ? (this.#kind.around?.(bytes, m.at) ?? null) : { from: m.from ?? 0, to: m.to ?? 0 };
    if (!r) return refuse(`no ${this.#kind.envNoun ?? this.#kind.noun} around offset ${m.at} of ${m.file}`);
    // from = to: a new region's place, for a kind that finds the region in what fills it
    if (r.to > bytes.length || r.from > r.to || (r.from === r.to && !this.#kind.placeIn)) return refuse(`the range is outside ${m.file}`);
    // a paper with no edit in the main window is its file as read (version 0): its first edit, version 1, is taken
    this.#link = { file: m.file, version: version ?? 0, paper: bytes, from: r.from, to: r.to, gone: false };
    this.#emit(this.#kind.link('open', this.#link));
    if (this.#kind.paperFirst) {
      // the paper's text until the client sends a candidate for this range (ids go on increasing)
      this.#candidate = { id: this.#candidate.id, bytes: null, extra: null };
      this.#wanted = { id: 0, asked: performance.now() };
    }
    this.#dueAt = 0;
    return true;
  }

  async #open(w: DerivedWorld): Promise<void> {
    if (!this.#kind.formats.has(w.format)) {
      this.#fail(`${this.#kind.formatWords} (this paper: ${w.format})`);
      return;
    }
    const unready = this.#kind.unready?.() ?? null;
    if (unready) {
      this.#fail(unready);
      return;
    }
    if (!w.preview) {
      this.#fail(`the ${this.#kind.noun} session needs the engine in preview mode`);
      return;
    }
    this.#phase = 'booting';
    this.#status('booting');
    const t0 = performance.now();
    let h = this.#newHost(w);
    let why = this.#o.fork === false ? 'turned off' : (this.#kind.forkRefusal?.() ?? forkRefusal(this.#parent, h));
    if (why === null) {
      // the instance first; then the paper's state is read and its checkpoint copied in with nothing awaited
      await h.renew();
      if (this.#disposed || this.#host !== h) return;
      const now = this.#parent.derivedWorld();
      if (!now || now.host !== w.host) {
        this.#dropHost();
        return;
      }
      w = now;
      this.#world = w;
      this.#gen = w.generation;
      this.#queued = [];
      const own = this.#ownFiles(w);
      const r = forkFrom(this.#parent, h, this.#bufferFiles(w).filter((c) => !this.#copies.has(c.file)), own);
      if ('cp' in r) {
        this.#opening = r.opening;
        this.#forked = { kind: r.cp.kind, ms: r.opening.ms ?? 0 };
        this.#preamblePassed = r.preamblePassed;
        this.#log(`${this.#kind.noun} session: opened from the paper's ${r.cp.kind} checkpoint (engine clock ${r.opening.clock}) in ${(r.opening.ms ?? 0).toFixed(1)} ms; its state ${r.opening.bytes} bytes; the ${this.#kind.noun}'s files first differ at ${r.opening.cause ?? 'nothing read'}`);
        this.#ready(r.cp, t0);
        return;
      }
      why = r.why;
      h.dispose();
      h = this.#newHost(w);
    }
    this.#opening = { from: 'boot', why };
    this.#log(`${this.#kind.noun} session: booted, not opened from the paper's checkpoint: ${why}`);
    h.apply([...new Map([...this.#bufferFiles(w), ...this.#ownFiles(w)].map((c) => [c.file, c])).values()]);
    await h.boot();
    if (this.#disposed || this.#host !== h) return;
    if (h.status !== 'ready') {
      this.#fail(`the engine did not start: ${h.diagnostics.at(-1)?.message ?? h.stopReason ?? 'no reason given'}`);
      return;
    }
    this.#ready(h.take('boot'), t0);
  }

  #newHost(w: DerivedWorld): EngineHost {
    this.#world = w;
    this.#gen = w.generation;
    const h = new EngineHost({
      project: w.project,
      ...(w.outside ? { outside: w.outside } : {}),
      ...(w.outsideName ? { outsideName: w.outsideName } : {}),
      main: w.main,
      jobname: w.jobname,
      now: w.now,
      tree: w.tree,
      format: w.format,
      preview: true,
      generation: w.generation,
      tools: [],
      ...(w.cache ? { cache: w.cache } : {}),
      store: new PagedCheckpointStore({ zeroExcess: true, compressor: 'off', maxColdRun: Infinity }),
      engine: w.engine,
      engineDir: w.engineDir,
      clock: w.clock,
      system: (command) => this.#system?.(command) ?? -1,
    });
    this.#host = h;
    this.#system = w.system?.(h.vfs) ?? null;
    return h;
  }

  #bufferFiles(w: DerivedWorld): FileChange[] {
    const files = new Map<string, FileChange>();
    for (const c of w.buffers) {
      const prev = files.get(c.file);
      if (c.edits) {
        const base = prev && !prev.deleted ? prev.text! : w.project.read(c.file);
        if (base) files.set(c.file, { file: c.file, version: c.version, text: applyEdits(base, c.edits) });
      } else files.set(c.file, c);
    }
    return [...files.values()];
  }

  #ownFiles(w: DerivedWorld): FileChange[] {
    this.#mainFile = w.main;
    if (w.main !== this.#link!.file) {
      const m = RegionSession.#paperText(w, w.main);
      this.#main = { version: m.version ?? 0, paper: m.bytes ?? new Uint8Array(0) };
    } else this.#main = null;
    this.#copies.clear();
    const out: FileChange[] = [];
    for (const file of new Set([w.main, this.#link!.file, ...this.#overlay.keys()])) {
      const bytes = this.#copyText(file)!;
      this.#copies.set(file, { bytes, version: 1 });
      out.push({ file, version: 1, text: bytes });
    }
    out.push(...this.#kind.files());
    return out;
  }

  #ready(cp: HostCheckpoint, t0: number): void {
    this.#cps = [cp];
    this.#lineCp = null;
    this.#invalidAt = null;
    this.#atRegion = false;
    this.#phase = 'ready';
    this.#invalidate(this.#remark());
    const queued = this.#queued.splice(0);
    for (const e of queued) this.#take(e);
    if (this.#runnable()) {
      this.#wanted ??= { id: this.#candidate.id, asked: t0 };
      this.#wanted.asked = Math.min(this.#wanted.asked, t0);
    }
    this.#dueAt = 0;
  }

  #target(): { path: string; line: number } | undefined {
    if (this.#lineCp) return undefined;
    const l = this.#link!;
    const region = { path: `/p/${l.file}`, line: lineAt(l.paper, l.from) };
    const pre = this.#world?.preamble;
    if (pre && !this.#skipPreamble && !this.#preamblePassed && !this.#cps.some((c) => c.kind === 'preamble')) {
      if (pre.path === region.path && region.line <= pre.line) this.#skipPreamble = true;
      else return pre;
    }
    return region;
  }

  #slice(): StepResult | Promise<StepResult> {
    const h = this.#host!;
    const run = this.#run!;
    if (this.#invalidAt !== null && this.#invalidAt < h.journalLength) {
      this.#run = null;
      // reading on for the kind only: the result is sent, nothing is wanted for it
      if (this.#tail) this.#tail = false;
      else this.#wanted = { id: Math.max(run.id, this.#candidate.id), asked: run.asked };
      this.#dueAt = 0;
      return { busy: true };
    }
    if (this.#tail) return this.#tailSlice();
    const target = this.#target();
    h.watch = target !== undefined;
    const before = h.pages.length;
    const r = h.slice(this.#o.slice ?? 4096, target);
    if (h.cacheInvalidation !== null) {
      const j = h.cacheInvalidation;
      h.clearCacheInvalidation();
      this.#invalidate({ journalIndex: j });
      return { busy: true };
    }
    this.#sinceCp += r.ms;
    if (r.line && target && h.status === 'ready') {
      const kind: CheckpointKind = target === this.#world?.preamble ? 'preamble' : 'line';
      const cp = h.take(kind);
      this.#cps.push(cp);
      this.#sinceCp = 0;
      if (kind === 'line') this.#lineCp = cp;
    }
    const mark = this.#kind.marker(h);
    const floor = this.#lineCp?.pages ?? 0;
    if (mark?.kind === 'end') return this.#deliver([]);
    if ((mark?.kind === 'page' || mark?.kind === 'pages') && this.#first === null) {
      // the macros' count when they know it (pages shipped by LaTeX's \shipout: every one so far)
      this.#first = mark.shipped !== null && mark.shipped >= floor && mark.shipped <= h.pages.length ? mark.shipped : Math.max(before, floor);
    }
    if (mark?.kind === 'page' && this.#first !== null && h.pages.length > Math.max(this.#first, floor)) {
      // the region came before the checkpoint that should precede it (it is in the preamble): next time, none is looked for there
      if (!this.#lineCp) this.#skipPreamble = true;
      return this.#deliver([Math.max(this.#first, floor)]);
    }
    if (mark?.kind === 'done' && this.#first !== null) {
      const pages: number[] = [];
      const end = mark.shipped !== null && mark.shipped > this.#first && mark.shipped <= h.pages.length ? mark.shipped : h.pages.length;
      for (let i = this.#first; i < end; i++) pages.push(i);
      return this.#deliver(pages);
    }
    if (r.page && !this.#lineCp && h.status === 'ready' && this.#sinceCp >= this.#pageSpacing) {
      this.#cps.push(h.take('page'));
      this.#sinceCp = 0;
      this.#thinPages();
    }
    if (h.status !== 'ready') return this.#deliver([]);
    return { busy: true };
  }

  /** One slice past the region's pages, for the kind (`RegionKind.readOn`); then its message, for the result already sent. */
  #tailSlice(): StepResult {
    const h = this.#host!;
    if (h.status === 'ready') h.slice(this.#o.slice ?? 4096);
    const r = this.#kind.readOn?.(h, this.#last) ?? {};
    if (r === 'more' && h.status === 'ready') return { busy: true };
    this.#tail = false;
    this.#run = null;
    if (r !== 'more') {
      if (r.last) this.#last = r.last;
      if (r.emit) this.#emit(r.emit);
    }
    return { busy: this.#wanted !== null };
  }

  /** Over the page checkpoints' allowance: every other one goes, and the spacing doubles. */
  #thinPages(): void {
    const pages = this.#cps.filter((c) => c.kind === 'page');
    if (pages.length <= PAGE_CHECKPOINTS) return;
    const drop = pages.filter((_, i) => i % 2 === 0);
    this.#host!.release(drop);
    this.#cps = this.#cps.filter((c) => !drop.includes(c));
    this.#pageSpacing *= 2;
  }

  /** The run has the region's pages (engine indices; none: it ended without them): the pages, then the result. */
  #deliver(indices: number[]): StepResult | Promise<StepResult> {
    const h = this.#host!;
    const run = this.#run!;
    this.#run = null;
    this.#atRegion = indices.length > 0;
    this.#regionJournal = indices.length > 0 ? h.pages[indices.at(-1)!]!.journalIndex : 0;
    const diagnostics = this.#diagnostics();
    const error = diagnostics.some((d) => d.at === 'region' && d.severity === 'error');
    const outcome: RegionRun<X>['outcome'] = indices.length === 0 ? 'missing' : error ? 'error' : 'ok';
    const epoch = this.#epoch;
    const versions = { [this.#link!.file]: this.#link!.version };
    if (outcome === 'ok' && h.output === 'dvi') {
      return (async () => {
        const boxes: Array<[number, number, number, number]> = [];
        for (let i = 0; i < indices.length; i++) {
          const made = await this.#dviPage(indices[i]!);
          if (!made) diagnostics.push({ severity: 'error', kind: 'tool', message: `the ${this.#kind.noun}'s page could not be made from its DVI (the paper's session has no converter yet, or the DVI was not read)`, at: 'region' });
          else if (made.diagnostics.length > 0) diagnostics.push(...made.diagnostics.map((d): PlacedDiagnostic => ({ severity: d.severity, kind: 'tool', message: `${d.source}: ${d.message}`, at: 'region' })));
          if (!made || made.failed) {
            if (this.#shown > 0) this.#emit({ type: 'invalidated', epoch, from: 0 });
            return this.#result(run, 'error', [], [], diagnostics);
          }
          const bytes = made.pdf.slice();
          this.#emit({ type: 'page', index: i, epoch, label: h.pages[indices[i]!]!.label, box: made.box, output: { kind: 'pdf-file', bytes, pageInFile: 0 }, versions }, [bytes.buffer as ArrayBuffer]);
          boxes.push(made.box);
        }
        this.#pagesShown(indices.length, epoch);
        return this.#result(run, outcome, indices, boxes, diagnostics);
      })();
    }
    const boxes: Array<[number, number, number, number]> = [];
    if (outcome === 'ok') {
      indices.forEach((index, i) => {
        const m = h.objects.pageMessage(index, versions);
        m.index = i;
        m.epoch = epoch;
        boxes.push(m.box);
        const out = m.output as PdfObjectsOutput;
        const fresh = out.needs.map((n) => h.objects.object(n)).filter((x) => x !== undefined && !sameBytes(this.#given.get(x.num), x.bytes)) as Array<{ num: number; bytes: Uint8Array }>;
        for (const x of fresh) this.#given.set(x.num, x.bytes);
        if (fresh.length > 0) this.#emit({ type: 'resources', epoch, objects: fresh }, fresh.map((x) => x.bytes.buffer as ArrayBuffer));
        this.#emit(m, out.own.map((o) => o.bytes.buffer as ArrayBuffer));
      });
      this.#pagesShown(indices.length, epoch);
    } else if (this.#shown > 0) this.#emit({ type: 'invalidated', epoch, from: 0 });
    return this.#result(run, outcome, outcome === 'ok' ? indices : [], boxes, diagnostics);
  }

  /** `n` pages sent: fewer than the client held, the rest go. */
  #pagesShown(n: number, epoch: number): void {
    if (n < this.#shown) this.#emit({ type: 'invalidated', epoch, from: n, total: n });
    this.#shown = n;
  }

  #result(run: Run, outcome: RegionRun<X>['outcome'], pages: number[], boxes: Array<[number, number, number, number]>, diagnostics: PlacedDiagnostic[]): StepResult {
    const t = performance.now();
    const { message, transfer, readOn } = this.#kind.result({
      id: run.id,
      epoch: this.#epoch,
      outcome,
      pages,
      boxes,
      diagnostics,
      ms: { total: t - run.asked, restore: run.restore, run: t - run.t0, from: run.from },
      extra: this.#candidate.extra,
      body: this.#body(),
      host: this.#host!,
      format: this.#world?.format ?? '',
      file: this.#link!.file,
      line: lineOf(this.#link!.paper, this.#link!.from),
    });
    this.#last = message;
    // the buffers are transferred: what the session still needs of them is read already
    this.#emit(message, transfer);
    this.#status('settled');
    // reading on past the region's pages, for the kind (the engine stands just after them)
    if (readOn && this.#host?.status === 'ready' && this.#atRegion) {
      this.#tail = true;
      this.#run = run;
      return { busy: true };
    }
    // a candidate that came during the run: its kick was taken as seen by this step, so say there is more
    return { busy: this.#wanted !== null };
  }

  async #dviPage(index: number): Promise<import('../conductor/dvi-delivery.ts').MadePage | null> {
    const h = this.#host!;
    const converter = this.#parent.converter;
    if (!converter) return null;
    let dvi: Uint8Array;
    try {
      dvi = this.#dviFeed.pageDvi(h.pages, index);
    } catch {
      this.#dviFeed = new DviFeed();
      return null;
    }
    return madePage({ converter, cache: this.#made, dvi, page: index + 1, files: h.vfs.view(), jobName: h.jobname });
  }

  #diagnostics(): PlacedDiagnostic[] {
    const h = this.#host!;
    const l = this.#link!;
    const since = this.#lineCp?.clock ?? 0;
    const start = lineAt(l.paper, l.from);
    const end = start + lineAt(this.#body(), Infinity) - 1;
    const versionOf = (f: string) => (f === l.file ? l.version : f === this.#mainFile && this.#main ? this.#main.version : h.vfs.project.versions.get(f));
    const byKind = this.#kind.placed?.(start, end, this.#copies.get(l.file)?.bytes, l, h.jobname) ?? ((x: Diagnostic) => x);
    return h.diagnostics.map((d): PlacedDiagnostic => {
      const named = diagnosticOf(d, versionOf, undefined, h.options.outsideName);
      const x: Diagnostic = d.clock < since ? named : byKind(named);
      if (d.clock < since) return { ...x, at: 'paper' };
      if (x.file === l.file && x.line !== undefined && x.line >= start && x.line <= end) {
        const { file: _f, version: _v, ...rest } = x;
        return { ...rest, at: 'region', line: x.line - start + 1, ...(x.lineTo !== undefined ? { lineTo: Math.min(x.lineTo, end) - start + 1 } : {}) };
      }
      return { ...x, at: 'region' };
    });
  }

  // ------------------------------------------------------------------ the end

  #dropHost(): void {
    const h = this.#host;
    this.#host = null;
    this.#world = null;
    this.#system = null;
    this.#cps = [];
    this.#lineCp = null;
    this.#run = null;
    this.#tail = false;
    this.#kind.reset?.();
    this.#dviFeed = new DviFeed();
    this.#copies.clear();
    this.#atRegion = false;
    this.#queued = [];
    this.#preamblePassed = false;
    this.#forked = null;
    if (this.#phase === 'ready' || this.#phase === 'booting') this.#phase = 'waiting';
    if (this.#link && !this.#link.gone && this.#runnable()) this.#wanted ??= { id: this.#candidate.id, asked: performance.now() };
    if (h) {
      h.store.releaseMany(h.store.ids());
      h.dispose();
    }
  }

  memory(): SessionMemory {
    const h = this.#host;
    if (!h) return { engine: 0, checkpoints: 0 };
    const s = h.store.stats();
    return { engine: h.engine?.memory.buffer.byteLength ?? 0, checkpoints: s.bytesReserved + s.bytesCold };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#unfollow?.();
    this.#unfollow = null;
    this.#actor?.dispose();
    this.#dropHost();
    this.#given.clear();
    this.#phase = 'closed';
    this.#disposed = true;
  }
}

function fromKind(k: CheckpointKind): RunFrom {
  return k === 'boot' || k === 'preamble' || k === 'page' || k === 'line' ? k : k === 'edit' ? 'line' : 'page';
}

/** The 1-based line of byte `at` of a text. */
export function lineOf(b: Uint8Array, at: number): number {
  let n = 1;
  const end = Math.min(at, b.length);
  for (let i = 0; i < end; i++) if (b[i] === 10) n++;
  return n;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
