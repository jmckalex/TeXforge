// LuaLaTeX in the session (handover/session-beta.md, "LuaLaTeX"): the preview's pages against a
// native `lualatex` build of the same TeX Live, the export, a rollback across a font load, an
// endless Lua loop, and the cache tree's pieces.
//
// LuaTeX instances are large (128-650 MiB): this file keeps at most two alive (a session and its
// export) and holds the LuaTeX test lock for its whole run. The native builds run here, one at a
// time, with their own TEXMFVAR (a persistent directory under the system's temporary directory,
// so that the user's own luaotfload cache is never touched; its first use builds the names
// database natively, about half a minute). Skipped without a TeX Live (latexmk, lualatex).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { REPO_ROOT, formatBuild } from '../../src/host/tree.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import { bundleDoc, NOW, openSession, pageText, pixmap, same, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-luatex-'));
const latexmk = which('latexmk');
const lualatex = which('lualatex');
const NATIVE_VAR = path.join(os.tmpdir(), 'texforge-native-texmfvar');
beforeAll(() => lockLuaTests(), LUA_LOCK_WAIT_MS);
afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  unlockLuaTests();
});

const open = (dir: string, main = 'main.tex'): Promise<Opened> => openSession(dir, { cacheDir: scratch, main, engine: 'lualatex' });

/** A native latexmk -lualatex build of `dir`/`main`, the dates fixed as the session fixes them. */
function nativeBuild(dir: string, main = 'main.tex'): Uint8Array {
  try {
    execFileSync(latexmk!, ['-lualatex', '-interaction=nonstopmode', main], {
      cwd: dir,
      env: { ...process.env, SOURCE_DATE_EPOCH: String(NOW), FORCE_SOURCE_DATE: '1', TZ: 'UTC', TEXMFVAR: NATIVE_VAR },
      stdio: 'pipe',
      timeout: 600_000,
    });
  } catch (e) {
    const log = path.join(dir, main.replace(/\.tex$/, '.log'));
    const tail = fs.existsSync(log) ? fs.readFileSync(log, 'latin1').split('\n').slice(-40).join('\n') : '(no log)';
    const out = (e as { stdout?: Buffer }).stdout?.toString().split('\n').slice(-20).join('\n') ?? '';
    throw new Error(`latexmk -lualatex failed in ${dir}\n${out}\n${tail}`);
  }
  return new Uint8Array(fs.readFileSync(path.join(dir, main.replace(/\.tex$/, '.pdf'))));
}

/** Each preview page against the native PDF's: pixels at twice the resolution, then the text. */
function expectPagesEqual(o: Opened, pdfBytes: Uint8Array, what: string): void {
  const pdf = mupdf.Document.openDocument(pdfBytes, 'application/pdf');
  const bundles = o.client.currentBundles();
  expect(bundles.length, `${what}: pages`).toBe(pdf.countPages());
  for (const [i, bu] of bundles.entries()) {
    expect(bu.output.kind, `${what}: page ${i + 1} output`).toBe('pdf-objects');
    const bd = bundleDoc(bu.output as PdfObjectsOutput, o.shared);
    expect(same(pixmap(pdf, i), pixmap(bd, 0)), `${what}: page ${i + 1} pixels`).toBe(true);
    expect(pageText(bd, 0), `${what}: page ${i + 1} text`).toBe(pageText(pdf, i));
    bd.destroy();
  }
  pdf.destroy();
}

