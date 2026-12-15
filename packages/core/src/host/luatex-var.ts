/**
 * LuaTeX's writable cache tree /v (docs/04 §4.2 and §10; handover/engine-luatex.md, "The cold font
 * cache"): luaotfload's names database and one cache file per font face it has loaded, and its
 * configuration. One directory per tfluatex build and tree fingerprint under the data directory,
 * `<data>/texmf-var/luatex/<key>/`, shared by every session and export (and by other processes:
 * NodeDisk writes a file whole under a temporary name and renames it):
 *
 *   texmf-config/luaotfload/luaotfload.conf   found through $XDG_CONFIG_HOME (engine-host.ts)
 *   texmf-seed/luaotfload/luaotfload.conf     the same for the seeding run (update-live on)
 *   texmf-var/luatex-cache/generic/names/     the names database: the trees' fonts
 *   texmf-var/luatex-cache/generic/fonts/otl/ <face>.lua and .luc, one pair per face loaded
 *   texforge-luatex-var.json                  written when seeding has finished
 *
 * The VFS writes /v through: never journalled, never rolled back (vfs.ts). A cache file is valid
 * in any world (M9 checked that a cold and a warm run give the same .pdf, .aux and .toc), and
 * luaotfload compares the font file's time and size, which the journal does see.
 *
 * Seeded once, when the trees are first prepared for LuaLaTeX (`LuaVarSeed`): a hello document
 * with fontspec and unicode-math builds the names database and the caches of Latin Modern and
 * Latin Modern Math. A document's own families are built by its first run and never again; while
 * one is built the slice cannot be interrupted (up to 0.9 s a face), and the session says so
 * (`CacheWatch`).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DiskSource, DiskStat, WritableDisk } from '../vfs/disk.ts';
import { MemoryDisk, NodeDisk } from '../vfs/disk.ts';
import { EngineHost } from './engine-host.ts';
import type { DiagRecord } from './engine-host.ts';
import type { SessionResources } from './resources.ts';
import type { TexTree } from './tree.ts';

/** Bump when the layout or the configuration changes. */
export const LUATEX_VAR_VERSION = 1;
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

/** The trees' fingerprint without the formats mounted on them (format.ts `mountFormat`). */
export function baseFingerprint(tree: Pick<TexTree, 'fingerprint'>): string {
  return tree.fingerprint.split('+').filter((s) => !s.startsWith('fmt:')).join('+');
}

/**
 * Where a tree's cache tree is: `<data>/texmf-var/luatex/<key>`, keyed by tfluatex's build and the
 * trees (with or without formats mounted: the same directory).
 */
export function luaVarDir(resources: Pick<SessionResources, 'dataDir'>, tree: Pick<TexTree, 'fingerprint'>, buildId: string): string {
  const key = createHash('sha256').update(`texforge-luatex-var ${LUATEX_VAR_VERSION}\n${buildId}\n${baseFingerprint(tree)}\n`).digest('hex').slice(0, 32);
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
  seededMs: number;
  seeded: string;
}

export function luaVarSeeded(dir: string): boolean {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, LUATEX_VAR_MANIFEST), 'utf8')) as LuaVarManifest;
    return m.version === LUATEX_VAR_VERSION;
  } catch {
    return false;
  }
}

/** What a cache miss means: luaotfload is about to build its names database or a face's cache. */
export type CacheMiss = { what: 'names' } | { what: 'font'; face: string };

const FONT_CACHE = /^texmf-var\/luatex-cache\/generic\/fonts\/otl\/([^/]+)\.luc$/;
const NAMES = /^texmf-var\/luatex-cache\/generic\/names\/luaotfload-names\.lu[ac]/;

