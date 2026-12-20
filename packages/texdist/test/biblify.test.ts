/**
 * biblify (src/tools/biblify.ts): the module's questions answered from the world (path rules,
 * files outside the project, kpathsea's lookups), the runner (one thread, the instance kept,
 * replaced after a failure, let go when idle), and the bibliography tools on it: BibTeX, biber
 * without the programs grant, the control-file version message, the installed biber as the
 * project's choice, a recursive style, and CSL.
 *
 * Gate as tools.test.ts: outputs byte-identical to the native programs on the same inputs.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generation, vfs } from '@texforge/core';
import { bcfVersion, BIBER_NEEDS_GRANT, BIBLIFY_BCF_VERSION, bcfVersionMessage, biberTool } from '../src/tools/biber.ts';
import { biberDate, Biblify, BiblifyLookups, BiblifyRunner, biblifyFiles, decodeResponse, departureDiagnostics, worldPathOf } from '../src/tools/biblify.ts';
import type { BiblifyFiles } from '../src/tools/biblify.ts';
import { cslAuxLines, cslFingerprint, parseCiteprocLog } from '../src/tools/csl.ts';
import { locateBiblify, sessionTools } from '../src/tools/index.ts';
import { nativeProgramsGrant } from '../src/tools/native.ts';
import type { ToolWorld } from '../src/tools/wasm.ts';
import { openTrees } from '../src/trees.ts';
import type { TreeSet } from '../src/trees.ts';
import { fixture, readFile, texliveBin } from './support/fixtures.ts';
import type { Fixture } from './support/fixtures.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const haveTL = texliveBin() !== null;
const wasmFile = locateBiblify();
const ready = haveTL && wasmFile !== null;

function same(a: Uint8Array | undefined | null, b: Uint8Array): boolean {
  return !!a && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}

/** A world of plain files (engine paths), with `denied` for the host paths listed as not allowed. */
function plainWorld(files: Record<string, string>, opts: { root?: string; notAllowed?: string[] } = {}): ToolWorld {
  const dirs = new Set<string>();
  for (const p of Object.keys(files)) for (let d = nodePath.posix.dirname(p); d !== '/' && !dirs.has(d); d = nodePath.posix.dirname(d)) dirs.add(d);
  const norm = (p: string) => nodePath.posix.normalize(p).replace(/\/$/, '') || '/';
  return {
    ...(opts.root ? { root: opts.root } : {}),
    read: (p) => (files[norm(p)] !== undefined ? enc.encode(files[norm(p)]) : null),
    kind: (p) => (files[norm(p)] !== undefined ? 'file' : dirs.has(norm(p)) ? 'dir' : null),
    list: (p) => {
      const d = norm(p);
      if (!dirs.has(d)) return null;
      const names = new Set<string>();
      for (const f of [...Object.keys(files), ...dirs]) if (nodePath.posix.dirname(f) === d) names.add(nodePath.posix.basename(f));
      return [...names].sort();
    },
    denied: (p) => (opts.notAllowed?.includes(norm(p)) ? norm(p) : null),
  };
}

