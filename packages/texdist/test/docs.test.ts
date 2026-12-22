/**
 * Package documentation (src/docs.ts): texdoc's lookup in simple form, over made-up installations
 * in memory: a TeX Live root with a tlpdb fragment, an ls-R and a texdoc.cnf; a tree without a
 * database or an ls-R (walked); a MiKTeX root with its package manifests; none at all.
 */
import { describe, expect, it } from 'vitest';

import { docKind, docSource, PackageDocs, parseAliases, texLiveRootSource, type DocLookup } from '../src/docs.ts';
import { fakeHost } from '../src/platform.ts';

const ROOT = '/opt/texlive/2099';
const DIST = `${ROOT}/texmf-dist`;

/** The tlpdb fragment: four packages, in the installation's form (`texmf-dist/` paths). */
function tlpdb(options: { noDocs?: boolean } = {}): string {
  return [
    'name 00texlive.installation',
    'category TLCore',
    `depend opt_install_docfiles:${options.noDocs ? 0 : 1}`,
    '',
    'name fakepkg',
    'category Package',
    'revision 1',
    'docfiles size=12',
    ' texmf-dist/doc/latex/fakepkg/README.md details="Readme"',
    ' texmf-dist/doc/latex/fakepkg/fakepkg-code.pdf',
    ' texmf-dist/doc/latex/fakepkg/fakepkg-manual.pdf',
    ' texmf-dist/doc/latex/fakepkg/fakepkg-doc.pdf',
    ' texmf-dist/doc/latex/fakepkg/fakepkg.pdf details="Package documentation" language="en"',
    ' texmf-dist/doc/latex/fakepkg/fakepkg.tex',
    ' texmf-dist/doc/latex/fakepkg/src/fakepkg-impl.pdf',
    ' texmf-dist/doc/latex/fakepkg/LICENSE.pdf',
    'runfiles size=1',
    ' texmf-dist/tex/latex/fakepkg/fakepkg.sty',
    '',
    'name fakefonts',
    'category Package',
    'docfiles size=4',
    ' texmf-dist/doc/fonts/fakefonts/fakefndoc.pdf details="Users\' guide to the fonts"',
    ' texmf-dist/doc/fonts/fakefonts/fakesym.pdf details="The symbols"',
    ' texmf-dist/doc/fonts/fakefonts/fakefonts-de.pdf details="Anleitung" language="de"',
    'runfiles size=2',
    ' texmf-dist/tex/latex/fakefonts/fakesym.sty',
    ' texmf-dist/tex/latex/fakefonts/fakefonts.sty',
    '',
    'name fakemath',
    'category Package',
    'docfiles size=2',
    ' texmf-dist/doc/latex/fakemath/fakeldoc.pdf details="User guide"',
    ' texmf-dist/doc/latex/fakemath/fakemath.pdf',
    'runfiles size=1',
    ' texmf-dist/tex/latex/fakemath/fakemath.sty',
    '',
    'name gonedocs',
    'category Package',
    'docfiles size=1',
    ' texmf-dist/doc/latex/gonedocs/gonedocs.pdf details="Package documentation"',
    'runfiles size=1',
    ' texmf-dist/tex/latex/gonedocs/gonedocs.sty',
    '',
    'name nodocs',
    'category Package',
    'runfiles size=1',
    ' texmf-dist/tex/latex/nodocs/nodocs.sty',
    '',
  ].join('\n');
}

const DOC_FILES = [
  'doc/latex/fakepkg/README.md',
  'doc/latex/fakepkg/fakepkg-code.pdf',
  'doc/latex/fakepkg/fakepkg-manual.pdf',
  'doc/latex/fakepkg/fakepkg-doc.pdf',
  'doc/latex/fakepkg/fakepkg.pdf',
  'doc/latex/fakepkg/fakepkg.tex',
  'doc/latex/fakepkg/src/fakepkg-impl.pdf',
  'doc/latex/fakepkg/LICENSE.pdf',
  'doc/fonts/fakefonts/fakefndoc.pdf',
  'doc/fonts/fakefonts/fakesym.pdf',
  'doc/fonts/fakefonts/fakefonts-de.pdf',
  'doc/latex/fakemath/fakeldoc.pdf',
  'doc/latex/fakemath/fakemath.pdf',
  // another package's file of the same name: after the package's own
  'doc/latex/otherbook/fakepkg.pdf',
  // only in the listing, in no package of the database
  'doc/latex/loose/loose-doc.pdf',
  'doc/latex/loose/README',
];

/** An ls-R of the doc files as mktexlsr writes it: every directory, its entries (subdirectories too). */
function lsR(files: readonly string[]): string {
  const dirs = new Map<string, Set<string>>();
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 1; i <= parts.length - 1; i++) {
      const dir = parts.slice(0, i).join('/');
      const entry = parts[i]!;
      if (!dirs.has(dir)) dirs.set(dir, new Set());
      dirs.get(dir)!.add(entry);
    }
  }
  let out = '% ls-R -- filename database for kpathsea; do not change this line.\n';
  for (const [d, names] of [...dirs].sort()) out += `\n./${d}:\n${[...names].sort().join('\n')}\n`;
  return out;
}

