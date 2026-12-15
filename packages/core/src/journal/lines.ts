/**
 * The line reader of docs/04 §4.1, shared by the VFS (which serves `readLine`) and the journal
 * (which decides whether a recorded read would still be answered the same way, docs/05 §4.3).
 *
 * As web2c's `input_line`: a line ends at LF, CR LF, or a CR not followed by LF; the last line of
 * a file may have no terminator. To tell CR from CR LF the reader looks at the byte after a CR
 * without consuming it, so a line ended by a bare CR depends on that byte too.
 */

export type LineScan =
  | { kind: 'eof' }
  /** The line's content is longer than the caller's buffer; nothing is consumed. */
  | { kind: 'overlong' }
  /** Content is [s, t), the terminator [t, e); t === e for a last line without one. */
  | { kind: 'line'; t: number; e: number };

const EOF: LineScan = { kind: 'eof' };
const OVERLONG: LineScan = { kind: 'overlong' };

const LF = 10;
const CR = 13;

/** Read one line of `bytes[0, length)` starting at `s`, for a buffer of `cap` bytes. */
export function scanLine(bytes: Uint8Array, length: number, s: number, cap: number): LineScan {
  if (s >= length) return EOF;
  const limit = Math.min(length, s + cap + 1);
  let t = s;
  while (t < limit) {
    const c = bytes[t];
    if (c === LF || c === CR) break;
    t++;
  }
  if (t - s > cap) return OVERLONG;
  if (t === length) return { kind: 'line', t, e: t };
  if (bytes[t] === CR && t + 1 < length && bytes[t + 1] === LF) return { kind: 'line', t, e: t + 2 };
  return { kind: 'line', t, e: t + 1 };
}

/**
 * The exclusive end of the bytes a read's answer depends on, the file's length counting as a byte
 * at its end. A change whose first differing byte is at or beyond this leaves the answer as it was.
 *
 * - line ended by LF or CR LF: `e`;
 * - line ended by a bare CR: `e + 1` (the reader looked at byte `e` to rule out CR LF);
 * - last line without a terminator (`t === e`): `e + 1` (it ended because the file did);
 * - overlong: `s + cap + 1` (no terminator among the bytes the reader looked at);
 * - end of file at `p`: `p + 1`.
 */
export function reach(s: number, scan: LineScan, cap: number, bytesAtT?: number): number {
  switch (scan.kind) {
    case 'eof':
      return s + 1;
    case 'overlong':
      return s + cap + 1;
    case 'line':
      if (scan.t === scan.e) return scan.e + 1;
      if (scan.e === scan.t + 1 && bytesAtT === CR) return scan.e + 1;
      return scan.e;
  }
}