/** A cache miss's description for the status line. */
export function cacheMissDetail(m: CacheMiss): string {
  return m.what === 'names'
    ? 'LuaLaTeX: building the font name database of the TeX distribution (once; this can take a while)'
    : `LuaLaTeX: building the font cache for ${m.face} (once per font, up to a second each)`;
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
    const f = FONT_CACHE.exec(rel);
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

/** The cache tree for a directory: written through to disk, misses reported to `onMiss`. */
export function luaVarDisk(dir: string, onMiss: ((m: CacheMiss) => void) | null = null): CacheWatch {
  return new CacheWatch(new NodeDisk(dir, { writable: true }), onMiss);
}

/**
 * The seeding document: fontspec's and unicode-math's defaults (Latin Modern, Latin Modern Math)
 * in the shapes most documents use.
 */
export const SEED_DOC =
  '\\documentclass{article}\n\\usepackage{fontspec}\n\\usepackage{unicode-math}\n\\begin{document}\n' +
  'Hello \\textbf{bold} \\textit{italic} \\textbf{\\textit{bold italic}} \\textsc{caps} \\textsl{slanted}\n' +
  '\\textsf{sans \\textbf{bold} \\textit{italic}} \\texttt{mono} $x^2 + \\sum_{i=1}^n \\alpha_i$\n\\end{document}\n';

/**
 * One seeding run, a slice at a time (the session answers messages between slices; one slice can
 * last as long as the names database takes to build, a Lua call with no quiescent point).
 */
export class LuaVarSeed {
  readonly dir: string;
  readonly host: EngineHost;
  readonly #t0 = performance.now();
  readonly #manifest: Omit<LuaVarManifest, 'seededMs' | 'seeded'>;
  error: string | null = null;
  ms = 0;

  private constructor(dir: string, host: EngineHost, manifest: Omit<LuaVarManifest, 'seededMs' | 'seeded'>) {
    this.dir = dir;
    this.host = host;
    this.#manifest = manifest;
  }

  /**
   * `tree` with the lualatex format mounted; `cache` the directory's disk (luaVarDisk). The poll
   * watchdog is set far out: building the names database is one Lua call.
   */
  static async start(o: { dir: string; tree: TexTree; cache: WritableDisk; engineDir: string; now: number; buildId: string; project?: DiskSource }): Promise<LuaVarSeed> {
    const host = new EngineHost({
      project: o.project ?? new MemoryDisk({ 'texforge-seed.tex': SEED_DOC }),
      main: 'texforge-seed.tex',
      now: o.now,
      tree: o.tree,
      format: 'lualatex',
      cache: o.cache,
      preview: false,
      engineDir: o.engineDir,
      pollLimit: 10_000_000,
      env: { XDG_CONFIG_HOME: '/v/texmf-seed' },
    });
    const s = new LuaVarSeed(o.dir, host, { version: LUATEX_VAR_VERSION, engine: o.buildId, fingerprint: baseFingerprint(o.tree) });
    await host.boot();
    return s;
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
      this.error = `the font cache could not be prepared (${h.death?.why ?? `history ${h.history}`})${errs.length ? `: ${errs.join('; ')}` : ''}`;
      h.dispose();
      return 'failed';
    }
    h.dispose();
    const m: LuaVarManifest = { ...this.#manifest, seededMs: Math.round(this.ms), seeded: new Date().toISOString() };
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
 * The cache tree for `tree` (the lualatex format mounted), made and seeded if it is not yet: for
 * the oracle, `tf` and tests. Returns its directory.
 */
export async function ensureLuaVar(o: { resources: Pick<SessionResources, 'dataDir' | 'engineDir'>; tree: TexTree; buildId: string; now?: number }): Promise<string> {
  const dir = luaVarDir(o.resources, o.tree, o.buildId);
  prepareLuaVar(dir);
  if (luaVarSeeded(dir)) return dir;
  const seed = await LuaVarSeed.start({ dir, tree: o.tree, cache: luaVarDisk(dir), engineDir: o.resources.engineDir, now: o.now ?? 1735732800, buildId: o.buildId });
  seed.runToEnd();
  return dir;
}
