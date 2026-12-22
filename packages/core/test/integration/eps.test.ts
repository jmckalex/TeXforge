/**
 * EPS figures in pdfLaTeX and LuaLaTeX with the built-in repstopdf (docs/10 §6, graphics/eps-convert.ts):
 * epstopdf-base's request answered by TeXforge's Ghostscript in the graphics worker, waited for
 * inside the engine's `tf_system`, with no permission to run programs and no program started; the
 * PDF where epstopdf-base expects it, cropped to the bounding box (`--hires`: the high-resolution
 * one); a DOS EPS file's preview left out; Ghostscript's error in Problems, with its line; converted
 * again when the EPS file changes, never otherwise; the same figures in Export PDF.
 *
 * Every figure is made up here. Needs Ghostscript (`$MPTIKZ_DIR/dist/ghostscript-pdf`).
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import { epsAvailable, epsStats } from '../../src/graphics/eps-convert.ts';
import { developmentResources } from '../../src/host/resources.ts';
import { bundleDoc, openSession, pageText } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-eps-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');
const haveGs = epsAvailable(developmentResources());

const figure = (bbox: string, text: string, extra = '') =>
  `%!PS-Adobe-3.0 EPSF-3.0\n%%Creator: a test\n${bbox}%%EndComments\n${extra}0.5 setgray newpath 10 20 moveto 110 20 lineto 110 70 lineto 10 70 lineto closepath stroke\n0 setgray /Helvetica findfont 10 scalefont setfont 15 40 moveto (${text}) show\nshowpage\n%%EOF\n`;

const BOX = figure('%%BoundingBox: 10 20 110 70\n', 'Square figure');
const HIRES = figure('%%BoundingBox: 10 20 110 70\n%%HiResBoundingBox: 10.5 20.25 109.75 69.5\n', 'Fine figure');
const BROKEN = '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 50 50\n%%EndComments\n0 0 moveto\n10 10 foo\nshowpage\n';

/** A DOS EPS binary file: a header, the PostScript, and a TIFF preview that must not be drawn. */
function dosEps(ps: string): Uint8Array {
  const body = Buffer.from(ps, 'latin1');
  const tiff = Buffer.concat([Buffer.from('II*\u0000', 'latin1'), Buffer.alloc(200, 0xff)]);
  const h = Buffer.alloc(30);
  [0xc6d3d0c5, 30, body.length, 0, 0, 30 + body.length, tiff.length].forEach((v, i) => h.writeUInt32LE(v, i * 4));
  h.writeUInt16BE(0xffff, 28);
  return new Uint8Array(Buffer.concat([h, body, tiff]));
}

// kvoptions first: without it epstopdf-base's \epstopdfsetup does nothing
const MAIN = String.raw`\documentclass{article}
\usepackage{kvoptions}
\usepackage{graphicx}
\begin{document}
Square: \includegraphics{box.eps}

\sbox0{\includegraphics{box.eps}}Box width \the\wd0.

{\epstopdfsetup{program@epstopdf={repstopdf --hires}}\sbox0{\includegraphics{hires.eps}}\xdef\hw{\the\wd0}}Fine width \hw.

\includegraphics{preview.eps}

\includegraphics{broken.eps}
\end{document}
`;

let dirs = 0;
function project(files: Record<string, string | Uint8Array>): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, k), v);
  return dir;
}

function text(o: Opened): string {
  const b = o.client.currentBundles()[0]!;
  if (b.output.kind !== 'pdf-objects') throw new Error('expected PDF objects');
  const doc = bundleDoc(b.output, o.shared);
  const t = pageText(doc, 0);
  doc.destroy();
  return t;
}

function pdfText(file: string): string {
  const doc = mupdf.Document.openDocument(fs.readFileSync(file), 'application/pdf');
  const t = pageText(doc, 0);
  doc.destroy();
  return t;
}

/** Programs started on this computer while `f` runs (spawn, spawnSync, execFile…), by name. */
const started: string[] = [];
beforeAll(() => {
  const cp = createRequire(import.meta.url)('node:child_process') as Record<string, (...a: unknown[]) => unknown>;
  for (const k of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const orig = cp[k]!;
    cp[k] = (...a: unknown[]) => {
      started.push(path.basename(String(a[0])));
      return orig(...a);
    };
  }
  syncBuiltinESMExports();
});
const converters = () => started.filter((n) => /^(r?epstopdf|extractbb|gs|rungs|perl|texlua)\b/.test(n));

const files = () => ({ 'main.tex': MAIN, 'box.eps': BOX, 'hires.eps': HIRES, 'preview.eps': dosEps(figure('%%BoundingBox: 10 20 110 70\n', 'Preview figure')), 'broken.eps': BROKEN });

