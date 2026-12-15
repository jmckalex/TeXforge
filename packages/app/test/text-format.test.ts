// Encodings and line endings are preserved as found (docs/11 §4).

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  bytesEqual,
  decodeText,
  detectEol,
  encodeText,
  NEW_FILE_FORMAT,
  UnencodableError,
  type Eol,
  type TextFormat,
} from '../src/shared/text-format.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('decodeText', () => {
  it('detects UTF-8 with LF, CRLF and CR', () => {
    for (const [eol, name] of [['\n', 'LF'], ['\r\n', 'CRLF'], ['\r', 'CR']] as const) {
      const { text, format } = decodeText(enc(`a${eol}ü${eol}c${eol}`));
      expect(text, name).toBe('a\nü\nc\n');
      expect(format).toEqual({ encoding: 'utf-8', bom: false, eol, mixedEol: false });
    }
  });

  it('detects a UTF-8 byte-order mark', () => {
    const { text, format } = decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('x\r\ny')]));
    expect(text).toBe('x\ny');
    expect(format).toMatchObject({ encoding: 'utf-8', bom: true, eol: '\r\n' });
  });

  it('detects UTF-16 by its byte-order mark', () => {
    const le = decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x0a, 0x00, 0xe9, 0x00]));
    expect(le.text).toBe('A\né');
    expect(le.format.encoding).toBe('utf-16le');
    const be = decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x41, 0x00, 0x0d, 0x00, 0x0a]));
    expect(be.text).toBe('A\n');
    expect(be.format).toMatchObject({ encoding: 'utf-16be', eol: '\r\n' });
  });

  it('does not take an odd number of bytes after FF FE for UTF-16', () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x41]); // "ÿþA" in Latin-1
    const { text, format } = decodeText(bytes);
    expect(format.encoding).toBe('latin1');
    expect(text).toBe('ÿþA');
    expect(bytesEqual(encodeText(text, format), bytes)).toBe(true);
  });

  it('reads bytes that are not UTF-8 as Latin-1, which round-trips any bytes', () => {
    const bytes = new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a, 0x80, 0xff]);
    const { text, format } = decodeText(bytes);
    expect(format.encoding).toBe('latin1');
    expect(text).toBe('café\n\u0080ÿ');
    expect(bytesEqual(encodeText(text, format), bytes)).toBe(true);
  });

  it('reports mixed line endings and picks the most frequent', () => {
    expect(detectEol('a\r\nb\r\nc\nd')).toEqual({ eol: '\r\n', mixed: true });
    expect(detectEol('a\nb\nc\r\n')).toEqual({ eol: '\n', mixed: true });
    expect(detectEol('no line end')).toEqual({ eol: '\n', mixed: false });
    const { format } = decodeText(enc('a\r\nb\nc\r\n'));
    expect(format.mixedEol).toBe(true);
  });
});

describe('encodeText', () => {
  it('writes new files as UTF-8 with LF', () => {
    expect(bytesEqual(encodeText('a\nb\n', NEW_FILE_FORMAT), enc('a\nb\n'))).toBe(true);
  });

  it('refuses characters Latin-1 cannot hold, naming the line', () => {
    const f: TextFormat = { encoding: 'latin1', bom: false, eol: '\n', mixedEol: false };
    expect(() => encodeText('ok\nstill ok\n€ here', f)).toThrow(UnencodableError);
    try {
      encodeText('ok\nstill ok\n€ here', f);
    } catch (e) {
      expect((e as UnencodableError).line).toBe(3);
      expect((e as UnencodableError).message).toContain('U+20AC');
    }
  });

  it('round-trips every format, property', () => {
    const eols: Eol[] = ['\n', '\r\n', '\r'];
    const formats = fc.record({
      encoding: fc.constantFrom('utf-8' as const, 'utf-16le' as const, 'utf-16be' as const),
      bom: fc.boolean(),
      eol: fc.constantFrom(...eols),
    });
    // Text without CR (the editor never holds one) and without a leading U+FEFF (that is a BOM).
    const texts = fc.array(fc.oneof(fc.string({ unit: 'grapheme' }), fc.constant('\n')), { maxLength: 30 }).map((parts) =>
      parts.join('').replace(/\r/g, '').replace(/^﻿+/, ''),
    );
    fc.assert(
      fc.property(texts, formats, (text, f) => {
        // UTF-16 without a BOM is not detectable; such files are never produced by decodeText.
        const format: TextFormat = { ...f, bom: f.encoding === 'utf-8' ? f.bom : true, mixedEol: false };
        const bytes = encodeText(text, format);
        const back = decodeText(bytes);
        expect(back.text).toBe(text);
        expect(back.format.encoding).toBe(format.encoding);
        expect(back.format.bom).toBe(format.bom);
        if (text.includes('\n')) expect(back.format.eol).toBe(format.eol);
        expect(bytesEqual(encodeText(back.text, back.format), bytes)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('round-trips any bytes with consistent line endings, property', () => {
    const prefixes = [[], [0xef, 0xbb, 0xbf], [0xff, 0xfe], [0xfe, 0xff]];
    fc.assert(
      fc.property(fc.constantFrom(...prefixes), fc.uint8Array({ maxLength: 200 }), (prefix, raw) => {
        // Make line endings consistent: drop CR entirely.
        const bytes = new Uint8Array([...prefix, ...raw.filter((b) => b !== 0x0d)]);
        const { text, format } = decodeText(bytes);
        expect(bytesEqual(encodeText(text, format), bytes)).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });
});
