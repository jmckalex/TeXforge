/**
 * From editor text to the session's byte edits. The editor holds text with '\n' line ends; the
 * session holds each file as the bytes it will have on disk (docs/03 §2: offsets are what the
 * engine reads). So a change is expressed in the buffer's own encoding and line ending, with a
 * BOM counted in the offsets.
 *
 * The placeholder editor finds the one changed range by comparing the old and new text; the
 * real editor maps CodeMirror's change sets instead (docs/09 §7), through the same helpers.
 */

import type { FileChange } from '@texforge/protocol';
import { applyEol, bomLength, encodeRaw, encodeText, rawByteLength, type TextFormat } from '../shared/text-format.ts';

export type ByteEdit = NonNullable<FileChange['edits']>[number];

const isHigh = (u: number): boolean => u >= 0xd800 && u <= 0xdbff;
const isLow = (u: number): boolean => u >= 0xdc00 && u <= 0xdfff;

/**
 * The single edit that turns `before` into `after` (editor texts), in bytes of `format`; null
 * if they are equal. Throws `UnencodableError` if `after` cannot be written in the encoding.
 */
export function byteEdit(before: string, after: string, format: TextFormat): ByteEdit | null {
  if (before === after) return null;
  const a = applyEol(before, format.eol);
  const b = applyEol(after, format.eol);
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  // Never cut a surrogate pair: its halves encode to nothing sensible on their own.
  if (p > 0 && isHigh(a.charCodeAt(p - 1))) p--;
  if (s > 0 && isLow(a.charCodeAt(a.length - s))) s--;
  const bom = bomLength(format);
  const from = bom + rawByteLength(a.slice(0, p), format.encoding);
  const to = from + rawByteLength(a.slice(p, a.length - s), format.encoding);
  return { from, to, insert: encodeRaw(b.slice(p, b.length - s), format.encoding) };
}

/** Apply byte edits to bytes (for tests, and to check an adapter). */
export function applyByteEdits(base: Uint8Array, edits: readonly ByteEdit[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const e of edits) {
    parts.push(base.subarray(at, e.from), e.insert);
    at = e.to;
  }
  parts.push(base.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** The byte offset of a position in editor text (for `View.cursor`). */
export function byteOffset(text: string, index: number, format: TextFormat): number {
  return bomLength(format) + rawByteLength(applyEol(text.slice(0, index), format.eol), format.encoding);
}

/** The whole file as the session should hold it. */
export function fileBytes(text: string, format: TextFormat): Uint8Array {
  return encodeText(text, format);
}
