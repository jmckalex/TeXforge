// A page's dvips from the snapshot of its start-up (texdist's PreparedTool, tools/prepared.ts) is
// what a fresh dvips makes: the same PostScript, messages, exit code, files read and refused, and so
// the same PDF, in any order, with the export's fresh runs between; after a page that grew the
// module's memory, a page that failed and one whose file view threw; when ~/.dvipsrc or a
// psfonts.map in the project's folder appears, changes or goes (the start-up is made again); and a
// run the snapshot cannot vouch for is a fresh dvips's.
//
// Made-up documents: docs/ (Type 1 fonts, EPS, PSTricks, colour, rotation, landscape A5,
// hyperref) and those below (a header special and its procedure used later, a figure only dvips
// reads, the landscape and papersize specials, a font with metrics but no glyphs, a page colour).
// Needs a dvips.wasm with tf_dvips_prepare and tf_dvips_finish, gs.wasm, and TeX Live's `latex`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as texdist from '@texforge/texdist';
import type { PreparedRunResult, ToolWorld, WasmRunResult } from '@texforge/texdist';
import { openDistribution } from '../../src/host/distribution.ts';
import { developmentResources } from '../../src/host/resources.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';
import { diskView, DviPages, DVIPS_EPOCH, DvipsConverter, dvipsUnavailable, WasmGhostscript } from '../../src/dvips/index.ts';
import type { Distribution } from '../../src/host/distribution.ts';
import { dvipsArgs, runDvipsJob } from '../../src/dvips/run.ts';
import type { DvipsJob } from '../../src/dvips/run.ts';

const DOCS = path.join(import.meta.dirname, 'docs');
const resources = developmentResources();
const hasLatex = spawnSync('latex', ['--version'], { encoding: 'utf8' }).status === 0;
const probe = resources.toolDir ? new texdist.WasmTools(resources.toolDir) : null;
const ready = hasLatex && dvipsUnavailable(resources) === null && !!probe?.canPrepare('dvips');

const MADE: Record<string, string> = {
  '10-header.tex': `\\documentclass{article}
\\special{header=tfhead.pro}
\\begin{document}
A header special on page one, its procedure used on page two.
\\newpage
Page two: \\special{" newpath 0 0 moveto tfbox}
\\newpage
Page three, after the header.
\\end{document}
`,
  'tfhead.pro': '%!PS\n/tfbox { 0 0 moveto 72 0 rlineto 0 72 rlineto -72 0 rlineto closepath 0.2 0.5 0.8 setrgbcolor fill } def\n',
  '11-psfile.tex': `\\documentclass{article}
\\begin{document}
A figure dvips reads by itself: \\special{psfile=square.eps hscale=50 vscale=50}
\\newpage
And again, larger: \\special{psfile=square.eps}
\\end{document}
`,
  '12-papersize.tex': `\\documentclass{article}
\\special{landscape}
\\special{papersize=420pt,595pt}
\\begin{document}
Landscape, from the special, at A5.
\\newpage
Second page, the same size.
\\newpage
\\special{papersize=612pt,792pt}Third page, letter asked for.
\\end{document}
`,
  '13-missing.tex': `\\documentclass{article}
\\font\\missing=tfnosuchfont
\\begin{document}
A font with metrics in the folder but no glyphs anywhere: {\\missing ABC}.
\\newpage
A page without it.
\\newpage
And with it again: {\\missing xyz}, and \\textbf{bold}.
\\end{document}
`,
  '14-pagecolour.tex': `\\documentclass{article}
\\usepackage{xcolor,graphicx}
\\begin{document}
\\pagecolor{yellow!20}\\color{blue}Blue text on a coloured page, \\textcolor{red}{red within}.
\\newpage
Still blue on page two. \\color{black}Black from here.
\\newpage
\\rotatebox{30}{Rotated} on page three.
\\end{document}
`,
};

