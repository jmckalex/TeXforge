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
import { installationRoots, openTrees } from '../src/trees.ts';
import { describeInstallation } from '../src/discover.ts';
import { nodeHost } from '../src/platform.ts';
import { Cnf } from '../src/cnf.ts';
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

describe("Debian's layout: a tree's files linked into the system's var tree", () => {
  // Debian and Ubuntu link a tree's ls-R and language.dat into TEXMFSYSVAR (/var/lib/texmf), outside
  // TEXMFROOT. Made here with real files and links in a temporary folder, as Ubuntu 24.04 has them.
  const deb = nodePath.join(tmp, 'deb');
  const at = (...p: string[]) => nodePath.join(deb, ...p);
  const lsR = (entries: Record<string, string[]>) =>
    '% ls-R -- filename database for kpathsea; do not change this line.\n' +
    Object.entries(entries).map(([dir, names]) => `${dir}:\n${names.join('\n')}\n`).join('\n');
  const write = (file: string, text: string) => {
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const link = (file: string, target: string) => {
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    fs.symlinkSync(target, file);
  };
  const root = at('usr', 'share', 'texlive');
  write(nodePath.join(root, 'texmf-dist', 'web2c', 'texmf.cnf'), [
    'TEXMFROOT = $SELFAUTOPARENT',
    'TEXMFDIST = $TEXMFROOT/texmf-dist',
    'TEXMFMAIN = $TEXMFDIST',
    `TEXMFDEBIAN = ${at('usr', 'share', 'texmf')}`,
    `TEXMFLOCAL = ${at('usr', 'local', 'share', 'texmf')}`,
    `TEXMFSYSVAR = ${at('var', 'lib', 'texmf')}`,
    `TEXMFSYSCONFIG = ${at('etc', 'texmf')}`,
    `TEXMFHOME = ${at('home', 'texmf')}`,
    `TEXMFVAR = ${at('home', '.texlive2023', 'texmf-var')}`,
    `TEXMFCONFIG = ${at('home', '.texlive2023', 'texmf-config')}`,
    'TEXMF = {$TEXMFCONFIG,$TEXMFVAR,$TEXMFHOME,!!$TEXMFLOCAL,$TEXMFSYSCONFIG,!!$TEXMFSYSVAR,!!$TEXMFDEBIAN,!!$TEXMFDIST}',
    'TEXINPUTS = .;$TEXMF/tex/{latex,generic,}//',
    '',
  ].join('\n'));
  fs.mkdirSync(nodePath.join(root, 'bin', 'aarch64-linux'), { recursive: true });
  // the real files: the distribution's own in its tree, the generated ones in the var tree
  write(nodePath.join(root, 'texmf-dist', 'tex', 'latex', 'base', 'latex.ltx'), '% latex.ltx\n');
  write(at('var', 'lib', 'texmf', 'ls-R-TEXLIVEDIST'), lsR({
    './': ['ls-R', 'tex', 'web2c'],
    './tex': ['generic', 'latex'],
    './tex/generic': ['config'],
    './tex/generic/config': ['language.dat'],
    './tex/latex': ['base'],
    './tex/latex/base': ['elsewhere.tex', 'home.tex', 'latex.ltx'],
  }));
  write(at('var', 'lib', 'texmf', 'tex', 'generic', 'config', 'language.dat'), 'english hyphen.tex\n');
  write(at('var', 'lib', 'texmf', 'ls-R'), lsR({ './': ['ls-R', 'tex'] }));
  for (const d of [at('etc', 'texmf'), at('usr', 'share', 'texmf'), at('usr', 'local', 'share', 'texmf'), at('home', 'texmf')]) fs.mkdirSync(d, { recursive: true });
  write(at('elsewhere', 'secret.tex'), 'not a tree file\n');
  write(at('home', 'texmf', 'mine.tex'), "the user's tree\n");
  // the links, as Debian makes them; two more that must stay refused
  link(nodePath.join(root, 'texmf-dist', 'ls-R'), at('var', 'lib', 'texmf', 'ls-R-TEXLIVEDIST'));
  link(nodePath.join(root, 'texmf-dist', 'tex', 'generic', 'config', 'language.dat'), at('var', 'lib', 'texmf', 'tex', 'generic', 'config', 'language.dat'));
  link(nodePath.join(root, 'texmf-dist', 'tex', 'latex', 'base', 'elsewhere.tex'), at('elsewhere', 'secret.tex'));
  link(nodePath.join(root, 'texmf-dist', 'tex', 'latex', 'base', 'home.tex'), at('home', 'texmf', 'mine.tex'));

  const host = nodeHost({ env: {}, allowRun: false });
  const texlive = describeInstallation(host, nodePath.join(root, 'bin', 'aarch64-linux'), 'settings')!;
  const trees = openTrees({ host, userTree: null, discovery: { kind: 'texlive', texlive, searched: [] } });

  it("allows the installation's own trees, as its texmf.cnf names them, and nothing of the user's", () => {
    expect(texlive.root).toBe(root);
    const roots = installationRoots(host, texlive);
    for (const p of [root, nodePath.join(root, 'texmf-dist'), at('var', 'lib', 'texmf'), at('etc', 'texmf'), at('usr', 'share', 'texmf'), at('usr', 'local', 'share', 'texmf')]) expect(roots).toContain(p);
    for (const p of roots) expect(p.startsWith(at('home')) || p.startsWith(at('elsewhere'))).toBe(false);
  });

  it("reads the tree's ls-R and language.dat through their links, and finds latex.ltx", () => {
    const dist = trees.trees.find((t) => t.role === 'dist')!;
    expect(dist.hasLsR).toBe(true);
    expect(new TextDecoder().decode(dist.source.read('ls-R')!)).toContain('latex.ltx');
    expect(new TextDecoder().decode(dist.source.read('tex/generic/config/language.dat')!)).toBe('english hyphen.tex\n');
    expect(kpseOver(trees).find('latex.ltx')).toEqual([`${dist.enginePath}/tex/latex/base/latex.ltx`]);
  });

  it('still refuses a link out of the installation, into the user\'s tree or anywhere else', () => {
    const dist = trees.trees.find((t) => t.role === 'dist')!;
    expect(dist.source.read('tex/latex/base/elsewhere.tex')).toBeNull();
    expect(dist.source.read('tex/latex/base/home.tex')).toBeNull();
    expect(kpseOver(trees).find('elsewhere.tex')).toEqual([]);
  });

  it('never allows a folder near the top, whatever texmf.cnf says', () => {
    const shallow = { ...texlive, cnf: new Cnf().add('TEXMFSYSVAR = /var\nTEXMFSYSCONFIG = /\nTEXMFLOCAL = /usr\n'), trees: [] };
    expect(installationRoots(host, shallow)).toEqual([root]);
  });
});
