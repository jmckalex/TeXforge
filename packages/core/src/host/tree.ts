/**
 * The TeX trees an engine reads (docs/10 §1): mounted as /t/0, /t/1, … in search order, each with a
 * fingerprint, plus the environment the engine needs (TEXMFCNF) and how to name each format on its
 * command line.
 *
 * A session's trees come from texdist's discovery (`distribution.ts`: the machine's TeX Live when
 * there is one, else the built-in tree), and its formats are built by the engine itself
 * (`format.ts`) and mounted as one more tree. `findTree()` is the older fixed choice kept for tests
 * that want mp-tikz-wasm's tree with its prebuilt `latex.fmt` (`$MPTIKZ_DIR/build/texmf`, default
 * `../mp-tikz-wasm`), its texmf.cnf moved from /texmf to /t/0 as the engine tests do.
 *
 * Tree files never change while a tree's fingerprint stands (docs/05 §2), so disk sources are
 * memoised once per process and shared by every session and every reference run.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DiskSource, DiskStat } from '../vfs/disk.ts';
import { NodeDisk } from '../vfs/disk.ts';
import type { FontTrees } from './font-maker.ts';
import { sourceRepoRoot } from './locate.ts';

/** The repository root (packages/core/src/host → ../../../..), for tests and `tf`; run-time code finds files through SessionResources. */
export const REPO_ROOT = sourceRepoRoot() ?? path.resolve('.');

/**
 * The formats a session uses: LaTeX for `pdflatex`, plain TeX with e-TeX for `pdftex`, LuaLaTeX's
 * for `lualatex` (built by tfluahbtex: it holds Lua bytecode) and plain LuaTeX's `luatex` (built by
 * tfluatex), XeTeX's `xelatex` and plain `xetex` (built by tfxetex), and `dvilatex`, TeX Live's
 * `latex.fmt`: LaTeX on pdfTeX in DVI mode, for the `latex` route (DVI, then dvips and Ghostscript).
 */
export type FormatKind = 'latex' | 'plain' | 'lualatex' | 'luatex' | 'xelatex' | 'xetex' | 'dvilatex';

/** What a format's engine writes: PDF, XeTeX's XDV, or DVI (`dvilatex`). */
export type OutputKind = 'pdf' | 'xdv' | 'dvi';

export function formatOutput(kind: FormatKind): OutputKind {
  return kind === 'dvilatex' ? 'dvi' : kind === 'xelatex' || kind === 'xetex' ? 'xdv' : 'pdf';
}

/**
 * The engine build a format is made by and used with: `tf<engine>.{mjs,wasm}`. `luametatex`
 * (ConTeXt LMTX's) makes no format of the trees: its runs are a ConTeXt session's
 * (EngineHostOptions.run).
 */
export type EngineKind = 'pdftex' | 'luatex' | 'xetex' | 'luametatex';

export function formatEngine(kind: FormatKind): EngineKind {
  return kind === 'lualatex' || kind === 'luatex' ? 'luatex' : kind === 'xelatex' || kind === 'xetex' ? 'xetex' : 'pdftex';
}

/**
 * The file an engine is loaded from, `tf<build>.{mjs,wasm}`: its kind's own, or `luahbtex`, LuaHBTeX
 * (LuaTeX with HarfBuzz, of kind `luatex`). Formats, luaotfload's cache tree and kept sessions are
 * keyed by the build's id, so the two builds never share them.
 */
export type EngineBuild = EngineKind | 'luahbtex';

/**
 * The build a format is made by and run with. LuaLaTeX's is LuaHBTeX, as TeX Live's (fmtutil.cnf:
 * `lualatex luahbtex language.dat,language.dat.lua lualatex.ini`), so fontspec's
 * `Renderer=HarfBuzz` works; `TEXFORGE_LUALATEX_BUILD=luatex` runs it on tfluatex instead
 * (measurements). The others' build is their kind's: plain LuaTeX's is tfluatex, as TeX Live's
 * `luatex` runs on the `luatex` binary (fmtutil.cnf: `luatex luatex language.def,language.dat.lua
 * luatex.ini`).
 */
export function formatBuild(kind: FormatKind, env: Readonly<Record<string, string | undefined>> = process.env): EngineBuild {
  if (kind === 'lualatex') return env.TEXFORGE_LUALATEX_BUILD === 'luatex' ? 'luatex' : 'luahbtex';
  return formatEngine(kind);
}

