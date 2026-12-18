/**
 * The dvips route's export against mp-tikz-wasm's own API: the same DVI through TeXforge's
 * converter code (core's dvips/run.ts, on mp-tikz-wasm's built-in tree, as the bundles hold it)
 * and through mp-tikz-wasm's `dvips()` and `ps2pdf({ plain: true })`, with the clock fixed for both
 * (plain ps2pdf dates the PDF and makes its /ID from the clock): the same PostScript apart from
 * dvips's command line, and the same PDF bytes.
 *
 * Runs in this thread, so that one fixed clock reaches both (the worker only carries the same
 * call). Needs MPTIKZ_DIR's dist/index.js with `ps2pdf()` and its Ghostscript with pdfwrite,
 * dvips.wasm, the built-in tree (build/texmf), and TeX Live's `latex`; skipped without them.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as texdist from '@texforge/texdist';
import { openDistribution } from '../../src/host/distribution.ts';
import { developmentResources } from '../../src/host/resources.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';
import { diskView, DVIPS_EPOCH, dvipsUnavailable, WasmGhostscript } from '../../src/dvips/index.ts';
import { runDvipsJob } from '../../src/dvips/run.ts';

const DOCS = path.join(import.meta.dirname, 'docs');
const resources = developmentResources();
const mptikz = resources.toolDir ? path.dirname(resources.toolDir) : null;
const index = mptikz ? path.join(mptikz, 'dist', 'index.js') : null;
const ready =
  !dvipsUnavailable(resources) &&
  !!resources.builtinTree &&
  !!index &&
  fs.existsSync(index) &&
  /\bps2pdf\b/.test(fs.readFileSync(index, 'utf8') + (fs.existsSync(path.join(mptikz!, 'dist', 'core.js')) ? fs.readFileSync(path.join(mptikz!, 'dist', 'core.js'), 'utf8') : '')) &&
  spawnSync('latex', ['--version']).status === 0;
const CLOCK = 1_765_000_000_000;
const CASES = ['02-eps', '03-pstricks', '07-hyperref'];

describe.skipIf(!ready)("the export is mp-tikz-wasm's dvips() and ps2pdf({ plain: true })", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-dvips-mp-'));
  afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

  it.each(CASES)('%s', async (c) => {
    for (const f of fs.readdirSync(DOCS)) fs.copyFileSync(path.join(DOCS, f), path.join(work, f));
    for (let pass = 0; pass < 2; pass++) spawnSync('latex', ['-interaction=nonstopmode', `${c}.tex`], { cwd: work, env: { ...process.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' } });
    const dvi = new Uint8Array(fs.readFileSync(path.join(work, `${c}.dvi`)));

    const mp = (await import(pathToFileURL(index!).href)) as {
      MetaPost: { create(o: Record<string, unknown>): Promise<any> };
      DEFAULT_BUNDLES: string[];
    };
    const d = await openDistribution({ resources, engine: 'pdftex', prefer: 'builtin' });
    const files = diskView(new NodeDisk(work), d.tree.disks);
    const tools = new texdist.WasmTools(resources.toolDir!, { env: { ...d.tree.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' }, poolSize: 1 });
    await tools.prepare('dvips');
    const gs = await WasmGhostscript.create(resources.ghostscriptDir!);
    const m = await mp.MetaPost.create({ bundles: [...mp.DEFAULT_BUNDLES, 'ghostscript'] });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(CLOCK);
    try {
      const theirs = await m.dvips({ dvi, jobName: c, files: { 'square.eps': new Uint8Array(fs.readFileSync(path.join(DOCS, 'square.eps'))) } });
      expect(theirs.ps, theirs.log).toBeTruthy();
      const theirPdf = await m.ps2pdf({ ps: theirs.ps, plain: true });
      expect(theirPdf.pdf, theirPdf.log).toBeTruthy();

      const ours = runDvipsJob({ kind: 'document', dvi, jobName: c }, tools, files, gs);
      expect(ours.status, ours.diagnostics.map((x) => x.message).join('; ')).not.toBe('error');
      const strip = (b: Uint8Array) => new TextDecoder('latin1').decode(b).replace(/^%DVIPSCommandLine:.*$/m, '');
      // the PostScript, from the run's own outputs: dvips's, by the same arguments
      const ourPs = await tools.run('dvips', { args: ['-o', `${c}.ps`, `${c}.dvi`], world: files, inputs: new Map([[`${c}.dvi`, dvi]]) });
      const ps = [...(ourPs?.outputs ?? new Map()).entries()].find(([p]) => p.endsWith(`/${c}.ps`))?.[1] ?? null;
      expect(strip(ps!)).toBe(strip(theirs.ps));
      expect(Buffer.from(ours.pdf!).equals(Buffer.from(theirPdf.pdf)), `${c}: the PDF bytes`).toBe(true);
    } finally {
      clock.mockRestore();
      m.destroy?.();
    }
  }, 120_000);
});
