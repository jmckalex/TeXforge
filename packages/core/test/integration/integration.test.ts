// The first integration (handover/integration.md): the session with texdist's distribution, built
// formats, the confined project folder, forward and inverse search through file versions, the
// Structure message, and missing files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import type { SessionOptions } from '../../src/session/session.ts';
import { EngineHost, wasmEngine } from '../../src/host/engine-host.ts';
import { FormatBuild, FormatCache, mountFormat } from '../../src/host/format.ts';
import { engineIndexDir, openDistribution, treeOf } from '../../src/host/distribution.ts';
import type { Distribution } from '../../src/host/distribution.ts';
import { REPO_ROOT, treeRoot } from '../../src/host/tree.ts';
import type { TexTree } from '../../src/host/tree.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { lineAt } from '../../src/session/lines.ts';
import { Engine } from '@texforge/engine-wasm';

const NOW = 1735732800;
const builtin = treeRoot() !== null;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-integration-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** A session driven to quiet; resolves with what the client saw. */
async function run(dir: string, main: string, options: SessionOptions = {}, then?: (s: Session, c: ClientView, quiet: () => Promise<void>) => Promise<void>) {
  const client = new ClientView();
  const msgs: SessionMessage[] = [];
  const s = new Session({ emit: (m) => (client.receive(m), msgs.push(m)), cacheDir: scratch }, { autoRun: false, ...options });
  const quiet = async () => {
    for (let i = 0; i < 1_000_000; i++) {
      // Back to the event loop now and then: vitest's worker answers its RPC there.
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const r = await s.step();
      if (r.busy) continue;
      if (r.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, r.wakeAt! - s.clock.now())));
        continue;
      }
      return;
    }
    throw new Error('not quiet');
  };
  s.receive({ type: 'open', root: dir, main, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW } } });
  await quiet();
  if (then) await then(s, client, quiet);
  s.dispose();
  return { client, msgs, session: s };
}

