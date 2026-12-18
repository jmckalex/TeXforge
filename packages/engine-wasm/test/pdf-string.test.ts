/**
 * A destination's name as pdfTeX and LuaTeX hand it to the host (patch 0011: the string as they
 * print it into the PDF) taken back to its value, which is what a link's printed /D reads as
 * (pdf-string.ts). The escaped forms are hyperref's (`\pdfescapestring`).
 */
import { describe, expect, it } from 'vitest';
import { printedStringValue } from '../src/pdf-string.ts';

const enc = new TextEncoder();
const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const value = (s: string): string => String.fromCharCode(...printedStringValue(bytes(s)));

describe('printedStringValue', () => {
  it('leaves names with nothing to undo as they are: the usual BibTeX keys and hyperref anchors', () => {
    for (const n of ['cite.Alpha/Beta:2020', 'cite.Gamma.2023', 'cite.eps-ilon_2019', 'cite.a+b@2021', "cite.o'neil;x=y!", 'section*.1', 'Hfootnote.12', 'cite.0@key', 'with space', '', 'x'])
      expect(value(n), n).toBe(n);
  });

  it('undoes the escapes of a literal string body', () => {
    expect(value('cite.key\\(1\\)')).toBe('cite.key(1)');
    expect(value('back\\\\slash')).toBe('back\\slash');
    expect(value('pct\\\\%sign')).toBe('pct\\%sign');
    expect(value('with\\040space')).toBe('with space');
    // UTF-8 bytes beyond ASCII, written in octal: the value is the bytes, one character each
    expect(value('M\\303\\274ller')).toBe(String.fromCharCode(...enc.encode('Müller')));
    expect(value('a\\nb\\rc\\td\\be\\ff')).toBe('a\nb\rc\td\be\ff');
    expect(value('one\\7two\\12three')).toBe('one\x07two\nthree');
    expect(value('\\1234')).toBe('S4'); // three octal digits at most
    expect(value('x\\qy')).toBe('xqy'); // an unknown escape: the character itself
    expect(value('a\\\nb')).toBe('ab'); // a line continued
    expect(value('a\\\r\nb')).toBe('ab');
    expect(value('a\r\nb')).toBe('a\nb'); // an end of line is read as LF
    expect(value('end\\')).toBe('end');
  });

  it('takes a string with its own parentheses as a literal string, and a hex string as one', () => {
    expect(value('(name)')).toBe('name');
    expect(value('(odd\\(name\\))')).toBe('odd(name)');
    expect(value('()')).toBe('');
    expect(value('<4d61>')).toBe('Ma');
    expect(value('<4D61>')).toBe('Ma');
    expect(value('<>')).toBe('');
    // not a hex string, as pdfTeX tells: odd length, or not hex digits; printed in parentheses
    expect(value('<4d6>')).toBe('<4d6>');
    expect(value('<4x>')).toBe('<4x>');
    expect(value('(only open')).toBe('(only open');
  });
});
