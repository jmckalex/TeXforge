/**
 * The lint in main (docs/09 §7 "Lint"): ChkTeX's output read, its options, the worker and its time
 * limit, main's answer to a window. The tests that run ChkTeX itself use the module in
 * TEXFORGE_CHKTEX_DIR, else engines/dist (gate-chktex.sh runs them on the module it gates, with no
 * test skipped); without one they are skipped.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { answerLint, ChktexService, chktexDir, projectRc } from '../src/main/assist/chktex-service.ts';
import { chktexArgs, hasChktex, loadChktex, OUTPUT_FORMAT, parseOutput, runChktex, tabSizeOf, warningOptions } from '../src/main/assist/chktex-run.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const WORKER = path.join(here, '..', 'src', 'main', 'assist', 'chktex-worker.ts');
const moduleDir = process.env.TEXFORGE_CHKTEX_DIR || path.join(repo, 'engines', 'dist');
const haveModule = hasChktex(moduleDir);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-chktex-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('ChkTeX output and options', () => {
  it('reads one warning a line and leaves out anything else', () => {
    const w = parseOutput(["Warning\t2\t3\t4\t1\tNon-breaking space (`~') should have been used.", 'Error\t9\t20\t1\t4\t`enumerate\' expected, found `itemize\'.', 'chktex: something else', 'Message\t22\t1\t1\t1\tComment displayed. ']);
    expect(w).toEqual([
      { kind: 'warning', code: 2, line: 3, column: 4, length: 1, message: "Non-breaking space (`~') should have been used." },
      { kind: 'error', code: 9, line: 20, column: 1, length: 4, message: "`enumerate' expected, found `itemize'." },
      { kind: 'message', code: 22, line: 1, column: 1, length: 1, message: 'Comment displayed.' },
    ]);
  });

  it('runs quiet, without \\input, in its own format, the settings before the file', () => {
    expect(chktexArgs(['-n2'])).toEqual(['-q', '-I0', `-f${OUTPUT_FORMAT}`, '-n2', 'texforge.tex']);
    expect(warningOptions({ off: [24, 36], on: [46] })).toEqual(['-w46', '-n24', '-n36']);
  });

  it('knows the tab size a .chktexrc sets', () => {
    expect(tabSizeOf(null)).toBe(8);
    expect(tabSizeOf('TabSize = 4\n')).toBe(4);
    expect(tabSizeOf('TabSize { 2 }\n# TabSize = 9\n')).toBe(2);
    expect(tabSizeOf('TabSize = 0\n')).toBe(8);
  });

  it('finds the module among the packaged resources only, when packaged', () => {
    expect(chktexDir(true, '/App/Resources', { TEXFORGE_CHKTEX_DIR: '/elsewhere' }, '/x/out')).toBe(path.join('/App/Resources', 'tex', 'tools'));
    expect(chktexDir(false, '/App/Resources', { TEXFORGE_CHKTEX_DIR: '/elsewhere' }, '/x/out')).toBe('/elsewhere');
    expect(chktexDir(false, '/r', {}, '/repo/packages/app/out')).toBe(path.join('/repo', 'engines', 'dist'));
  });

  it('reads a project .chktexrc, but not a large one', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'p-'));
    expect(await projectRc(root)).toBeNull();
    fs.writeFileSync(path.join(root, '.chktexrc'), 'TabSize = 4\n');
    expect(await projectRc(root)).toBe('TabSize = 4\n');
    fs.writeFileSync(path.join(root, '.chktexrc'), 'x'.repeat(300 * 1024));
    expect(await projectRc(root)).toBeNull();
  });
});

/** A folder that passes for the module's (the fake workers never load it). */
function fakeModuleDir(): string {
  const d = fs.mkdtempSync(path.join(tmp, 'm-'));
  for (const f of ['chktex.mjs', 'chktex.wasm', 'chktexrc']) fs.writeFileSync(path.join(d, f), '');
  return d;
}
function fakeWorker(body: string): string {
  const f = path.join(fs.mkdtempSync(path.join(tmp, 'w-')), 'worker.mjs');
  fs.writeFileSync(f, `import { parentPort } from 'node:worker_threads';\n${body}\n`);
  return f;
}
const job = { text: 'See \\cite{x}.\n', rc: null, options: [] };

