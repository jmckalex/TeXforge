/**
 * A limit by memory on the sessions the windows keep (docs/11 §2, "Memory"). Every window keeps a
 * session for each of the last documents it has shown (renderer/document-sessions.ts, at most
 * KEPT_DOCUMENTS), all in the one core process. Main asks the core what each session holds; when
 * the total passes the budget, hidden sessions go, the one shown least recently first, across all
 * windows, until it is within. A shown document's session never goes.
 *
 * The figure is each session's own (protocol `SessionMemory`: the engine's linear memory and the
 * checkpoint store's slabs), not the core process's resident size: that also holds what every
 * session shares (formats, the TeX tree, fonts read), and on macOS it falls only some time after a
 * session has gone, so judging by it would let one session go after another for the same excess.
 */

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

/** The budget is this fraction of the machine's memory, within the bounds below. */
export const BUDGET_FRACTION = 1 / 4;
export const BUDGET_MIN = 1 * GiB;
export const BUDGET_MAX = 8 * GiB;

/** How often main asks while some window has a hidden session. */
export const MEMORY_POLL_MS = 5000;

/**
 * The budget for every window's sessions together: a quarter of the machine's memory, at least
 * 1 GiB and at most 8 GiB. `TEXFORGE_SESSION_BUDGET_MB` sets it (tests).
 */
export function sessionBudget(totalmem: number, env: Readonly<Record<string, string | undefined>> = process.env): number {
  const set = Number(env.TEXFORGE_SESSION_BUDGET_MB);
  if (env.TEXFORGE_SESSION_BUDGET_MB && Number.isFinite(set) && set >= 0) return set * MiB;
  return Math.min(BUDGET_MAX, Math.max(BUDGET_MIN, Math.floor(totalmem * BUDGET_FRACTION)));
}

/** A window's session as main knows it, with the bytes the core last reported for it. */
export interface KeptSession {
  /** The connection id (main's core-host.ts). */
  id: number;
  window: number;
  slot: number;
  bytes: number;
  /** Its document is the one its window shows. */
  shown: boolean;
  /** When its document was last shown (a count across windows; 0 if never). */
  shownAt: number;
}

/**
 * The hidden sessions to let go so that the total is within `budget`, the one shown least
 * recently first. Sessions that hold nothing (not yet opened) are not worth losing.
 */
export function overBudget(sessions: readonly KeptSession[], budget: number): KeptSession[] {
  let total = 0;
  for (const s of sessions) total += s.bytes;
  const out: KeptSession[] = [];
  if (total <= budget) return out;
  const hidden = sessions.filter((s) => !s.shown && s.bytes > 0).sort((a, b) => a.shownAt - b.shownAt);
  for (const s of hidden) {
    if (total <= budget) break;
    out.push(s);
    total -= s.bytes;
  }
  return out;
}
