/**
 * What `tf_missing` reaches (docs/10 §4): with the built-in tree, install the package that
 * provides the file (with consent) and tell the session to restart; with a TeX Live, say which
 * package to install with tlmgr; a file no package provides is simply missing.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { createHash } from 'node:crypto';
import { miktexPackages } from '../miktex.ts';
import type { TreeSet } from '../trees.ts';
import { xzDecompress } from './archive.ts';
import { PackageIndex } from './index.ts';
import { PackageInstaller, PINNED_REPOSITORY, httpFetch, presentIn } from './installer.ts';
import type { Fetch, InstallResult, PackageConsent } from './installer.ts';

export type MissingOutcome =
  /** Installed: restart the session from scratch with the new tree fingerprint. */
  | { action: 'restart'; packages: string[]; fingerprint: string | null; message: string }
  /** Nothing installed: report the file missing, as TeX would, with this explanation. */
  | { action: 'report'; message: string; package?: string; result?: InstallResult };

export interface OnDemandOptions {
  trees: TreeSet;
  /** The package index: of the pinned repository (built-in tree) or of the TeX Live (advice only). */
  index: PackageIndex | null;
  consent?: PackageConsent;
  fetch?: Fetch;
  repository?: string;
  onStatus?: (s: { phase: 'downloading' | 'installing'; package: string }) => void;
}

/** An installer for a session's trees, or null when packages on demand do not apply. */
export function installerFor(options: OnDemandOptions): PackageInstaller | null {
  const { trees, index } = options;
  const user = trees.userTree;
  if (trees.kind !== 'builtin' || !index || !user?.hostPath) return null;
  return new PackageInstaller({
    userTree: user.hostPath,
    index,
    ...(options.repository ? { repository: options.repository } : {}),
    ...(options.consent ? { consent: options.consent } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.onStatus ? { onStatus: options.onStatus } : {}),
    present: presentIn((n) => trees.hasBasename(n)),
    baseMap: () => {
      const m = trees.findInBaseTrees('pdftex.map', (d) => d.includes('pdftex'));
      return m ? { source: m.path, bytes: m.bytes } : null;
    },
    findMap: (f) => trees.findInBaseTrees(f)?.bytes ?? null,
  });
}

/** `tf_missing(name, format)`. */
export async function onMissing(name: string, format: number | undefined, options: OnDemandOptions, installer = installerFor(options)): Promise<MissingOutcome> {
  const { trees, index } = options;
  if (trees.kind === 'miktex' && trees.miktex) {
    // MiKTeX's own packages: advice only (TeXforge does not run MiKTeX's package manager).
    const packages = miktexPackages(trees.host, trees.miktex);
    const pkg = packages?.providers(name)[0];
    return pkg
      ? { action: 'report', package: pkg, message: `${name} not found. It is in the MiKTeX package ${pkg}: install it in MiKTeX Console, or with \`miktex packages install ${pkg}\`` }
      : { action: 'report', message: `${name} not found; no MiKTeX package provides it` };
  }
  const provider = index?.resolve(name, format) ?? null;
  if (trees.kind === 'texlive' || trees.kind === 'settings') {
    if (!provider) return { action: 'report', message: `${name} not found; no TeX Live package provides it` };
    return {
      action: 'report',
      package: provider.package,
      message:
        trees.kind === 'texlive'
          ? `${name} not found. It is in the TeX Live package ${provider.package}: install it with \`tlmgr install ${provider.package}\``
          : `${name} not found. It is in the TeX Live package ${provider.package}, which the configured tree does not have`,
    };
  }
  if (!installer) return { action: 'report', message: provider ? `${name} not found (TeX Live package ${provider.package}; packages on demand are not available)` : `${name} not found` };
  const r = await installer.provide(name, format);
  switch (r.status) {
    case 'installed':
      return { action: 'restart', packages: r.packages, fingerprint: r.fingerprint, message: `installed ${r.packages.join(', ')} for ${name}` };
    case 'already-installed':
      return { action: 'report', package: r.provider?.package ?? '', result: r, message: `${name} not found, although its package ${r.provider?.package} is installed` };
    case 'not-found':
      return { action: 'report', result: r, message: `${name} not found; no TeX Live package provides it` };
    case 'declined':
      return { action: 'report', package: r.provider?.package ?? '', result: r, message: `${name} not found. It is in the TeX Live package ${r.provider?.package}; downloading packages is not allowed` };
    default:
      return { action: 'report', package: r.provider?.package ?? '', result: r, message: r.diagnostics.join('; ') };
  }
}

/** Where the cached index of a repository lives under the data directory's index/ (docs/10 §8). */
export function indexFile(indexDir: string, repository: string): string {
  return nodePath.join(indexDir, `packages-${createHash('sha256').update(repository).digest('hex').slice(0, 16)}.json.gz`);
}

/**
 * The package index of a repository: the cached one, else built from a local texlive.tlpdb
 * (a TeX Live's own, for advice), else downloaded (`tlpkg/texlive.tlpdb.xz`, checked against
 * `tlpkg/texlive.tlpdb.sha512`) when `download` is allowed. Null if none can be had.
 */
export async function loadPackageIndex(options: { indexDir: string; repository?: string; tlpdb?: string | null; download?: boolean; fetch?: Fetch }): Promise<PackageIndex | null> {
  const repository = (options.repository ?? PINNED_REPOSITORY).replace(/\/+$/, '');
  if (options.tlpdb) {
    const cache = indexFile(options.indexDir, `file:${options.tlpdb}`);
    const st = fs.statSync(options.tlpdb, { throwIfNoEntry: false });
    if (st) {
      try {
        const ix = PackageIndex.load(cache);
        if (ix.source === `${options.tlpdb}@${st.mtimeMs}:${st.size}`) return ix;
      } catch {
        /* rebuild */
      }
      const ix = PackageIndex.fromTlpdb(fs.readFileSync(options.tlpdb, 'utf8'), `${options.tlpdb}@${st.mtimeMs}:${st.size}`);
      try {
        ix.save(cache);
      } catch {
        /* a read-only data directory only costs time */
      }
      return ix;
    }
  }
  const cache = indexFile(options.indexDir, repository);
  try {
    return PackageIndex.load(cache);
  } catch {
    /* not cached */
  }
  if (!options.download) return null;
  const fetch = options.fetch ?? httpFetch;
  const xz = await fetch(`${repository}/tlpkg/texlive.tlpdb.xz`, { maxBytes: 64 * 1024 * 1024, timeoutMs: 120_000 });
  const text = await xzDecompress(xz, 256 * 1024 * 1024);
  const sum = new TextDecoder().decode(await fetch(`${repository}/tlpkg/texlive.tlpdb.sha512`, { maxBytes: 4096, timeoutMs: 30_000 })).trim().split(/\s+/)[0]!.toLowerCase();
  if (createHash('sha512').update(text).digest('hex') !== sum) throw new Error('the downloaded texlive.tlpdb does not match its checksum');
  const ix = PackageIndex.fromTlpdb(new TextDecoder().decode(text), repository);
  ix.save(cache);
  return ix;
}