/** How a format is named on the engine's command line. */
export interface TexFormat {
  /** `-fmt=`: a name kpathsea finds, or an absolute engine path (`/t/6/pdflatex.fmt`). */
  fmt: string;
  /** `-progname=`: kpathsea's program name, which selects `TEXINPUTS.pdflatex` and the like. */
  progname: string;
}

export interface TexTree {
  /** For reports: 'texlive /usr/local/texlive/2025', 'builtin …', 'mptikz …'. */
  label: string;
  kind: 'texlive' | 'miktex' | 'builtin' | 'settings' | 'mptikz' | 'test';
  /** Mounted at /t/0, /t/1, … */
  disks: DiskSource[];
  fingerprints: string[];
  /** One fingerprint for the whole set: what formats and boot states are cached against. */
  fingerprint: string;
  /** Added to the engine's environment (TEXMFCNF). */
  env: Record<string, string>;
  /** The formats available on these trees, once built (format.ts) or prebuilt. */
  formats: Partial<Record<FormatKind, TexFormat>>;
  /**
   * Files a format build finds in its working directory, ahead of the trees: the built-in tree's
   * `web2c/format-config/` (a `language.dat` naming US English only), as mp-tikz-wasm builds its
   * formats. Absent for TeX Live, whose own `language.dat` is used.
   */
  formatConfig?: Record<string, Uint8Array>;
  /**
   * The same trees with TeXforge's configuration (/t/0) at the default shell-escape level, when
   * these trees' level is another (distribution.ts). Formats are built on it and keyed by its
   * fingerprint, and LuaLaTeX's font cache is made with it and kept under it (`formatTreeOf`): the
   * level changes what a run may start, never what a format or a font cache holds (a format built
   * at each level is the same, byte for byte; TeX Live, too, builds its formats once for every
   * level), so a project that turns shell escape on or off shares them instead of making its own.
   * Absent: these trees are at the default level.
   */
  formatBase?: TexTree;
  /** texdist's TreeSet, when the trees came from it (opaque here: core does not import texdist). */
  treeSet?: unknown;
  /**
   * The computer's font folders, mounted after the TeX trees for LuaLaTeX and named by OSFONTDIR
   * (docs/10 §5; texdist's system-fonts.ts): their host paths, and a fingerprint of the font files
   * in them (names, sizes, times), walked when first asked. Absent: none is mounted.
   */
  systemFonts?: { dirs: readonly string[]; fingerprint(): string };
  /**
   * XeTeX's fonts, in engine paths (xetex-var.ts `withXeTeXSupport`): the TeX trees' font
   * directories fontconfig lists, and the computer's font folders mounted (with their host paths).
   */
  xetexFonts?: { treeDirs: string[]; folders: Array<{ engine: string; host: string }> };
  /**
   * TeX Live's variable font caches outside the trees (texdist font-caches.ts): host directories
   * of PK and TFM files native runs made from Metafont sources. `env` names them to the engines
   * (PKFONTS, TFMFONTS), which read them as files outside the project; the session allows them
   * whatever the project's outside setting, and looks at them again after a font was missing.
   */
  fontCaches?: readonly string[];
  /**
   * The Metafont source native TeX Live would make a font from (metafont.ts `metafontSourceOf`,
   * looked up in the trees' ls-R), or null: whether a missing font is one TeXforge cannot make.
   * Absent: not known (no such diagnostic is made).
   */
  metafontSource?: (name: string) => string | null;
  /**
   * MiKTeX's trees: the package of its repository that has a file of this name (texdist
   * `MiKTeXPackages`, from MiKTeX's package database), or null; for the advice on a missing file
   * (conductor.ts `missingAdvice`). Absent for other trees.
   */
  miktexPackage?: (name: string) => string | null;
  /**
   * TeX Live's folders on this computer (texdist `TreeSet.texLiveDirs`): its trees, variable trees
   * and font caches, host paths, none inside another. Ghostscript on the dvips route may read them
   * (dvips/ghostscript.ts). Absent or empty: not TeX Live's trees.
   */
  texLiveDirs?: readonly string[];
  /**
   * What making a missing font with TeXforge's own Metafont needs of these trees (font-maker.ts):
   * the trees whole, where a file is, and TeXforge's own font cache. Made when first asked for.
   * Absent: no own font cache (no font is made).
   */
  metafont?: () => FontTrees;
  /** TeXforge's own font cache, a host directory (`<data>/texmf-var/fonts`; distribution.ts `ownFontCache`). */
  fontCache?: string;
}

