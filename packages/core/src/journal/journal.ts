/**
 * The journal (docs/05 §4): an append-only list of what the engine was told, truncated on
 * rollback, with the indexes of §4.2 that find the first entry a change of the world invalidates.
 *
 * Invariant the queries rely on: every entry below the first invalid index agrees with the current
 * world. So for entries answered by path (open, probe, stat, list) a change invalidates the first
 * entry of that kind for that path exactly when the world's answer for the path changes; no entry
 * has to be inspected. Line reads are positional and are checked one by one, from the first whose
 * dependency reaches the change, by re-reading the new bytes (§4.3).
 */
import type { FileStat } from '@texforge/protocol';
import type { ByteChange } from './change.ts';
import { sameRange } from './change.ts';
import type {
  ClockEntry,
  ContentRef,
  Entry,
  EofEntry,
  FileKey,
  LineEntry,
  ListEntry,
  LookupEntry,
  OpenEntry,
  ProbeAnswer,
  ProbeEntry,
  Resolution,
  StatEntry,
  ToolEntry,
  WholeEntry,
} from './entries.ts';
import { reach, scanLine } from './lines.ts';
import type { LineScan } from './lines.ts';

/** The line and end-of-file reads of one handle on one world file, in order. */
export interface ReadSeq {
  readonly handle: number;
  readonly file: FileKey;
  /** Journal index of the open that created the handle. */
  readonly openIndex: number;
  /** Journal indexes of the reads. */
  readonly idx: number[];
  /** Running maximum of the reads' `reach`, for binary search. */
  readonly maxReach: number[];
}

/** Which path-answered entries a query is about. */
export type PathKind = 'open' | 'probe' | 'nondir' | 'stat' | 'digits';

/** What `Journal.save` records (opaque). */
export interface JournalSave {
  readonly entries: Entry[];
  readonly byPath: Map<string, PathIndex>;
  readonly byDir: Map<string, number[]>;
  readonly seqs: Map<FileKey, ReadSeq[]>;
  readonly seqArrays: Map<ReadSeq, { idx: number[]; maxReach: number[] }>;
  readonly whole: Map<FileKey, number[]>;
  readonly size: Map<FileKey, number[]>;
  readonly clockDeps: number[];
  readonly treeDeps: Map<number, number[]>;
  readonly lookups: number[];
  readonly toolInputs: Map<string, number[]>;
}

interface PathIndex {
  open: number[];
  probe: number[];
  nondir: number[];
  stat: number[];
  /** Probes that also observed the number of digits of the size (also in `probe`). */
  digits: number[];
}

const copyIndex = (p: PathIndex): PathIndex => ({ open: p.open.slice(), probe: p.probe.slice(), nondir: p.nondir.slice(), stat: p.stat.slice(), digits: p.digits.slice() });

/** Make `a` hold what `b` holds, in place. */
function refill<T>(a: T[], b: readonly T[]): void {
  a.length = b.length;
  for (let i = 0; i < b.length; i++) a[i] = b[i]!;
}

function popFrom(a: number[], len: number): void {
  while (a.length > 0 && a[a.length - 1]! >= len) a.pop();
}

function truncateMap(m: Map<unknown, number[]>, len: number): void {
  for (const [k, a] of m) {
    popFrom(a, len);
    if (a.length === 0) m.delete(k);
  }
}

/** Whether a recorded line or end-of-file read gets the same answer from the changed bytes. */
export function stillAnswers(e: LineEntry | EofEntry, ch: ByteChange): boolean {
  if (e.kind === 'eof') return ch.next.length <= e.at;
  const r = scanLine(ch.next, ch.next.length, e.s, e.cap);
  if (e.scan.kind === 'overlong') return r.kind === 'overlong';
  if (r.kind !== 'line' || r.t !== e.scan.t || r.e !== e.scan.e) return false;
  return sameRange(ch.next, ch.old, Math.max(e.s, ch.d), e.scan.t);
}

export class Journal {
  readonly entries: Entry[] = [];
  /** Supplies each entry's `clock` (the engine's `tf.clock`). */
  clockSource: () => number = () => 0;

  #uid = 0;
  readonly #byPath = new Map<string, PathIndex>();
  readonly #byDir = new Map<string, number[]>();
  readonly #seqs = new Map<FileKey, ReadSeq[]>();
  readonly #whole = new Map<FileKey, number[]>();
  readonly #size = new Map<FileKey, number[]>();
  readonly #clockDeps: number[] = [];
  readonly #treeDeps = new Map<number, number[]>();
  readonly #lookups: number[] = [];
  readonly #toolInputs = new Map<string, number[]>();

