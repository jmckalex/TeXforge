/**
 * LuaTeX's writable cache tree /v (docs/04 §4.2 and §10; handover/engine-luatex.md, "The cold font
 * cache"): luaotfload's names database and one cache file per font face it has loaded, and its
 * configuration. One directory per engine build (LuaLaTeX's: tfluahbtex; plain LuaTeX's: tfluatex,
 * so the two never share one) and tree fingerprint under the data directory,
 * `<data>/texmf-var/luatex/<key>/`, shared by every session and export (and by other processes:
 * NodeDisk writes a file whole under a temporary name and renames it):
 *
 *   texmf-config/luaotfload/luaotfload.conf   found through $XDG_CONFIG_HOME (engine-host.ts)
 *   texmf-seed/luaotfload/luaotfload.conf     the same for the seeding run (update-live on)
 *   texmf-var/luatex-cache/generic/names/     the names database: the trees' fonts and the computer's
 *   texmf-var/luatex-cache/generic/fonts/otl/ <face>.lua and .luc, one pair per face loaded
 *   texforge-luatex-var.json                  written when seeding has finished
 *
 * The tree is written only by preparation jobs: seeding (`LuaVarSeed`), the faces made elsewhere
 * (`buildLuaFaces`), and `prepareLuaVar`'s configurations, each through `luaVarPrepDisk`. A
 * document's runs see it through `luaVarDisk`, the directory read with the session's own writes
 * over it in memory (vfs/disk.ts `OverlayDisk`): what luaotfload saves in a document's run serves
 * that session and goes no further. /v is never journalled and never rolled back (vfs.ts). A cache
 * file is valid in any world (M9 checked that a cold and a warm run give the same .pdf, .aux and
 * .toc), and luaotfload compares the font file's time and size, which the journal does see.
 *
 * Seeded once, when the trees are first prepared for LuaLaTeX (`LuaVarSeed`): a hello document
 * with fontspec and unicode-math builds the names database and the caches of Latin Modern and
 * Latin Modern Math. Plain LuaTeX's format has no luaotfload: its tree is seeded (`PLAIN_SEED_DOC`,
 * under the plain format) only once a document loads luaotfload (session.ts `#ready`). A face a
 * document loads for the first time is made in the tree by a `luaface` job (`buildLuaFaces`, in a
 * worker: conductor/face-work.ts), and meanwhile, when the session is alone, by its own run into
 * the session's view; while
 * one is built the slice cannot be interrupted (up to 0.9 s a face of TeX Live's, 2.6 s for a large
 * CJK collection or the emoji font of macOS), and the session says so (`CacheWatch`).
 *
 * The computer's font folders are mounted after the trees (OSFONTDIR; TexTree.systemFonts), and
 * their fonts are in the names database too. The directory's key does not depend on them (a font
 * installed must not cost the formats and every face's cache); the manifest records the
 * fingerprint of the font files the database was made from, and when it differs from the
 * folders' as they are now, one run brings the database up to date before the document's first
 * (`luaVarState`, `REFRESH_DOC`): luaotfload reads only the fonts that are new or changed, and
 * drops the ones that are gone.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DiskSource, DiskStat, WritableDisk } from '../vfs/disk.ts';
import { MemoryDisk, NodeDisk, OverlayDisk } from '../vfs/disk.ts';
import { EngineHost, FACE_CACHE_PATH } from './engine-host.ts';
import type { DiagRecord } from './engine-host.ts';
import type { SessionResources } from './resources.ts';
import type { TexTree } from './tree.ts';
import { atFormatBase, formatTreeOf } from './tree.ts';

/**
 * Bump when the layout or the configuration changes. 2: a fresh directory, made only by the
 * preparation (document runs write the cache tree only in their own session's view).
 */
export const LUATEX_VAR_VERSION = 2;
export const LUATEX_VAR_MANIFEST = 'texforge-luatex-var.json';
export const LUAOTFLOAD_CONF_PATH = 'texmf-config/luaotfload/luaotfload.conf';
export const LUAOTFLOAD_SEED_CONF_PATH = 'texmf-seed/luaotfload/luaotfload.conf';