describe('the module’s paths in the world', () => {
  it('relative names from /p; climbing ones continue from the project folder; ~ from home; engine and host paths as they are', () => {
    const w = { root: '/Users/me/paper' };
    expect(worldPathOf(w, 'doc.aux')).toBe('/p/doc.aux');
    expect(worldPathOf(w, './sub/refs.bib')).toBe('/p/sub/refs.bib');
    expect(worldPathOf(w, 'sub/../refs.bib')).toBe('/p/refs.bib');
    expect(worldPathOf(w, '.')).toBe('/p');
    expect(worldPathOf(w, '')).toBe('/p');
    expect(worldPathOf(w, '../shared/refs.bib')).toBe('/p/../shared/refs.bib');
    expect(worldPathOf(w, '../../x.bib')).toBe('/p/../../x.bib');
    expect(worldPathOf(w, '/t/1/bibtex/bst/base/plain.bst')).toBe('/t/1/bibtex/bst/base/plain.bst');
    expect(worldPathOf(w, '/Users/me/refs.bib')).toBe('/Users/me/refs.bib');
    // the project folder by its host path is the project
    expect(worldPathOf(w, '/Users/me/paper/refs.bib')).toBe('/p/refs.bib');
    expect(worldPathOf(w, `${os.homedir().replace(/\/$/, '')}/x`)).toBe(`${os.homedir().replace(/\/$/, '')}/x`);
    expect(worldPathOf(w, '~/refs.bib')).toBe(nodePath.join(os.homedir(), 'refs.bib'));
    expect(worldPathOf(w, 'C:/refs.bib')).toBeNull();
  });

  it('read, kind and list through the world; a directory is unreadable; project files read are recorded', () => {
    const world = plainWorld({ '/p/doc.aux': 'aux', '/p/sub/a.bib': 'a', '/t/1/bibtex/bst/x.bst': 'bst' });
    const files = biblifyFiles(world, null as never, 'bibtex');
    expect(dec.decode(files.read('doc.aux') as Uint8Array)).toBe('aux');
    expect(files.read('sub')).toBe('unreadable');
    expect(files.read('missing.bib')).toBeNull();
    expect(files.kind('sub')).toBe('dir');
    expect(files.kind('sub/a.bib')).toBe('file');
    expect(files.list('.')).toEqual(['doc.aux', 'sub']);
    expect(files.list('sub/')).toEqual(['a.bib']);
    expect(dec.decode(files.read('/t/1/bibtex/bst/x.bst') as Uint8Array)).toBe('bst');
    expect(files.reads).toEqual(['/p/doc.aux', '/p/sub/a.bib']);
    expect(files.denied.size).toBe(0);
  });

  it('a file outside the project that may not be read is missing for the module, and reported once', () => {
    const world = plainWorld({ '/Users/me/ok.bib': 'ok' }, { root: '/Users/me/paper', notAllowed: ['/Users/me/secret.bib'] });
    const files = biblifyFiles(world, null as never, 'bibtex');
    expect(files.read('/Users/me/secret.bib')).toBeNull();
    expect(files.kind('/Users/me/secret.bib')).toBeNull();
    expect(files.read('/Users/me/ok.bib')).not.toBeNull();
    expect([...files.denied]).toEqual(['/Users/me/secret.bib']);
  });

  it('find: an absolute or explicitly relative name is looked at where it says, with the suffix kpathsea adds', () => {
    const world = plainWorld({ '/p/refs.bib': 'r', '/Users/me/shared/all.bib': 'a' }, { root: '/Users/me/paper', notAllowed: ['/Users/me/no.bib'] });
    const kpse = { findOne: () => null } as never;
    const files = biblifyFiles(world, kpse, 'bibtex');
    expect(files.find(0, './refs')).toBe('./refs.bib');
    expect(files.find(0, '/Users/me/shared/all')).toBe('/Users/me/shared/all.bib');
    expect(files.find(0, '/Users/me/no')).toBeNull();
    expect([...files.denied]).toEqual(['/Users/me/no.bib']);
  });

  it('the response and the date biber writes', () => {
    // status 2, one file, one removal, stdout, stderr, one departure
    const parts: number[] = [];
    const u32 = (n: number) => parts.push(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255);
    const blob = (s: string) => {
      const b = enc.encode(s);
      u32(b.length);
      parts.push(...b);
    };
    u32(2);
    u32(1);
    blob('doc.bbl');
    blob('BBL');
    u32(1);
    blob('old.bbl');
    blob('out');
    blob('err');
    u32(1);
    blob('warning x/y: departs');
    const r = decodeResponse(new Uint8Array(parts).buffer);
    expect(r.status).toBe(2);
    expect(r.files.map(([n, b]) => [n, dec.decode(b)])).toEqual([['doc.bbl', 'BBL']]);
    expect(r.remove).toEqual(['old.bbl']);
    expect(dec.decode(r.stdout) + dec.decode(r.stderr)).toBe('outerr');
    expect(departureDiagnostics(r.departures)).toEqual(['warning: departs']);
    expect(biberDate(new Date(2026, 11, 9, 7, 5, 3))).toBe('Wed Dec  9, 2026, 07:05:03');
  });

  it('the control file’s version, and the message for another', () => {
    expect(bcfVersion('<?xml version="1.0"?>\n<bcf:controlfile version="3.11" bltxversion="3.21" xmlns:bcf="https://sourceforge.net/projects/biblatex">')).toBe('3.11');
    expect(bcfVersion('<bcf:controlfile xmlns:bcf="x" version="3.10">')).toBe('3.10');
    expect(bcfVersion('<nothing/>')).toBeNull();
    const m = bcfVersionMessage('3.10', 'darwin');
    expect(m).toMatch(/^error: /);
    expect(m).toContain('biblatex 3.21');
    expect(m).toContain(`version ${BIBLIFY_BCF_VERSION}`);
    expect(m).toContain('installed on this computer');
    // Windows: no installed program can run, so none is offered
    expect(bcfVersionMessage('3.10', 'win32')).not.toContain('installed on this computer');
  });

  it('citeproc-lua’s messages, and the CSL lines of the aux', () => {
    expect(parseCiteprocLog("This is citeproc-lua\nWarning: Didn't find a database entry for 'x'\nError: Failed to find style 'y'.\n")).toEqual([
      "warning: Didn't find a database entry for 'x'",
      "error: Failed to find style 'y'.",
    ]);
    const world = plainWorld({
      '/p/doc.aux': '\\relax\n\\csl@aux@style{0}{apa}\n\\csl@aux@data{0}{refs.bib,more.json}{}\n\\csl@aux@cite {0}{citationID={a@1}}\n\\@input{ch.aux}\n\\gdef\\x{}\n',
      '/p/ch.aux': '\\csl@aux@cite {0}{citationID={b@1}}\n',
      '/p/refs.bib': '@book{a}',
    });
    const lines = cslAuxLines(world, '/p/doc.aux')!;
    expect(lines.style).toBe('apa');
    expect(lines.data).toEqual(['refs.bib', 'more.json']);
    expect(lines.lines).toHaveLength(5);
    const fp = cslFingerprint({ ...world, jobname: 'doc', log: null } as unknown as generation.ToolContext);
    expect(fp).toMatch(/./);
    expect(cslFingerprint({ ...plainWorld({ '/p/doc.aux': '\\citation{a}\n' }), jobname: 'doc' } as unknown as generation.ToolContext)).toBeNull();
  });
});

