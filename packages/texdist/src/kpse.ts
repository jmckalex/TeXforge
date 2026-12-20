/**
 * File lookup as kpathsea does it (texk/kpathsea/tex-file.c, pathsearch.c, db.c), in the engine's
 * namespace over a view of the world: the trees' ls-R databases for elements under a tree that
 * has one, the disk (through the view) for the rest, `.` being the project (/p). Used to answer
 * `kpsewhich` from the tree service (docs/10 §6), to find a tool's inputs (a biber datasource in
 * a tree), and by the installer and `doctor`.
 */
import { Cnf } from './cnf.ts';
import type { PathElement } from './cnf.ts';
import { parseLsR } from './lsr.ts';
import type { LsRIndex } from './lsr.ts';

/** What Kpse needs to see: the WorldView of core's VFS has exactly this shape. */
export interface KpseView {
  read(path: string): Uint8Array | null;
  kind(path: string): 'file' | 'dir' | null;
  list(dir: string): string[] | null;
}

export interface FormatInfo {
  /** kpathsea's kpse_file_format_type number (what `tf_missing` passes). */
  id: number;
  /** kpsewhich's name for it. */
  name: string;
  /** The cnf variable of its search path (after the environment-variable list, which TeXforge ignores). */
  variable: string;
  suffixes: string[];
  altSuffixes: string[];
  /** Only names with one of the suffixes are tried (no bare name). */
  suffixOnly?: boolean;
}