/**
 * luaotfload's configuration. `scan-local = false` is TeX Live's default, written down so that no
 * other configuration (a user's TEXMFHOME) can turn it on: luaotfload then refuses to save its
 * names database ("table contains local entries") and builds it again at every run.
 * `update-live = false`: a font name the database lacks is an error at once, not a rescan of every
 * font directory (the trees cannot change under one fingerprint, so a rescan never finds more);
 * otherwise each keystroke of a half-typed `\setmainfont{…}` would walk the trees again. It also
 * stops luaotfload from making the database when there is none, so the seeding run has its own
 * configuration without it (`LUAOTFLOAD_SEED_CONF`).
 * `resolver = normal`: no lookup cache. luaotfload's default ("cached") loads a table of resolved
 * requests at the start of a run and writes it back whole at the end, so what a run looks up in the
 * trees depends on which runs ended before it (a run restored to before a lookup writes the table
 * without that entry). The journal of a run must not depend on that. No oracle failure was traced
 * to it alone (the one first blamed on it was a font cache built in the session's run, which
 * `EngineHost.cacheInvalidation` handles); it is off because it is state carried between runs
 * outside the checkpoints, and a lookup in the in-memory database costs little.
 */
export const LUAOTFLOAD_CONF = '; TeXforge (packages/core/src/host/luatex-var.ts)\n[db]\n  scan-local = false\n  update-live = false\n[run]\n  resolver = normal\n';
export const LUAOTFLOAD_SEED_CONF = '; TeXforge (packages/core/src/host/luatex-var.ts): seeding\n[db]\n  scan-local = false\n';

/** The formats a LuaTeX cache tree serves: LuaLaTeX's, or plain LuaTeX's (each build has a tree of its own). */
export type LuaFormat = 'lualatex' | 'luatex';

/** How the status line and messages name the engine of a LuaTeX format. */
export function luaWho(format: LuaFormat): 'LuaLaTeX' | 'LuaTeX' {
  return format === 'luatex' ? 'LuaTeX' : 'LuaLaTeX';
}

/** The trees' fingerprint without the formats mounted on them (format.ts `mountFormat`). */
export function baseFingerprint(tree: Pick<TexTree, 'fingerprint'>): string {
  return tree.fingerprint.split('+').filter((s) => !s.startsWith('fmt:')).join('+');
}

/**
 * Where a tree's cache tree is: `<data>/texmf-var/luatex/<key>`, keyed by the engine's build and the
 * trees (with or without formats mounted: the same directory; at any shell-escape level: the
 * default level's, `TexTree.formatBase`).
 */
export function luaVarDir(resources: Pick<SessionResources, 'dataDir'>, tree: Pick<TexTree, 'fingerprint' | 'formatBase'>, buildId: string): string {
  const key = createHash('sha256').update(`texforge-luatex-var ${LUATEX_VAR_VERSION}\n${buildId}\n${baseFingerprint(tree.formatBase ?? tree)}\n`).digest('hex').slice(0, 32);
  return path.join(resources.dataDir, 'texmf-var', 'luatex', key);
}

