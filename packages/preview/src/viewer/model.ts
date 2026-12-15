/**
 * What the viewer knows about the document, from the session's messages (docs/03 §3–5): for each
 * page index the newest `Page` received, its staleness, its sync records; the page count; the
 * shared objects (kept here by number and epoch as well, to tell whether a re-sent page changed
 * and to seed a restarted worker).
 *
 * Staleness (docs/03 §5): a page whose epoch is older than the current epoch and whose index is at
 * or after the `from` of an invalidation newer than the page is stale. (The document's rule, "at or
 * after the last `Invalidated.from`", is the same thing when every invalidation starts at or
 * before the first page not yet replaced, which a conforming session guarantees; keeping each
 * invalidation makes the model right without relying on it.) Stale pages are drawn as they are,
 * with a marker. When `Invalidated.total` or a `settled` status shows fewer pages, the surplus is
 * dropped.
 *
 * A page marked `provisional` refers to objects the engine has not written yet (pgf writes some
 * dictionaries only at the end of the document). It is drawn, as far as it can be, and stale
 * whatever its epoch, until the session sends it again without the flag.
 *
 * Content versions. A page re-sent with a new epoch but the same objects (the common case: a
 * keystroke re-typesets every later page, and most come out the same) keeps its content version,
 * so its bitmaps stay valid and nothing is drawn again; only its state changes.
 *
 * No DOM, no MuPDF.
 */
import type { Page, PdfObject, SessionMessage, Sync } from '@texforge/protocol';
import { ResourceStore } from '../raster/store.ts';
import { pageGeometry, sameGeometry, type PageGeometry } from './geometry.ts';

export interface HeldPage {
  index: number;
  page: Page;
  epoch: number;
  /** Changes only when what the page draws changes. */
  version: number;
  geometry: PageGeometry;
  /** The sync records that belong to this content version, if they have arrived. */
  sync: Sync | null;
  /** The page failed to typeset or to draw; the last good bitmap stays, with a badge. */
  error: string | null;
}

export type ModelEvent =
  /** A page arrived. `changed`: its content version is new. `resized`: its geometry differs from before. */
  | { kind: 'page'; index: number; changed: boolean; resized: boolean }
  /** Staleness may have changed for pages at or after `from`. */
  | { kind: 'stale'; from: number }
  | { kind: 'count'; count: number; previous: number }
  | { kind: 'sync'; index: number }
  | { kind: 'error'; index: number }
  | { kind: 'resources'; epoch: number; objects: PdfObject[] };

interface Invalidation {
  epoch: number;
  from: number;
}

export class DocumentModel {
  readonly store = new ResourceStore();
  /** The newest epoch seen in any message. */
  epoch = -1;
  /** The page count the session last gave, if any. */
  total: number | null = null;
  phase: string | null = null;
  readonly #pages = new Map<number, HeldPage>();
  #invalidations: Invalidation[] = [];
  #nextVersion = 1;
  /** Sync records that arrived before their page (allowed: they may trail, but a session may also lead). */
  readonly #pendingSync = new Map<number, Sync>();

  page(index: number): HeldPage | undefined {
    return this.#pages.get(index);
  }

  pages(): IterableIterator<HeldPage> {
    return this.#pages.values();
  }

