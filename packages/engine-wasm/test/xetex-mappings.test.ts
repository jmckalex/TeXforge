/**
 * Shared read-only mappings of tree files (tffs.ts mmap): FreeType maps a font file again for every
 * face and size XeTeX loads; each tree file is copied into the instance once and shared, and the
 * list of copies is host state. A run is the same as the stock engine's; a checkpoint taken after
 * some fonts were mapped, restored into the same instance after more were, and into a fresh one,
 * finishes the run with the same bytes.
 */
import { describe, expect, test } from 'vitest';
import { checkpoint, digest, restore, runToEnd } from './helpers.ts';
import { haveXeEngine, haveXeReference, newXeEngine, newXeFs, runStockXe, xeArgs } from './xetex-helpers.ts';

const DOC = [
  '\\documentclass{article}',
  '\\usepackage{fontspec}',
  '\\begin{document}',
  'Latin Modern, upright. {\\Large larger} {\\small smaller} {\\footnotesize smaller still}',
  '\\newpage',
  '{\\bfseries Bold} {\\itshape italic} {\\bfseries\\itshape both} {\\Huge huge} {\\tiny tiny}',
  '\\newpage',
  'And again: {\\Large\\bfseries large bold} {\\scriptsize small} {\\sffamily sans} {\\ttfamily mono}',
  '\\end{document}',
  '',
].join('\n');

describe.skipIf(!haveXeEngine || !haveXeReference)('tfxetex: shared read-only mappings', () => {
  test('one copy per tree file, as the stock engine typesets; a checkpoint restores its own list', async () => {
    const files = { 'doc.tex': DOC };
    const ref = await runStockXe(files);

    const dfs = newXeFs(files);
    const e = await newXeEngine(dfs);
    e.boot(xeArgs());
    // run to the second page's line (fonts of the first page mapped), checkpoint there
    e.ctl.watch = 1;
    for (;;) {
      const r = e.run(1 << 20);
      e.ctl.event = 0;
      if (r === 'end') throw new Error('no boundary from line 5');
      if (e.ctl.reason === 'line' && dfs.pathOf(e.ctl.lineHandle) === '/p/doc.tex' && e.ctl.lineNumber >= 5) break;
    }
    const cp = checkpoint(e, dfs);
    const early = cp.host.mappings ?? [];
    e.ctl.watch = 0;
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(digest(dfs.contents('/p'))).toEqual(digest(ref.outputs));
    const late = e.hostState().mappings ?? [];
    // each file once, a tree file, mapped now (fontconfig's scan maps and unmaps each font and
    // keeps none); a copy in use when the checkpoint was taken
    expect(new Set(late.map((m) => m.path)).size).toBe(late.length);
    expect(late.every((m) => m.path.startsWith('/t/') && m.refs > 0)).toBe(true);
    expect(early.length).toBeGreaterThan(0);
    expect(early.length).toBeLessThan(20);

    // the same instance, back at the checkpoint: its list as it was, the same bytes at the end
    restore(e, dfs, cp);
    expect(e.hostState().mappings).toEqual(early);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(digest(dfs.contents('/p'))).toEqual(digest(ref.outputs));

    // a fresh instance given the checkpoint
    const dfs2 = newXeFs(files);
    const e2 = await newXeEngine(dfs2);
    e2.boot(xeArgs());
    restore(e2, dfs2, { ...cp, fs: dfs2.mark() });
    expect(e2.hostState().mappings).toEqual(early);
  });
});