describe('the time limit', () => {
  it('stops a check that runs too long, and the next check gets a new thread', async () => {
    // a worker that never answers its first job (a stand-in for a check in an endless loop) and answers the rest
    const worker = fakeWorker(`let n = 0;\nparentPort.on('message', (m) => { if (n++ === 0 && !process.env.SECOND) { for (;;) {} } parentPort.postMessage({ id: m.id, ok: true, out: { warnings: [], notes: [], exit: 0, stdout: [] }, ms: 1 }); });`);
    const service = new ChktexService({ dir: fakeModuleDir(), workerFile: worker, limitMs: 300 });
    const t0 = performance.now();
    const first = await service.check('w:a.tex', job);
    expect(first).toMatchObject({ ok: false, reason: 'timeout' });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(service.stopped).toBe(1);
    // the thread that looped is gone: this check runs in a new one, whose first job also loops
    const second = await service.check('w:a.tex', job);
    expect(second).toMatchObject({ ok: false, reason: 'timeout' });
    expect(service.stopped).toBe(2);
    service.close();
  });

  it('replaces a waiting check of the same file, and never rejects', async () => {
    const worker = fakeWorker(`parentPort.on('message', (m) => setTimeout(() => parentPort.postMessage({ id: m.id, ok: true, out: { warnings: [], notes: [], exit: 0, stdout: [] }, ms: 1 }), 50));`);
    const service = new ChktexService({ dir: fakeModuleDir(), workerFile: worker, limitMs: 2000 });
    const a = service.check('w:a.tex', job);
    const b = service.check('w:a.tex', job);
    const c = service.check('w:a.tex', job);
    expect(await b).toMatchObject({ ok: false, reason: 'superseded' });
    expect(await a).toMatchObject({ ok: true });
    expect(await c).toMatchObject({ ok: true });
    service.close();
    expect(await service.check('w:a.tex', job)).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('is unavailable without the module or its worker', async () => {
    expect(new ChktexService({ dir: path.join(tmp, 'none'), workerFile: WORKER }).available()).toBe(false);
    expect(new ChktexService({ dir: fakeModuleDir(), workerFile: null }).available()).toBe(false);
    const service = new ChktexService({ dir: null, workerFile: WORKER });
    expect(await answerLint(service, undefined, tmp, 1, { file: 'a.tex', text: 'x' })).toEqual({ status: 'unavailable' });
  });
});

describe.skipIf(!haveModule)('ChkTeX in WebAssembly', () => {
  it('finds the warnings the lint is for, at their lines and columns', async () => {
    const mod = await loadChktex(moduleDir);
    const out = await runChktex(mod, { text: 'See \\cite{x} and pages 1-5. Wait...\n', rc: null, options: [] });
    expect(out.warnings.map((w) => [w.code, w.line, w.column, w.length])).toEqual([
      [2, 1, 4, 1],
      [8, 1, 25, 1],
      [11, 1, 33, 3],
    ]);
    expect(out.notes).toEqual([]);
  });

  it('honours % chktex N, the settings and a .chktexrc', async () => {
    const mod = await loadChktex(moduleDir);
    const codes = async (text: string, rc: string | null, options: string[]): Promise<number[]> => (await runChktex(mod, { text, rc, options })).warnings.map((w) => w.code);
    expect(await codes('See \\cite{x}.\n', null, [])).toEqual([2]);
    expect(await codes('See \\cite{x}. % chktex 2\n', null, [])).toEqual([]);
    expect(await codes('See \\cite{x}.\n', null, ['-n2'])).toEqual([]);
    expect(await codes('See \\myref{x}.\n', null, [])).toEqual([]);
    expect(await codes('See \\myref{x}.\n', 'Linker { \\myref }\n', [])).toEqual([2]);
  });

  it('says what it could not use, and keeps nothing from one check to the next', async () => {
    const mod = await loadChktex(moduleDir);
    const bad = await runChktex(mod, { text: 'a\n', rc: null, options: ['-n99'] });
    expect(bad.notes.join(' ')).toMatch(/Illegal warning number/);
    const next = await runChktex(mod, { text: 'See \\cite{x}.\n', rc: null, options: [] });
    expect(next.warnings.map((w) => w.code)).toEqual([2]);
    expect(next.notes).toEqual([]);
  });

  it('runs in its worker thread, and main answers a window with it', async () => {
    const service = new ChktexService({ dir: moduleDir, workerFile: WORKER });
    expect(service.available()).toBe(true);
    const root = fs.mkdtempSync(path.join(tmp, 'p-'));
    fs.writeFileSync(path.join(root, '.chktexrc'), 'TabSize = 4\n');
    const reply = await answerLint(service, { chktex: true, warnings: '-8' }, root, 7, { file: 'a.tex', text: 'See \\cite{x} and 1-5.\n' });
    expect(reply).toMatchObject({ status: 'ok', tabSize: 4, notes: [] });
    expect(reply.status === 'ok' && reply.warnings.map((w) => w.code)).toEqual([2]);
    expect(await answerLint(service, { chktex: false }, root, 7, { file: 'a.tex', text: 'x' })).toEqual({ status: 'off' });
    expect(await answerLint(service, {}, root, 7, { file: 3, text: 'x' })).toMatchObject({ status: 'error' });
    expect(await answerLint(service, {}, root, 7, null)).toMatchObject({ status: 'error' });
    service.close();
  });

  it('checks a long paper well within its time limit', async () => {
    const mod = await loadChktex(moduleDir);
    const para = 'Lattice paths are counted again, see \\cite{key} and pages 10-12 of the survey... e.g. this "quote" here.\n';
    const t0 = performance.now();
    const out = await runChktex(mod, { text: para.repeat(5000), rc: null, options: [] });
    expect(out.warnings.length).toBeGreaterThan(5000);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