/**
 * Font programs and their metrics, whose bytes MemoDisk does not keep.
 */
const FONT_FILE = /\.(otf|ttf|ttc|otc|pfb|pfa|afm|dfont)$/i;

/**
 * A read-only source whose answers are kept forever: for trees, which cannot change.
 *
 * Names are matched exactly, whatever the host's file system does: a path resolves only if each
 * of its components is in its parent's listing. On the case-insensitive file systems of macOS
 * and Windows, kpathsea's search for `ls-r` (it reads both `ls-r` and `ls-R`, and tells them apart
 * by inode, which the engine's file system does not give) would otherwise find `ls-R` twice and
 * read each tree's index twice: 140 ms of a TeX Live boot (handover/session-beta.md). Exact
 * names also make a tree behave the same on every platform.
 *
 * The bytes of font files (OpenType, TrueType, Type 1 and their metrics) are not kept: making
 * LuaLaTeX's names database reads every one of them in TeX Live (1.8 GB), once, and keeping them
 * held that much for the life of the core process. A session's VFS keeps what its runs read, so a
 * font a document embeds is read from disk once per session.
 */
export class MemoDisk implements DiskSource {
  readonly base: DiskSource;
  readonly #stat = new Map<string, DiskStat | null>();
  readonly #read = new Map<string, Uint8Array | null>();
  readonly #list = new Map<string, string[] | null>();
  readonly #names = new Map<string, Set<string> | null>();
  readonly #patches: Map<string, Uint8Array>;

  constructor(base: DiskSource, patches: Record<string, Uint8Array> = {}) {
    this.base = base;
    this.#patches = new Map(Object.entries(patches));
  }

  /** Whether every component of `rel` is in its parent's listing, as spelt. */
  #exact(rel: string): boolean {
    if (rel === '' || this.#patches.has(rel)) return true;
    const i = rel.lastIndexOf('/');
    const parent = i < 0 ? '' : rel.slice(0, i);
    if (parent !== '' && this.stat(parent)?.kind !== 'dir') return false;
    let names = this.#names.get(parent);
    if (names === undefined) {
      const l = this.list(parent);
      this.#names.set(parent, (names = l ? new Set(l) : null));
    }
    return names?.has(rel.slice(i + 1)) ?? false;
  }

  stat(rel: string): DiskStat | null {
    const p = this.#patches.get(rel);
    if (p) return { kind: 'file', size: p.length, mtime: 0 };
    let s = this.#stat.get(rel);
    if (s === undefined) this.#stat.set(rel, (s = this.#exact(rel) ? this.base.stat(rel) : null));
    return s;
  }

  read(rel: string): Uint8Array | null {
    const p = this.#patches.get(rel);
    if (p) return p;
    let r = this.#read.get(rel);
    if (r !== undefined) return r;
    r = this.#exact(rel) ? this.base.read(rel) : null;
    // A file that is there and could not be read is not kept: it is read again when asked again
    // (a new session's VFS, once the user has made it readable).
    if (r === null && this.failure(rel) !== null) return null;
    if (!(r && FONT_FILE.test(rel))) this.#read.set(rel, r);
    return r;
  }

  failure(rel: string): string | null {
    return this.#patches.has(rel) ? null : (this.base.failure?.(rel) ?? null);
  }

  list(rel: string): string[] | null {
    let l = this.#list.get(rel);
    if (l === undefined) this.#list.set(rel, (l = rel === '' || this.#exact(rel) ? this.base.list(rel) : null));
    return l;
  }
}

/**
 * Directories of a TeX Live tree that pdfTeX, BibTeX and makeindex never search: no kpathsea
 * variable they use (TEXINPUTS, TFMFONTS, VFFONTS, T1FONTS, ENCFONTS, TEXFONTMAPS, BIBINPUTS,
 * BSTINPUTS, INDEXSTYLE, …) names them; they are TEXDOCS, TEXSOURCES, T4HTINPUTS, AFMFONTS and
 * MFINPUTS. The engine is given the tree's ls-R without their entries: 29% of TeX Live's
 * texmf-dist index, 25 ms of every boot.
 */