function texLive(options: { noDocs?: boolean; without?: string[]; lsR?: boolean } = {}) {
  const host = fakeHost('linux');
  const fs = host.fs;
  for (const f of DOC_FILES) if (!options.without?.includes(f)) fs.file(`${DIST}/${f}`, f.endsWith('.pdf') ? '%PDF-1.5\n' : 'text');
  fs.file(`${ROOT}/tlpkg/texlive.tlpdb`, tlpdb(options));
  fs.file(`${DIST}/texdoc/texdoc.cnf`, '# aliases\nalias fakemath = fakeldoc\nalias(4.1) fakeold = fakepkg-code.pdf\nsuffix_list = doc, -doc\n');
  if (options.lsR !== false) fs.file(`${DIST}/ls-R`, lsR(DOC_FILES.filter((f) => !options.without?.includes(f))));
  return { host, docs: new PackageDocs(host, texLiveRootSource(host, ROOT)) };
}

const shown = (r: DocLookup): string[] => (r.status === 'found' ? r.files.map((f) => f.shown) : []);

describe('package documentation: TeX Live', () => {
  it('the package’s own PDF first, then -doc, -manual, the database’s others, the README last; sources, licences and .tex left out', () => {
    const { docs } = texLive();
    const r = docs.lookup('fakepkg');
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.package).toBe('fakepkg');
    expect(shown(r)).toEqual([
      'doc/latex/fakepkg/fakepkg.pdf',
      'doc/latex/otherbook/fakepkg.pdf',
      'doc/latex/fakepkg/fakepkg-doc.pdf',
      'doc/latex/fakepkg/fakepkg-manual.pdf',
      'doc/latex/fakepkg/fakepkg-code.pdf',
      'doc/latex/fakepkg/README.md',
    ]);
    expect(r.files[0]).toMatchObject({ path: `${DIST}/doc/latex/fakepkg/fakepkg.pdf`, name: 'fakepkg.pdf', kind: 'pdf', details: 'Package documentation', language: 'en' });
    expect(r.files.at(-1)!.kind).toBe('text');
    // the name as written in the document, case aside
    expect(shown(docs.lookup('FakePkg'))[0]).toBe('doc/latex/fakepkg/fakepkg.pdf');
  });

  it('a .sty of another package: that package’s files, its own name first (amssymb → amsfonts)', () => {
    const { docs } = texLive();
    const r = docs.lookup('fakesym');
    expect(r.status === 'found' && r.package).toBe('fakefonts');
    expect(shown(r)).toEqual(['doc/fonts/fakefonts/fakesym.pdf', 'doc/fonts/fakefonts/fakefndoc.pdf', 'doc/fonts/fakefonts/fakefonts-de.pdf']);
  });

  it('texdoc.cnf’s aliases come first (amsmath → amsldoc), with their own score when given', () => {
    const { docs } = texLive();
    expect(shown(docs.lookup('fakemath'))).toEqual(['doc/latex/fakemath/fakeldoc.pdf', 'doc/latex/fakemath/fakemath.pdf']);
    // alias(4.1): found, ranked by that score
    const old = docs.lookup('fakeold');
    expect(old.status === 'found' && old.files.map((f) => [f.name, f.score])).toEqual([['fakepkg-code.pdf', 4.1]]);
    expect(parseAliases('alias(5) xy = xyrefer # comment\nalias  a = b/c.pdf\nnot an alias\n')).toEqual(
      new Map([
        ['xy', [{ target: 'xyrefer', score: 5 }]],
        ['a', [{ target: 'b/c.pdf', score: 10.5 }]],
      ]),
    );
  });

  it('a file only in the listing, in no package: found by its name and its folder', () => {
    const { docs } = texLive();
    expect(shown(docs.lookup('loose'))).toEqual(['doc/latex/loose/loose-doc.pdf', 'doc/latex/loose/README']);
  });

  it('missing: listed but not on disk, installed without documentation, a package without any, unknown, not a name', () => {
    expect(texLive().docs.lookup('gonedocs')).toMatchObject({ status: 'missing', reason: 'files-missing', package: 'gonedocs', distribution: 'texlive' });
    expect(texLive().docs.lookup('nodocs')).toMatchObject({ status: 'missing', reason: 'none-in-package', package: 'nodocs' });
    expect(texLive().docs.lookup('nosuchthing')).toMatchObject({ status: 'missing', reason: 'not-known', package: null });
    expect(texLive().docs.lookup('../../etc/passwd')).toMatchObject({ status: 'missing', reason: 'not-known' });
    expect(texLive().docs.lookup('a b')).toMatchObject({ status: 'missing', reason: 'not-known' });
    // --no-doc-install: the database still lists the files; none is there
    const bare = texLive({ noDocs: true, without: DOC_FILES });
    expect(bare.docs.lookup('fakepkg')).toMatchObject({ status: 'missing', reason: 'no-doc-install', package: 'fakepkg' });
  });

  it('completion: the database’s packages with documentation, the listing’s package folders and the aliases', () => {
    const names = texLive().docs.names();
    expect(names).toEqual(expect.arrayContaining(['fakepkg', 'fakefonts', 'fakemath', 'gonedocs', 'loose', 'otherbook', 'fakeold']));
    expect(names).not.toContain('nodocs');
    expect(names).not.toContain('00texlive.installation');
  });

  it('the doc folders are the trees’ doc/ only; the database’s paths outside doc/ are never offered', () => {
    const { host, docs } = texLive();
    expect(docs.docFolders()).toEqual([`${DIST}/doc`]);
    host.fs.file(`${ROOT}/tlpkg/texlive.tlpdb`, 'name escape\ndocfiles size=1\n texmf-dist/tex/latex/escape/escape.pdf\n texmf-dist/doc/../../escape.pdf\n');
    host.fs.file(`${DIST}/tex/latex/escape/escape.pdf`, '%PDF');
    expect(new PackageDocs(host, texLiveRootSource(host, ROOT)).lookup('escape')).toMatchObject({ status: 'missing', reason: 'files-missing' });
  });

  it('without an ls-R the doc folders are walked', () => {
    const { docs } = texLive({ lsR: false });
    expect(shown(docs.lookup('loose'))).toEqual(['doc/latex/loose/loose-doc.pdf', 'doc/latex/loose/README']);
    expect(shown(docs.lookup('fakepkg'))[0]).toBe('doc/latex/fakepkg/fakepkg.pdf');
  });
});

