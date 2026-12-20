/**
 * The last session's pages (help 11-projects, "Opening a project again"; docs/11 §5e): when a
 * project is opened again it is typeset from the beginning, and until its pages arrive the
 * preview shows the pages its last session settled on, kept by main in TeXforge's own data folder
 * (main/last-pages.ts), with a quiet mark while one of them is in view. Each is replaced as the
 * new run delivers its page: one drawn exactly the same keeps its bitmap (the preview's model
 * compares a re-sent page with the one it holds), another is swapped in when drawn, as after an
 * edit, so nothing goes blank.
 *
 * They are shown only for the document, engine and build settings they were typeset with
 * (`sameDocument`), and only into panes that have been given nothing yet
 * (document-sessions.ts `preload`): the session's epochs are shifted past them, so they are older
 * than anything it sends, and marked stale by an invalidation of their own.
 *
 * Kept: after a run of the shown document settles, at most once every KEEP_EVERY_MS (the last
 * one before the window closes too), and only when its pages changed.
 */

import type { BuildSettings, SessionMessage } from '@texforge/protocol';

import type { LastPages, LastPagesDocument } from '../shared/project-tools-api.ts';
import { h } from './dom.ts';

/** The first keeping after a settled run waits this long (another run may follow at once). */
export const KEEP_FIRST_MS = 1500;
/** Then at most once in this long. */
export const KEEP_EVERY_MS = 20_000;

type PageMessage = Extract<SessionMessage, { type: 'page' }>;
type ResourcesMessage = Extract<SessionMessage, { type: 'resources' }>;

/** The build settings as one string, the same whatever the order of keys or of `outside`. */
function buildKey(b: BuildSettings): string {
  const outside = Array.isArray(b.outside) ? [...b.outside].sort() : (b.outside ?? []);
  return JSON.stringify([b.shellEscape, b.bibliography, b.biber ?? 'builtin', b.date, b.nativePrograms === true, outside, b.figures ?? 'memory']);
}

/** Whether kept pages were typeset as the document is about to be: the same main file, engine and build settings. */
export function sameDocument(a: LastPagesDocument, b: LastPagesDocument): boolean {
  return a.main === b.main && a.engine === b.engine && buildKey(a.build) === buildKey(b.build);
}

/**
 * The messages that show the pages again, from what a session has said of its document
 * (document-state.ts `replay`) or from a kept file: the shared objects, then the pages, with their
 * epochs counted from 0 (their order kept, so that each page still finds the objects of its own
 * epoch), after an `invalidated` that gives the page count and before one, at the next epoch,
 * that marks them all stale. Empty when there is no page.
 */
export function keptPages(messages: readonly SessionMessage[]): SessionMessage[] {
  const resources: ResourcesMessage[] = [];
  const pages = new Map<number, PageMessage>();
  let total: number | null = null;
  for (const m of messages) {
    if (m.type === 'resources') {
      const objects = m.objects.filter((o) => o.num >= 0);
      if (objects.length > 0) resources.push(objects.length === m.objects.length ? m : { ...m, objects });
    } else if (m.type === 'page') {
      const was = pages.get(m.index);
      if (!was || m.epoch >= was.epoch) pages.set(m.index, m);
    } else if (m.type === 'invalidated' && m.total !== undefined) total = m.total;
  }
  if (total !== null) for (const i of [...pages.keys()]) if (i >= total) pages.delete(i);
  if (pages.size === 0) return [];
  const count = total ?? Math.max(...pages.keys()) + 1;
  const epochs = [...pages.values(), ...resources].map((m) => m.epoch);
  const low = Math.min(...epochs);
  const high = Math.max(...epochs) - low;
  const shift = <M extends { epoch: number }>(m: M): M => (low === 0 ? m : { ...m, epoch: m.epoch - low });
  return [
    { type: 'invalidated', epoch: 0, from: 0, total: count },
    ...resources.map(shift),
    ...[...pages.values()].sort((a, b) => a.index - b.index).map(shift),
    { type: 'invalidated', epoch: high + 1, from: 0 },
  ];
}

/** What tells one set of kept pages from another: each page's index and epoch, and the count. */
function signature(messages: readonly SessionMessage[]): string {
  return messages.map((m) => (m.type === 'page' ? `${m.index}:${m.epoch}` : m.type === 'invalidated' ? `n${m.total ?? ''}` : '')).join(',');
}

