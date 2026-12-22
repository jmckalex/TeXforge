/**
 * ConTeXt LMTX's own tree of caches, `/v` for tfluametatex (docs/20-context.md §3): its file
 * database, its format and its font caches, made once per engine build and TeX trees, under
 * `<data>/texmf-var/context/<key>/`:
 *
 *   cache/      TEXMFCACHE: `luametatex-cache/context/<hash>/trees/*.lua` (the file database,
 *               written by `mtxrun --generate`) and `…/fonts/` (font caches: those of the
 *               seeding document, `CONTEXT_SEED_DOC`)
 *   formats/    cont-en.fmt and cont-en.lui (`luametatex --ini`, cwd /p, then copied here)
 *   home/, var/, config/   HOME, TEXMFVAR, TEXMFCONFIG: kept empty, inside the cache tree
 *   context-var.json       the manifest: written last, so a directory without it is made again
 *
 * ConTeXt finds its files through its own resolvers, never kpathsea: `texmfcnf.lua` (in a tree's
 * `web2c/`, TeX Live's own) with the variables it names set in the environment, which ConTeXt
 * reads first. Every one of them is an engine path: the trees at /t/<n> (texdist's roles: dist,
 * local, home, sysconfig, …), the cache at /v. The computer's font folders are the trees of role
 * `fonts` (OSFONTDIR); TeX Live's texmfcnf.lua also names macOS's font folders by their host
 * paths, which the environment replaces (TTFONTS, OPENTYPEFONTS), so a run never reads outside
 * the trees for a font.
 *
 * ConTeXt never scans a `!!` tree at run time: every lookup in TeX Live's trees goes through the
 * file database, which must be made before the first run (6–11 s for TeX Live's texmf-dist).
 *
 * Only the preparation writes the directory (`prepareContextVar`, through `contextVarPrepDisk`;
 * context-live.ts `installContextModule` puts TeXforge's module in `formats/`). A document's runs,
 * whole and live, see it through `contextVarDisk`: read, with what they write (font caches of
 * fonts the preparation did not load) kept in memory for the session. The manifest records the
 * format's and its start-up's sha256, checked before the directory is used (`contextVarReady`).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Engine, EngineExitError, TfMode } from '@texforge/engine-wasm';
import type { TreeEntry, TreeSet } from '@texforge/texdist';
import { createHost } from '../vfs/host.ts';
import { MemoryDisk, NodeDisk, OverlayDisk } from '../vfs/disk.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import { contextArgs } from '../session/context-run.ts';
import type { SessionResources } from './resources.ts';
import type { TexTree } from './tree.ts';
import { formatTreeOf } from './tree.ts';

/**
 * Bumped when what the directory holds, or how it is made, changes. 2: made only by the preparation;
 * the formats' hashes in the manifest; the seeding document's fonts.
 */
export const CONTEXT_VAR_VERSION = 2;

/**
 * The seeding document, run once the format is made: ConTeXt's default body font (Latin Modern) in
 * the shapes most documents use, and its math, whose caches a document's run would otherwise make
 * in its session's view at every session (about half a second each).
 */
export const CONTEXT_SEED_DOC = '\\starttext\nHello {\\bf bold} {\\it italic} {\\bi bold italic} {\\sl slanted} {\\tt mono} {\\ss sans {\\bf bold}} $x^2 + \\sum_{i=1}^n \\alpha_i$\n\\stoptext\n';
export const CONTEXT_VAR_MANIFEST = 'context-var.json';
/** The time the preparation runs are told (as the formats': host/format.ts FORMAT_DATE). */
export const CONTEXT_PREP_DATE = 1735689600;

/** Where ConTeXt LMTX is in the trees, or why it is not. */
export type ContextLayout =
  | {
      ok: true;
      /** The tree (`/t/<n>`) holding `tex/context/base/mkxl`. */
      base: string;
      /** The tree whose `web2c/texmfcnf.lua` configures ConTeXt. */
      cnf: string;
      /** `scripts/context/lua/mtxrun.lua`, an engine path. */
      mtxrun: string;
      /** The variables ConTeXt reads first: the trees and the cache tree, as engine paths. */
      env: Record<string, string>;
    }
  | { ok: false; message: string; help: string };

const MKXL = 'tex/context/base/mkxl';

function isFile(d: DiskSource, rel: string): boolean {
  return d.stat(rel)?.kind === 'file';
}

/** The roles' trees of `tree` (texdist's TreeSet), or null when the trees did not come from texdist. */
function entriesOf(tree: TexTree): readonly TreeEntry[] | null {
  const ts = tree.treeSet as TreeSet | undefined;
  return ts && Array.isArray(ts.trees) ? ts.trees : null;
}