/** Make the directory and its configurations (idempotent). */
export function prepareLuaVar(dir: string): void {
  fs.mkdirSync(path.join(dir, 'texmf-var'), { recursive: true });
  for (const [rel, text] of [[LUAOTFLOAD_CONF_PATH, LUAOTFLOAD_CONF], [LUAOTFLOAD_SEED_CONF_PATH, LUAOTFLOAD_SEED_CONF]] as const) {
    const conf = path.join(dir, ...rel.split('/'));
    try {
      if (fs.readFileSync(conf, 'utf8') === text) continue;
    } catch {
      // not there yet
    }
    fs.mkdirSync(path.dirname(conf), { recursive: true });
    const tmp = `${conf}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, conf);
  }
}

export interface LuaVarManifest {
  version: number;
  engine: string;
  fingerprint: string;
  /** The fingerprint of the computer's font files the names database was last brought up to date with (TexTree.systemFonts). */
  fonts?: string;
  seededMs: number;
  seeded: string;
  /** When the names database was last brought up to date with the computer's fonts, and how long it took. */
  refreshed?: string;
  refreshedMs?: number;
}

function readManifest(dir: string): LuaVarManifest | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, LUATEX_VAR_MANIFEST), 'utf8')) as LuaVarManifest;
    return m.version === LUATEX_VAR_VERSION ? m : null;
  } catch {
    return null;
  }
}

export function luaVarSeeded(dir: string): boolean {
  return readManifest(dir) !== null;
}

/**
 * What the cache tree needs before a document runs: nothing (`ready`), seeding (`unseeded`), or
 * its names database brought up to date with the computer's fonts (`fonts-changed`: `fonts`, the
 * font files' fingerprint now, is not the one it was made from). `fonts` null: no font folder is
 * mounted.
 */
export function luaVarState(dir: string, fonts: string | null): 'ready' | 'unseeded' | 'fonts-changed' {
  const m = readManifest(dir);
  if (!m) return 'unseeded';
  return fonts !== null && m.fonts !== fonts ? 'fonts-changed' : 'ready';
}

/**
 * What a face's cache is made from: luaotfload's `otf.load(file, sub, instance)`, whose cache is
 * `fonts/otl/<face>.luc` with `face` = cleanname(the file's name without its suffixes, then `-sub`).
 */
export interface FaceRequest {
  /** The cache's name. */
  face: string;
  /** The font file, an engine path (`/t/3/fonts/opentype/…/EBGaramond-Regular.otf`). */
  file: string;
  /** The face in a collection (a `.ttc`'s index), or null for a font file of one face. */
  sub: number | null;
}

/** luaotfload's `containers.cleanname`: ASCII lower case, every run of other than letters, digits and bytes from 128 one `-`. */
export function luaCleanName(name: string): string {
  return name.replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[^A-Za-z0-9\u0080-\uffff]+/g, '-');
}

/** A font program luaotfload loads (OpenType, TrueType, their collections). */
export const FACE_FILE = /\.(otf|ttf|ttc|otc|dfont)$/i;

/**
 * The request a missing cache `face` was looked for by, from the font file `otf.load` looked at
 * just before (`lfs.attributes(filename)`, then the cache): null when the face is not that file's
 * (or names an instance of a variable font, which is not made elsewhere).
 */
export function faceRequest(face: string, file: string | null): FaceRequest | null {
  if (!file || !FACE_FILE.test(file)) return null;
  // `file.removesuffix` twice: of the path, then of its base name (otf.load).
  const drop = (n: string): string => n.replace(/\.[^./]+$/, '');
  const base = drop(file).split('/').pop() ?? '';
  const name = luaCleanName(drop(base));
  if (face === name) return { face, file, sub: null };
  const sub = face.startsWith(`${name}-`) ? face.slice(name.length + 1) : null;
  if (sub !== null && /^(?:0|[1-9]\d{0,4})$/.test(sub) && /\.(ttc|otc|dfont)$/i.test(file)) return { face, file, sub: Number(sub) };
  return null;
}

/**
 * Make the caches of `faces` in the cache tree `dir`, as the runs that load them would (prepare's
 * worker: luaotfload's own `otf.load`, the session's configuration and clock), so that a session's
 * run never builds one in the thread that serves every window. Returns the faces whose cache file
 * is there afterwards.
 */
export async function buildLuaFaces(o: { tree: TexTree; dir: string; engineDir: string; now: number; faces: FaceRequest[]; format?: LuaFormat }): Promise<string[]> {
  const lua =
    '-- TeXforge (packages/core/src/host/luatex-var.ts): the caches of these faces, as their first run would make them\n' +
    'local otf = fonts and fonts.handlers and fonts.handlers.otf\n' +
    'if not otf or not otf.load then texio.write_nl("term and log", "TeXforge: no luaotfload") return end\n' +
    o.faces
      .map((f) => `do local ok, err = pcall(otf.load, ${luaString(f.file)}, ${f.sub === null ? 'false' : String(f.sub)}, nil) if not ok then texio.write_nl("term and log", "TeXforge: " .. tostring(err)) end end`)
      .join('\n') +
    '\n';
  const host = new EngineHost({
    project: new MemoryDisk({ 'texforge-faces.tex': o.format === 'luatex' ? PLAIN_FACES_DOC : FACES_DOC, 'texforge-faces.lua': lua }),
    main: 'texforge-faces.tex',
    now: o.now,
    tree: o.tree,
    format: o.format ?? 'lualatex',
    cache: luaVarPrepDisk(o.dir),
    preview: false,
    engineDir: o.engineDir,
    pollLimit: 10_000_000,
  });
  try {
    await host.boot();
    while (host.status === 'ready') host.slice(1 << 20);
  } finally {
    host.dispose();
  }
  const otl = path.join(o.dir, 'texmf-var', 'luatex-cache', 'generic', 'fonts', 'otl');
  return o.faces.filter((f) => fs.existsSync(path.join(otl, `${f.face}.luc`))).map((f) => f.face);
}

/** A Lua string literal (a long bracket no file name closes). */
function luaString(s: string): string {
  let eq = '';
  while (s.includes(`]${eq}]`)) eq += '=';
  return `[${eq}[${s}]${eq}]`;
}

/** The document `buildLuaFaces` runs: LaTeX has loaded luaotfload by `\begin{document}`. */
const FACES_DOC = '\\documentclass{article}\n\\begin{document}\n\\directlua{dofile("texforge-faces.lua")}\n\\end{document}\n';
/** The same under plain LuaTeX, which loads luaotfload only when asked. */
const PLAIN_FACES_DOC = '\\input luaotfload.sty\n\\directlua{dofile("texforge-faces.lua")}\n\\bye\n';

/** What a cache miss means: luaotfload is about to build its names database or a face's cache. */
export type CacheMiss = { what: 'names' } | { what: 'font'; face: string };

const NAMES = /^texmf-var\/luatex-cache\/generic\/names\/luaotfload-names\.lu[ac]/;

/** A cache miss's description for the status line. */
export function cacheMissDetail(m: CacheMiss, who: 'LuaLaTeX' | 'LuaTeX' = 'LuaLaTeX'): string {
  return m.what === 'names'
    ? `${who}: building the font name database of the TeX distribution and the computer's fonts (once; this can take a while)`
    : `${who}: building the font cache for ${m.face} (once per font: up to a second, a few for a large CJK or emoji font)`;
}

