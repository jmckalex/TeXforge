/**
 * De-duplication of the session's re-sends: the receiving half, in the window (session-link.ts,
 * one per port; handover/perf-app.md, "De-duplication").
 *
 * It sits where the core's port delivers messages, before anything else looks at them (the
 * session link's epoch shift included), and gives back the session message each one stands for:
 * a `same-page` marker becomes the last full page held for its index with the marker's epoch,
 * label, box, versions and provisional flag; a `same-sync` the last Sync with the marker's
 * epoch. So the viewer, the inspector and the shell see what they see today.
 *
 * It keeps the last full page and Sync per index on its own, whatever the viewer does with its
 * copies; they are the objects the viewer holds anyway, so the cost is at most one set of page
 * payloads for pages the viewer has let go. It forgets at the points the sending half does
 * (core/dedup.ts): a `dedup-reset` marker, and an `invalidated` message with a `total`.
 *
 * Create one per port: a new connection (a reloaded window, a restarted core) starts empty on
 * both sides.
 */

import type { Page, SessionMessage, Sync } from '@texforge/protocol';
import { forgetFrom, isMarker, type LinkMessage } from '../shared/dedup-link.ts';

export interface ReceiveStats {
  samePages: number;
  sameSyncs: number;
  /** Markers for an index with nothing held: cannot happen when both halves are wired; dropped. */
  missing: number;
}

export class ReceiveDedup {
  readonly #pages = new Map<number, Page>();
  readonly #syncs = new Map<number, Sync>();
  readonly stats: ReceiveStats = { samePages: 0, sameSyncs: 0, missing: 0 };

  /**
   * The session message `m` stands for, or null when there is none (a `dedup-reset`, or a marker
   * for an index with nothing held, which is counted in `stats.missing`).
   */
  incoming(m: LinkMessage): SessionMessage | null {
    if (isMarker(m)) {
      if (m.type === 'dedup-reset') {
        this.#pages.clear();
        this.#syncs.clear();
        return null;
      }
      if (m.type === 'same-page') {
        const last = this.#pages.get(m.index);
        if (!last) {
          this.stats.missing++;
          return null;
        }
        const page: Page = { type: 'page', index: m.index, epoch: m.epoch, label: m.label, box: m.box, output: last.output, versions: m.versions };
        if (m.provisional) page.provisional = true;
        this.#pages.set(m.index, page);
        this.stats.samePages++;
        return page;
      }
      const last = this.#syncs.get(m.index);
      if (!last) {
        this.stats.missing++;
        return null;
      }
      const sync: Sync = { type: 'sync', index: m.index, epoch: m.epoch, records: last.records, files: last.files };
      this.#syncs.set(m.index, sync);
      this.stats.sameSyncs++;
      return sync;
    }
    if (m.type === 'page') this.#pages.set(m.index, m);
    else if (m.type === 'sync') this.#syncs.set(m.index, m);
    else if (m.type === 'invalidated' && m.total !== undefined) forgetFrom(m.total, this.#pages, this.#syncs);
    return m;
  }
}
