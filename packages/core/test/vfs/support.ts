/**
 * The scripted "engine" of docs/05 §9: replays recorded file operations against an EngineFs and
 * returns, for each, everything the engine and its host could observe. Shared by the vfs, journal
 * and generation tests.
 */
import type { OpenFlags, StatReason } from '@texforge/protocol';
import fc from 'fast-check';
import type { Vfs } from '../../src/vfs/vfs.ts';
import { digitsOf } from '../../src/vfs/vfs.ts';

export const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
/** Byte-exact string form of bytes, for comparisons and messages. */
export const bin = (b: Uint8Array): string => String.fromCharCode(...b);
export const fromBin = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

export type FlagSpec = 'r' | 'tex' | 'w' | 'a' | 'r+' | 'w-nocreate' | 'c';

export function flags(spec: FlagSpec): OpenFlags {
  const f = { read: false, write: false, create: false, truncate: false, append: false };
  switch (spec) {
    case 'r':
      return { ...f, read: true };
    case 'tex':
      return { ...f, read: true, texInput: true };
    case 'w':
      return { ...f, write: true, create: true, truncate: true };
    case 'a':
      return { ...f, write: true, create: true, append: true };
    case 'r+':
      return { ...f, read: true, write: true };
    case 'w-nocreate':
      return { ...f, write: true, truncate: true };
    case 'c':
      return { ...f, write: true, create: true };
  }
}

export type Op =
  | { op: 'open'; path: string; flags: FlagSpec; as: string }
  | { op: 'close'; h: string }
  | { op: 'readLine'; h: string; cap?: number }
  | { op: 'read'; h: string; pos: number; len: number }
  | { op: 'write'; h: string; data: string; pos?: number }
  | { op: 'size'; h: string }
  | { op: 'truncate'; h: string; size: number }
  | { op: 'stat'; path: string; reason: StatReason }
  | { op: 'readdir'; path: string }
  | { op: 'unlink'; path: string }
  | { op: 'rename'; from: string; to: string }
  | { op: 'mkdir'; path: string }
  | { op: 'clock' };

export interface ReplayState {
  slots: Map<string, number>;
  positions: Map<string, number>;
}

/** One step's observable result, and the journal entries it made. */
export interface Step {
  result: unknown;
  /** Journal length before the operation. */
  before: number;
  /** Journal length after it. */
  after: number;
}

/**
 * The engine side: handle slots and write positions (as musl's FILE keeps them). Snapshot and
 * restore it along with the VFS's host state, as a checkpoint would the engine's memory.
 */
export class Replayer {
  readonly vfs: Vfs;
  slots = new Map<string, number>();
  positions = new Map<string, number>();

  constructor(vfs: Vfs) {
    this.vfs = vfs;
  }

  snapshot(): ReplayState {
    return { slots: new Map(this.slots), positions: new Map(this.positions) };
  }

  restore(s: ReplayState): void {
    this.slots = new Map(s.slots);
    this.positions = new Map(s.positions);
  }

  #frontier(h: number): number | undefined {
    return this.vfs.handles().find((x) => x.handle === h)?.position;
  }

  run(op: Op): Step {
    const before = this.vfs.journal.length;
    const result = this.#run(op);
    return { result, before, after: this.vfs.journal.length };
  }

  #run(op: Op): unknown {
    const v = this.vfs;
    switch (op.op) {
      case 'open': {
        const h = v.open(op.path, flags(op.flags));
        if (h >= 0) {
          this.slots.set(op.as, h);
          this.positions.set(op.as, 0);
          return { h, binding: v.handles().find((x) => x.handle === h)?.binding };
        }
        this.slots.delete(op.as);
        return { h };
      }
      case 'stat': {
        const st = v.stat(op.path, op.reason);
        // A probe's caller observes only existence and kind (protocol StatReason); a known reader of
        // the size (reason 'digits') also how many digits the size has, unless it is not a file.
        if (op.reason === 'probe') return st?.kind ?? null;
        const digits = op.reason === 'digits' ? digitsOf(st) : null;
        return digits !== null ? { kind: 'file', digits } : st;
      }
      case 'readdir':
        return v.readdir(op.path);
      case 'unlink':
        return v.unlink(op.path);
      case 'rename':
        return v.rename(op.from, op.to);
      case 'mkdir':
        return v.mkdir(op.path);
      case 'clock':
        return v.clockRead();
      default:
        break;
    }
    const h = this.slots.get(op.h);
    if (h === undefined) return 'no handle';
    switch (op.op) {
      case 'close':
        v.close(h);
        this.slots.delete(op.h);
        return 0;
      case 'readLine': {
        const buf = new Uint8Array(op.cap ?? 256);
        const n = v.readLine(h, buf);
        return { n, bytes: n > 0 ? bin(buf.subarray(0, n)) : '', frontier: this.#frontier(h) };
      }
      case 'read': {
        const buf = new Uint8Array(op.len);
        const n = v.read(h, buf, op.pos);
        return { n, bytes: n > 0 ? bin(buf.subarray(0, n)) : '' };
      }
      case 'write': {
        const pos = op.pos ?? this.positions.get(op.h) ?? 0;
        const n = v.write(h, fromBin(op.data), pos);
        if (n > 0) this.positions.set(op.h, pos + n);
        return n;
      }
      case 'size':
        return v.size(h);
      case 'truncate':
        return v.truncate(h, op.size);
    }
  }
}

