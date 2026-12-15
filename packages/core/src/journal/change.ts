/**
 * A change of one file's bytes, described the way the journal's validity checks need it
 * (docs/05 §4.2–4.3).
 */

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether a[from, to) equals b[from, to). */
export function sameRange(a: Uint8Array, b: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A change of one file from `old` to `next`.
 *
 * `d` is the first byte at which the two differ: bytes [0, d) are identical, and either both have
 * a byte at d and they differ, or exactly one of them ends at d. `delta` is the change in length.
 * When `delta` is 0, bytes from `oldEnd` on are identical at identical offsets (an upper bound on
 * the end of the changed region, used only to stop scanning early).
 */
export interface ByteChange {
  old: Uint8Array;
  next: Uint8Array;
  d: number;
  delta: number;
  oldEnd: number;
}

/**
 * Describe the change from `old` to `next`, or null if they are equal. `start` is an offset below
 * which the caller knows they agree (the first edit's `from`); `end`, if given, an offset from which
 * they agree when the lengths are equal (the last edit's `to`).
 */
export function describeChange(old: Uint8Array, next: Uint8Array, start = 0, end?: number): ByteChange | null {
  const min = Math.min(old.length, next.length);
  let d = Math.min(start, min);
  while (d < min && old[d] === next[d]) d++;
  if (d === min && old.length === next.length) return null;
  const delta = next.length - old.length;
  let oldEnd = old.length;
  if (delta === 0) {
    if (end !== undefined) oldEnd = Math.max(d, Math.min(end, old.length));
    else while (oldEnd > d && old[oldEnd - 1] === next[oldEnd - 1]) oldEnd--;
  }
  return { old, next, d, delta, oldEnd };
}