export const PDFTEX_INDEX_EXCLUDES = ['doc', 'source', 'tex4ht', 'fonts/afm', 'fonts/source'];

/** LuaTeX's: the same less fonts/afm (luaotfload loads a Type 1 font through its AFM file). */
export const LUATEX_INDEX_EXCLUDES = ['doc', 'source', 'tex4ht', 'fonts/source'];

/**
 * pdfTeX's list serves XeTeX too: XeTeX and xdvipdfmx search no AFM files, and nothing they search
 * (OPENTYPEFONTS, TTFONTS, MISCFONTS for TECkit's mappings, CMAPFONTS, dvipdfmx's maps and
 * configuration) lies in the directories left out. XeTeX finds fonts by name through fontconfig,
 * which lists its directories itself (xetex-var.ts).
 */
export function indexExcludes(engine: EngineKind): readonly string[] {
  return engine === 'luatex' ? LUATEX_INDEX_EXCLUDES : PDFTEX_INDEX_EXCLUDES;
}

/**
 * An ls-R without the entries of the directories `excludes` (relative to the tree): every
 * directory section (`./a/b:` and the names after it) whose directory is one of them or below one
 * is dropped. Everything else is kept byte for byte, in order.
 */
export function filterIndex(lsr: Uint8Array, excludes: readonly string[]): Uint8Array {
  const text = Buffer.from(lsr.buffer, lsr.byteOffset, lsr.byteLength).toString('latin1');
  const out: string[] = [];
  let skip = false;
  let start = 0;
  const excluded = (dir: string) => excludes.some((x) => dir === `./${x}` || dir.startsWith(`./${x}/`));
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    if (line.endsWith(':') && (line.startsWith('./') || line.startsWith('/'))) skip = excluded(line.slice(0, -1));
    if (!skip) out.push(line);
    start = end + 1;
  }
  const joined = out.join('\n') + (text.endsWith('\n') ? '\n' : '');
  return new Uint8Array(Buffer.from(joined, 'latin1'));
}

const memo = new Map<string, MemoDisk>();

/** One MemoDisk per key for the life of the process (key: the tree's fingerprint and place). */
export function memoised(key: string, make: () => DiskSource): MemoDisk {
  let d = memo.get(key);
  if (!d) {
    const made = make();
    memo.set(key, (d = made instanceof MemoDisk ? made : new MemoDisk(made)));
  }
  return d;
}

let cached: TexTree | null | undefined;

/** Where mp-tikz-wasm's tree is, or null when it is not built on this machine. */
export function treeRoot(): string | null {
  const dir = process.env.TEXFORGE_TEXMF ?? path.join(process.env.MPTIKZ_DIR ?? path.resolve(REPO_ROOT, '../mp-tikz-wasm'), 'build/texmf');
  return fs.existsSync(path.join(dir, 'web2c/latex.fmt')) && fs.existsSync(path.join(dir, 'web2c/texmf.cnf')) ? dir : null;
}

/** mp-tikz-wasm's tree with its own formats, memoised for the process; null if there is none. */
export function findTree(): TexTree | null {
  if (cached !== undefined) return cached;
  const root = treeRoot();
  if (!root) return (cached = null);
  // kpathsea's case-insensitive fallback (texmf_casefold_search, on in TeX Live) lists the
  // directory after every miss: with `.` first in every path, that is a listing of /p for each
  // package a document loads, the first one during boot. The journal must record a listing (a file
  // created in the project could match), so any new name in the project folder, including the
  // first generation's `.aux`, would invalidate everything back to boot. Off, as it is in effect
  // on the case-insensitive file systems of macOS and Windows. (Found in M4; docs/05 §5.) texdist's
  // generated texmf.cnf sets the same.
  const cnf =
    fs
      .readFileSync(path.join(root, 'web2c/texmf.cnf'), 'utf8')
      .replaceAll('/texmf-local', '/t/local')
      .replaceAll('/texmf-var', '/v')
      .replaceAll('/texmf', '/t/0')
      .replace(/^texmf_casefold_search\s*=.*$/m, '') + '\ntexmf_casefold_search = 0\n';
  const disk = new MemoDisk(new NodeDisk(root), { 'web2c/texmf.cnf': new TextEncoder().encode(cnf) });
  const st = fs.statSync(path.join(root, 'ls-R'));
  const fingerprint = `mptikz:${st.size}:${Math.floor(st.mtimeMs)}`;
  return (cached = {
    label: `mptikz ${root}`,
    kind: 'mptikz',
    disks: [disk],
    fingerprints: [fingerprint],
    fingerprint,
    env: { TEXMFCNF: '/t/0/web2c' },
    // The tree has no pdftex.fmt; e-TeX's format is plain TeX with e-TeX's extensions.
    formats: { latex: { fmt: 'latex', progname: 'latex' }, plain: { fmt: 'etex', progname: 'etex' } },
  });
}

