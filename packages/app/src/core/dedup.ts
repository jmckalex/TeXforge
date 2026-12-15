/**
 * De-duplication of the session's re-sends on one window's connection: the sending half, in the
 * core process (core/main.ts, one per connection; handover/perf-app.md, "De-duplication").
 *
 * The session sends a page (and its Sync) again whenever a pass reaches it, even when the bytes
 * are the ones it sent before: 44–99 % of the pages a key brings are identical (measured on a
 * build of 9d7b6d9: article 51 %, book 96 %, the PDF-figures document 99 %). The window already
 * skips assembling and drawing them, but each still costs a structured clone here, a
 * deserialisation and a dispatch there.
 *
 * Per page index this keeps a copy of the payload last sent on this connection (the page's
 * `output`; for a Sync its records and file list). A page whose payload is byte for byte the
 * same goes out as a `same-page` marker carrying only what may differ (epoch, label, box,
 * versions, the provisional flag); a Sync as a `same-sync` marker. The receiving half
 * (`renderer/dedup-receive.ts`) keeps the last full message per index and rebuilds the message
 * the session sent, so everything above the link sees exactly what it sees today. The marker
 * types are the app's transport, not the session protocol (docs/03 is unchanged).
 *
 * What would make the window's copy differ from what this remembers, and what is done about it:
 *  - a new session on the connection (the client's `open`): everything is forgotten, and a
 *    `dedup-reset` marker goes out first, so the receiver forgets at the same point in the stream
 *    (messages of the old session still in flight are resolved against the old copies);
 *  - fewer pages (`invalidated` with a `total`): indexes from `total` on are forgotten, here when
 *    the message is sent and there when it is received, which is the same point in the stream;
 *  - a new connection (a reloaded window, a restarted core): a new instance on both sides;
 *  - the session changing an array after sending it: this keeps its own copy of what went out
 *    (the port copied it too), never the session's array.
 * Pages marked stale (`invalidated` from a page) keep their content in the window, so they are
 * not forgotten: an identical page after an invalidation is exactly the re-send to save.
 *
 * Why a copy and not a hash: the comparison sits in front of every post, the edited page's
 * included, and a byte comparison is about 15 times faster than SHA-256 (34 KB: 0.6 µs against
 * 10 µs on the development machine, an Apple-silicon Mac). The copy is made only when the payload
 * changed. Memory: one copy of the document's page payloads and Syncs, as the window holds
 * (`stats.heldBytes`; the 74-page article about 3 MB). Rerun with
 * `node packages/app/test/perf/dedup-bench.ts`.
 */

import { Buffer } from 'node:buffer';

import type { ClientMessage, Page, SessionMessage, Sync } from '@texforge/protocol';
import { forgetFrom, type LinkMessage, type SamePage } from '../shared/dedup-link.ts';

export type { DedupMarker, LinkMessage, SamePage, SameSync, DedupReset } from '../shared/dedup-link.ts';

export interface DedupStats {
  pages: number;
  samePages: number;
  syncs: number;
  sameSyncs: number;
  /** Payload bytes not sent. */
  savedBytes: number;
  /** Time spent comparing and copying, ms. */
  compareMs: number;
  /** Payload bytes held for comparison now. */
  heldBytes: number;
}

/**
 * A payload as compared: everything but the bytes, framed in a string (with lengths, so that no
 * two different payloads give the same string and bytes), and the byte arrays themselves.
 */
export interface Payload {
  head: string;
  parts: Uint8Array[];
  bytes: number;
}

const now = (): number => performance.now();

