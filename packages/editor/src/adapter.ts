/**
 * The change adapter (docs/09 §7, "Large files"): CodeMirror's changes, in UTF-16 positions of
 * the editor's text, to the session's `FileChange` edits, in bytes of the file as on disk in
 * the version before the change (its encoding, its line ends, a BOM counted). A table of the
 * byte offset of every line start makes the conversion cost the length of the changed lines,
 * not of the document. The reverse — a byte offset, or a line of an older version, to a
 * position in the current text — serves diagnostics and positions on stale pages.
 */

import { ChangeSet, type ChangeDesc, type Text } from '@codemirror/state';
import type { FileChange } from '@texforge/protocol';
import { applyEol, bomLength, encodeRaw, eolBytes, rawByteLength, type TextFormat } from './bytes.ts';

export type ByteEdit = NonNullable<FileChange['edits']>[number];

const isHigh = (u: number): boolean => u >= 0xd800 && u <= 0xdbff;
const isLow = (u: number): boolean => u >= 0xdc00 && u <= 0xdfff;
const codeAt = (doc: Text, pos: number): number => (pos >= 0 && pos < doc.length ? doc.sliceString(pos, pos + 1).charCodeAt(0) : -1);

/** The byte offset of the start of every line of one version of a document. */
export class LineBytes {
  readonly format: TextFormat;
  private readonly starts: Float64Array;

  private constructor(format: TextFormat, starts: Float64Array) {
    this.format = format;
    this.starts = starts;
  }

  static of(doc: Text, format: TextFormat): LineBytes {
    const starts = new Float64Array(doc.lines);
    const eol = eolBytes(format);
    let at = bomLength(format);
    let i = 0;
    for (const iter = doc.iterLines(); !iter.next().done; ) {
      starts[i++] = at;
      at += rawByteLength(iter.value, format.encoding) + eol;
    }
    return new LineBytes(format, starts);
  }

  /** Byte offset of `pos` in `doc`, the document this table describes. */
  offset(doc: Text, pos: number): number {
    const line = doc.lineAt(pos);
    return this.starts[line.number - 1]! + rawByteLength(line.text.slice(0, pos - line.from), this.format.encoding);
  }

  /** Byte length of `doc` as a file, BOM included. */
  total(doc: Text): number {
    const last = doc.line(doc.lines);
    return this.starts[doc.lines - 1]! + rawByteLength(last.text, this.format.encoding);
  }

  /** The position in `doc` of byte offset `byte` (inside a character or a line end: its start). */
  position(doc: Text, byte: number): number {
    const s = this.starts;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid]! <= byte) lo = mid;
      else hi = mid - 1;
    }
    const line = doc.line(lo + 1);
    let at = s[lo]!;
    const text = line.text;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      const pair = isHigh(c) && i + 1 < text.length && isLow(text.charCodeAt(i + 1));
      const w = rawByteLength(pair ? text.slice(i, i + 2) : text[i]!, this.format.encoding);
      if (at + w > byte) return line.from + i;
      at += w;
      if (pair) i++;
    }
    return line.to;
  }

  /** The table for `newDoc`, which is `oldDoc` (this table's document) with `changes` applied. */
  map(oldDoc: Text, changes: ChangeSet, newDoc: Text): LineBytes {
    if (changes.empty) return this;
    let fromA = -1;
    let toA = 0;
    let toB = 0;
    changes.iterChangedRanges((fa, ta, _fb, tb) => {
      if (fromA < 0) fromA = fa;
      toA = ta;
      toB = tb;
    });
    const a = oldDoc.lineAt(fromA).number - 1;
    const zo = oldDoc.lineAt(toA).number - 1;
    const zn = newDoc.lineAt(toB).number - 1;
    const old = this.starts;
    const out = new Float64Array(newDoc.lines);
    out.set(old.subarray(0, a + 1));
    const eol = eolBytes(this.format);
    for (let li = a + 1; li <= zn + 1 && li < out.length; li++) {
      out[li] = out[li - 1]! + rawByteLength(newDoc.line(li).text, this.format.encoding) + eol;
    }
    if (zn + 1 < out.length) {
      const delta = out[zn + 1]! - old[zo + 1]!;
      for (let li = zn + 2; li < out.length; li++) out[li] = old[li - zn + zo]! + delta;
    }
    return new LineBytes(this.format, out);
  }
}