/**
 * The cache tree as the VFS sees it, reporting each cache file luaotfload looks for and does not
 * find (once each): it is about to spend up to 0.9 s building it in one uninterruptible slice, so
 * the session can say why the preview pauses. Everything else passes through.
 */
export class CacheWatch implements WritableDisk {
  readonly base: WritableDisk;
  onMiss: ((m: CacheMiss) => void) | null;
  readonly #seen = new Set<string>();

  constructor(base: WritableDisk, onMiss: ((m: CacheMiss) => void) | null = null) {
    this.base = base;
    this.onMiss = onMiss;
  }

  #miss(rel: string): void {
    if (!this.onMiss) return;
    const f = FACE_CACHE_PATH.exec(rel);
    const m: CacheMiss | null = f ? { what: 'font', face: f[1]! } : NAMES.test(rel) ? { what: 'names' } : null;
    if (!m) return;
    const key = m.what === 'font' ? m.face : 'names';
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.onMiss(m);
  }

  stat(rel: string): DiskStat | null {
    const st = this.base.stat(rel);
    if (!st) this.#miss(rel);
    return st;
  }

  read(rel: string): Uint8Array | null {
    const b = this.base.read(rel);
    if (!b) this.#miss(rel);
    return b;
  }

  list(rel: string): string[] | null {
    return this.base.list(rel);
  }

  write(rel: string, bytes: Uint8Array): boolean {
    return this.base.write(rel, bytes);
  }

  mkdir(rel: string): boolean {
    return this.base.mkdir(rel);
  }

  unlink(rel: string): boolean {
    return this.base.unlink(rel);
  }

  rename(from: string, to: string): boolean {
    return this.base.rename(from, to);
  }
}

/**
 * The cache tree for a directory as a document's runs see it: read from disk, never written; what
 * a run writes is kept in memory for the session (`OverlayDisk`). Misses reported to `onMiss`.
 */