/**
 * Where ConTeXt LMTX is in `tree`, and the environment that names the trees to it; a message
 * when the trees have none (MiKTeX, a basic TeX Live) or an incomplete one.
 */
export function contextLayout(tree: TexTree): ContextLayout {
  const entries = entriesOf(tree);
  const found = (rel: string): number => tree.disks.findIndex((d, i) => i > 0 && (entries?.[i]?.role ?? '') !== 'fonts' && isFile(d, rel));
  const base = found(`${MKXL}/cont-en.mkxl`);
  const cnf = found('web2c/texmfcnf.lua');
  const mtxrun = found('scripts/context/lua/mtxrun.lua');
  const where = tree.kind === 'miktex' ? 'MiKTeX' : tree.kind === 'texlive' ? 'this TeX Live' : 'this TeX distribution';
  if (base < 0 || cnf < 0 || mtxrun < 0 || !isFile(tree.disks[base]!, `${MKXL}/luat-cod.lmt`)) {
    const missing = base < 0 ? 'ConTeXt LMTX (tex/context/base/mkxl)' : cnf < 0 ? "ConTeXt's configuration (web2c/texmfcnf.lua)" : mtxrun < 0 ? "ConTeXt's mtxrun.lua" : "ConTeXt's luat-cod.lmt";
    return {
      ok: false,
      message: `ConTeXt cannot run: ${where} has no ${missing}.`,
      help:
        tree.kind === 'miktex'
          ? "TeXforge runs ConTeXt LMTX from the TeX trees. MiKTeX's ConTeXt is not LMTX; install TeX Live (its full scheme has ConTeXt), or typeset this document with another program."
          : "TeXforge runs ConTeXt LMTX from the TeX trees. TeX Live's full scheme has it; a smaller scheme needs the collection collection-context (with TeX Live's own package manager, outside TeXforge).",
    };
  }
  const t = (i: number) => `/t/${i}`;
  const absent = '/t/0/absent';
  const role = (r: string) => {
    const i = entries ? entries.findIndex((e) => e.index > 0 && e.role === r) : -1;
    return i > 0 ? t(i) : null;
  };
  const real = tree.disks.map((_, i) => i).filter((i) => i > 0 && (entries?.[i]?.role ?? 'dist') !== 'fonts');
  const fonts = tree.disks.map((_, i) => i).filter((i) => i > 0 && entries?.[i]?.role === 'fonts');
  const dbOnly = (i: number) => entries?.[i]?.dbOnly === true;
  const env: Record<string, string> = {
    TEXMFCNF: `${t(cnf)}/web2c`,
    TEXMFDIST: role('dist') ?? role('main') ?? t(base),
    TEXMFLOCAL: role('local') ?? absent,
    TEXMFSYSCONFIG: role('sysconfig') ?? absent,
    TEXMFSYSVAR: role('sysvar') ?? absent,
    TEXMFHOME: role('home') ?? absent,
    TEXMFCONFIG: '/v/config',
    TEXMFVAR: '/v/var',
    TEXMFCACHE: '/v/cache',
    // In search order, TeXforge's: the trees of a set searched through their database marked `!!`.
    TEXMF: `{${real.map((i) => (dbOnly(i) ? '!!' : '') + t(i)).join(',')}}`,
    OSFONTDIR: fonts.map(t).join(';'),
    TTFONTS: '.;$TEXMF/fonts/truetype//;$OSFONTDIR',
    OPENTYPEFONTS: '.;$TEXMF/fonts/opentype//;$OSFONTDIR',
    HOME: '/v/home',
    PATH: '/bin',
    LANG: 'C',
  };
  return { ok: true, base: t(base), cnf: t(cnf), mtxrun: `${t(mtxrun)}/scripts/context/lua/mtxrun.lua`, env };
}

const buildIds = new Map<string, string>();

/** The build id of the tfluametatex in `engineDir` (the sha256 of its wasm); throws when there is none. */
export function contextBuildId(engineDir: string): string {
  let id = buildIds.get(engineDir);
  if (!id) {
    id = createHash('sha256').update(fs.readFileSync(path.join(engineDir, 'tfluametatex.wasm'))).digest('hex');
    buildIds.set(engineDir, id);
  }
  return id;
}

/**
 * The trees as ConTeXt sees them are opened as LuaTeX's (distribution.ts `engine: 'luatex'`): the
 * computer's fonts, and an index that keeps the AFM files.
 */
export const CONTEXT_TREES = 'luatex' as const;