describe.skipIf(!latexmk || !lualatex)('gate 1: LuaLaTeX pages against native lualatex', () => {
  it.each([
    ['corpus/fontspec', path.join(REPO_ROOT, 'corpus/fontspec'), 'main.tex'],
    // PDF figures of every version, pages, boxes, trims, in a TikZ node (LuaTeX's own pplib).
    ['corpus/pdf-figures', path.join(REPO_ROOT, 'corpus/pdf-figures'), 'main.tex'],
    ['docs-luatex/lm.tex', path.join(REPO_ROOT, 'packages/core/test/preview-fidelity/docs-luatex'), 'lm.tex'],
  ] as const)('%s settles with pdf-objects pages whose pixels equal the native build', { timeout: 900_000 }, async (name, from, main) => {
    const dir = path.join(scratch, 'gate1', name.replace(/\W+/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    if (main === 'main.tex') fs.cpSync(from, dir, { recursive: true });
    else fs.copyFileSync(path.join(from, main), path.join(dir, main));
    const t0 = performance.now();
    const o = await open(dir, main);
    try {
      const ms = performance.now() - t0;
      expect(o.client.phase, JSON.stringify(o.client.diagnostics.slice(0, 5))).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const details = o.messages.flatMap((m) => (m.type === 'status' && m.detail ? [m.detail] : []));
      console.log(`${name}: settled in ${ms.toFixed(0)} ms, ${o.client.currentBundles().length} pages; status details: ${JSON.stringify([...new Set(details)])}`);
      const nat = path.join(scratch, 'native', name.replace(/\W+/g, '-'));
      fs.cpSync(dir, nat, { recursive: true });
      expectPagesEqual(o, nativeBuild(nat, main), name);
    } finally {
      o.session.dispose();
    }
  });
});

describe.skipIf(!latexmk || !lualatex)('gate 5: export of a LuaLaTeX document', () => {
  it('corpus/fontspec after an unsaved edit: pages pixel-identical to the preview, text of a native lualatex build', { timeout: 900_000 }, async () => {
    const dir = path.join(scratch, 'export', 'fontspec');
    fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, 'corpus/fontspec'), dir, { recursive: true });
    const o = await open(dir);
    try {
      expect(o.client.phase).toBe('settled');
      // An unsaved edit: the export typesets the buffer, not the file on disk.
      const t0 = o.text('main.tex');
      const at = t0.indexOf('Both kinds are in the font');
      expect(at).toBeGreaterThan(0);
      o.edit('main.tex', at, at, 'Inserted words that only the buffer has. ');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(fs.readFileSync(path.join(dir, 'main.tex'), 'latin1')).toBe(t0);

      const to = path.join(scratch, 'export-fontspec.pdf');
      const statuses = o.messages.length;
      const t1 = performance.now();
      const r = await o.request({ type: 'export', to, engine: 'wasm', id: 5 }, 'export', 5);
      const ms = performance.now() - t1;
      expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
      expect(r.path).toBe(to);
      expect(o.messages.slice(statuses).some((m) => m.type === 'status' && /export/.test(m.detail ?? ''))).toBe(true);
      expect(fs.readdirSync(scratch).filter((f) => f.startsWith('export-fontspec.pdf.'))).toEqual([]);

      const bytes = new Uint8Array(fs.readFileSync(to));
      const pdf = mupdf.Document.openDocument(bytes, 'application/pdf');
      const bundles = o.client.currentBundles();
      expect(pdf.countPages()).toBe(bundles.length);
      const texts: string[] = [];
      for (const [i, bu] of bundles.entries()) {
        const bd = bundleDoc(bu.output as PdfObjectsOutput, o.shared);
        expect(same(pixmap(pdf, i), pixmap(bd, 0)), `page ${i + 1} pixels`).toBe(true);
        bd.destroy();
        texts.push(pageText(pdf, i));
      }
      pdf.destroy();
      expect(texts.join(' ').replace(/\s+/g, ' ')).toMatch(/Inserted words that only the buffer has/);
      console.log(`fontspec export: ${bundles.length} pages, ${bytes.length} bytes, ${ms.toFixed(0)} ms`);

      // The native build of the same text.
      const nat = path.join(scratch, 'native', 'fontspec-export');
      fs.cpSync(dir, nat, { recursive: true });
      fs.writeFileSync(path.join(nat, 'main.tex'), o.text('main.tex'), 'latin1');
      const native = mupdf.Document.openDocument(nativeBuild(nat), 'application/pdf');
      expect(native.countPages()).toBe(texts.length);
      texts.forEach((t, i) => expect(t, `page ${i + 1} text`).toBe(pageText(native, i)));
      native.destroy();
    } finally {
      o.session.dispose();
    }
  });
});

// ---------------------------------------------------------------- a family not yet cached

