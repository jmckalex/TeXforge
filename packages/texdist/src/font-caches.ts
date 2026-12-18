/**
 * TeX Live's variable font caches (docs/10 §1a): where native TeX Live keeps the bitmaps (PK) and
 * metrics (TFM) that `mktexpk` and `mktextfm` made from Metafont sources, for fonts that have no
 * other form (`bbm10`, the LH Cyrillic fonts, …). TeXforge never makes them (no native program
 * runs to make a file), but it finds the ones a native run has made, where native TeX looks.
 *
 * Where that is, kpathsea says: `kpsewhich -show-path=pk` and `-show-path=tfm`, asked once at
 * discovery with the variables that move the answer (TEXMFVAR, VARTEXFONTS, PKFONTS, …) taken from
 * the environment, as native TeX would see them. Of the directories named, those inside a tree
 * TeXforge already mounts are searched there; the others (the user's TEXMFVAR and TEXMFCONFIG,
 * VARTEXFONTS, as a rule) are the caches. They have no ls-R and change while TeXforge runs, so
 * they are not mounted as trees (whose files never change while their fingerprint stands, and
 * whose fingerprints key the formats): the engines name them by host path, which reaches them as
 * files outside the project, journalled and watched like any other, so a font made while the
 * session runs is found at the next run (docs/03 "Files outside the project").
 *
 * The engines are told through their environment, not the generated texmf.cnf, so that the trees'
 * fingerprints, and with them every cached format, stay as they were: `PKFONTS` and `TFMFONTS`
 * each begin with a separator, which kpathsea fills with texmf.cnf's value (its default
 * expansion), so the caches are searched after everything the trees hold.
 */
import type { TexLiveInstall } from './discover.ts';
import type { HostEnv } from './platform.ts';

/** The variables `kpsewhich -show-path=pk|tfm` depends on, passed to it from the environment when set. */
export const FONT_CACHE_ENV = [
  'HOME',
  'TEXMFROOT',
  'TEXMFCNF',
  'TEXMF',
  'TEXMFDOTDIR',
  'TEXMFAUXTREES',
  'TEXMFHOME',
  'TEXMFVAR',
  'TEXMFCONFIG',
  'TEXMFSYSVAR',
  'TEXMFSYSCONFIG',
  'TEXMFLOCAL',
  'TEXMFDIST',
  'TEXMFMAIN',
  'VARTEXFONTS',
  'PKFONTS',
  'TEXPKS',
  'GLYPHFONTS',
  'TEXFONTS',
  'TFMFONTS',
];

export interface FontCaches {
  /** Directories holding PK files (`…/fonts/pk`, modes below), host paths, in kpathsea's order. */
  pk: string[];
  /** Directories holding TFM files (`…/fonts/tfm`), host paths, in kpathsea's order. */
  tfm: string[];
  /**
   * TeX Live's variable trees, TEXMFVAR, TEXMFCONFIG, TEXMFSYSVAR and TEXMFSYSCONFIG, as kpathsea
   * expands them (host paths, existing ones): with the trees, the folders a native program may read
   * (`TreeSet.texLiveDirs`).
   */
  vars: string[];
  /**
   * TeXforge's own font cache (`<data>/texmf-var/fonts`), where it makes what is missing with its
   * own Metafont (core font-maker.ts), in TeX Live's layout: its `pk` and `tfm` are the last of
   * `pk` and `tfm` above. Absent: none.
   */
  own?: string;
}

export const NO_FONT_CACHES: FontCaches = { pk: [], tfm: [], vars: [] };

/**
 * The name under the own cache's `pk` that PKFONTS gives after the program's base resolution and
 * mode, `<own>/pk/.request-$MAKETEX_BASE_DPI-$MAKETEX_MODE`: it never exists, but a search for a
 * missing bitmap looks for it, so the engine's or dvips's journal tells TeXforge what mktexpk would
 * be told (core metafont.ts `pkRequestOf`). One name, in a folder that is there (`<own>/pk` is
 * made when the distribution is opened): a file system that stops at the first missing folder
 * still looks at it. kpathsea's `//` searches skip names that begin with a dot.
 */
export const FONT_REQUEST_DIR = '.request';

/** The caches with TeXforge's own (`root`) after TeX Live's. */
export function withOwnFontCache(c: FontCaches, root: string): FontCaches {
  const r = root.replace(/\/+$/, '');
  return { pk: [...c.pk.filter((d) => d !== `${r}/pk`), `${r}/pk`], tfm: [...c.tfm.filter((d) => d !== `${r}/tfm`), `${r}/tfm`], vars: c.vars, own: r };
}

const VAR_TREES = ['TEXMFVAR', 'TEXMFCONFIG', 'TEXMFSYSVAR', 'TEXMFSYSCONFIG'];