/** kpathsea's formats, the ones a TeX document or its tools can ask for (tex-file.c). */
export const FORMATS: readonly FormatInfo[] = [
  { id: 0, name: 'gf', variable: 'GFFONTS', suffixes: ['gf'], altSuffixes: [] },
  { id: 1, name: 'pk', variable: 'PKFONTS', suffixes: ['pk'], altSuffixes: [] },
  { id: 3, name: 'tfm', variable: 'TFMFONTS', suffixes: ['.tfm'], altSuffixes: [] },
  { id: 4, name: 'afm', variable: 'AFMFONTS', suffixes: ['.afm'], altSuffixes: [] },
  { id: 6, name: 'bib', variable: 'BIBINPUTS', suffixes: ['.bib'], altSuffixes: [] },
  { id: 7, name: 'bst', variable: 'BSTINPUTS', suffixes: ['.bst'], altSuffixes: [] },
  { id: 8, name: 'cnf', variable: 'TEXMFCNF', suffixes: ['.cnf'], altSuffixes: [] },
  { id: 9, name: 'ls-R', variable: 'TEXMFDBS', suffixes: [], altSuffixes: [] },
  { id: 10, name: 'fmt', variable: 'TEXFORMATS', suffixes: ['.fmt'], altSuffixes: [] },
  { id: 11, name: 'map', variable: 'TEXFONTMAPS', suffixes: ['.map'], altSuffixes: [] },
  { id: 13, name: 'mf', variable: 'MFINPUTS', suffixes: ['.mf'], altSuffixes: [] },
  { id: 16, name: 'mp', variable: 'MPINPUTS', suffixes: ['.mp'], altSuffixes: [] },
  { id: 18, name: 'MetaPost support', variable: 'MPSUPPORT', suffixes: [], altSuffixes: [] },
  { id: 20, name: 'ofm', variable: 'OFMFONTS', suffixes: ['.ofm', '.tfm'], altSuffixes: [] },
  { id: 23, name: 'ovf', variable: 'OVFFONTS', suffixes: ['.ovf', '.vf'], altSuffixes: [] },
  { id: 25, name: 'graphic/figure', variable: 'TEXPICTS', suffixes: [], altSuffixes: ['.eps', '.epsi'] },
  { id: 26, name: 'tex', variable: 'TEXINPUTS', suffixes: ['.tex'], altSuffixes: ['.sty', '.cls', '.fd', '.aux', '.bbl', '.def', '.clo', '.ldf'] },
  { id: 27, name: 'TeX system documentation', variable: 'TEXDOCS', suffixes: [], altSuffixes: [] },
  { id: 28, name: 'texpool', variable: 'TEXPOOL', suffixes: ['.pool'], altSuffixes: [] },
  { id: 29, name: 'TeX system sources', variable: 'TEXSOURCES', suffixes: [], altSuffixes: ['.dtx', '.ins'] },
  { id: 30, name: 'PostScript header', variable: 'TEXPSHEADERS', suffixes: ['.pro'], altSuffixes: [] },
  { id: 32, name: 'type1 fonts', variable: 'T1FONTS', suffixes: ['.pfa', '.pfb'], altSuffixes: [] },
  { id: 33, name: 'vf', variable: 'VFFONTS', suffixes: ['.vf'], altSuffixes: [] },
  { id: 34, name: 'dvips config', variable: 'TEXCONFIG', suffixes: [], altSuffixes: [] },
  { id: 35, name: 'ist', variable: 'INDEXSTYLE', suffixes: ['.ist'], altSuffixes: [] },
  { id: 36, name: 'truetype fonts', variable: 'TTFONTS', suffixes: ['.ttf', '.ttc', '.TTF', '.TTC', '.dfont'], altSuffixes: [] },
  { id: 37, name: 'type42 fonts', variable: 'T42FONTS', suffixes: ['.t42', '.T42'], altSuffixes: [] },
  { id: 38, name: 'web2c files', variable: 'WEB2C', suffixes: [], altSuffixes: [] },
  { id: 39, name: 'other text files', variable: 'TEXINPUTS', suffixes: [], altSuffixes: [] },
  { id: 41, name: 'misc fonts', variable: 'MISCFONTS', suffixes: [], altSuffixes: [] },
  { id: 44, name: 'enc files', variable: 'ENCFONTS', suffixes: ['.enc'], altSuffixes: [] },
  { id: 45, name: 'cmap files', variable: 'CMAPFONTS', suffixes: [], altSuffixes: [] },
  { id: 46, name: 'subfont definition files', variable: 'SFDFONTS', suffixes: ['.sfd'], altSuffixes: [] },
  { id: 47, name: 'opentype fonts', variable: 'OPENTYPEFONTS', suffixes: ['.otf', '.OTF'], altSuffixes: [] },
  { id: 48, name: 'pdftex config', variable: 'PDFTEXCONFIG', suffixes: [], altSuffixes: [] },
  { id: 49, name: 'lig files', variable: 'LIGFONTS', suffixes: ['.lig'], altSuffixes: [] },
  { id: 50, name: 'texmfscripts', variable: 'TEXMFSCRIPTS', suffixes: [], altSuffixes: [] },
  { id: 51, name: 'lua', variable: 'LUAINPUTS', suffixes: ['.lua', '.luatex', '.luc', '.luctex', '.texlua', '.texluc', '.tlu'], altSuffixes: [] },
  { id: 52, name: 'font feature files', variable: 'FONTFEATURES', suffixes: ['.fea'], altSuffixes: [] },
  { id: 53, name: 'cid maps', variable: 'FONTCIDMAPS', suffixes: ['.cid', '.cidmap'], altSuffixes: [] },
  { id: 54, name: 'mlbib', variable: 'MLBIBINPUTS', suffixes: ['.mlbib', '.bib'], altSuffixes: [] },
  { id: 55, name: 'mlbst', variable: 'MLBSTINPUTS', suffixes: ['.mlbst', '.bst'], altSuffixes: [] },
  { id: 56, name: 'clua', variable: 'CLUAINPUTS', suffixes: ['.dll', '.so'], altSuffixes: [] },
  { id: 57, name: 'ris', variable: 'RISINPUTS', suffixes: ['.ris'], altSuffixes: [] },
  { id: 58, name: 'bltxml', variable: 'BLTXMLINPUTS', suffixes: ['.bltxml'], altSuffixes: [] },
];

export function formatById(id: number): FormatInfo | undefined {
  return FORMATS.find((f) => f.id === id);
}

/** `kpsewhich -format=X`: a format name, or a suffix such as `.sty`. */
export function formatByName(name: string): FormatInfo | undefined {
  return FORMATS.find((f) => f.name === name) ?? FORMATS.find((f) => f.suffixes.includes(name) || f.altSuffixes.includes(name));
}

