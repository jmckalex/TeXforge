/**
 * The tree service: the generated texmf.cnf, kpathsea lookups over the engine namespace, the
 * built-in and per-user trees, and doctor.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { vfs } from '@texforge/core';
import { doctor, formatDoctor } from '../src/doctor.ts';
import { formatByName, Kpse } from '../src/kpse.ts';
import { builtinTreeDir } from '../src/mptikz.ts';
import { kpsewhich } from '../src/shell/kpsewhich.ts';
import { fontCacheEnv } from '../src/font-caches.ts';
import { openTrees } from '../src/trees.ts';
import type { TreeSet } from '../src/trees.ts';
import { readUserTreeState, userTreeFingerprint, writeUserTreeState } from '../src/usertree.ts';
import { texliveBin } from './support/fixtures.ts';

const haveTL = texliveBin() !== null;
const builtin = builtinTreeDir();
const tmp = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'texforge-dist-trees-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function kpseOver(trees: TreeSet, project: Record<string, string> = {}, progname = 'pdflatex'): Kpse {
  const v = new vfs.Vfs({ project: new vfs.MemoryDisk(project), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });
  return new Kpse(v.view(), trees.engineCnf(progname));
}

describe.runIf(haveTL)('with the TeX Live', () => {
  const trees = haveTL ? openTrees({ userTree: null }) : (null as never);

  it('generates the engines\' texmf.cnf: trees as /t/<n>, TeXforge settings first', () => {
    const c = trees.texmfCnf;
    expect(c).toMatch(/^TEXMFCNF = \/t\/0\/web2c$/m);
    // TeX Live's font caches (font-caches.ts) through the environment: texmf.cnf, and with it every
    // format, stays as it was.
    expect(trees.env).toEqual({ TEXMFCNF: '/t/0/web2c', ...fontCacheEnv(trees.fontCaches) });
    for (const d of [...trees.fontCaches.pk, ...trees.fontCaches.tfm]) expect(c).not.toContain(d);
    const cnf = trees.engineCnf('pdflatex');
    expect(cnf.path('TEXMF').map((e) => e.spec)).toEqual(['!!/t/1', '!!/t/2', '!!/t/3', '!!/t/4']);
    expect(cnf.value('openout_any')).toBe('p');
    expect(cnf.value('shell_escape')).toBe('p');
    // A long log line limit for the engines only: BibTeX wraps its .bbl at max_print_line.
    expect(cnf.value('max_print_line')).toBe('10000');
    expect(trees.engineCnf('xelatex').value('max_print_line')).toBe('10000');
    expect(trees.engineCnf('bibtex').value('max_print_line')).toBe('79');
    // Never the user's native caches, never mktex.
    expect(cnf.value('TEXMFVAR')).toBe('/v/texmf-var');
    expect(cnf.value('TEXMFCONFIG')).not.toMatch(/\.texlive20\d\d/);
    expect(cnf.value('MKTEXTFM')).toBe('0');
    // No case-insensitive fallback: it would list the project folder after every miss, and any
    // new generated file would invalidate those listings (docs/05 §4).
    expect(cnf.value('texmf_casefold_search')).toBe('0');
    // Off and full change only /t/0.
    const off = trees.withSettings({ shellEscape: 'off' });
    expect(off.engineCnf().value('shell_escape')).toBe('f');
    expect(off.fingerprints.slice(1)).toEqual(trees.fingerprints.slice(1));
    expect(off.fingerprints[0]).not.toBe(trees.fingerprints[0]);
  });

  it('finds files as kpsewhich does, the project first', () => {
    const k = kpseOver(trees, { 'mine.sty': 'x', 'refs.bib': '' });
    const dist = trees.trees.find((t) => t.role === 'dist')!.enginePath;
    const sysvar = trees.trees.find((t) => t.role === 'sysvar')!.enginePath;
    expect(k.find('siunitx.sty')).toEqual([`${dist}/tex/latex/siunitx/siunitx.sty`]);
    expect(k.find('tikz.sty')).toEqual([`${dist}/tex/latex/pgf/frontendlayer/tikz.sty`]);
    expect(k.find('cmr10.tfm')).toEqual([`${dist}/fonts/tfm/public/cm/cmr10.tfm`]);
    expect(k.find('cmr10', formatByName('tfm'))).toEqual([`${dist}/fonts/tfm/public/cm/cmr10.tfm`]);
    expect(k.find('plainnat.bst')).toEqual([`${dist}/bibtex/bst/natbib/plainnat.bst`]);
    expect(k.find('pdftex.map')).toEqual([`${sysvar}/fonts/map/pdftex/updmap/pdftex.map`]);
    expect(k.find('mine.sty')).toEqual(['/p/mine.sty']);
    expect(k.find('refs.bib')).toEqual(['/p/refs.bib']);
    expect(k.find('no-such-file-4711.sty')).toEqual([]);
  });

  it('kpsewhich -var-value / -show-path from the generated configuration', () => {
    const v = new vfs.Vfs({ project: new vfs.MemoryDisk({}), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });
    const cnf = trees.engineCnf();
    expect(kpsewhich(['-var-value=TEXMFCNF'], v.view(), cnf).stdout).toBe('/t/0/web2c\n');
    expect(kpsewhich(['--var-value', 'openout_any'], v.view(), cnf).stdout).toBe('p\n');
    expect(kpsewhich(['-progname=pdflatex', '-show-path=tex'], v.view(), cnf).stdout).toMatch(/^\.:.*\/t\/4\/tex\/latex/);
    expect(kpsewhich(['-format=bst', 'plainnat'], v.view(), cnf).stdout).toMatch(/plainnat\.bst\n$/);
    expect(kpsewhich(['-mktex=tfm'], v.view(), cnf).status).toBe(1);
  });

  it('doctor reports the trees, engines and tools', async () => {
    const r = await doctor({ trees, versions: false });
    expect(r.texlive?.root).toBe(trees.texlive!.root);
    expect(r.trees.map((t) => t.engine)).toEqual(trees.trees.map((t) => t.enginePath));
    expect(r.engines.find((e) => e.name === 'pdflatex')!.path).toMatch(/pdflatex$/);
    expect(r.tools.find((e) => e.name === 'biber')!.path).toMatch(/biber$/);
    expect(r.shellEscapeCommands).toContain('bibtex');
    expect(formatDoctor(r)).toContain('Trees (engine path, role, fingerprint):');
  });
});

describe.runIf(builtin !== null)('the built-in tree (mp-tikz-wasm)', () => {
  it('is used without a TeX Live, read-only, with the bundled TeX Live configuration', () => {
    const trees = openTrees({ prefer: 'builtin', userTree: null });
    expect(trees.kind).toBe('builtin');
    expect(trees.trees.map((t) => t.role)).toEqual(['config', 'builtin']);
    expect(trees.trees[1]!.hostPath).toBe(builtin);
    const k = kpseOver(trees);
    expect(k.find('article.cls')).toEqual(['/t/1/tex/latex/base/article.cls']);
    expect(k.find('tikz.sty')).toEqual(['/t/1/tex/latex/pgf/frontendlayer/tikz.sty']);
    expect(trees.shellEscapeCommands).toContain('makeindex');
    expect(openTrees({ prefer: 'builtin', userTree: null }).fingerprint).toBe(trees.fingerprint);
  });
});

describe('the per-user tree', () => {
  it('is created with an identity, comes first, and its fingerprint follows its generation', () => {
    const dir = nodePath.join(tmp, 'user');
    const trees = openTrees({ userTree: dir, prefer: 'builtin', builtinTree: builtin });
    const state = readUserTreeState(dir)!;
    expect(state.generation).toBe(0);
    expect(trees.trees[1]!.role).toBe('user');
    expect(trees.trees[1]!.fingerprint).toBe(userTreeFingerprint(state));
    expect(fs.readFileSync(nodePath.join(dir, 'ls-R'), 'utf8')).toMatch(/^% ls-R -- filename database for kpathsea; do not change this line\./);
    writeUserTreeState(dir, { ...state, generation: 1 });
    const again = trees.reopened();
    expect(again.trees[1]!.fingerprint).toBe(`user:${state.id}:1`);
    expect(again.fingerprint).not.toBe(trees.fingerprint);
    // A re-created tree never repeats an old fingerprint.
    fs.rmSync(dir, { recursive: true });
    const fresh = openTrees({ userTree: dir, prefer: 'builtin', builtinTree: builtin });
    expect(fresh.trees[1]!.fingerprint).not.toBe(trees.trees[1]!.fingerprint);
  });
});