/**
 * The directories of a search path as kpathsea printed it (`-show-path`), without `!!`, the
 * trailing slashes and, for PK, a trailing `/modeless` (the mode is put back in `fontCacheEnv`).
 * Relative elements (`.`) are left out.
 */
export function showPathDirs(out: string, kind: 'pk' | 'tfm', separator: ':' | ';' = ':'): string[] {
  const dirs: string[] = [];
  for (const raw of out.trim().split(/\r?\n/)[0]?.split(separator) ?? []) {
    let d = raw.trim().replace(/^!!/, '');
    if (!d.startsWith('/')) continue;
    d = d.replace(/\/+$/, '');
    if (kind === 'pk') d = d.replace(/\/modeless$/, '');
    if (d && !dirs.includes(d)) dirs.push(d);
  }
  return dirs;
}

/** Whether `p` is `dir` or below it. */
function within(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
}

/**
 * The font caches of an installation: the PK and TFM directories kpathsea searches that lie in no
 * tree of `treeDirs` (the trees TeXforge mounts). Asked of `kpsewhich` with the variables of
 * FONT_CACHE_ENV that are set; without a kpsewhich that runs, from the installation's texmf.cnf as
 * TeXforge reads it. A directory whose name kpathsea would read as more than a directory (`:`, `;`,
 * braces, `$`, `,`) is left out. Windows: none (the engines' paths are POSIX).
 */
export function findFontCaches(host: HostEnv, texlive: TexLiveInstall, treeDirs: readonly string[]): FontCaches {
  if (host.platform === 'win32') return NO_FONT_CACHES;
  const kpsewhich = texlive.binDir ? host.path.join(texlive.binDir, 'kpsewhich') : null;
  const env: Record<string, string> = {};
  for (const v of FONT_CACHE_ENV) {
    const x = v === 'HOME' ? (host.env.HOME ?? host.home) : host.env[v];
    if (x !== undefined && x !== '') env[v] = x;
  }
  const ask = (kind: 'pk' | 'tfm'): string[] => {
    const out = kpsewhich && host.fs.stat(kpsewhich)?.kind === 'file' ? (host.run?.(kpsewhich, [`-show-path=${kind}`], env) ?? null) : null;
    if (out !== null && out.trim() !== '') return showPathDirs(out, kind);
    const elements = texlive.cnf.path(kind === 'pk' ? 'PKFONTS' : 'TFMFONTS');
    return showPathDirs(elements.map((e) => e.dir).join(':'), kind);
  };
  const keep = (dirs: string[]) => dirs.filter((d) => !/[:;{},$]/.test(d) && !treeDirs.some((t) => within(d, t)));
  // The variable trees: one question, the values joined by a character no TeX Live path holds.
  const expanded = kpsewhich && host.fs.stat(kpsewhich)?.kind === 'file' ? (host.run?.(kpsewhich, [`-expand-var=${VAR_TREES.map((v) => `$${v}`).join('|')}`], env) ?? null) : null;
  const values = expanded !== null && expanded.trim() !== '' ? expanded.trim().split('|') : VAR_TREES.map((v) => (texlive.cnf.value(v) ?? '').replace(/^~(?=\/|$)/, host.home));
  const vars = [...new Set(values.map((v) => v.trim().replace(/\/+$/, '')))].filter((v) => v.startsWith('/') && !/[:;{},$]/.test(v) && host.fs.stat(v)?.kind === 'dir');
  return { pk: keep(ask('pk')), tfm: keep(ask('tfm')), vars };
}

/**
 * The engines' environment for the caches: `PKFONTS` and `TFMFONTS` after texmf.cnf's own (a
 * leading separator). A PK directory in TeX Live's layout (`…/pk`) is searched by mode as
 * texmf.cnf's own PKFONTS is (`{$MAKETEX_MODE,modeless}`: the mode the engine or dvips set, all
 * modes when none is set); any other, whole. With an own cache, PKFONTS ends in FONT_REQUEST_DIR.
 */
export function fontCacheEnv(c: FontCaches): Record<string, string> {
  const env: Record<string, string> = {};
  const request = c.own ? [`${c.own}/pk/${FONT_REQUEST_DIR}-$MAKETEX_BASE_DPI-$MAKETEX_MODE`] : [];
  if (c.pk.length > 0) env.PKFONTS = ':' + [...c.pk.map((d) => (d.endsWith('/pk') ? `${d}/{$MAKETEX_MODE,modeless}//` : `${d}//`)), ...request].join(':');
  if (c.tfm.length > 0) env.TFMFONTS = ':' + c.tfm.map((d) => `${d}//`).join(':');
  return env;
}