const WORDS = 'the session typesets each page as it is written and sends it to the preview while the writer types on'.split(' ');
function para(seed: number, words = 110): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(WORDS[(seed * 7 + i * 3) % WORDS.length]!);
  return out.join(' ') + '.';
}
const PAGELLA = '\\newfontfamily\\pagella{texgyrepagella}[Extension=.otf, UprightFont=*-regular, ItalicFont=*-italic, BoldFont=*-bold, BoldItalicFont=*-bolditalic]';
/** Three sections; TeX Gyre Pagella (four faces) is first used in the second, on page 2. */
function fontDoc(): string {
  return [
    '\\documentclass{article}',
    '\\usepackage{fontspec}',
    PAGELLA,
    '\\begin{document}',
    '\\section{Before}',
    ...[1, 2, 3, 4, 5].map((i) => para(i)),
    '\\section{The new family}',
    `{\\pagella ${para(6)} \\textit{${para(7, 20)}} \\textbf{${para(8, 20)}} \\textbf{\\textit{${para(9, 20)}}}}`,
    '\\section{After}',
    ...[10, 11, 12, 13, 14, 15].map((i) => para(i)),
    '\\end{document}',
    '',
  ].join('\n\n');
}

/**
 * A copy of the seeded cache tree without TeX Gyre Pagella's caches, so that a run loads that
 * family cold. The seeded tree is the data directory's (made by the first LuaLaTeX open).
 */
async function coldPagella(): Promise<string> {
  return coldCopy(/pagella/i);
}

/** A copy of the seeded cache tree without the font caches whose names match `faces`. */
async function coldCopy(faces: RegExp): Promise<string> {
  const { resolveDistribution } = await import('../../src/host/distribution.ts');
  const { engineBuildId } = await import('../../src/host/format.ts');
  const { ensureLuaVar } = await import('../../src/host/luatex-var.ts');
  const { defaultResources } = await import('../../src/host/resources.ts');
  const r = defaultResources();
  const d = await resolveDistribution({ kinds: ['lualatex'] });
  const seeded = await ensureLuaVar({ resources: r, tree: d.tree, buildId: engineBuildId(r.engineDir, formatBuild('lualatex')) });
  const dir = fs.mkdtempSync(path.join(scratch, 'luavar-'));
  fs.cpSync(seeded, dir, { recursive: true });
  const otl = path.join(dir, 'texmf-var/luatex-cache/generic/fonts/otl');
  for (const f of fs.existsSync(otl) ? fs.readdirSync(otl) : []) if (faces.test(f)) fs.rmSync(path.join(otl, f));
  return dir;
}

/** Steps until quiet, timing each: the longest is the longest time the session could not answer. */
async function timedQuiet(o: Opened): Promise<{ longest: number; steps: number }> {
  let longest = 0;
  let steps = 0;
  for (;;) {
    const a = performance.now();
    const s = await o.session.step();
    longest = Math.max(longest, performance.now() - a);
    steps++;
    if (s.busy) continue;
    if (s.wakeAt !== undefined) {
      await new Promise((res) => setTimeout(res, Math.max(0, s.wakeAt! - o.session.clock.now())));
      continue;
    }
    return { longest, steps };
  }
}

describe('a font family not yet cached', () => {
  it('typed into the preamble: a status names each face while it is built, the longest step stays within a face, the pages follow', { timeout: 600_000 }, async () => {
    const luaVar = await coldPagella();
    const dir = path.join(scratch, 'cold-family');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), fontDoc().replace(PAGELLA, '').replaceAll('\\pagella', '\\itshape'));
    const o = await openSession(dir, { cacheDir: scratch, engine: 'lualatex', options: { luaVar } });
    try {
      expect(o.client.phase).toBe('settled');
      const from = o.messages.length;
      const t = o.text('main.tex');
      const at = t.indexOf('\\begin{document}');
      const t0 = performance.now();
      o.edit('main.tex', at, at, '\\setmainfont{texgyrepagella}[Extension=.otf, UprightFont=*-regular, ItalicFont=*-italic, BoldFont=*-bold, BoldItalicFont=*-bolditalic]\n');
      const q = await timedQuiet(o);
      const after = o.messages.slice(from);
      const firstPage = after.findIndex((m) => m.type === 'page');
      const faces = after.flatMap((m) => (m.type === 'status' && /font cache for/.test(m.detail ?? '') ? [m.detail!.replace(/^.*font cache for (\S+).*$/, '$1')] : []));
      console.log(`cold family: ${faces.length} faces built (${faces.join(', ')}); settled ${(performance.now() - t0).toFixed(0)} ms after the edit; longest step ${q.longest.toFixed(0)} ms in ${q.steps} steps; first page message #${firstPage}`);
      expect(o.client.phase).toBe('settled');
      expect(faces).toEqual(expect.arrayContaining(['texgyrepagella-regular']));
      // Each face is built inside one Lua call: one step. Up to 0.9 s was measured (M9); allow
      // for a loaded machine, but not for two faces in one step.
      expect(q.longest).toBeLessThan(2500);
      // The status came before the page that needed the font.
      const statusAt = after.findIndex((m) => m.type === 'status' && /texgyrepagella-regular/.test(m.detail ?? ''));
      expect(statusAt).toBeGreaterThanOrEqual(0);
      expect(statusAt).toBeLessThan(firstPage);
    } finally {
      o.session.dispose();
    }
  });
});