/** The format kpsewhich guesses from a file name's suffix; `tex` when none matches. */
export function formatOfName(name: string): FormatInfo {
  const base = name.slice(name.lastIndexOf('/') + 1);
  for (const f of FORMATS) {
    if ([...f.suffixes, ...f.altSuffixes].some((s) => s.startsWith('.') && base.endsWith(s) && base.length > s.length)) return f;
  }
  return formatById(26)!;
}

/** The names kpathsea tries for `name` in `format`, in order (tex-file.c, kpse_find_file_generic). */
export function candidateNames(name: string, format: FormatInfo): string[] {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const all = [...format.suffixes, ...format.altSuffixes];
  const hasKnown = all.some((s) => base.endsWith(s) && base.length > s.length);
  if (hasKnown) return [name];
  const withSuffix = format.suffixes.filter((s) => s.startsWith('.')).map((s) => name + s);
  if (format.suffixOnly) return withSuffix;
  // try_std_extension_first = t (TeX Live's default): suffixed names first, then the name as is.
  return [...withSuffix, name];
}

/**
 * Whether directory `dir` (absolute, no trailing slash) lies in path element `e`: kpathsea's
 * `match` (db.c). `//` inside the element matches any number of directories.
 */
export function dirMatches(dir: string, e: PathElement): boolean {
  const parts = e.dir.split(/\/{2,}/);
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!.replace(/\/+$/, '');
    if (i === 0) {
      if (!(dir === p || dir.startsWith(p + '/') || p === '')) return false;
      pos = p.length;
    } else {
      // Find p at a directory boundary at or after pos.
      let found = -1;
      for (let k = dir.indexOf('/' + p, pos); k >= 0; k = dir.indexOf('/' + p, k + 1)) {
        const end = k + 1 + p.length;
        if (end === dir.length || dir[end] === '/') {
          found = end;
          break;
        }
      }
      if (found < 0) return false;
      pos = found;
    }
  }
  return e.recursive ? true : pos === dir.length;
}

export interface KpseOptions {
  /** The working directory, `.`: default '/p'. */
  cwd?: string;
  /** Limit on directories visited by one disk search below a `//` element. */
  walkLimit?: number;
  /**
   * A TEXMFDBS tree's ls-R, already parsed, by the tree's engine path (`/t/1`): the caller keeps
   * parsed indexes between lookups (tools/biblify.ts). `undefined`: read and parse it through the
   * view, as without the option; null: the tree has none.
   */
  lsR?: (root: string) => LsRIndex | null | undefined;
}

/** kpathsea over a world view, with a generated texmf.cnf (engine paths). */
export class Kpse {
  readonly view: KpseView;
  readonly cnf: Cnf;
  readonly cwd: string;
  readonly walkLimit: number;
  readonly #lsR: KpseOptions['lsR'];
  #dbs: Array<{ root: string; index: LsRIndex }> | null = null;
  #dirsBelow = new Map<string, string[]>();

  constructor(view: KpseView, cnf: Cnf, options: KpseOptions = {}) {
    this.view = view;
    this.cnf = cnf;
    this.cwd = options.cwd ?? '/p';
    this.walkLimit = options.walkLimit ?? 5000;
    this.#lsR = options.lsR;
  }

