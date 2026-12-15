/**
 * The file-name → package index for packages on demand (docs/10 §4, step 2): built from the
 * texlive.tlpdb of the pinned repository, stored under the data directory's `index/` (docs/10
 * §8), and asked when the engine cannot find a file (`tf_missing`).
 *
 * A file name is resolved the way kpathsea would search for it: among the packages that provide
 * a file of that name, the one whose file lies in the earliest element of the format's search
 * path (TEXINPUTS.pdflatex = .;$TEXMF/tex/{latex,generic,}// for a `.sty`) wins.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Cnf } from '../cnf.ts';
import type { PathElement } from '../cnf.ts';
import { candidateNames, dirMatches, formatById, formatOfName } from '../kpse.ts';
import type { FormatInfo } from '../kpse.ts';
import { bundledBaseCnf } from '../trees.ts';
import { parseTlpdb } from './tlpdb.ts';

export interface PackageInfo {
  name: string;
  category: string;
  revision: number;
  /** Hard dependencies on other packages (binaries `pkg.ARCH`, collections and schemes left out). */
  depends: string[];
  containersize: number | null;
  containerchecksum: string | null;
  /** Font maps it registers with updmap (`execute addMap` / `addMixedMap` / `addKanjiMap`). */
  maps: Array<{ kind: 'Map' | 'MixedMap' | 'KanjiMap'; file: string }>;
  /** Run files relative to the texmf tree. */
  runfiles: string[];
}

export interface Provider {
  package: string;
  /** Tree-relative path. */
  path: string;
}

const INDEX_VERSION = 1;

function isPackageDep(d: string): boolean {
  return !d.includes('.') && !d.startsWith('collection-') && !d.startsWith('scheme-') && !d.includes(':') && !d.includes('/');
}

export class PackageIndex {
  readonly packages: ReadonlyMap<string, PackageInfo>;
  /** Where the database came from (repository URL or file), for diagnostics. */
  readonly source: string;
  #byName: Map<string, Provider[]> | null = null;
  #cnf = new Map<string, Cnf>();

  constructor(packages: Map<string, PackageInfo>, source: string) {
    this.packages = packages;
    this.source = source;
  }

  static fromTlpdb(text: string, source = 'texlive.tlpdb'): PackageIndex {
    const pkgs = new Map<string, PackageInfo>();
    for (const o of parseTlpdb(text).values()) {
      if (o.name.startsWith('00texlive') || o.name.includes('.')) continue; // configuration and binary packages
      const maps: PackageInfo['maps'] = [];
      for (const e of o.executes) {
        const m = /^add(Map|MixedMap|KanjiMap)\s+(\S+)/.exec(e);
        if (m) maps.push({ kind: m[1] as 'Map' | 'MixedMap' | 'KanjiMap', file: m[2]! });
      }
      pkgs.set(o.name, {
        name: o.name,
        category: o.category,
        revision: o.revision,
        depends: o.category === 'Collection' || o.category === 'Scheme' ? [] : o.depends.filter(isPackageDep),
        containersize: o.containersize ?? null,
        containerchecksum: o.containerchecksum ?? null,
        maps,
        runfiles: o.runfiles,
      });
    }
    return new PackageIndex(pkgs, source);
  }

  /** Compact form: one JSON document, gzipped; run files as one newline-joined string per package. */
  serialize(): Uint8Array {
    const pkgs = [...this.packages.values()].map((p) => ({ ...p, runfiles: p.runfiles.join('\n') }));
    return gzipSync(JSON.stringify({ version: INDEX_VERSION, source: this.source, packages: pkgs }));
  }

