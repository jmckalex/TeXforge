/**
 * What diagnostics to show while the session is typesetting (docs/08 §4: nothing may appear and
 * disappear within one keystroke's round trip; docs/03 `Diagnostics`).
 *
 * After an edit the session rolls back to a checkpoint before it and, at the new epoch, sends its
 * list as it stands there: the errors after the edit are not in it, and come back when the run
 * reaches them again, some milliseconds later. Shown as they come, every marker, underline and
 * Problems row after the edit would vanish and return with each keystroke. So, while a run is in
 * progress, a diagnostic that was shown and is missing from a newer list is kept (it stays mapped
 * through the edits made since, as any diagnostic is) until the list has its match again, or
 * until the run of the newest epoch has passed it without reporting it again: then it is gone
 * (the edit fixed it), and what is shown is the session's list. The run has passed it when
 *
 * - the page after the one it was reported on (`Diagnostic.page`, the pages shipped when it was
 *   reported) is current in the newest epoch: the session sends what the run reported before a
 *   page ahead of that page, and a source the edit pushed onto the next page is read before that
 *   page ships; or
 * - a page current in the newest epoch has typeset material of its file after its last line
 *   (the page's `Sync`; TeX reads a file in order), which is usually the page that holds it; or
 * - the run of the newest epoch has ended (`Status` settled or failed).
 *
 * A diagnostic with no page (a tool's) is kept until the run ends. Pages of an older epoch say
 * nothing about the newest run.
 *
 * A new error is shown at once. A new warning (an overfull line, say) waits until it has been
 * reported for `warningDelayMs`: typing through a paragraph makes and unmakes such warnings with
 * every key, and one that lasts a keystroke is not worth a row that comes and goes. A diagnostic
 * that asks for something (`needs`) is shown at once.
 *
 * Two diagnostics match when they have the same file, severity and message (numbers in it aside:
 * "lines 90--90" becomes "lines 91--91" when a line is added above) and the same line now (mapped
 * through edits), or failing that lines a few apart (hard wrap re-breaks the paragraph an error is
 * in, and a line is mapped by where it begins), so an error found again is never shown twice.
 * No DOM here.
 */

import type { Diagnostic, Diagnostics, FileId, Invalidated, Page, Status, Sync, Version } from '@texforge/protocol';

/** How many lines apart a shown diagnostic and a new one with the same message may be and still match. */
const NEAR = 5;

/** A line of a file as some version of it had it: a diagnostic's, or a page's (its `Sync` records). */
export interface Place {
  file?: FileId;
  line?: number;
  version?: Version;
}

/** How far the run of the newest epoch has come: from its `Invalidated`, `Page` and `Sync` messages. */
interface RunProgress {
  epoch: number;
  /** Pages [0, current) are current in this epoch. */
  current: number;
  /** The versions each page sent in this epoch was typeset from (`Page.versions`), for its `Sync`. */
  versions: Map<number, Record<FileId, Version>>;
  /** For each file, the last line (now) of its material on a page current in this epoch. */
  reach: Map<FileId, number>;
}

/** The `Sync` record layout (docs/03): x, y, width, height, depth, fileRef, line, column. */
const SYNC_STRIDE = 8;
const SYNC_FILE = 5;
const SYNC_LINE = 6;

export interface HoldOptions {
  /** The line a diagnostic (or a page's line) is at now (mapped through the edits made since its version). */
  lineNow(p: Place): number | undefined;
  now?: () => number;
  /** How long a new warning must have been reported before it is shown (ms). */
  warningDelayMs?: number;
}

const normal = (message: string): string => message.replace(/\d+(?:\.\d+)?/g, '#');

export class HeldDiagnostics {
  readonly #lineNow: (p: Place) => number | undefined;
  readonly #now: () => number;
  readonly #delay: number;
  /** The session's list, merged in run order as the protocol says. */
  #session: Diagnostic[] = [];
  /** What is shown. */
  #shown: Diagnostic[] = [];
  /** New warnings not shown yet, with when they were first reported. */
  #pending = new Map<Diagnostic, number>();
  /** The newest epoch a list came from, and the newest whose run has ended. */
  #epoch = -1;
  #ended = -1;
  #run: RunProgress = { epoch: -1, current: 0, versions: new Map(), reach: new Map() };
  /** Something shown is kept that the session's list lacks (only then can the run's progress change what is shown). */
  #holding = false;

