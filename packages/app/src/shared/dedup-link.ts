/**
 * The markers of the de-duplicated link between the core and a window (core/dedup.ts sends them,
 * renderer/dedup-receive.ts turns them back into session messages). The app's transport, not the
 * session protocol (handover/perf-app.md, "De-duplication").
 *
 * No Node or DOM APIs.
 */

import type { SessionMessage } from '@texforge/protocol';

/** A page whose output is the one last sent for its index; what may differ travels with it. */
export interface SamePage {
  type: 'same-page';
  index: number;
  epoch: number;
  label: string;
  box: [number, number, number, number];
  versions: Record<string, number>;
  provisional?: true;
}

/** A Sync whose records and files are the ones last sent for its index. */
export interface SameSync {
  type: 'same-sync';
  index: number;
  epoch: number;
}

/** Forget every remembered message (sent first after the client opened a new session). */
export interface DedupReset {
  type: 'dedup-reset';
}

export type DedupMarker = SamePage | SameSync | DedupReset;

/** What travels on the link: a session message or a marker. */
export type LinkMessage = SessionMessage | DedupMarker;

const MARKERS = new Set(['same-page', 'same-sync', 'dedup-reset']);

export function isMarker(m: unknown): m is DedupMarker {
  return typeof m === 'object' && m !== null && MARKERS.has((m as { type?: unknown }).type as string);
}

/** Forgets indexes ≥ `total` (the document has fewer pages): both halves do it at the same message. */
export function forgetFrom(total: number, ...maps: Array<Map<number, unknown>>): void {
  for (const map of maps) for (const i of [...map.keys()]) if (i >= total) map.delete(i);
}
