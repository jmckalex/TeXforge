/**
 * XeTeX's fonts (docs/10 §5): fontconfig's configuration, its cache tree /v, and the run that
 * fills the cache before the first document. XeTeX finds a font by name (`\setmainfont{TeX Gyre
 * Pagella}`, `\font\x="Charter"`) through fontconfig, as on Linux; a font named by file
 * (`[lmroman10-regular]`, `Path=`) is found by kpathsea and never goes through it.
 *
 * Configuration. fontconfig reads `$FONTCONFIG_FILE`, a `fonts.conf` TeXforge writes for the trees
 * (`fontsConf`), in a small tree mounted after the others (`withXeTeXSupport`) together with ICU's
 * data (`$ICU_DATA`, which TeX Live's xetex has compiled in). It names the TeX trees' OpenType and
 * TrueType directories (TeX Live's `texlive-fontconfig.conf` less `fonts/type1`: 8,400 Type 1 files
 * that a document hardly ever names, which would double the first scan; Type 1 fonts used through
 * TFM metrics never go through fontconfig), fontconfig's cache directory `/v/fonts/cache`, and
 * includes `/v/fonts/conf/local.conf`, which names the computer's font folders (mounted after the
 * trees, as for LuaLaTeX: texdist's system-fonts.ts). On macOS a native xelatex finds fonts by
 * name through CoreText, which sees the computer's fonts and none of TeX Live's: this finds both.
 *
 * The cache tree, `<data>/texmf-var/xetex/<key>/` (key: tfxetex's build and the trees, the
 * generated texmf.cnf left out, so that the shell-escape level does not split it):
 *
 *   fonts/conf/local.conf        the computer's font folders, as the engine sees them
 *   fonts/cache/<md5>-le32d8.cache-12   one fontconfig cache per font directory
 *   texforge-xetex-var.json      written when seeding has finished
 *
 * Validity. fontconfig keeps one cache file per directory and trusts it when its recorded time
 * matches the directory's `st_mtime`, or when that is 0. The engine is given directory times of 0
 * (engine-host.ts `fontconfigView`), so a cache is valid in any world, whatever the host's times
 * and SOURCE_DATE_EPOCH (fontconfig writes min(mtime, SOURCE_DATE_EPOCH) but compares the raw
 * mtime when it loads, so with the session's date it would refuse every cache it wrote). TeXforge
 * does the invalidating: the key changes with the trees, and when the computer's fonts change (the
 * font files' fingerprint, as for LuaLaTeX) the caches of the font folders are removed
 * (`forgetFontFolderCaches`) and made again.
 *
 * Seeding. The first XeLaTeX document of a distribution would otherwise scan every font: TeX
 * Live 2025's OpenType and TrueType directories hold 2,760 files (865 MB), fontconfig opens each
 * face, and the scan is one C call, one uninterruptible slice. So the cache is filled before, by a
 * run of its own (`runXeSeed`: IniTeX on `\font\x="…"`, which makes XeTeX's font manager start
 * fontconfig), in a worker thread (xetex-seed.ts), so that no session of the core waits for it
 * but the one that needs it. Only the filling writes the cache tree (`runXeSeed`, and
 * `prepareXeVar`'s configuration); a document run sees it through `xeVarDisk`. A run that still
 * writes a cache file (a font folder that changed while a session was open) writes it into the
 * session's view, and is taken again from before the miss, as for luaotfload's cache
 * (`EngineHost.cacheInvalidation`).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EngineFs } from '@texforge/protocol';
import { Engine, TF_MODE_DEFAULT } from '@texforge/engine-wasm';
import type { DiskSource, DiskStat, WritableDisk } from '../vfs/disk.ts';
import { MemoryDisk, NodeDisk, OverlayDisk } from '../vfs/disk.ts';
import { createHost } from '../vfs/host.ts';
import { ICU_DATA_FILE } from './resources.ts';
import type { SessionResources } from './resources.ts';
import type { TexTree } from './tree.ts';
import { texEnvironment } from './tree.ts';

/**
 * Bump when the layout or the configuration changes. 2: a fresh directory, made only by the
 * preparation (document runs write the cache tree only in their own session's view).
 */
