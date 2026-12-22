/**
 * The other hooks of patches 0005, 0006 and 0016 (not M1 gate items, but part of its delivery):
 *
 *  - 0006 tf_diag: errors with their message, help and source line; \errhelp; a fatal error;
 *    overfull boxes with their line range. Reporting them changes no output byte.
 *  - 0005 the clock: reading \year makes the engine report that it read the date, and a job that
 *    does not read it reports nothing; with tf.now on another day the dates in the output follow
 *    tf.now, not the environment. (Every LaTeX job reads the clock: expl3's \everyjob sets
 *    \c_sys_year_int and its siblings. Measured here, so that the core's owner sees it fail if
 *    that changes.)
 *  - 0016 stat reason: \pdffilesize and \pdffilemoddate ask for a 'full' stat, kpathsea's
 *    searches only 'probe'. (In LaTeX every file lookup is a \filesize: expl3's
 *    \file_full_name:n uses it as an expandable existence test. With patch 0015 those are
 *    'digits' instead, size-asker.test.ts; measured here too.)
 *  - host state: the stream table round-trips through hostState/setHostState.
 */
import { describe, expect, test } from 'vitest';
import type { EngineDiagnostic } from '@texforge/protocol';
import { EngineExitError, TfMode } from '../src/index.ts';
import {
  digest,
  fixture,
  haveEngine,
  haveReference,
  latexArgs,
  newEngine,
  newFs,
  runOursSliced,
  runStock,
  checkpoint,
  restore,
  runToEnd,
  runToPage,
} from './helpers.ts';

