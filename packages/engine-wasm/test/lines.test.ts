/**
 * M1 gate 3: with tf_read_line (TF_MODE_LINES), the bytes handed to the engine are exactly the
 * file's lines, and the frontier after each is the offset after its terminator, for LF, CRLF and
 * a last line with no terminator (docs/04-engine-abi.md §4.1). Also CR alone, which input_line
 * accepts too, empty lines, trailing spaces, and a \read stream.
 *
 * "Handed to the engine": DirFs copies each line straight into the engine's buffer and records
 * what it copied; that the engine then typeset exactly what the stock program typesets from the
 * same files (reading them itself with getc) shows that it received those lines and nothing else.
 */
import { describe, expect, test } from 'vitest';
import { TfMode, digest, haveEngine, haveReference, newFs, runOursSliced, runStock } from './helpers.ts';
import type { LineRead } from '../src/index.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The lines of `text` as input_line delimits them: [line, offset after its terminator, terminated]. */
function expectedLines(bytes: Uint8Array): [string, number, boolean][] {
  const out: [string, number, boolean][] = [];
  let s = 0;
  while (s < bytes.length) {
    let t = s;
    while (t < bytes.length && bytes[t] !== 10 && bytes[t] !== 13) t++;
    let e = t;
    if (t < bytes.length) e = bytes[t] === 13 && bytes[t + 1] === 10 ? t + 2 : t + 1;
    out.push([dec.decode(bytes.subarray(s, t)), e, t < bytes.length]);
    s = e;
  }
  return out;
}

function body(name: string, eol: string, lastEol: boolean): string {
  const lines = [
    `% ${name}: lines ended by ${JSON.stringify(eol)}`,
    `\\section{File ${name}}`,
    `The first line of ${name}, with trailing spaces.   `,
    '',
    'A paragraph after an empty line, then a line with only spaces:',
    '      ',
    `and the last line of ${name}.`,
  ];
  return lines.join(eol) + (lastEol ? eol : '');
}

const files = {
  'lf.tex': body('lf', '\n', true),
  'crlf.tex': body('crlf', '\r\n', true),
  'cr.tex': body('cr', '\r', true),
  'noeol.tex': body('noeol', '\n', false),
  'noeol-crlf.tex': body('noeolcrlf', '\r\n', false),
  'data.txt': 'first record\r\nsecond record\nthird record',
  'doc.tex': [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\input{lf}',
    '\\input{crlf}',
    '\\input{cr}',
    '\\input{noeol}',
    '\\input{noeol-crlf}',
    '\\newread\\data \\openin\\data=data.txt',
    '\\read\\data to\\a \\read\\data to\\b \\read\\data to\\c',
    'Records: [\\a] [\\b] [\\c].',
    '\\closein\\data',
    '\\end{document}',
    '',
  ].join('\n'),
};

function checkFile(lines: LineRead[], content: string) {
  const bytes = enc.encode(content);
  const want = expectedLines(bytes);
  expect(lines.map((l) => dec.decode(l.bytes))).toEqual(want.map((w) => w[0]));
  expect(lines.map((l) => l.end)).toEqual(want.map((w) => w[1]));
  expect(lines.map((l) => l.terminated)).toEqual(want.map((w) => w[2]));
  // Contiguous from 0 to the end: nothing skipped, nothing read twice, nothing read ahead.
  let pos = 0;
  for (const l of lines) {
    expect(l.start).toBe(pos);
    pos = l.end;
  }
  expect(pos).toBe(bytes.length);
}

describe.skipIf(!haveEngine || !haveReference)('line input', () => {
  test('LF, CRLF, CR, no final terminator, \\read: exact lines and frontiers', async () => {
    const ref = await runStock(files);
    const dfs = newFs(files);
    const r = await runOursSliced(files, 2048, { fs: dfs });
    expect(digest(r.outputs)).toEqual(digest(ref.outputs));
    for (const n of ['lf.tex', 'crlf.tex', 'cr.tex', 'noeol.tex', 'noeol-crlf.tex', 'data.txt']) {
      expect(dfs.texInputs, n).toContain('/p/' + n);
      checkFile(dfs.linesOf('/p/' + n), files[n as keyof typeof files]);
    }
    // The main file too: its first line was read during boot, the rest by the main loop.
    checkFile(dfs.linesOf('/p/doc.tex'), files['doc.tex']);
    expect(dfs.openHandles()).toBe(0);
  });

  test('without TF_MODE_LINES the host reads nothing by lines and the output is the same', async () => {
    const ref = await runStock(files);
    const dfs = newFs(files);
    const r = await runOursSliced(files, 2048, { fs: dfs, mode: TfMode.SLICED | TfMode.CLOCK | TfMode.DIAG });
    expect(digest(r.outputs)).toEqual(digest(ref.outputs));
    expect(dfs.lines).toHaveLength(0);
    expect(dfs.texInputs).toHaveLength(0);
  });

  test('a line longer than the buffer is the engine\'s own error, with nothing consumed', async () => {
    const long = { 'doc.tex': '\\relax\n' + 'x'.repeat(200_001) + '\n\\bye\n' };
    const ref = await runStock(long, ['-ini', '-interaction=nonstopmode', 'doc.tex']);
    const dfs = newFs(long);
    let status: number | undefined;
    try {
      await runOursSliced(long, 2048, { fs: dfs, args: ['-ini', '-interaction=nonstopmode', 'doc.tex'] });
    } catch (e) {
      status = (e as { status?: number }).status;
    }
    expect(ref.status).toBe(1);
    expect(status).toBe(1);
    const lines = dfs.linesOf('/p/doc.tex');
    expect(lines.map((l) => dec.decode(l.bytes))).toEqual(['\\relax']);
  });
});