  constructor(options: HoldOptions) {
    this.#lineNow = options.lineNow;
    this.#now = options.now ?? (() => Date.now());
    this.#delay = options.warningDelayMs ?? 500;
  }

  /** The session's own list (for what must follow the session exactly, such as a failure's words). */
  get session(): readonly Diagnostic[] {
    return this.#session;
  }

  get shown(): readonly Diagnostic[] {
    return this.#shown;
  }

  /** In how many ms a waiting warning is due to be shown (call `tick` then), or null. */
  get nextDue(): number | null {
    let due: number | null = null;
    for (const since of this.#pending.values()) {
      const left = Math.max(0, since + this.#delay - this.#now());
      if (due === null || left < due) due = left;
    }
    return due;
  }

  /** A `Diagnostics` message. Returns whether what is shown changed. */
  receive(m: Diagnostics): boolean {
    this.#session = m.from === 0 ? [...m.items] : [...this.#session.filter((d) => d.order === undefined || d.order < m.from), ...m.items];
    if (m.epoch > this.#epoch) this.#epoch = m.epoch;
    return this.#update();
  }

  /** A `Status` message: a run that has ended lets go of what was kept. Returns whether what is shown changed. */
  status(m: Status): boolean {
    if (m.phase !== 'settled' && m.phase !== 'failed') return false;
    if (m.epoch > this.#ended) this.#ended = m.epoch;
    return this.#update();
  }

  /**
   * An `Invalidated`, `Page` or `Sync` message: how far the newest epoch's run has come (a kept
   * diagnostic it has passed goes). Returns whether what is shown changed.
   */
  progress(m: Invalidated | Page | Sync): boolean {
    const run = this.#run;
    if (m.epoch < run.epoch) return false;
    if (m.epoch > run.epoch) {
      // A new epoch: its `Invalidated` comes first and says which pages are still current.
      this.#run = { epoch: m.epoch, current: m.type === 'invalidated' ? m.from : 0, versions: new Map(), reach: new Map() };
      if (m.type === 'invalidated') return this.#holding && this.#update();
    }
    const r = this.#run;
    if (m.type === 'invalidated') return false;
    if (m.type === 'page') {
      // Pages go out in order within an epoch: those before it are current too.
      r.current = Math.max(r.current, m.index + 1);
      r.versions.set(m.index, m.versions);
      return this.#holding && this.#update();
    }
    // The last line of each file the page has material from, as it is now.
    const last = new Map<number, number>();
    const recs = m.records;
    for (let i = 0; i + SYNC_STRIDE <= recs.length; i += SYNC_STRIDE) {
      const f = recs[i + SYNC_FILE]!;
      const line = recs[i + SYNC_LINE]!;
      if (line > (last.get(f) ?? 0)) last.set(f, line);
    }
    const versions = r.versions.get(m.index) ?? {};
    let moved = false;
    for (const [f, line] of last) {
      const file = m.files[f];
      if (file === undefined) continue;
      const now = this.#lineNow({ file, line, version: versions[file] }) ?? line;
      if (now > (r.reach.get(file) ?? 0)) {
        r.reach.set(file, now);
        moved = true;
      }
    }
    return moved && this.#holding && this.#update();
  }

  /** Time has passed: a waiting warning may be due. Returns whether what is shown changed. */
  tick(): boolean {
    return this.#update();
  }

  /** Another project: nothing is kept. */
  reset(): void {
    this.#session = [];
    this.#shown = [];
    this.#pending.clear();
    this.#epoch = -1;
    this.#ended = -1;
    this.#run = { epoch: -1, current: 0, versions: new Map(), reach: new Map() };
    this.#holding = false;
  }

  #line(d: Diagnostic): number | undefined {
    return d.line === undefined ? undefined : (this.#lineNow(d) ?? d.line);
  }

  /**
   * Whether a diagnostic shown and missing from the session's list is still kept: the run of the
   * newest epoch has not passed it (see the top).
   */
  #kept(d: Diagnostic): boolean {
    const r = this.#run;
    // The newest list's run has not said how far it is.
    if (r.epoch < this.#epoch) return true;
    if (d.page !== undefined && r.current > d.page + 1) return false;
    if (d.file === undefined || d.line === undefined) return true;
    const reach = r.reach.get(d.file);
    if (reach === undefined) return true;
    const first = this.#line(d)!;
    const last = d.lineTo !== undefined && d.lineTo > d.line ? (this.#lineNow({ file: d.file, line: d.lineTo, version: d.version }) ?? d.lineTo) : first;
    return reach <= Math.max(first, last);
  }

  /**
   * For each of `items`, the index of its match in `among` (or undefined); each of `among` is
   * matched once. Exact matches (same line now) first, then the nearest a few lines away.
   */
  #match(items: readonly Diagnostic[], among: readonly Diagnostic[]): Array<number | undefined> {
    const kind = (d: Diagnostic): string => `${d.file ?? ''}\u0000${d.severity}\u0000${normal(d.message)}`;
    const lines = among.map((d) => this.#line(d));
    const byKind = new Map<string, number[]>();
    among.forEach((d, i) => {
      const k = kind(d);
      const list = byKind.get(k);
      if (list) list.push(i);
      else byKind.set(k, [i]);
    });
    const used = new Array<boolean>(among.length).fill(false);
    const out: Array<number | undefined> = items.map(() => undefined);
    const itemLines = items.map((d) => this.#line(d));
    items.forEach((d, j) => {
      const k = byKind.get(kind(d))?.find((i) => !used[i] && lines[i] === itemLines[j]);
      if (k !== undefined) {
        used[k] = true;
        out[j] = k;
      }
    });
    items.forEach((d, j) => {
      const line = itemLines[j];
      if (out[j] !== undefined || line === undefined) return;
      let best: number | undefined;
      let dist = NEAR + 1;
      for (const i of byKind.get(kind(d)) ?? []) {
        const l = lines[i];
        if (used[i] || l === undefined) continue;
        if (Math.abs(l - line) < dist) {
          dist = Math.abs(l - line);
          best = i;
        }
      }
      if (best !== undefined) {
        used[best] = true;
        out[j] = best;
      }
    });
    return out;
  }

  /**
   * What to show: the session's list (less the warnings still waiting), with, while a run is in
   * progress, what was shown and is missing from it and the run has not passed, in the order
   * shown so far: a diagnostic keeps its place, a matched one is replaced by the session's (its
   * newer version), a new one goes where the session puts it relative to its neighbours.
   */
  #update(): boolean {
    const running = this.#epoch > this.#ended;
    const prev = this.#shown;
    const session = this.#session;
    const toShown = this.#match(session, prev);
    const matched = new Array<boolean>(prev.length).fill(false);
    for (const k of toShown) if (k !== undefined) matched[k] = true;
    // new warnings wait
    const now = this.#now();
    const waiting = [...this.#pending.keys()];
    const fresh = session.filter((_, j) => toShown[j] === undefined);
    const toWaiting = this.#match(fresh, waiting);
    const pending = new Map<Diagnostic, number>();
    const show = new Set<Diagnostic>();
    fresh.forEach((d, j) => {
      if (d.severity === 'error' || d.needs) return void show.add(d);
      const w = toWaiting[j];
      const since = w === undefined ? now : this.#pending.get(waiting[w]!)!;
      if (now - since >= this.#delay) show.add(d);
      else pending.set(d, since);
    });
    this.#pending = pending;

    const out: Diagnostic[] = [];
    let next = 0;
    let holding = false;
    const keep = (i: number) => {
      if (matched[i] || !this.#kept(prev[i]!)) return;
      out.push(prev[i]!);
      holding = true;
    };
    session.forEach((d, j) => {
      const k = toShown[j];
      if (k !== undefined && k >= next) {
        // the kept ones before it, in their places
        if (running) for (let i = next; i < k; i++) keep(i);
        next = k + 1;
      }
      if (k !== undefined || show.has(d)) out.push(d);
    });
    if (running) for (let i = next; i < prev.length; i++) keep(i);
    this.#holding = holding;

    const same = out.length === prev.length && out.every((d, i) => d === prev[i]);
    this.#shown = out;
    return !same;
  }
}
