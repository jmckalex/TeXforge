/**
 * Gate 2 beyond the sessions: random multi-range change sets, including changes that cut a
 * surrogate pair or a line end, in every encoding and line ending; the byte table and the
 * reverse mapping; the version log.
 */

import { ChangeSet, Text } from '@codemirror/state';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyByteEdits, byteEdits, LineBytes, VersionLog } from '../src/adapter.ts';
import { FileBuffer } from '../src/buffer.ts';
import { decodeRaw, encodable, encodeText, textByteLength, type TextFormat } from '../src/bytes.ts';

const RUNS = Number(process.env['EDITOR_RUNS'] ?? 60) * 50;

const FORMATS: TextFormat[] = [];
for (const encoding of ['utf-8', 'utf-16le', 'utf-16be', 'latin1'] as const) {
  for (const eol of ['\n', '\r\n', '\r'] as const) {
    for (const bom of encoding === 'latin1' ? [false] : [false, true]) FORMATS.push({ encoding, bom, eol, mixedEol: false });
  }
}

const UNITS = ['a', 'b', ' ', '\n', '\n', 'é', 'ß', '€', '日', '😀', '𝔸', 'é', '̃', ' ', '\t', '\\', '%', '\ud83d', '\ude00'];
const LATIN1 = ['a', 'b', ' ', '\n', '\n', 'é', 'ß', '½', 'ÿ', '\t', '\\', '%'];

const textArb = (units: string[]) => fc.array(fc.constantFrom(...units), { maxLength: 60 }).map((xs) => xs.join(''));

function changeArb(len: number, units: string[]) {
  return fc.array(fc.tuple(fc.nat(len), fc.nat(len), textArb(units).map((t) => t.slice(0, 8))), { maxLength: 4 }).map((specs) => {
    const sorted = specs.map(([a, b, insert]) => ({ from: Math.min(a, b), to: Math.max(a, b), insert })).sort((x, y) => x.from - y.from);
    const out: Array<{ from: number; to: number; insert: string }> = [];
    let at = -1;
    for (const c of sorted) if (c.from > at) { out.push(c); at = c.to; }
    return ChangeSet.of(out, len);
  });
}

function check(format: TextFormat, oldText: string, changes: ChangeSet): void {
  const oldDoc = Text.of(oldText.split(/\r\n?|\n/));
  // CodeMirror splits on \r too; the generated texts hold only \n
  expect(oldDoc.toString()).toBe(oldText);
  const newDoc = changes.apply(oldDoc);
  const table = LineBytes.of(oldDoc, format);
  const oldBytes = encodeText(oldText, format);
  expect(table.total(oldDoc)).toBe(oldBytes.length);
  expect(textByteLength(oldText, format) + (format.bom && format.encoding !== 'latin1' ? (format.encoding === 'utf-8' ? 3 : 2) : 0)).toBe(oldBytes.length);
  const edits = byteEdits(oldDoc, newDoc, changes, table);
  let at = -1;
  for (const e of edits) {
    expect(e.from).toBeGreaterThan(at);
    expect(e.to).toBeGreaterThanOrEqual(e.from);
    at = e.to;
  }
  const got = applyByteEdits(oldBytes, edits);
  expect(Buffer.from(got).equals(Buffer.from(encodeText(newDoc.toString(), format)))).toBe(true);
  const mapped = table.map(oldDoc, changes, newDoc);
  const fresh = LineBytes.of(newDoc, format);
  for (let n = 1; n <= newDoc.lines; n++) expect(mapped.offset(newDoc, newDoc.line(n).from)).toBe(fresh.offset(newDoc, newDoc.line(n).from));
  for (let p = 0; p <= newDoc.length; p++) {
    const s = newDoc.toString();
    if (p > 0 && /[\ud800-\udbff]/.test(s[p - 1]!) && /[\udc00-\udfff]/.test(s[p] ?? '')) continue;
    expect(mapped.position(newDoc, mapped.offset(newDoc, p))).toBe(p);
  }
}

describe('byte edits', () => {
  for (const format of FORMATS) {
    const name = `${format.encoding}${format.bom ? ' BOM' : ''} ${JSON.stringify(format.eol)}`;
    const units = format.encoding === 'latin1' ? LATIN1 : UNITS;
    it(`apply exactly: ${name}`, () => {
      fc.assert(
        fc.property(textArb(units).chain((t) => fc.tuple(fc.constant(t), changeArb(t.length, units))), ([t, ch]) => check(format, t, ch)),
        { numRuns: Math.ceil(RUNS / FORMATS.length) * 4 },
      );
    });
  }

  it('widen a change that cuts a surrogate pair (UTF-8)', () => {
    const f = FORMATS[0]!;
    // insert between the halves of 😀, delete one half, replace across a half
    check(f, 'x😀y', ChangeSet.of([{ from: 2, insert: 'é' }], 4));
    check(f, 'x😀y', ChangeSet.of([{ from: 1, to: 2 }], 4));
    check(f, 'x😀y', ChangeSet.of([{ from: 2, to: 3, insert: 'z' }], 4));
    check(f, '😀😀', ChangeSet.of([{ from: 1, to: 3, insert: '\n' }], 4));
  });

  it('keep latin-1 text out until it can be written, then send the composed change', () => {
    const f: TextFormat = { encoding: 'latin1', bom: false, eol: '\r\n', mixedEol: false };
    const d0 = Text.of(['caf', 'x']);
    const b = new FileBuffer('a.tex', d0, f);
    const c1 = ChangeSet.of([{ from: 3, insert: '€' }], d0.length);
    const d1 = c1.apply(d0);
    expect(b.change(d0, c1, d1)).toBeNull();
    expect(b.problem).toMatch(/cannot write U\+20AC in Latin-1/);
    expect(b.version).toBe(0);
    const c2 = ChangeSet.of([{ from: 3, to: 4, insert: 'é' }, { from: d1.length, insert: 'y' }], d1.length);
    const d2 = c2.apply(d1);
    const out = b.change(d1, c2, d2)!;
    expect(out.version).toBe(1);
    expect(b.problem).toBeNull();
    expect(decodeRaw(applyByteEdits(encodeText(d0.toString(), f), out.edits!), 'latin1')).toBe('café\r\nxy');
    expect(encodable(d2.toString(), 'latin1')).toBe(true);
  });
});

describe('version log', () => {
  it('maps positions of older versions through the changes since', () => {
    const d0 = Text.of(['hello world']);
    const log = new VersionLog(0, d0);
    const c1 = ChangeSet.of([{ from: 0, insert: 'oh, ' }], d0.length);
    const d1 = c1.apply(d0);
    log.push(1, d1, c1.desc);
    const c2 = ChangeSet.of([{ from: 9, to: 15 }], d1.length);
    const d2 = c2.apply(d1);
    log.push(2, d2, c2.desc);
    expect(d2.toString()).toBe('oh, hello');
    expect(log.mapPos(0, 0)).toBe(0);
    expect(log.mapPos(0, 0, 1)).toBe(4);
    expect(log.mapPos(0, 5)).toBe(9);
    expect(log.mapPos(1, 4)).toBe(4);
    expect(log.mapPos(2, 3)).toBe(3);
    expect(log.mapPos(7, 0)).toBeNull();
    expect(log.changesSince(0)!.mapPos(5)).toBe(9);
    log.push(3, d2, null);
    expect(log.mapPos(1, 4)).toBeNull();
    expect(log.mapPos(3, 2)).toBe(2);
  });
});
