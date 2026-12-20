/**
 * ls-R, kpathsea's file-name database (texk/kpathsea/db.c): parsed for lookups, written for the
 * trees TeXforge maintains (the per-user tree, docs/10 §2).
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';

export const LS_R_HEADER = '% ls-R -- filename database for kpathsea; do not change this line.';

/** Basename → the directories (relative to the tree root, '' for the root) that hold it, in file order. */
export type LsRIndex = Map<string, string[]>;

/** kpathsea ignores directories with a component starting with '.' (db.c, ignore_dir_p). */
function ignoredDir(rel: string): boolean {
  return rel.split('/').some((s) => s.startsWith('.') && s !== '.' && s !== '..');
}

/**
 * Parse an ls-R. Directory lines end in ':' and start with './' (relative to the tree) or '/'
 * (absolute: kept only if under `absRoot`). Entries before the first directory line are ignored,
 * as are '.', '..' and blank lines. With `keep`, only the names it accepts are indexed.
 */
export function parseLsR(text: string, absRoot?: string, keep?: (name: string) => boolean): LsRIndex {
  const index: LsRIndex = new Map();
  let cur: string | null = null;
  const root = absRoot?.replace(/\/+$/, '');
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 1 && line.endsWith(':') && (line.startsWith('./') || line.startsWith('/'))) {
      let d = line.slice(0, -1);
      if (d.startsWith('./')) d = d.slice(2);
      else if (root && (d === root || d.startsWith(root + '/'))) d = d.slice(root.length + 1);
      else {
        cur = null;
        continue;
      }
      d = d.replace(/\/+$/, '');
      cur = ignoredDir(d) ? null : d;
      continue;
    }
    if (cur === null || line === '' || line === '.' || line === '..') continue;
    if (keep && !keep(line)) continue;
    let dirs = index.get(line);
    if (!dirs) index.set(line, (dirs = []));
    dirs.push(cur);
  }
  return index;
}

/** One directory of a tree as listed in an ls-R. */
export interface LsRDir {
  rel: string;
  names: string[];
}

/** Render directories (each with its entries) as an ls-R, in the order given. */
export function renderLsR(dirs: readonly LsRDir[]): string {
  let out = LS_R_HEADER + '\n';
  for (const d of dirs) {
    out += `\n${d.rel === '' ? './' : './' + d.rel}:\n`;
    for (const n of d.names) out += n + '\n';
  }
  return out;
}

/**
 * Walk a directory on disk as mktexlsr does (names sorted, subdirectories after their parent,
 * symbolic links not followed, dot-directories skipped), excluding `exclude` names at the root.
 */
export function walkForLsR(root: string, exclude: ReadonlySet<string> = new Set()): LsRDir[] {
  const out: LsRDir[] = [];
  const visit = (rel: string) => {
    const abs = rel ? nodePath.join(root, ...rel.split('/')) : root;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    const names = ents
      .filter((e) => (rel !== '' || !exclude.has(e.name)) && (e.isFile() || e.isDirectory()))
      .map((e) => e.name)
      .sort();
    out.push({ rel, names });
    for (const e of ents.filter((x) => x.isDirectory() && !x.name.startsWith('.') && (rel !== '' || !exclude.has(x.name))).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      visit(rel ? `${rel}/${e.name}` : e.name);
    }
  };
  visit('');
  return out;
}
