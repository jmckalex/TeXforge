// XeLaTeX in the session (xetex-var.ts, xetex-seed.ts; docs/10 §5a): from a fresh data folder,
// fontconfig's list of fonts is made by a run of its own in a worker thread, once per TeX
// distribution; the document's first run then opens no font file but those of the families it
// uses, writes no cache, and is taken from a checkpoint after an edit. A second session finds the
// list ready, and a font installed in a font folder is found at the next open.
//
// With the preview back end linked into tfxetex (docs/04 §7.9), the pages are checked as the viewer
// gets them; a build linked with the stub (tfxetex.json "xdv": "stub") runs in the ordinary mode,
// which writes XDV and no PDF, and only the XDV is checked. Skipped without tfxetex.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineFs } from '@texforge/protocol';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import { openDistribution } from '../../src/host/distribution.ts';
import type { DistributionOptions } from '../../src/host/distribution.ts';
import type { EngineFactory } from '../../src/host/engine-host.ts';
import { enginePreviews } from '../../src/host/engines.ts';
import { wasmEngine } from '../../src/host/engine-host.ts';
import { defaultResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';
import { FONT_CACHE_DIR } from '../../src/host/xetex-var.ts';
import { bundleDoc, openSession, pageText } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const base = defaultResources();
const haveEngine = fs.existsSync(path.join(base.engineDir, 'tfxetex.wasm'));
const previews = haveEngine && enginePreviews(base.engineDir, 'xetex');
/** Whether the module's xdvipdfmx can be called on a whole XDV file (export): with the back end. */
const converts = previews;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-xetex-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** A fresh data folder: no format, no font list. */
const resources: SessionResources = { ...base, dataDir: path.join(scratch, 'data') };

const FONT = /^\/t\/\d+\/.*\.(otf|ttf|ttc|otc|dfont)$/i;

/** The engine, with the font files each instance opens (through its file layer) recorded. */
function counting(opened: string[]): EngineFactory {
  return (o) => {
    const f = o.fs;
    const fs2: EngineFs = { ...bind(f), open: (p, flags) => (FONT.test(p) && opened.push(p), f.open(p, flags)) };
    return wasmEngine({ ...o, fs: fs2 });
  };
}

function bind(f: EngineFs): EngineFs {
  return {
    stat: (p, r) => f.stat(p, r),
    readdir: (p) => f.readdir(p),
    open: (p, flags) => f.open(p, flags),
    close: (h) => f.close(h),
    read: (h, into, at) => f.read(h, into, at),
    readLine: (h, into) => f.readLine(h, into),
    write: (h, from, at) => f.write(h, from, at),
    size: (h) => f.size(h),
    truncate: (h, n) => f.truncate(h, n),
    unlink: (p) => f.unlink(p),
    rename: (a, b) => f.rename(a, b),
    mkdir: (p) => f.mkdir(p),
  };
}

function project(name: string, preamble: string, body: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n\\usepackage{fontspec}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`);
  return dir;
}

const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error');
const statuses = (o: Opened) => o.messages.flatMap((m) => (m.type === 'status' && m.detail ? [m.detail] : []));
const cacheFiles = (dir: string) => fs.readdirSync(path.join(dir, FONT_CACHE_DIR)).filter((n) => n.endsWith('.cache-12')).sort();
const xeVarDirs = () => {
  const d = path.join(resources.dataDir, 'texmf-var', 'xetex');
  return fs.existsSync(d) ? fs.readdirSync(d).map((n) => path.join(d, n)) : [];
};
const MiB = (n: number) => `${(n / 2 ** 20).toFixed(0)} MiB`;
/** The text of each page the viewer has (preview mode). */
const viewerTexts = (o: Opened) =>
  o.client.currentBundles().map((b) => {
    if (b.output.kind !== 'pdf-objects') throw new Error(`expected PDF objects, got ${b.output.kind}`);
    const doc = bundleDoc(b.output, o.shared);
    try {
      return pageText(doc, 0);
    } finally {
      doc.destroy();
    }
  });
const log = (o: Opened) => new TextDecoder('latin1').decode(o.session.host!.vfs.overlayFile('/p/main.log') ?? new Uint8Array(0));

describe.skipIf(!haveEngine)('XeLaTeX from a fresh data folder', () => {
  it('the font list is made off the thread once; the first run opens only the fonts it uses; an edit is typeset from a checkpoint', { timeout: 900_000 }, async () => {
    const dir = project('pagella', '\\setmainfont{TeX Gyre Pagella}', 'Pagella, by its name. \\textit{Italic.}\n\\typeout{MARK-ONE}');
    const opened: string[] = [];
    const t0 = performance.now();
    const o = await openSession(dir, { cacheDir: scratch, engine: 'xelatex', options: { resources, engine: counting(opened) } });
    const ms = performance.now() - t0;
    try {
      expect(o.client.phase, JSON.stringify(errors(o).slice(0, 3))).toBe('settled');
      expect(errors(o)).toEqual([]);
      const s = statuses(o);
      expect(s.some((x) => /^XeLaTeX: preparing the font list, once for this TeX distribution/.test(x)), s.join('\n')).toBe(true);
      expect(s.some((x) => /^XeLaTeX: font list ready in [\d.]+ s$/.test(x)), s.join('\n')).toBe(true);
      expect(o.session.xeSeed).toMatchObject({ ok: true, where: 'worker' });
      const [var1, ...others] = xeVarDirs();
      expect(others).toEqual([]);
      const caches = cacheFiles(var1!);
      expect(caches.length).toBeGreaterThan(50);
      // The document's runs opened the families it uses (Pagella, and Latin Modern, which the
      // kernel loads by file name), and nothing to make the list.
      const files = [...new Set(opened.map((p) => path.basename(p)))].sort();
      expect(files.filter((f) => !/^(texgyrepagella|lm)/i.test(f)), files.join(' ')).toEqual([]);
      expect(files.some((f) => /^texgyrepagella-regular/i.test(f)), files.join(' ')).toBe(true);
      expect(cacheFiles(var1!)).toEqual(caches);
      expect(o.session.host!.vfs.overlayFile('/p/main.xdv')?.length ?? 0).toBeGreaterThan(0);
      expect(log(o)).toMatch(/MARK-ONE/);
      expect(log(o)).toMatch(/TeXGyrePagella/);
      if (previews) {
        expect(o.session.host!.vfs.overlayFile('/p/main.pdf')?.length ?? 0).toBeGreaterThan(0);
        expect(viewerTexts(o).join('\n')).toMatch(/Pagella, by its name\.\s+Italic\./);
      }
      console.log(`xetex: ${o.session.distribution?.tree.label}, ${previews ? 'preview mode' : 'ordinary mode (no preview back end)'}`);
      console.log(`xetex: first open ${(ms / 1000).toFixed(1)} s (font list ${((o.session.xeSeed?.ms ?? 0) / 1000).toFixed(1)} s, ${caches.length} cache files), fonts opened ${files.length}: ${files.join(' ')}`);

      // An edit: taken from a checkpoint, not from the start.
      const restores = o.session.host!.totals.restores;
      const at = o.text('main.tex').indexOf('\\typeout{MARK-ONE}');
      o.edit('main.tex', at, at, '\\newpage Second page. \\typeout{MARK-TWO}\n');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      expect(o.session.host!.pages.length).toBe(2);
      // Preview mode delivers pages as PDF objects (bundles); the ordinary mode as pages without PDF.
      expect(previews ? o.client.bundles.size : o.client.pages.size).toBe(2);
      expect(o.client.violations).toEqual([]);
      expect(o.session.host!.totals.restores).toBeGreaterThan(restores);
      expect(log(o)).toMatch(/MARK-TWO/);
      if (previews) expect(viewerTexts(o)[1]).toMatch(/Second page\./);
      // The saved PDF: XDV from an ordinary-mode run, made into a PDF by the module's xdvipdfmx.
      const to = path.join(scratch, 'pagella.pdf');
      const r = await o.request({ type: 'export', to, engine: 'wasm', id: 1 }, 'export', 1);
      if (converts) {
        expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
        const pdf = mupdf.Document.openDocument(fs.readFileSync(to), 'application/pdf');
        try {
          expect(pdf.countPages()).toBe(2);
          expect(pageText(pdf, 0)).toMatch(/Pagella, by its name\.\s+Italic\./);
        } finally {
          pdf.destroy();
        }
      } else {
        expect(r.ok).toBe(false);
        expect(r.diagnostics.map((d) => d.message).join('\n')).toMatch(/has no xdvipdfmx\. Nothing was exported/);
        expect(fs.existsSync(to)).toBe(false);
      }
      const st = o.session.host!.store.stats();
      console.log(`xetex: memory ${MiB(o.session.host!.engine!.memory.buffer.byteLength)}, checkpoints ${st.checkpoints}: ${MiB(st.bytesLive)} live, ${MiB(st.bytesCold)} cold`);
    } finally {
      o.session.dispose();
    }

    // Opened again: the list is ready, nothing is prepared.
    const o2 = await openSession(dir, { cacheDir: scratch, engine: 'xelatex', options: { resources } });
    try {
      expect(o2.client.phase).toBe('settled');
      expect(statuses(o2).filter((x) => /font list/.test(x))).toEqual([]);
      expect(o2.session.xeSeed).toBeNull();
    } finally {
      o2.session.dispose();
    }
  });

  it.skipIf(!fs.existsSync('/System/Library/Fonts/Monaco.ttf'))('a font installed in a font folder is found at the next open, the folder read again', { timeout: 900_000 }, async () => {
    // A font folder of the test's own in place of the computer's: Monaco is not in it at first.
    const fonts = path.join(scratch, 'font-folder');
    fs.mkdirSync(fonts, { recursive: true });
    const distribution = (d: DistributionOptions) => openDistribution({ ...d, systemFonts: [fonts] });
    const dir = project('installed', '', '{\\fontspec{Monaco}Monaco.}');
    const open = () => openSession(dir, { cacheDir: scratch, engine: 'xelatex', options: { resources, distribution } });

    let o = await open();
    try {
      expect(errors(o).map((d) => d.message).join('\n')).toMatch(/Monaco/);
    } finally {
      o.session.dispose();
    }
    fs.copyFileSync('/System/Library/Fonts/Monaco.ttf', path.join(fonts, 'Monaco.ttf'));
    o = await open();
    try {
      expect(statuses(o).some((x) => /^XeLaTeX: the computer's fonts have changed/.test(x)), statuses(o).join('\n')).toBe(true);
      expect(statuses(o).some((x) => /^XeLaTeX: font list up to date in/.test(x)), statuses(o).join('\n')).toBe(true);
      expect(errors(o)).toEqual([]);
      expect(log(o)).toMatch(/Monaco/);
    } finally {
      o.session.dispose();
    }
  });
});

// The fuzzer's XeLaTeX regressions (tf fuzz … --engine xelatex writes them to oracle/regressions-xetex):
// each replays with no failure. oracle.test.ts replays regressions/, which never starts XeTeX.
const REGRESSIONS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'oracle', 'regressions-xetex');
const regressions = fs.existsSync(REGRESSIONS) ? fs.readdirSync(REGRESSIONS).filter((n) => n.endsWith('.json')).sort() : [];
describe.skipIf(!haveEngine || regressions.length === 0)('XeLaTeX regressions (oracle/regressions-xetex)', () => {
  it.each(regressions)('%s', { timeout: 900_000 }, async (name) => {
    const { replay } = await import('../../src/conductor/oracle/replay.ts');
    const { loadScript } = await import('../../src/conductor/oracle/script.ts');
    const { script, base } = loadScript(path.join(REGRESSIONS, name));
    const r = await replay(script, base, { convergent: script.convergent, log: (l) => console.log(l) });
    expect(r.failures).toEqual([]);
  });
});
