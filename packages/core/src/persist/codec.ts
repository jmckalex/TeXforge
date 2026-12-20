/**
 * A graph of the session's own state as bytes and back (docs/06 §7): plain objects, arrays, Maps,
 * Sets, typed arrays and primitives, with sharing and cycles kept (V8's serializer keeps object
 * identity within one call), and the classes named in a registry, each turned into a tagged
 * plain value and rebuilt from it. Anything else (a function, an instance of a class the registry
 * does not name, a symbol) refuses the whole graph: what is written is only what persist/ knows
 * how to read back, never whatever a field happens to hold.
 *
 * Typed arrays are written as copies of the bytes they view (V8 would write the whole buffer a
 * view is on: a page's bytes are a view on the PDF stream). Sharing between two views of one
 * buffer is not kept; sharing of one view object is.
 */
import v8 from 'node:v8';

/** One class the codec writes: how an instance becomes a plain value, and back. */
export interface ClassCodec<T = unknown> {
  readonly tag: string;
  test(x: object): x is T & object;
  /** The fields to write (themselves encoded: they may hold other registered objects). */
  write(x: T): unknown;
  /** The instance from its fields (already decoded). */
  read(v: unknown): T;
}

/** A value that stands for one fixed object of the reading side (the VFS that owns a timeline). */
export interface Sentinel {
  readonly tag: string;
  readonly value: object;
}

const TAG = '\u0000tf';

type Tagged = { [TAG]: string; v: unknown };

function isTagged(x: unknown): x is Tagged {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && Object.prototype.hasOwnProperty.call(x, TAG);
}

function isPlain(x: object): boolean {
  const p = Object.getPrototypeOf(x);
  return p === Object.prototype || p === null;
}

export class CodecError extends Error {}

/**
 * Encode `root`. `sentinels` are objects written as their tag alone (an owner on this side,
 * supplied anew on the reading side). `replace` may give a stand-in for an object, written in its
 * place.
 */
export function encodeGraph(
  root: unknown,
  classes: readonly ClassCodec[],
  sentinels: readonly Sentinel[] = [],
  replace?: (x: object) => object | undefined,
): Uint8Array {
  const memo = new Map<object, unknown>();
  const sent = new Map(sentinels.map((s) => [s.value, s.tag] as const));
  const walk = (x: unknown, at: string, stand = false): unknown => {
    if (x === null || x === undefined) return x;
    const t = typeof x;
    if (t === 'number' || t === 'string' || t === 'boolean' || t === 'bigint') return x;
    if (t !== 'object') throw new CodecError(`cannot write a ${t} at ${at}`);
    const o = x as object;
    const known = memo.get(o);
    if (known !== undefined) return known;
    const s = sent.get(o);
    if (s !== undefined) {
      const v: Tagged = { [TAG]: '@' + s, v: null };
      memo.set(o, v);
      return v;
    }
    // A stand-in to write in place of `o` (a journal entry's file content becomes its identity).
    const r = stand ? undefined : replace?.(o);
    if (r !== undefined && r !== o) {
      const v = walk(r, at, true);
      memo.set(o, v);
      return v;
    }
    if (ArrayBuffer.isView(o)) {
      const view = o as unknown as { slice(): unknown };
      const copy = (o instanceof DataView) ? new DataView(o.buffer.slice(o.byteOffset, o.byteOffset + o.byteLength)) : view.slice();
      memo.set(o, copy);
      return copy;
    }
    if (Array.isArray(o)) {
      const out: unknown[] = new Array(o.length);
      memo.set(o, out);
      for (let i = 0; i < o.length; i++) out[i] = walk(o[i], at);
      return out;
    }
    if (o instanceof Map) {
      const out = new Map();
      memo.set(o, out);
      for (const [k, v] of o) out.set(walk(k, at), walk(v, at));
      return out;
    }
    if (o instanceof Set) {
      const out = new Set();
      memo.set(o, out);
      for (const v of o) out.add(walk(v, at));
      return out;
    }
    if (isPlain(o)) {
      const out: Record<string, unknown> = {};
      memo.set(o, out);
      for (const k of Object.keys(o)) {
        const v = (o as Record<string, unknown>)[k];
        if (typeof v === 'function') throw new CodecError(`cannot write a function at ${at}.${k}`);
        out[k] = walk(v, `${at}.${k}`);
      }
      return out;
    }
    const c = classes.find((k) => k.test(o));
    if (!c) throw new CodecError(`cannot write an instance of ${o.constructor?.name ?? 'an unknown class'} at ${at}`);
    const tagged: Tagged = { [TAG]: c.tag, v: undefined };
    memo.set(o, tagged);
    tagged.v = walk(c.write(o), `${at}<${c.tag}>`);
    return tagged;
  };
  const plain = walk(root, '$');
  return new Uint8Array(v8.serialize(plain));
}

/** Decode what `encodeGraph` wrote, with the same registry and the reading side's sentinels. */
export function decodeGraph(bytes: Uint8Array, classes: readonly ClassCodec[], sentinels: readonly Sentinel[] = []): unknown {
  const raw: unknown = v8.deserialize(bytes);
  const byTag = new Map(classes.map((c) => [c.tag, c] as const));
  const sent = new Map(sentinels.map((s) => ['@' + s.tag, s.value] as const));
  const memo = new Map<object, unknown>();
  const walk = (x: unknown): unknown => {
    if (x === null || typeof x !== 'object') return x;
    const o = x as object;
    if (memo.has(o)) return memo.get(o);
    if (ArrayBuffer.isView(o)) {
      memo.set(o, o);
      return o;
    }
    if (Array.isArray(o)) {
      memo.set(o, o);
      for (let i = 0; i < o.length; i++) o[i] = walk(o[i]);
      return o;
    }
    if (o instanceof Map) {
      const out = new Map();
      memo.set(o, out);
      for (const [k, v] of o) out.set(walk(k), walk(v));
      return out;
    }
    if (o instanceof Set) {
      const out = new Set();
      memo.set(o, out);
      for (const v of o) out.add(walk(v));
      return out;
    }
    if (isTagged(o)) {
      const tag = o[TAG];
      if (tag.startsWith('@')) {
        const v = sent.get(tag);
        if (v === undefined) throw new CodecError(`no ${tag.slice(1)} to stand for`);
        memo.set(o, v);
        return v;
      }
      const c = byTag.get(tag);
      if (!c) throw new CodecError(`unknown class ${tag}`);
      // A registered object refers to itself only through plain values built here first: the
      // classes written (contents, generations, overlay nodes) hold no cycle back to themselves.
      const inner = walk(o.v);
      const made = c.read(inner);
      memo.set(o, made);
      return made;
    }
    memo.set(o, o);
    const r = o as Record<string, unknown>;
    for (const k of Object.keys(r)) r[k] = walk(r[k]);
    return o;
  };
  return walk(raw);
}
