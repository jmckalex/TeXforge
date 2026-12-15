/**
 * A line diff for the change marks (handover/project-tools.md): Myers' O((N+M)·D) algorithm
 * after trimming the common head and tail, on lines interned to numbers. Pure; runs in the
 * renderer's tools worker (and directly for small texts in tests).
 *
 * Past `maxD` differences the middle is reported as one changed block: still right about which
 * lines differ in outline, never slow.
 */

export interface LineHunk {
  /** Old lines [aFrom, aTo), 0-based. */
  aFrom: number;
  aTo: number;
  /** New lines [bFrom, bTo), 0-based. */
  bFrom: number;
  bTo: number;
}

export type MarkKind = 'added' | 'changed' | 'deleted';

/**
 * A change in the new text's offsets: what the gutter shows and Revert puts back.
 * - added, changed: [from, to] covers the new lines (from the start of the first to the end of
 *   the last, line break excluded);
 * - deleted: from = to = the start of the line after the removed lines (the text's length when
 *   they were at the end).
 */
export interface ChangeHunk {
  kind: MarkKind;
  from: number;
  to: number;
  /** The old lines, joined with '\n' (no line break after the last). */
  old: string;
  /** 1-based number of the first old line (in HEAD's copy). */
  oldLine: number;
  /** Number of old lines. */
  oldLines: number;
}

export function splitLines(text: string): string[] {
  return text.split('\n');
}

/** The hunks between two lists of lines. */
export function diffLines(a: readonly string[], b: readonly string[], maxD = 4000): LineHunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return [];
  if (start === endA || start === endB) return [{ aFrom: start, aTo: endA, bFrom: start, bTo: endB }];

  // intern the middle lines
  const ids = new Map<string, number>();
  const intern = (s: string): number => {
    let v = ids.get(s);
    if (v === undefined) {
      v = ids.size;
      ids.set(s, v);
    }
    return v;
  };
  const A = new Int32Array(endA - start);
  const B = new Int32Array(endB - start);
  for (let i = start; i < endA; i++) A[i - start] = intern(a[i]!);
  for (let j = start; j < endB; j++) B[j - start] = intern(b[j]!);
  const N = A.length;
  const M = B.length;
  const max = Math.min(N + M, maxD);
  const off = max + 1;
  const V = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(V.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && V[off + k - 1]! < V[off + k + 1]!) ? V[off + k + 1]! : V[off + k - 1]! + 1;
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) {
        x++;
        y++;
      }
      V[off + k] = x;
      if (x >= N && y >= M) {
        found = d;
        break outer;
      }
    }
  }
  if (found < 0) return [{ aFrom: start, aTo: endA, bFrom: start, bTo: endB }];

  // walk back through the trace: one edit (a line inserted or deleted) per step
  const edits: LineHunk[] = [];
  let x = N;
  let y = M;
  for (let d = found; d > 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!);
    const pk = down ? k + 1 : k - 1;
    const px = v[off + pk]!;
    const py = px - pk;
    edits.push(down ? { aFrom: px, aTo: px, bFrom: py, bTo: py + 1 } : { aFrom: px, aTo: px + 1, bFrom: py, bTo: py });
    x = px;
    y = py;
  }
  edits.reverse();
  // adjacent edits make one hunk
  const out: LineHunk[] = [];
  for (const e of edits) {
    const last = out[out.length - 1];
    if (last && last.aTo === e.aFrom + start && last.bTo === e.bFrom + start) {
      last.aTo = e.aTo + start;
      last.bTo = e.bTo + start;
    } else out.push({ aFrom: e.aFrom + start, aTo: e.aTo + start, bFrom: e.bFrom + start, bTo: e.bTo + start });
  }
  return out;
}

/** The hunks between HEAD's text and the editor's, in the editor text's offsets. */
export function changeHunks(oldText: string, newText: string, maxD?: number): ChangeHunk[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const hunks = diffLines(a, b, maxD);
  if (hunks.length === 0) return [];
  // line start offsets of the new text
  const starts = new Int32Array(b.length + 1);
  for (let i = 0, p = 0; i < b.length; i++) {
    starts[i] = p;
    p += b[i]!.length + 1;
  }
  starts[b.length] = newText.length + 1;
  return hunks.map((h) => {
    const old = a.slice(h.aFrom, h.aTo).join('\n');
    if (h.bFrom === h.bTo) {
      const at = h.bFrom >= b.length ? newText.length : starts[h.bFrom]!;
      return { kind: 'deleted', from: at, to: at, old, oldLine: h.aFrom + 1, oldLines: h.aTo - h.aFrom } as ChangeHunk;
    }
    return {
      kind: h.aFrom === h.aTo ? 'added' : 'changed',
      from: starts[h.bFrom]!,
      to: starts[h.bTo]! - 1,
      old,
      oldLine: h.aFrom + 1,
      oldLines: h.aTo - h.aFrom,
    } as ChangeHunk;
  });
}
