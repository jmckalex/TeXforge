/**
 * Immutable, versioned file content (docs/05 §2), and applying the editor's edits.
 */
import { xxh64Hex } from './hash.ts';

let nextVersion = 1;

/** One version of a file's bytes. Never mutated; an edit makes a new one. */
export class Content {
  readonly bytes: Uint8Array;
  /** Unique across the process, increasing. */
  readonly version: number;
  #hash: string | undefined;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.version = nextVersion++;
  }

  get length(): number {
    return this.bytes.length;
  }

  /** XXH64, hexadecimal; computed on first use. */
  get hash(): string {
    return (this.#hash ??= xxh64Hex(this.bytes));
  }
}

export const EMPTY = new Uint8Array(0);

export interface Edit {
  from: number;
  to: number;
  insert: Uint8Array;
}

/**
 * Apply edits given in the old version's offsets, ascending and non-overlapping (docs/03 §2).
 * Throws on edits that are out of range, overlapping or out of order.
 */
export function applyEdits(old: Uint8Array, edits: readonly Edit[]): Uint8Array {
  let size = old.length;
  let last = 0;
  for (const e of edits) {
    if (!(Number.isInteger(e.from) && Number.isInteger(e.to)) || e.from < last || e.to < e.from || e.to > old.length) {
      throw new RangeError(`edit [${e.from}, ${e.to}) out of order or out of range for ${old.length} bytes`);
    }
    size += e.insert.length - (e.to - e.from);
    last = e.to;
  }
  const out = new Uint8Array(size);
  let src = 0;
  let dst = 0;
  for (const e of edits) {
    out.set(old.subarray(src, e.from), dst);
    dst += e.from - src;
    out.set(e.insert, dst);
    dst += e.insert.length;
    src = e.to;
  }
  out.set(old.subarray(src), dst);
  return out;
}

const encoder = new TextEncoder();

/** UTF-8 bytes of a string, or the bytes themselves. */
export function toBytes(data: string | Uint8Array): Uint8Array {
  return typeof data === 'string' ? encoder.encode(data) : data;
}