describe('formats (docs/10 §3)', () => {
  it('an empty format cache: the session builds pdflatex.fmt, says so, and typesets; the next open uses the cache', { timeout: 300_000 }, async () => {
    const cacheDir = path.join(scratch, 'formats');
    new FormatCache(cacheDir).clear();
    const distribution = (o: Parameters<typeof openDistribution>[0]) => openDistribution({ ...o, formatCache: cacheDir });
    const first = await run(path.join(REPO_ROOT, 'corpus/article'), 'main.tex', { distribution });
    const details = first.msgs.filter((m) => m.type === 'status').map((m) => (m.type === 'status' ? `${m.phase}:${m.detail ?? ''}` : ''));
    expect(details.some((d) => /^booting:building pdflatex\.fmt/.test(d))).toBe(true);
    expect(details.some((d) => /^booting:built pdflatex\.fmt in/.test(d))).toBe(true);
    expect(first.session.format?.cached).toBe(false);
    expect(first.client.phase).toBe('settled');
    expect(first.client.current().length).toBe(6);
    expect(fs.readdirSync(cacheDir).filter((d) => !d.startsWith('.'))).toHaveLength(1);

    const second = await run(path.join(REPO_ROOT, 'corpus/article'), 'main.tex', { distribution });
    const details2 = second.msgs.filter((m) => m.type === 'status').map((m) => (m.type === 'status' ? `${m.phase}:${m.detail ?? ''}` : ''));
    expect(details2.some((d) => /building/.test(d))).toBe(false);
    expect(second.session.format?.cached).toBe(true);
    expect(second.client.current().length).toBe(6);
    expect(first.session.format?.key).toBe(second.session.format?.key);
  });

  it('pdfTeX reads its font map at the end of \\begin{document}, so a keystroke on page 1 resumes after it', { timeout: 300_000 }, async () => {
    const dir = path.join(REPO_ROOT, 'corpus/article');
    await run(dir, 'main.tex', {}, async (s, _c, quiet) => {
      const text = fs.readFileSync(path.join(dir, 'main.tex'), 'latin1');
      const line29 = text.split('\n').slice(0, 28).join('\n').length + 1;
      const entries = s.host!.vfs.journal.entries;
      const map = entries.find((e) => e.kind === 'open' && /\/pdftex\.map$/.test(String((e as { path?: string }).path)));
      const read = entries.find((e) => e.kind === 'line' && String((e as { file?: string }).file).endsWith('/p/main.tex') && (e as { s?: number }).s === line29);
      expect(map && read).toBeTruthy();
      expect(map!.index).toBeLessThan(read!.index);
      expect(s.host!.pages[0]!.journalIndex).toBeGreaterThan(read!.index);
      // The cursor in that line, then a keystroke: the rollback goes to the cursor line's
      // checkpoint, which is after the map was read (with the stock format it was before, and
      // reading the map again took 40 of the keystroke's 59 ms).
      const at = line29 + 10;
      s.receive({ type: 'view', pages: null, cursor: { file: 'main.tex', offset: at }, follow: true });
      await quiet();
      // (The first keystroke finds the engine waiting before the line: no rollback.)
      for (const version of [1, 2]) {
        s.receive({ type: 'files', changes: [{ file: 'main.tex', version, edits: [{ from: at, to: at, insert: new TextEncoder().encode('x') }] }] });
        await quiet();
      }
      const t = s.conductor!.timings.at(-1)!;
      expect(t.rollback).toBe('checkpoint');
      expect(t.cpKind).toBe('line');
      expect(t.cpClock).toBeGreaterThan(map!.clock);
    });
  });

  describe.skipIf(!builtin)('with the built-in tree (mp-tikz-wasm)', () => {
    let dist: Distribution;
    let tree: TexTree;
    beforeAll(async () => {
      dist = await openDistribution({ prefer: 'builtin', formatCache: path.join(scratch, 'formats-builtin') });
      tree = dist.tree;
    });

    it('a sliced build and a stock run (-ini, mode 0) give the same format, byte for byte', { timeout: 300_000 }, async () => {
      const b = await FormatBuild.start(tree, 'latex');
      const sliced = b.runToEnd();
      // The same recipe through runWhole: TF_MODE off, as TeX Live's own binary runs.
      const w = await FormatBuild.start(tree, 'latex');
      w.dispose();
      const host = w.host;
      const e = await Engine.create({ fs: host.fs, now: 1735689600, env: { SOURCE_DATE_EPOCH: '1735689600', FORCE_SOURCE_DATE: '1', HOME: '/home', LANG: 'C', ...tree.env }, mode: 0 });
      expect(e.runWhole(w.recipe.args)).toBe(0);
      const whole = host.vfs.overlayFile('/p/pdflatex.fmt')!;
      e.dispose();
      expect(sliced.bytes.length).toBeGreaterThan(1_000_000);
      expect(Buffer.compare(Buffer.from(sliced.bytes), Buffer.from(whole))).toBe(0);
    });

    it('the built pdflatex.fmt gives output byte-identical to mp-tikz-wasm\'s latex.fmt on corpus/article (same tree)', { timeout: 300_000 }, async () => {
      const { ensureFormat } = await import('../../src/host/format.ts');
      const built = (await ensureFormat(tree, 'latex', dist.formats)).tree;
      const stock: TexTree = { ...tree, formats: { latex: { fmt: 'latex', progname: 'latex' } } };
      const outputs = async (t: TexTree, preview: boolean) => {
        const h = new EngineHost({ project: dist.project(path.join(REPO_ROOT, 'corpus/article')), main: 'main.tex', now: NOW, tree: t, preview });
        await h.boot();
        while (h.status === 'ready') h.slice(1 << 22);
        expect(h.status).toBe('finished');
        const out = h.overlaySnapshot();
        h.dispose();
        return out;
      };
      for (const preview of [false, true]) {
        const a = await outputs(built, preview);
        const b = await outputs(stock, preview);
        for (const f of ['/p/main.pdf', '/p/main.aux', '/p/main.toc', ...(preview ? ['/p/main.synctex'] : [])]) {
          expect(a.get(f), `${f} (${preview ? 'preview' : 'ordinary'})`).toBeDefined();
          expect(Buffer.compare(Buffer.from(a.get(f)!), Buffer.from(b.get(f)!)), `${f} (${preview ? 'preview' : 'ordinary'})`).toBe(0);
        }
        // The logs differ only in the format's name, the memory and names it leaves (its hook
        // adds a few), and where pdfTeX's font map is read: at the end of \begin{document} with
        // TeXforge's format (PDFLATEX_INI), at the first page with the stock one.
        const map = /\{[^{}]*\/pdftex\.map\}/;
        const logA = new TextDecoder('latin1').decode(a.get('/p/main.log'));
        const logB = new TextDecoder('latin1').decode(b.get('/p/main.log'));
        expect(logA.search(map)).toBeGreaterThan(0);
        expect(logA.search(map)).toBeLessThan(logA.indexOf('[1'));
        expect(logB.search(map)).toBeGreaterThan(logB.indexOf('[1'));
        // Without the map's name, and without blank lines (TeXforge's log has the name on a line
        // of its own), the logs are line for line the same.
        const la = logA.replace(map, '').split('\n').filter((l) => l !== '');
        const lb = logB.replace(map, '').split('\n').filter((l) => l !== '');
        expect(la.length).toBe(lb.length);
        const differ = la.map((l, i) => (l === lb[i] ? null : l)).filter((l): l is string => l !== null);
        expect(differ.every((l) => /preloaded format=pdflatex|strings out of|string characters out of|words of memory out of|multiletter control sequences out of/.test(l)), differ.join('\n')).toBe(true);
      }
    });
  });
});