  /** Pages the layout shows: the session's count, or more if pages beyond it have arrived. */
  get count(): number {
    let max = -1;
    for (const i of this.#pages.keys()) if (i > max) max = i;
    return Math.max(this.total ?? 0, max + 1);
  }

  /** The first index made stale for a page of `epoch`: the least `from` of the invalidations newer than it. */
  staleFrom(epoch: number): number {
    let from = Infinity;
    for (const inv of this.#invalidations) if (inv.epoch > epoch && inv.from < from) from = inv.from;
    return from;
  }

  /** Stale: superseded by an invalidation newer than the page, or provisional (docs/03 §5). */
  isStale(index: number): boolean {
    const p = this.#pages.get(index);
    if (p === undefined) return false;
    return p.page.provisional === true || (p.epoch < this.epoch && index >= this.staleFrom(p.epoch));
  }

  /** Epochs of the pages held, plus the current one: what shared-object versions must survive. */
  liveEpochs(): number[] {
    const s = new Set<number>([this.epoch]);
    for (const p of this.#pages.values()) s.add(p.epoch);
    return [...s];
  }

  /** Gives a page a new content version although its message is the same (shared objects it lacked have arrived). */
  bump(index: number): boolean {
    const p = this.#pages.get(index);
    if (!p) return false;
    p.version = this.#nextVersion++;
    return true;
  }

  /** Marks a page as failed (a drawing error); cleared when a new version arrives. */
  setError(index: number, message: string | null): boolean {
    const p = this.#pages.get(index);
    if (!p || p.error === message) return false;
    p.error = message;
    return true;
  }

  apply(m: SessionMessage): ModelEvent[] {
    const events: ModelEvent[] = [];
    if ('epoch' in m && m.epoch > this.epoch) this.epoch = m.epoch;
    switch (m.type) {
      case 'resources':
        this.store.add(m.epoch, m.objects);
        events.push({ kind: 'resources', epoch: m.epoch, objects: m.objects });
        break;
      case 'invalidated': {
        const previous = this.count;
        this.#invalidations.push({ epoch: m.epoch, from: m.from });
        this.#compactInvalidations();
        events.push({ kind: 'stale', from: m.from });
        if (m.total !== undefined) this.#setTotal(m.total, previous, events);
        break;
      }
      case 'page':
        this.#page(m, events);
        break;
      case 'sync':
        this.#sync(m, events);
        break;
      case 'status': {
        this.phase = m.phase;
        if (m.epoch < this.epoch) break;
        if (m.phase === 'settled' && m.total !== undefined) this.#setTotal(m.total, this.count, events);
        if (m.phase === 'failed') {
          // The run stopped: the first page it did not replace failed to typeset.
          const first = [...this.#pages.values()].filter((p) => this.isStale(p.index)).sort((a, b) => a.index - b.index)[0];
          if (first && this.setError(first.index, m.detail ?? 'the run stopped')) events.push({ kind: 'error', index: first.index });
        }
        break;
      }
      case 'diagnostics':
        if (m.epoch < this.epoch) break;
        for (const d of m.items) {
          if (!d.fatal || d.page === undefined) continue;
          if (this.isStale(d.page) && this.setError(d.page, d.message)) events.push({ kind: 'error', index: d.page });
        }
        break;
      default:
        break;
    }
    return events;
  }

  #setTotal(total: number, previous: number, events: ModelEvent[]): void {
    this.total = total;
    for (const i of [...this.#pages.keys()]) {
      if (i >= total) {
        this.#pages.delete(i);
        this.#pendingSync.delete(i);
      }
    }
    const count = this.count;
    if (count !== previous) events.push({ kind: 'count', count, previous });
  }

  #page(m: Page, events: ModelEvent[]): void {
    const previous = this.count;
    const old = this.#pages.get(m.index);
    const geometry = old && samePageOutput(old, m, this.store) ? old.geometry : pageGeometry(m);
    const same = old !== undefined && geometry === old.geometry;
    const held: HeldPage = {
      index: m.index,
      page: m,
      epoch: m.epoch,
      version: same ? old.version : this.#nextVersion++,
      geometry,
      // Records for the same content stay until newer ones arrive (lines may have moved in the source, not on the page).
      sync: same ? old.sync : null,
      error: null,
    };
    this.#pages.set(m.index, held);
    const pending = this.#pendingSync.get(m.index);
    if (pending && pending.epoch === m.epoch) {
      held.sync = pending;
      this.#pendingSync.delete(m.index);
    }
    events.push({ kind: 'page', index: m.index, changed: !same, resized: old !== undefined && !sameGeometry(old.geometry, geometry) });
    if (old && (old.epoch !== m.epoch || old.page.provisional !== m.provisional)) events.push({ kind: 'stale', from: m.index });
    const count = this.count;
    if (count !== previous) events.push({ kind: 'count', count, previous });
  }

  #sync(m: Sync, events: ModelEvent[]): void {
    const p = this.#pages.get(m.index);
    if (p && p.epoch === m.epoch) {
      p.sync = m;
      events.push({ kind: 'sync', index: m.index });
    } else if (!p || m.epoch > p.epoch) this.#pendingSync.set(m.index, m);
  }

  /** Invalidations older than every page held, and than the current epoch, no longer matter. */
  #compactInvalidations(): void {
    let oldest = this.epoch;
    for (const p of this.#pages.values()) if (p.epoch < oldest) oldest = p.epoch;
    this.#invalidations = this.#invalidations.filter((inv) => inv.epoch > oldest);
  }
}

/** Whether a re-sent page draws exactly what the held one draws (objects, shared objects as resolved, geometry inputs). */
export function samePageOutput(old: HeldPage, m: Page, store: ResourceStore): boolean {
  const a = old.page.output;
  const b = m.output;
  if (a.kind !== b.kind || old.page.box.some((v, i) => v !== m.box[i])) return false;
  if (a.kind === 'svg' && b.kind === 'svg') return sameBytes(a.svg, b.svg);
  if (a.kind === 'pdf-file' && b.kind === 'pdf-file') return a.pageInFile === b.pageInFile && sameBytes(a.bytes, b.bytes);
  if (a.kind !== 'pdf-objects' || b.kind !== 'pdf-objects') return false;
  if (a.page !== b.page || a.parent !== b.parent || a.inherited !== b.inherited) return false;
  if (a.own.length !== b.own.length || a.needs.length !== b.needs.length) return false;
  for (let i = 0; i < a.own.length; i++) {
    if (a.own[i]!.num !== b.own[i]!.num || !sameBytes(a.own[i]!.bytes, b.own[i]!.bytes)) return false;
  }
  for (let i = 0; i < a.needs.length; i++) {
    const n = a.needs[i]!;
    if (n !== b.needs[i]) return false;
    const was = store.resolve(n, old.epoch);
    const is = store.resolve(n, m.epoch);
    if (was !== is && (!was || !is || !sameBytes(was.bytes, is.bytes))) return false;
  }
  return true;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