export function luaVarDisk(dir: string, onMiss: ((m: CacheMiss) => void) | null = null): CacheWatch {
  return new CacheWatch(new OverlayDisk(new NodeDisk(dir)), onMiss);
}

/** The cache tree for a directory as a preparation job writes it: through to disk. Misses reported to `onMiss`. */
export function luaVarPrepDisk(dir: string, onMiss: ((m: CacheMiss) => void) | null = null): CacheWatch {
  return new CacheWatch(new NodeDisk(dir, { writable: true }), onMiss);
}

/**
 * The seeding document: fontspec's and unicode-math's defaults (Latin Modern, Latin Modern Math)
 * in the shapes most documents use.
 */
// unicode-math only where it is installed: a basic MiKTeX has fontspec and not unicode-math, and
// stopped the run on it ("Emergency stop", Windows on Arm, 2026-12-20)
export const SEED_DOC =
  '\\documentclass{article}\n\\usepackage{fontspec}\n\\IfFileExists{unicode-math.sty}{\\usepackage{unicode-math}}{}\n\\begin{document}\n' +
  'Hello \\textbf{bold} \\textit{italic} \\textbf{\\textit{bold italic}} \\textsc{caps} \\textsl{slanted}\n' +
  '\\textsf{sans \\textbf{bold} \\textit{italic}} \\texttt{mono} $x^2 + \\sum_{i=1}^n \\alpha_i$\n\\end{document}\n';

/**
 * The run that brings the names database up to date with the computer's fonts: the seeding
 * document, which loads the database, then luaotfload's own update (`fonts.names.update`, not
 * forced: a font whose file has the time recorded is not read again; the database is written only
 * if a font was added or removed). Run with the seeding configuration, without which luaotfload
 * never updates. A luaotfload without the function, or an update that fails, is reported in the
 * run's terminal output and leaves the database as it was.
 */
const NAMES_UPDATE =
  '\\directlua{local n = fonts and fonts.names\n' +
  'if n and n.update then\n' +
  '  local ok, err = pcall(n.update, (n.access_font_index and n.access_font_index()) or (n.data and n.data()) or nil, false, false)\n' +
  '  if not ok then texio.write_nl("term and log", "TeXforge: the font name database was not updated: " .. tostring(err)) end\n' +
  'else texio.write_nl("term and log", "TeXforge: this luaotfload cannot update its font name database") end}\n';
export const REFRESH_DOC = SEED_DOC.replace('\\begin{document}', `${NAMES_UPDATE}\\begin{document}`);

/**
 * Plain LuaTeX's seeding document (its format has no luaotfload): luaotfload loaded as a plain
 * document loads it, its names database asked for, and Latin Modern Roman's cache where the font
 * is installed. `PLAIN_REFRESH_DOC` brings the database up to date instead, as `REFRESH_DOC`.
 */
const PLAIN_SEED_TAIL =
  '\\directlua{tex.count[255] = kpse.find_file("lmroman10-regular.otf", "opentype fonts") and 1 or 0}\n' +
  '\\ifnum\\count255=1 \\font\\texforgeseed={file:lmroman10-regular.otf} at 10pt \\texforgeseed\\fi\n' +
  'Hello\n\\bye\n';
export const PLAIN_SEED_DOC =
  '\\input luaotfload.sty\n' +
  '\\directlua{local n = fonts and fonts.names if n then if n.access_font_index then n.access_font_index() elseif n.data then n.data() end end}\n' +
  PLAIN_SEED_TAIL;
export const PLAIN_REFRESH_DOC = '\\input luaotfload.sty\n' + NAMES_UPDATE + PLAIN_SEED_TAIL;

/** Whether the cache tree in `dir` holds luaotfload's names database (any of the forms it saves). */
export function namesDatabaseIn(dir: string): boolean {
  const names = path.join(dir, 'texmf-var', 'luatex-cache', 'generic', 'names');
  return ['luaotfload-names.luc', 'luaotfload-names.lua', 'luaotfload-names.luc.gz', 'luaotfload-names.lua.gz'].some((f) => fs.existsSync(path.join(names, f)));
}