/** The trees with one more mounted after them, holding a format: `name.fmt` at its root. */
/** The trees formats are built on and font caches are kept for (`TexTree.formatBase`). */
export function formatTreeOf(tree: TexTree): TexTree {
  return tree.formatBase ?? tree;
}

/**
 * `tree` (formats mounted) at the default shell-escape level: its `formatBase` with the same
 * formats mounted at the same places. For runs that make what every level shares (LuaLaTeX's
 * seeding run, luatex-var.ts). `tree` itself when it is at the default level.
 */
export function atFormatBase(tree: TexTree): TexTree {
  const b = tree.formatBase;
  if (!b || tree.disks.length < b.disks.length) return tree;
  const more = tree.fingerprints.slice(b.disks.length);
  return {
    ...b,
    disks: [...b.disks, ...tree.disks.slice(b.disks.length)],
    fingerprints: [...b.fingerprints, ...more],
    fingerprint: [b.fingerprint, ...more].join('+'),
    formats: { ...tree.formats },
  };
}

export function withFormat(tree: TexTree, kind: FormatKind, disk: DiskSource, name: string, fingerprint: string): TexTree {
  const n = tree.disks.length;
  return {
    ...tree,
    disks: [...tree.disks, disk],
    fingerprints: [...tree.fingerprints, fingerprint],
    fingerprint: `${tree.fingerprint}+${fingerprint}`,
    formats: { ...tree.formats, [kind]: { fmt: `/t/${n}/${name}.fmt`, progname: name } },
  };
}

/** The process environment the engine is given (copied into its memory at start). */
export function texEnvironment(now: number, tree?: TexTree): Record<string, string> {
  return {
    SOURCE_DATE_EPOCH: String(now),
    FORCE_SOURCE_DATE: '1',
    HOME: '/home',
    LANG: 'C',
    TEXMFCNF: '/t/0/web2c',
    ...(tree?.env ?? {}),
  };
}

export interface ArgsOptions {
  /** `-synctex=-1`: SyncTeX uncompressed to `<job>.synctex(busy)`, split by page (docs/08 §6). */
  synctex?: boolean;
  /** The engine; default pdfTeX. */
  engine?: EngineKind;
  /** pdfTeX's output: PDF (the default) or DVI (`-output-format=dvi`, the `latex` route). */
  dvi?: boolean;
  /** The interaction mode; default `nonstopmode`. */
  interaction?: string;
  /** `-halt-on-error` (a TikZ figure job, figures/job.ts). */
  haltOnError?: boolean;
}

/**
 * The engine's command line for a document. `-no-parse-first-line`: the main file is never read
 * whole at boot (handover/engine-wasm.md). LuaTeX never parses the first line and does not know
 * the option (it prints "unrecognized option"), so it is left out there (handover/engine-luatex.md).
 * XeTeX writes XDV (`-no-pdf`, as `xelatex` does before it hands the file to xdvipdfmx); it has
 * no `-output-format`. pdfTeX writes DVI for the `latex` route (`-output-format=dvi`, as TeX Live's
 * `latex` does: its format already says `\pdfoutput=0`).
 */
export function engineArgs(format: TexFormat, main: string, jobname: string, o: ArgsOptions = {}): string[] {
  return [
    `-fmt=${format.fmt}`,
    `-progname=${format.progname}`,
    `-interaction=${o.interaction ?? 'nonstopmode'}`,
    ...(o.haltOnError ? ['-halt-on-error'] : []),
    ...(o.engine === 'luatex' ? [] : ['-no-parse-first-line']),
    ...(o.engine === 'xetex' ? ['-no-pdf'] : [`-output-format=${o.dvi ? 'dvi' : 'pdf'}`]),
    ...(o.synctex ? ['-synctex=-1'] : []),
    `-jobname=${jobname}`,
    main,
  ];
}
