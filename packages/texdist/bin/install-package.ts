#!/usr/bin/env node
/**
 * Manual check of packages on demand against the real pinned repository:
 *
 *   node packages/texdist/bin/install-package.ts <package> <tree-dir> [--repository URL]
 *
 * Makes two kinds of request and nothing else: the repository's package database
 * (tlpkg/texlive.tlpdb.xz and .sha512, once, cached under <tree-dir>/../index) and the package
 * archives (archive/<name>.tar.xz). Installs into <tree-dir>, never into a TeX Live.
 */
import * as nodePath from 'node:path';
import { PINNED_REPOSITORY, PackageInstaller } from '../src/packages/installer.ts';
import { loadPackageIndex } from '../src/packages/service.ts';

const args = process.argv.slice(2);
const r = args.indexOf('--repository');
const repository = r >= 0 ? args.splice(r, 2)[1]! : PINNED_REPOSITORY;
const [name, tree] = args;
if (!name || !tree) {
  process.stderr.write('usage: install-package.ts <package> <tree-dir> [--repository URL]\n');
  process.exit(2);
}
const indexDir = nodePath.join(nodePath.dirname(nodePath.resolve(tree)), 'index');
const index = await loadPackageIndex({ indexDir, repository, download: true });
if (!index) throw new Error('no package index');
const inst = new PackageInstaller({
  userTree: tree,
  index,
  repository,
  consent: { ask: async (q) => (process.stdout.write(`installing ${q.packages.map((p) => `${p.name} r${p.revision}`).join(', ')} from ${q.repository}\n`), true) },
  onStatus: (s) => process.stdout.write(`  ${s.phase} ${s.package}\n`),
});
const result = await inst.install([name]);
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
process.exit(result.status === 'installed' || result.status === 'already-installed' ? 0 : 1);