export const XETEX_VAR_VERSION = 2;
export const XETEX_VAR_MANIFEST = 'texforge-xetex-var.json';
/** Under /v. */
export const FONT_CACHE_DIR = 'fonts/cache';
export const LOCAL_CONF_PATH = 'fonts/conf/local.conf';
/** In the support tree. */
export const FONTS_CONF_PATH = 'fonts/conf/fonts.conf';
/** The font directories of a TeX tree that fontconfig lists (TeX Live's, less fonts/type1). */
export const TREE_FONT_DIRS = ['fonts/opentype', 'fonts/truetype'] as const;

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** fontconfig's configuration: the trees' font directories (engine paths), the cache, local.conf. */
export function fontsConf(dirs: readonly string[]): string {
  return [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
    '<!-- TeXforge (packages/core/src/host/xetex-var.ts): fontconfig for XeTeX. The TeX trees\' font',
    '     directories; the computer\'s font folders are in local.conf, in the cache tree. -->',
    '<fontconfig>',
    ...dirs.map((d) => `  <dir>${xml(d)}</dir>`),
    `  <cachedir>/v/${FONT_CACHE_DIR}</cachedir>`,
    `  <include ignore_missing="yes">/v/${LOCAL_CONF_PATH}</include>`,
    '</fontconfig>',
    '',
  ].join('\n');
}

/** The computer's font folders, as the engine sees them (their mounts, /t/<n>). */
export function localConf(dirs: readonly string[]): string {
  return [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
    "<!-- TeXforge (packages/core/src/host/xetex-var.ts): the computer's font folders. -->",
    '<fontconfig>',
    ...dirs.map((d) => `  <dir>${xml(d)}</dir>`),
    '</fontconfig>',
    '',
  ].join('\n');
}

const icuCache = new Map<string, { bytes: Uint8Array; hash: string } | null>();

/** ICU's data from the support directory, read once per process. */
function icuData(support: string | null | undefined): { bytes: Uint8Array; hash: string } | null {
  if (!support) return null;
  let v = icuCache.get(support);
  if (v === undefined) {
    try {
      const b = fs.readFileSync(path.join(support, ...ICU_DATA_FILE.split('/')));
      const bytes = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
      v = { bytes, hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
    } catch {
      v = null;
    }
    icuCache.set(support, v);
  }
  return v;
}

/** What XeTeX's fonts need of the trees, in engine paths: fonts.conf's directories and local.conf's folders. */
export type XeTeXFonts = NonNullable<TexTree['xetexFonts']>;

/**
 * The trees with XeTeX's support mounted after them: `fonts.conf` for these trees and ICU's data
 * (from `support`; none when it is absent). Sets `FONTCONFIG_FILE` and `ICU_DATA`, and records
 * `fonts` on the tree for the cache tree (`prepareXeVar`).
 */
export function withXeTeXSupport(tree: TexTree, support: string | null | undefined, fonts: XeTeXFonts): TexTree {
  const n = tree.disks.length;
  const conf = fontsConf(fonts.treeDirs);
  const icu = icuData(support);
  const files: Record<string, Uint8Array | string> = { [FONTS_CONF_PATH]: conf };
  if (icu) files[ICU_DATA_FILE] = icu.bytes;
  const fingerprint = `xetex:${createHash('sha256').update(conf).update(icu?.hash ?? 'no-icu').digest('hex').slice(0, 24)}`;
  return {
    ...tree,
    disks: [...tree.disks, new MemoryDisk(files)],
    fingerprints: [...tree.fingerprints, fingerprint],
    fingerprint: `${tree.fingerprint}+${fingerprint}`,
    env: { ...tree.env, FONTCONFIG_FILE: `/t/${n}/${FONTS_CONF_PATH}`, ...(icu ? { ICU_DATA: `/t/${n}/${path.posix.dirname(ICU_DATA_FILE)}` } : {}) },
    xetexFonts: fonts,
  };
}

/**
 * The cache tree's key: tfxetex's build and the trees' fingerprints after /t/0 (the generated
 * texmf.cnf, which the shell-escape level changes) without the formats mounted on them.
 */
export function xeVarKey(tree: Pick<TexTree, 'fingerprints'>, buildId: string): string {
  const trees = tree.fingerprints.slice(1).filter((f) => !f.startsWith('fmt:'));
  return createHash('sha256').update(`texforge-xetex-var ${XETEX_VAR_VERSION}\n${buildId}\n${trees.join('\n')}\n`).digest('hex').slice(0, 32);
}

export function xeVarDir(resources: Pick<SessionResources, 'dataDir'>, tree: Pick<TexTree, 'fingerprints'>, buildId: string): string {
  return path.join(resources.dataDir, 'texmf-var', 'xetex', xeVarKey(tree, buildId));
}

function writeIfChanged(file: string, text: string): void {
  try {
    if (fs.readFileSync(file, 'utf8') === text) return;
  } catch {
    // not there yet
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Make the directory, its cache directory and local.conf (idempotent). */
export function prepareXeVar(dir: string, tree: Pick<TexTree, 'xetexFonts'>): void {
  fs.mkdirSync(path.join(dir, ...FONT_CACHE_DIR.split('/')), { recursive: true });
  writeIfChanged(path.join(dir, ...LOCAL_CONF_PATH.split('/')), localConf((tree.xetexFonts?.folders ?? []).map((f) => f.engine)));
}

export interface XeVarManifest {
  version: number;
  engine: string;
  key: string;
  /** The fingerprint of the computer's font files the caches were made from (TexTree.systemFonts). */
  fonts?: string;
  seededMs: number;
  seeded: string;
  /** When the font folders' caches were last made again, and how long it took. */
  refreshed?: string;
  refreshedMs?: number;
}

function readManifest(dir: string): XeVarManifest | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, XETEX_VAR_MANIFEST), 'utf8')) as XeVarManifest;
    return m.version === XETEX_VAR_VERSION ? m : null;
  } catch {
    return null;
  }
}