/**
 * The cache tree's directory: keyed by tfluametatex's build and the trees (at the default
 * shell-escape level: the level changes nothing ConTeXt reads).
 */
export function contextVarDir(resources: Pick<SessionResources, 'dataDir'>, tree: Pick<TexTree, 'fingerprint' | 'formatBase'>, buildId: string): string {
  const fp = (tree.formatBase ?? tree).fingerprint.split('+').filter((s) => !s.startsWith('fmt:')).join('+');
  const key = createHash('sha256').update(`texforge-context-var ${CONTEXT_VAR_VERSION}\n${buildId}\n${fp}\n`).digest('hex').slice(0, 32);
  return path.join(resources.dataDir, 'texmf-var', 'context', key);
}

export interface ContextVarManifest {
  version: number;
  engine: string;
  fingerprint: string;
  /** ConTeXt's version, from the format run's log (`ConTeXt ver: …`), or ''. */
  context: string;
  generateMs: number;
  formatMs: number;
  /** The seeding document's run, ms; null when it failed (documents then make those fonts in their own view). */
  seedMs: number | null;
  made: string;
  /** sha256 (hex) of `formats/cont-en.fmt` and `formats/cont-en.lui` as the preparation wrote them. */
  sha256: { fmt: string; lui: string };
}

export function readContextManifest(dir: string): ContextVarManifest | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, CONTEXT_VAR_MANIFEST), 'utf8')) as ContextVarManifest;
    return m.version === CONTEXT_VAR_VERSION ? m : null;
  } catch {
    return null;
  }
}

