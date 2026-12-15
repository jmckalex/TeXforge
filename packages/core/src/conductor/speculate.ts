/**
 * Speculation (docs/05 §6, docs/07 §9): a rerun pass started before the run's end, from a
 * predicted generation, when the run has resynchronised with the last run that reached the end
 * (the reference) and a pass is certain. For every output the run writes in order, the prediction
 * is the bytes written so far followed by the bytes the reference wrote after the same page
 * boundary. Nothing is decided on it but when the pass starts: the pass ends in the ordinary
 * comparison of what it read with what it wrote, which says settled or asks for one more pass
 * with the real files.
 *
 * No Node APIs.
 */
import type { FileChange } from '@texforge/protocol';
import type { Generation } from '../generation/generation.ts';

/** What the conductor notes of a page as it ships. */
export interface PageNote {
  /** digest.ts's digest of the page as the client would be sent it. */
  digest?: string;
  /** Each output's length at the quiescent point after the shipout (Vfs.outputLengths). */
  lengths?: ReadonlyMap<string, number>;
}

/** The last run that reached the end, as a run that resynchronises with it predicts from. */
export interface Reference {
  /** Its pages' notes and clocks, by index. */
  readonly notes: ReadonlyArray<PageNote | undefined>;
  readonly clocks: readonly number[];
  /** Its outputs at the end (deleted ones left out). */
  readonly outputs: ReadonlyMap<string, Uint8Array>;
  readonly endClock: number;
  /** The extensions `\@writefile{ext}` lines name in its outputs. */
  readonly writefile: ReadonlySet<string>;
  /**
   * Outputs other than `.aux` files that it wrote after its last page with known lengths: written
   * at `\end{document}` from what the run gathered (LaTeX's `.toc` from the `.aux`'s
   * `\@writefile{toc}` lines, biblatex's `.bcf` from its citations), not page by page.
   */
  readonly endWritten: readonly string[];
  /**
   * The changes since it ended: each file and the end of its change, in today's offsets. A run
   * predicts from the reference only once it has read past every one (the reference's later pages
   * were made from the old text until then).
   */
  readonly edits: Array<{ file: string; end: number }>;
}

const latin1 = new TextDecoder('latin1');

export function makeReference(
  notes: ReadonlyArray<PageNote | undefined>,
  clocks: readonly number[],
  outputs: ReadonlyArray<readonly [string, Uint8Array | null]>,
  endClock: number,
): Reference {
  const out = new Map<string, Uint8Array>();
  for (const [p, b] of outputs) if (b) out.set(p, b);
  const writefile = new Set<string>();
  for (const [p, b] of out) if (p.endsWith('.aux')) for (const m of latin1.decode(b).matchAll(/\\@writefile\{([^}]*)\}/g)) writefile.add(m[1]!);
  let last: ReadonlyMap<string, number> | undefined;
  for (let i = notes.length - 1; i >= 0 && !last; i--) last = notes[i]?.lengths;
  const endWritten: string[] = [];
  for (const [p, b] of out) if (!p.endsWith('.aux') && b.length > Math.max(0, last?.get(p) ?? 0)) endWritten.push(p);
  return { notes, clocks, outputs: out, endClock, writefile, endWritten, edits: [] };
}

/**
 * Note changes against the reference: earlier marks in a changed file move with its edits, and
 * each change adds the end of its last edit. False when a change cannot be followed so (a file
 * deleted, a file outside the project): the reference is then of no use.
 */
export function noteChanges(edits: Array<{ file: string; end: number }>, changes: readonly FileChange[], outside: readonly string[]): boolean {
  if (outside.length > 0) return false;
  for (const c of changes) {
    if (c.deleted) return false;
    if (!c.edits) {
      // The whole text: the run must read all of it.
      for (let i = edits.length - 1; i >= 0; i--) if (edits[i]!.file === c.file) edits.splice(i, 1);
      edits.push({ file: c.file, end: c.text?.length ?? 0 });
      continue;
    }
    for (const m of edits) if (m.file === c.file) m.end = shifted(m.end, c.edits);
    let shift = 0;
    let end = 0;
    for (const e of c.edits) {
      end = e.from + shift + e.insert.length;
      shift += e.insert.length - (e.to - e.from);
    }
    edits.push({ file: c.file, end });
  }
  return true;
}

/** An offset in the old text, in the new one (edits ascending, in old offsets). */
function shifted(at: number, edits: NonNullable<FileChange['edits']>): number {
  let shift = 0;
  for (const e of edits) {
    if (e.to <= at) shift += e.insert.length - (e.to - e.from);
    else if (e.from < at) return e.from + shift + e.insert.length;
    else break;
  }
  return at + shift;
}

export interface Prediction {
  /** The outputs the run is predicted to have at its end, for `RerunLoop.finishRun`. */
  outputs: Array<[string, Uint8Array | null]>;
  /** Outputs whose bytes written so far already differ from the generation's. */
  certain: Set<string>;
}

