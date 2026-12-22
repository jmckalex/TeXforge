/**
 * tfxetex's hooks, as hooks.test.ts and spike.test.ts test tfpdftex's (docs/04-engine-abi.md,
 * "XeTeX"):
 *
 *  - 0006 tf_diag: errors with message, help and line; \errhelp; a fatal error (a missing \input
 *    file in nonstop mode); an overfull box. The output is unchanged.
 *  - 0005 the clock: the date comes from tf.now (the log and the XDV preamble's comment), reads
 *    are reported, a checkpoint taken before the first read can be given another day.
 *  - 0016 stat reason: \filesize and \filemoddate ask for a full stat; with 0015, LaTeX's own
 *    lookups only for the number of digits.
 *  - checkpoints: one taken after page p1, the run taken on to p2 and rolled back, gives the bytes
 *    of a clean run; so does one restored into a fresh instance. ICU's data, mapped into the heap,
 *    and fontconfig's state are in linear memory like the rest.
 *  - host state: the stream table round-trips, the XDV among the streams.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import type { EngineDiagnostic } from '@texforge/protocol';
import { EngineExitError, TfMode } from '../src/index.ts';
import { type Checkpoint, type Files, type Outputs, checkpoint, digest, fixture, restore, runToEnd, runToPage, spikeDoc } from './helpers.ts';
import {
  haveXeEngine,
  haveXeReference,
  newXeEngine,
  newXeFs,
  runOursXeSliced,
  runStockXe,
  xeArgs,
} from './xetex-helpers.ts';

const dec = new TextDecoder();
const INI = ['-ini', '-interaction=nonstopmode', 'doc.tex'];

describe.skipIf(!haveXeEngine || !haveXeReference)('tfxetex hooks', () => {
  test('0006: errors, \\errhelp and box warnings are reported, and the output is unchanged', async () => {
    const files = { 'doc.tex': fixture('errors.tex') };
    const ref = await runStockXe(files);
    const diags: EngineDiagnostic[] = [];
    const paths: (string | undefined)[] = [];
    const dfs = newXeFs(files);
    const diagnostic = (d: EngineDiagnostic) => {
      diags.push(d);
      paths.push(dfs.pathOf(d.handle));
    };
    const r = await runOursXeSliced(files, 2048, { fs: dfs, events: { diagnostic } });
    expect(digest(r.outputs)).toEqual(digest(ref.outputs));
    expect(r.status).toBe(2);   // error_message_issued

    const [undef, custom, box, ...rest] = diags;
    expect(rest).toHaveLength(0);
    expect(undef).toMatchObject({ kind: 'error', message: 'Undefined control sequence', line: 3 });
    expect(undef!.help).toMatch(/^The control sequence at the end of the top line/);
    expect(paths).toEqual(['/p/doc.tex', '/p/doc.tex', '/p/doc.tex']);
    expect(custom).toMatchObject({ kind: 'error', message: 'A custom error', line: 6 });
    expect(custom!.help).toBe('This is the help text of the custom error.');
    expect(box).toMatchObject({ kind: 'overfull-hbox', line: 8 });
    expect(box!.message).toMatch(/^Overfull \\hbox \([\d.]+pt too wide\) detected at line 8$/);
  });

  test('0006: messages and help beyond ASCII arrive as UTF-8', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\n\\begin{document}\n\\errhelp{Hilfe für 𝔸.}\\errmessage{Fehler: Größe}\n\\end{document}\n' };
    const diags: EngineDiagnostic[] = [];
    await runOursXeSliced(files, 2048, { events: { diagnostic: (d) => diags.push(d) } });
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({ kind: 'error', message: 'Fehler: Größe', line: 3, help: 'Hilfe für 𝔸.' });
  });

  test('0006: a missing \\input file is a fatal error in nonstop mode, reported, and the run exits', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\n\\begin{document}\n\\input{nonexistent-file}\n\\end{document}\n' };
    const diags: EngineDiagnostic[] = [];
    const dfs = newXeFs(files);
    const e = await newXeEngine(dfs, { events: { diagnostic: (d) => diags.push(d) } });
    e.boot(xeArgs());
    let caught: unknown;
    try {
      while (e.run(1 << 20) === 'yield') e.ctl.event = 0;
    } catch (x) {
      caught = x;
    }
    expect(caught).toBeInstanceOf(EngineExitError);
    expect((caught as EngineExitError).status).toBe(1);
    expect(diags.at(-1)).toMatchObject({ kind: 'fatal', message: 'Emergency stop', line: 3 });
    expect(diags.at(-1)!.help).toMatch(/cannot \\read from terminal in nonstop modes/);
  });

  test('0005: reading the date is reported, and only then', async () => {
    let reads = 0;
    const count = { clockRead: () => void reads++ };
    await runOursXeSliced({ 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\message{no date here}\\end\n' }, 2048, { args: INI, events: count });
    expect(reads).toBe(0);
    await runOursXeSliced({ 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\message{\\the\\year}\\end\n' }, 2048, { args: INI, events: count });
    expect(reads).toBe(1);
    reads = 0;
    await runOursXeSliced({ 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\count1=\\time \\advance\\count1 by\\day \\message{\\creationdate}\\end\n' }, 2048, { args: INI, events: count });
    expect(reads).toBe(3);
    reads = 0;
    await runOursXeSliced({ 'doc.tex': '\\year=1999 \\global\\month=2 \\end\n' }, 2048, { args: INI, events: count });
    expect(reads).toBe(2);
  });

  test('0005: the date comes from tf.now, in the log and in the XDV preamble', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\n\\typeout{[\\today]}\n\\begin{document}\nToday is \\today.\n\\end{document}\n' };
    const day1 = await runOursXeSliced(files, 2048);
    expect(dec.decode(day1.outputs.get('doc.log'))).toMatch(/1 JAN 2025 00:00/);
    expect(dec.decode(day1.outputs.get('doc.xdv')!.subarray(0, 64))).toContain(' XeTeX output 2025.01.01:0000');

    const dfs = newXeFs(files);
    const e = await newXeEngine(dfs, { now: Date.UTC(2026, 11, 13, 12, 0, 0) / 1000 });
    e.boot(xeArgs());
    runToEnd(e);
    e.finish();
    expect(dec.decode(dfs.written('/p/doc.log'))).toMatch(/13 DEC 2026 12:00/);
    expect(dec.decode(dfs.written('/p/doc.log'))).toContain('[December 13, 2026]');
    expect(dec.decode(dfs.written('/p/doc.xdv')!.subarray(0, 64))).toContain(' XeTeX output 2026.12.13:1200');
  });

  test('0005: tf_set_now after restoring a checkpoint taken before the clock was read', async () => {
    const files = { 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \n\\message{[\\the\\year-\\the\\month-\\the\\day/\\the\\time]}\n\\end\n' };
    const dfs = newXeFs(files);
    let reads = 0;
    const e = await newXeEngine(dfs, { events: { clockRead: () => void reads++ } });
    e.boot(INI);
    const cp = checkpoint(e, dfs);
    expect(reads).toBe(0);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(dec.decode(dfs.written('/p/doc.log'))).toContain('[2025-1-1/0]');
    restore(e, dfs, cp);
    e.setNow(BigInt(Date.UTC(2026, 11, 13, 12, 30, 0) / 1000));
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(dec.decode(dfs.written('/p/doc.log'))).toContain('[2026-12-13/750]');
  });

  test('0016, 0061: \\filesize asks for a stat of the size, \\filemoddate for a full stat; searches only probe; LaTeX narrows', async () => {
    const files = { 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\message{\\filesize{data.txt} \\filemoddate{data.txt}}\\end\n', 'data.txt': '12345' };
    const dfs = newXeFs(files);
    const r = await runOursXeSliced(files, 2048, { fs: dfs, args: INI });
    expect(dec.decode(r.outputs.get('doc.log'))).toContain('5 D:20250101000000Z');
    // 0061: the size alone for the one, size and time for the other.
    expect(dfs.stats.filter((s) => s.reason !== 'probe').map((s) => `${s.reason} ${s.path}`)).toEqual(['size /p/data.txt', 'full /p/data.txt']);
    expect(dfs.stats.filter((s) => s.reason === 'probe').length).toBeGreaterThan(0);

    // LaTeX looks every file up through \filesize; 0015 asks only for the number of digits.
    const latex = newXeFs({ 'doc.tex': fixture('hello.tex') });
    await runOursXeSliced({}, 2048, { fs: latex });
    const narrowed = new Set(latex.stats.filter((s) => s.reason === 'digits').map((s) => s.path));
    expect([...narrowed].sort()).toEqual([
      '/t/0/tex/latex/base/article.cls',
      '/t/0/tex/latex/base/size10.clo',
      '/t/0/tex/latex/l3backend/l3backend-xetex.def',
    ]);
    expect(latex.stats.filter((s) => s.reason === 'full')).toEqual([]);
  });

  test('without -no-pdf XeTeX cannot open its output: popen() of xdvipdfmx is refused, and the run stops', async () => {
    const files = { 'doc.tex': fixture('hello.tex') };
    const asked: string[] = [];
    const dfs = newXeFs(files);
    const e = await newXeEngine(dfs, { events: { system: (cmd) => (asked.push(cmd), 0) } });
    e.boot(xeArgs().filter((a) => a !== '-no-pdf'));
    let caught: unknown;
    try {
      while (e.run(1 << 20) === 'yield') e.ctl.event = 0;
      e.finish();
    } catch (x) {
      caught = x;
    }
    // tf_system.c's popen() asks the host, which refuses every pipe without asking events.system.
    expect(asked).toEqual([]);
    expect(caught).toBeInstanceOf(EngineExitError);
    expect([...dfs.contents('/p').keys()].sort()).toEqual(['doc.aux', 'doc.log', 'doc.tex']);
    expect(e.terminal.join('\n')).toContain('No pages of output.');
  });

  test('-no-parse-first-line is accepted (as the core gives it to pdfTeX)', async () => {
    const files = { 'doc.tex': fixture('hello.tex') };
    const args = ['-no-parse-first-line', ...xeArgs()];
    const ref = await runStockXe(files, args);
    const r = await runOursXeSliced(files, 2048, { args });
    expect(r.status).toBe(0);
    expect(digest(r.outputs)).toEqual(digest(ref.outputs));
  });

  test('host state: streams round-trip through hostState and setHostState', async () => {
    const files = { 'doc.tex': fixture('article.tex') };
    const dfs = newXeFs(files);
    const e = await newXeEngine(dfs);
    e.boot(xeArgs());
    runToPage(e, 2);
    const hs = e.hostState();
    const paths = hs.streams.map((s) => dfs.pathOf(s.handle)).sort();
    expect(paths).toEqual(['/p/doc.aux', '/p/doc.log', '/p/doc.out', '/p/doc.tex', '/p/doc.toc', '/p/doc.xdv']);
    expect(hs.streams.find((s) => dfs.pathOf(s.handle) === '/p/doc.tex')!.flags.texInput).toBe(true);
    e.setHostState(hs);
    expect(e.hostState()).toEqual(hs);
    expect(e.ctl.mode).toBe(TfMode.SLICED | TfMode.LINES | TfMode.CLOCK | TfMode.DIAG);
  });
});

describe.skipIf(!haveXeEngine || !haveXeReference)('tfxetex checkpoints (spike tests C and D)', () => {
  // The spike's document with fontspec and a font looked up by name through fontconfig, and
  // \XeTeXinputencoding on a file read through ICU's converter.
  let files: Files;
  let ref: Outputs;
  let pages = 0;
  beforeAll(async () => {
    const latin1 = new Uint8Array([...new TextEncoder().encode('\\XeTeXinputencoding "iso-8859-1"\nLatin-1: caf'), 0xe9, 0x0a]);
    const doc = spikeDoc(40).replace('\\begin{document}', '\\usepackage{fontspec}\\setmainfont{Latin Modern Roman}\n\\begin{document}\n\\input{latin1}\n');
    const pass1: Files = { 'doc.tex': doc, 'latin1.tex': latin1 };
    const first = await runStockXe(pass1);
    files = { ...pass1 };
    for (const n of ['doc.aux', 'doc.toc', 'doc.out']) if (first.outputs.has(n)) files[n] = first.outputs.get(n)!;
    const r = await runStockXe(files);
    expect(r.status).toBe(0);
    ref = r.outputs;
    pages = Number(/Output written on doc\.xdv \((\d+) pages/.exec(dec.decode(ref.get('doc.log')))![1]);
  }, 120_000);

  test('the reference has many pages', () => {
    expect(pages).toBeGreaterThan(30);
  });

  let afterPage3: Checkpoint | undefined;
  for (const [p1, p2] of [
    [3, 20],
    [1, 30],
  ] as const) {
    test(`C: checkpoint after page ${p1}, run on to page ${p2}, roll back, finish`, async () => {
      const dfs = newXeFs(files);
      const e = await newXeEngine(dfs);
      e.boot(xeArgs());
      expect(runToPage(e, p1)).toBe('yield');
      expect(e.ctl.pages).toBe(p1);
      const cp = checkpoint(e, dfs);
      if (p1 === 3) afterPage3 = cp;
      expect(runToPage(e, p2)).toBe('yield');
      restore(e, dfs, cp);
      expect(e.ctl.pages).toBe(p1);
      expect(e.ctl.clock).toBe(cp.clock);
      runToEnd(e);
      expect(e.finish()).toBe(0);
      expect(digest(dfs.contents('/p'))).toEqual(digest(ref));
    }, 120_000);
  }

  test('D: the checkpoint after page 3, restored into a fresh instance', async () => {
    expect(afterPage3).toBeDefined();
    const cp = afterPage3!;
    const dfs = newXeFs(files);
    dfs.rollback(cp.fs);
    const e = await newXeEngine(dfs);
    restore(e, dfs, cp);
    expect(e.ctl.pages).toBe(3);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(digest(dfs.contents('/p'))).toEqual(digest(ref));
  }, 120_000);

  for (const every of [9973, 997]) {
    test(`B: pause and resume in place every ${every} points`, async () => {
      const r = await runOursXeSliced(files, every);
      expect(digest(r.outputs)).toEqual(digest(ref));
    }, 120_000);
  }
});