describe('the project folder is confined (docs/11 §3)', () => {
  it('a symbolic link pointing outside the project cannot be used to read its target', { timeout: 120_000 }, async () => {
    const root = path.join(scratch, 'confined');
    const outside = path.join(scratch, 'outside');
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.tex'), 'SECRETTEXT\n');
    fs.writeFileSync(path.join(outside, 'x.tex'), 'SECRETDIR\n');
    fs.writeFileSync(path.join(root, 'real.tex'), 'Inside text.\n');
    fs.symlinkSync(path.join(outside, 'secret.tex'), path.join(root, 'escape.tex'));
    fs.symlinkSync(outside, path.join(root, 'sub'));
    fs.symlinkSync(path.join(root, 'real.tex'), path.join(root, 'inside.tex'));
    const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const texts: string[] = [];
    const check = async (body: string) => {
      fs.writeFileSync(path.join(root, 'main.tex'), doc(body));
      const r = await run(root, 'main.tex');
      const pages = r.client.currentBundles();
      const all = pages.map((p) => Buffer.concat(p.output.own.map((o) => Buffer.from(o.bytes))).toString('latin1')).join('');
      texts.push(all);
      return r;
    };
    const a = await check('\\input{escape}');
    expect(a.client.diagnostics.some((d) => d.kind === 'file' && d.message === "File `escape.tex' not found")).toBe(true);
    const b = await check('\\input{sub/x}');
    expect(b.client.diagnostics.some((d) => d.kind === 'file' && d.message === "File `sub/x.tex' not found")).toBe(true);
    const c = await check('\\input{inside}');
    expect(c.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(texts.join('')).not.toMatch(/SECRET/);
    expect(texts[2]).toMatch(/Inside/);
  });
});

describe('forward and inverse search through the session', () => {
  it('forward then inverse returns the original line, on current pages and on a stale page after an edit above it', { timeout: 120_000 }, async () => {
    const dir = path.join(REPO_ROOT, 'corpus/article');
    const text = fs.readFileSync(path.join(dir, 'main.tex'));
    const anchor = text.indexOf('Look at a page');
    const line = lineAt(text, anchor);
    await run(dir, 'main.tex', {}, async (s, client, quiet) => {
      const replies: SessionMessage[] = [];
      const ctx = s.context as { emit: (m: SessionMessage) => void };
      const emit = ctx.emit;
      ctx.emit = (m) => (m.type === 'forward' || m.type === 'inverse' ? replies.push(m) : undefined, emit(m));
      const roundTrip = (offset: number) => {
        replies.length = 0;
        s.receive({ type: 'forward', file: 'main.tex', offset, id: 1 });
        const f = replies[0] as Extract<SessionMessage, { type: 'forward' }>;
        expect(f.hits.length).toBeGreaterThan(0);
        const h = f.hits[0]!;
        s.receive({ type: 'inverse', page: h.page, x: (h.rect[0] + h.rect[2]) / 2, y: (h.rect[1] + h.rect[3]) / 2, id: 2 });
        return { hit: h, inv: replies[1] as Extract<SessionMessage, { type: 'inverse' }> };
      };
      // Current pages.
      const a = roundTrip(anchor + 3);
      expect(a.inv.file).toBe('main.tex');
      expect(a.inv.line).toBe(line);

      // Three lines inserted above, not yet typeset: every page the client holds is stale.
      const ins = new TextEncoder().encode('% one\n% two\n% three\n');
      const begin = text.indexOf('\\begin{document}') + '\\begin{document}\n'.length;
      s.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: begin, to: begin, insert: ins }] }] });
      const b = roundTrip(anchor + ins.length + 3);
      expect(client.bundles.get(b.hit.page)!.versions['main.tex']).toBe(0); // typeset from the text on disk (version 0)
      expect(b.inv.line).toBe(line + 3);
      expect(b.inv.version).toBe(1);
      expect(b.hit.page).toBe(a.hit.page);
      expect(b.hit.rect).toEqual(a.hit.rect);

      // Typeset again: current pages from version 1.
      await quiet();
      const c = roundTrip(anchor + ins.length + 3);
      expect(client.bundles.get(c.hit.page)!.versions['main.tex']).toBe(1);
      expect(c.inv.line).toBe(line + 3);
    });
  });
});