/**
 * The byte edits that turn the file of `oldDoc` into the file of `newDoc`, in offsets of the
 * old file, ascending and not overlapping. Throws `UnencodableError` if inserted text cannot
 * be written in the encoding. A change that cuts a surrogate pair (in either text) is widened
 * to the whole pair: its halves are no characters, and their bytes are not the pair's.
 */
export function byteEdits(oldDoc: Text, newDoc: Text, changes: ChangeSet, table: LineBytes): ByteEdit[] {
  const ranges: Array<[number, number, number, number]> = [];
  const utf8 = table.format.encoding === 'utf-8';
  changes.iterChanges((fa, ta, fb, tb) => {
    if (utf8) {
      if (isHigh(codeAt(oldDoc, fa - 1)) && (isLow(codeAt(oldDoc, fa)) || isLow(codeAt(newDoc, fb)))) { fa--; fb--; }
      if (isLow(codeAt(oldDoc, ta)) && (isHigh(codeAt(oldDoc, ta - 1)) || isHigh(codeAt(newDoc, tb - 1)))) { ta++; tb++; }
    }
    const prev = ranges[ranges.length - 1];
    if (prev !== undefined && fa <= prev[1]) {
      prev[1] = Math.max(prev[1], ta);
      prev[3] = Math.max(prev[3], tb);
    } else ranges.push([fa, ta, fb, tb]);
  });
  const { encoding, eol } = table.format;
  return ranges.map(([fa, ta, fb, tb]) => ({
    from: table.offset(oldDoc, fa),
    to: table.offset(oldDoc, ta),
    insert: encodeRaw(applyEol(newDoc.sliceString(fb, tb), eol), encoding),
  }));
}

/** Apply byte edits to bytes (for tests, and to check the adapter). */
export function applyByteEdits(base: Uint8Array, edits: readonly ByteEdit[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const e of edits) {
    if (e.from < at || e.to < e.from || e.to > base.length) throw new Error(`bad edit ${e.from}-${e.to} after ${at} of ${base.length}`);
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

/**
 * The versions of one file the session may still refer to: each version's document and the
 * changes that made it from the one before (null when the text was sent whole and the
 * changes are not known). Diagnostics and positions of older versions are mapped through.
 */
export class VersionLog {
  private readonly limit: number;
  private entries: Array<{ version: number; doc: Text; changes: ChangeDesc | null }>;

  constructor(version: number, doc: Text, limit = 512) {
    this.limit = limit;
    this.entries = [{ version, doc, changes: null }];
  }

  get current(): number {
    return this.entries[this.entries.length - 1]!.version;
  }

  push(version: number, doc: Text, changes: ChangeDesc | null): void {
    this.entries.push({ version, doc, changes });
    if (this.entries.length > this.limit) this.entries = this.entries.slice(this.entries.length - this.limit);
  }

  docAt(version: number): Text | null {
    return this.entries.find((e) => e.version === version)?.doc ?? null;
  }

  /** Map a position of `version` to the current document; null if that version is unknown or cannot be mapped. */
  mapPos(version: number, pos: number, assoc = -1): number | null {
    const i = this.entries.findIndex((e) => e.version === version);
    if (i < 0) return null;
    let p = pos;
    for (let k = i + 1; k < this.entries.length; k++) {
      const c = this.entries[k]!.changes;
      if (c === null) return null;
      p = c.mapPos(p, assoc);
    }
    return p;
  }

  /** The changes from `version` to the current document, or null if unknown. */
  changesSince(version: number): ChangeDesc | null {
    const i = this.entries.findIndex((e) => e.version === version);
    if (i < 0) return null;
    let desc: ChangeDesc = ChangeSet.empty(this.entries[i]!.doc.length).desc;
    for (let k = i + 1; k < this.entries.length; k++) {
      const c = this.entries[k]!.changes;
      if (c === null) return null;
      desc = desc.composeDesc(c);
    }
    return desc;
  }
}
