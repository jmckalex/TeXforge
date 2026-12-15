/**
 * Packages on demand (docs/10 §4): the file → package index, and the installer end to end
 * against a local fixture server.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { vfs } from '@texforge/core';
import { Kpse } from '../src/kpse.ts';
import { readTar, unsafeArchivePath, xzDecompress } from '../src/packages/archive.ts';
import { PackageIndex } from '../src/packages/index.ts';
import { PackageInstaller, presentIn } from '../src/packages/installer.ts';
import type { PackageConsent, PackageRequest } from '../src/packages/installer.ts';
import { PDFTEX_MAP } from '../src/packages/fontmap.ts';
import { installerFor, loadPackageIndex, onMissing } from '../src/packages/service.ts';
import { parseTlpdb } from '../src/packages/tlpdb.ts';
import { openTrees } from '../src/trees.ts';
import { ensureUserTree, readUserTreeState, userTreeFingerprint } from '../src/usertree.ts';
import { fixtureServer } from './support/server.ts';
import type { FixtureServer } from './support/server.ts';

const FIX = nodePath.join(import.meta.dirname, 'fixtures', 'packages');
const LOCAL_TLPDB = '/usr/local/texlive/2025/tlpkg/texlive.tlpdb';
const archive = (name: string) => new Uint8Array(fs.readFileSync(nodePath.join(FIX, `${name}.tar.xz`)));

/** A tlpdb for the fixture archives, with their real sizes and SHA-512. */
function fixtureTlpdb(extra: Record<string, { checksum?: string; size?: number }> = {}): string {
  const rec = (name: string, revision: number, body: string[], runfiles: string[]) => {
    const a = archive(name);
    const sum = extra[name]?.checksum ?? createHash('sha512').update(a).digest('hex');
    return [`name ${name}`, 'category Package', `revision ${revision}`, ...body, `containersize ${extra[name]?.size ?? a.length}`, `containerchecksum ${sum}`, `runfiles size=${runfiles.length}`, ...runfiles.map((f) => ` texmf-dist/${f}`), ''].join('\n');
  };
  return [
    rec('tfdemo', 101, ['depend tfdemobase', 'depend tfdemo.ARCH', 'depend collection-basic', 'execute addMap tfdemo.map'], ['tex/latex/tfdemo/tfdemo.sty', 'fonts/map/dvips/tfdemo/tfdemo.map', 'fonts/tfm/public/tfdemo/tfdemor.tfm', 'fonts/type1/public/tfdemo/tfdemo-regular.pfb']),
    rec('tfdemobase', 7, [], ['tex/latex/tfdemobase/tfdemobase.sty']),
    rec('tfevil', 1, [], ['tex/latex/tfevil/tfevil.sty']),
    rec('tflink', 1, [], ['tex/latex/tflink/tflink.sty']),
    ['name collection-basic', 'category Collection', 'revision 1', 'depend tfdemobase', ''].join('\n'),
  ].join('\n');
}