// ---------------------------------------------------------------- keeping them

export interface LastPagesHost {
  /** The shown document's pages as its session has them now, with what they are typeset as and the project's root; null if there is no session. */
  snapshot(): { root: string; doc: LastPagesDocument; messages: SessionMessage[] } | null;
  save(root: string, pages: LastPages): Promise<void>;
}

export class LastPagesKeeper {
  readonly #host: LastPagesHost;
  readonly #first: number;
  readonly #every: number;
  #pending: { root: string; pages: LastPages; sig: string } | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #savedAt = -Infinity;
  #saved = '';

  constructor(host: LastPagesHost, timing: { first?: number; every?: number } = {}) {
    this.#host = host;
    this.#first = timing.first ?? KEEP_FIRST_MS;
    this.#every = timing.every ?? KEEP_EVERY_MS;
  }

  /** A run of the shown document settled: keep its pages soon, if they are not the ones kept. */
  settled(): void {
    const s = this.#host.snapshot();
    if (!s) return;
    const messages = keptPages(s.messages);
    if (messages.length === 0) return;
    // (from the session's own epochs, which only increase: counted from 0, two runs could look alike)
    const sig = `${s.root}\n${s.doc.main}\n${s.doc.engine}\n${signature(s.messages)}`;
    if (sig === this.#saved) {
      this.#pending = null;
      return;
    }
    this.#pending = { root: s.root, pages: { doc: s.doc, messages }, sig };
    if (this.#timer) return;
    const wait = Math.max(this.#first, this.#every - (Date.now() - this.#savedAt));
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.flush();
    }, wait);
  }

  /** Keep what is waiting now (the window is closing). */
  flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const p = this.#pending;
    this.#pending = null;
    if (!p) return;
    this.#savedAt = Date.now();
    this.#saved = p.sig;
    void this.#host.save(p.root, p.pages).catch(() => undefined);
  }

  /** Another project: nothing waiting is kept, and the next settled run is kept whatever was before. */
  reset(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#pending = null;
    this.#saved = '';
  }
}

// ---------------------------------------------------------------- the mark

/**
 * A quiet mark over the preview while a page from the last session is in view: the pages
 * `0 … total-1` are the last session's until the new session delivers each (`receive`), or the
 * page count drops below it. Gone for good once none is left, or another document is shown.
 */
export class LastSessionMark {
  readonly element: HTMLElement;
  /** Indices still showing the last session's page, or null when none is. */
  #old: Set<number> | null = null;
  /** Epochs above this are the new session's. */
  #floor = -1;
  #range: { first: number; last: number } | null = null;

  constructor() {
    this.element = h(
      'div',
      { class: 'last-session', 'data-testid': 'last-session', hidden: true, title: 'These pages are from the last time the project was open. Each is replaced as it is typeset again.' },
      'From the last session',
    );
  }

  /** The last session's `total` pages are shown, at epochs up to `floor`. */
  shown(total: number, floor: number): void {
    this.#old = new Set(Array.from({ length: total }, (_, i) => i));
    this.#floor = floor;
    this.element.dataset['at'] = String(Date.now());
    this.#update();
  }

  /** A message for the panes: a page of the new session replaces its index; a smaller page count drops the rest. */
  receive(m: SessionMessage): void {
    const old = this.#old;
    if (!old) return;
    if (m.type === 'page' && m.epoch > this.#floor) old.delete(m.index);
    else if ((m.type === 'invalidated' && m.epoch > this.#floor && m.total !== undefined) || (m.type === 'status' && m.phase === 'settled' && m.total !== undefined && m.epoch > this.#floor)) {
      const total = m.total!;
      for (const i of [...old]) if (i >= total) old.delete(i);
    } else return;
    this.#update();
  }

  /** The pages in view (the preview's `view`). */
  view(range: { first: number; last: number } | null): void {
    this.#range = range;
    this.#update();
  }

  clear(): void {
    this.#old = null;
    this.#update();
  }

  /** Whether a page from the last session is still shown anywhere (tests). */
  get active(): boolean {
    return this.#old !== null;
  }

  #update(): void {
    const old = this.#old;
    if (old && old.size === 0) this.#old = null;
    let inView = false;
    if (this.#old) {
      const r = this.#range;
      if (!r) inView = true;
      else for (let i = r.first; i <= r.last && !inView; i++) inView = this.#old.has(i);
    }
    this.element.hidden = !inView;
  }
}
