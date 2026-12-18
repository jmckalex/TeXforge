/**
 * BibTeX and makeindex as rerun-loop tools (wasm), biber natively (docs/10 §6, docs/05 §7).
 *
 * Gate: outputs byte-identical to the native programs run on the same inputs. The inputs come
 * from one native pdflatex run per fixture (test/support/fixtures.ts, under build/fixtures/);
 * the native reference outputs come from the same run.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generation, vfs } from '@texforge/core';
import { bibtexFingerprint, bibtexJobs } from '../src/tools/bibtex.ts';
import { bcfSources, renameBcfSources, toolPath } from '../src/tools/aux.ts';
import { sessionTools } from '../src/tools/index.ts';
import { nativeProgramsGrant } from '../src/tools/native.ts';
import { furtherIndexes, indexJobs, makeindexFingerprint } from '../src/tools/makeindex.ts';
import { WasmTools } from '../src/tools/wasm.ts';
import { openTrees } from '../src/trees.ts';
import type { TreeSet } from '../src/trees.ts';
import { biberTool } from '../src/tools/biber.ts';
import { fixture, PKG, readFile, texliveBin } from './support/fixtures.ts';
import type { Fixture } from './support/fixtures.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const haveTL = texliveBin() !== null;
const wasm = WasmTools.locate();
const ready = haveTL && wasm !== null;

function same(a: Uint8Array | undefined | null, b: Uint8Array): boolean {
  return !!a && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}

/** A tool context over the fixture's project, with generated files from its native run. */
function context(trees: TreeSet, f: Fixture, generated: Record<string, Uint8Array>, project?: vfs.DiskSource): generation.ToolContext {
  const v = new vfs.Vfs({ project: project ?? new vfs.NodeDisk(f.src), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });
  const gen = generation.Generation.empty().withChanges(Object.entries(generated).map(([p, b]) => [`/p/${p}`, b] as const));
  return { ...v.view(gen), jobname: 'doc' };
}

