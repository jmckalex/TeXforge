/**
 * The conductor (docs/07): from a change to pages. It owns no data structure of its own: it asks
 * the journal what is valid, the checkpoint store for a state, the engine host for slices, and
 * decides. Its decisions affect only speed; a page is produced by the engine from a valid
 * checkpoint or not at all.
 *
 * One engine instance (docs/07 §5: two arrive with M12). Each call of `step()` does one bounded
 * thing: boot, apply the pending changes (and restore), decide a finished run (the rerun loop),
 * prepare the hot zone, or run one slice. The actor calls it between messages.
 *
 * Checkpoints, all on the current timeline and in its order:
 *   boot       after the format is loaded;
 *   preamble   at the line boundary before `\begin{document}` (found with `watch`), in the main
 *              file or in the project file it `\input`s that holds it, or failing that the
 *              edit-point checkpoint the first rerun pass takes before the `.aux` read;
 *   page       at the quiescent point after a shipout, once 50 ms of engine time have passed
 *              since the last checkpoint (doubled after a giant delta), docs/06 §3;
 *   time       at a quiescent point inside a page that takes long, once 100 ms of engine time have
 *              passed since the last checkpoint, within a memory budget (docs/06 §3);
 *   edit       at the quiescent point just before the journal entry a change invalidated, when
 *              the replay to it from the restored checkpoint is long: the next keystroke at the
 *              same place starts there (for an `\input` file, just before LaTeX's size probe);
 *   line       the hot zone of docs/07 §3, prepared when the cursor comes to rest (hotzone.ts),
 *              or at once when it jumps.
 * A finished run goes to the rerun loop at once (so a run that needs no pass is `settled` a few
 * milliseconds after its keystroke), but a pass it asks for starts only after PASS_DELAY_MS without
 * a change. A run that has resynchronised with the last finished one, and whose pass is certain,
 * does not go on to its end: the pass starts at once from a predicted generation (#speculate,
 * speculate.ts). A rerun pass keeps the timeline it made way for, with its later checkpoints, until
 * it reaches the end; a change while it waits or runs brings that timeline back and is served from
 * it (docs/05 §6), finished or, after a speculation, unfinished and running on.
 *
 * Every entry of the journal carries the engine clock at which it was made, and a checkpoint at
 * the quiescent point with that clock precedes the entry: so a checkpoint "just before" any entry
 * is a stop at an exact clock, with no need for `watch` (which finds line boundaries only where the
 * engine returns to its main loop between lines).
 */
import type { CheckpointId, Destinations, Diagnostic, FileChange, FileId, Page, Phase, SessionMessage, View } from '@texforge/protocol';
import type { RerunDecision, ToolReport } from '../generation/rerun.ts';
import type { Destination } from '../objects/store.ts';
import { outsideMessage } from '../vfs/outside.ts';
import type { CheckpointKind, DiagRecord, EngineHost, HostCheckpoint, HostTimeline, PageRecord } from '../host/engine-host.ts';
import { InjectFailed } from '../host/engine-host.ts';
import { withLines, writtenCandidates } from '../host/aux-state.ts';
import type { AuxLine } from '../host/aux-state.ts';
import type { Generation } from '../generation/generation.ts';
import { classify, linesOf, predictBibcites } from '../generation/aux-lines.ts';
import { normalizePath } from '../sync/synctex.ts';
import type { SyncPage } from '../sync/synctex.ts';
import { pageDigest, syncDigest } from './digest.ts';
import { readPast, wantedForCursor } from './hotzone.ts';
import { makeReference, noteChanges, predict } from './speculate.ts';
import type { PageNote, Reference } from './speculate.ts';
import type { KeystrokeTiming } from './timings.ts';

/**
 * A rerun pass starts only when no change has arrived for this long (docs/05 §6): a pass does not
 * start inside a word being typed, and a change abandons it. It was 1000 until 0.1.0-beta.5; the
 * owner asked for references to settle sooner. A key that abandons a pass costs one restore more
 * (measured: 20 to 30 ms for that key, on a 63-page paper and a 300-page book), so the wait only
 * has to outlast the gaps between the keys of a word. Where the rest of the document takes longer
 * to typeset than this, the wait costs nothing: the pass starts at the run's end.
 */
export const PASS_DELAY_MS = 300;
/**
 * A pass is started before the run's end (#speculate) only if the rest of the run would take at
 * least this long, by the engine time the last finished run took from the same page to its end.
 */
export const SPECULATE_MIN_MS = 150;
/** The keys of a `\citation{a,b}` line (none for another line). */
function citationKeys(line: string): string[] {
  const m = /^\\citation\{([^{}]*)\}$/.exec(line);
  return m ? m[1]!.split(',').map((k) => k.trim()).filter((k) => k !== '') : [];
}
const citationCache = new WeakMap<Generation, Set<string>>();

/**
 * A line the run has just written for a label or citation it used (the page being edited) is taken
 * into the generation at once when going back to before its first use costs at most this much
 * engine time (docs/05 §6 "The page being edited"); at most FIX_MAX times a run.
 */
export const FIX_MAX_MS = 150;
const FIX_MAX = 2;
/** A cursor this far (bytes) from where the last change left the text has jumped (docs/07 §3). */
const JUMP_BYTES = 256;
/** Engine time between checkpoints inside a page that takes long to typeset (docs/06 §3). */
export const TIME_SPACING_MS = 100;
/** What those checkpoints may hold (their pages changed at the take) before the sparsest go. */
export const TIME_BUDGET_BYTES = 128 * 1024 * 1024;

/** How the client names the rerun loop's tools in `Status.detail`. */
const TOOL_NAMES: Record<string, string> = { bibtex: 'BibTeX', biber: 'biber', makeindex: 'makeindex' };

export interface ConductorOptions {
  host: EngineHost;
  emit: (m: SessionMessage, transfer?: ArrayBuffer[]) => void;
  /** Engine time between page checkpoints (docs/06 §3). Default 50 ms. */
  pageSpacingMs?: number;
  /** An edit-point checkpoint is taken when the replay to the invalidated entry exceeds this. Default 4 ms. */
  editPointMs?: number;
  /** The 50 ms rule (docs/07 §4). */
  holdMs?: number;
  /** A held change is applied anyway after this long (a target that never ships). Default 1,000 ms. */
  holdLimitMs?: number;
  /** No keystroke for this long and the cursor's checkpoints are prepared (docs/07 §6). Default 120 ms. */
  restMs?: number;
  /** Slice length aimed at (docs/07 §8). Default 2 ms; around a target, 1 ms. */
  sliceMs?: number;
  targetSliceMs?: number;
  /** Prepare the hot zone when the cursor rests. Default true. */
  prepare?: boolean;
  /** Take edit-point checkpoints. Default true. */
  editPoints?: boolean;
  /** Find the preamble checkpoint with `watch`. Default true. */
  watchPreamble?: boolean;
  /** Keep this many keystroke timings. Default 10,000. */
  keepTimings?: number;
  /** A rerun pass starts only after this long without a change. Default PASS_DELAY_MS. */
  passDelayMs?: number;
  /** Engine time between checkpoints inside a long page. Default TIME_SPACING_MS. */
  timeSpacingMs?: number;
  /** Memory budget of those checkpoints. Default TIME_BUDGET_BYTES. */
  timeBudgetBytes?: number;
  /**
   * Start a rerun pass that is certain before the run's end, from a predicted generation, once the
   * run has resynchronised with the last finished one (#speculate). Default true.
   */
  speculate?: boolean;
  /**
   * Labels and citations without a pass from page 1, with an engine that has the hooks (patches
   * 0018, 0019; docs/05 §6 "Injectable lines"): a checkpoint made under an older `.aux` is brought
   * up to date when restored, a pass starts before the first use of a changed name, and the page
   * being edited gets its new reference or citation at once. Default true; false runs as before.
   */
  auxInject?: boolean;
  /**
   * Citations at once (needs auxInject): when the run has written a `\citation` the generation
   * does not have and has not yet looked at the `.bbl`, BibTeX runs then, on the `.aux` predicted
   * from what was written so far and the last finished run's tail; its `.bbl` is taken into the
   * generation, and the new entry's `\bibcite` line, predicted from it, makes the page being
   * edited right as a label's does (docs/05 §6 "Citations"). Default true.
   */
  auxCite?: boolean;
  /** The engine's room for name uses between two takes (patch 0019's default when absent; tests make it small). */
  auxUseCapacity?: number;
  /** Told of every page sent, with its SyncTeX records (preview mode), for forward and inverse search. */
  delivered?: (p: { index: number; epoch: number; versions: Record<FileId, number>; sync: SyncPage | null }) => void;
  /**
   * The epoch the client has seen last, when this conductor takes over from another (the session
   * started again): epochs go on from it, so that the client's ordering rules (docs/03 §4) hold.
   * Default 0.
   */
  epoch?: number;
}

interface Target {
  kind: 'keystroke' | 'pass' | 'open';
  /** Ship at least this page index, or null when the cursor decides. */
  page: number | null;
  cursor: { key: string; offset: number } | null;
  reached: boolean;
  shipped: boolean;
  scanFrom: number;
  timing: KeystrokeTiming | null;
  heldSince: number | null;
}

interface Stop {
  clock: number;
  index: number;
  kind: CheckpointKind;
}

/**
 * The timeline a rerun pass made way for (docs/05 §6): kept, with its checkpoints, until the pass
 * reaches its end (its generation is adopted) or a change abandons it (this one comes back). Its
 * run is finished, or, when the pass was speculative, unfinished: the engine runs on from it.
 */
interface KeptTimeline {
  host: HostTimeline;
  /** Checkpoints after the one the pass started from: only this timeline can use them. */
  exclusive: HostCheckpoint[];
  /** The pass has rolled back (exclusive is filled). */
  started: boolean;
  /** Checkpoints taken on the pass's timeline. */
  readonly taken: Set<HostCheckpoint>;
  /** Pages the pass sent (Page messages), and where its epoch began. */
  readonly sent: Set<number>;
  from: number;
  /** The conductor's own state for this timeline. */
  readonly deliveredUpTo: number;
  readonly highWater: number;
  readonly highWaterEnded: boolean;
  readonly storeSeen: number;
  readonly spacing: number;
  readonly toolDiags: Map<string, Diagnostic[]>;
}

/**
 * A rerun pass the run's end asked for, waiting for PASS_DELAY_MS without a change (docs/05 §6).
 * Until it starts, the timeline before the decision stays in force (the generation, the tools'
 * outputs: what the client's pages were made with); the one after it is kept for the start.
 */
interface WaitingPass {
  before: HostTimeline;
  after: HostTimeline;
  decision: Extract<RerunDecision, { kind: 'rerun' }>;
}

/** After an abandoned pass: pages the client may hold in the pass's version (#redeliver). */
interface Redeliver {
  from: number;
  sent: Set<number>;
  /** Shared objects whose kept version differs from the one given out last. */
  differs: Set<number>;
}

export interface StepResult {
  /** More work is ready: call again soon. */
  busy: boolean;
  /** Idle; call again at this clock time even if no message arrives. */
  wakeAt?: number;
}

/** Open a project: when it started, when the engine was booted, when the first page shipped. */
export interface OpenTiming {
  started: number;
  booted?: number;
  firstPage?: number;
  settled?: number;
}

