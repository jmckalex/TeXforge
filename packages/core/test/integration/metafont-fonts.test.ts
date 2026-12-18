// Fonts that exist only as Metafont sources (docs/10 §1a; host/font-maker.ts, conductor/font-work.ts,
// texdist font-caches.ts): a run that misses one has it made with TeXforge's own Metafont, in
// WebAssembly, into TeXforge's font cache, and goes again; the next open finds it there. Every
// route (pdfLaTeX, LuaLaTeX, XeLaTeX, LaTeX with dvips), preview and export, for a bitmap (bbm,
// eiad) and for metrics only (T2A, whose glyphs then come from cm-super). The made files are the
// ones TeX Live's mktexpk and mktextfm make, byte for byte, under the same names.
//
// TeX Live's own font caches are hidden: TEXMFVAR and VARTEXFONTS point into a scratch folder
// before the distribution is opened (discovery is cached with them), and each route asks for
// sizes no other test here makes. TeXforge's data folder is the test's own; its formats are
// shared with the test run's data folder, when there is one, so that they are built once.
//
// Without Metafont in the resources (mp-tikz-wasm's metafont branch: mf.wasm, gftopk.wasm,
// metafont/mf.base), or with `metafont: false`, the run's diagnostic says what is missing, and a
// font made natively meanwhile is found at the next run.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import * as texdist from '@texforge/texdist';
import { defaultResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';
import { metafontAvailable } from '../../src/host/font-maker.ts';
import { maketexMag } from '../../src/host/metafont.ts';
import { dvipsUnavailable } from '../../src/dvips/index.ts';
import { openSession, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const outerData = process.env.TEXFORGE_DATA_DIR;
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-metafont-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const VAR = path.join(scratch, 'texmf-var');
const DATA = path.join(scratch, 'data');
process.env.TEXFORGE_DATA_DIR = DATA;
process.env.TEXMFVAR = VAR;
process.env.VARTEXFONTS = path.join(VAR, 'fonts');
// Formats and the engines' caches are made per TeX tree, whatever the font caches: shared.
if (outerData && path.resolve(outerData) !== DATA) {
  for (const d of ['formats', 'luatex', 'xetex', 'ls-R']) {
    const from = path.join(outerData, 'texmf-var', d);
    fs.mkdirSync(from, { recursive: true });
    fs.mkdirSync(path.join(DATA, 'texmf-var'), { recursive: true });
    fs.symlinkSync(from, path.join(DATA, 'texmf-var', d));
  }
}
const FONTS = path.join(DATA, 'texmf-var', 'fonts');
// Not vitest's MODE (=test), which mktextfm would take for the Metafont mode.
const { MODE: _mode, ...inherited } = process.env;
const nativeEnv = { ...inherited, TEXMFVAR: VAR, VARTEXFONTS: path.join(VAR, 'fonts'), SOURCE_DATE_EPOCH: '1735689600', FORCE_SOURCE_DATE: '1' };

const base = defaultResources();
const resources: SessionResources = { ...base, dataDir: DATA };
const tl = texdist.findTexLive(texdist.nodeHost());
const haveTl = tl.kind === 'texlive';
const haveMetafont = haveTl && metafontAvailable(base.toolDir);
const haveNativeMf = haveTl && which('mf') !== null && which('mktexpk') !== null && which('mktextfm') !== null;
const haveDvips = dvipsUnavailable(base) === null;
const work = path.join(scratch, 'mf-work');

function project(name: string, preamble: string, body: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`);
  return dir;
}

/** The Subtype of each font on the first page of a PDF. */
function fontTypes(bytes: Uint8Array): string[] {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf') as mupdf.PDFDocument;
  try {
    const types: string[] = [];
    doc
      .findPage(0)
      .get('Resources')
      .get('Font')
      .forEach((f) => types.push(f.resolve().get('Subtype').asName()));
    return types;
  } finally {
    doc.destroy();
  }
}

/** Files under the own font cache, relative to it. */
function cached(): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      if (e.isDirectory()) walk(path.join(d, e.name), rel ? `${rel}/${e.name}` : e.name);
      else out.push(rel ? `${rel}/${e.name}` : e.name);
    }
  };
  walk(FONTS, '');
  return out.sort();
}

const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error');
const making = (o: Opened) => o.messages.filter((m) => m.type === 'status' && /^Making the font/.test(m.detail ?? '')).map((m) => (m as { detail: string }).detail);

type Engine = 'pdflatex' | 'lualatex' | 'xelatex' | 'latex';
// Each route its own sizes, so that each makes its fonts itself.
const ROUTES: Array<{ engine: Engine; bbm: string; eiad: string; t2a: string; larm: string }> = [
  { engine: 'pdflatex', bbm: '13.1', eiad: '12.3', t2a: '17.28', larm: 'larm1728' },
  { engine: 'lualatex', bbm: '13.3', eiad: '12.5', t2a: '20.74', larm: 'larm2074' },
  { engine: 'xelatex', bbm: '13.5', eiad: '12.7', t2a: '24.88', larm: 'larm2488' },
  { engine: 'latex', bbm: '13.7', eiad: '12.9', t2a: '29.86', larm: 'larm2986' },
];

const DOCS: Record<'bbm' | 'eiad' | 't2a', (size: string) => [string, string]> = {
  // bbm's own sizes are steps (ubbm.fd): the route's size is asked for by name.
  bbm: (s: string) => [`\\usepackage{bbm}\n\\font\\bb=bbm10 at ${s}pt`, `Sets $\\mathbbm{N}\\subset\\mathbbm{R}$ and {\\bb ABC}.`],
  eiad: (s: string) => ['\\DeclareFontFamily{U}{eiad}{}\n\\DeclareFontShape{U}{eiad}{m}{n}{<->s*eiadcr10}{}', `Before {\\fontsize{${s}}{${s}}\\usefont{U}{eiad}{m}{n} Abc} after.`],
  t2a: (s: string) => ['\\usepackage[T2A]{fontenc}', `{\\fontsize{${s}}{${s}}\\selectfont \\CYRP\\cyrr\\cyri\\cyrv\\cyre\\cyrt.}`],
};

const timings: string[] = [];
afterAll(() => {
  if (timings.length) console.log(`metafont-fonts timings:\n${timings.join('\n')}`);
});

describe.runIf(haveMetafont)('fonts made with TeXforge\'s Metafont', () => {
  for (const r of ROUTES) {
    const run = r.engine === 'latex' && !haveDvips ? it.skip : it;
    run(`${r.engine}: bbm, eiad and T2A settle with their fonts made, preview and export; the next open finds them`, { timeout: 900_000 }, async () => {
      // The route once without such fonts first, so that the timings are of the fonts (the engine
      // compiled, its format and caches made).
      const warm = await openSession(project(`${r.engine}-warm`, '', 'Warm.'), { cacheDir: scratch, engine: r.engine, options: { resources } });
      warm.session.dispose();
      for (const [doc, size, expect1] of [
        ['bbm', r.bbm, /^pk\/ljfour\/public\/bbm\/bbm10\.\d+pk$/],
        ['eiad', r.eiad, /^pk\/ljfour\/public\/eiad\/eiadcr10\.\d+pk$/],
        ['t2a', r.t2a, new RegExp(`^tfm/lh/lh-t2a/${r.larm}\\.tfm$`)],
      ] as const) {
        const [pre, body] = DOCS[doc](size);
        const dir = project(`${r.engine}-${doc}`, pre, body);
        const before = new Set(cached());
        let t0 = Date.now();
        const o = await openSession(dir, { cacheDir: scratch, engine: r.engine, options: { resources } });
        const first = Date.now() - t0;
        try {
          expect(o.client.phase, JSON.stringify(errors(o))).toBe('settled');
          expect(errors(o)).toEqual([]);
          // dvips scales no bitmap of another size in its place (native dvips would have had it made).
          expect(o.client.diagnostics.filter((d) => /scaling \d+ instead/.test(d.message))).toEqual([]);
          expect(o.client.current().length).toBe(1);
          const made = cached().filter((f) => !before.has(f));
          expect(made.some((f) => expect1.test(f)), `${doc}: made ${made.join(', ')}`).toBe(true);
          expect(making(o).length, `${doc}: ${making(o).join('; ')}`).toBeGreaterThan(0);

          const to = path.join(scratch, `${r.engine}-${doc}.pdf`);
          const x = await o.request({ type: 'export', to, engine: 'wasm', id: 1 }, 'export', 1);
          expect(x.ok, JSON.stringify(x.diagnostics)).toBe(true);
          expect(x.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
          // The bitmaps as Type 3 fonts; T2A's metrics only are TeXforge's, its glyphs cm-super's Type 1 fonts.
          const exported = fontTypes(new Uint8Array(fs.readFileSync(to)));
          expect(exported).toContain(doc === 't2a' ? 'Type1' : 'Type3');
        } finally {
          o.session.dispose();
        }

        // Again: from TeXforge's cache, nothing made.
        const now = cached();
        t0 = Date.now();
        const o2 = await openSession(dir, { cacheDir: scratch, engine: r.engine, options: { resources } });
        const second = Date.now() - t0;
        try {
          expect(o2.client.phase, JSON.stringify(errors(o2))).toBe('settled');
          expect(errors(o2)).toEqual([]);
          expect(making(o2)).toEqual([]);
          expect(cached()).toEqual(now);
        } finally {
          o2.session.dispose();
        }
        timings.push(`  ${r.engine.padEnd(9)} ${doc.padEnd(5)} first open ${first} ms, second ${second} ms`);
      }
    });
  }

  it('pdfLaTeX: \\pdfpkmode and \\pdfpkresolution are what Metafont is asked for, as mktexpk would be', { timeout: 600_000 }, async () => {
    const dir = project('mode-cx', '\\pdfpkmode={cx}\n\\pdfpkresolution=300\n\\font\\bb=bbm10 at 11.7pt', 'Before {\\bb ABC} after.');
    const o = await openSession(dir, { cacheDir: scratch, options: { resources } });
    try {
      expect(o.client.phase, JSON.stringify(errors(o))).toBe('settled');
      // 300 dpi at 11.7/10: 351.
      expect(cached()).toContain('pk/cx/public/bbm/bbm10.351pk');
    } finally {
      o.session.dispose();
    }
  });

  it('a resolution with no mode mktexpk knows: Metafont is not run, and the diagnostic says why', { timeout: 600_000 }, async () => {
    // A font no other test here makes (no bitmap of it at another resolution to fall back on).
    const dir = project('mode-none', '\\pdfpkresolution=601\n\\font\\bb=bbmsl10 at 10.3pt', 'Before {\\bb ABC} after.');
    const o = await openSession(dir, { cacheDir: scratch, options: { resources } });
    try {
      expect(o.client.phase).toBe('failed');
      const e = errors(o).map((d) => d.message);
      expect(e).toEqual(['Font bbmsl10 exists only as Metafont source, and Metafont could not make its bitmaps: no Metafont mode is known for 601 dpi (mktexpk would stop too)']);
      expect(errors(o)[0]!.help).toContain('pdflatex main.tex');
      // The export tries once too, and says the same.
      const x = await o.request({ type: 'export', to: path.join(scratch, 'mode-none.pdf'), engine: 'wasm', id: 1 }, 'export', 1);
      expect(x.ok).toBe(false);
      expect(x.diagnostics.map((d) => d.message)).toContain(e[0]);
    } finally {
      o.session.dispose();
    }
  });

  it.runIf(haveNativeMf)('the bitmaps and metrics are TeX Live\'s mktexpk\'s and mktextfm\'s, byte for byte, under the same names', { timeout: 300_000 }, async () => {
    fs.mkdirSync(work, { recursive: true });
    const native = path.join(VAR, 'fonts');
    const mine = cached().filter((f) => /^pk\/ljfour\/public\/(bbm|eiad)\/|^tfm\/lh\//.test(f));
    expect(mine.length).toBeGreaterThanOrEqual(3);
    for (const f of mine) {
      const pk = /\/([a-z0-9]+)\.(\d+)pk$/.exec(f);
      if (pk) {
        const dpi = Number(pk[2]);
        execFileSync('mktexpk', ['--mfmode', '/', '--bdpi', '600', '--mag', maketexMag(dpi, 600), '--dpi', String(dpi), pk[1]!], { cwd: work, env: nativeEnv, stdio: 'ignore' });
      } else execFileSync('mktextfm', [path.basename(f, '.tfm')], { cwd: work, env: nativeEnv, stdio: 'ignore' });
      const theirs = path.join(native, f);
      expect(fs.existsSync(theirs), `${f} where TeX Live puts it`).toBe(true);
      expect(Buffer.compare(fs.readFileSync(path.join(FONTS, f)), fs.readFileSync(theirs)), f).toBe(0);
    }
  });
});

describe.runIf(haveTl)('fonts made from Metafont, without TeXforge\'s Metafont', () => {
  const noMetafont = { resources, metafont: false };

  it.runIf(haveNativeMf)('pdfLaTeX: one diagnostic naming the font; a bitmap made natively is found at the next run', { timeout: 600_000 }, async () => {
    const dir = project('pdf-native', '\\font\\bb=bbm10 at 13.9pt', 'Before {\\bb ABC} after.');
    const o = await openSession(dir, { cacheDir: scratch, options: noMetafont });
    try {
      expect(o.client.phase).toBe('failed');
      expect(errors(o).map((d) => d.message)).toEqual(['Font bbm10 exists only as Metafont source: this build of TeXforge cannot make its bitmaps']);
      const help = errors(o)[0]!.help ?? '';
      expect(help).toContain('bbm10.mf');
      expect(help).toContain('pdflatex main.tex in Terminal');

      // 13.9pt: 834 dpi, made natively into TeX Live's (scratch) cache.
      fs.mkdirSync(work, { recursive: true });
      execFileSync('mktexpk', ['--mfmode', 'ljfour', '--bdpi', '600', '--mag', maketexMag(834, 600), '--dpi', '834', 'bbm10'], { cwd: work, env: nativeEnv, stdio: 'ignore' });
      const t = o.text('main.tex');
      o.edit('main.tex', t.length, t.length, '% again\n');
      await o.quiet();
      expect(o.client.phase, JSON.stringify(errors(o))).toBe('settled');
      expect(errors(o)).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it.runIf(haveDvips)('LaTeX with dvips: the page is made anyway, and the font named', { timeout: 600_000 }, async () => {
    // A font no other test here makes: dvips would otherwise scale a bitmap made at another resolution.
    const dir = project('dvi-native', '\\font\\bb=bbmbx10 at 14.1pt', 'Before {\\bb ABC} after.');
    const o = await openSession(dir, { cacheDir: scratch, engine: 'latex', options: noMetafont });
    try {
      expect(o.client.phase).toBe('settled');
      expect(errors(o).map((d) => d.message)).toEqual(['dvips: Font bbmbx10 exists only as Metafont source: this build of TeXforge cannot make its bitmaps']);
      expect(o.client.current().length).toBe(1);
    } finally {
      o.session.dispose();
    }
  });
});
