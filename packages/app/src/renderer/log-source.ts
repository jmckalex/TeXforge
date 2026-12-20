/**
 * The session's logs (docs/03 §3 "Logs"): the index (object -1) and the texts (the numbers it
 * lists), read with the `resource` request. The index is asked for again when a `status` with
 * phase `settled` or `failed` arrives; only texts whose `stamp` changed are fetched, and only
 * those someone looks at (the Log panel's tab, a Problems row's context). Until a new text has
 * arrived the previous one stays (docs/08 §4: nothing blinks).
 *
 * The shell hands every `resources` message here first (`take`): objects below zero are logs,
 * never PDF objects, and are taken out before the preview sees the rest.
 */

import type { Request, Resources, Status } from '@texforge/protocol';

export interface LogEntry {
  num: number;
  name: string;
  kind: 'engine' | 'terminal' | 'tool';
  tool?: 'bibtex' | 'biber' | 'makeindex' | 'citeproc';
  failed?: true;
  epoch: number;
  stamp: string;
  size: number;
  cut: boolean;
}

export interface LogPlace {
  order: number;
  message: string;
  log: string;
  line: number;
}

export interface LogIndex {
  logs: LogEntry[];
  places: LogPlace[];
}

export const INDEX = -1;

const decoder = new TextDecoder('utf-8', { fatal: false });

export class LogSource {
  readonly #send: (m: Request) => void;
  readonly #listeners = new Set<() => void>();
  #index: LogIndex | null = null;
  readonly #texts = new Map<number, { stamp: string; text: string }>();
  /** Numbers someone wants the text of (fetched when their stamp changes). */
  readonly #wanted = new Set<number>();
  /** Numbers asked for and not yet answered, with the stamp asked for. */
  readonly #asked = new Map<number, string>();
  #indexAsked = false;

  constructor(send: (m: Request) => void) {
    this.#send = send;
  }

  get index(): LogIndex | null {
    return this.#index;
  }

  /** The text of a log, as last received (null before the first). */
  text(num: number): string | null {
    return this.#texts.get(num)?.text ?? null;
  }

  /** The text of a log as the index now lists it (its stamp): null until that text has come. */
  current(num: number): string | null {
    const e = this.entry(num);
    const t = this.#texts.get(num);
    return e && t && t.stamp === e.stamp ? t.text : null;
  }

  entry(num: number): LogEntry | null {
    return this.#index?.logs.find((l) => l.num === num) ?? null;
  }

  byName(name: string): LogEntry | null {
    return this.#index?.logs.find((l) => l.name === name) ?? null;
  }

  /** Where a diagnostic (by its `order`) is in a log. */
  placeOf(order: number | undefined): LogPlace | null {
    if (order === undefined) return null;
    return this.#index?.places.find((p) => p.order === order) ?? null;
  }

  onChange(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** Someone shows this log: fetch it now if it is new or changed, and whenever it changes. */
  want(num: number): void {
    this.#wanted.add(num);
    this.#fetchChanged();
  }

  unwant(num: number): void {
    this.#wanted.delete(num);
  }

  /** Ask for the index (at the first show of the panel; then on each settled or failed status). */
  refresh(): void {
    if (this.#indexAsked) return;
    this.#indexAsked = true;
    this.#send({ type: 'resource', objects: [INDEX] });
  }

  /** A status from the session: a finished run (or a stop) may have changed the logs. */
  status(m: Status): void {
    if (m.phase !== 'settled' && m.phase !== 'failed') return;
    this.#indexAsked = false;
    this.refresh();
  }

  /** The session restarted (a new project, a new core): what was known is gone. */
  reset(): void {
    this.#index = null;
    this.#texts.clear();
    this.#asked.clear();
    this.#indexAsked = false;
    this.#emit();
  }

  /** Take the log objects out of a `resources` message; the rest, or null when nothing is left. */
  take(m: Resources): Resources | null {
    if (!m.objects.some((o) => o.num < 0)) return m;
    let changed = false;
    for (const o of m.objects) {
      if (o.num >= 0) continue;
      if (o.num === INDEX) {
        this.#indexAsked = false;
        const parsed = parseIndex(decoder.decode(o.bytes));
        if (parsed) {
          this.#index = parsed;
          changed = true;
          this.#fetchChanged();
        }
        continue;
      }
      const stamp = this.#asked.get(o.num) ?? this.entry(o.num)?.stamp ?? '';
      this.#asked.delete(o.num);
      this.#texts.set(o.num, { stamp, text: decoder.decode(o.bytes) });
      changed = true;
    }
    if (changed) this.#emit();
    const rest = m.objects.filter((o) => o.num >= 0);
    return rest.length ? { ...m, objects: rest } : null;
  }

  #fetchChanged(): void {
    if (!this.#index) {
      this.refresh();
      return;
    }
    const nums: number[] = [];
    for (const num of this.#wanted) {
      const e = this.entry(num);
      if (!e) continue;
      if (this.#texts.get(num)?.stamp === e.stamp || this.#asked.get(num) === e.stamp) continue;
      this.#asked.set(num, e.stamp);
      nums.push(num);
    }
    if (nums.length) this.#send({ type: 'resource', objects: nums });
  }

  #emit(): void {
    for (const fn of this.#listeners) fn();
  }
}

function parseIndex(json: string): LogIndex | null {
  try {
    const v = JSON.parse(json) as Partial<LogIndex>;
    if (!v || !Array.isArray(v.logs)) return null;
    const logs = v.logs.filter((l): l is LogEntry => !!l && typeof l.num === 'number' && l.num < 0 && typeof l.name === 'string' && typeof l.stamp === 'string');
    const places = Array.isArray(v.places) ? v.places.filter((p): p is LogPlace => !!p && typeof p.order === 'number' && typeof p.log === 'string' && typeof p.line === 'number') : [];
    return { logs, places };
  } catch {
    return null;
  }
}
