/**
 * What diagnostics to show while the session is typesetting (docs/08 §4: nothing may appear and
 * disappear within one keystroke's round trip; docs/03 `Diagnostics`).
 *
 * After an edit the session rolls back to a checkpoint before it and, at the new epoch, sends its
 * list as it stands there: the errors after the edit are not in it, and come back when the run
 * reaches them again, some milliseconds later. Shown as they come, every marker, underline and
 * Problems row after the edit would vanish and return with each keystroke. So, while a run is in
 * progress, a diagnostic that was shown and is missing from a newer list is kept (it stays mapped
 * through the edits made since, as any diagnostic is) until the run of the newest epoch has ended
 * (`Status` settled or failed), or until the list has its match again; then what is shown is the
 * session's list.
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

import type { Diagnostic, Diagnostics, Status } from '@texforge/protocol';

/** How many lines apart a shown diagnostic and a new one with the same message may be and still match. */
const NEAR = 5;

export interface HoldOptions {
  /** The line a diagnostic is at now (mapped through the edits made since its version). */
  lineNow(d: Diagnostic): number | undefined;
  now?: () => number;
  /** How long a new warning must have been reported before it is shown (ms). */
  warningDelayMs?: number;
}

const normal = (message: string): string => message.replace(/\d+(?:\.\d+)?/g, '#');

export class HeldDiagnostics {
  readonly #lineNow: (d: Diagnostic) => number | undefined;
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
  }

  #line(d: Diagnostic): number | undefined {
    return d.line === undefined ? undefined : (this.#lineNow(d) ?? d.line);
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
   * progress, what was shown and is missing from it, in the order shown so far: a diagnostic keeps
   * its place, a matched one is replaced by the session's (its newer version), a new one goes where
   * the session puts it relative to its neighbours.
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
    session.forEach((d, j) => {
      const k = toShown[j];
      if (k !== undefined && k >= next) {
        // the kept ones before it, in their places
        if (running) for (let i = next; i < k; i++) if (!matched[i]) out.push(prev[i]!);
        next = k + 1;
      }
      if (k !== undefined || show.has(d)) out.push(d);
    });
    if (running) for (let i = next; i < prev.length; i++) if (!matched[i]) out.push(prev[i]!);

    const same = out.length === prev.length && out.every((d, i) => d === prev[i]);
    this.#shown = out;
    return !same;
  }
}
