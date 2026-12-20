/**
 * What a session has told the window about its document, kept so that the document can be shown
 * again at once after another one was (documents.ts). The messages are kept as they came, in
 * order, and compacted to what the panes need to show the document as it stands:
 *
 * - the newest `page` of each index (those past the newest known page count dropped), and the
 *   newest `sync` of each index not older than its page;
 * - every version of a shared object (`resources`, numbers ≥ 0) that a kept page, or the newest
 *   epoch, can reach: the newest version not later than its epoch, as the preview resolves them
 *   (preview/raster/store.ts);
 * - the `invalidated` messages newer than the oldest kept page (they say which pages are stale);
 * - the newest `structure`, `destinations`, `names` and `status`;
 * - the diagnostics merged into one message that replaces them all (`from: 0`).
 *
 * Logs (resources below zero) and replies are not kept: they answer the window's requests.
 * `replay` gives the kept messages, after an `invalidated` from page 0 at the oldest epoch kept,
 * which marks whatever the panes showed before as stale and sets the page count.
 */

import type { Diagnostic, PdfObject, SessionMessage } from '@texforge/protocol';

type Kept = Exclude<SessionMessage, { type: 'forward' | 'inverse' | 'export' | 'definition' }>;

/** Compact after this many messages (and on each settled status). */
const COMPACT_EVERY = 400;

export class DocumentState {
  #log: Kept[] = [];
  #since = 0;
  /** The diagnostics as they stand (Diagnostics.from applied). */
  #diagnostics: Diagnostic[] = [];
  /** The newest page count known (an `invalidated` or a settled `status` with `total`). */
  #total: number | null = null;

  record(m: SessionMessage): void {
    switch (m.type) {
      case 'forward':
      case 'inverse':
      case 'export':
      case 'definition':
        return;
      case 'resources': {
        const objects = m.objects.filter((o) => o.num >= 0);
        if (objects.length === 0) return;
        this.#push(objects.length === m.objects.length ? m : { ...m, objects });
        return;
      }
      case 'diagnostics':
        this.#diagnostics = m.from === 0 ? [...m.items] : [...this.#diagnostics.filter((d) => (d.order ?? -1) < m.from), ...m.items];
        this.#push(m);
        return;
      case 'invalidated':
        if (m.total !== undefined) this.#total = m.total;
        this.#push(m);
        return;
      case 'status':
        if (m.phase === 'settled' && m.total !== undefined) this.#total = m.total;
        this.#push(m);
        if (m.phase === 'settled') this.compact();
        return;
      default:
        this.#push(m);
    }
  }

  #push(m: Kept): void {
    this.#log.push(m);
    if (++this.#since >= COMPACT_EVERY) this.compact();
  }

  /** Nothing kept yet. */
  get empty(): boolean {
    return this.#log.length === 0;
  }

  /** The messages that show the document as it stands, oldest first (see above). */
  replay(): SessionMessage[] {
    this.compact();
    if (this.#log.length === 0) return [];
    const first = this.#log.reduce((min, m) => ('epoch' in m ? Math.min(min, m.epoch) : min), Infinity);
    const epoch = Number.isFinite(first) ? first : 0;
    const total = this.#total ?? this.#log.reduce((n, m) => (m.type === 'page' ? Math.max(n, m.index + 1) : n), 0);
    return [{ type: 'invalidated', epoch, from: 0, total }, ...this.#log];
  }

  compact(): void {
    this.#since = 0;
    const log = this.#log;
    // newest of each kind, by position
    const pageAt = new Map<number, number>();
    const syncAt = new Map<number, number>();
    let structureAt = -1;
    let destinationsAt = -1;
    let namesAt = -1;
    let statusAt = -1;
    let diagnosticsAt = -1;
    let newest = -Infinity;
    for (let i = 0; i < log.length; i++) {
      const m = log[i]!;
      if ('epoch' in m && m.epoch > newest) newest = m.epoch;
      if (m.type === 'page') pageAt.set(m.index, i);
      else if (m.type === 'sync') syncAt.set(m.index, i);
      else if (m.type === 'structure') structureAt = i;
      else if (m.type === 'destinations') destinationsAt = i;
      else if (m.type === 'names') namesAt = i;
      else if (m.type === 'status') statusAt = i;
      else if (m.type === 'diagnostics') diagnosticsAt = i;
    }
    const total = this.#total;
    const keep = new Set<number>();
    const pageEpoch = new Map<number, number>();
    for (const [index, i] of pageAt) {
      if (total !== null && index >= total) continue;
      keep.add(i);
      pageEpoch.set(index, (log[i] as { epoch: number }).epoch);
    }
    for (const [index, i] of syncAt) {
      const e = pageEpoch.get(index);
      if (e === undefined || (log[i] as { epoch: number }).epoch >= e) keep.add(i);
    }
    for (const i of [structureAt, destinationsAt, namesAt, statusAt]) if (i >= 0) keep.add(i);
    const oldestPage = pageEpoch.size > 0 ? Math.min(...pageEpoch.values()) : newest;
    let lastInvalidated = -1;
    for (let i = 0; i < log.length; i++) {
      const m = log[i]!;
      if (m.type !== 'invalidated') continue;
      lastInvalidated = i;
      if (m.epoch > oldestPage) keep.add(i);
    }
    if (pageEpoch.size === 0 && lastInvalidated >= 0) keep.add(lastInvalidated);

    // Shared objects: for each number, the versions some live epoch resolves to.
    const live = [...new Set([...pageEpoch.values(), newest])];
    const versions = new Map<number, Array<{ epoch: number; at: number }>>();
    for (let i = 0; i < log.length; i++) {
      const m = log[i]!;
      if (m.type !== 'resources') continue;
      for (const o of m.objects) {
        let v = versions.get(o.num);
        if (!v) versions.set(o.num, (v = []));
        v.push({ epoch: m.epoch, at: i });
      }
    }
    const wanted = new Set<string>();
    for (const [num, v] of versions) {
      v.sort((a, b) => a.epoch - b.epoch || a.at - b.at);
      for (const e of live) {
        let best: { epoch: number; at: number } | null = null;
        for (const x of v) if (x.epoch <= e) best = x;
        if (best) wanted.add(`${best.at}:${num}`);
      }
    }

    const next: Kept[] = [];
    for (let i = 0; i < log.length; i++) {
      const m = log[i]!;
      if (m.type === 'resources') {
        const objects: PdfObject[] = m.objects.filter((o) => wanted.has(`${i}:${o.num}`));
        if (objects.length > 0) next.push(objects.length === m.objects.length ? m : { ...m, objects });
      } else if (m.type === 'diagnostics') {
        if (i === diagnosticsAt) next.push({ type: 'diagnostics', epoch: m.epoch, from: 0, items: this.#diagnostics });
      } else if (keep.has(i)) next.push(m);
    }
    this.#log = next;
  }
}