  static deserialize(bytes: Uint8Array): PackageIndex {
    const j = JSON.parse(gunzipSync(bytes).toString('utf8')) as { version: number; source: string; packages: Array<Omit<PackageInfo, 'runfiles'> & { runfiles: string }> };
    if (j.version !== INDEX_VERSION) throw new Error(`package index version ${j.version}, expected ${INDEX_VERSION}`);
    const m = new Map<string, PackageInfo>();
    for (const p of j.packages) m.set(p.name, { ...p, runfiles: p.runfiles ? p.runfiles.split('\n') : [] });
    return new PackageIndex(m, j.source);
  }

  save(file: string): void {
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, this.serialize());
    fs.renameSync(tmp, file);
  }

  static load(file: string): PackageIndex {
    return PackageIndex.deserialize(fs.readFileSync(file));
  }

  package(name: string): PackageInfo | undefined {
    return this.packages.get(name);
  }

  /** Basename → every package file of that name. Built on first use. */
  #names(): Map<string, Provider[]> {
    if (this.#byName) return this.#byName;
    const m = new Map<string, Provider[]>();
    for (const p of this.packages.values()) {
      for (const f of p.runfiles) {
        const base = f.slice(f.lastIndexOf('/') + 1);
        let l = m.get(base);
        if (!l) m.set(base, (l = []));
        l.push({ package: p.name, path: f });
      }
    }
    return (this.#byName = m);
  }

  /** Every package file with this basename. */
  providers(basename: string): Provider[] {
    return this.#names().get(basename) ?? [];
  }

  /** The format's search path relative to a texmf tree (/R stands for the tree), for a program. */
  #elements(format: FormatInfo, progname: string): PathElement[] {
    let c = this.#cnf.get(progname);
    if (!c) {
      c = new Cnf({ progname, overrides: { TEXMF: '/R', TEXMFDOTDIR: '/nonexistent-dot' } }).add(bundledBaseCnf().text);
      this.#cnf.set(progname, c);
    }
    return c.path(format.variable).filter((e) => e.dir === '/R' || e.dir.startsWith('/R/'));
  }

  /**
   * The package that provides the file TeX asked for (`tf_missing(name, format)`), or null if no
   * package does. `format` is kpathsea's format number or info; default: from the suffix.
   */
  resolve(name: string, format?: number | FormatInfo, options: { progname?: string } = {}): Provider | null {
    const f = typeof format === 'number' ? formatById(format) ?? formatOfName(name) : format ?? formatOfName(name);
    const elements = this.#elements(f, options.progname ?? 'pdflatex');
    let best: { p: Provider; rank: number } | null = null;
    for (const cand of candidateNames(name, f)) {
      const slash = cand.lastIndexOf('/');
      const base = cand.slice(slash + 1);
      const sub = slash >= 0 ? cand.slice(0, slash) : '';
      for (const p of this.providers(base)) {
        const dir = '/R/' + p.path.slice(0, p.path.lastIndexOf('/'));
        if (sub && !dir.endsWith('/' + sub)) continue;
        const elementDir = sub ? dir.slice(0, dir.length - sub.length - 1) : dir;
        const rank = elements.findIndex((e) => dirMatches(elementDir, e));
        if (rank < 0) continue;
        if (!best || rank < best.rank || (rank === best.rank && (p.path.length < best.p.path.length || (p.path.length === best.p.path.length && p.package < best.p.package)))) best = { p, rank };
      }
      if (best) return best.p;
    }
    return null;
  }

  /**
   * The packages to install for `roots`: them and their hard dependencies, depth first, leaving
   * out those `satisfied` says are present already.
   */
  closure(roots: readonly string[], satisfied: (p: PackageInfo) => boolean = () => false): PackageInfo[] {
    const out: PackageInfo[] = [];
    const seen = new Set<string>();
    const visit = (name: string, root: boolean) => {
      if (seen.has(name)) return;
      seen.add(name);
      const p = this.packages.get(name);
      if (!p) return;
      if (!root && satisfied(p)) return;
      for (const d of p.depends) visit(d, false);
      out.push(p);
    };
    for (const r of roots) visit(r, true);
    return out;
  }
}