/** Every file under a directory with its bytes, for "unchanged" comparisons. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = nodePath.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[nodePath.relative(dir, p)] = createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

const allow: PackageConsent = { ask: async () => true };

describe('package index from texlive.tlpdb', () => {
  const haveLocal = fs.existsSync(LOCAL_TLPDB);
  let ix: PackageIndex;
  beforeAll(() => {
    if (haveLocal) ix = PackageIndex.fromTlpdb(fs.readFileSync(LOCAL_TLPDB, 'utf8'), LOCAL_TLPDB);
  });

  it.runIf(haveLocal)('resolves siunitx.sty, tikz.sty, a font, and nothing for a nonexistent file', () => {
    expect(ix.resolve('siunitx.sty')).toEqual({ package: 'siunitx', path: 'tex/latex/siunitx/siunitx.sty' });
    expect(ix.resolve('tikz.sty')).toEqual({ package: 'pgf', path: 'tex/latex/pgf/frontendlayer/tikz.sty' });
    expect(ix.resolve('cmr10.tfm')?.package).toBe('cm');
    expect(ix.resolve('cmr10', 3)?.package).toBe('cm'); // kpathsea's tfm format: the suffix is added
    expect(ix.resolve('lmroman10-regular.otf')?.package).toBe('lm');
    expect(ix.resolve('no-such-file-anywhere-4711.sty')).toBeNull();
  });

  it.runIf(haveLocal)('knows dependencies, checksums and font maps', () => {
    const pgf = ix.package('pgf')!;
    expect(pgf.containerchecksum).toMatch(/^[0-9a-f]{128}$/);
    expect(pgf.depends.every((d) => !d.includes('.') && !d.startsWith('collection-'))).toBe(true);
    expect(ix.package('lm')!.maps).toContainEqual({ kind: 'Map', file: 'lm.map' });
    expect(ix.closure(['pgf']).at(-1)!.name).toBe('pgf');
  });

  it.runIf(haveLocal)('round-trips through its stored form', () => {
    const back = PackageIndex.deserialize(ix.serialize());
    expect(back.packages.size).toBe(ix.packages.size);
    expect(back.resolve('siunitx.sty')).toEqual(ix.resolve('siunitx.sty'));
  });

  it('parses records, file lists and relocations', () => {
    const db = parseTlpdb('name a\ncategory Package\nrevision 3\ndepend b\nrunfiles size=2\n RELOC/tex/latex/a/a.sty\n texmf-dist/tex/latex/a/a.cfg\ndocfiles size=1\n texmf-dist/doc/a.pdf details="x"\n\nname b\nrevision 1\n');
    expect(db.get('a')!.runfiles).toEqual(['tex/latex/a/a.sty', 'tex/latex/a/a.cfg']);
    expect(db.get('a')!.depends).toEqual(['b']);
    expect(db.get('b')!.revision).toBe(1);
  });
});

describe('archives', () => {
  it('unpacks an xz tar into regular files at relative paths', async () => {
    const { files, skipped } = readTar(await xzDecompress(archive('tfdemo')));
    expect(files.map((f) => f.path)).toContain('texmf-dist/tex/latex/tfdemo/tfdemo.sty');
    expect(skipped).toEqual([]);
  });

  it('refuses entries that leave the archive', async () => {
    expect(() => readTar(new Uint8Array(0))).not.toThrow();
    await expect(xzDecompress(archive('tfevil')).then((t) => readTar(t))).rejects.toThrow(/parent directory/);
    for (const p of ['/etc/passwd', '../x', 'a/../../x', 'C:/x', 'a\\b', 'a//b']) expect(unsafeArchivePath(p)).not.toBeNull();
    expect(unsafeArchivePath('texmf-dist/tex/latex/a.sty')).toBeNull();
  });

  it('skips symbolic links instead of following them', async () => {
    const { files, skipped } = readTar(await xzDecompress(archive('tflink')));
    expect(files.map((f) => f.path)).toEqual(['texmf-dist/tex/latex/tflink/tflink.sty']);
    expect(skipped).toEqual([{ path: 'texmf-dist/tex/latex/tflink/passwd', reason: 'symbolic link' }]);
  });

  it('rejects corrupt xz data', async () => {
    const bad = archive('tfdemo');
    const mid = bad.length >> 1;
    bad[mid] = bad[mid]! ^ 0xff;
    await expect(xzDecompress(bad)).rejects.toThrow();
  });
});

describe('installer against a fixture server', () => {
  let server: FixtureServer;
  let tmp: string;
  beforeAll(async () => {
    const files = new Map<string, Uint8Array>();
    for (const n of ['tfdemo', 'tfdemobase', 'tfevil', 'tflink']) files.set(`/tl/archive/${n}.tar.xz`, archive(n));
    for (const n of ['texlive.tlpdb.xz', 'texlive.tlpdb.sha512']) files.set(`/tl/tlpkg/${n}`, new Uint8Array(fs.readFileSync(nodePath.join(FIX, n))));
    server = await fixtureServer(files);
  });
  afterAll(async () => {
    await server.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });
  const newTree = () => {
    tmp ??= fs.mkdtempSync(nodePath.join(os.tmpdir(), 'texforge-dist-pkg-'));
    const d = fs.mkdtempSync(nodePath.join(tmp, 'tree-'));
    ensureUserTree(d);
    return d;
  };
  const base = { source: 'base pdftex.map', bytes: new TextEncoder().encode('cmr10 CMR10 <cmr10.pfb\n') };

  it('installs a package with its dependency: files, ls-R, pdftex.map, fingerprint', async () => {
    const tree = newTree();
    const fp0 = userTreeFingerprint(readUserTreeState(tree)!);
    const asked: PackageRequest[] = [];
    const inst = new PackageInstaller({ userTree: tree, index: PackageIndex.fromTlpdb(fixtureTlpdb()), repository: server.url, consent: { ask: async (r) => (asked.push(r), true) }, baseMap: () => base });
    server.requests.length = 0;
    const r = await inst.provide('tfdemo.sty');
    expect(r.status).toBe('installed');
    expect(r.packages).toEqual(['tfdemobase', 'tfdemo']);
    expect(r.provider).toEqual({ package: 'tfdemo', path: 'tex/latex/tfdemo/tfdemo.sty' });
    // Only the archives were requested; the file name was not sent.
    expect(server.requests).toEqual(['GET /tl/archive/tfdemobase.tar.xz', 'GET /tl/archive/tfdemo.tar.xz']);
    expect(asked[0]!.packages.map((p) => p.name)).toEqual(['tfdemobase', 'tfdemo']);
    expect(fs.readFileSync(nodePath.join(tree, 'tex/latex/tfdemo/tfdemo.sty'), 'utf8')).toContain('ProvidesPackage{tfdemo}');
    expect(fs.existsSync(nodePath.join(tree, 'tlpkg'))).toBe(false);
    const map = fs.readFileSync(nodePath.join(tree, PDFTEX_MAP), 'utf8');
    expect(map).toContain('cmr10 CMR10 <cmr10.pfb');
    expect(map).toContain('tfdemor TfDemo-Regular <tfdemo-regular.pfb');
    const state = readUserTreeState(tree)!;
    expect(state.generation).toBe(1);
    expect(r.fingerprint).toBe(userTreeFingerprint(state));
    expect(r.fingerprint).not.toBe(fp0);
    // Through the tree service, with the new ls-R: the engine finds the files now.
    const trees = openTrees({ userTree: tree, prefer: 'builtin', builtinTree: null });
    const v = new vfs.Vfs({ project: new vfs.MemoryDisk({}), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });
    const k = new Kpse(v.view(), trees.engineCnf('pdflatex'));
    expect(k.find('tfdemo.sty')).toEqual(['/t/1/tex/latex/tfdemo/tfdemo.sty']);
    expect(k.find('pdftex.map')).toEqual(['/t/1/fonts/map/pdftex/updmap/pdftex.map']);
    expect(k.find('tfdemor.tfm')).toEqual(['/t/1/fonts/tfm/public/tfdemo/tfdemor.tfm']);
    // Again: nothing to do.
    expect((await inst.provide('tfdemo.sty')).status).toBe('already-installed');
  });

  it('asks first, and the default is "not granted"', async () => {
    const tree = newTree();
    const before = snapshot(tree);
    server.requests.length = 0;
    const inst = new PackageInstaller({ userTree: tree, index: PackageIndex.fromTlpdb(fixtureTlpdb()), repository: server.url });
    const r = await inst.provide('tfdemo.sty');
    expect(r.status).toBe('declined');
    expect(server.requests).toEqual([]);
    expect(snapshot(tree)).toEqual(before);
  });

  it('rejects a corrupted archive and leaves the tree unchanged', async () => {
    const tree = newTree();
    const before = snapshot(tree);
    const index = PackageIndex.fromTlpdb(fixtureTlpdb({ tfdemo: { checksum: 'ab'.repeat(64) } }));
    const r = await new PackageInstaller({ userTree: tree, index, repository: server.url, consent: allow }).install(['tfdemo']);
    expect(r.status).toBe('failed');
    expect(r.diagnostics.join('\n')).toMatch(/does not match the checksum/);
    expect(snapshot(tree)).toEqual(before);
  });

  it('rejects an archive of the wrong size', async () => {
    const tree = newTree();
    const before = snapshot(tree);
    const index = PackageIndex.fromTlpdb(fixtureTlpdb({ tfdemobase: { size: 1 } }));
    const r = await new PackageInstaller({ userTree: tree, index, repository: server.url, consent: allow }).install(['tfdemo']);
    expect(r.status).toBe('failed');
    expect(snapshot(tree)).toEqual(before);
  });

  it('rejects an archive with an entry outside the tree, writing nothing', async () => {
    const tree = newTree();
    const before = snapshot(tree);
    const r = await new PackageInstaller({ userTree: tree, index: PackageIndex.fromTlpdb(fixtureTlpdb()), repository: server.url, consent: allow }).install(['tfevil']);
    expect(r.status).toBe('failed');
    expect(snapshot(tree)).toEqual(before);
    expect(fs.existsSync(nodePath.join(tree, '..', 'escaped.txt'))).toBe(false);
  });

  it('rolls back a failure in the middle of the commit', async () => {
    const tree = newTree();
    await new PackageInstaller({ userTree: tree, index: PackageIndex.fromTlpdb(fixtureTlpdb()), repository: server.url, consent: allow }).install(['tfdemobase']);
    const before = snapshot(tree);
    // tfdemo's map file is found in its archive, so make the base map fail instead: after the files are placed.
    const inst = new PackageInstaller({
      userTree: tree,
      index: PackageIndex.fromTlpdb(fixtureTlpdb()),
      repository: server.url,
      consent: allow,
      baseMap: () => {
        throw new Error('disk full (simulated)');
      },
    });
    const r = await inst.install(['tfdemo']);
    expect(r.status).toBe('failed');
    expect(snapshot(tree)).toEqual(before);
    expect(readUserTreeState(tree)!.generation).toBe(1);
  });

  it('does not overwrite a file the user put in the tree', async () => {
    const tree = newTree();
    fs.mkdirSync(nodePath.join(tree, 'tex/latex/tfdemobase'), { recursive: true });
    fs.writeFileSync(nodePath.join(tree, 'tex/latex/tfdemobase/tfdemobase.sty'), 'mine');
    const before = snapshot(tree);
    const r = await new PackageInstaller({ userTree: tree, index: PackageIndex.fromTlpdb(fixtureTlpdb()), repository: server.url, consent: allow }).install(['tfdemobase']);
    expect(r.status).toBe('failed');
    expect(snapshot(tree)).toEqual(before);
  });

  it('skips dependencies the other trees already provide', async () => {
    const tree = newTree();
    server.requests.length = 0;
    const inst = new PackageInstaller({ userTree: tree, index: PackageIndex.fromTlpdb(fixtureTlpdb()), repository: server.url, consent: allow, present: presentIn((n) => n === 'tfdemobase.sty') });
    const r = await inst.install(['tfdemo']);
    expect(r.packages).toEqual(['tfdemo']);
    expect(server.requests).toEqual(['GET /tl/archive/tfdemo.tar.xz']);
  });

  it('the whole flow with the built-in tree: repository index, consent, install, restart', async () => {
    const tree = newTree();
    const indexDir = fs.mkdtempSync(nodePath.join(tmp, 'index-'));
    const fetchUrls: string[] = [];
    const fetch = async (url: string) => {
      fetchUrls.push(url);
      const r = await globalThis.fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    };
    // No index cached and downloading not allowed: none.
    expect(await loadPackageIndex({ indexDir, repository: server.url })).toBeNull();
    const index = (await loadPackageIndex({ indexDir, repository: server.url, download: true, fetch }))!;
    expect(index.source).toBe(server.url);
    expect(fs.readdirSync(indexDir)).toHaveLength(1); // cached under index/
    expect((await loadPackageIndex({ indexDir, repository: server.url }))!.packages.size).toBe(2);
    const trees = openTrees({ userTree: tree, prefer: 'builtin' });
    if (trees.kind !== 'builtin') return; // no mp-tikz-wasm: nothing to install on top of
    const opts = { trees, index, repository: server.url, consent: allow, fetch };
    expect(installerFor({ ...opts, trees: openTrees({ userTree: null }) })).toBeNull(); // a TeX Live (or no per-user tree): never
    const o = await onMissing('tfdemo.sty', 26, opts);
    expect(o).toMatchObject({ action: 'restart', packages: ['tfdemobase', 'tfdemo'] });
    expect(o.action === 'restart' && o.fingerprint).toBe(userTreeFingerprint(readUserTreeState(tree)!));
    expect(trees.reopened().trees[1]!.fingerprint).toBe(o.action === 'restart' ? o.fingerprint : '');
    // The per-user pdftex.map extends the built-in tree's.
    const map = fs.readFileSync(nodePath.join(tree, PDFTEX_MAP), 'utf8');
    expect(map).toMatch(/Base: .*pdftex\.map/);
    expect(map).toContain('tfdemor TfDemo-Regular');
    expect(fetchUrls.map((u) => u.slice(server.url.length))).toEqual(['/tlpkg/texlive.tlpdb.xz', '/tlpkg/texlive.tlpdb.sha512', '/archive/tfdemobase.tar.xz', '/archive/tfdemo.tar.xz']);
    // A file no package provides is simply missing.
    expect(await onMissing('nothing-4711.sty', 26, opts)).toMatchObject({ action: 'report' });
  });

  it('with a TeX Live, names the package for tlmgr instead of installing', async () => {
    if (!fs.existsSync(LOCAL_TLPDB)) return;
    const trees = openTrees({ userTree: null });
    if (trees.kind !== 'texlive') return;
    const index = PackageIndex.fromTlpdb(fs.readFileSync(LOCAL_TLPDB, 'utf8'));
    const o = await onMissing('siunitx.sty', undefined, { trees, index });
    expect(o).toMatchObject({ action: 'report', package: 'siunitx' });
    expect(o.message).toContain('tlmgr install siunitx');
    expect((await onMissing('no-such-file-4711.sty', undefined, { trees, index })).message).toMatch(/no TeX Live package provides/);
  });
});