/** What the cache tree needs before a document runs (as luatex-var.ts `luaVarState`). */
export function xeVarState(dir: string, fonts: string | null): 'ready' | 'unseeded' | 'fonts-changed' {
  const m = readManifest(dir);
  if (!m) return 'unseeded';
  return fonts !== null && m.fonts !== fonts ? 'fonts-changed' : 'ready';
}

/** The directory a fontconfig cache file is for: the string at the header's `dir` offset (wasm32 layout). */
export function cacheFileDir(bytes: Uint8Array): string | null {
  if (bytes.length < 56) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0xfc02fc04) return null;
  const off = dv.getInt32(12, true);
  if (off < 56 || off >= bytes.length) return null;
  let end = off;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(off, end));
}

/**
 * Remove the caches of the computer's font folders (and their subfolders), so that the next run
 * reads them again: a font was installed, removed or replaced. The trees' caches stay. Returns how
 * many were removed.
 */
export function forgetFontFolderCaches(dir: string, folders: readonly string[]): number {
  const cache = path.join(dir, ...FONT_CACHE_DIR.split('/'));
  let removed = 0;
  for (const name of fs.readdirSync(cache, { withFileTypes: true })) {
    const file = path.join(cache, name.name);
    if (!name.isFile()) {
      // a lock directory left by a run that stopped
      if (name.name.endsWith('.LCK')) fs.rmSync(file, { recursive: true, force: true });
      continue;
    }
    let head: Uint8Array;
    try {
      const fd = fs.openSync(file, 'r');
      try {
        const b = Buffer.alloc(4096);
        const got = fs.readSync(fd, b, 0, b.length, 0);
        head = new Uint8Array(b.buffer, b.byteOffset, got);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }
    const d = cacheFileDir(head);
    if (d === null || folders.some((f) => d === f || d.startsWith(`${f}/`))) {
      fs.rmSync(file, { force: true });
      removed++;
    }
  }
  return removed;
}

/** Write the manifest (seeded, or the font folders' caches made again). */
export function writeXeVarManifest(dir: string, m: Omit<XeVarManifest, 'version' | 'seededMs' | 'seeded'>, ms: number, refresh: boolean): void {
  const now = new Date().toISOString();
  const before = refresh ? readManifest(dir) : null;
  const out: XeVarManifest = before
    ? { ...before, ...m, version: XETEX_VAR_VERSION, refreshed: now, refreshedMs: Math.round(ms) }
    : { ...m, version: XETEX_VAR_VERSION, seededMs: Math.round(ms), seeded: now };
  const file = path.join(dir, XETEX_VAR_MANIFEST);
  fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(out, null, 2) + '\n');
  fs.renameSync(`${file}.${process.pid}.tmp`, file);
}

/**
 * The engine's file system as fontconfig must see it: directories with a time of 0 on a lookup's
 * getattr (a 'probe', which tells the journal only that the directory is there), so that a cache is
 * judged valid by fontconfig in any world (see the header). A 'full' stat (`\filemoddate`) is
 * answered as it is.
 */