/** luaotfload's version, from the line ltluatex logs for it ("Lua module: luaotfload 2023-08-31 3.26 …"; ltluatex adds the "v" from LaTeX 2024). */
export function luaotfloadVersionOf(log: string): string | null {
  return /Lua module: luaotfload \S+ v?(\d+\.\d+)/.exec(log)?.[1] ?? null;
}

/** The first luaotfload that scans font folders under LuaTeX 1.18 and later (its NEWS: "Compatibility with luatex 1.18"). */
export const LUAOTFLOAD_FIRST_COMPATIBLE = '3.27';

/**
 * Why seeding saved no names database. Found on Ubuntu and Debian: luaotfload before 3.27 (TeX
 * Live 2023 and earlier) resolves each font folder with lfs.chdir, which LuaTeX 1.18 and later
 * refuse outside the output folder when shell escape is not unrestricted (luatex-core.lua); it
 * then finds no font at all, and saves nothing. TeXforge's LuaTeX is TeX Live 2025's (1.21).
 */
export function namesMissingWords(version: string | null, who: 'LuaLaTeX' | 'LuaTeX' = 'LuaLaTeX'): string {
  const older = version !== null && Number(version) < Number(LUAOTFLOAD_FIRST_COMPATIBLE);
  const what = version ? `this TeX Live's luaotfload (${version})` : "this TeX Live's luaotfload";
  return older
    ? `${who}'s font name database could not be made: ${what} is older than ${LUAOTFLOAD_FIRST_COMPATIBLE}, and finds no fonts under TeXforge's LuaTeX (TeX Live 2025's). ${who} needs TeX Live 2024 or later; ${who === 'LuaTeX' ? 'pdfTeX' : 'pdfLaTeX'} works with this TeX Live`
    : `${who}'s font name database could not be made: ${what} saved none`;
}

/**
 * One seeding run, a slice at a time (the session answers messages between slices; one slice can
 * last as long as the names database takes to build, a Lua call with no quiescent point). With
 * `refresh`, the run that brings an existing database up to date with the computer's fonts
 * (`REFRESH_DOC`). Either records `fonts`, the font files' fingerprint, in the manifest.
 */
export class LuaVarSeed {
  readonly dir: string;
  readonly host: EngineHost;
  readonly #t0 = performance.now();
  readonly #manifest: Omit<LuaVarManifest, 'seededMs' | 'seeded'>;
  readonly refresh: boolean;
  readonly format: LuaFormat;
  error: string | null = null;
  /** The run ended and luaotfload saved no names database (`namesMissingWords`): a document's run cannot make one either. */
  namesMissing = false;
  ms = 0;

  private constructor(dir: string, host: EngineHost, manifest: Omit<LuaVarManifest, 'seededMs' | 'seeded'>, refresh: boolean, format: LuaFormat) {
    this.dir = dir;
    this.host = host;
    this.#manifest = manifest;
    this.refresh = refresh;
    this.format = format;
  }

  /**
   * `tree` with the format mounted (`format`, default lualatex; plain LuaTeX's seeds with
   * `PLAIN_SEED_DOC`); `cache` the directory's disk (luaVarPrepDisk). The poll watchdog is set far
   * out: building the names database is one Lua call.
   */
  static async start(o: { dir: string; tree: TexTree; cache: WritableDisk; engineDir: string; now: number; buildId: string; project?: DiskSource; refresh?: boolean; format?: LuaFormat }): Promise<LuaVarSeed> {
    // At the default shell-escape level, whatever the project's: every level shares the cache tree.
    const tree = atFormatBase(o.tree);
    const format = o.format ?? 'lualatex';
    const plain = format === 'luatex';
    const host = new EngineHost({
      project: o.project ?? new MemoryDisk({ 'texforge-seed.tex': o.refresh ? (plain ? PLAIN_REFRESH_DOC : REFRESH_DOC) : plain ? PLAIN_SEED_DOC : SEED_DOC }),
      main: 'texforge-seed.tex',
      now: o.now,
      tree,
      format,
      cache: o.cache,
      preview: false,
      engineDir: o.engineDir,
      pollLimit: 10_000_000,
      env: { XDG_CONFIG_HOME: '/v/texmf-seed' },
    });
    const fonts = tree.systemFonts?.fingerprint();
    const s = new LuaVarSeed(o.dir, host, { version: LUATEX_VAR_VERSION, engine: o.buildId, fingerprint: baseFingerprint(formatTreeOf(tree)), ...(fonts ? { fonts } : {}) }, o.refresh === true, format);
    await host.boot();
    return s;
  }

