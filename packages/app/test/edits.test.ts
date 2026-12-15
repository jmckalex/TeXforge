// The editor-to-session adapter: the byte edit, applied to the old file, gives the new file
// (docs/13 M8b's oracle, for the placeholder's adapter).

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { applyByteEdits, byteEdit, byteOffset } from '../src/renderer/edits.ts';
import { bytesEqual, encodeText, type Eol, type TextFormat } from '../src/shared/text-format.ts';

const fmt = (encoding: TextFormat['encoding'], eol: Eol = '\n', bom = false): TextFormat => ({ encoding, eol, bom, mixedEol: false });

describe('byteEdit', () => {
  it('finds the changed range in bytes of the file as on disk', () => {
    expect(byteEdit('héllo\nworld', 'héllo\nthere world', fmt('utf-8'))).toEqual({ from: 7, to: 7, insert: new TextEncoder().encode('there ') });
    // CRLF: the line end before counts two bytes; a BOM counts three.
    expect(byteEdit('a\nb', 'a\nxb', fmt('utf-8', '\r\n', true))).toMatchObject({ from: 6, to: 6 });
    expect(byteEdit('same', 'same', fmt('utf-8'))).toBeNull();
  });

  it('does not cut a surrogate pair', () => {
    const e = byteEdit('a😀b', 'a😁b', fmt('utf-8'))!;
    expect(e.from).toBe(1);
    expect(e.to).toBe(5);
    expect(new TextDecoder().decode(e.insert)).toBe('😁');
  });

  it('applied to the old bytes gives the new bytes, property', () => {
    const text = fc.array(fc.oneof(fc.string({ unit: 'grapheme', maxLength: 6 }), fc.constantFrom('\n', 'é', '😀', '😁', 'ÿ')), { maxLength: 12 }).map((p) => p.join('').replace(/\r/g, ''));
    const format = fc.record({
      encoding: fc.constantFrom('utf-8' as const, 'utf-16le' as const, 'utf-16be' as const),
      eol: fc.constantFrom<Eol>('\n', '\r\n', '\r'),
      bom: fc.boolean(),
      mixedEol: fc.constant(false),
    });
    fc.assert(
      fc.property(text, text, format, (before, after, f) => {
        const e = byteEdit(before, after, f);
        const old = encodeText(before, f);
        const want = encodeText(after, f);
        const got = e ? applyByteEdits(old, [e]) : old;
        expect(bytesEqual(got, want)).toBe(true);
      }),
      { numRuns: 2000 },
    );
  });

  it('works for Latin-1 text, property', () => {
    const latin = fc.array(fc.integer({ min: 0x20, max: 0xff }).map((c) => String.fromCharCode(c)), { maxLength: 20 }).map((a) => a.join(''));
    fc.assert(
      fc.property(latin, latin, (before, after) => {
        const f = fmt('latin1', '\r\n');
        const e = byteEdit(before, after, f);
        const got = e ? applyByteEdits(encodeText(before, f), [e]) : encodeText(before, f);
        expect(bytesEqual(got, encodeText(after, f))).toBe(true);
      }),
    );
  });
});

describe('byteOffset', () => {
  it('counts bytes of the text before the position, BOM and line ends included', () => {
    expect(byteOffset('ab\ncd', 4, fmt('utf-8', '\r\n', true))).toBe(3 + 2 + 2 + 1);
    expect(byteOffset('é', 1, fmt('utf-16le', '\n', true))).toBe(2 + 2);
  });
});