/** Everything the VFS holds for a run, in comparable form. */
export function dump(v: Vfs): unknown {
  const journal = v.journal.entries.map((e) => {
    const { uid: _u, clock: _c, ...rest } = e;
    if (rest.kind === 'whole') return { ...rest, content: rest.content.hash };
    return rest;
  });
  const overlay = [...v.overlay.paths].map(([p, n]) => [p, n ? bin(n.stream.view()) : null]).sort();
  const dirs = [...v.overlay.dirs].sort();
  return { journal, overlay, dirs, handles: v.handles() };
}

/** The journal without what may legitimately differ between equal runs (uids, reach, versions). */
export function journalProjection(v: Vfs): unknown[] {
  return v.journal.entries.map((e) => {
    const { uid: _u, clock: _c, ...rest } = e;
    if (rest.kind === 'whole') return { ...rest, content: rest.content.hash };
    if (rest.kind === 'line' || rest.kind === 'eof') {
      const { reach: _r, ...r2 } = rest;
      return r2;
    }
    return rest;
  });
}

// ------------------------------------------------------------------ generators

/** Bytes over a small alphabet with all three line ends, so that lines are short and varied. */
export const textArb = (maxLength = 40): fc.Arbitrary<string> =>
  fc
    .array(fc.constantFrom('a', 'b', 'c', ' ', '\n', '\n', '\r', '\r\n', '%'), { maxLength })
    .map((a) => a.join(''));

export interface EditSpec {
  kind: 'edits' | 'text' | 'deleted';
  edits: Array<{ from: number; to: number; insert: string }>;
  text: string;
}

/** A random change to a file of length `len`: edits in its offsets, a replacement, or deletion. */
export function changeArb(len: number): fc.Arbitrary<EditSpec> {
  const edit = fc
    .tuple(fc.integer({ min: 0, max: len }), fc.integer({ min: 0, max: 4 }), textArb(6))
    .map(([from, del, insert]) => ({ from, to: Math.min(len, from + del), insert }));
  const edits = fc.array(edit, { minLength: 1, maxLength: 3 }).map((es) => {
    // Ascending and non-overlapping, as the editor sends them.
    const sorted = es.sort((a, b) => a.from - b.from || a.to - b.to);
    const out: typeof sorted = [];
    let last = 0;
    for (const e of sorted) {
      if (e.from < last) continue;
      out.push(e);
      last = e.to;
    }
    return out;
  });
  return fc.oneof(
    { weight: 6, arbitrary: edits.map((e): EditSpec => ({ kind: 'edits', edits: e, text: '' })) },
    { weight: 2, arbitrary: textArb(40).map((t): EditSpec => ({ kind: 'text', edits: [], text: t })) },
    { weight: 1, arbitrary: fc.constant<EditSpec>({ kind: 'deleted', edits: [], text: '' }) },
  );
}

/** Apply an EditSpec to a string (the brute-force side's new content). Null for deleted. */
export function applySpec(old: string, spec: EditSpec): string | null {
  if (spec.kind === 'deleted') return null;
  if (spec.kind === 'text') return spec.text;
  let out = '';
  let src = 0;
  for (const e of spec.edits) {
    out += old.slice(src, e.from) + e.insert;
    src = e.to;
  }
  return out + old.slice(src);
}

export function toFileChange(file: string, version: number, spec: EditSpec) {
  if (spec.kind === 'deleted') return { file, version, deleted: true as const };
  if (spec.kind === 'text') return { file, version, text: fromBin(spec.text) };
  return { file, version, edits: spec.edits.map((e) => ({ from: e.from, to: e.to, insert: fromBin(e.insert) })) };
}

// fast-check's default size ('small') keeps arrays to about ten elements whatever their maxLength;
// these properties need longer scripts and files.
fc.configureGlobal({ ...fc.readConfigureGlobal(), baseSize: 'medium' });

/** fast-check run count: moderate while iterating; TF_PROP_RUNS raises it for a final run. */
export const RUNS = Number(process.env.TF_PROP_RUNS ?? 300);
