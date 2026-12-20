/**
 * The quick fixes' package index (main/assist/package-index.ts): which installed packages define
 * a name, from the curated table and from the trees' `.sty` files; cached in the data folder
 * under the trees' identity; never a package that is not installed.
 */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PackageIndex, definitionsOf, validQueries } from '../src/main/assist/package-index.ts';
import { defaultTrees } from '../src/main/engine-scan.ts';

const made: string[] = [];
afterEach(async () => {
  for (const d of made.splice(0)) await rm(d, { recursive: true, force: true });
});

async function tmp(): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tf-pkgindex-'));
  made.push(d);
  return d;
}

/** A tree with an `ls-R` listing `files` (tree-relative path → text). */
async function tree(files: Record<string, string>, lsR = true): Promise<string> {
  const root = await tmp();
  const dirs = new Map<string, string[]>();
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, text);
    const d = path.posix.dirname(rel);
    dirs.set(d, [...(dirs.get(d) ?? []), path.posix.basename(rel)]);
  }
  if (lsR) await writeFile(path.join(root, 'ls-R'), `% ls-R\n${[...dirs].map(([d, names]) => `./${d}:\n${names.join('\n')}\n`).join('\n')}`);
  return root;
}

describe('definitionsOf', () => {
  it('takes the top-level definitions of commands and environments', () => {
    const sty = String.raw`
\NeedsTeXFormat{LaTeX2e}
\newcommand{\alphaone}{a}
\newcommand*\alphatwo[1]{#1}
\DeclareRobustCommand{\alphathree}{c}
\def\alphafour{d}
\NewDocumentCommand \alphafive { m } {#1}
\DeclareMathOperator{\Alphasix}{six}
\let\alphaseven\alphaone
\newenvironment{alphaenv}{}{}
\newenvironment*{alphastar*}{}{}
\def\oldenv{}\def\endoldenv{}
`;
    const d = definitionsOf(sty);
    expect(d.commands.sort()).toEqual(['Alphasix', 'alphafive', 'alphafour', 'alphaone', 'alphaseven', 'alphathree', 'alphatwo', 'endoldenv', 'oldenv']);
    expect(d.environments.sort()).toEqual(['alphaenv', 'alphastar*', 'oldenv']);
  });

  it('passes over definitions inside groups, comments, inner names and undefining', () => {
    const sty = String.raw`
\AtBeginDocument{\newcommand{\inside}{x}}
\def\outer{\def\innerdef{y}}
% \newcommand{\commented}{z}
\newcommand{\with@at}{w}
\cs_new:Npn \expl_name:n #1 {#1}
\let\gone\relax
\let\gone\undefined
\renewcommand{\section}{s}
\def\brace{\{}\def\afterbrace{q}
`;
    expect(definitionsOf(sty).commands.sort()).toEqual(['afterbrace', 'brace', 'outer']);
  });
});