describe('Structure', () => {
  it('outline, labels with text and page, citations, project files read', { timeout: 120_000 }, async () => {
    const a = await run(path.join(REPO_ROOT, 'corpus/article'), 'main.tex');
    const s = a.msgs.filter((m) => m.type === 'structure').at(-1) as Extract<SessionMessage, { type: 'structure' }>;
    expect(s.inputs).toContain('main.tex');
    expect(s.outline.length).toBeGreaterThan(3);
    expect(s.outline[0]).toMatchObject({ level: 1 });
    // Each entry names the line of its heading in the source.
    const src = fs.readFileSync(path.join(REPO_ROOT, 'corpus/article/main.tex'), 'utf8').split('\n');
    for (const o of s.outline) {
      expect(o.file, o.title).toBe('main.tex');
      expect(src[o.line! - 1], o.title).toMatch(o.level === 1 ? /\\section\{/ : /\\sub(sub)?section\{/);
    }
    expect(s.labels.length).toBeGreaterThan(3);
    for (const l of s.labels) expect(l.page).toMatch(/^\d+$/);
    const b = await run(path.join(REPO_ROOT, 'corpus/natbib-bibtex'), 'main.tex');
    const t = b.msgs.filter((m) => m.type === 'structure').at(-1) as Extract<SessionMessage, { type: 'structure' }>;
    expect(t.citations.length).toBeGreaterThan(5);
    expect(t.citations.every((c) => c.label)).toBe(true);
    expect(t.inputs).toEqual(expect.arrayContaining(['main.tex', 'refs.bib']));
    // \include'd chapters: the heading's file and line in the chapter.
    const c = await run(path.join(REPO_ROOT, 'corpus/includeonly'), 'full.tex');
    const u = c.msgs.filter((m) => m.type === 'structure').at(-1) as Extract<SessionMessage, { type: 'structure' }>;
    // Page.versions: every project file read so far, unchanged ones at version 0.
    const lastPage = c.msgs.filter((m) => m.type === 'page').at(-1) as Extract<SessionMessage, { type: 'page' }>;
    expect(lastPage.versions).toMatchObject({ 'full.tex': 0, 'chapters/colony.tex': 0, 'chapters/hive.tex': 0, 'chapters/year.tex': 0 });
    const chapters = u.outline.filter((o) => o.level === 0);
    expect(chapters.map((o) => o.file)).toEqual(['chapters/colony.tex', 'chapters/hive.tex', 'chapters/year.tex']);
    for (const o of u.outline) {
      const line = fs.readFileSync(path.join(REPO_ROOT, 'corpus/includeonly', o.file!), 'utf8').split('\n')[o.line! - 1];
      expect(line, o.title).toMatch(/\\(chapter|section|subsection)\b/);
    }
  });
});

describe('Structure without a table of contents', () => {
  it('the outline of a document with no \\tableofcontents is the one it has with it, from the .aux files', { timeout: 180_000 }, async () => {
    // The owner's paper had `%\tableofcontents` and an empty outline: the outline came from the
    // .toc alone, which LaTeX writes only for \tableofcontents.
    const strip = (o: Extract<SessionMessage, { type: 'structure' }>['outline']) => o.map((e) => ({ level: e.level, title: e.title, file: e.file, line: e.line }));
    // (In the second, full.tex \input's main.tex, which has the line; its chapters are \include'd.)
    for (const [dir, main, has] of [['article', 'main.tex', 'main.tex'], ['includeonly', 'full.tex', 'main.tex']] as const) {
      const src = path.join(REPO_ROOT, 'corpus', dir);
      const root = path.join(scratch, `no-toc-${dir}`);
      fs.cpSync(src, root, { recursive: true });
      const text = fs.readFileSync(path.join(root, has), 'utf8');
      expect(text, dir).toMatch(/^\\tableofcontents$/m);
      // The line count stays: each heading keeps its line.
      fs.writeFileSync(path.join(root, has), text.replace(/^\\tableofcontents$/m, '%\\tableofcontents'));
      const structure = async (r: string) => (await run(r, main)).msgs.filter((m) => m.type === 'structure').at(-1) as Extract<SessionMessage, { type: 'structure' }>;
      const withToc = await structure(src);
      const without = await structure(root);
      expect(withToc.outline.length, dir).toBeGreaterThan(3);
      expect(strip(without.outline), dir).toEqual(strip(withToc.outline));
      for (const o of without.outline) expect(o.page, o.title).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('missing files', () => {
  it('a missing package is a clear diagnostic naming the file', { timeout: 120_000 }, async () => {
    const root = path.join(scratch, 'missing');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'main.tex'), '\\documentclass{article}\n\\usepackage{nosuchpackagexyz}\n\\begin{document}\nHello.\n\\end{document}\n');
    const r = await run(root, 'main.tex');
    const d = r.client.diagnostics.find((x) => x.kind === 'file');
    expect(d).toBeDefined();
    expect(d!.message).toBe("File `nosuchpackagexyz.sty' not found");
    expect(d!.file).toBe('main.tex');
    // TeX's line is 3 (\usepackage looks ahead for its optional [date]); the mark is on the line
    // that loads it (conductor.ts loadingLine).
    expect(d!.line).toBe(2);
    expect(d!.help).toMatch(/tlmgr install/);
  });

  it('\\include\'d chapters named like 01-Dis-1964 (and with _ or .) are read whole, with or without \\includeonly; a missing figure keeps its name (issue #1)', { timeout: 180_000 }, async () => {
    const root = path.join(scratch, 'include-names');
    fs.mkdirSync(root, { recursive: true });
    const chapters = ['01-Dis-1964', '02_Barbara_1964', '03.LeMal.1965', '04-Soleil-1968'];
    for (const c of chapters) fs.writeFileSync(path.join(root, `${c}.tex`), `\\chapter{Chanson}\nUne chanson.\n${c.startsWith('04') ? '\\includegraphics{04-Soleil}\n' : ''}`);
    const body = `\\begin{document}\n${chapters.map((c) => `\\include{${c}}\n`).join('')}\\end{document}\n`;
    const preamble = '\\documentclass{book}\n\\usepackage[french]{babel}\n\\usepackage{graphicx}\n';
    fs.writeFileSync(path.join(root, 'main.tex'), preamble + body);
    fs.writeFileSync(path.join(root, 'only.tex'), `${preamble}\\includeonly{01-Dis-1964,03.LeMal.1965,04-Soleil-1968}\n${body}`);
    for (const [main, read] of [['main.tex', chapters], ['only.tex', [chapters[0], chapters[2], chapters[3]]]] as const) {
      const r = await run(root, main);
      const inputs = r.msgs.filter((m) => m.type === 'structure').at(-1);
      expect(inputs?.type === 'structure' ? inputs.inputs : []).toEqual(expect.arrayContaining(read.map((c) => `${c}.tex`)));
      // The only file diagnostic is LaTeX's own (graphics.sty), with the name as the chapter wrote it.
      const files = r.client.diagnostics.filter((x) => x.kind === 'file');
      expect(files.map((x) => [x.message, x.file])).toEqual([["File `04-Soleil' not found", '04-Soleil-1968.tex']]);
    }
  });

  it('the engine\'s missing-file hook (patch 0012, not built yet) reaches the packages-on-demand service; an install restarts the session', { timeout: 120_000 }, async () => {
    const real = await openDistribution({});
    const asked: string[] = [];
    let outcome: 'restart' | 'report' = 'restart';
    const distribution: Distribution = {
      ...real,
      onMissing: async (name) => {
        asked.push(name);
        const action = outcome;
        outcome = 'report';
        return { action, message: action === 'restart' ? `installed for ${name}` : `${name} not found` };
      },
    };
    let calls = 0;
    const r = await run(path.join(REPO_ROOT, 'corpus/article'), 'main.tex', {
      distribution,
      // Stands in for the engine of patch 0012: asks for a file once, at the first boot.
      engine: async (o) => {
        const e = await wasmEngine(o);
        if (calls++ === 0) expect(o.events.missing?.('siunitx.sty', 26)).toBe('give-up');
        return e;
      },
    }, async (s, _c, quiet) => {
      await new Promise((res) => setTimeout(res, 10));
      await quiet();
      expect(s.missing).toEqual([{ name: 'siunitx.sty', format: 26 }]);
    });
    expect(asked).toEqual(['siunitx.sty']);
    expect(calls).toBe(2); // booted again after the restart
    expect(r.client.phase).toBe('settled');
  });
});

describe('the distribution as core sees it', () => {
  it('trees from texdist, memoised disks, the project as a ConfinedDisk', async () => {
    const d = await openDistribution({});
    expect(d.tree.disks.length).toBe(d.treeSet.trees.length);
    expect(d.tree.env.TEXMFCNF).toBe('/t/0/web2c');
    const again = treeOf(d.treeSet, undefined, engineIndexDir(d.resources));
    expect(again.disks[2]).toBe(d.tree.disks[2]);
    expect(d.project(REPO_ROOT).constructor.name).toBe('ConfinedDisk');
    expect(mountFormat(d.tree, { kind: 'latex', name: 'pdflatex', key: 'k', bytes: new Uint8Array(1) }).formats.latex).toEqual({ fmt: `/t/${d.tree.disks.length}/pdflatex.fmt`, progname: 'pdflatex' });
  });
});