const COUNTDOWN_MIN = 64;
const COUNTDOWN_MAX = 65536;
const KIND_RANK: Record<CheckpointKind, number> = { boot: 5, preamble: 4, page: 3, time: 2, edit: 1, line: 0 };

/**
 * The file a "not found" error names: LaTeX's `File `x.sty' not found.` (\@missingfileerror) and
 * TeX's `I can't find file `x'.`, or null. Until the engine's missing-file hook exists (patch 0012,
 * docs/04 §8) this is how a missing package is reported.
 */
export function missingFileOf(message: string): string | null {
  const m = /^(?:LaTeX Error: )?File `([^']+)' not found\.?/.exec(message) ?? /^I can't find file `([^']+)'\.?/.exec(message);
  return m ? m[1]! : null;
}

export function diagnosticOf(d: DiagRecord, versionOf: (f: string) => number | undefined): Diagnostic {
  if (d.kind === 'outside') return { severity: 'warning', kind: 'file', message: d.message, needs: 'outside-file', path: d.path ?? '', page: d.page, order: d.order };
  const severity = d.kind === 'error' || d.kind === 'fatal' || d.kind === 'exit' || d.kind === 'watchdog' || d.kind === 'crash' ? 'error' : 'warning';
  const missing = d.missing ?? (d.kind === 'error' || d.kind === 'fatal' ? missingFileOf(d.message) : null);
  // docs/03 "When the engine stops": 'tex' when the engine stopped the run itself, 'internal' when
  // it crashed or TeXforge stopped it.
  const kind = missing ? 'file' : d.kind === 'error' || d.kind === 'fatal' || d.kind === 'exit' ? 'tex' : d.kind === 'watchdog' || d.kind === 'crash' ? 'internal' : 'box';
  const out: Diagnostic = { severity, kind, message: missing ? `File \`${missing}' not found` : d.message };
  if (missing) {
    out.help = `The document asks for ${missing}, which is neither in the project folder nor in the TeX trees. ` +
      `Check the name; if it is a package, install it (with a TeX Live installation: tlmgr install <package>).` +
      (d.help ? `\n${d.help}` : '');
  } else if (d.help) out.help = d.help;
  if (d.path?.startsWith('/p/')) {
    out.file = d.path.slice(3);
    const v = versionOf(out.file);
    if (v !== undefined) out.version = v;
  }
  if (d.line > 0) out.line = d.line;
  if (d.lineTo !== undefined && d.lineTo > 0) out.lineTo = d.lineTo;
  out.page = d.page;
  out.order = d.order;
  if (d.kind === 'fatal' || d.kind === 'exit' || d.kind === 'watchdog' || d.kind === 'crash') out.fatal = true;
  return out;
}

/** A tool's message as a protocol diagnostic. */
export function toolDiagnosticOf(tool: string, d: { severity: Diagnostic['severity']; message: string; needs?: 'native-programs' | 'outside-file'; path?: string }): Diagnostic {
  // Kind 'tool' (a tool asked for it), so that it stays with the tool's other messages.
  if (d.needs === 'outside-file') return { severity: 'warning', kind: 'tool', message: outsideMessage(d.path ?? ''), needs: d.needs, path: d.path ?? '' };
  return { severity: d.severity, kind: 'tool', message: d.needs ? d.message : `${tool}: ${d.message}`, ...(d.needs ? { needs: d.needs } : {}) };
}

/**
 * A destination as the protocol has it: PDF points from the top left of its page. The engine
 * reports scaled points from the page's bottom left, before \mag (docs/04 §7.6); the page's box
 * is in PDF points. \mag is taken as 1000: PageInfo does not carry it (handover/session-beta.md).
 * Rounded to 1/1000 pt, as pdfTeX writes positions.
 */
export function destinationPosition(d: Destination, box: readonly number[] | null): { page: number; x: number; y: number } | null {
  if (!box) return null;
  const bp = (sp: number) => (sp / 65536) * (72 / 72.27);
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return { page: d.page, x: r(bp(d.x) - box[0]!), y: r(box[3]! - bp(d.y)) };
}

/** A SyncTeX input path as a `FileId`: project files relative to the project, others as the engine named them. */
export function fileIdOf(enginePath: string): FileId {
  const p = normalizePath(enginePath);
  return p.startsWith('/p/') ? p.slice(3) : p;
}

export class Conductor {
  readonly host: EngineHost;
  readonly checkpoints: HostCheckpoint[] = [];
  readonly timings: KeystrokeTiming[] = [];
  /** Rerun decisions, for tests and `tf replay`. */
  readonly decisions: RerunDecision[] = [];
  readonly open: OpenTiming;

  epoch = 0;
  phase: Phase = 'booting';
  /** The epoch in which the session last reported settled or failed, or -1. */
  quietEpoch = -1;
  /** Pages [0, deliveredUpTo) are current at the client in this epoch. */
  deliveredUpTo = 0;
  /**
   * The furthest engine clock reached in this epoch. What the client has (pages, diagnostics) is
   * what a clean run has at this clock; the engine itself may be behind it, repositioned (the
   * step oracle checks both).
   */
  highWater = 0;
  /** The run ended (or died) at the high-water clock, after its last quiescent point. */
  highWaterEnded = false;
  /** Counters for tests and benchmarks. */
  readonly counts = {
    batches: 0,
    rollbacks: 0,
    reboots: 0,
    repositions: 0,
    /** Runs taken again from before a font cache was built in them (EngineHost.cacheInvalidation). */
    cacheReruns: 0,
    held: 0,
    passes: 0,
    /** Rerun passes abandoned for a change, their timeline put back (docs/05 §6). */
    passesAbandoned: 0,
    /** Rerun passes started before the run's end, from a predicted generation (#speculate). */
    speculations: 0,
    /** Rerun decisions that took an injectable `.aux` change: with no pass, or from the first use. */
    auxTaken: 0,
    auxPasses: 0,
    /** Checkpoints whose injection failed (an earlier one was used). */
    injectFailed: 0,
    /** Lines taken into the generation for the page being edited, and the page made again (#fixRefs). */
    auxFixes: 0,
    /** BibTeX runs before the run's end whose `.bbl` was taken (#earlyCite), and those not taken. */
    earlyTools: 0,
    earlyDropped: 0,
    /** Early `.bbl`s whose `\bibcite` lines the rule predicted, and those it did not. */
    citeRule: 0,
    citeNoRule: 0,
    evicted: 0,
    takes: { boot: 0, preamble: 0, page: 0, time: 0, line: 0, edit: 0 } as Record<CheckpointKind, number>,
  };

  readonly #o: Required<Omit<ConductorOptions, 'host' | 'emit' | 'delivered' | 'epoch' | 'auxUseCapacity'>>;
  readonly #emit: ConductorOptions['emit'];
  readonly #delivered: ConductorOptions['delivered'];
  #pending: Array<{ changes: FileChange[]; received: number; outside?: string[] }> = [];
  #view: View = { type: 'view', pages: null, cursor: null, follow: true };
  /** The cursor's place as last heard, from a `view` or a `forward` request (#moveTo). */
  #place: { file: FileId; offset: number } | null = null;
  /**
   * A jump to a place the engine has not read since a reposition parked it (#prepare): the engine
   * runs on from the park, and when it has read past the place (`read`), the place is prepared as
   * a jump is and the engine parks there again.
   */
  #toPlace: { key: string; offset: number; scanFrom: number; read: boolean } | null = null;
  #target: Target | null = null;
  #stops: Stop[] = [];
  /** The engine should run on: a run toward a target, a tail, a pass. */
  #running = false;
  /** A slice built a cache file: run again from this journal index (EngineHost.cacheInvalidation). */
  #cacheRoll: number | null = null;
  /** The current run's end has been through the rerun loop (or the run is dead). */
  #runDecided = false;
  #countdown = 2048;
  #sinceCheckpointMs = 0;
  #spacing: number;
  /** When the screen fell behind the text (the first change not yet shown), or null. */
  #staleSince: number | null = null;
  #lastChange = -Infinity;
  /** When the last change was received (a pass waits PASS_DELAY_MS after it). */
  #lastReceived = -Infinity;
  #cursorMoved = -Infinity;
  /** The cursor moved by a click or a jump, not by typing: its place is prepared at once. */
  #jumped = false;
  /** Where the last change left the text (the end of its last edit), to tell typing from a jump. */
  #typedAt: { file: FileId; offset: number } | null = null;
  #seq = 0;
  #emittedDiags = 0;
  #emittedKey = '[]';
  /** Where `\begin{document}` is: a project file (engine path) and its line, or null. */
  #preamble: { path: string; line: number } | null = null;
  #watching = false;
  /** What each tool said when it last ran (kind 'tool' diagnostics), by tool. */
  readonly #toolDiags = new Map<string, Diagnostic[]>();
  /** Preview mode: the destinations as last sent, by name (page and position). */
  #sentDests = new Map<string, string>();
  #prepared: string | null = null;
  /** Project files some run of this session has read: the cursor in one of them is a target. */
  readonly #everRead = new Set<string>();
  #prepareDeferred = false;
  #disposed = false;
  #passStart = -1;
  /** Preview mode: pages the object store had when its changes were last taken. */
  #storeSeen = 0;
  /** Preview mode: whether the client's copy of each page it was sent is provisional. */
  readonly #clientProvisional = new Map<number, boolean>();
  /** Digests of the client's copy of each page and of its Sync (digest.ts). */
  readonly #clientPage = new Map<number, string>();
  readonly #clientSync = new Map<number, string>();
  /** The keystroke whose first page with different bytes is still to be sent. */
  #awaitChange: KeystrokeTiming | null = null;
  /** A rerun pass is running; the timeline it made way for is kept (docs/05 §6). */
  #kept: KeptTimeline | null = null;
  #waiting: WaitingPass | null = null;
  #redeliver: Redeliver | null = null;
  /** Engine time between checkpoints inside long pages (doubled after a giant delta). */
  #timeSpacing: number;
  /** What each `time` checkpoint stored at its take, bytes. */
  readonly #timeBytes = new Map<HostCheckpoint, number>();
  /** Each page's digest and output lengths, as it shipped (speculate.ts). */
  readonly #notes = new WeakMap<PageRecord, PageNote>();
  /** The last run that reached the end, with the changes since (speculate.ts). */
  #reference: Reference | null = null;
  /** The reference run in force when a `.bbl` was taken early (#earlyCite): no speculation from it (#speculate). */
  #earlyRef: Reference | null = null;
  /** The page after which #speculate last looked. */
  #specTried: PageRecord | null = null;
  /**
   * #speculate's state in an epoch: whether it has given up on the run (a prediction found no pass
   * certain, or the rerun loop asked for none), and the changes since the reference the run has not
   * yet read past, with the journal index it has looked up to.
   */
  #spec: { epoch: number; ref: Reference; no: boolean; from: number; left: Array<{ file: string; end: number }> } | null = null;
  /** #fixRefs since the last change, and how far it has looked at each `.aux` file the run writes. */
  #fixes = 0;
  #auxSeen = new Map<string, number>();
  /** #earlyCite: the `\citation` keys this run wrote that the generation lacks, how far it looked, what it last tried on. */
  #citeNew = new Set<string>();
  #citeSeen = new Map<string, number>();
  #citeTried = '';
  /** Predicted `\bibcite` lines for #fixRefs to take (#earlyCite). */
  #citeExtra: AuxLine[] = [];
  /** A page held back from delivery until #earlyCite has run (it may make the page again). */
  #citePage: PageRecord | null = null;

  constructor(o: ConductorOptions) {
    this.host = o.host;
    this.#emit = o.emit;
    this.#delivered = o.delivered;
    this.#o = {
      pageSpacingMs: o.pageSpacingMs ?? 50,
      editPointMs: o.editPointMs ?? 4,
      holdMs: o.holdMs ?? 50,
      holdLimitMs: o.holdLimitMs ?? 1000,
      restMs: o.restMs ?? 120,
      sliceMs: o.sliceMs ?? 2,
      targetSliceMs: o.targetSliceMs ?? 1,
      prepare: o.prepare ?? true,
      editPoints: o.editPoints ?? true,
      watchPreamble: o.watchPreamble ?? true,
      keepTimings: o.keepTimings ?? 10_000,
      passDelayMs: o.passDelayMs ?? PASS_DELAY_MS,
      timeSpacingMs: o.timeSpacingMs ?? TIME_SPACING_MS,
      timeBudgetBytes: o.timeBudgetBytes ?? TIME_BUDGET_BYTES,
      speculate: o.speculate ?? true,
      auxInject: o.auxInject ?? true,
      auxCite: o.auxCite ?? true,
    };
    this.host.auxWanted = this.#o.auxInject;
    this.host.auxCapacity = o.auxUseCapacity;
    (this.counts as Record<string, unknown>).aux = this.host.aux.counts;
    this.#spacing = this.#o.pageSpacingMs;
    this.#timeSpacing = this.#o.timeSpacingMs;
    // Between passes the tools run, a second or more for biber: the client is told which.
    this.host.host.rerun.onTool = (name) => this.#status(this.phase === 'typesetting' ? 'typesetting' : 'settling', `running ${TOOL_NAMES[name] ?? name}`);
    this.epoch = o.epoch ?? 0;
    this.host.objects.epoch = this.epoch;
    this.open = { started: this.host.clock.now() };
  }

  get clock() {
    return this.host.clock;
  }

  /** Settled or failed in the current epoch, with nothing pending and nothing left to run. */
  get quiet(): boolean {
    return this.#pending.length === 0 && this.quietEpoch === this.epoch && !this.#running && this.#stops.length === 0;
  }

  get pendingChanges(): number {
    return this.#pending.length;
  }

  /** The editor's changes received and not applied yet, in order (Session.#restart carries them over). */
  get unappliedChanges(): FileChange[] {
    return this.#pending.flatMap((b) => b.changes);
  }

  get targetPending(): boolean {
    return this.#target !== null && !this.#target.shipped;
  }

  get running(): boolean {
    return this.#running;
  }

  // ------------------------------------------------------------------ inputs

  filesChanged(changes: FileChange[]): void {
    if (changes.length === 0) return;
    this.#lastReceived = this.clock.now();
    const c = changes[changes.length - 1]!;
    const last = c.edits?.at(-1);
    if (last) {
      let shift = 0;
      for (const e of c.edits!) if (e !== last) shift += e.insert.length - (e.to - e.from);
      this.#typedAt = { file: c.file, offset: last.from + shift + last.insert.length };
    } else this.#typedAt = null;
    this.#pending.push({ changes, received: this.#lastReceived });
  }

  /**
   * Files outside the project changed on disk (engine paths, from the session's watcher; vfs.ts
   * `outsideChanged`): applied as an edit is, in order with the editor's changes.
   */
  outsideChanged(paths: string[]): void {
    if (paths.length === 0) return;
    this.#lastReceived = this.clock.now();
    this.#pending.push({ changes: [], received: this.#lastReceived, outside: paths });
  }

  /** The client's view as last reported. */
  get currentView(): View {
    return this.#view;
  }

  view(v: View): void {
    this.#moveTo(v.cursor);
    this.#view = v;
  }

  /**
   * The client asked where `file` at `offset` is on the pages (a `forward` request). It asks for
   * the place the user is at, often before its `view` says the cursor went there (the
   * application asks at once when the cursor moves without an edit, and reports the view later):
   * heard as the cursor's place, so a jump is prepared that much sooner (docs/03, "Following the
   * cursor"). The view itself, and with it what the session follows, is unchanged.
   */
  placeAsked(file: FileId, offset: number): void {
    this.#moveTo({ file, offset });
  }

  #moveTo(c: { file: FileId; offset: number } | null): void {
    const old = this.#place;
    if (old && c && old.file === c.file && old.offset === c.offset) return;
    this.#place = c ? { file: c.file, offset: c.offset } : null;
    this.#toPlace = null;
    this.#cursorMoved = this.clock.now();
    // A move away from where the last change left the text is a click or a jump, not typing
    // (docs/07 §3): its place is prepared at once, before the first key arrives there.
    const t = this.#typedAt;
    this.#jumped = c !== null && (t === null || t.file !== c.file || Math.abs(t.offset - c.offset) > JUMP_BYTES);
  }

  dispose(): void {
    this.#disposed = true;
  }

  // ------------------------------------------------------------------ the step

  async step(): Promise<StepResult> {
    if (this.#disposed) return { busy: false };
    const host = this.host;
    if (host.status === 'none') {
      await this.#boot();
      return { busy: true };
    }
    if (this.#cacheRoll !== null) {
      await this.#rerunWarm(this.#cacheRoll);
      return { busy: true };
    }
    if (this.#pending.length > 0 && !this.#holding()) {
      await this.#applyPending();
      return { busy: true };
    }
    if (host.status === 'finished' && !this.#runDecided) {
      await this.#finishRun();
      return { busy: true };
    }
    if (this.#wantPrepare() && this.#prepare()) return { busy: true };
    // A rerun pass the run's end asked for starts once no change has come for PASS_DELAY_MS
    // (docs/05 §6).
    if (this.#waiting && this.clock.now() >= this.#passAt()) {
      await this.#startPass();
      return { busy: true };
    }
    // BibTeX before the run's end, and the citation on the page being edited (a page held back).
    if (this.#citePage && (await this.#earlyCite())) return { busy: true };
    // A pass that is certain starts before the run's end, from a predicted generation.
    if (this.#running && host.status === 'ready' && (await this.#speculate())) return { busy: true };
    if (host.status === 'ready' && (this.#running || this.#stops.length > 0)) {
      this.#slice();
      // In the same step: a page held back is sent (or made again) before any message is taken.
      if (this.#citePage) await this.#earlyCite();
      return { busy: true };
    }
    this.#idle();
    return { busy: false, wakeAt: this.#wakeAt() };
  }

  // ------------------------------------------------------------------ booting

  async #boot(): Promise<void> {
    this.#dropKept();
    this.#status('booting');
    await this.host.boot();
    this.open.booted ??= this.clock.now();
    this.checkpoints.length = 0;
    this.#stops = [];
    this.#toPlace = null;
    this.#storeSeen = 0;
    this.#preamble = this.#findPreamble();
    this.#newEpoch(0);
    if (this.host.status !== 'ready') {
      this.#running = false;
      this.#runDecided = true;
      this.#failed();
      return;
    }
    this.#take('boot');
    this.#running = true;
    this.#runDecided = false;
    this.#watching = this.#o.watchPreamble && this.#preamble !== null;
    this.host.watch = this.#watching;
    this.#target = this.#makeTarget('open', null);
    this.#status('typesetting');
  }

  /**
   * Where `\begin{document}` is: in the main file, or else in a project file the main file reads
   * with `\input` or `\include` (followed three levels deep, in reading order), as when the main
   * file is a wrapper (corpus/includeonly/full.tex). A guess that is wrong costs only the watch:
   * the line is never reached and the first pass's edit point serves instead.
   */
  #findPreamble(): { path: string; line: number } | null {
    const project = this.host.vfs.project;
    const seen = new Set<string>();
    const look = (file: string, depth: number): { path: string; line: number } | null => {
      if (seen.has(file)) return null;
      seen.add(file);
      const c = project.file(file);
      if (!c) return null;
      const text = new TextDecoder('latin1').decode(c.bytes);
      const i = text.search(/^[ \t]*\\begin\{document\}/m);
      if (i >= 0) {
        let n = 1;
        for (let k = 0; k < i; k++) if (text.charCodeAt(k) === 10) n++;
        return { path: `/p/${file}`, line: n };
      }
      if (depth >= 3) return null;
      const re = /^[^%\n]*?\\(?:input|include)\s*(?:\{([^}\s]+)\}|([^\s{}\\%]+))/gm;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const name = (m[1] ?? m[2])!;
        const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
        for (const cand of [name, `${name}.tex`]) {
          // TeX resolves \input against the working directory (the project root), not the file's.
          const rel = cand.startsWith('./') ? cand.slice(2) : cand;
          const r = look(rel, depth + 1) ?? (dir ? look(dir + rel, depth + 1) : null);
          if (r) return r;
        }
      }
      return null;
    };
    return look(this.host.options.main, 0);
  }

  // ------------------------------------------------------------------ changes

  /**
   * The 50 ms rule (docs/07 §4): when the screen has been behind the text for 50 ms or more, a
   * keystroke target that has not shipped is allowed to ship before the next change is applied. A
   * rerun pass never holds a change (docs/05 §6).
   */
  #holding(): boolean {
    const t = this.#target;
    if (!t || t.shipped || this.host.status !== 'ready' || !this.#running) return false;
    const now = this.clock.now();
    const hold = t.kind === 'keystroke' && this.#staleSince !== null && now - this.#staleSince >= this.#o.holdMs;
    if (!hold) return false;
    if (t.heldSince === null) {
      t.heldSince = now;
      this.counts.held++;
    }
    return now - t.heldSince < this.#o.holdLimitMs;
  }

  async #applyPending(): Promise<void> {
    const host = this.host;
    const batches = this.#pending.splice(0);
    const changes = batches.flatMap((b) => b.changes);
    const now = this.clock.now();
    this.counts.batches++;
    const old = this.#target;
    const held = old !== null && old.heldSince !== null;
    if (old && !old.shipped && old.timing) old.timing.abandoned = true;
    if (!old || old.shipped || old.kind !== 'keystroke') this.#staleSince ??= batches[0]!.received;
    // A rerun pass is running: it is abandoned, and the timeline it made way for, with its
    // checkpoints, comes back before the change is applied (docs/05 §6).
    const abandoned = this.#kept !== null;
    if (abandoned) this.#abandonPass();
    // A pass waiting to start will not: the run is decided again when it next reaches its end.
    else if (this.#waiting) this.#dropWaiting();
    const timing: KeystrokeTiming = {
      seq: ++this.#seq,
      received: batches[0]!.received,
      applied: now,
      restoreMs: 0,
      rollback: 'none',
      points: 0,
      engineMs: 0,
      abandoned: false,
      held,
    };
    this.#record(timing);
    this.#lastChange = now;
    this.#fixes = 0;
    this.#citeExtra = [];
    this.#prepared = null;
    // Typing has begun where the cursor went: its own edit point serves from here.
    this.#jumped = false;
    this.#toPlace = null;

    // Whether the engine reads the cursor's file at all, asked of the journal before the restore
    // truncates it (a chapter is read again only after its \include).
    const cv = this.#place;
    const cursorRead = cv !== null && (this.#everRead.has(cv.file) || host.vfs.journal.hasPath(`/p/${cv.file}`));
    if (cv && cursorRead) this.#everRead.add(cv.file);
    let inv;
    try {
      inv = host.apply(changes);
      const outside = batches.flatMap((b) => b.outside ?? []);
      if (outside.length > 0) inv = host.outsideChanged(outside);
    } catch (e) {
      this.#internal(`a change could not be applied: ${(e as Error).message}`);
      return;
    }
    if (this.#reference && !noteChanges(this.#reference.edits, changes, batches.flatMap((b) => b.outside ?? []))) this.#reference = null;
    this.quietEpoch = -1;
    this.#awaitChange = timing;
    if (!inv) {
      // Ahead of the engine: nothing it has read changed, so the pages it shipped stay current.
      // After an abandoned pass, the engine is again as the finished run left it (#startPass).
      if (abandoned) host.restoreMemory();
      this.#newEpoch(host.pages.length);
      timing.restored = now;
      if (host.status === 'ready') {
        this.#running = true;
        this.#runDecided = false;
        this.#target = this.#makeTarget('keystroke', timing, cursorRead);
        this.#status(this.phase === 'settling' ? 'settling' : 'typesetting');
      } else if (host.status === 'finished' && this.#runDecided) {
        // The finished run never read what changed: its pages stand. But a tool may have read it (a
        // `.bib` is read by BibTeX only): with tools registered, the rerun loop decides again, and
        // runs the tools whose inputs changed (docs/05 §7). Without, the result stands.
        this.#target = null;
        if (this.phase === 'failed') this.#failed();
        else if ((host.options.tools?.length ?? 0) > 0 && host.history < 3) {
          this.#runDecided = false;
          this.#status('settling');
        } else this.#settled(this.decisions.at(-1));
      } else if (host.status === 'dead') {
        this.#target = null;
        this.#failed();
      }
      return;
    }
    await this.#rollTo(inv.journalIndex, timing);
    this.#target = this.host.status === 'ready' ? this.#makeTarget('keystroke', timing, cursorRead) : null;
    if (this.host.status === 'ready') this.#status('typesetting');
  }

  /**
   * Restore the latest checkpoint at or before journal index `index` (or boot afresh), start a new
   * epoch, and plan the edit-point checkpoint.
   */
  async #rollTo(index: number, timing: KeystrokeTiming | null, clock = Infinity): Promise<void> {
    if (!this.#rollToCheckpoint(index, timing, clock)) {
      this.#release(this.checkpoints.splice(0));
      this.#dropKept();
      this.counts.reboots++;
      await this.#boot();
      if (timing) {
        timing.rollback = 'boot';
        timing.restored = this.clock.now();
        timing.cpKind = 'boot';
        timing.cpClock = 0;
      }
    }
  }

  /** #rollTo when a checkpoint serves (false: none does, the instance boots again). */
  #rollToCheckpoint(index: number, timing: KeystrokeTiming | null, clock: number): boolean {
    const host = this.host;
    const entry = host.vfs.journal.entries[index];
    let entryClock = Math.min(entry ? entry.clock : Infinity, clock);
    this.#stops = [];
    this.#toPlace = null;
    this.#runDecided = false;
    this.counts.rollbacks++;
    // The entry's clock carries the `.aux` shift of the timeline it was stamped in (aux-state.ts).
    const shifted = host.aux.track.clockShift;
    // After a crash (a WebAssembly trap) the instance is not trusted again: a fresh one boots.
    const r = host.death?.why === 'crash' ? null : this.#restoreLatest((c) => c.journalIndex <= index && c.clock <= clock);
    if (!r) return false;
    const { cp, ms } = r;
    // Restored after the reading of the `.aux`, the clocks past it carry the restored timeline's
    // shift instead (its own and its injection's): not the old one's on top of it.
    if (entryClock > cp.clock && cp.aux.closed) entryClock += host.aux.track.clockShift - shifted;
    const later = this.checkpoints.splice(this.checkpoints.indexOf(cp) + 1);
    const kept = this.#kept;
    if (kept && !kept.started) {
      // A rerun pass starts here: the later checkpoints stay, for the timeline kept.
      kept.exclusive = later;
      kept.started = true;
    } else this.#release(later);
    this.#afterRestore(cp);
    if (timing) {
      timing.rollback = 'checkpoint';
      timing.restoreMs = ms;
      timing.restored = this.clock.now();
      timing.cpKind = cp.kind;
      timing.cpClock = cp.clock;
      timing.editClock = entryClock;
    }
    this.#newEpoch(cp.pages);
    if (this.#o.editPoints && Number.isFinite(entryClock) && entryClock > cp.clock && (entryClock - cp.clock) * this.#perPoint() >= this.#o.editPointMs) {
      this.#stops.push({ clock: entryClock, index, kind: 'edit' });
    }
    this.#running = true;
    return true;
  }

  /**
   * Restore the latest checkpoint that `fits` and that can be brought up to date with the
   * generation's `.aux` (EngineHost.restorable), trying earlier ones if an injection fails; null
   * if there is none. The checkpoints after it stay in the list (the caller drops them).
   */
  #restoreLatest(fits: (c: HostCheckpoint) => boolean): { cp: HostCheckpoint; ms: number } | null {
    const host = this.host;
    for (let i = this.checkpoints.length - 1; i >= 0; i--) {
      const cp = this.checkpoints[i]!;
      if (!fits(cp) || !host.restorable(cp)) continue;
      try {
        return { cp, ms: host.restore(cp) };
      } catch (e) {
        if (!(e instanceof InjectFailed)) throw e;
        this.counts.injectFailed++;
      }
    }
    return null;
  }

  /**
   * The last slice built a font cache (LuaTeX, luatex-var.ts): its timeline from the miss on is one
   * no later run of the same text takes (EngineHost.cacheInvalidation). Nothing of it was delivered;
   * run again from the latest checkpoint before the miss, in a new epoch, with the cache there. The
   * edit point #rollTo plans at the miss keeps the next face's rerun short.
   */
  async #rerunWarm(index: number): Promise<void> {
    this.#cacheRoll = null;
    this.counts.cacheReruns++;
    const t = this.#target;
    await this.#rollTo(index, null);
    if (!t || this.host.status !== 'ready') {
      this.#target = null;
      return;
    }
    t.scanFrom = 0;
    if (t.cursor) {
      t.reached = false;
      this.#checkReached(t);
    }
    this.#target = t;
  }

  #afterRestore(cp: HostCheckpoint): void {
    this.#storeSeen = cp.pages;
    this.#auxSeen = new Map();
    this.#citeNew = new Set();
    this.#citeSeen = new Map();
    this.#citeTried = '';
    this.#citePage = null;
    this.#sinceCheckpointMs = 0;
    if (this.#watching && this.checkpoints.some((c) => c.kind === 'preamble')) this.#watching = false;
    this.host.watch = this.#watching;
  }

  /** Engine ms per quiescent point: measured, or the cost model's on a virtual clock. */
  #perPoint(): number {
    const t = this.host.totals;
    if (this.clock.virtual || t.points < 100_000) return this.host.costs.perPoint;
    return t.sliceMs / t.points;
  }

  #makeTarget(kind: Target['kind'], timing: KeystrokeTiming | null, cursorRead = false): Target {
    const v = this.#view;
    const place = this.#place;
    let cursor: Target['cursor'] = null;
    let page: number | null = null;
    if (kind === 'keystroke' && v.follow && place && cursorRead) {
      cursor = { key: `proj:/p/${place.file}`, offset: place.offset };
    }
    if (!cursor) {
      if (v.pages && !v.follow) page = v.pages.first;
      else if (kind === 'keystroke') page = this.deliveredUpTo;
      else page = v.pages?.first ?? 0;
    }
    const t: Target = { kind, page, cursor, reached: cursor === null, shipped: false, scanFrom: 0, timing, heldSince: null };
    if (cursor) this.#checkReached(t);
    if (t.reached && timing) timing.reached = this.clock.now();
    if (page !== null && page < this.deliveredUpTo) {
      // Already current: nothing to wait for.
      t.shipped = true;
      if (kind === 'keystroke') this.#staleSince = null;
      if (timing) timing.shipped = timing.posted = this.clock.now();
    }
    if (timing && page !== null) timing.page = page;
    return t;
  }

  #checkReached(t: Target): void {
    if (t.reached || !t.cursor) return;
    const r = readPast(this.host.vfs, t.cursor.key, t.cursor.offset, t.scanFrom);
    t.scanFrom = r.next;
    if (r.found) {
      t.reached = true;
      if (t.timing) t.timing.reached = this.clock.now();
    }
  }

  // ------------------------------------------------------------------ the rerun loop

  async #finishRun(): Promise<void> {
    const host = this.host;
    const cv = this.#place;
    if (cv && host.vfs.journal.hasPath(`/p/${cv.file}`)) this.#everRead.add(cv.file);
    this.#runDecided = true;
    this.#running = false;
    this.#stops = [];
    this.#toPlace = null;
    this.#watching = false;
    // A rerun pass reached its end: its generation is adopted, the timeline kept for it goes.
    if (this.#kept) this.#adoptPass();
    // The run of the last keystroke is over: a page a pass changes is not that keystroke's.
    this.#awaitChange = null;
    if (host.history >= 3) {
      // A fatal error stopped TeX: no generation is made from a failed run (latexmk stops too).
      this.#failed();
      return;
    }
    // What a later run that resynchronises with this one predicts from (#speculate).
    if (this.#o.speculate) {
      const pages = host.pages;
      this.#reference = makeReference(pages.map((p) => this.#notes.get(p)), pages.map((p) => p.clock), host.vfs.overlayOutputs(), host.clockNow);
    }
    // Kept in case the rerun loop asks for a pass: a change before or during it brings this
    // timeline back.
    const before = host.saveTimeline();
    const d = await host.finishRun();
    this.decisions.push(d);
    if (d.injected) this.counts[d.kind === 'rerun' ? 'auxPasses' : 'auxTaken']++;
    if (d.kind === 'settled') {
      this.#takeReports(d.reports);
      host.dropTimeline(before);
      this.#settled(d);
      return;
    }
    // The pass waits until no change has come for PASS_DELAY_MS (#startPass). Meanwhile the
    // timeline before the decision is in force again, as if the run were not decided yet; the one
    // the decision made is kept for the start.
    const after = host.saveTimeline();
    host.restoreTimeline(before, true);
    this.#waiting = { before, after, decision: d };
    this.#target = null;
    this.#status('settling');
  }

  /** When a rerun pass that waits may start: PASS_DELAY_MS after the last change. */
  #passAt(): number {
    return this.#lastReceived + this.#o.passDelayMs;
  }

  /** The rerun pass the run's end asked for starts (no change has come for PASS_DELAY_MS). */
  async #startPass(): Promise<void> {
    const w = this.#waiting!;
    this.#waiting = null;
    const host = this.host;
    // The decision's timeline (its generation, the tools' outputs and reports) comes into force;
    // the one before it is kept until the pass reaches its end (#adoptPass) or is abandoned. The
    // engine's memory is still the finished run's: kept with it, for a change that abandons the
    // pass but that nothing the run read sees, so the engine is as the run left it (#applyPending).
    host.keepMemory(w.before);
    host.restoreTimeline(w.after);
    await this.#beginPass(w.before, w.decision);
  }

  /**
   * A rerun pass that is certain starts now, before the run's end, from a predicted generation
   * (speculate.ts), at the quiescent point after a page, when all of these hold: the pages in view
   * and the target have shipped; no change for PASS_DELAY_MS, as for any pass; the run has read
   * past every change since the last finished run (the reference) and has resynchronised with it
   * (its last page, and what it wrote during that page, are the reference's, with the same
   * outputs); its outputs already differ from the generation (a pass is certain), and none that the
   * reference wrote at its end is fed by the lines that differ; the rest of the run would take at
   * least SPECULATE_MIN_MS; the rerun loop has room for one pass more than this one. The decision
   * is the rerun loop's own, tools included, on the predicted outputs (it must ask for a pass
   * because of an output that certainly differs, or nothing happens). The pass then runs as any
   * pass; the run's timeline, unfinished, is kept with the engine's memory until it ends.
   */
  async #speculate(): Promise<boolean> {
    const host = this.host;
    const ref = this.#reference;
    const k = host.pages.length - 1;
    const rec = host.pages[k];
    if (!this.#o.speculate || !ref || k < 1 || !rec || rec === this.#specTried || this.#kept || this.#waiting || this.#runDecided) return false;
    if (this.#stops.length > 0 || this.#toPlace || this.#watching || this.#cacheRoll !== null || host.clockNow !== rec.clock) return false;
    if (this.clock.now() < this.#passAt() || this.targetPending) return false;
    // A .bbl taken early lies ahead of this run, and the reference wrote its last lines (the
    // \bibcite lines) from the old one: its tail predicts nothing until a run has ended under the new.
    if (ref === this.#earlyRef) return false;
    const v = this.#view.pages;
    if (v && this.deliveredUpTo <= v.last) return false;
    this.#specTried = rec;
    let sp = this.#spec;
    if (!sp || sp.epoch !== this.epoch || sp.ref !== ref) sp = this.#spec = { epoch: this.epoch, ref, no: false, from: 0, left: ref.edits.slice() };
    if (sp.no) return false;
    const note = this.#notes.get(rec);
    if (!note?.digest || note.digest !== ref.notes[k]?.digest) return false;
    const rerun = host.host.rerun;
    if (rerun.nextPass + 1 >= rerun.maxPasses) return false;
    if (k + 1 >= ref.clocks.length || (ref.endClock - ref.clocks[k]!) * this.#perPoint() < SPECULATE_MIN_MS) return false;
    const from = sp.from;
    sp.left = sp.left.filter((e) => !readPast(host.vfs, `proj:/p/${e.file}`, Math.max(0, e.end - 1), from).found);
    sp.from = host.vfs.journal.entries.length;
    if (sp.left.length > 0) return false;
    const p = predict(ref, k, note, this.#notes.get(host.pages[k - 1]!), (f) => host.vfs.overlayFile(f), host.vfs.generation);
    if (p === 'unsynced') return false;
    sp.no = p === 'no';
    if (p === 'no') return false;
    const before = host.saveTimeline();
    const d = await host.finishRun(p.outputs);
    if (d.kind !== 'rerun' || !d.changed.some((x) => p.certain.has(x))) {
      // Nothing is decided on a guess: the run goes on to its end.
      host.resumeTimeline(before);
      sp.no = true;
      return false;
    }
    this.decisions.push(d);
    this.counts.speculations++;
    host.keepMemory(before);
    // The run of the last keystroke stops here: a page the pass changes is not that keystroke's.
    this.#awaitChange = null;
    this.#running = false;
    await this.#beginPass(before, d);
    return true;
  }

  /** A rerun pass starts from decision `d`; `before`, the timeline it makes way for, is kept. */
  async #beginPass(before: HostTimeline, d: Extract<RerunDecision, { kind: 'rerun' }>): Promise<void> {
    this.#kept = {
      host: before,
      exclusive: [],
      started: false,
      taken: new Set(),
      sent: new Set(),
      from: 0,
      deliveredUpTo: this.deliveredUpTo,
      highWater: this.highWater,
      highWaterEnded: this.highWaterEnded,
      storeSeen: this.#storeSeen,
      spacing: this.#spacing,
      toolDiags: new Map(this.#toolDiags),
    };
    this.#takeReports(d.reports);
    this.counts.passes++;
    this.#passStart = this.clock.now();
    await this.#rollTo(d.journalIndex, null, d.clock);
    if (this.#kept) this.#kept.from = this.deliveredUpTo;
    this.#target = this.host.status === 'ready' ? this.#makeTarget('pass', null) : null;
    if (this.host.status === 'ready') this.#status('settling', `pass ${d.pass}`);
  }

  /**
   * A change arrived during a rerun pass (docs/05 §6): the pass's checkpoints go, the timeline it
   * made way for comes back with its own, as it was when its run finished (or, after #speculate,
   * stopped), undecided. The client may hold pages of the pass: the next epoch sends again those
   * that differ (#redeliverKept).
   */
  #abandonPass(): void {
    const k = this.#kept!;
    this.#kept = null;
    const started = k.started;
    const host = this.host;
    const passCps = this.checkpoints.filter((c) => k.taken.has(c));
    const shared = this.checkpoints.filter((c) => !k.taken.has(c));
    this.#release(passCps);
    this.checkpoints.length = 0;
    this.checkpoints.push(...shared, ...k.exclusive);
    host.restoreTimeline(k.host);
    // What the client would draw with another version than the kept one, asked before anything
    // is given out again: the newest version given out is what the pass's pages draw with.
    if (started) {
      const differs = host.preview ? host.objects.differsFromGiven() : new Set<number>();
      this.#redeliver = { from: k.from, sent: k.sent, differs };
    }
    this.deliveredUpTo = k.deliveredUpTo;
    this.highWater = k.highWater;
    this.highWaterEnded = k.highWaterEnded;
    this.#storeSeen = k.storeSeen;
    this.#spacing = k.spacing;
    this.#toolDiags.clear();
    for (const [t, d] of k.toolDiags) this.#toolDiags.set(t, d);
    this.#stops = [];
    this.#toPlace = null;
    this.#running = false;
    this.#runDecided = false;
    this.#target = null;
    this.#sinceCheckpointMs = 0;
    this.#passStart = -1;
    if (started) this.counts.passesAbandoned++;
  }

  /** The pass reached its end: the timeline kept for it, and its checkpoints, go. */
  #adoptPass(): void {
    const k = this.#kept!;
    this.#kept = null;
    this.#release(k.exclusive);
    this.host.dropTimeline(k.host);
  }

  /**
   * A change, or a jump, came while a rerun pass waited to start: it will not start. The timeline
   * in force is already the one before its decision; the run is finished and undecided again.
   */
  #dropWaiting(): void {
    const w = this.#waiting!;
    this.#waiting = null;
    this.host.dropTimeline(w.after);
    this.host.dropTimeline(w.before);
    this.#runDecided = false;
  }

  /** The timelines kept for a pass go without coming back (the instance boots again). */
  #dropKept(): void {
    if (this.#kept) this.#adoptPass();
    if (this.#waiting) this.#dropWaiting();
  }

  #release(cps: HostCheckpoint[]): void {
    for (const c of cps) this.#timeBytes.delete(c);
    this.host.release(cps);
  }

  #settled(d: RerunDecision | undefined): void {
    this.phase = 'settled';
    this.quietEpoch = this.epoch;
    this.#staleSince = null;
    this.#running = false;
    this.#target = null;
    this.open.settled ??= this.clock.now();
    this.#emitDiagnostics(true);
    let detail: string | undefined;
    if (d?.kind === 'settled' && d.unconverged) detail = `did not converge: ${d.unconverged.join(', ')}`;
    // The time of the last pass, if this settle ended one.
    const ms: { pass?: number } = {};
    if (this.#passStart >= 0) ms.pass = this.clock.now() - this.#passStart;
    this.#passStart = -1;
    this.#emit({ type: 'status', phase: 'settled', epoch: this.epoch, current: this.deliveredUpTo, total: this.host.pages.length, ...(detail ? { detail } : {}), ms });
  }

  #failed(): void {
    if (this.#kept) this.#adoptPass();
    this.phase = 'failed';
    this.quietEpoch = this.epoch;
    this.#staleSince = null;
    this.#running = false;
    this.#stops = [];
    this.#toPlace = null;
    this.#target = null;
    this.#emitDiagnostics(true);
    // In words (docs/03 "When the engine stops"): "pdfTeX stopped: …".
    const death = this.host.death;
    const detail = this.host.stopReason ?? (death ? `${death.why}${death.status !== undefined ? ` ${death.status}` : ''}` : this.host.history >= 3 ? 'fatal error' : undefined);
    this.#emit({ type: 'status', phase: 'failed', epoch: this.epoch, current: this.deliveredUpTo, ...(detail ? { detail } : {}) });
  }

  #internal(message: string): void {
    this.#emit({ type: 'diagnostics', epoch: this.epoch, from: 0, items: [...this.#diagItems(), { severity: 'error', kind: 'internal', message, order: this.host.journalLength }] });
  }

  // ------------------------------------------------------------------ slices

  #slice(): void {
    const host = this.host;
    const t = this.#target;
    let n = this.#countdown;
    if (t && !t.shipped) n = Math.max(COUNTDOWN_MIN, Math.round(n * (this.#o.targetSliceMs / this.#o.sliceMs)));
    const stop = this.#stops[0];
    if (stop) n = Math.max(1, Math.min(n, stop.clock - host.clockNow));
    const watchFor = this.#watching && this.#preamble ? this.#preamble : undefined;
    const r = host.slice(n, watchFor);
    if (host.cacheInvalidation !== null) {
      // Nothing of this slice is used: the run is taken again from before the cache was built.
      this.#cacheRoll = host.cacheInvalidation;
      host.clearCacheInvalidation();
      return;
    }
    if (host.clockNow > this.highWater) {
      this.highWater = host.clockNow;
      this.highWaterEnded = false;
    }
    if (host.status !== 'ready' && host.clockNow === this.highWater) this.highWaterEnded = true;
    if (r.reason === 'count' && r.ms > 0 && r.points >= this.#countdown / 2) {
      // Scale toward the countdown that would have taken sliceMs, at most a factor of two a step.
      const f = Math.min(2, Math.max(0.5, (this.#o.sliceMs * r.points) / r.ms / this.#countdown));
      this.#countdown = Math.min(COUNTDOWN_MAX, Math.max(COUNTDOWN_MIN, Math.round(this.#countdown * f)));
    }
    this.#sinceCheckpointMs += r.ms;
    if (t && !t.shipped && t.timing) {
      t.timing.points += r.points;
      t.timing.engineMs += r.ms;
    }
    if (t && !t.reached) this.#checkReached(t);
    if (this.#toPlace && !this.#toPlace.read) {
      const w = this.#toPlace;
      const r = readPast(host.vfs, w.key, w.offset, w.scanFrom);
      w.scanFrom = r.next;
      if (r.found) {
        // The place the cursor jumped to has been read: prepared now, as a jump is (#prepare).
        w.read = true;
        this.#jumped = true;
        this.#prepared = null;
      }
    }
    if (r.line && this.#watching) {
      if (r.line.number === this.#preamble?.line && r.line.path === this.#preamble.path && host.status === 'ready') this.#take('preamble');
      this.#watching = false;
      host.watch = false;
    }
    if (r.page && this.#fixRefs()) return;
    if (r.page && this.#citeDue()) {
      this.#citePage = r.page;
      return;
    }
    if (r.page) this.#onPage(r.page);
    else if (host.preview && r.status === 'end') this.#deliver();
    // Stops: checkpoints at exact clocks.
    while (this.#stops.length > 0 && (host.status !== 'ready' || host.clockNow >= this.#stops[0]!.clock)) {
      const s = this.#stops.shift()!;
      if (host.status === 'ready' && host.clockNow === s.clock) this.#take(s.kind);
    }
    if (r.page && host.status === 'ready' && this.#sinceCheckpointMs >= this.#spacing) this.#take('page');
    // Inside a page that takes long: a checkpoint by engine time (docs/06 §3).
    else if (!r.page && host.status === 'ready' && this.#sinceCheckpointMs >= this.#timeSpacing) this.#take('time');
    if (r.status === 'exit' || r.status === 'abort' || r.status === 'watchdog') {
      this.#watching = false;
      this.#runDecided = true;
      this.#failed();
      return;
    }
    this.#emitDiagnostics(false);
  }

  /**
   * The page being edited, at once (docs/05 §6): after a page ships in an ordinary run, the label
   * and citation lines the run has written so far that differ from the generation's and whose
   * names it has used are taken into the generation, if going back to the checkpoint before their
   * first use costs at most FIX_MAX_MS of engine time: the engine goes back there, is given the
   * lines, and runs on, and the page is sent only then. A line taken early is part of the
   * generation, as the speculative pass's predicted lines are. True if it went back.
   */
  #fixRefs(): boolean {
    const host = this.host;
    if (!host.aux.enabled || host.status !== 'ready' || this.#kept || this.#fixes >= FIX_MAX || this.#cacheRoll !== null) return false;
    const gen = host.vfs.generation;
    const { candidates, seen } = writtenCandidates(host.aux, gen, (p) => host.vfs.overlayFile(p), this.#auxSeen, this.#citeExtra);
    this.#auxSeen = seen;
    if (candidates.length === 0) return false;
    const budget = FIX_MAX_MS / this.#perPoint();
    const now = host.clockNow;
    const near = candidates.filter((c) => now - c.use.clock <= budget);
    if (near.length === 0) return false;
    const next = withLines(gen, host.aux.track.paths, near);
    if (!next) return false;
    const u = Math.min(...near.map((c) => c.use.clock));
    let cp: HostCheckpoint | undefined;
    for (let i = this.checkpoints.length - 1; i >= 0 && !cp; i--) {
      const c = this.checkpoints[i]!;
      if (c.clock <= u && host.aux.need(c.aux, next).kind !== 'no') cp = c;
    }
    if (!cp || now - cp.clock > budget) return false;
    const paths = [...new Set(near.map((c) => c.path))];
    const index = host.vfs.indexAtClock(u);
    host.vfs.promote(next, { exclude: new Set(paths), point: { journalIndex: index, clock: u, cause: `use of ${near[0]!.name} at clock ${u}`, paths } });
    this.#fixes++;
    this.counts.auxFixes++;
    if (!this.#rollToCheckpoint(index, null, u)) {
      // Not expected (a checkpoint was found): the next change or pass rolls back as usual.
      this.#running = false;
      return true;
    }
    const t = this.#target;
    if (t && !t.shipped) {
      t.scanFrom = 0;
      if (t.cursor) {
        t.reached = false;
        this.#checkReached(t);
      }
    }
    return true;
  }

  /**
   * Citations at once (docs/05 §6 "Citations"), at the quiescent point after a page of an ordinary
   * run that has written a `\citation` key the generation lacks: BibTeX runs on the `.aux` files
   * predicted as written so far followed by what the last finished run wrote after the same page.
   * Its outputs are taken into the generation if this run has not looked at any of them (else, or
   * if a message arrived meanwhile, nothing is taken: the run's end decides as before). From the
   * new `.bbl`, the new entries' `\bibcite` lines, by the rule that reproduces every line the
   * generation has from the old `.bbl`, go to #fixRefs. True if the engine went back.
   */
  async #earlyCite(): Promise<boolean> {
    const host = this.host;
    const held = this.#citePage!;
    this.#citePage = null;
    const deliver = (): false => {
      if (host.pages.includes(held)) this.#onPage(held);
      return false;
    };
    const k = host.pages.length - 1;
    const ref = this.#reference;
    const lengths = ref?.notes[k]?.lengths;
    if (host.pages[k] !== held || host.clockNow !== held.clock || host.status !== 'ready' || this.#kept || !ref || !lengths) return deliver();
    const gen = host.vfs.generation;
    const rerun = host.host.rerun;
    const paths = new Set([...host.aux.track.paths, ...[...ref.outputs.keys()].filter((p) => p.endsWith('.aux'))]);
    const outputs: Array<[string, Uint8Array | null]> = [];
    for (const p of paths) {
      const w = host.vfs.overlayFile(p) ?? new Uint8Array(0);
      const r = ref.outputs.get(p);
      const tail = r ? r.subarray(Math.min(r.length, lengths.get(p) ?? 0)) : new Uint8Array(0);
      const b = new Uint8Array(w.length + tail.length);
      b.set(w);
      b.set(tail, w.length);
      outputs.push([p, b]);
    }
    const before = { epoch: this.epoch, received: this.#lastReceived, journal: host.journalLength, clock: host.clockNow };
    const r = await rerun.runEarly('bibtex', outputs);
    if (!r) return deliver();
    const next = gen.withChanges(r.outputs);
    if (
      this.epoch !== before.epoch ||
      this.#lastReceived !== before.received ||
      host.journalLength !== before.journal ||
      host.clockNow !== before.clock ||
      this.#kept ||
      host.vfs.generation !== gen ||
      host.vfs.generationInvalidation(next)
    ) {
      this.counts.earlyDropped++;
      return deliver();
    }
    host.vfs.promote(next);
    this.#earlyRef = ref;
    rerun.ranEarly('bibtex', r.fp);
    this.#takeReports([r.report]);
    this.counts.earlyTools++;
    this.#citeExtra = this.#predictedBibcites(gen, next);
    return this.#fixRefs() || deliver();
  }

  /**
   * After a page of an ordinary run: whether #earlyCite is due (a `\citation` key written that the
   * generation lacks, not yet tried in this stretch of the run, BibTeX among the tools, and the
   * last finished run's tail known at this page).
   */
  #citeDue(): boolean {
    const host = this.host;
    if (!this.#o.auxCite || !host.aux.enabled || this.#kept || host.status !== 'ready' || this.#cacheRoll !== null) return false;
    if (!host.host.rerun.tools.some((t) => t.name === 'bibtex')) return false;
    this.#scanCitations(host.vfs.generation);
    if (this.#citeNew.size === 0) return false;
    const tried = [...this.#citeNew].sort().join(',');
    if (tried === this.#citeTried || !this.#reference?.notes[host.pages.length - 1]?.lengths) return false;
    this.#citeTried = tried;
    // Not once this run has looked at the .bbl (any other content would invalidate what it read).
    const bbl = `/p/${host.jobname}.bbl`;
    const old = host.vfs.generation.get(bbl)?.bytes ?? new Uint8Array(0);
    const other = new Uint8Array(old.length + 1);
    other.set(old);
    other[old.length] = 37;
    return !host.vfs.generationInvalidation(host.vfs.generation.withChanges([[bbl, other]]));
  }

  /** The `\citation` keys written so far (from where it last looked) that the generation's `.aux` lacks, into #citeNew. */
  #scanCitations(gen: Generation): void {
    const host = this.host;
    let have = citationCache.get(gen);
    if (!have) {
      have = new Set();
      for (const p of host.aux.track.paths) for (const l of linesOf(gen.get(p)?.bytes ?? new Uint8Array(0))) for (const key of citationKeys(l)) have.add(key);
      citationCache.set(gen, have);
    }
    for (const p of host.aux.track.paths) {
      const b = host.vfs.overlayFile(p);
      if (!b) continue;
      let from = this.#citeSeen.get(p) ?? 0;
      if (from > b.length) from = 0;
      let end = b.length;
      while (end > from && b[end - 1] !== 10) end--;
      this.#citeSeen.set(p, end);
      for (const l of linesOf(b.subarray(from, end))) for (const key of citationKeys(l)) if (!have.has(key)) this.#citeNew.add(key);
    }
  }

  /** The new entries' `\bibcite` lines from the new `.bbl`, placed after the entry before them (#earlyCite). */
  #predictedBibcites(gen: Generation, next: Generation): AuxLine[] {
    const host = this.host;
    const bbl = `/p/${host.jobname}.bbl`;
    // The .bbl the generation's lines were written from, as the engine saw it: the generation's, or
    // the project's own file (a .bbl kept in the folder, which BibTeX gave again unchanged at the
    // first run's end, is not held by the generation).
    const a = host.vfs.view(gen).read(bbl);
    const b = next.get(bbl)?.bytes;
    if (!a || !b) return [];
    let path: string | null = null;
    const current: string[] = [];
    for (const p of host.aux.track.paths) {
      for (const l of linesOf(gen.get(p)?.bytes ?? new Uint8Array(0))) {
        if (!l.startsWith('\\bibcite{')) continue;
        if (path !== null && path !== p) return [];
        path = p;
        current.push(l);
      }
    }
    const pred = path === null ? null : predictBibcites(a, current, b);
    if (!pred || path === null) {
      this.counts.citeNoRule++;
      return [];
    }
    this.counts.citeRule++;
    const have = new Set(current.map((l) => {
      const c = classify(l);
      return c.kind === 'label' ? c.name : '';
    }));
    const names = [...pred.keys()];
    const out: AuxLine[] = [];
    names.forEach((n, i) => {
      if (have.has(n)) return;
      const after = names.slice(0, i).reverse().find((x) => have.has(x));
      const before = names.slice(i + 1).find((x) => have.has(x));
      out.push({ path: path!, name: n, line: pred.get(n)!, ...(after ? { after } : {}), ...(before ? { before } : {}) });
    });
    return out;
  }

  #onPage(p: PageRecord): void {
    const host = this.host;
    if (this.#watching) {
      // The body began without the boundary being seen: the first pass's edit point will serve.
      this.#watching = false;
      host.watch = false;
    }
    const now = this.clock.now();
    if (host.preview) this.#deliver();
    else if (p.index >= this.deliveredUpTo) {
      for (let k = p.index; k < host.pages.length; k++) {
        this.#emitFilePage(k);
        this.deliveredUpTo = k + 1;
      }
    }
    if (p.index < this.deliveredUpTo) this.open.firstPage ??= now;
    // (A page re-shipped by a reposition is identical to the one the client has: not sent again.)
    // LuaTeX can ship several pages in one slice (docs/04 §10): `p` is the first, the last counts.
    const t = this.#target;
    const last = Math.max(p.index, host.pages.length - 1);
    if (t && !t.shipped && t.reached && (t.page === null || last >= t.page)) {
      t.shipped = true;
      if (t.kind === 'keystroke') this.#staleSince = null;
      if (t.timing) {
        t.timing.shipped = now;
        t.timing.posted = this.clock.now();
      }
    }
    if (this.#o.speculate) this.#notePages(p.index);
  }

  /**
   * The new pages' notes (speculate.ts): each one's digest, as it was sent (#notePage) or as it
   * would be; the outputs' lengths, for the last, when the engine is at its quiescent point.
   */
  #notePages(from: number): void {
    const host = this.host;
    for (let k = from; k < host.pages.length; k++) {
      const rec = host.pages[k]!;
      const n = this.#notes.get(rec) ?? {};
      this.#notes.set(rec, n);
      n.digest ??= pageDigest(
        host.preview
          ? host.objects.pageMessage(k, {})
          : { type: 'page', index: k, epoch: 0, label: rec.label, box: rec.box, output: { kind: 'pdf-file', bytes: rec.bytes, pageInFile: rec.index }, versions: {} },
      );
      if (k === host.pages.length - 1 && host.status === 'ready' && host.clockNow === rec.clock) n.lengths = host.vfs.outputLengths();
    }
  }

  /**
   * `Page.versions`: the project files the run has opened so far, each with the client's version
   * it was read at (0 for the text on disk, which the client has not changed), and the files the
   * client changed.
   */
  #versions(): Record<FileId, number> {
    const vfs = this.host.vfs;
    const out: Record<FileId, number> = Object.fromEntries(vfs.project.versions);
    for (const p of vfs.journal.openedPaths('/p/')) {
      const rel = p.slice(3);
      if (rel in out || vfs.isGenerated(p) || vfs.project.kind(rel) !== 'file') continue;
      out[rel] = 0;
    }
    return out;
  }

  /**
   * Preview mode (docs/08 §1, docs/03 §4–5): what the object store has to give out since the last
   * look, in protocol order. First the shared objects new or changed (one `Resources`); then the
   * pages shipped earlier whose bundle changed because an object they were waiting for arrived (a
   * provisional page completed: sent again, in the current epoch); then the pages newly shipped,
   * in order, each followed by its `Sync`. A page shipped again after a reposition (the world
   * unchanged, the client has it) is not sent, nor completed again when a run repositioned for a
   * jump reaches the end anew (the client holds it final, as it is).
   */
  #deliver(): void {
    const host = this.host;
    const store = host.objects;
    const ch = store.takeChanges();
    if (ch.resources) this.#emit(ch.resources, ch.resources.objects.map((o) => o.bytes.buffer as ArrayBuffer));
    const seen = this.#storeSeen;
    for (const j of ch.pages) if (j < seen && j < this.deliveredUpTo && !this.#holdsFinal(j)) this.#emitPage(j);
    for (let k = this.deliveredUpTo; k < store.pageCount; k++) {
      this.#emitPage(k);
      this.deliveredUpTo = k + 1;
    }
    this.#storeSeen = store.pageCount;
    this.#emitDestinations();
  }

  /** The client holds page `j` final and as it would be sent now (docs/03 §4: it takes no other). */
  #holdsFinal(j: number): boolean {
    if (this.#clientProvisional.get(j) !== false) return false;
    const host = this.host;
    const m = host.objects.pageMessage(j, {});
    if (m.provisional === true || pageDigest(m) !== this.#clientPage.get(j)) return false;
    const s = host.sync.pageSync(j);
    return (s ? syncDigest(s.records, s.files.map(fileIdOf)) : undefined) === this.#clientSync.get(j);
  }

  /**
   * A new epoch starts with the engine at a checkpoint (or parked by a reposition) before the end:
   * pages before `from` that wait there for an object written later (pgf's resources at
   * \end{document}) were completed, at the client, by the old timeline's version of that object,
   * which the new world may change. They are provisional again (docs/03 §5): sent again in the new
   * epoch, marked so, with the old version as a stand-in; they are sent final when the object is
   * written. Only pages the client holds final are sent: a run of keystrokes sends each once.
   */
  #reprovision(from: number): void {
    const store = this.host.objects;
    for (let j = 0; j < Math.min(from, store.pageCount); j++) {
      if ((store.storedPage(j)?.missing.length ?? 0) === 0) continue;
      if (this.#clientProvisional.get(j) !== false) continue;
      this.#emitPage(j, this.epoch);
    }
  }

  /** `same`: the page is known to be the client's copy again (its digests stand). */
  #emitPage(index: number, epoch?: number, same = false): void {
    const host = this.host;
    const m: Page = host.objects.pageMessage(index, this.#versions());
    if (epoch !== undefined) m.epoch = epoch;
    this.#clientProvisional.set(index, m.provisional === true);
    const changed = !same && this.#notePage(index, pageDigest(m));
    const out = m.output as Extract<Page['output'], { kind: 'pdf-objects' }>;
    this.#emit(m, out.own.map((o) => o.bytes.buffer as ArrayBuffer));
    const s = host.sync.pageSync(index);
    if (s) {
      const records = s.records.slice();
      const files = s.files.map(fileIdOf);
      if (!same) this.#clientSync.set(index, syncDigest(records, files));
      this.#emit({ type: 'sync', index, epoch: m.epoch, records, files }, [records.buffer as ArrayBuffer]);
    } else this.#clientSync.delete(index);
    this.#delivered?.({ index, epoch: m.epoch, versions: m.versions, sync: s ?? null });
    if (changed) this.#changedPageSent(index);
  }

  /** Not preview mode: page `k` of the host as a whole PDF. */
  #emitFilePage(k: number, epoch = this.epoch): void {
    const rec = this.host.pages[k]!;
    const bytes = rec.bytes.slice();
    const versions = this.#versions();
    const m: Page = { type: 'page', index: rec.index, epoch, label: rec.label, box: rec.box, output: { kind: 'pdf-file', bytes, pageInFile: rec.index }, versions };
    const changed = this.#notePage(rec.index, pageDigest(m));
    this.#emit(m, [bytes.buffer as ArrayBuffer]);
    this.#delivered?.({ index: rec.index, epoch, versions, sync: null });
    if (changed) this.#changedPageSent(rec.index);
  }

  /** Record what the client now holds of page `index`; whether its bytes differ from before. */
  #notePage(index: number, digest: string): boolean {
    const changed = this.#clientPage.get(index) !== digest;
    this.#clientPage.set(index, digest);
    const rec = this.#o.speculate ? this.host.pages[index] : undefined;
    if (rec && !this.#notes.has(rec)) this.#notes.set(rec, { digest });
    this.#kept?.sent.add(index);
    return changed;
  }

  /**
   * A page whose bytes differ from the client's copy went out: for the keystroke waiting for one,
   * `Status.ms.keystrokeToPage` (docs/03 §3), from the change received to now.
   */
  #changedPageSent(index: number): void {
    const t = this.#awaitChange;
    if (!t) return;
    this.#awaitChange = null;
    t.changed = this.clock.now();
    t.changedPage = index;
    // The page can be one sent again at the change's new epoch, before the change's own status has
    // gone out: the phase is then still the last run's (`settled`), and this status must not say
    // so (a client shows a settled status's page count at once).
    const phase: Phase = this.phase === 'settled' || this.phase === 'failed' ? 'typesetting' : this.phase;
    this.#emit({ type: 'status', phase, epoch: this.epoch, current: Math.max(this.deliveredUpTo, index + 1), ms: { keystrokeToPage: t.changed - t.received } });
  }

  /**
   * After an abandoned pass, in the epoch of the change that abandoned it (docs/05 §6): the pages
   * before `from` the client holds in the pass's version and that differ from the timeline put
   * back, and those the pass's epoch made stale and it did not send again, are sent again.
   */
  #redeliverKept(r: Redeliver, from: number): void {
    const host = this.host;
    const count = host.preview ? host.objects.pageCount : host.pages.length;
    const end = Math.min(from, count);
    const resend: number[] = [];
    // Stale at the client since the pass's epoch began, and not sent by it: the client's copy is
    // this timeline's (the pass changed nothing at the client there), sent again as it is.
    const same = new Set<number>();
    for (let j = 0; j < end; j++) {
      if (!r.sent.has(j)) {
        if (j >= r.from) {
          resend.push(j);
          same.add(j);
        }
        continue;
      }
      if (!host.preview) {
        const rec = host.pages[j]!;
        const m: Page = { type: 'page', index: j, epoch: this.epoch, label: rec.label, box: rec.box, output: { kind: 'pdf-file', bytes: rec.bytes, pageInFile: j }, versions: {} };
        if (pageDigest(m) !== this.#clientPage.get(j)) resend.push(j);
        continue;
      }
      const m = host.objects.pageMessage(j, {});
      const out = m.output as Extract<Page['output'], { kind: 'pdf-objects' }>;
      const s = host.sync.pageSync(j);
      const sd = s ? syncDigest(s.records, s.files.map(fileIdOf)) : undefined;
      const differs = pageDigest(m) !== this.#clientPage.get(j) || sd !== this.#clientSync.get(j) || (m.provisional === true) !== this.#clientProvisional.get(j);
      if (differs || out.needs.some((n) => r.differs.has(n))) resend.push(j);
    }
    if (resend.length === 0) return;
    if (host.preview) {
      const ch = host.objects.takeChanges();
      if (ch.resources) this.#emit(ch.resources, ch.resources.objects.map((o) => o.bytes.buffer as ArrayBuffer));
      for (const j of resend) this.#emitPage(j, this.epoch, same.has(j));
    } else for (const j of resend) this.#emitFilePage(j);
  }

  // ------------------------------------------------------------------ checkpoints

  #take(kind: CheckpointKind): void {
    const host = this.host;
    const last = this.checkpoints[this.checkpoints.length - 1];
    this.#sinceCheckpointMs = 0;
    if (last && last.clock === host.clockNow) {
      // There is one here already: it serves as both (the more durable kind wins).
      if (KIND_RANK[kind] > KIND_RANK[last.kind]) {
        last.kind = kind;
        this.#timeBytes.delete(last);
      }
      return;
    }
    const cp = host.take(kind);
    this.checkpoints.push(cp);
    this.counts.takes[kind]++;
    this.#kept?.taken.add(cp);
    const giant = host.store.lastTake?.giant ?? false;
    if (kind === 'page') this.#spacing = giant ? this.#spacing * 2 : this.#o.pageSpacingMs;
    if (kind === 'time') {
      this.#timeSpacing = giant ? this.#timeSpacing * 2 : this.#o.timeSpacingMs;
      this.#timeBytes.set(cp, (host.store.lastTake?.changedPages ?? 0) * 4096);
      this.#evictTime();
    }
    this.#evict();
  }

  /**
   * The checkpoints inside long pages stay within their budget: over it, the one whose neighbours
   * are nearest goes, furthest from the cursor first (as page checkpoints are thinned, §6).
   */
  #evictTime(): void {
    let total = 0;
    for (const b of this.#timeBytes.values()) total += b;
    if (total <= this.#o.timeBudgetBytes) return;
    const here = this.#cursorClock();
    while (total > this.#o.timeBudgetBytes) {
      let best = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < this.checkpoints.length - 1; i++) {
        const c = this.checkpoints[i]!;
        if (c.kind !== 'time') continue;
        const prev = this.checkpoints[i - 1]?.clock ?? 0;
        const next = this.checkpoints[i + 1]!.clock;
        const score = (1 + Math.abs(c.clock - here)) / (1 + (next - prev));
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      }
      if (best < 0) break;
      const [c] = this.checkpoints.splice(best, 1);
      total -= this.#timeBytes.get(c!) ?? 0;
      this.#release([c!]);
      this.counts.evicted++;
    }
  }

  /**
   * docs/06 §6: while over the cap, drop line and edit checkpoints away from the cursor first, then
   * thin the page checkpoints, densest and furthest from the cursor first; never boot or preamble,
   * never the newest.
   */
  #evict(): void {
    const store = this.host.store;
    if (store.overCap() <= 0) return;
    const here = this.#cursorClock();
    while (store.overCap() > 0) {
      const n = this.checkpoints.length;
      let best = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < n - 1; i++) {
        const c = this.checkpoints[i]!;
        if (c.kind === 'boot' || c.kind === 'preamble') continue;
        const dist = Math.abs(c.clock - here);
        let score: number;
        if (c.kind === 'line' || c.kind === 'edit') score = 1e15 + dist;
        else {
          const prev = this.checkpoints[i - 1]?.clock ?? 0;
          const next = this.checkpoints[i + 1]!.clock;
          score = (1 + dist) / (1 + (next - prev));
        }
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      }
      if (best < 0) break;
      this.#release(this.checkpoints.splice(best, 1));
      this.counts.evicted++;
    }
  }

  #cursorClock(): number {
    const c = this.#place;
    if (c) {
      const w = wantedForCursor(this.host.vfs, `/p/${c.file}`, c.offset);
      if (w.length > 0) return w[w.length - 1]!.clock;
    }
    return this.host.clockNow;
  }

  // ------------------------------------------------------------------ the hot zone

  #wantPrepare(): boolean {
    if (!this.#o.prepare) return false;
    const c = this.#place;
    if (!c || this.#pending.length > 0 || this.#stops.length > 0) return false;
    if (this.#target && !this.#target.shipped) return false;
    if (this.host.status === 'none' || this.checkpoints.length === 0) return false;
    // A rerun pass waits to start (PASS_DELAY_MS): only a jump is prepared meanwhile.
    if (this.#waiting && !this.#jumped) return false;
    if (this.#prepared === `${c.file}:${c.offset}:${this.epoch}` && !(this.#prepareDeferred && !this.#running)) return false;
    // After a jump at once (the first key may follow within a few milliseconds), else after a rest.
    return this.#jumped || this.clock.now() - Math.max(this.#lastChange, this.#cursorMoved) >= this.#o.restMs;
  }

  /** Plan, and if need be reposition for, the cursor's checkpoints. True if it did something. */
  #prepare(): boolean {
    const host = this.host;
    const c = this.#place!;
    const jumped = this.#jumped;
    this.#jumped = false;
    this.#prepared = `${c.file}:${c.offset}:${this.epoch}`;
    this.#prepareDeferred = false;
    const wanted = wantedForCursor(host.vfs, `/p/${c.file}`, c.offset);
    if (wanted.length === 0) {
      // Not read in this timeline. A reposition parks the engine after the place it prepared
      // rather than run the tail again, so a place past it is unread until a key runs the engine
      // there: from the park, the whole way. A jump runs it on now; the place is prepared when it
      // has been read (#toPlace), from the checkpoints the run takes on the way, and the engine
      // parks there again.
      const key = `proj:/p/${c.file}`;
      const past = readPast(host.vfs, key, c.offset, 0);
      if (!jumped || past.found || host.status !== 'ready' || this.#running) return false;
      this.#running = true;
      this.#toPlace = { key, offset: c.offset, scanFrom: past.next, read: false };
      return true;
    }
    const close = 1 / this.#perPoint();   // about 1 ms of replay
    const boot = this.checkpoints[0]?.clock ?? 0;
    const missing = wanted.filter(
      (w) => w.clock > boot && !this.checkpoints.some((cp) => cp.journalIndex <= w.index && w.clock >= cp.clock && w.clock - cp.clock <= close),
    );
    if (missing.length === 0) {
      // A run that went on from a park only to read the place stops there (#toPlace).
      if (this.#toPlace?.read) {
        this.#toPlace = null;
        this.#running = false;
      }
      return false;
    }
    const first = missing[0]!;
    const stops: Stop[] = missing.map((w) => ({ clock: w.clock, index: w.index, kind: w.why === 'observed' ? 'edit' : 'line' }));
    const running = host.status === 'ready' && this.#running;
    if (running) {
      if (host.clockNow <= first.clock) {
        this.#stops = stops;
        return true;
      }
      // The engine is past them, in the tail or a pass: finish that first (docs/07 §6), then come
      // back. Unless the cursor jumped there: then at once, and the run goes on from there.
      if (!jumped) {
        this.#prepareDeferred = true;
        return false;
      }
    }
    // Reposition. The world has not changed, so the pages it ships again are the ones already
    // current at the client, and they are not sent again.
    const fits = (c: HostCheckpoint) => c.journalIndex <= first.index && c.clock <= first.clock;
    if (!this.checkpoints.some((c) => fits(c) && host.restorable(c))) return false;
    // A rerun pass waiting to start gives way to the jump: the run is finished and undecided again.
    if (this.#waiting) this.#dropWaiting();
    // A finished run whose decision is still to come is run to its end again after the stops; a run
    // that went on from a park only to read the place parks again after them (#toPlace).
    const resume = (running && !this.#toPlace?.read) || (host.status === 'finished' && !this.#runDecided);
    this.#toPlace = null;
    const r = this.#restoreLatest(fits);
    if (!r) {
      // Every injection failed: the next change or pass rolls back as usual.
      this.#running = false;
      this.#runDecided = false;
      return true;
    }
    const cp = r.cp;
    this.#release(this.checkpoints.splice(this.checkpoints.indexOf(cp) + 1));
    this.#afterRestore(cp);
    this.counts.repositions++;
    this.#stops = stops.filter((s) => s.clock > cp.clock);
    // The run had finished (or died) and was decided: park after the checkpoints instead of running
    // its tail again. The run is undecided again: when it is next run to the end, the rerun loop
    // looks at it.
    this.#running = resume;
    this.#runDecided = false;
    return true;
  }

  // ------------------------------------------------------------------ idle

  #idle(): void {
    const store = this.host.store;
    if (store.stats().checkpoints > 4) store.freezeIdle({ budgetMs: 2, keep: this.#nearCursor() });
  }

  /**
   * The checkpoints the next keystroke is likely to restore, left raw by idle compression (a cold
   * one costs 10 to 16 ms to restore, docs/06 §6): the hot zone and edit points, and the latest
   * checkpoint at or before the cursor and the one after it.
   */
  #nearCursor(): CheckpointId[] {
    const here = this.#cursorClock();
    const out: CheckpointId[] = [];
    let before = -1;
    this.checkpoints.forEach((c, i) => {
      if (c.kind === 'line' || c.kind === 'edit') out.push(c.id);
      if (c.clock <= here) before = i;
    });
    for (const i of [before, before + 1]) {
      const c = this.checkpoints[i];
      if (c) out.push(c.id);
    }
    return out;
  }

  #wakeAt(): number | undefined {
    // A rerun pass that waits starts PASS_DELAY_MS after the last change.
    const pass = this.#waiting ? this.#passAt() : undefined;
    if (!this.#o.prepare || !this.#place) return pass;
    const c = this.#place;
    if (this.#prepared === `${c.file}:${c.offset}:${this.epoch}`) return pass;
    // While it waits only a jump is prepared (#wantPrepare).
    if (pass !== undefined && !this.#jumped) return pass;
    const rest = this.#jumped ? this.clock.now() : Math.max(this.#lastChange, this.#cursorMoved) + this.#o.restMs;
    return pass === undefined ? rest : Math.min(rest, pass);
  }

  // ------------------------------------------------------------------ messages

  #newEpoch(from: number): void {
    this.epoch++;
    this.host.objects.epoch = this.epoch;
    this.deliveredUpTo = from;
    this.highWater = this.host.clockNow;
    this.highWaterEnded = this.host.status !== 'ready';
    this.#emit({ type: 'invalidated', epoch: this.epoch, from });
    if (this.#redeliver) {
      const r = this.#redeliver;
      this.#redeliver = null;
      this.#redeliverKept(r, from);
    }
    if (this.host.preview) {
      for (const k of [...this.#clientProvisional.keys()]) if (k >= from) this.#clientProvisional.delete(k);
      this.#reprovision(from);
    }
    this.#emitDiagnostics(true);
  }

  #status(phase: Phase, detail?: string): void {
    this.phase = phase;
    this.#emit({ type: 'status', phase, epoch: this.epoch, current: this.deliveredUpTo, ...(detail ? { detail } : {}) });
  }

  #diagItems(): Diagnostic[] {
    const v = (f: string) => this.host.vfs.versionOf(f);
    const items = this.host.diagnostics.map((d) => diagnosticOf(d, v));
    for (const t of this.#toolDiags.values()) items.push(...t);
    return items;
  }

  /** What the tools that ran said, replacing what each said before (kind 'tool'). */
  #takeReports(reports: readonly ToolReport[]): void {
    for (const r of reports) {
      if (r.diagnostics.length === 0) this.#toolDiags.delete(r.tool);
      else this.#toolDiags.set(r.tool, r.diagnostics.map((d) => toolDiagnosticOf(r.tool, d)));
    }
  }

  /** The tools' diagnostics as the client has them (for the oracle). */
  get toolDiagnostics(): Diagnostic[] {
    return [...this.#toolDiags.values()].flat();
  }

  /**
   * Preview mode (docs/03): after pages were delivered, the destinations if any changed: every
   * name placed so far in this epoch, in PDF points from the page's top left. A name whose page is
   * not typeset yet in this epoch is left out; the client keeps its older position.
   */
  #emitDestinations(): void {
    const store = this.host.objects;
    const current = store.destinations();
    if (current.size === 0) return;
    const names: Destinations['names'] = {};
    let changed = false;
    for (const [name, d] of current) {
      const pos = destinationPosition(d, store.storedPage(d.page)?.info.box ?? null);
      if (!pos) continue;
      names[name] = pos;
      const key = `${pos.page} ${pos.x} ${pos.y}`;
      if (this.#sentDests.get(name) !== key) {
        changed = true;
        this.#sentDests.set(name, key);
      }
    }
    if (changed) this.#emit({ type: 'destinations', epoch: this.epoch, names });
  }

  /**
   * Diagnostics, as `from: 0` replacements of the whole list. While a reposition replays what the
   * client already has, the list is a prefix of what was sent and nothing goes out. `force` (a new
   * epoch, the end of a run) sends the list if it differs in any way from the last one sent: in
   * length, or in the versions it names.
   */
  #emitDiagnostics(force: boolean): void {
    const n = this.host.diagnostics.length;
    if (!force && n <= this.#emittedDiags) return;
    const items = this.#diagItems();
    const key = JSON.stringify(items);
    if (key === this.#emittedKey) return;
    this.#emittedDiags = n;
    this.#emittedKey = key;
    this.#emit({ type: 'diagnostics', epoch: this.epoch, from: 0, items });
  }

  #record(t: KeystrokeTiming): void {
    this.timings.push(t);
    if (this.timings.length > this.#o.keepTimings) this.timings.splice(0, this.timings.length - this.#o.keepTimings);
  }
}