describe('PackageIndex', () => {
  const pkgs = {
    'tex/latex/foo/foo.sty': '\\newcommand{\\foothing}{x}\n\\newcommand{\\shared}{x}\n\\newenvironment{fooenv}{}{}\n',
    'tex/latex/bar/bar.sty': '\\newcommand{\\shared}{y}\n\\def\\bar{z}\n',
    'tex/latex/shared/shared.sty': '\\newcommand{\\shared}{y}\n',
    'tex/latex/graphics/graphicx.sty': '\\def\\Gin@x{}\n',
    'tex/plain/notlatex/plainonly.sty': '\\def\\plainthing{}\n',
    'doc/latex/foo/sample.sty': '\\def\\docthing{}\n',
  };

  it('answers the curated table at once, with installed packages only', async () => {
    const root = await tree(pkgs);
    const index = new PackageIndex({ trees: () => [{ path: root, hasLsR: true }] });
    // graphicx is installed in this tree, url and hyperref are not
    expect(await index.definers([{ name: 'includegraphics', kind: 'command' }, { name: 'url', kind: 'command' }])).toEqual({
      'command:includegraphics': ['graphicx'],
      'command:url': [],
    });
  });

  it('finds the rest in the tree\'s .sty files, under tex/latex and tex/generic only, ranked', async () => {
    const root = await tree(pkgs);
    const index = new PackageIndex({ trees: () => [{ path: root, hasLsR: true }] });
    const got = await index.definers([
      { name: 'foothing', kind: 'command' },
      { name: 'shared', kind: 'command' },
      { name: 'fooenv', kind: 'environment' },
      { name: 'plainthing', kind: 'command' },
      { name: 'docthing', kind: 'command' },
      { name: 'nothing', kind: 'command' },
    ]);
    expect(got).toEqual({
      'command:foothing': ['foo'],
      'command:shared': ['shared', 'bar', 'foo'],
      'environment:fooenv': ['foo'],
      'command:plainthing': [],
      'command:docthing': [],
      'command:nothing': [],
    });
  });

  it('takes a package from the first tree that has it, and walks a tree without ls-R', async () => {
    const user = await tree({ 'tex/latex/foo/foo.sty': '\\newcommand{\\userfoo}{x}\n' }, false);
    const dist = await tree(pkgs);
    const index = new PackageIndex({ trees: () => [{ path: user, hasLsR: false }, { path: dist, hasLsR: true }] });
    expect(await index.definers([{ name: 'userfoo', kind: 'command' }, { name: 'foothing', kind: 'command' }])).toEqual({
      'command:userfoo': ['foo'],
      'command:foothing': [],
    });
  });

  it('keeps the index in the data folder under the trees\' identity, and makes it again when that changes', async () => {
    const root = await tree(pkgs);
    const data = await tmp();
    const trees = () => [{ path: root, hasLsR: true }];
    const first = new PackageIndex({ trees, dataDir: data });
    expect((await first.definers([{ name: 'foothing', kind: 'command' }]))['command:foothing']).toEqual(['foo']);
    expect(first.lastBuild?.files).toBe(4);
    const cache = path.join(data, 'package-index-v1.json');
    expect(existsSync(cache)).toBe(true);
    expect(JSON.parse(await readFile(cache, 'utf8')).names['command:foothing']).toEqual(['foo']);

    const second = new PackageIndex({ trees, dataDir: data });
    expect((await second.definers([{ name: 'foothing', kind: 'command' }]))['command:foothing']).toEqual(['foo']);
    expect(second.lastBuild).toBeNull();

    // a package installed: ls-R changes, and the index is made again
    await mkdir(path.join(root, 'tex/latex/baz'), { recursive: true });
    await writeFile(path.join(root, 'tex/latex/baz/baz.sty'), '\\newcommand{\\bazthing}{x}\n');
    const lsr = path.join(root, 'ls-R');
    await writeFile(lsr, `${await readFile(lsr, 'utf8')}\n./tex/latex/baz:\nbaz.sty\n`);
    const later = new Date(Date.now() + 5000);
    await utimes(lsr, later, later);
    const third = new PackageIndex({ trees, dataDir: data });
    expect((await third.definers([{ name: 'bazthing', kind: 'command' }]))['command:bazthing']).toEqual(['baz']);
    expect(third.lastBuild?.files).toBe(5);
  });

  it('looks at the trees again after a while, in a running index', async () => {
    const root = await tree(pkgs);
    let now = 0;
    const index = new PackageIndex({ trees: () => [{ path: root, hasLsR: true }], recheckMs: 1000, now: () => now });
    expect((await index.definers([{ name: 'bazthing', kind: 'command' }]))['command:bazthing']).toEqual([]);
    await mkdir(path.join(root, 'tex/latex/baz'), { recursive: true });
    await writeFile(path.join(root, 'tex/latex/baz/baz.sty'), '\\newcommand{\\bazthing}{x}\n');
    const lsr = path.join(root, 'ls-R');
    await writeFile(lsr, `${await readFile(lsr, 'utf8')}\n./tex/latex/baz:\nbaz.sty\n`);
    const later = new Date(Date.now() + 5000);
    await utimes(lsr, later, later);
    expect((await index.definers([{ name: 'bazthing', kind: 'command' }]))['command:bazthing']).toEqual([]);
    now = 2000;
    expect((await index.definers([{ name: 'bazthing', kind: 'command' }]))['command:bazthing']).toEqual(['baz']);
  });

  it('takes only well-formed questions from the window', () => {
    expect(validQueries([{ name: 'foo', kind: 'command' }, { name: 'align*', kind: 'environment' }, { name: 'a b', kind: 'command' }, { name: 'x', kind: 'other' }, 'str', null])).toEqual([
      { name: 'foo', kind: 'command' },
      { name: 'align*', kind: 'environment' },
    ]);
    expect(validQueries('nope')).toEqual([]);
  });
});

const TEXLIVE = defaultTrees(undefined).some((t) => t.path.includes('texmf-dist'));

describe.skipIf(!TEXLIVE)('against TeX Live', () => {
  it('indexes the installed tree and answers common and uncommon names', { timeout: 300_000 }, async () => {
    const data = await tmp();
    const index = new PackageIndex({ dataDir: data });
    const t0 = Date.now();
    const got = await index.definers([
      { name: 'includegraphics', kind: 'command' },
      { name: 'lipsum', kind: 'command' },
      { name: 'cftsecleader', kind: 'command' },
      { name: 'DeclareSIUnit', kind: 'command' },
      { name: 'multicols', kind: 'environment' },
      { name: 'textbf', kind: 'command' },
    ]);
    const ms = Date.now() - t0;
    const installed = await index.installed();
    const cacheText = await readFile(path.join(data, 'package-index-v1.json'), 'utf8');
    const keys = Object.keys(JSON.parse(cacheText).names as object);
    const envs = keys.filter((k) => k.startsWith('environment:')).length;
    // eslint-disable-next-line no-console
    console.log(`package index: ${installed.size} packages, ${keys.length - envs} commands and ${envs} environments, built in ${ms} ms (${index.lastBuild?.files} files), cache ${(cacheText.length / 1e6).toFixed(1)} MB`);
    expect(got['command:includegraphics']).toEqual(['graphicx']);
    expect(got['command:lipsum']?.[0]).toBe('lipsum');
    expect(got['command:cftsecleader']).toContain('tocloft');
    expect(got['command:DeclareSIUnit']?.[0]).toBe('siunitx');
    expect(got['environment:multicols']?.[0]).toBe('multicol');
    const again = new PackageIndex({ dataDir: data });
    const t1 = Date.now();
    await again.definers([{ name: 'cftsecleader', kind: 'command' }]);
    // eslint-disable-next-line no-console
    console.log(`from the cache: ${Date.now() - t1} ms`);
    expect(again.lastBuild).toBeNull();
  });
});