function view(a: ArrayBufferView): Uint8Array {
  return a instanceof Uint8Array ? a : new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

/** A page's output as compared (its arrays are the message's own, not copies). */
export function pagePayload(output: Page['output']): Payload {
  if (output.kind === 'pdf-objects') {
    const parts = output.own.map((o) => view(o.bytes));
    const head = `pdf-objects|${output.page}|${output.parent}|${output.inherited.length}:${output.inherited}|${output.needs.join(',')}|${output.own.map((o, i) => `${o.num}:${parts[i]!.byteLength}`).join(';')}`;
    return { head, parts, bytes: parts.reduce((n, p) => n + p.byteLength, 0) };
  }
  if (output.kind === 'pdf-file') {
    const b = view(output.bytes);
    return { head: `pdf-file|${output.pageInFile}|${b.byteLength}`, parts: [b], bytes: b.byteLength };
  }
  const b = view(output.svg);
  return { head: `svg|${b.byteLength}`, parts: [b], bytes: b.byteLength };
}

/** A Sync's records and file list as compared. */
export function syncPayload(m: Pick<Sync, 'records' | 'files'>): Payload {
  const b = view(m.records);
  return { head: `sync|${m.files.length}|${m.files.map((f) => `${f.length}:${f}`).join('')}|${b.byteLength}`, parts: [b], bytes: b.byteLength };
}

/** Whether two payloads are the same, byte for byte. */
export function samePayload(a: Payload, b: Payload): boolean {
  if (a.head !== b.head || a.parts.length !== b.parts.length) return false;
  for (let i = 0; i < a.parts.length; i++) {
    const x = a.parts[i]!;
    const y = b.parts[i]!;
    if (x.byteLength !== y.byteLength || !Buffer.from(x.buffer, x.byteOffset, x.byteLength).equals(y)) return false;
  }
  return true;
}

/** A payload whose arrays are copies, to keep. */
function kept(p: Payload): Payload {
  return { head: p.head, parts: p.parts.map((x) => x.slice()), bytes: p.bytes };
}

export class SendDedup {
  readonly #pages = new Map<number, Payload>();
  readonly #syncs = new Map<number, Payload>();
  #resetPending = false;
  readonly stats: DedupStats = { pages: 0, samePages: 0, syncs: 0, sameSyncs: 0, savedBytes: 0, compareMs: 0, heldBytes: 0 };

  /**
   * A message from the client, as the connection received it. An `open` starts a new session:
   * everything is forgotten, and the next message out is preceded by a `dedup-reset`.
   */
  incoming(m: ClientMessage | unknown): void {
    if (typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'open') this.reset();
  }

  /** Forgets everything; the receiver is told before the next message. */
  reset(): void {
    this.#pages.clear();
    this.#syncs.clear();
    this.stats.heldBytes = 0;
    this.#resetPending = true;
  }

  /**
   * What to put on the wire for `m`, in order: a `dedup-reset` if one is due, then the message
   * itself or its marker.
   */
  outgoing(m: SessionMessage): LinkMessage[] {
    const out: LinkMessage[] = [];
    if (this.#resetPending) {
      this.#resetPending = false;
      out.push({ type: 'dedup-reset' });
    }
    out.push(this.#one(m));
    return out;
  }

  /** Whether `p` is what was last sent for `index` in `held`; if not, keeps a copy of it. */
  #same(held: Map<number, Payload>, index: number, p: Payload): boolean {
    const t0 = now();
    const was = held.get(index);
    const same = was !== undefined && samePayload(was, p);
    if (!same) {
      held.set(index, kept(p));
      this.stats.heldBytes += p.bytes - (was?.bytes ?? 0);
    }
    this.stats.compareMs += now() - t0;
    return same;
  }

  #one(m: SessionMessage): LinkMessage {
    if (m.type === 'page') {
      this.stats.pages++;
      const p = pagePayload(m.output);
      if (!this.#same(this.#pages, m.index, p)) return m;
      this.stats.samePages++;
      this.stats.savedBytes += p.bytes;
      const marker: SamePage = { type: 'same-page', index: m.index, epoch: m.epoch, label: m.label, box: m.box, versions: m.versions };
      if (m.provisional) marker.provisional = true;
      return marker;
    }
    if (m.type === 'sync') {
      this.stats.syncs++;
      const p = syncPayload(m);
      if (!this.#same(this.#syncs, m.index, p)) return m;
      this.stats.sameSyncs++;
      this.stats.savedBytes += p.bytes;
      return { type: 'same-sync', index: m.index, epoch: m.epoch };
    }
    if (m.type === 'invalidated' && m.total !== undefined) {
      for (const held of [this.#pages, this.#syncs]) for (const [i, p] of held) if (i >= m.total) this.stats.heldBytes -= p.bytes;
      forgetFrom(m.total, this.#pages, this.#syncs);
    }
    return m;
  }
}