describe.skipIf(!haveEngine || !haveReference)('engine hooks', () => {
  test('0006: errors, \\errhelp and box warnings are reported, and the output is unchanged', async () => {
    const files = { 'doc.tex': fixture('errors.tex') };
    const ref = await runStock(files);
    const diags: EngineDiagnostic[] = [];
    const paths: (string | undefined)[] = [];
    const dfs = newFs(files);
    const diagnostic = (d: EngineDiagnostic) => {
      diags.push(d);
      paths.push(dfs.pathOf(d.handle));
    };
    const r = await runOursSliced(files, 2048, { fs: dfs, events: { diagnostic } });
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

  test('0006: a fatal error is reported as fatal, and the run exits', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\n\\begin{document}\n\\input{nonexistent-file}\n\\end{document}\n' };
    const diags: EngineDiagnostic[] = [];
    const dfs = newFs(files);
    const e = await newEngine(dfs, { events: { diagnostic: (d) => diags.push(d) } });
    e.boot(latexArgs());
    let caught: unknown;
    try {
      while (e.run(1 << 20) === 'yield') e.ctl.event = 0;
    } catch (x) {
      caught = x;
    }
    expect(caught).toBeInstanceOf(EngineExitError);
    expect((caught as EngineExitError).status).toBe(1);
    expect(diags.at(-1)).toMatchObject({ kind: 'fatal', message: 'Emergency stop', line: 3 });
    // LaTeX asks for another file name, and in nonstop mode that is fatal.
    expect(diags.at(-1)!.help).toMatch(/cannot \\read from terminal in nonstop modes/);
  });

  test('0005: reading the date is reported, and only then', async () => {
    const ini = ['-ini', '-interaction=nonstopmode', 'doc.tex'];
    let reads = 0;
    const count = { clockRead: () => void reads++ };
    await runOursSliced({ 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\message{no date here}\\end\n' }, 2048, { args: ini, events: count });
    expect(reads).toBe(0);
    await runOursSliced({ 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\message{\\the\\year}\\end\n' }, 2048, { args: ini, events: count });
    expect(reads).toBe(1);
    reads = 0;
    await runOursSliced({ 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\count1=\\time \\advance\\count1 by\\day \\message{\\pdfcreationdate}\\end\n' }, 2048, { args: ini, events: count });
    expect(reads).toBe(3);

    // LaTeX: expl3's \everyjob reads \time, \day, \month, \year at the very start of every job.
    const at: bigint[] = [];
    const dfs = newFs({ 'doc.tex': fixture('hello.tex') });
    const e = await newEngine(dfs, { events: { clockRead: () => void at.push(e.ctl.clock) } });
    e.boot(latexArgs());
    while (e.run(1 << 20) === 'yield') e.ctl.event = 0;
    e.finish();
    expect(at.length).toBeGreaterThan(0);
    expect(at.every((c) => c < 50n)).toBe(true);
  });

  test('0005: the date comes from tf.now', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\n\\typeout{[\\today]}\n\\begin{document}\nToday is \\today.\n\\end{document}\n' };
    const day1 = await runOursSliced(files, 2048);
    expect(new TextDecoder().decode(day1.outputs.get('doc.log'))).toMatch(/1 JAN 2025 00:00/);

    const dfs = newFs(files);
    const e = await newEngine(dfs, { now: Date.UTC(2026, 11, 13, 12, 0, 0) / 1000 });
    e.boot(latexArgs());
    while (e.run(1 << 20) === 'yield') e.ctl.event = 0;
    e.finish();
    expect(new TextDecoder().decode(dfs.written('/p/doc.log'))).toMatch(/13 DEC 2026 12:00/);
    const pdf = new TextDecoder('latin1').decode(dfs.written('/p/doc.pdf'));
    expect(pdf).toContain('/CreationDate (D:20261213120000Z)');
    expect(new TextDecoder().decode(dfs.written('/p/doc.log'))).toContain('[December 13, 2026]');
  });

  test('0005: tf_set_now after restoring a checkpoint taken before the clock was read', async () => {
    const ini = ['-ini', '-interaction=nonstopmode', 'doc.tex'];
    const files = { 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \n\\message{[\\the\\year-\\the\\month-\\the\\day/\\the\\time]}\n\\end\n' };
    const dfs = newFs(files);
    let reads = 0;
    const e = await newEngine(dfs, { events: { clockRead: () => void reads++ } });   // now = 2025-01-01 00:00 UTC
    e.boot(ini);
    const cp = checkpoint(e, dfs);   // the boot checkpoint: nothing has read the clock
    expect(reads).toBe(0);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(new TextDecoder().decode(dfs.written('/p/doc.log'))).toContain('[2025-1-1/0]');

    // Another day: restore the checkpoint, tell the engine the new time, run.
    restore(e, dfs, cp);
    e.setNow(BigInt(Date.UTC(2026, 11, 13, 12, 30, 0) / 1000));
    expect(e.ctl.now).toBe(BigInt(Date.UTC(2026, 11, 13, 12, 30, 0) / 1000));
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(new TextDecoder().decode(dfs.written('/p/doc.log'))).toContain('[2026-12-13/750]');
  });

  test('0005: assigning to \\year counts as reading the clock', async () => {
    const ini = ['-ini', '-interaction=nonstopmode', 'doc.tex'];
    let reads = 0;
    await runOursSliced({ 'doc.tex': '\\year=1999 \\global\\month=2 \\end\n' }, 2048, { args: ini, events: { clockRead: () => void reads++ } });
    expect(reads).toBe(2);
  });

  test('0016, 0061: \\pdffilesize asks for a stat of the size, \\pdffilemoddate for a full stat; searches only probe', async () => {
    const files = { 'doc.tex': '\\catcode`\\{=1 \\catcode`\\}=2 \\message{\\pdffilesize{data.txt} \\pdffilemoddate{data.txt}}\\end\n', 'data.txt': '12345' };
    const ini = ['-ini', '-interaction=nonstopmode', 'doc.tex'];
    const dfs = newFs(files);
    const r = await runOursSliced(files, 2048, { fs: dfs, args: ini });
    // Size 5; DirFs's fixed mtime (2025-01-01 00:00), in UTC under TF_MODE_CLOCK.
    expect(new TextDecoder().decode(r.outputs.get('doc.log'))).toContain('5 D:20250101000000Z');
    // 0061: the size alone for the one, size and time for the other.
    expect(dfs.stats.filter((s) => s.reason !== 'probe').map((s) => `${s.reason} ${s.path}`)).toEqual(['size /p/data.txt', 'full /p/data.txt']);
    expect(dfs.stats.filter((s) => s.reason === 'probe').length).toBeGreaterThan(0);

    // LaTeX: every file it looks up gets a stat through \filesize, which patch 0015 narrows to
    // the number of digits of the size; none is full.
    const latex = newFs({ 'doc.tex': fixture('hello.tex') });
    await runOursSliced({}, 2048, { fs: latex });
    const narrowed = new Set(latex.stats.filter((s) => s.reason === 'digits').map((s) => s.path));
    expect([...narrowed].sort()).toEqual([
      '/t/0/tex/latex/base/article.cls',
      '/t/0/tex/latex/base/size10.clo',
      '/t/0/tex/latex/l3backend/l3backend-pdftex.def',
    ]);
    expect(latex.stats.filter((s) => s.reason === 'full')).toEqual([]);
  });

  test('host state: streams round-trip through hostState and setHostState', async () => {
    const files = { 'doc.tex': fixture('article.tex') };
    const dfs = newFs(files);
    const e = await newEngine(dfs);
    e.boot(latexArgs());
    runToPage(e, 2);
    const hs = e.hostState();
    // The main file being read (by lines), and the log, .aux, .toc, .out and .pdf being written.
    const paths = hs.streams.map((s) => dfs.pathOf(s.handle)).sort();
    expect(paths).toEqual(['/p/doc.aux', '/p/doc.log', '/p/doc.out', '/p/doc.pdf', '/p/doc.tex', '/p/doc.toc']);
    expect(hs.streams.find((s) => dfs.pathOf(s.handle) === '/p/doc.tex')!.flags.texInput).toBe(true);
    expect(hs.cwd).toBe('/p');
    expect(hs.memoryBytes).toBe(e.memory.buffer.byteLength);
    e.setHostState(hs);
    expect(e.hostState()).toEqual(hs);
    expect(e.ctl.mode).toBe(TfMode.SLICED | TfMode.LINES | TfMode.CLOCK | TfMode.DIAG);
  });
});