// ---------------------------------------------------------------- a face made in a worker

/** The pages a session shows, rendered: pixels and text. */
function rendered(o: Opened): Array<{ px: Uint8ClampedArray; text: string }> {
  return o.client.currentBundles().map((bu) => {
    const d = bundleDoc(bu.output as PdfObjectsOutput, o.shared);
    const r = { px: pixmap(d, 0), text: pageText(d, 0) };
    d.destroy();
    return r;
  });
}

describe('a face not yet cached while another window is open (conductor/face-work.ts)', () => {
  it('is made in a worker: no step of the session builds it, the pages are those of a session alone that builds it itself', { timeout: 600_000 }, async () => {
    // FandolSong (CJK, about 2.6 s to cache in the run) in the data directory's own cache tree;
    // no other test uses it, and the LuaTeX tests run one at a time (lockLuaTests).
    const { resolveDistribution } = await import('../../src/host/distribution.ts');
    const { engineBuildId } = await import('../../src/host/format.ts');
    const { ensureLuaVar } = await import('../../src/host/luatex-var.ts');
    const { defaultResources } = await import('../../src/host/resources.ts');
    const r = defaultResources();
    const d = await resolveDistribution({ kinds: ['lualatex'] });
    const tree = await ensureLuaVar({ resources: r, tree: d.tree, buildId: engineBuildId(r.engineDir, formatBuild('lualatex')) });
    const otl = path.join(tree, 'texmf-var/luatex-cache/generic/fonts/otl');
    const forget = () => {
      for (const f of fs.existsSync(otl) ? fs.readdirSync(otl) : []) if (/^fandolsong-regular\./.test(f)) fs.rmSync(path.join(otl, f));
    };
    const doc = (name: string) => {
      const dir = path.join(scratch, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{FandolSong-Regular.otf}\n\\begin{document}\n${para(3)}\n\n${para(4)}\n\\end{document}\n`);
      return dir;
    };
    const facesBuilt = (o: Opened) => o.messages.flatMap((m) => (m.type === 'status' && /font cache for/.test(m.detail ?? '') ? [m.detail!.replace(/^.*font cache for (\S+).*$/, '$1')] : []));

    const hello = path.join(scratch, 'face-other');
    fs.mkdirSync(hello, { recursive: true });
    fs.writeFileSync(path.join(hello, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nAnother window.\n\\end{document}\n');
    const other = await openSession(hello, { cacheDir: scratch, engine: 'lualatex' });
    let withWorker: Array<{ px: Uint8ClampedArray; text: string }>;
    try {
      forget();
      const t0 = performance.now();
      const o = await openSession(doc('face-worker'), { cacheDir: scratch, engine: 'lualatex' });
      try {
        expect(o.client.phase).toBe('settled');
        expect(facesBuilt(o)).toContain('fandolsong-regular');
        expect(fs.existsSync(path.join(otl, 'fandolsong-regular.luc'))).toBe(true);
        console.log(`face in a worker: settled ${(performance.now() - t0).toFixed(0)} ms after the open`);
        withWorker = rendered(o);
      } finally {
        o.session.dispose();
      }
    } finally {
      other.session.dispose();
    }

    // Alone: the run builds the face itself, as before.
    forget();
    const alone = await openSession(doc('face-alone'), { cacheDir: scratch, engine: 'lualatex' });
    try {
      expect(facesBuilt(alone)).toContain('fandolsong-regular');
      const pages = rendered(alone);
      expect(pages.length).toBe(withWorker.length);
      for (const [i, p] of pages.entries()) {
        expect(p.text, `page ${i + 1} text`).toBe(withWorker[i]!.text);
        expect(same(p.px, withWorker[i]!.px), `page ${i + 1} pixels`).toBe(true);
      }
    } finally {
      alone.session.dispose();
    }
  });

  it('typed into the preamble: the run stops at the miss and waits without holding the thread', { timeout: 600_000 }, async () => {
    const { resolveDistribution } = await import('../../src/host/distribution.ts');
    const { engineBuildId } = await import('../../src/host/format.ts');
    const { ensureLuaVar } = await import('../../src/host/luatex-var.ts');
    const { defaultResources } = await import('../../src/host/resources.ts');
    const r = defaultResources();
    const d = await resolveDistribution({ kinds: ['lualatex'] });
    const tree = await ensureLuaVar({ resources: r, tree: d.tree, buildId: engineBuildId(r.engineDir, formatBuild('lualatex')) });
    const otl = path.join(tree, 'texmf-var/luatex-cache/generic/fonts/otl');
    for (const f of fs.existsSync(otl) ? fs.readdirSync(otl) : []) if (/^fandolsong-regular\./.test(f)) fs.rmSync(path.join(otl, f));
    const dir = path.join(scratch, 'face-steps');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\n${para(5)}\n\\end{document}\n`);
    const before = process.env.TEXFORGE_LUA_FACES;
    process.env.TEXFORGE_LUA_FACES = 'worker';
    let o: Opened;
    try {
      o = await openSession(dir, { cacheDir: scratch, engine: 'lualatex' });
    } finally {
      if (before === undefined) delete process.env.TEXFORGE_LUA_FACES;
      else process.env.TEXFORGE_LUA_FACES = before;
    }
    try {
      const t = o.text('main.tex');
      const at = t.indexOf('\\begin{document}');
      // What other windows would feel: the longest the thread is held (a step's own await of the
      // worker is not), from a timer's lateness.
      let last = performance.now();
      let held = 0;
      const tick = setInterval(() => {
        const now = performance.now();
        held = Math.max(held, now - last);
        last = now;
      }, 5);
      const t0 = performance.now();
      o.edit('main.tex', at, at, '\\setmainfont{FandolSong-Regular.otf}\n');
      try {
        await timedQuiet(o);
      } finally {
        clearInterval(tick);
      }
      console.log(`face in a worker, typed into the preamble: settled ${(performance.now() - t0).toFixed(0)} ms after the edit; the thread held at most ${held.toFixed(0)} ms`);
      expect(o.client.phase).toBe('settled');
      expect(fs.existsSync(path.join(otl, 'fandolsong-regular.luc'))).toBe(true);
      // Built in the run, this face holds the thread for about a second (more on a loaded machine).
      expect(held).toBeLessThan(400);
    } finally {
      o.session.dispose();
    }
  });
});

// ---------------------------------------------------------------- gate 6

describe('gate 6: rollback across a font load; an endless Lua loop', () => {
  /**
   * The oracle over edits before, inside and after a cold font load. With `renewBytes` 0 every run
   * taken again from before a face's cache was built is restored into a new instance (#rerunWarm,
   * EngineHost.renew), as a large font's build makes it.
   */
  async function fontRollback(renewBytes?: number) {
    const { replay } = await import('../../src/conductor/oracle/replay.ts');
    const luaVar = await coldPagella();
    // The family is declared, then used, by edits to a settled document: each is one pass (the
    // .aux does not change), so what the session delivers comes from the run that built the
    // caches, while every reference run finds them built. The error after the family is there
    // for its Diagnostic.order, the journal's length at the error: a run that builds a font's
    // cache reads and stats other files than one that loads it (2298 against 2251 in a small
    // document), and without the session's rerun (EngineHost.cacheInvalidation) the orders differ.
    const doc = fontDoc()
      .replace(PAGELLA, '')
      .replaceAll('\\pagella', '\\itshape')
      .replace('\\section{After}\n\n', '\\section{After}\n\nAn error after the family: \\nosuchmacro. ');
    const script = {
      name: 'luatex-font-rollback',
      engine: 'lualatex' as const,
      project: { 'main.tex': doc },
      main: 'main.tex',
      events: [{ type: 'settle' }] as import('../../src/conductor/oracle/script.ts').ScriptEvent[],
    };
    // Offsets as the text stands when each edit applies.
    let text = doc;
    const edit = (anchor: string, insert: string, remove = 0, after = true) => {
      const at = text.indexOf(anchor) + (after ? anchor.length : 0);
      expect(text.indexOf(anchor)).toBeGreaterThanOrEqual(0);
      script.events.push({ type: 'edit', file: 'main.tex', from: at, to: at + remove, insert }, { type: 'settle' });
      text = text.slice(0, at) + insert + text.slice(at + remove);
    };
    edit('\\begin{document}', `${PAGELLA}\n\n`, 0, false);
    edit('\\section{The new family}\n\n{', '\\pagella', '\\itshape'.length);
    edit('\\section{Before}\n\n', 'Inserted before the font. ');
    edit('{\\pagella ', 'Inside the new family. ');
    edit('\\section{After}\n\n', 'Inserted after the font. ');
    edit('\\section{Before}\n\n', 'Before again, the font now cached. ');
    const r = await replay(script, '.', { luaVar, log: (l) => console.log(l), ...(renewBytes !== undefined ? { conductor: { renewBytes } } : {}) });
    console.log(`font rollback oracle: checks ${JSON.stringify(r.checks)}, reference boots ${r.referenceBoots}, renewals ${r.totals.renewals}, ${(r.wallMs / 1000).toFixed(1)} s`);
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThanOrEqual(5);
    return r;
  }

  it('the oracle: edits before, inside and after a cold font load, each delivered message compared with a clean run', { timeout: 900_000 }, async () => {
    // Pagella's faces grow the instance by less than RENEW_BYTES: no new instance.
    expect((await fontRollback()).totals.renewals).toBe(0);
  });

  it('the same, each run taken again from before a cache was built restored into a new instance', { timeout: 900_000 }, async () => {
    const r = await fontRollback(0);
    expect(r.totals.renewals).toBeGreaterThanOrEqual(1);
    expect(r.totals.renewals).toBe(r.counts.cacheReruns);
  });

  it('regression: an edit on corpus/fontspec with EB Garamond not yet cached (oracle/regressions-luatex)', { timeout: 600_000 }, async () => {
    // Found by the fuzz (seed 1, step check at event 8, minimised to one edit): the session built
    // EB Garamond's caches in the run it delivered from, the reference found them built, and the
    // journals, with them the error's Diagnostic.order, differed. Fails without the rerun of
    // EngineHost.cacheInvalidation.
    const { replay } = await import('../../src/conductor/oracle/replay.ts');
    const { loadScript } = await import('../../src/conductor/oracle/script.ts');
    const luaVar = await coldCopy(/garamond/i);
    const { script, base } = loadScript(path.join(REPO_ROOT, 'packages/core/test/oracle/regressions-luatex/fontspec-cold-font-cache.json'));
    const r = await replay(script, base, { luaVar, pollLimit: 5000, loopLimit: 2_000_000, convergent: script.convergent, log: (l) => console.log(l) });
    expect(r.failures).toEqual([]);
    expect(r.checks.step).toBeGreaterThan(0);
  });

  it('\\directlua{while true do end} typed into the document: cut off, diagnostic shown, the next valid edit served', { timeout: 600_000 }, async () => {
    const dir = path.join(scratch, 'lua-loop');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), fontDoc().replace(PAGELLA, '').replaceAll('\\pagella', '\\itshape'));
    const o = await openSession(dir, { cacheDir: scratch, engine: 'lualatex' });
    try {
      expect(o.client.phase).toBe('settled');
      const pages = o.client.currentBundles().length;
      const loop = '\\directlua{while true do end}';
      const at = o.text('main.tex').indexOf('\\section{After}');
      const t0 = performance.now();
      o.edit('main.tex', at, at, loop);
      const q = await timedQuiet(o);
      const cut = performance.now() - t0;
      expect(o.client.phase).toBe('failed');
      const d = o.client.diagnostics.find((x) => /endless loop/.test(x.message));
      expect(d, JSON.stringify(o.client.diagnostics)).toBeDefined();
      console.log(`endless Lua loop: cut off and reported ${cut.toFixed(0)} ms after the edit (longest step ${q.longest.toFixed(0)} ms): ${d!.message}`);
      // The pages before the loop stay; the next valid edit (the loop removed) is served.
      const t1 = performance.now();
      o.edit('main.tex', at, at + loop.length, '');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.client.currentBundles().length).toBe(pages);
      expect(o.client.diagnostics.filter((x) => /endless loop/.test(x.message))).toEqual([]);
      console.log(`after removing it: settled in ${(performance.now() - t1).toFixed(0)} ms`);
    } finally {
      o.session.dispose();
    }
  });
});