/**
 * At the quiescent point after page `k`, the run having noted `cur` there and `prev` after page
 * k − 1, with the outputs `file` gives as written so far: the prediction; 'unsynced' when the run
 * has not resynchronised with `ref` here (page k differs, or what it wrote during page k, or the
 * set of its outputs); 'no' when no output differs yet from the generation `gen` (no pass is
 * certain: having resynchronised, the run will write what `ref` did) or when an output `ref` wrote
 * at its end may come out otherwise (the lines the run wrote differently feed it).
 */
export function predict(ref: Reference, k: number, cur: PageNote, prev: PageNote | undefined, file: (path: string) => Uint8Array | null, gen: Generation): Prediction | 'unsynced' | 'no' {
  const rn = ref.notes[k];
  const rp = ref.notes[k - 1];
  if (!rn?.lengths || !rp?.lengths || !cur.lengths || !prev?.lengths || !cur.digest || cur.digest !== rn.digest) return 'unsynced';
  if (rn.lengths.size !== cur.lengths.size) return 'unsynced';
  const certain = new Set<string>();
  const written: Array<[string, Uint8Array, number, Uint8Array]> = [];
  const deleted: string[] = [];
  for (const [p, n1] of cur.lengths) {
    const o1 = rn.lengths.get(p);
    if (o1 === undefined) return 'unsynced';
    if (n1 < 0) {
      if (o1 >= 0) return 'unsynced';
      deleted.push(p);
      continue;
    }
    const bytes = file(p);
    const old = ref.outputs.get(p);
    if (o1 < 0 || !bytes || bytes.length !== n1 || !old || old.length < o1) return 'unsynced';
    const n0 = Math.max(0, prev.lengths.get(p) ?? 0);
    const o0 = Math.max(0, rp.lengths.get(p) ?? 0);
    // What the page wrote, the same in both runs: the rest of the run writes what the reference did.
    if (n0 > n1 || o0 > o1 || n1 - n0 !== o1 - o0 || !same(bytes, n0, old, o0, n1 - n0)) return 'unsynced';
    const g = gen.get(p)?.bytes;
    if (g ? g.length < n1 || !same(g, 0, bytes, 0, n1) : n1 > 0) certain.add(p);
    written.push([p, bytes, o1, old]);
  }
  if (certain.size === 0) return 'no';
  const differ: string[] = [];
  for (const [, bytes, o1, old] of written) differ.push(...differingLines(bytes, bytes.length, old, o1));
  for (const f of ref.endWritten) {
    const ext = f.slice(f.lastIndexOf('.') + 1);
    // LaTeX writes `<job>.ext` at the end from the `\@writefile{ext}` lines: only those matter.
    // Of another, what feeds it is not known: only `\newlabel` lines are known to feed nothing.
    const fed = ref.writefile.has(ext) ? differ.some((l) => l.includes(`\\@writefile{${ext}}`)) : differ.some((l) => !l.startsWith('\\newlabel'));
    if (fed) return 'no';
  }
  const outputs: Array<[string, Uint8Array | null]> = deleted.map((p) => [p, null]);
  for (const [p, bytes, o1, old] of written) {
    const b = new Uint8Array(bytes.length + old.length - o1);
    b.set(bytes);
    b.set(old.subarray(o1), bytes.length);
    outputs.push([p, b]);
  }
  return { outputs: outputs.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)), certain };
}

function same(a: Uint8Array, i: number, b: Uint8Array, j: number, n: number): boolean {
  for (let x = 0; x < n; x++) if (a[i + x] !== b[j + x]) return false;
  return true;
}

/** The lines in which `a` (first `n` bytes) and `b` (first `o`) differ, as a multiset difference. */
function differingLines(a: Uint8Array, n: number, b: Uint8Array, o: number): string[] {
  const m = Math.min(n, o);
  let i = 0;
  while (i < m && a[i] === b[i]) i++;
  if (i === n && i === o) return [];
  let j = 0;
  while (j < m - i && a[n - 1 - j] === b[o - 1 - j]) j++;
  let s = i;
  while (s > 0 && a[s - 1] !== 10) s--;
  const lines = (x: Uint8Array, len: number, e: number): string[] => {
    if (e <= s) return [];
    let end = e;
    while (end < len && x[end - 1] !== 10) end++;
    return latin1.decode(x.subarray(s, end)).split('\n').filter((l) => l !== '');
  };
  const la = lines(a, n, n - j);
  const lb = lines(b, o, o - j);
  const count = new Map<string, number>();
  for (const l of lb) count.set(l, (count.get(l) ?? 0) + 1);
  const out: string[] = [];
  for (const l of la) {
    const c = count.get(l) ?? 0;
    if (c > 0) count.set(l, c - 1);
    else out.push(l);
  }
  for (const [l, c] of count) for (let x = 0; x < c; x++) out.push(l);
  return out;
}
