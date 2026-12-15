/**
 * texlive.tlpdb (TeX Live's package database, tlpkg/TeXLive/TLPOBJ.pm): one record per package,
 * separated by blank lines; `key value` lines; file lists as indented lines after `runfiles`,
 * `docfiles`, `srcfiles`, `binfiles`. Only what installing on demand needs is kept.
 */

export interface TlpObj {
  name: string;
  category: string;
  revision: number;
  /** Hard dependencies (`depend`), as written (may include `pkg.ARCH` and collections). */
  depends: string[];
  /**
   * The run files, relative to the texmf tree (`tex/latex/siunitx/siunitx.sty`): the repository's
   * `RELOC/` and an installation's `texmf-dist/` prefixes removed. Files outside texmf-dist are
   * dropped.
   */
  runfiles: string[];
  containersize?: number;
  /** SHA-512 of `archive/<name>.tar.xz`, hex. */
  containerchecksum?: string;
  /** `execute` lines: `addMap lm.map`, `addMixedMap …`, `AddHyphen …`, `AddFormat …`. */
  executes: string[];
}

/** A run-file path as stored, made relative to the texmf tree, or null if it lives elsewhere. */
export function texmfRelative(p: string): string | null {
  if (p.startsWith('RELOC/')) return p.slice(6);
  if (p.startsWith('texmf-dist/')) return p.slice(11);
  return null;
}

export function parseTlpdb(text: string): Map<string, TlpObj> {
  const out = new Map<string, TlpObj>();
  let cur: TlpObj | null = null;
  let list: 'run' | 'other' | null = null;
  const finish = () => {
    if (cur) out.set(cur.name, cur);
    cur = null;
    list = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line === '') {
      finish();
      continue;
    }
    if (line[0] === ' ') {
      if (list === 'run' && cur) {
        const path = line.slice(1).split(' ')[0]!;
        const rel = texmfRelative(path);
        if (rel) (cur as TlpObj).runfiles.push(rel);
      }
      continue;
    }
    const sp = line.indexOf(' ');
    const key = sp < 0 ? line : line.slice(0, sp);
    const value = sp < 0 ? '' : line.slice(sp + 1);
    if (key === 'name') {
      finish();
      cur = { name: value, category: '', revision: 0, depends: [], runfiles: [], executes: [] };
      continue;
    }
    if (!cur) continue;
    const c: TlpObj = cur;
    list = null;
    switch (key) {
      case 'category':
        c.category = value;
        break;
      case 'revision':
        c.revision = Number(value) || 0;
        break;
      case 'depend':
        c.depends.push(value);
        break;
      case 'containersize':
        c.containersize = Number(value);
        break;
      case 'containerchecksum':
        c.containerchecksum = value.toLowerCase();
        break;
      case 'execute':
        c.executes.push(value);
        break;
      case 'runfiles':
        list = 'run';
        break;
      case 'docfiles':
      case 'srcfiles':
      case 'binfiles':
        list = 'other';
        break;
    }
  }
  finish();
  return out;
}