describe.skipIf(!haveGs)('EPS figures with the built-in repstopdf', () => {
  it('pdfLaTeX: shown, cropped, without the programs grant; Ghostscript\'s error placed; again only when the EPS changes; the export the same', { timeout: 600_000 }, async () => {
    const dir = project(files());
    const before = epsStats.converted;
    const t0 = performance.now();
    const o = await openSession(dir, { cacheDir, settings: { shellEscape: 'restricted', nativePrograms: false } });
    const open = performance.now() - t0;
    try {
      expect(o.client.phase).toBe('settled');
      const t = text(o);
      expect(t).toContain('Square figure');
      expect(t).toContain('Preview figure');
      expect(t).not.toContain('Fine figure'); // in a box that is not shown
      // cropped to the bounding box: 100 bp; with --hires, 99.25 bp
      expect(t).toContain('Box width 100.37474pt.');
      expect(t).toMatch(/Fine width 99\.6\d+pt\./);
      // four conversions: box, hires, preview, broken (each once, the second box from the overlay)
      expect(epsStats.converted - before).toBe(4);
      const times = epsStats.ms.slice(-4).map((x) => x.toFixed(0)).join(', ');
      // Ghostscript's error, in its line of the EPS file; LaTeX's own about the missing PDF; no grant asked
      const msgs = o.client.diagnostics.map((d) => d.message);
      expect(msgs.some((m) => /repstopdf: Ghostscript could not convert broken\.eps: undefined in foo \(line 5\)/.test(m)), msgs.join('\n')).toBe(true);
      expect(msgs.some((m) => /File `broken-eps-converted-to\.pdf' not found/.test(m))).toBe(true);
      expect(o.client.diagnostics.filter((d) => d.needs === 'native-programs')).toEqual([]);
      expect(msgs.some((m) => /installed on this computer|not available/.test(m))).toBe(false);
      // nothing in the project folder: the PDFs are in the build
      expect(fs.readdirSync(dir).sort()).toEqual(['box.eps', 'broken.eps', 'hires.eps', 'main.tex', 'preview.eps']);

      // An edit elsewhere: typeset again, nothing converted.
      const n = epsStats.converted;
      const at = o.text('main.tex').indexOf('Square:');
      const t1 = performance.now();
      o.edit('main.tex', at, at + 7, 'Squares:');
      await o.quiet();
      const again = performance.now() - t1;
      expect(text(o)).toContain('Squares:');
      expect(text(o)).toContain('Square figure');
      expect(epsStats.converted).toBe(n);

      // The EPS file changed: converted again, and the page shows it.
      const k = o.text('box.eps').indexOf('Square figure');
      o.edit('box.eps', k, k + 6, 'Edited');
      await o.quiet();
      expect(text(o)).toContain('Edited figure');
      expect(epsStats.converted).toBe(n + 1);

      // Export PDF: the same figures, from the generation, nothing converted.
      const a = await o.request({ type: 'export', to: path.join(scratch, `a${dirs}.pdf`), engine: 'wasm', id: 1 }, 'export', 1);
      expect(a.ok).toBe(true);
      const ta = pdfText(path.join(scratch, `a${dirs}.pdf`));
      expect(ta).toContain('Edited figure');
      expect(ta).toContain('Preview figure');
      expect(epsStats.converted).toBe(n + 1);

      // An export asked for at once after another change to the figure: it converts it itself.
      const j = o.text('box.eps').indexOf('Edited figure');
      o.edit('box.eps', j, j + 6, 'Second');
      const b = await o.request({ type: 'export', to: path.join(scratch, `b${dirs}.pdf`), engine: 'wasm', id: 2 }, 'export', 2);
      expect(b.ok, JSON.stringify(b)).toBe(true);
      expect(pdfText(path.join(scratch, `b${dirs}.pdf`))).toContain('Second figure');
      await o.quiet();
      expect(text(o)).toContain('Second figure');
      expect(epsStats.converted).toBe(n + 2);
      expect(converters()).toEqual([]);
      console.log(`timings: open and settle ${open.toFixed(0)} ms (the four conversions, the first with the worker's start, ${times} ms); typeset with the figures unchanged ${again.toFixed(0)} ms`);
    } finally {
      o.session.dispose();
    }
  });

  it.each<EngineName>(['lualatex'])('%s: shown, without the grant', { timeout: 600_000 }, async (engine) => {
    const dir = project({ 'main.tex': String.raw`\documentclass{article}\usepackage{graphicx}\begin{document}Lua: \includegraphics{box.eps}\end{document}`, 'box.eps': BOX.replace('Square figure', 'Lua figure') });
    const o = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'restricted', nativePrograms: false } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(text(o)).toContain('Lua figure');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('a project allowed to run programs uses the built-in one too, and starts none', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': String.raw`\documentclass{article}\usepackage{graphicx}\begin{document}\includegraphics{box.eps}\end{document}`, 'box.eps': BOX.replace('Square figure', 'Granted figure') });
    const o = await openSession(dir, { cacheDir, settings: { shellEscape: 'restricted', nativePrograms: true } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(text(o)).toContain('Granted figure');
      expect(converters()).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('an endless loop is stopped at the PostScript time limit; the document goes on without the figure', { timeout: 600_000 }, async () => {
    const dir = project({ 'main.tex': String.raw`\documentclass{article}\usepackage{graphicx}\begin{document}Loop: \includegraphics{loop.eps} after.\end{document}`, 'loop.eps': '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\n%%EndComments\n{} loop\n' });
    const o = await openSession(dir, { cacheDir, settings: { shellEscape: 'restricted' } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(text(o)).toContain('after.');
      expect(o.client.diagnostics.map((d) => d.message).join('\n')).toMatch(/Ghostscript was stopped after 1\d\.\d s/);
    } finally {
      o.session.dispose();
    }
  });
});