/** Page 1 of a DVI holding one special of `size` bytes (dvips reads it into a buffer twice that size). */
function bigSpecialDvi(size: number): Uint8Array {
  const b: number[] = [];
  const u32 = (n: number) => b.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  b.push(247, 2);
  u32(25400000);
  u32(473628672);
  u32(1000);
  b.push(0, 139);
  for (let i = 0; i < 10; i++) u32(i === 0 ? 1 : 0);
  u32(-1);
  const head = Buffer.from('" %');
  b.push(242);
  u32(head.length + size);
  const out = new Uint8Array(b.length + head.length + size + 1);
  out.set(b, 0);
  out.set(head, b.length);
  out.fill(120, b.length + head.length, out.length - 1);
  out[out.length - 1] = 140;
  // as the session gives a page to dvips
  const pages = new DviPages();
  pages.push(out);
  pages.push(new Uint8Array([248]));
  return pages.pageDvi(1);
}

type Run = WasmRunResult & { via?: string };

describe.skipIf(!ready)('dvips from the snapshot of its start-up', () => {
  let work: string;
  let home: string;
  let tools: texdist.WasmTools;
  let prep: texdist.PreparedTool;
  let world: ToolWorld;
  let gs: WasmGhostscript;
  let dist: Distribution;
  const jobs: Array<{ name: string; page: number; dvi: Uint8Array }> = [];

  beforeAll(async () => {
    work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-dvips-snap-')));
    home = path.join(work, '.home');
    fs.mkdirSync(home);
    for (const f of fs.readdirSync(DOCS)) fs.copyFileSync(path.join(DOCS, f), path.join(work, f));
    for (const [f, text] of Object.entries(MADE)) fs.writeFileSync(path.join(work, f), text);
    // metrics with no glyphs anywhere: dvips leaves the characters blank (an error with a PDF)
    const cmr10 = spawnSync('kpsewhich', ['cmr10.tfm'], { encoding: 'utf8' }).stdout.trim();
    fs.copyFileSync(cmr10, path.join(work, 'tfnosuchfont.tfm'));
    const env = { ...process.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' };
    for (const f of fs.readdirSync(work).filter((f) => /^\d\d-.*\.tex$/.test(f)).sort()) {
      for (let pass = 0; pass < 2; pass++) spawnSync('latex', ['-interaction=nonstopmode', f], { cwd: work, env });
      const pages = new DviPages();
      pages.push(new Uint8Array(fs.readFileSync(path.join(work, f.replace(/\.tex$/, '.dvi')))));
      for (let n = 1; n <= pages.pageCount; n++) jobs.push({ name: f, page: n, dvi: pages.pageDvi(n) });
    }
    dist = await openDistribution({ resources, engine: 'pdftex' });
    // HOME is this test's: dvips reads ~/.dvipsrc from it at its start-up
    tools = new texdist.WasmTools(resources.toolDir!, { env: { ...dist.tree.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1', HOME: home }, poolSize: 2 });
    await tools.prepare('dvips');
    prep = tools.prepared('dvips', JSON.stringify(dist.tree.fingerprints))!;
    await prep.prepare();
    // the project at its host path and the trees, any other host path from the disk
    const view = diskView(new NodeDisk(work), dist.tree.disks);
    const inView = (p: string) => p === '/p' || p.startsWith('/p/') || p === '/t' || p.startsWith('/t/');
    const host = <T,>(p: string, f: (st: fs.Stats) => T): T | null => {
      try {
        return f(fs.statSync(p));
      } catch {
        return null;
      }
    };
    world = {
      read: (p) => (inView(p) ? view.read(p) : host(p, (st) => (st.isFile() ? new Uint8Array(fs.readFileSync(p)) : null))),
      kind: (p) => (inView(p) ? view.kind(p) : host(p, (st) => (st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null))),
      list: (p) => (inView(p) ? view.list(p) : host(p, (st) => (st.isDirectory() ? fs.readdirSync(p) : null))),
      root: work,
    };
    gs = await WasmGhostscript.create(resources.ghostscriptDir!);
    gs.prepare();
  }, 300_000);

  afterAll(() => {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  });

  const request = (dvi: Uint8Array, page: number, w: ToolWorld = world, args?: string[]) => ({
    args: args ?? dvipsArgs({ kind: 'page', dvi, page, jobName: 'doc' }),
    world: w,
    cwd: '/p',
    inputs: new Map([['doc.dvi', dvi]]),
  });
  const fresh = async (dvi: Uint8Array, page: number, w?: ToolWorld): Promise<Run> => {
    if (!tools.ready('dvips')) await tools.prepare('dvips');
    return tools.runSync('dvips', request(dvi, page, w))!;
  };
  const snap = (dvi: Uint8Array, page: number, w?: ToolWorld): PreparedRunResult => prep.runSync(request(dvi, page, w))!;
  const ps = (r: Run) => [...r.outputs].find(([p]) => p.endsWith('/doc.ps'))?.[1] ?? null;
  const same = (want: Run, got: Run, what: string) => {
    const a = ps(want);
    const b = ps(got);
    // a failed run may leave part of its PostScript, or none
    expect(a && b ? Buffer.from(a).equals(Buffer.from(b)) : a === b, `${what}: PostScript`).toBe(true);
    expect(got.log, `${what}: messages`).toBe(want.log);
    expect(got.exitCode, `${what}: exit code`).toBe(want.exitCode);
    expect(got.reads, `${what}: files read`).toEqual(want.reads);
    expect(got.denied, `${what}: files refused`).toEqual(want.denied);
    expect([...got.outputs.keys()].sort(), `${what}: files written`).toEqual([...want.outputs.keys()].sort());
  };

  it('every page as a fresh dvips makes it, in any order, with the export between', { timeout: 300_000 }, async () => {
    expect(jobs.length).toBeGreaterThan(20);
    const want = new Map<(typeof jobs)[number], Run>();
    for (const j of jobs) want.set(j, await fresh(j.dvi, j.page));
    // the cases say what they should: a missing font, the header's procedure, landscape
    const missing = jobs.find((j) => j.name === '13-missing.tex' && j.page === 1)!;
    expect(want.get(missing)!.log).toMatch(/tfnosuchfont/);
    let seed = 81001;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const shuffled = [...jobs].map((j) => [rnd(), j] as const).sort((a, b) => a[0] - b[0]).map(([, j]) => j);
    for (const [what, order] of [['forward', jobs], ['reverse', [...jobs].reverse()], ['shuffled', shuffled]] as const) {
      for (const [i, j] of order.entries()) {
        const got = snap(j.dvi, j.page);
        expect(got.via).not.toBe('fresh');
        same(want.get(j)!, got, `${what} ${j.name} page ${j.page}`);
        // the export (a fresh dvips over the whole document) between pages changes nothing
        if (i % 7 === 3) expect((await fresh(j.dvi, j.page)).exitCode).toBe(want.get(j)!.exitCode);
      }
    }
    expect(prep.counts.startups).toBe(1);
    expect(prep.counts.snapshot).toBeGreaterThan(jobs.length * 2);
    expect(prep.snapshotBytes).toBeGreaterThan(0);
  });

  it('the same PDF through the converter\'s job, page and export alike', { timeout: 300_000 }, async () => {
    for (const j of jobs.filter((j) => /^(03|10|12|13)-/.test(j.name))) {
      const job: DvipsJob = { kind: 'page', dvi: j.dvi, page: j.page, jobName: 'doc' };
      if (!tools.ready('dvips')) await tools.prepare('dvips');
      const a = runDvipsJob(job, tools, world, gs, '/p', {});
      const b = runDvipsJob(job, tools, world, gs, '/p', { prepared: prep });
      expect(a.via).toBe('fresh');
      expect(b.via).toBe('snapshot');
      expect(!!a.pdf && !!b.pdf && Buffer.from(a.pdf).equals(Buffer.from(b.pdf)), `${j.name} page ${j.page}: PDF`).toBe(true);
      expect(b.diagnostics).toEqual(a.diagnostics);
      expect(b.status).toBe(a.status);
    }
    // the export is a fresh dvips even when given the prepared one
    const whole = jobs.find((j) => j.name === '03-pstricks.tex')!;
    if (!tools.ready('dvips')) await tools.prepare('dvips');
    expect(runDvipsJob({ kind: 'document', dvi: whole.dvi, jobName: 'doc' }, tools, world, gs, '/p', { prepared: prep }).via).toBe('fresh');
  });

  it('the start-up is made again when ~/.dvipsrc or a psfonts.map in the folder appears, changes or goes', { timeout: 300_000 }, async () => {
    const some = jobs.filter((j) => j.name === '01-type1.tex' || j.name === '13-missing.tex');
    const first = new Map(some.map((j) => [j, ps(snap(j.dvi, j.page))]));
    const rc = path.join(home, '.dvipsrc');
    const map = path.join(work, 'psfonts.map');
    const texLiveMap = spawnSync('kpsewhich', ['psfonts.map'], { encoding: 'utf8' }).stdout.trim();
    const steps: Array<[string, () => void, boolean]> = [
      ['~/.dvipsrc made', () => fs.writeFileSync(rc, 'O 30pt,40pt\n'), true],
      ['~/.dvipsrc changed', () => fs.writeFileSync(rc, 'O 10pt,10pt\n'), true],
      ['~/.dvipsrc gone', () => fs.rmSync(rc), false],
      ['psfonts.map made', () => fs.writeFileSync(map, fs.readFileSync(texLiveMap, 'latin1').split('\n').filter((l) => !/^cmr10 /.test(l)).join('\n'), 'latin1'), true],
      ['psfonts.map gone', () => fs.rmSync(map), false],
    ];
    for (const [what, act, differs] of steps) {
      act();
      const startups = prep.counts.startups;
      for (const [i, j] of some.entries()) {
        const want = await fresh(j.dvi, j.page);
        const got = snap(j.dvi, j.page);
        expect(got.via, `${what}: ${j.name} page ${j.page}`).toBe(i === 0 ? 'prepared' : 'snapshot');
        same(want, got, `${what}: ${j.name} page ${j.page}`);
        expect(Buffer.from(ps(got)!).equals(Buffer.from(first.get(j)!)), `${what}: ${j.name} page ${j.page} changed`).toBe(!differs);
      }
      expect(prep.counts.startups).toBe(startups + 1);
    }
  });

  it('a page that grew the memory, a page that failed and a page whose view threw leave nothing behind', { timeout: 300_000 }, async () => {
    const page = jobs.find((j) => j.name === '03-pstricks.tex' && j.page === 3)!;
    const want = await fresh(page.dvi, page.page);
    same(want, snap(page.dvi, page.page), 'before');
    // a 20 MB special: dvips reads it into a buffer twice its size, and the module's memory grows
    const big = bigSpecialDvi(20 * 1024 * 1024);
    const before = prep.memoryBytes;
    const grown = snap(big, 1);
    expect(grown.via).toBe('snapshot');
    expect(prep.memoryBytes).toBeGreaterThan(before + 32 * 1024 * 1024);
    same(await fresh(big, 1), grown, 'the large special');
    same(want, snap(page.dvi, page.page), 'after the memory grew');
    // a DVI cut short: dvips stops with an error, as a fresh one does
    const cut = page.dvi.subarray(0, Math.floor(page.dvi.length * 0.6));
    const failedFresh = await fresh(cut, page.page);
    expect(failedFresh.exitCode).not.toBe(0);
    expect(failedFresh.log).toMatch(/dvips: ! /);
    same(failedFresh, snap(cut, page.page), 'a DVI cut short');
    same(want, snap(page.dvi, page.page), 'after a failed page');
    // the view throws while dvips reads (a cancelled job): the error comes out, and the next page is right
    const fig = jobs.find((j) => j.name === '11-psfile.tex' && j.page === 1)!;
    let thrown = 0;
    const cancelled: ToolWorld = { ...world, read: (p) => (p.endsWith('square.eps') ? (thrown++, (() => { throw new Error('cancelled'); })()) : world.read(p)) };
    expect(() => snap(fig.dvi, fig.page, cancelled)).toThrow('cancelled');
    expect(thrown).toBe(1);
    same(await fresh(fig.dvi, fig.page), snap(fig.dvi, fig.page), 'after a cancelled page');
    same(want, snap(page.dvi, page.page), 'after a cancelled page, another');
    expect(prep.counts.dropped).toBe(0);
  });

  it('through the converter\'s worker: the same pages as a converter without the snapshot', { timeout: 300_000 }, async () => {
    const files = diskView(new NodeDisk(work), dist.tree.disks);
    const plain = new DvipsConverter({ resources, tree: dist.tree, workers: 1, snapshots: false });
    const snapped = new DvipsConverter({ resources, tree: dist.tree, workers: 1 });
    try {
      const some = jobs.filter((j) => /^(02|03|10|11|12|13)-/.test(j.name));
      const vias: string[] = [];
      for (const j of some) {
        const a = await plain.page({ dvi: j.dvi, page: j.page, files, jobName: 'doc' });
        const b = await snapped.page({ dvi: j.dvi, page: j.page, files, jobName: 'doc' });
        expect(a.via).toBe('fresh');
        vias.push(b.via!);
        expect(!!a.pdf && !!b.pdf && Buffer.from(a.pdf).equals(Buffer.from(b.pdf)), `${j.name} page ${j.page}: PDF`).toBe(true);
        expect(b.diagnostics).toEqual(a.diagnostics);
        expect(b.reads).toEqual(a.reads);
        expect(b.denied).toEqual(a.denied);
        expect(b.probes).toEqual(a.probes);
      }
      expect(vias[0]).toBe('prepared');
      expect(vias.slice(1).every((v) => v === 'snapshot')).toBe(true);
      // the export is a fresh dvips's, and the pages after it still come from the snapshot
      const whole = new Uint8Array(fs.readFileSync(path.join(work, '03-pstricks.dvi')));
      expect((await snapped.document({ dvi: whole, files, jobName: 'doc' })).via).toBe('fresh');
      expect((await snapped.page({ dvi: some[0]!.dvi, page: some[0]!.page, files, jobName: 'doc' })).via).toBe('snapshot');
    } finally {
      await plain.close();
      await snapped.close();
    }
  });

  it('in doubt, a fresh dvips: an option finish refuses (exit 64) drops the instance', { timeout: 300_000 }, async () => {
    const page = jobs.find((j) => j.name === '01-type1.tex' && j.page === 1)!;
    const args = ['-q', ...dvipsArgs({ kind: 'page', dvi: page.dvi, page: 1, jobName: 'doc' })];
    if (!tools.ready('dvips')) await tools.prepare('dvips');
    const want = tools.runSync('dvips', request(page.dvi, 1, world, args))!;
    if (!tools.ready('dvips')) await tools.prepare('dvips');
    const got = prep.runSync(request(page.dvi, 1, world, args))!;
    expect(got.via).toBe('fresh');
    same(want, got, 'refused by finish, run fresh');
    expect(prep.counts.dropped).toBe(1);
    // a new instance, its start-up made on the next page, then the snapshot
    await prep.prepare();
    expect(prep.ready()).toBe(true);
    const wantPage = await fresh(page.dvi, 1);
    const a = snap(page.dvi, 1);
    const b = snap(page.dvi, 1);
    expect([a.via, b.via]).toEqual(['prepared', 'snapshot']);
    same(wantPage, a, 'after a new instance');
    same(wantPage, b, 'after a new instance, from its snapshot');
  });
});
