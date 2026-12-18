/**
 * Line input in tfxetex (patch 0004, docs/04-engine-abi.md §4.1 and "XeTeX"): as lines.test.ts
 * tests tfpdftex, the bytes handed to the engine are exactly the files' lines, with contiguous
 * frontiers, for LF, CRLF, CR, a last line without terminator, \read, and here also UTF-8 beyond
 * ASCII and a UTF-8 byte-order mark; the output is the stock program's. XeTeX's own cases: a
 * UTF-16 file is read through stdio as before (no lines), an empty file, and lines longer than the
 * buffer.
 */
import { describe, expect, test } from 'vitest';
import type { LineRead } from '../src/index.ts';
import { TfMode, digest } from './helpers.ts';
import { haveXeEngine, haveXeReference, newXeFs, runOursXeSliced, runStockXe } from './xetex-helpers.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The lines of `bytes` as input_line delimits them: [line bytes, offset after its terminator, terminated]. */
function expectedLines(bytes: Uint8Array): [Uint8Array, number, boolean][] {
  const out: [Uint8Array, number, boolean][] = [];
  let s = 0;
  while (s < bytes.length) {
    let t = s;
    while (t < bytes.length && bytes[t] !== 10 && bytes[t] !== 13) t++;
    let e = t;
    if (t < bytes.length) e = bytes[t] === 13 && bytes[t + 1] === 10 ? t + 2 : t + 1;
    out.push([bytes.subarray(s, t), e, t < bytes.length]);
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
    `Größe, café, naïve, Ελληνικά, and the last line of ${name}.`,
  ];
  return lines.join(eol) + (lastEol ? eol : '');
}

function utf16le(s: string, bom: boolean): Uint8Array {
  const out = new Uint8Array((bom ? 2 : 0) + s.length * 2);
  let i = 0;
  if (bom) {
    out[i++] = 0xff;
    out[i++] = 0xfe;
  }
  for (let k = 0; k < s.length; k++) {
    const c = s.charCodeAt(k);
    out[i++] = c & 0xff;
    out[i++] = c >> 8;
  }
  return out;
}

const files: Record<string, string | Uint8Array> = {
  'lf.tex': body('lf', '\n', true),
  'crlf.tex': body('crlf', '\r\n', true),
  'cr.tex': body('cr', '\r', true),
  'noeol.tex': body('noeol', '\n', false),
  'noeol-crlf.tex': body('noeolcrlf', '\r\n', false),
  'bom.tex': '\ufeff' + body('bom', '\n', true),
  'empty.tex': '',
  'utf16.tex': utf16le('Read from UTF-16: Größe.\n', true),
  'data.txt': 'first record\r\nsecond récord\nthird record',
  'doc.tex': [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\input{lf}',
    '\\input{crlf}',
    '\\input{cr}',
    '\\input{noeol}',
    '\\input{noeol-crlf}',
    '\\input{bom}',
    '\\input{empty}',
    '\\input{utf16}',
    '\\newread\\data \\openin\\data=data.txt',
    '\\read\\data to\\a \\read\\data to\\b \\read\\data to\\c',
    'Records: [\\a] [\\b] [\\c].',
    '\\closein\\data',
    '\\end{document}',
    '',
  ].join('\n'),
};

function checkFile(lines: LineRead[], content: string | Uint8Array) {
  const bytes = typeof content === 'string' ? enc.encode(content) : content;
  const want = expectedLines(bytes);
  expect(lines.map((l) => [...l.bytes])).toEqual(want.map((w) => [...w[0]]));
  expect(lines.map((l) => l.end)).toEqual(want.map((w) => w[1]));
  expect(lines.map((l) => l.terminated)).toEqual(want.map((w) => w[2]));
  let pos = 0;
  for (const l of lines) {
    expect(l.start).toBe(pos);
    pos = l.end;
  }
  expect(pos).toBe(bytes.length);
}

describe.skipIf(!haveXeEngine || !haveXeReference)('line input (XeTeX)', () => {
  test('LF, CRLF, CR, no final terminator, a byte-order mark, \\read: exact lines and frontiers', async () => {
    const ref = await runStockXe(files);
    expect(ref.status).toBe(0);
    const dfs = newXeFs(files);
    const r = await runOursXeSliced(files, 2048, { fs: dfs });
    expect(digest(r.outputs)).toEqual(digest(ref.outputs));
    expect(dec.decode(r.outputs.get('doc.log'))).not.toMatch(/^!/m);
    for (const n of ['lf.tex', 'crlf.tex', 'cr.tex', 'noeol.tex', 'noeol-crlf.tex', 'bom.tex', 'empty.tex', 'data.txt']) {
      expect(dfs.texInputs, n).toContain('/p/' + n);
      checkFile(dfs.linesOf('/p/' + n), files[n]!);
    }
    checkFile(dfs.linesOf('/p/doc.tex'), files['doc.tex']!);
    // UTF-16: its first line was read to see the encoding form, then the file through stdio.
    expect(dfs.linesOf('/p/utf16.tex')).toHaveLength(1);
    expect(dfs.openHandles()).toBe(0);
  });

  test('without TF_MODE_LINES the host reads nothing by lines and the output is the same', async () => {
    const ref = await runStockXe(files);
    const dfs = newXeFs(files);
    const r = await runOursXeSliced(files, 2048, { fs: dfs, mode: TfMode.SLICED | TfMode.CLOCK | TfMode.DIAG });
    expect(digest(r.outputs)).toEqual(digest(ref.outputs));
    expect(dfs.lines).toHaveLength(0);
    expect(dfs.texInputs).toHaveLength(0);
  });

  // buf_size is 200000 characters; a line has at most 4 bytes for each.
  for (const [what, n, consumed] of [
    ['more bytes than 4 for each character of the buffer: nothing consumed', 4 * 200_000 + 64, false],
    ['more characters than the buffer, fewer bytes than 4 for each', 200_001, true],
  ] as const) {
    test(`a line longer than the buffer is the engine's own error (${what})`, async () => {
      const long = { 'doc.tex': '\\relax\n' + 'x'.repeat(n) + '\n\\bye\n' };
      const args = ['-ini', '-interaction=nonstopmode', 'doc.tex'];
      const ref = await runStockXe(long, args);
      expect(ref.status).toBe(1);
      expect(ref.terminal.join('\n')).toContain('! Unable to read an entire line---bufsize=200000.');   // stderr, not the log
      const dfs = newXeFs(long);
      let status: number | undefined;
      try {
        await runOursXeSliced(long, 2048, { fs: dfs, args });
      } catch (e) {
        status = (e as { status?: number }).status;
      }
      expect(status).toBe(1);
      expect(dfs.linesOf('/p/doc.tex').map((l) => dec.decode(l.bytes))).toEqual(consumed ? ['\\relax', 'x'.repeat(n)] : ['\\relax']);
    });
  }
});