export function fontconfigView(f: EngineFs): EngineFs {
  return {
    stat: (p, reason) => {
      const st = f.stat(p, reason);
      return st && st.kind === 'dir' && reason === 'probe' && st.mtime !== 0 ? { ...st, mtime: 0 } : st;
    },
    readdir: (p) => f.readdir(p),
    open: (p, flags) => f.open(p, flags),
    close: (h) => f.close(h),
    read: (h, into, position) => f.read(h, into, position),
    readLine: (h, into) => f.readLine(h, into),
    write: (h, from, position) => f.write(h, from, position),
    size: (h) => f.size(h),
    truncate: (h, size) => f.truncate(h, size),
    unlink: (p) => f.unlink(p),
    rename: (from, to) => f.rename(from, to),
    mkdir: (p) => f.mkdir(p),
  };
}

/**
 * The cache tree for a directory as a document's runs see it: read from disk, never written; what
 * fontconfig writes in a run is kept in memory for the session (`OverlayDisk`), and the folder's
 * cache is made in the tree by the next filling (`xeVarState` 'fonts-changed'). `onMiss` hears the
 * first cache file looked for and not found.
 */
export function xeVarDisk(dir: string, onMiss: (() => void) | null = null): WritableDisk {
  const base = new OverlayDisk(new NodeDisk(dir));
  let heard = false;
  const miss = (rel: string) => {
    if (heard || !onMiss || !rel.startsWith(`${FONT_CACHE_DIR}/`) || !/\.cache-\d+$/.test(rel)) return;
    heard = true;
    onMiss();
  };
  return {
    stat: (rel): DiskStat | null => {
      const st = base.stat(rel);
      if (!st) miss(rel);
      return st;
    },
    read: (rel) => {
      const b = base.read(rel);
      if (!b) miss(rel);
      return b;
    },
    list: (rel) => base.list(rel),
    write: (rel, bytes) => base.write(rel, bytes),
    mkdir: (rel) => base.mkdir(rel),
    unlink: (rel) => base.unlink(rel),
    rename: (from, to) => base.rename(from, to),
  };
}

/**
 * The seeding document: IniTeX, so that no format is needed. A font named in quotes goes to XeTeX's
 * font manager, which starts fontconfig and so reads every directory it is given, writing a cache
 * for each one without a valid cache. Whether Latin Modern is found does not matter.
 */
export const SEED_TEX = '\\font\\x="Latin Modern Roman" \\end\n';

/** The seeding run, to the end, here (no thread of its own: xetex-seed.ts runs this in one). */
export async function runXeSeed(o: { tree: TexTree; dir: string; engineDir: string; now?: number }): Promise<{ ms: number; history: number; log: string; error?: string }> {
  const t0 = performance.now();
  const now = o.now ?? 1735732800;
  const host = createHost({
    project: new MemoryDisk({ 'texforge-seed.tex': SEED_TEX }),
    trees: o.tree.disks,
    treeFingerprints: o.tree.fingerprints,
    jobname: 'texforge-seed',
    clock: now,
    cache: new NodeDisk(o.dir, { writable: true }),
  });
  const log = () => {
    const b = host.vfs.overlayFile('/p/texforge-seed.log');
    return b ? new TextDecoder('latin1').decode(b) : '';
  };
  const e = await Engine.create({ kind: 'xetex', fs: fontconfigView(host.fs), now, env: texEnvironment(now, o.tree), mode: TF_MODE_DEFAULT, engineDir: o.engineDir });
  try {
    e.boot(['-ini', '-interaction=nonstopmode', '-jobname=texforge-seed', 'texforge-seed.tex']);
    while (e.run(1 << 20) === 'yield') e.ctl.event = 0;
    const history = e.finish();
    return { ms: performance.now() - t0, history, log: log() };
  } catch (err) {
    return { ms: performance.now() - t0, history: 3, log: log(), error: (err as Error).message };
  } finally {
    e.dispose();
  }
}

/** The TeX trees' font directories fontconfig is to list (engine paths), of the disks not skipped. */
export function treeFontDirs(disks: readonly DiskSource[], skip: (i: number) => boolean): string[] {
  const out: string[] = [];
  disks.forEach((d, i) => {
    if (skip(i)) return;
    for (const rel of TREE_FONT_DIRS) if (d.stat(rel)?.kind === 'dir') out.push(`/t/${i}/${rel}`);
  });
  return out;
}
