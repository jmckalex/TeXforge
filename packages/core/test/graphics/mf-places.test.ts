// Where a Metafont run's characters were begun (graphics/mf-places.ts): the reports each
// `beginchar` makes taken out of the transcript, which is then as Metafont writes it without them,
// and the reports matched to the GF file's characters and to the lines of the files.
//
// The fixtures are the transcripts of TeX Live's Metafont (mf-nowin, proof mode) on a made-up font,
// with and without the reports (the banner's date made the same): titles, characters in a file it
// inputs (`a-rather-long-file-name-for-a-test-of-the-wrapping-of-the-log.mf`, one `beginchar("C"…`),
// a message long enough for a line of its own, two errors with parentheses in their context and
// help, characters made in a `for` loop, a `beginchar` over two lines.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inputLine, marksOfChars, MF_MARK_SETUP, spanAtLine, unmark } from '../../src/graphics/mf-places.ts';
import type { MfMark } from '../../src/graphics/mf-places.ts';
import { charSpans } from '../../src/graphics/mp-scan.ts';

const fixture = (name: string): string => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'latin1');
const enc = new TextEncoder();
const plain = '\\mode:=proof; nonstopmode; input fixture.mf; end';
const typed = `\\mode:=proof; nonstopmode; ${MF_MARK_SETUP} input fixture.mf; end`;
const LONG = 'a-rather-long-file-name-for-a-test-of-the-wrapping-of-the-log.mf';

describe('unmark', () => {
  it('takes the reports out and gives back the transcript Metafont writes without them', () => {
    const r = unmark(fixture('mf-marked.txt'), typed, plain);
    expect(r.log).toBe(fixture('mf-plain.txt'));
    expect(r.log).not.toMatch(/texforge/);
    expect(r.marks.map((m) => `${String.fromCharCode(m.code)}${m.line}`).join(' ')).toBe(
      'A3 B4 C1 D6 E8 F10 G10 H10 I10 J10 K10 L10 M10 N10 O10 P10 Q10 R10 S10 Z12',
    );
    expect(r.marks[0]!.files).toEqual(['fixture.mf']);
    // the file it inputs is open while its character is made, and closed after
    expect(r.marks[2]!.files).toEqual(['fixture.mf', LONG]);
    expect(r.marks[3]!.files).toEqual(['fixture.mf']);
    // the parentheses of an error's context and help are not files
    expect(r.marks.at(-1)!.files).toEqual(['fixture.mf']);
  });

  it('leaves a transcript without reports as it is', () => {
    const log = fixture('mf-plain.txt');
    expect(unmark(log, plain, plain)).toEqual({ log, marks: [] });
    // a command line other than the one run: nothing is put back
    expect(unmark(log, typed, plain).log).toBe(log);
  });
});

describe('marksOfChars', () => {
  const mark = (code: number, line: number): MfMark => ({ code, files: ['f.mf'], line });
  it('takes the reports in order when there are as many as characters, codes changed or not', () => {
    // Computer Modern's small caps: `code_offset` changes the code after beginchar
    const marks = [mark(65, 1), mark(65, 9)];
    expect(marksOfChars([65, 97], marks)).toEqual(marks);
  });
  it('else takes the next report with the code', () => {
    const marks = [mark(65, 1), mark(66, 5), mark(67, 9)];
    expect(marksOfChars([65, 67], marks)).toEqual([marks[0], marks[2]]);
    expect(marksOfChars([67, 65], marks)).toEqual([marks[2], null]);
  });
});

describe('inputLine', () => {
  it('finds the line that reads a file: input, Computer Modern’s generate, else the name alone', () => {
    const font = enc.encode('% generate roman: in a comment\nmode_setup;\ngenerate roman   % the driver\ninput sub/chars.mf;\nreadfrom("parts");\n');
    expect(inputLine(font, '/t/5/fonts/source/public/cm/roman.mf')).toBe(3);
    expect(inputLine(font, 'chars.mf')).toBe(4);
    expect(inputLine(font, '/somewhere/parts.mf')).toBe(5);
    expect(inputLine(font, 'romanu.mf')).toBeNull();
  });
});

describe('spanAtLine', () => {
  it('gives the beginchar … endchar a reported line is in', () => {
    const text = enc.encode('mode_setup;\nbeginchar("A",1,1,0);\n fill unitsquare;\nendchar;\nbeginchar(\n "B",1,1,0); fill unitsquare;\nendchar;\nshipit;\n');
    const spans = charSpans(text);
    expect(spanAtLine(spans, text, 2)?.line).toBe(2);
    // the line Metafont reports is that of the end of beginchar's arguments
    expect(spanAtLine(spans, text, 6)?.line).toBe(5);
    expect(spanAtLine(spans, text, 1)).toBeNull();
    expect(spanAtLine(spans, text, 8)).toBeNull();
  });
});
