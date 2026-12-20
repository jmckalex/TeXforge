// PDF figures in the session (handover/engine-pdf-inclusion.md): corpus/pdf-figures against a
// native latexmk build, pixels and text per page; its export; a figure regenerated on disk, in the
// project and outside it (BuildSettings.outside 'any'); and a short fuzz with figures replaced.
//
// The native builds run here, one at a time, in scratch copies with the dates fixed as the session
// fixes them. Skipped without a TeX Live (latexmk on the PATH).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import type { SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { REPO_ROOT } from '../../src/host/tree.ts';
import { fuzzScript } from '../../src/conductor/oracle/fuzz.ts';
import { replay } from '../../src/conductor/oracle/replay.ts';
import { projectFiles, projectVariants } from '../../src/conductor/oracle/script.ts';
import { bundleDoc, NOW, openSession, pageText, pixmap, same, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-pdf-figures-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const latexmk = which('latexmk');
const CORPUS = path.join(REPO_ROOT, 'corpus/pdf-figures');

/** A native latexmk build of `dir`/main.tex (a scratch copy), the dates fixed as the session fixes them. */
function nativeBuild(dir: string): Uint8Array {
  try {
    execFileSync(latexmk!, ['-pdf', '-interaction=nonstopmode', 'main.tex'], {
      cwd: dir,
      env: { ...process.env, SOURCE_DATE_EPOCH: String(NOW), FORCE_SOURCE_DATE: '1', TZ: 'UTC' },
      stdio: 'pipe',
      timeout: 300_000,
    });
  } catch (e) {
    const log = path.join(dir, 'main.log');
    const tail = fs.existsSync(log) ? fs.readFileSync(log, 'latin1').split('\n').slice(-40).join('\n') : '(no log)';
    throw new Error(`latexmk failed in ${dir}\n${tail}`);
  }
  return new Uint8Array(fs.readFileSync(path.join(dir, 'main.pdf')));
}

let copies = 0;
/** A copy of `from` (and of `extra` files into it) in scratch, for a session or a native build. */
function copy(from: string, extra: Record<string, Uint8Array | string> = {}): string {
  const dir = path.join(scratch, `c${++copies}`);
  fs.cpSync(from, dir, { recursive: true, verbatimSymlinks: true });
  for (const [k, v] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(dir, k)), { recursive: true });
    fs.writeFileSync(path.join(dir, k), v);
  }
  return dir;
}

/** A copy of `proj` beside it (names that climb out of it reach the same files). */
function sibling(proj: string): string {
  const dir = `${proj}-native${++copies}`;
  fs.cpSync(proj, dir, { recursive: true, verbatimSymlinks: true });
  return dir;
}

/** Each current page against the native PDF's: pixels at twice the resolution, then the text. */
function expectPagesEqual(o: Opened, pdfBytes: Uint8Array, what: string): void {
  const pdf = mupdf.Document.openDocument(pdfBytes, 'application/pdf');
  const bundles = o.client.currentBundles();
  expect(bundles.length, `${what}: pages`).toBe(pdf.countPages());
  for (const [i, bu] of bundles.entries()) {
    expect(bu.output.kind, `${what}: page ${i + 1} output`).toBe('pdf-objects');
    expect(bu.provisional, `${what}: page ${i + 1} provisional`).toBeFalsy();
    const bd = bundleDoc(bu.output as PdfObjectsOutput, o.shared);
    expect(same(pixmap(pdf, i), pixmap(bd, 0)), `${what}: page ${i + 1} pixels`).toBe(true);
    expect(pageText(bd, 0), `${what}: page ${i + 1} text`).toBe(pageText(pdf, i));
    bd.destroy();
  }
  pdf.destroy();
}

const invalidations = (o: Opened, from: number) => o.messages.slice(from).filter((m): m is Extract<SessionMessage, { type: 'invalidated' }> => m.type === 'invalidated');
const open = (dir: string, extra: Partial<Parameters<typeof openSession>[1]> = {}) => openSession(dir, { cacheDir: scratch, ...extra });
// A checkpoint after every page, for the tests of where a run starts again: the page that first read
// the figure, whatever the engine's speed (by default a page is not followed by one within 50 ms of
// engine time of the last, and these pages can be quicker than that).
const everyPage = { pageSpacingMs: 0 };