function sha256Of(file: string): string | null {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Ready: the manifest is there, and the format and its start-up beside it are the ones the
 * preparation wrote (their sha256; about 15 ms for TeX Live 2025's 18 MB format).
 */
export function contextVarReady(dir: string): boolean {
  const m = readContextManifest(dir);
  if (!m || typeof m.sha256 !== 'object' || m.sha256 === null) return false;
  return sha256Of(path.join(dir, 'formats', 'cont-en.fmt')) === m.sha256.fmt && sha256Of(path.join(dir, 'formats', 'cont-en.lui')) === m.sha256.lui;
}

function makeDirs(dir: string): void {
  for (const d of ['cache', 'formats', 'home', 'var', 'config']) fs.mkdirSync(path.join(dir, d), { recursive: true });
}

/**
 * The cache tree's disk (/v) as a document's runs see it: read, never written; what they write is
 * kept in memory (`OverlayDisk`), one per session (context-session.ts), never journalled.
 */
export function contextVarDisk(dir: string): WritableDisk {
  makeDirs(dir);
  return new OverlayDisk(new NodeDisk(dir));
}

/** The cache tree's disk as the preparation writes it: through to disk. */
export function contextVarPrepDisk(dir: string): WritableDisk {
  makeDirs(dir);
  return new NodeDisk(dir, { writable: true });
}

/** What one preparation run said. */
interface RunOutcome {
  status: number;
  out: string[];
  ms: number;
}

/**
 * One stock run of tfluametatex (`runWhole`) over the trees, the cache tree and a project of
 * `files` in memory (cwd /p), with the clock at `now`. The trees are their sources, not the
 * session's memoised disks: the file database's walk lists every directory of every tree once,
 * which a memo would keep for the life of the process.
 */
async function runPrep(o: { tree: TexTree; layout: Extract<ContextLayout, { ok: true }>; cache: WritableDisk; engineDir: string; args: string[]; files?: Record<string, Uint8Array> }): Promise<{ run: RunOutcome; project: Map<string, Uint8Array | null> }> {
  const ts = o.tree.treeSet as TreeSet | undefined;
  const trees = ts?.sources ?? o.tree.disks;
  const host = createHost({ project: new MemoryDisk(o.files ?? {}), trees, treeFingerprints: o.tree.fingerprints, cache: o.cache, jobname: 'texforge-prep', clock: CONTEXT_PREP_DATE });
  const out: string[] = [];
  const keep = (s: string) => {
    out.push(s);
    if (out.length > 400) out.shift();
  };
  const t0 = performance.now();
  const e = await Engine.create({ kind: 'luametatex', fs: host.fs, mode: TfMode.CLOCK, now: CONTEXT_PREP_DATE, env: o.layout.env, engineDir: o.engineDir, print: keep, printErr: keep, program: '/bin/luametatex' });
  let status: number;
  try {
    status = e.runWhole(o.args);
  } catch (err) {
    status = err instanceof EngineExitError ? err.status : 255;
    keep(`(the engine stopped: ${(err as Error).message})`);
  } finally {
    e.dispose();
  }
  return { run: { status, out, ms: performance.now() - t0 }, project: new Map(host.vfs.overlayOutputs()) };
}

export interface ContextPrepResult {
  ok: boolean;
  dir: string;
  error?: string;
  /** The preparation was already made. */
  ready?: boolean;
  generateMs?: number;
  formatMs?: number;
}

/**
 * Make the cache tree for `tree` in `dir` if it is not made yet: the file database
 * (`mtxrun --generate`, in the engine's Lua-only mode), then the format (`--ini`). Synchronous in
 * effect (two engine runs of a few seconds): the session calls it in a worker (prepare.ts), or in
 * its own thread when it cannot.
 */
export async function prepareContextVar(o: { tree: TexTree; dir: string; buildId: string; engineDir: string; force?: boolean }): Promise<ContextPrepResult> {
  const tree = formatTreeOf(o.tree);
  if (!o.force && contextVarReady(o.dir)) return { ok: true, dir: o.dir, ready: true };
  const layout = contextLayout(tree);
  if (!layout.ok) return { ok: false, dir: o.dir, error: `${layout.message} ${layout.help}` };
  try {
    fs.rmSync(path.join(o.dir, CONTEXT_VAR_MANIFEST), { force: true });
  } catch {
    // made again below
  }
  const cache = contextVarPrepDisk(o.dir);
  const tail = (r: RunOutcome) => r.out.slice(-12).join('\n');
  const gen = await runPrep({ tree, layout, cache, engineDir: o.engineDir, args: ['--luaonly', layout.mtxrun, '--generate'] });
  if (gen.run.status !== 0) return { ok: false, dir: o.dir, error: `ConTeXt's file database could not be made (status ${gen.run.status}):\n${tail(gen.run)}` };
  const mkxl = `${layout.base}/${MKXL}`;
  const fmt = await runPrep({ tree, layout, cache, engineDir: o.engineDir, args: ['--ini', `--lua=${mkxl}/luat-cod.lmt`, `${mkxl}/cont-en.mkxl`] });
  const fmtBytes = fmt.project.get('/p/cont-en.fmt');
  const lui = fmt.project.get('/p/cont-en.lui');
  if (fmt.run.status !== 0 || !fmtBytes || !lui) {
    const log = fmt.project.get('/p/cont-en.log');
    const kept = log ? keepLog(o.dir, log) : null;
    return { ok: false, dir: o.dir, error: `ConTeXt's format could not be made (status ${fmt.run.status}):\n${tail(fmt.run)}${kept ? `\n(the whole log: ${kept})` : ''}` };
  }
  writeAtomic(path.join(o.dir, 'formats', 'cont-en.fmt'), fmtBytes);
  writeAtomic(path.join(o.dir, 'formats', 'cont-en.lui'), lui);
  const seed = await runPrep({
    tree,
    layout,
    cache,
    engineDir: o.engineDir,
    args: contextArgs({ main: 'texforge-seed.tex', fmt: '/v/formats/cont-en.fmt', lua: '/v/formats/cont-en.lui', carryOn: true }, 1),
    files: { 'texforge-seed.tex': new TextEncoder().encode(CONTEXT_SEED_DOC) },
  });
  const log = fmt.project.get('/p/cont-en.log');
  const version = log ? (/ConTeXt\s+ver:\s*([^\n]*?)\s+fmt:/.exec(new TextDecoder('latin1').decode(log))?.[1] ?? '') : '';
  const m: ContextVarManifest = {
    version: CONTEXT_VAR_VERSION,
    engine: o.buildId,
    fingerprint: tree.fingerprint,
    context: version.trim(),
    generateMs: Math.round(gen.run.ms),
    formatMs: Math.round(fmt.run.ms),
    seedMs: seed.run.status === 0 ? Math.round(seed.run.ms) : null,
    made: new Date().toISOString(),
    sha256: { fmt: createHash('sha256').update(fmtBytes).digest('hex'), lui: createHash('sha256').update(lui).digest('hex') },
  };
  writeAtomic(path.join(o.dir, CONTEXT_VAR_MANIFEST), new TextEncoder().encode(JSON.stringify(m, null, 2) + '\n'));
  return { ok: true, dir: o.dir, generateMs: m.generateMs, formatMs: m.formatMs };
}

function writeAtomic(file: string, bytes: Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, file);
}

function keepLog(dir: string, log: Uint8Array): string | null {
  try {
    const p = path.join(dir, 'format-failed.log');
    fs.writeFileSync(p, log);
    return p;
  } catch {
    return null;
  }
}