describe.runIf(ready)('wasm BibTeX and makeindex, native biber', () => {
  let trees: TreeSet;
  let tools: generation.Tool[];
  beforeAll(() => {
    trees = openTrees({ userTree: null });
    tools = sessionTools({ trees, wasm, grant: nativeProgramsGrant({ nativePrograms: true }) }).tools;
  });
  const tool = (name: string) => tools.find((t) => t.name === name)!;

  it('BibTeX: .bbl byte-identical to native bibtex', async () => {
    const f = fixture('natbib');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux') });
    expect(tool('biber').fingerprint(ctx)).toBeNull(); // no .bcf: not a biber document
    const r = await tool('bibtex').run(ctx);
    const out = new Map(generation.outputsOf(r));
    expect(same(out.get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    expect(r.diagnostics).toEqual([]);
    expect(dec.decode(out.get('/p/doc.blg')!)).toContain('Database file #1: refs.bib');
    // Outputs go to the generation layer only: nothing written into the project folder.
    expect(fs.existsSync(nodePath.join(f.src, 'doc.bbl'))).toBe(false);
  });

  it('BibTeX without its .bib or .bst: its .bbl is not taken; one already in the project is kept, with a warning (as latexmk)', async () => {
    const f = fixture('natbib');
    const shipped = enc.encode('\\begin{thebibliography}{1}\n\\bibitem{knuth} D. Knuth, The TeXbook.\n\\end{thebibliography}\n');
    const run = async (aux: string, files: Record<string, Uint8Array>) => {
      const r = await tool('bibtex').run(context(trees, f, { 'doc.aux': enc.encode(aux) }, new vfs.MemoryDisk(files)));
      return { out: new Map(generation.outputsOf(r)), diagnostics: (r.diagnostics ?? []).map(generation.toolDiagnostic) };
    };
    // The database is missing (an arXiv source ships doc.bbl, not refs.bib).
    const noBib = await run('\\citation{knuth}\n\\bibdata{refs}\n\\bibstyle{plain}\n', { 'doc.bbl': shipped });
    expect(noBib.out.has('/p/doc.bbl')).toBe(false);
    expect(noBib.out.has('/p/doc.blg')).toBe(true);
    expect(noBib.diagnostics).toEqual([{ severity: 'warning', message: 'BibTeX could not find refs.bib, so the bibliography is doc.bbl as it is' }]);
    // The style is missing.
    const noBst = await run('\\citation{knuth}\n\\bibdata{refs}\n\\bibstyle{no-such-style}\n', { 'doc.bbl': shipped, 'refs.bib': enc.encode('@book{knuth, title={The TeXbook}, author={Knuth}, year={1984}}\n') });
    expect(noBst.out.has('/p/doc.bbl')).toBe(false);
    expect(noBst.diagnostics.map((d) => d.message)).toEqual(['BibTeX could not find no-such-style.bst, so the bibliography is doc.bbl as it is']);
    // No .bbl to keep: no empty bibliography either (no References section), and BibTeX's error.
    const none = await run('\\citation{knuth}\n\\bibdata{refs}\n\\bibstyle{plain}\n', {});
    expect(none.out.has('/p/doc.bbl')).toBe(false);
    expect(none.diagnostics.some((d) => d.severity === 'error' && /couldn't open database file refs\.bib/.test(d.message))).toBe(true);
  });

  it('BibTeX also runs on each further .aux the run wrote with its own \\bibdata (multibib), as latexmk does', async () => {
    const f = fixture('natbib');
    const bib = enc.encode(
      '@book{knuth, author={Donald Knuth}, title={The TeXbook}, publisher={Addison-Wesley}, year={1984}}\n' +
        '@book{lamport, author={Leslie Lamport}, title={LaTeX}, publisher={Addison-Wesley}, year={1994}}\n',
    );
    const generated = {
      'doc.aux': enc.encode('\\citation{knuth}\n\\bibstyle{plain}\n\\bibdata{refs}\n\\@input{chap.aux}\n'),
      // An \include'd file's aux: BibTeX reads it with doc.aux, so it is not a bibliography of its own.
      'chap.aux': enc.encode('\\citation{knuth}\n\\bibdata{refs}\n'),
      // multibib's \newcites{sec}{…}.
      'sec.aux': enc.encode('\\citation{lamport}\n\\bibstyle{plain}\n\\bibdata{refs}\n'),
      // Written by the run, with no bibliography in it.
      'other.aux': enc.encode('\\relax\n'),
    };
    const transcript = (names: string[]) => enc.encode(names.map((n, i) => `\\openout${i + 2} = \`${n}'.\n`).join(''));
    const project = new vfs.MemoryDisk({ 'refs.bib': bib });
    const ctx = { ...context(trees, f, generated, project), log: transcript(['chap.aux', 'sec.aux', 'other.aux', 'doc.aux']) };
    expect(bibtexJobs(ctx, 'doc').map((j) => j.name)).toEqual(['doc', 'sec']);
    const r = await tool('bibtex').run(ctx);
    const out = new Map(generation.outputsOf(r));
    const text = (p: string) => new TextDecoder().decode(out.get(p) ?? new Uint8Array(0));
    expect(text('/p/doc.bbl')).toMatch(/\\bibitem\{knuth\}/);
    expect(text('/p/doc.bbl')).not.toMatch(/lamport/);
    expect(text('/p/sec.bbl')).toMatch(/\\bibitem\{lamport\}/);
    expect(text('/p/sec.bbl')).not.toMatch(/knuth/);
    expect(out.has('/p/chap.bbl')).toBe(false);
    expect(out.has('/p/other.bbl')).toBe(false);
    // The fingerprint covers the further aux; without a transcript naming one, it is the job's own
    // aux's, as before.
    const alone = { ...context(trees, f, generated, project), log: transcript(['chap.aux', 'doc.aux']) };
    const none = context(trees, f, generated, project);
    expect(bibtexJobs(none, 'doc').map((j) => j.name)).toEqual(['doc']);
    expect(bibtexFingerprint(alone)).toBe(bibtexFingerprint(none));
    expect(bibtexFingerprint(ctx)).not.toBe(bibtexFingerprint(none));
    const cited = { ...context(trees, f, { ...generated, 'sec.aux': enc.encode('\\citation{knuth}\n\\bibstyle{plain}\n\\bibdata{refs}\n') }, project), log: ctx.log };
    expect(bibtexFingerprint(cited)).not.toBe(bibtexFingerprint(ctx));
    // A further bibliography's message names its aux file.
    const missing = { ...context(trees, f, { ...generated, 'sec.aux': enc.encode('\\citation{lamport}\n\\bibstyle{plain}\n\\bibdata{nowhere}\n') }, project), log: ctx.log };
    const m = await tool('bibtex').run(missing);
    expect((m.diagnostics ?? []).map(generation.toolDiagnostic).some((d) => d.severity === 'error' && d.message.startsWith('sec.aux: ') && /nowhere\.bib/.test(d.message))).toBe(true);
  });

  it('makeindex: .ind and the glossary byte-identical to native makeindex', async () => {
    const f = fixture('index');
    const gen = Object.fromEntries(['doc.aux', 'doc.idx', 'doc.glo', 'doc.ist'].map((x) => [x, readFile(f.work, x)]));
    const ctx = context(trees, f, gen);
    expect(indexJobs(ctx, 'doc').map((j) => j.label)).toEqual(['index', 'glossary main']);
    const r = await tool('makeindex').run(ctx);
    const out = new Map(generation.outputsOf(r));
    expect(same(out.get('/p/doc.ind'), readFile(f.native, 'doc.ind'))).toBe(true);
    expect(same(out.get('/p/doc.gls'), readFile(f.native, 'doc.gls'))).toBe(true);
    expect(fs.existsSync(nodePath.join(f.src, 'doc.ind'))).toBe(false);
  });

  it('biber: .bbl matches a direct native run', async () => {
    const f = fixture('biblatex');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux'), 'doc.bcf': readFile(f.work, 'doc.bcf') });
    expect(tool('bibtex').fingerprint(ctx)).toBeNull(); // a .bcf: biber's, not BibTeX's
    const r = await tool('biber').run(ctx);
    const out = new Map(generation.outputsOf(r));
    expect(same(out.get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    expect(r.diagnostics).toEqual([]);
    expect(fs.existsSync(nodePath.join(f.src, 'doc.bbl'))).toBe(false);
  });

  it('biber absent: a clear diagnostic, no output', async () => {
    const f = fixture('biblatex');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux'), 'doc.bcf': readFile(f.work, 'doc.bcf') });
    const r = await biberTool({ program: null, binDir: null, grant: nativeProgramsGrant({ nativePrograms: true }) }).run(ctx);
    expect(generation.outputsOf(r)).toEqual([]);
    expect((r.diagnostics ?? []).join('\n')).toMatch(/biber.*(not available|TeX Live)/i);
  });

  it('biber is stopped at its time limit', async () => {
    const f = fixture('biblatex');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux'), 'doc.bcf': readFile(f.work, 'doc.bcf') });
    const dir = nodePath.join(PKG, 'build', 'tmp-biber-timeout');
    fs.mkdirSync(dir, { recursive: true });
    const slow = nodePath.join(dir, 'biber');
    fs.writeFileSync(slow, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
    const t0 = Date.now();
    const r = await biberTool({ program: slow, binDir: dir, timeoutMs: 300, grant: nativeProgramsGrant({ nativePrograms: true }) }).run(ctx);
    fs.rmSync(dir, { recursive: true, force: true });
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect((r.diagnostics ?? []).join('\n')).toMatch(/time|stopped|limit/i);
  });
});

describe.runIf(ready)('latexmk-style fingerprints', () => {
  let trees: TreeSet;
  beforeAll(() => {
    trees = openTrees({ userTree: null });
  });

  it('BibTeX: a page-number change in the .aux does not change it; a new \\citation or an edited .bib does', () => {
    const f = fixture('natbib');
    const aux = dec.decode(readFile(f.work, 'doc.aux'));
    expect(aux).toMatch(/\\gdef \\@abspage@last\{2\}/);
    const fp = (a: string, bib?: string) => {
      const files: Record<string, Uint8Array> = {};
      for (const n of fs.readdirSync(f.src)) files[n] = new Uint8Array(fs.readFileSync(nodePath.join(f.src, n)));
      if (bib !== undefined) files['refs.bib'] = enc.encode(bib);
      return bibtexFingerprint(context(trees, f, { 'doc.aux': enc.encode(a) }, new vfs.MemoryDisk(files)));
    };
    const base = fp(aux);
    expect(base).not.toBeNull();
    // Page numbers and labels move: same fingerprint.
    expect(fp(aux.replace('\\@abspage@last{2}', '\\@abspage@last{3}'))).toBe(base);
    expect(fp(aux.replace(/\\bibcite\{knuth84\}\{\{1\}/, '\\bibcite{knuth84}{{7}'))).toBe(base);
    // A new citation: different.
    expect(fp(aux.replace('\\bibstyle', '\\citation{unused-entry}\n\\bibstyle'))).not.toBe(base);
    // An edited .bib: different.
    const bib = fs.readFileSync(nodePath.join(f.src, 'refs.bib'), 'utf8');
    expect(fp(aux, bib.replace('Addison-Wesley', 'Addison Wesley'))).not.toBe(base);
    // Another style: different.
    expect(fp(aux.replace('\\bibstyle{plainnat}', '\\bibstyle{abbrvnat}'))).not.toBe(base);
  });

  it('BibTeX through the rerun loop: runs once, not for a moved page, again for a new citation and a .bib edit', async () => {
    const f = fixture('natbib');
    const files: Record<string, Uint8Array> = {};
    for (const n of fs.readdirSync(f.src)) files[n] = new Uint8Array(fs.readFileSync(nodePath.join(f.src, n)));
    const t = sessionTools({ trees, wasm, bibliography: 'bibtex' }).tools.filter((x) => x.name === 'bibtex');
    const host = vfs.createHost({ project: new vfs.MemoryDisk(files), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc', tools: t });
    const writeAux = (text: string) => {
      host.timeline.rollback(host.timeline.initial);
      const h = host.vfs.open('/p/doc.aux', { read: false, write: true, create: true, truncate: true, append: false });
      host.vfs.write(h, enc.encode(text), 0);
      host.vfs.close(h);
    };
    const aux = dec.decode(readFile(f.work, 'doc.aux'));
    writeAux(aux);
    expect((await host.timeline.finishRun()).tools).toEqual(['bibtex']);
    writeAux(aux.replace('\\@abspage@last{2}', '\\@abspage@last{3}'));
    expect((await host.timeline.finishRun()).tools).toEqual([]);
    writeAux(aux.replace('\\bibstyle', '\\citation{unused-entry}\n\\bibstyle'));
    expect((await host.timeline.finishRun()).tools).toEqual(['bibtex']);
    expect(dec.decode(host.vfs.generation.get('/p/doc.bbl')!.bytes)).toContain('unused-entry');
    host.vfs.apply([{ file: 'refs.bib', version: 1, text: enc.encode(dec.decode(files['refs.bib']!).replace('Addison-Wesley', 'Addison Wesley')) }]);
    expect((await host.timeline.finishRun()).tools).toEqual(['bibtex']);
  });

  it('makeindex: the .idx entries matter, other files do not', () => {
    const f = fixture('index');
    const gen = Object.fromEntries(['doc.aux', 'doc.idx', 'doc.glo', 'doc.ist'].map((x) => [x, readFile(f.work, x)]));
    const base = makeindexFingerprint(context(trees, f, gen));
    expect(base).not.toBeNull();
    expect(makeindexFingerprint(context(trees, f, { ...gen, 'doc.log': enc.encode('changed') }))).toBe(base);
    const idx = dec.decode(gen['doc.idx']!);
    expect(makeindexFingerprint(context(trees, f, { ...gen, 'doc.idx': enc.encode(idx + '\\indexentry{zebra}{9}\n') }))).not.toBe(base);
  });
});

describe('makeindex: further indexes named in the transcript (imakeidx, as latexmk finds them)', () => {
  const log = enc.encode(
    [
      '\\openout3 = `doc.idx\'.',
      'Writing index file doc.idx',
      '\\openout4 = `names.idx\'.',
      'Writing index file names.idx',
      'Writing index file places.idx',
      'Writing index file ../escape.idx',
      'Package imakeidx Warning: Remember to run (pdf)latex again after calling',
      "(imakeidx)                `makeindex -s names.ist -l -o x.ind names.idx'",
      '(imakeidx)                or call (pdf)latex with -shell-escape.',
    ].join('\n'),
  );

  it('reads the index files and the style and ordering imakeidx asks for; nothing outside the project', () => {
    expect(furtherIndexes(log, 'doc')).toEqual([
      { input: 'names.idx', options: ['-s', 'names.ist', '-l'] },
      { input: 'places.idx', options: [] },
    ]);
    expect(furtherIndexes(null, 'doc')).toEqual([]);
  });

  it('runs each one whose .idx exists, output beside it', () => {
    const files = new Map([['/p/doc.idx', 'x'], ['/p/names.idx', 'y']]);
    const world = {
      read: (p: string) => (files.has(p) ? enc.encode(files.get(p)!) : null),
      kind: (p: string) => (files.has(p) ? ('file' as const) : null),
      list: () => null,
      log,
    };
    expect(indexJobs(world, 'doc').map((j) => [j.label, j.args.join(' '), j.style, j.log])).toEqual([
      ['index', 'doc.idx', null, 'doc.ilg'],
      ['index names', '-s names.ist -l names.idx', 'names.ist', 'names.ilg'],
    ]);
    expect(indexJobs({ ...world, log: null }, 'doc').map((j) => j.label)).toEqual(['index']);
  });
});

describe('files outside the project (core vfs/outside.ts)', () => {
  it('toolPath: absolute names as they are, ~ from HOME, project names under /p, climbing names left to the world', () => {
    expect(toolPath('/Users/me/refs.bib', '/Users/me')).toBe('/Users/me/refs.bib');
    expect(toolPath('~/refs.bib', '/Users/me')).toBe('/Users/me/refs.bib');
    expect(toolPath('refs.bib', '/Users/me')).toBe('/p/refs.bib');
    expect(toolPath('sub/../refs.bib', '/Users/me')).toBe('/p/refs.bib');
    expect(toolPath('../refs.bib', '/Users/me')).toBe('/p/../refs.bib');
    expect(toolPath('C:/refs.bib', '/Users/me')).toBeNull();
  });

  it('renameBcfSources: only the names asked for change, escaped as XML', () => {
    const bcf = '<bcf:bibdata section="0">\n<bcf:datasource type="file" datatype="bibtex" glob="false">/a/R&amp;D.bib</bcf:datasource>\n<bcf:datasource type="file" datatype="bibtex">in.bib</bcf:datasource>\n</bcf:bibdata>';
    const out = renameBcfSources(bcf, (s) => (s.name.startsWith('/') ? `.tf-outside/0/${s.name.split('/').pop()}` : null));
    expect(out).toBe(bcf.replace('/a/R&amp;D.bib', '.tf-outside/0/R&amp;D.bib'));
    expect(bcfSources(out).map((s) => s.name)).toEqual(['.tf-outside/0/R&D.bib', 'in.bib']);
  });

  describe.runIf(ready)('BibTeX reads .bib files outside the project as the world allows', () => {
    let trees: TreeSet;
    let tools: generation.Tool[];
    let base: string;
    let gen: generation.Generation;
    beforeAll(() => {
      trees = openTrees({ userTree: null });
      tools = sessionTools({ trees, wasm, grant: null }).tools;
      base = fs.realpathSync(fs.mkdtempSync(nodePath.join(os.tmpdir(), 'tf-tools-outside-')));
      for (const d of ['paper', 'refs', 'more']) fs.mkdirSync(nodePath.join(base, d));
      fs.writeFileSync(nodePath.join(base, 'refs', 'all.bib'), '@book{a, author = {Ann Author}, title = {Climbing}, publisher = {P}, year = {2001}}\n');
      fs.writeFileSync(nodePath.join(base, 'more', 'abs.bib'), '@book{b, author = {Bob Writer}, title = {Absolute}, publisher = {P}, year = {2002}}\n');
      const aux = `\\relax\n\\citation{a}\n\\citation{b}\n\\bibstyle{plain}\n\\bibdata{../refs/all,${base}/more/abs.bib}\n`;
      gen = generation.Generation.empty().withChanges([['/p/doc.aux', enc.encode(aux)]]);
    });
    afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
    const run = async (setting: vfs.OutsideSetting) => {
      const proj = nodePath.join(base, 'paper');
      const outside = new vfs.OutsideAccess(proj, setting);
      const v = new vfs.Vfs({ project: outside.project(new vfs.NodeDisk(proj)), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc', outside });
      const r = await tools.find((t) => t.name === 'bibtex')!.run({ ...v.view(gen), jobname: 'doc' });
      return { r, out: new Map(generation.outputsOf(r)) };
    };

    it("'any': a climbing name and an absolute one with its extension (as native: no doubled .bib)", async () => {
      const { r, out } = await run('any');
      const bbl = dec.decode(out.get('/p/doc.bbl')!);
      expect(bbl).toContain('Climbing');
      expect(bbl).toContain('Absolute');
      const blg = dec.decode(out.get('/p/doc.blg')!);
      expect(blg).toContain('Database file #1: ../refs/all.bib');
      expect(blg).toContain(`Database file #2: ${base}/more/abs.bib`);
      expect(r.diagnostics).toEqual([]);
    });

    it('a list: what is not allowed is not found and reported once by real path; a grant allows it', async () => {
      const { r } = await run([nodePath.join(base, 'more')]);
      const outside = (r.diagnostics ?? []).filter((d) => typeof d !== 'string' && d.needs === 'outside-file');
      expect(outside).toEqual([expect.objectContaining({ needs: 'outside-file', path: nodePath.join(base, 'refs', 'all.bib') })]);
    });
  });
});
