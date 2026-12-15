/**
 * M9, Stage A gate 3: with tf_read_line (TF_MODE_LINES), the bytes tfluatex is handed are exactly
 * the file's lines, and the frontier after each is the offset after its terminator, for LF, CRLF and
 * a last line with no terminator (docs/04-engine-abi.md §4.1); also CR alone (LuaTeX's input_line
 * accepts it too), empty lines, trailing spaces, and a \read stream. The LuaTeX version of
 * lines.test.ts, with LuaLaTeX and the stock luatex.wasm as the reference.
 *
 * "Handed to the engine": DirFs copies each line straight into the engine's buffer and records what
 * it copied; that the engine then typeset exactly what the stock program typesets from the same
 * files (reading them itself with getc) shows that it received those lines and nothing else.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TfMode } from '../src/index.ts';
import type { LineRead } from '../src/index.ts';
import type { Files } from './helpers.ts';
import {
  digestMap,
  ensureLuaVar,
  haveLuaEngine,
  haveLuaReference,
  lockLuaTests,
  LUA_LOCK_WAIT_MS,
  LUAVAR,
  MANIFEST,
  newLuaFs,
  runLuaSliced,
  runStockLua,
  unlockLuaTests,
  walkDisk,
} from './luatex-helpers.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The lines of `bytes` as input_line delimits them: [line, offset after its terminator, terminated]. */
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
    `and the last line of ${name}, with a non-ASCII letter: café.`,
  ];
  return lines.join(eol) + (lastEol ? eol : '');
}

const files: Record<string, string> = {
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


// One LuaTeX test file at a time, whatever the runner's parallelism (luatex-helpers.ts).
beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
describe.skipIf(!haveLuaEngine || !haveLuaReference)('LuaTeX line input', () => {
  let vin: Map<string, Uint8Array>;
  let ref: Record<string, string>;
  beforeAll(async () => {
    await ensureLuaVar();
    vin = walkDisk(LUAVAR);
    vin.delete(MANIFEST);
    const r = await runStockLua(files, undefined, vin);
    expect(r.status).toBe(0);
    ref = digestMap(r.outputs);
  }, 600_000);

  test('LF, CRLF, CR, no final terminator, \\read: exact lines and frontiers', async () => {
    const dfs = newLuaFs(files);
    const r = await runLuaSliced(files, 2048, { fs: dfs, mode: TfMode.SLICED | TfMode.LINES | TfMode.CLOCK | TfMode.DIAG });
    expect(r.status).toBe(0);
    expect(digestMap(r.outputs)).toEqual(ref);
    for (const n of ['lf.tex', 'crlf.tex', 'cr.tex', 'noeol.tex', 'noeol-crlf.tex', 'data.txt']) {
      expect(dfs.texInputs, n).toContain('/p/' + n);
      checkFile(dfs.linesOf('/p/' + n), files[n]!);
    }
    // The main file too: its first line was read during boot, the rest by the main loop.
    checkFile(dfs.linesOf('/p/doc.tex'), files['doc.tex']!);
    // Only TeX source is read by lines: nothing under /t (the tree: .sty, .cls, .lua, fonts) was
    // handed out as lines except the TeX files LaTeX \input-s, and nothing Lua opened.
    const lineFiles = new Set(dfs.lines.map((l) => l.path));
    for (const p of lineFiles) expect(p, p).toMatch(/\.(tex|sty|cls|clo|cfg|def|fd|aux|toc|txt|ltx)$/);
  });

  test('without TF_MODE_LINES the host reads nothing by lines and the output is the same', async () => {
    const dfs = newLuaFs(files);
    const r = await runLuaSliced(files, 2048, { fs: dfs, mode: TfMode.SLICED | TfMode.CLOCK | TfMode.DIAG });
    expect(digestMap(r.outputs)).toEqual(ref);
    expect(dfs.lines).toHaveLength(0);
    expect(dfs.texInputs).toHaveLength(0);
  });

  test("a line longer than the buffer is the engine's own error, with nothing of it consumed", async () => {
    const args = ['-ini', '-interaction=nonstopmode', 'doc.tex'];
    const long: Files = { 'doc.tex': '\\relax\n' + 'x'.repeat(200_001) + '\n\\end\n' };
    const stock = await runStockLua(long, args, vin);
    const dfs = newLuaFs(long);
    let status: number | undefined;
    try {
      status = (await runLuaSliced(long, 2048, { fs: dfs, args })).status;
    } catch (e) {
      status = (e as { status?: number }).status;
    }
    expect(stock.status).toBe(1);
    expect(status).toBe(1);
    expect(dfs.linesOf('/p/doc.tex').map((l) => dec.decode(l.bytes))).toEqual(['\\relax']);
  });
});