/** A tool context over a fixture's project, with generated files from its native run. */
function context(trees: TreeSet, f: Fixture, generated: Record<string, Uint8Array>, project?: vfs.DiskSource): generation.ToolContext {
  const v = new vfs.Vfs({ project: project ?? new vfs.NodeDisk(f.src), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });
  const gen = generation.Generation.empty().withChanges(Object.entries(generated).map(([p, b]) => [`/p/${p}`, b] as const));
  return { ...v.view(gen), jobname: 'doc' };
}

describe.runIf(ready)('biblify in TeXforge', () => {
  let trees: TreeSet;
  let tools: generation.Tool[];
  let runner: BiblifyRunner;
  beforeAll(() => {
    trees = openTrees({ userTree: null });
    // no programs grant: everything here runs inside TeXforge
    tools = sessionTools({ trees, grant: null, wasm: null, biblify: wasmFile }).tools;
    runner = new BiblifyRunner(wasmFile!, { idleMs: 200 });
  });
  afterAll(async () => {
    await runner.release();
  });
  const tool = (name: string) => tools.find((t) => t.name === name)!;

  it('the tools: biber, CSL and BibTeX, all on biblify', () => {
    expect(tools.map((t) => t.name)).toEqual(['biber', 'citeproc', 'bibtex']);
  });

  it('BibTeX: .bbl byte-identical to native bibtex, .blg too but for the banner, which names biblify', async () => {
    const f = fixture('natbib');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux') });
    const r = await tool('bibtex').run(ctx);
    const out = new Map(generation.outputsOf(r));
    expect(same(out.get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    // patch 0007: biblify names itself on the first line, BibTeX's own banner is not printed
    const [ours, ...oursRest] = Buffer.from(out.get('/p/doc.blg')!).toString('latin1').split('\n');
    const [theirs, ...theirsRest] = Buffer.from(readFile(f.native, 'doc.blg')).toString('latin1').split('\n');
    expect(ours).toBe('This is biblify, compatible with BibTeX 0.99d');
    expect(theirs).toMatch(/^This is BibTeX, Version 0\.99d/);
    expect(oursRest.join('\n')).toBe(theirsRest.join('\n'));
    expect(oursRest.length).toBeGreaterThan(3);
    expect(r.diagnostics).toEqual([]);
  });

  it('biber without the programs grant: the .bbl matches native biber, and nothing asks for the grant', async () => {
    const f = fixture('biblatex');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux'), 'doc.bcf': readFile(f.work, 'doc.bcf') });
    const r = await tool('biber').run(ctx);
    const out = new Map(generation.outputsOf(r));
    expect(same(out.get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    expect(r.diagnostics).toEqual([]);
    expect(dec.decode(out.get('/p/doc.blg')!)).toMatch(/INFO - This is Biber 2\.21/);
  });

  it('a control file of another version is not run: the message names biblatex 3.21 and the installed biber', async () => {
    const f = fixture('biblatex');
    const bcf = dec.decode(readFile(f.work, 'doc.bcf')).replace(/(<bcf:controlfile\b[^>]*?\sversion=")[^"]*"/, '$13.10"');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux'), 'doc.bcf': enc.encode(bcf) });
    const r = await tool('biber').run(ctx);
    expect(generation.outputsOf(r)).toEqual([]);
    const msgs = (r.diagnostics ?? []).map(generation.toolDiagnostic);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.severity).toBe('error');
    expect(msgs[0]!.message).toContain('version 3.10');
    expect(msgs[0]!.message).toContain('biblatex 3.21');
    if (process.platform !== 'win32') expect(msgs[0]!.message).toContain('biber installed on this computer');
  });

  it('the installed biber, as the project’s choice: without the grant it asks for it; with it, native biber runs', async () => {
    const f = fixture('biblatex');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux'), 'doc.bcf': readFile(f.work, 'doc.bcf') });
    const denied = sessionTools({ trees, grant: null, wasm: null, biblify: wasmFile, biber: 'native' }).tools.find((t) => t.name === 'biber')!;
    const r = await denied.run(ctx);
    expect(generation.outputsOf(r)).toEqual([]);
    expect(r.diagnostics).toEqual([process.platform === 'win32' ? expect.objectContaining({ severity: 'warning' }) : BIBER_NEEDS_GRANT]);
    if (process.platform === 'win32') return;
    const granted = sessionTools({ trees, grant: nativeProgramsGrant({ nativePrograms: true }), wasm: null, biblify: wasmFile, biber: 'native' }).tools.find((t) => t.name === 'biber')!;
    const r2 = await granted.run(ctx);
    const out = new Map(generation.outputsOf(r2));
    expect(same(out.get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    // native biber's log names the program it is, with its own path
    expect(dec.decode(out.get('/p/doc.blg')!)).not.toContain('biblify');
  });

  it('on Windows, where no installed program runs, TeXforge’s own biber does', async () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
    try {
      const f = fixture('biblatex');
      const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux'), 'doc.bcf': readFile(f.work, 'doc.bcf') });
      const t = sessionTools({ trees, grant: null, wasm: null, biblify: wasmFile });
      expect(t.notes.filter((n) => n.startsWith('biber'))).toEqual([]);
      const r = await t.tools.find((x) => x.name === 'biber')!.run(ctx);
      expect(same(new Map(generation.outputsOf(r)).get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
      expect(r.diagnostics).toEqual([]);
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });

  it('a style that recurses without end stops with BibTeX’s own message, not a crash', async () => {
    const f = fixture('natbib');
    const project = new vfs.MemoryDisk({
      'refs.bib': '@book{a, author = {A. Author}, title = {T}, year = {2000}}\n',
      'loop.bst': 'ENTRY {} {} {}\nFUNCTION {book} { call.type$ }\nREAD\nITERATE {call.type$}\n',
    });
    const ctx = context(trees, f, { 'doc.aux': enc.encode('\\relax\n\\citation{a}\n\\bibdata{refs}\n\\bibstyle{loop}\n') }, project);
    const r = await tool('bibtex').run(ctx);
    const msgs = (r.diagnostics ?? []).map(generation.toolDiagnostic);
    expect(msgs.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual(["you've exceeded BibTeX's function-call depth 100000"]);
    expect(dec.decode(new Map(generation.outputsOf(r)).get('/p/doc.blg')!)).toContain("Sorry---you've exceeded BibTeX's function-call depth");
  });

  it('CSL: .bbl byte-identical to native citeproc-lua, the style and locale read from TeX Live', async () => {
    const f = fixture('csl');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux') });
    expect(tool('bibtex').fingerprint(ctx)).toBeNull();
    expect(tool('biber').fingerprint(ctx)).toBeNull();
    expect(tool('citeproc').fingerprint(ctx)).not.toBeNull();
    const r = await tool('citeproc').run(ctx);
    const out = new Map(generation.outputsOf(r));
    expect(same(out.get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    expect(r.diagnostics).toEqual([]);
  });

  it('BibTeX through the old route (bibtex.wasm) when asked, with the same .bbl', async () => {
    const wasm = (await import('../src/tools/wasm.ts')).WasmTools.locate();
    if (!wasm?.has('bibtex')) return;
    const old = sessionTools({ trees, grant: null, wasm, biblify: wasmFile, bibtex: 'wasm' });
    expect(old.notes).toContain('bibtex: bibtex.wasm (TEXFORGE_BIBTEX=wasm)');
    const f = fixture('natbib');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux') });
    const r = await old.tools.find((t) => t.name === 'bibtex')!.run(ctx);
    expect(same(new Map(generation.outputsOf(r)).get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
  });

  it('the runner: one thread, the instance kept between runs, replaced after a failure, let go when idle', async () => {
    const f = fixture('natbib');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux') });
    const biblify = new Biblify(runner, new BiblifyLookups(trees));
    const a = await biblify.run(ctx, { mode: 'bibtex', job: 'doc' });
    const b = await biblify.run(ctx, { mode: 'bibtex', job: 'doc' });
    expect(a.status).toBe(0);
    expect(same(b.outputs.get('/p/doc.bbl'), a.outputs.get('/p/doc.bbl')!)).toBe(true);
    expect(runner.stats).toMatchObject({ runs: 2, threads: 1, freshInstances: 1, failures: 0 });
    // The world throws while answering (a run the caller gave up): the error comes back as it was,
    // and the next run gets a fresh instance on the same thread.
    const failing: BiblifyFiles = { read: () => { throw new Error('superseded'); }, kind: () => null, find: () => null, list: () => null };
    await expect(runner.run({ mode: 'bibtex', job: 'doc' }, failing)).rejects.toThrow('superseded');
    const c = await biblify.run(ctx, { mode: 'bibtex', job: 'doc' });
    expect(same(c.outputs.get('/p/doc.bbl'), a.outputs.get('/p/doc.bbl')!)).toBe(true);
    expect(runner.stats).toMatchObject({ runs: 4, threads: 1, freshInstances: 2, failures: 1 });
    expect(runner.stats.memoryBytes).toBeLessThan(runner.maxMemoryBytes);
    // idle: the thread and its instance go, and the next run starts them again
    await new Promise((r) => setTimeout(r, 400));
    expect(runner.live).toBe(false);
    await biblify.run(ctx, { mode: 'bibtex', job: 'doc' });
    expect(runner.stats).toMatchObject({ threads: 2, freshInstances: 3 });
  });

  it('runs from several sessions at once are taken one at a time, each with its own world', async () => {
    const f = fixture('natbib');
    const one = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux') });
    const proj = new vfs.MemoryDisk({ 'refs.bib': '@book{z, author = {Zed Zulu}, title = {Other}, publisher = {P}, year = {1999}}\n' });
    const two = context(trees, f, { 'doc.aux': enc.encode('\\relax\n\\citation{z}\n\\bibdata{refs}\n\\bibstyle{plain}\n') }, proj);
    const biblify = new Biblify(runner, new BiblifyLookups(trees));
    const [a, b] = await Promise.all([biblify.run(one, { mode: 'bibtex', job: 'doc' }), biblify.run(two, { mode: 'bibtex', job: 'doc' })]);
    expect(same(a.outputs.get('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    expect(dec.decode(b.outputs.get('/p/doc.bbl')!)).toContain('Zed Zulu');
  });

  it('options the module does not take fail the run, naming them', async () => {
    const f = fixture('natbib');
    const ctx = context(trees, f, { 'doc.aux': readFile(f.work, 'doc.aux') });
    const biblify = new Biblify(runner, new BiblifyLookups(trees));
    const r = await biblify.run(ctx, { mode: 'bibtex', job: 'doc', args: ['-output-directory=/tmp'] });
    expect(r.status).not.toBe(0);
    expect(r.outputs.size).toBe(0);
    expect(r.log + r.departures.join('\n')).toMatch(/output-directory/);
    const ok = await biblify.run(ctx, { mode: 'bibtex', job: 'doc', args: ['-min-crossrefs=3'] });
    expect(ok.status).toBe(0);
  });

  it('a .bib outside the project, by host path, through the world; not allowed: reported, not read', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(nodePath.join(os.tmpdir(), 'tf-biblify-outside-')));
    try {
      for (const d of ['paper', 'refs']) fs.mkdirSync(nodePath.join(base, d));
      fs.writeFileSync(nodePath.join(base, 'refs', 'all.bib'), '@book{a, author = {Ann Author}, title = {Climbing}, publisher = {P}, year = {2001}}\n');
      const gen = generation.Generation.empty().withChanges([['/p/doc.aux', enc.encode('\\relax\n\\citation{a}\n\\bibstyle{plain}\n\\bibdata{../refs/all}\n')]]);
      const run = async (setting: vfs.OutsideSetting) => {
        const proj = nodePath.join(base, 'paper');
        const outside = new vfs.OutsideAccess(proj, setting);
        const v = new vfs.Vfs({ project: outside.project(new vfs.NodeDisk(proj)), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc', outside });
        return tool('bibtex').run({ ...v.view(gen), jobname: 'doc' });
      };
      const any = await run('any');
      expect(dec.decode(new Map(generation.outputsOf(any)).get('/p/doc.bbl')!)).toContain('Climbing');
      const confined = await run([]);
      const outsideDiags = (confined.diagnostics ?? []).filter((d) => typeof d !== 'string' && d.needs === 'outside-file');
      expect(outsideDiags).toEqual([expect.objectContaining({ path: nodePath.join(base, 'refs', 'all.bib') })]);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe.runIf(ready && process.platform !== 'win32')('biber, the native fallback, still needs the grant', () => {
  it('biberTool with route native and no grant does not start a program', async () => {
    const trees = openTrees({ userTree: null });
    const t = biberTool({ program: '/bin/false', binDir: '/bin', grant: null, route: 'native' });
    const f = fixture('biblatex');
    const r = await t.run(context(trees, f, { 'doc.bcf': readFile(f.work, 'doc.bcf') }));
    expect(r.diagnostics).toEqual([BIBER_NEEDS_GRANT]);
  });
});