  /** A failed run's log, kept beside the cache as `seed-failed.log` (its path), or null. */
  #keepLog(log: Uint8Array | null | undefined): string | null {
    if (!log) return null;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const p = path.join(this.dir, 'seed-failed.log');
      fs.writeFileSync(p, log);
      return p;
    } catch {
      return null;
    }
  }

  /** One slice. */
  step(countdown = 4096): 'running' | 'done' | 'failed' {
    const h = this.host;
    if (this.error) return 'failed';
    if (h.status === 'ready') {
      h.slice(countdown);
      if (h.status === 'ready') return 'running';
    }
    this.ms = performance.now() - this.#t0;
    if (h.status !== 'finished' || h.history >= 2) {
      const errs = h.diagnostics.filter((d: DiagRecord) => d.kind === 'error' || d.kind === 'fatal' || d.kind === 'exit' || d.kind === 'watchdog').slice(0, 3).map((d) => d.message);
      const kept = this.#keepLog(h.vfs.overlayFile(`/p/${h.jobname}.log`));
      this.error = `the font cache could not be prepared (${h.death?.why ?? `history ${h.history}`})${errs.length ? `: ${errs.join('; ')}` : ''}${kept ? ` (the whole log: ${kept})` : ''}`;
      h.dispose();
      return 'failed';
    }
    const log = h.vfs.overlayFile(`/p/${h.jobname}.log`);
    h.dispose();
    if (!namesDatabaseIn(this.dir)) {
      // the run ended well and luaotfload saved nothing: no document can use LuaLaTeX's fonts
      this.error = namesMissingWords(log ? luaotfloadVersionOf(new TextDecoder('latin1').decode(log)) : null, luaWho(this.format));
      this.namesMissing = true;
      return 'failed';
    }
    const now = new Date().toISOString();
    const before = this.refresh ? readManifest(this.dir) : null;
    const m: LuaVarManifest = before
      ? { ...before, ...this.#manifest, refreshed: now, refreshedMs: Math.round(this.ms) }
      : { ...this.#manifest, seededMs: Math.round(this.ms), seeded: now };
    try {
      const file = path.join(this.dir, LUATEX_VAR_MANIFEST);
      fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(m, null, 2) + '\n');
      fs.renameSync(`${file}.${process.pid}.tmp`, file);
    } catch {
      // seeding again next time costs a run, nothing else
    }
    return 'done';
  }

  /** Run to the end in one go (tests, `tf`, the oracle). */
  runToEnd(): void {
    let s: ReturnType<LuaVarSeed['step']>;
    do s = this.step(1 << 20);
    while (s === 'running');
    if (s === 'failed') throw new Error(this.error ?? 'seeding failed');
  }

  dispose(): void {
    this.host.dispose();
  }
}

/**
 * The cache tree for `tree` (the format mounted: `format`, default lualatex), made and seeded if
 * it is not yet: for the oracle, `tf` and tests. Returns its directory.
 */
export async function ensureLuaVar(o: { resources: Pick<SessionResources, 'dataDir' | 'engineDir'>; tree: TexTree; buildId: string; now?: number; format?: LuaFormat }): Promise<string> {
  const dir = luaVarDir(o.resources, o.tree, o.buildId);
  prepareLuaVar(dir);
  const state = luaVarState(dir, o.tree.systemFonts?.fingerprint() ?? null);
  if (state === 'ready') return dir;
  const seed = await LuaVarSeed.start({ dir, tree: o.tree, cache: luaVarPrepDisk(dir), engineDir: o.resources.engineDir, now: o.now ?? 1735732800, buildId: o.buildId, refresh: state === 'fonts-changed', ...(o.format ? { format: o.format } : {}) });
  seed.runToEnd();
  return dir;
}