  /** With another program name (TEXINPUTS.pdflatex …). Shares the parsed databases. */
  forProgram(progname: string, engine = ''): Kpse {
    const k = new Kpse(this.view, this.cnf.withProgram(progname, engine), { cwd: this.cwd, walkLimit: this.walkLimit, ...(this.#lsR ? { lsR: this.#lsR } : {}) });
    k.#dbs = this.#databases();
    return k;
  }

  /** The ls-R databases of TEXMFDBS, parsed on first use. */
  #databases(): Array<{ root: string; index: LsRIndex }> {
    if (this.#dbs) return this.#dbs;
    const dbs: Array<{ root: string; index: LsRIndex }> = [];
    for (const e of this.cnf.path('TEXMFDBS')) {
      const root = this.#abs(e.dir);
      const given = this.#lsR?.(root);
      if (given !== undefined) {
        if (given) dbs.push({ root, index: given });
        continue;
      }
      const bytes = this.view.read(`${root}/ls-R`);
      if (bytes) dbs.push({ root, index: parseLsR(new TextDecoder().decode(bytes)) });
    }
    return (this.#dbs = dbs);
  }

  #abs(dir: string): string {
    if (dir === '.' || dir === '') return this.cwd;
    if (dir.startsWith('./')) return `${this.cwd}/${dir.slice(2)}`;
    if (!dir.startsWith('/')) return `${this.cwd}/${dir}`;
    return dir.replace(/\/+$/, '') || '/';
  }

  /** The search path of a format, expanded. */
  searchPath(format: FormatInfo): PathElement[] {
    return this.cnf.path(format.variable).map((e) => ({ ...e, dir: this.#abs(e.dir) }));
  }

  /**
   * The file kpathsea would find for `name` (engine path), or null. With `all`, every match in
   * search order (`kpsewhich -all`).
   */
  find(name: string, format: FormatInfo = formatOfName(name), options: { all?: boolean } = {}): string[] {
    const found: string[] = [];
    const seen = new Set<string>();
    const push = (p: string) => {
      if (!seen.has(p)) {
        seen.add(p);
        found.push(p);
      }
    };
    const names = candidateNames(name, format);
    // Absolute or explicitly relative names are not searched for (kpathsea: absolute_p).
    if (name.startsWith('/') || name.startsWith('./') || name.startsWith('../')) {
      for (const n of names) {
        const p = this.#normalize(n.startsWith('/') ? n : `${this.cwd}/${n}`);
        if (p && this.view.kind(p) === 'file') {
          push(p);
          if (!options.all) return found;
        }
      }
      return found;
    }
    const dbs = this.#databases();
    for (const e of this.searchPath(format)) {
      const db = dbs.find((d) => e.dir === d.root || e.dir.startsWith(d.root + '/') || d.root.startsWith(e.dir + '/'));
      for (const n of names) {
        const slash = n.lastIndexOf('/');
        const base = n.slice(slash + 1);
        const sub = slash >= 0 ? n.slice(0, slash) : '';
        if (db) {
          for (const d of db.index.get(base) ?? []) {
            const dir = d === '' ? db.root : `${db.root}/${d}`;
            if (sub && !(dir === sub || dir.endsWith('/' + sub))) continue;
            const elementDir = sub ? dir.slice(0, dir.length - sub.length - 1) : dir;
            if (!dirMatches(elementDir, e)) continue;
            const p = `${dir}/${base}`;
            if (this.view.kind(p) !== 'file') continue; // a stale ls-R entry
            push(p);
            if (!options.all) return found;
          }
        } else if (!e.dbOnly) {
          for (const dir of e.recursive ? this.#dirsUnder(e.dir) : [e.dir]) {
            const p = this.#normalize(`${dir}/${n}`);
            if (p && this.view.kind(p) === 'file') {
              push(p);
              if (!options.all) return found;
            }
          }
        }
      }
    }
    return found;
  }

  /** The first match, or null. */
  findOne(name: string, format?: FormatInfo): string | null {
    return this.find(name, format)[0] ?? null;
  }

  #normalize(p: string): string | null {
    const out: string[] = [];
    for (const s of p.split('/')) {
      if (s === '' || s === '.') continue;
      if (s === '..') {
        if (out.length === 0) return null;
        out.pop();
      } else out.push(s);
    }
    return '/' + out.join('/');
  }

  /** `dir` and every directory below it (breadth first, bounded), for a `//` element without ls-R. */
  #dirsUnder(dir: string): string[] {
    const cached = this.#dirsBelow.get(dir);
    if (cached) return cached;
    const out: string[] = [];
    if (this.view.kind(dir) === 'dir') {
      const queue = [dir];
      while (queue.length && out.length < this.walkLimit) {
        const d = queue.shift()!;
        out.push(d);
        for (const n of this.view.list(d) ?? []) {
          if (n.startsWith('.')) continue;
          const c = `${d}/${n}`;
          if (this.view.kind(c) === 'dir') queue.push(c);
        }
      }
    }
    this.#dirsBelow.set(dir, out);
    return out;
  }
}