describe.skipIf(!latexmk)('PDF figures', () => {
  it('corpus/pdf-figures settles; every page equals the native build in pixels and text; the export too', { timeout: 600_000 }, async () => {
    const dir = copy(CORPUS);
    const t0 = performance.now();
    const o = await open(dir);
    try {
      console.log(`pdf-figures: settled in ${(performance.now() - t0).toFixed(0)} ms, ${o.client.currentBundles().length} pages`);
      expect(o.client.phase, JSON.stringify(o.client.diagnostics.slice(0, 5))).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const native = nativeBuild(copy(CORPUS));
      expectPagesEqual(o, native, 'pdf-figures');

      // The export: a separate engine writing the whole PDF.
      const to = path.join(scratch, 'pdf-figures-export.pdf');
      const r = await o.request({ type: 'export', to, engine: 'wasm', id: 3 }, 'export', 3);
      expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
      const pdf = mupdf.Document.openDocument(fs.readFileSync(to), 'application/pdf');
      const nat = mupdf.Document.openDocument(native, 'application/pdf');
      expect(pdf.countPages()).toBe(nat.countPages());
      for (let i = 0; i < pdf.countPages(); i++) {
        expect(same(pixmap(pdf, i), pixmap(nat, i)), `export page ${i + 1} pixels`).toBe(true);
        expect(pageText(pdf, i), `export page ${i + 1} text`).toBe(pageText(nat, i));
      }
      pdf.destroy();
      nat.destroy();
    } finally {
      o.session.dispose();
    }
  });

  it('a figure regenerated on disk: typeset again from the page that first read it, as a native build of the new files', { timeout: 600_000 }, async () => {
    const dir = copy(CORPUS);
    const o = await open(dir, { options: { conductor: everyPage } });
    try {
      expect(o.client.phase).toBe('settled');
      // bars17.pdf is first read on page 3 (after page 2 has shipped), plot13.pdf (Figure 1, and again
      // on page 4) on page 1.
      for (const [file, variant] of [['figures/bars17.pdf', 'heights.pdf'], ['figures/plot13.pdf', 'wider.pdf']] as const) {
        const bytes = fs.readFileSync(path.join(CORPUS, 'fuzz-variants', file, variant));
        const mark = o.messages.length;
        const pagesBefore = o.client.currentBundles().map((b) => b.output);
        // As `tf watch` reports a file another program rewrote: its whole new content.
        fs.writeFileSync(path.join(dir, file), bytes);
        o.client.sentChange();
        o.session.receive({ type: 'files', changes: [{ file, version: 1, text: new Uint8Array(bytes) }] });
        await o.quiet();
        expect(o.client.phase, file).toBe('settled');
        const inv = invalidations(o, mark);
        expect(inv.length, file).toBeGreaterThan(0);
        const from = Math.min(...inv.map((m) => m.from));
        console.log(`${file} regenerated: typeset again from page ${from + 1}`);
        // Pages before the first read are not typeset again: the same outputs as before.
        for (let i = 0; i < from; i++) expect(o.client.currentBundles()[i]!.output, `${file}: page ${i + 1}`).toEqual(pagesBefore[i]);
        expect(from, `${file}: from its first read`).toBe(file === 'figures/bars17.pdf' ? 2 : 0);
        expectPagesEqual(o, nativeBuild(copy(dir)), `${file} regenerated`);
      }
    } finally {
      o.session.dispose();
    }
  });

  it("a figure outside the project (outside: 'any'), by a climbing name and by its full path, regenerated by another program", { timeout: 600_000 }, async () => {
    const world = path.join(scratch, 'world');
    const proj = path.join(world, 'paper');
    const shared = path.join(world, 'shared figures');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(shared, { recursive: true });
    fs.copyFileSync(path.join(CORPUS, 'figures/plot13.pdf'), path.join(shared, 'plot.pdf'));
    fs.copyFileSync(path.join(CORPUS, 'figures/flow15.pdf'), path.join(shared, 'flow.pdf'));
    fs.writeFileSync(
      path.join(proj, 'main.tex'),
      [
        '\\documentclass{article}',
        '\\usepackage{graphicx}',
        '\\begin{document}',
        'A first page of text, with no figure on it.',
        '\\newpage',
        'The plot, from a folder beside the project:',
        '',
        '\\includegraphics[width=8cm]{"../shared figures/plot.pdf"}',
        '',
        'And a chart by its full path:',
        '',
        `\\includegraphics[width=6cm]{"${shared}/flow.pdf"}`,
        '\\end{document}',
        '',
      ].join('\n'),
    );
    const o = await open(proj, { options: { watchOutside: false, conductor: everyPage }, settings: { outside: 'any' } });
    try {
      expect(o.client.phase, JSON.stringify(o.client.diagnostics)).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error' || d.needs)).toEqual([]);
      expectPagesEqual(o, nativeBuild(sibling(proj)), 'outside figures');

      // Another program writes a new version; the watcher's report (made here by hand) reaches the session.
      fs.copyFileSync(path.join(CORPUS, 'fuzz-variants/figures/plot13.pdf/wider.pdf'), path.join(shared, 'plot.pdf'));
      const mark = o.messages.length;
      const watched = o.session.host!.vfs.watched().map((w) => w.path);
      expect(watched.some((p) => p.endsWith('/plot.pdf'))).toBe(true);
      expect(o.session.outsideChanged(watched)).toBe(1);
      o.client.sentChange();
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      const inv = invalidations(o, mark);
      expect(inv.length).toBeGreaterThan(0);
      expect(Math.min(...inv.map((m) => m.from)), 'page 1 is kept').toBe(1);
      expectPagesEqual(o, nativeBuild(sibling(proj)), 'outside figure regenerated');
    } finally {
      o.session.dispose();
    }
  });

  it('the oracle: a short fuzz of corpus/pdf-figures, figures replaced on disk among the edits', { timeout: 1_200_000 }, async () => {
    const files = projectFiles({ project: CORPUS, main: 'main.tex', events: [] });
    expect(files.has('figures/plot13.pdf')).toBe(true);
    expect([...files.keys()].some((k) => k.startsWith('fuzz-variants/'))).toBe(false);
    const variants = projectVariants(CORPUS);
    expect([...variants.keys()].sort()).toEqual(['figures/bars17.pdf', 'figures/curve.pdf', 'figures/plot13.pdf']);
    const script = fuzzScript({ seed: 6, files, main: 'main.tex', edits: 40, variants });
    expect(script.events.some((e) => e.type === 'replace')).toBe(true);
    const r = await replay(script, '.', { pollLimit: 5000, loopLimit: 2_000_000 });
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThan(0);
  });
});
