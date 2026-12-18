// A page from Ghostscript's snapshot (ghostscript.ts `WasmGhostscript.snapshots`) is what a fresh
// start makes: the same PDF bytes, the same messages, the same code and the same project files
// read, in any order, after the export's own fresh starts, after a page that grew the module's
// memory, and after a PostScript error.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { developmentResources } from '../../src/host/resources.ts';
import { hasGhostscript, WasmGhostscript } from '../../src/dvips/ghostscript.ts';
import type { PdfReads, PdfStepResult } from '../../src/dvips/ghostscript.ts';
import { diskView, DVIPS_EPOCH } from '../../src/dvips/converter.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';

const resources = developmentResources();
const DOCS = path.join(import.meta.dirname, 'docs');
const hasDvips = spawnSync('latex', ['--version']).status === 0 && spawnSync('dvips', ['--version']).status === 0;
const enc = new TextEncoder();

describe.runIf(hasGhostscript(resources.ghostscriptDir))('Ghostscript from a snapshot', () => {
  let work: string;
  let reads: PdfReads;
  let fresh: WasmGhostscript;
  let snap: WasmGhostscript;
  const inputs = new Map<string, Uint8Array>();

  beforeAll(async () => {
    work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-gs-snap-')));
    fs.writeFileSync(path.join(work, 'beside.ps'), '/Helvetica findfont 20 scalefont setfont 72 300 moveto (BESIDE) show\n');
    reads = { project: { at: work, files: diskView(new NodeDisk(work), []) }, dirs: [] };
    const show = (w: string) => `/Times-Roman findfont 24 scalefont setfont 72 700 moveto (${w}) show\n`;
    inputs.set('text', enc.encode(`%!PS\n${show('Plain text')}showpage\n`));
    inputs.set('cmyk', enc.encode(`%!PS\n0.1 0.7 0.2 0.05 setcmykcolor 72 72 300 300 rectfill\n/DeviceGray setcolorspace 0.5 setgray ${show('Grey')}showpage\n`));
    inputs.set('reads', enc.encode(`%!PS\n(beside.ps) run\n{(missing.ps) run} stopped {(no missing.ps) =} if\nshowpage\n`));
    inputs.set('error', enc.encode(`%!PS\n${show('Before')}1 0 0 setrgbcolor not-an-operator\nshowpage\n`));
    // memory the module grows by (about 120 MB of strings, kept until the end)
    inputs.set('large', enc.encode(`%!PS\n/a [ 0 1 1200 { pop 100000 string } for ] def\n${show('Large')}showpage\n`));
    if (hasDvips) {
      for (const f of fs.readdirSync(DOCS)) fs.copyFileSync(path.join(DOCS, f), path.join(work, f));
      const env = { ...process.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' };
      for (const c of ['01-type1', '03-pstricks', '04-colour', '06-landscape']) {
        for (let pass = 0; pass < 2; pass++) spawnSync('latex', ['-interaction=nonstopmode', `${c}.tex`], { cwd: work, env });
        const r = spawnSync('dvips', ['-q', '-o', `${c}.ps`, `${c}.dvi`], { cwd: work, env });
        if (r.status === 0) inputs.set(c, new Uint8Array(fs.readFileSync(path.join(work, `${c}.ps`))));
      }
    }
    fresh = await WasmGhostscript.create(resources.ghostscriptDir!);
    fresh.snapshots = false;
    snap = await WasmGhostscript.create(resources.ghostscriptDir!);
    // as a worker does when it starts
    snap.prepare();
    expect(snap.snapshotBytes).toBeGreaterThan(0);
  }, 120_000);

  afterAll(() => {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  });

  const same = (a: PdfStepResult, b: PdfStepResult, what: string) => {
    expect(a.pdf && b.pdf && Buffer.compare(Buffer.from(a.pdf), Buffer.from(b.pdf)) === 0, `${what}: PDF`).toBe(true);
    expect(b.log, `${what}: messages`).toBe(a.log);
    expect(b.code, `${what}: code`).toBe(a.code);
    expect(b.read ?? [], `${what}: files read`).toEqual(a.read ?? []);
  };

  it('the same as a fresh start, page after page, in either order, with exports between', () => {
    const names = [...inputs.keys()];
    const want = new Map(names.map((n) => [n, fresh.convert(inputs.get(n)!, false, reads)]));
    expect(want.get('reads')!.read).toEqual(['/p/beside.ps']);
    expect(want.get('error')!.code).toBeLessThan(0);
    expect(want.get('error')!.pdf).not.toBeNull();
    for (const order of [names, [...names].reverse()]) {
      for (const n of order) {
        same(want.get(n)!, snap.convert(inputs.get(n)!, false, reads), n);
        // the export starts afresh, between pages
        if (n === 'text') expect(snap.convert(inputs.get(n)!, true, reads).pdf).not.toBeNull();
      }
    }
    expect(snap.snapshotBytes).toBeGreaterThan(0);
    expect(snap.memoryBytes).toBeGreaterThan(100_000_000);
  });

  it('the export and a page without reads still start afresh, and give what they gave', async () => {
    const ps = inputs.get('text')!;
    const a = fresh.convert(ps, false);
    const b = snap.convert(ps, false);
    expect(Buffer.compare(Buffer.from(a.pdf!), Buffer.from(b.pdf!))).toBe(0);
    // and a page from the snapshot after them is unchanged
    same(fresh.convert(ps, false, reads), snap.convert(ps, false, reads), 'text after a fresh start');
    // a snapshot taken by the first page rather than ahead, with a fresh start before it
    const late = await WasmGhostscript.create(resources.ghostscriptDir!);
    expect(late.snapshotBytes).toBe(0);
    for (const n of ['03-pstricks', 'cmyk', 'text']) {
      if (inputs.has(n)) same(fresh.convert(inputs.get(n)!, false, reads), late.convert(inputs.get(n)!, false, reads), `${n}, snapshot taken by the page`);
    }
  });
});