describe('package documentation: other installations', () => {
  it('MiKTeX: the manifests’ doc[] and run[] lines, files found in any root', () => {
    const host = fakeHost('win32');
    const install = 'C:\\Program Files\\MiKTeX';
    const user = 'C:\\Users\\user\\AppData\\Roaming\\MiKTeX';
    host.fs.file(`${install}\\doc\\latex\\fakepkg\\fakepkg.pdf`, '%PDF');
    host.fs.file(`${user}\\doc\\fonts\\fakefonts\\fakesym.pdf`, '%PDF');
    host.fs.file(
      `${install}\\miktex\\config\\package-manifests.ini`,
      ['[fakepkg]', 'doc[]=texmf\\doc\\latex\\fakepkg\\fakepkg.pdf', 'run[]=texmf\\tex\\latex\\fakepkg\\fakepkg.sty', '[fakefonts]', 'doc[]=texmf/doc/fonts/fakefonts/fakesym.pdf', 'run[]=texmf/tex/latex/fakefonts/fakesym.sty', '[uninstalled]', 'doc[]=texmf/doc/latex/uninstalled/uninstalled.pdf', '[_miktex-internal]', 'doc[]=texmf/doc/x.pdf', ''].join('\r\n'),
    );
    const source = docSource(host, {
      kind: 'miktex',
      searched: [],
      miktex: { roots: [{ kind: 'common-install', path: install, fndb: null }, { kind: 'user-data', path: user, fndb: null }], installRoot: install, binDir: null, shared: false, portable: false, foundBy: 'search', startupFiles: [], version: null, packageManifests: `${install}\\miktex\\config\\package-manifests.ini` },
    });
    expect(source.distribution).toBe('miktex');
    const docs = new PackageDocs(host, source);
    const pkg = docs.lookup('fakepkg');
    expect(pkg.status === 'found' && pkg.files[0]!.path).toBe(`${install}\\doc\\latex\\fakepkg\\fakepkg.pdf`);
    const sym = docs.lookup('fakesym');
    expect(sym.status === 'found' && [sym.package, sym.files[0]!.path]).toEqual(['fakefonts', `${user}\\doc\\fonts\\fakefonts\\fakesym.pdf`]);
    expect(docs.lookup('uninstalled')).toMatchObject({ status: 'missing', reason: 'files-missing', distribution: 'miktex' });
    expect(docs.names()).toEqual(['fakefonts', 'fakepkg', 'uninstalled']);
  });

  it('no installation (TeXforge’s own tree only): said so, for every name', () => {
    const host = fakeHost('darwin');
    const docs = new PackageDocs(host, docSource(host, { kind: 'none', searched: [] }));
    expect(docs.lookup('siunitx')).toMatchObject({ status: 'missing', reason: 'builtin', distribution: 'builtin' });
    expect(docs.names()).toEqual([]);
    expect(docs.docFolders()).toEqual([]);
  });

  it('what can be shown: PDFs, READMEs, a text file of the name itself', () => {
    expect(['a/x.pdf', 'a/README', 'a/README.md', 'a/readme.txt', 'a/README-ja.md', 'a/x.txt', 'a/x.html', 'a/README.html', 'a/x.tex'].map((f) => docKind(f, 'x'))).toEqual(['pdf', 'text', 'text', 'text', 'text', 'text', null, null, null]);
  });
});