  get length(): number {
    return this.entries.length;
  }

  /** The uid of the entry before `len` (0 for an empty prefix): identifies a journal prefix. */
  tailUid(len = this.entries.length): number {
    return len === 0 ? 0 : (this.entries[len - 1]?.uid ?? -1);
  }

  #push<E extends Entry>(e: Omit<E, 'index' | 'uid' | 'clock'>): E {
    const entry = { ...e, index: this.entries.length, uid: ++this.#uid, clock: this.clockSource() } as E;
    this.entries.push(entry);
    return entry;
  }

  #path(path: string): PathIndex {
    let p = this.#byPath.get(path);
    if (!p) this.#byPath.set(path, (p = { open: [], probe: [], nondir: [], stat: [], digits: [] }));
    return p;
  }

  #add<K>(m: Map<K, number[]>, k: K, i: number): void {
    const a = m.get(k);
    if (a) a.push(i);
    else m.set(k, [i]);
  }

  #tree(tree: number | undefined, i: number): void {
    if (tree !== undefined) this.#add(this.#treeDeps, tree, i);
  }

  // ------------------------------------------------------------------ recording

  open(path: string, answer: Resolution, handle: number, tree?: number): number {
    const e = this.#push<OpenEntry>({ kind: 'open', path, answer, handle });
    this.#path(path).open.push(e.index);
    this.#tree(tree, e.index);
    return e.index;
  }

  /** Start the read sequence of a handle just opened on a world file (journal index `openIndex`). */
  newSeq(handle: number, file: FileKey, openIndex: number): ReadSeq {
    const seq: ReadSeq = { handle, file, openIndex, idx: [], maxReach: [] };
    const list = this.#seqs.get(file);
    if (list) list.push(seq);
    else this.#seqs.set(file, [seq]);
    return seq;
  }

  #seqPush(seq: ReadSeq, index: number, r: number): void {
    const prev = seq.maxReach.length > 0 ? seq.maxReach[seq.maxReach.length - 1]! : 0;
    seq.idx.push(index);
    seq.maxReach.push(Math.max(prev, r));
  }

  /** A `readLine` from offset `s` with a buffer of `cap` bytes; `atT` is the byte at the terminator. */
  line(seq: ReadSeq, s: number, cap: number, scan: LineScan, atT: number | undefined): number {
    if (scan.kind === 'eof') {
      const r = s + 1;
      const e = this.#push<EofEntry>({ kind: 'eof', handle: seq.handle, file: seq.file, at: s, reach: r });
      this.#seqPush(seq, e.index, r);
      return e.index;
    }
    const r = reach(s, scan, cap, atT);
    const e = this.#push<LineEntry>({ kind: 'line', handle: seq.handle, file: seq.file, s, cap, scan, reach: r });
    this.#seqPush(seq, e.index, r);
    return e.index;
  }

  whole(handle: number, file: FileKey, content: ContentRef): number {
    const e = this.#push<WholeEntry>({ kind: 'whole', handle, file, content });
    this.#add(this.#whole, file, e.index);
    return e.index;
  }

  probe(path: string, answer: ProbeAnswer, tree?: number): number {
    const e = this.#push<ProbeEntry>({ kind: 'probe', path, answer });
    const p = this.#path(path);
    (answer === 'nondir' ? p.nondir : p.probe).push(e.index);
    this.#tree(tree, e.index);
    return e.index;
  }

  /** A stat with reason 'digits' of a file: its existence and kind, and the number of digits of its size. */
  digits(path: string, digits: number, tree?: number): number {
    const e = this.#push<ProbeEntry>({ kind: 'probe', path, answer: 'file', digits });
    const p = this.#path(path);
    p.probe.push(e.index);
    p.digits.push(e.index);
    this.#tree(tree, e.index);
    return e.index;
  }

  list(dir: string, names: readonly string[] | null, overlay: ListEntry['overlay'], tree?: number): number {
    const e = this.#push<ListEntry>({ kind: 'list', dir, names, overlay });
    this.#add(this.#byDir, dir, e.index);
    this.#tree(tree, e.index);
    return e.index;
  }

  /** A stat with reason 'full' of a path. */
  stat(path: string, answer: FileStat | null, clockDependent: boolean, tree?: number): number {
    const e = this.#push<StatEntry>({ kind: 'stat', path, handle: -1, file: null, answer, clockDependent });
    this.#path(path).stat.push(e.index);
    if (clockDependent) this.#clockDeps.push(e.index);
    this.#tree(tree, e.index);
    return e.index;
  }

  /** The size of a handle's world file (only the size is observed; the answer's mtime is 0). */
  size(path: string, handle: number, file: FileKey, size: number): number {
    const answer: FileStat = { kind: 'file', size, mtime: 0 };
    const e = this.#push<StatEntry>({ kind: 'stat', path, handle, file, answer, clockDependent: false });
    this.#add(this.#size, file, e.index);
    return e.index;
  }

  clock(value: number): number {
    const e = this.#push<ClockEntry>({ kind: 'clock', value });
    this.#clockDeps.push(e.index);
    return e.index;
  }

  lookup(name: string, format: number, result: string | null): number {
    const e = this.#push<LookupEntry>({ kind: 'lookup', name, format, result });
    this.#lookups.push(e.index);
    return e.index;
  }

  tool(command: string, inputs: ReadonlyArray<{ path: string; hash: string | null }>, outputs: readonly string[]): number {
    const e = this.#push<ToolEntry>({ kind: 'tool', command, inputs, outputs });
    for (const inp of inputs) this.#add(this.#toolInputs, inp.path, e.index);
    return e.index;
  }

  // ------------------------------------------------------------------ rollback

  /**
   * Everything the journal holds now, to come back to with `restore` after a rollback and a run
   * on another timeline (a rerun pass that is abandoned: docs/05 §6). Entries are never changed
   * once made, so they are shared; the indexes are copied. Read sequences keep their identity
   * (open handles and checkpoints refer to them): their arrays are copied and put back in place.
   */
  save(): JournalSave {
    const seqs = new Map<FileKey, ReadSeq[]>();
    const seqArrays = new Map<ReadSeq, { idx: number[]; maxReach: number[] }>();
    for (const [k, list] of this.#seqs) {
      seqs.set(k, list.slice());
      for (const s of list) seqArrays.set(s, { idx: s.idx.slice(), maxReach: s.maxReach.slice() });
    }
    const copyMap = <K>(m: Map<K, number[]>) => new Map([...m].map(([k, a]) => [k, a.slice()] as const));
    return {
      entries: this.entries.slice(),
      byPath: new Map([...this.#byPath].map(([k, p]) => [k, copyIndex(p)] as const)),
      byDir: copyMap(this.#byDir),
      seqs,
      seqArrays,
      whole: copyMap(this.#whole),
      size: copyMap(this.#size),
      clockDeps: this.#clockDeps.slice(),
      treeDeps: copyMap(this.#treeDeps),
      lookups: this.#lookups.slice(),
      toolInputs: copyMap(this.#toolInputs),
    };
  }

  /** Back to what `save` recorded. Entry uids go on increasing: a prefix is never mistaken. */
  restore(s: JournalSave): void {
    refill(this.entries, s.entries);
    const put = <K, V>(m: Map<K, V>, from: Map<K, V>, copy: (v: V) => V) => {
      m.clear();
      for (const [k, v] of from) m.set(k, copy(v));
    };
    put(this.#byPath, s.byPath, copyIndex);
    put(this.#byDir, s.byDir, (a) => a.slice());
    put(this.#whole, s.whole, (a) => a.slice());
    put(this.#size, s.size, (a) => a.slice());
    put(this.#treeDeps, s.treeDeps, (a) => a.slice());
    put(this.#toolInputs, s.toolInputs, (a) => a.slice());
    put(this.#seqs, s.seqs, (l) => l.slice());
    for (const [seq, a] of s.seqArrays) {
      refill(seq.idx, a.idx);
      refill(seq.maxReach, a.maxReach);
    }
    refill(this.#clockDeps, s.clockDeps);
    refill(this.#lookups, s.lookups);
    // A journal read back (persist/) holds uids this one never gave out: new ones come after them.
    for (const e of s.entries) if (e.uid > this.#uid) this.#uid = e.uid;
  }

  /** Discard entries from `len` on (docs/05 §4: the journal is truncated on rollback). */
  truncate(len: number): void {
    if (len > this.entries.length) throw new RangeError(`cannot truncate a journal of ${this.entries.length} to ${len}`);
    if (len === this.entries.length) return;
    this.entries.length = len;
    for (const [k, p] of this.#byPath) {
      popFrom(p.open, len);
      popFrom(p.probe, len);
      popFrom(p.nondir, len);
      popFrom(p.stat, len);
      popFrom(p.digits, len);
      if (p.open.length + p.probe.length + p.nondir.length + p.stat.length === 0) this.#byPath.delete(k);
    }
    truncateMap(this.#byDir, len);
    truncateMap(this.#whole, len);
    truncateMap(this.#size, len);
    truncateMap(this.#treeDeps, len);
    truncateMap(this.#toolInputs, len);
    popFrom(this.#clockDeps, len);
    popFrom(this.#lookups, len);
    for (const [k, list] of this.#seqs) {
      while (list.length > 0 && list[list.length - 1]!.openIndex >= len) list.pop();
      for (const seq of list) {
        while (seq.idx.length > 0 && seq.idx[seq.idx.length - 1]! >= len) {
          seq.idx.pop();
          seq.maxReach.pop();
        }
      }
      if (list.length === 0) this.#seqs.delete(k);
    }
  }

  // ------------------------------------------------------------------ queries

  /** The first entry of a kind answered by `path`. */
  firstPath(path: string, kind: PathKind): number | undefined {
    return this.#byPath.get(path)?.[kind][0];
  }

  /** Every path some entry is answered by (open, probe or stat), and every directory listed. */
  paths(): string[] {
    return [...this.#byPath.keys(), ...this.#byDir.keys()];
  }

  /** Paths under `prefix` opened at least once (`open` entries, successful or not). */
  openedPaths(prefix: string): string[] {
    const out: string[] = [];
    for (const [k, p] of this.#byPath) if (p.open.length > 0 && k.startsWith(prefix)) out.push(k);
    return out;
  }

  /** Whether any entry is answered by `path` (open, probe or stat). */
  hasPath(path: string): boolean {
    return this.#byPath.has(path);
  }

  firstList(dir: string): number | undefined {
    return this.#byDir.get(dir)?.[0];
  }

  /** The `list` entries of a directory, in order. */
  listEntries(dir: string): readonly number[] {
    return this.#byDir.get(dir) ?? [];
  }

  /** The first entry that depends on the clock: a `clock` read, or a stat whose mtime is the clock. */
  firstClock(): number | undefined {
    return this.#clockDeps[0];
  }

  /** The first entry that depends on tree `tree`'s fingerprint, lookups included. */
  firstTree(tree: number): number | undefined {
    const a = this.#treeDeps.get(tree)?.[0];
    const b = this.#lookups[0];
    if (a === undefined) return b;
    if (b === undefined) return a;
    return Math.min(a, b);
  }

  /**
   * The first tool entry that read `path` and recorded a different hash than the file has now.
   * `hash` is called only if some tool entry read the path.
   */
  firstTool(path: string, hash: () => string | null): number | undefined {
    const list = this.#toolInputs.get(path);
    if (!list) return undefined;
    const h = hash();
    for (const i of list) {
      const e = this.entries[i];
      if (e?.kind === 'tool' && e.inputs.some((inp) => inp.path === path && inp.hash !== h)) return i;
    }
    return undefined;
  }

  /** Paths with tool entries that read them. */
  toolInputPaths(): Iterable<string> {
    return this.#toolInputs.keys();
  }

  /**
   * The first entry that reads world file `file` and is answered differently after `ch`:
   * a `whole` read (any change), a handle's size (a change of length), or a line or end-of-file
   * read (checked exactly, docs/05 §4.3).
   */
  fileInvalidation(file: FileKey, ch: ByteChange): number | undefined {
    let best = Infinity;
    const w = this.#whole.get(file)?.[0];
    if (w !== undefined) best = w;
    const sz = this.#size.get(file)?.[0];
    if (sz !== undefined && ch.delta !== 0) best = Math.min(best, sz);
    for (const seq of this.#seqs.get(file) ?? []) {
      if (seq.openIndex >= best) break;
      const i = this.#seqInvalidation(seq, ch, best);
      if (i !== undefined) best = Math.min(best, i);
    }
    return best === Infinity ? undefined : best;
  }

  #seqInvalidation(seq: ReadSeq, ch: ByteChange, bound: number): number | undefined {
    let lo = 0;
    let hi = seq.idx.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (seq.maxReach[mid]! > ch.d) hi = mid;
      else lo = mid + 1;
    }
    for (let k = lo; k < seq.idx.length; k++) {
      const i = seq.idx[k]!;
      if (i >= bound) return undefined;
      const e = this.entries[i] as LineEntry | EofEntry;
      if (e.reach <= ch.d) continue;
      const s = e.kind === 'eof' ? e.at : e.s;
      if (ch.delta === 0 && s >= ch.oldEnd) return undefined;
      if (!stillAnswers(e, ch)) return i;
    }
    return undefined;
  }
}
