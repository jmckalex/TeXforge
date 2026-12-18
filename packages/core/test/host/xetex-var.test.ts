// XeTeX's fonts without the engine (xetex-var.ts, xetex-seed.ts): fontconfig's configuration, the
// cache tree's key and state, the font folders' caches forgotten when their fonts change, the view
// of directory times fontconfig is given, and the seeding thread failing cleanly. The runs
// themselves are in integration/xetex.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineFs, FileStat } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import type { SessionResources } from '../../src/host/resources.ts';
import type { TexTree } from '../../src/host/tree.ts';
import { seedWorkerFile, seedXeVar } from '../../src/host/xetex-seed.ts';
import {
  cacheFileDir,
  fontconfigView,
  fontsConf,
  forgetFontFolderCaches,
  localConf,
  prepareXeVar,
  writeXeVarManifest,
  XETEX_VAR_MANIFEST,
  XETEX_VAR_VERSION,
  xeVarDisk,
  xeVarKey,
  xeVarState,
} from '../../src/host/xetex-var.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-xetex-var-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** A fontconfig 2.18 cache file's header (wasm32, little-endian) for `dir`, as fcfreetype writes it. */
function cacheFile(dir: string): Uint8Array {
  const name = new TextEncoder().encode(dir);
  const b = new Uint8Array(56 + name.length + 1 + 16);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, 0xfc02fc04, true);
  dv.setInt32(4, 12, true);
  dv.setInt32(8, b.length, true);
  dv.setInt32(12, 56, true);
  b.set(name, 56);
  return b;
}

describe("fontconfig's configuration", () => {
  it('names the trees, the cache in /v and local.conf; local.conf names the font folders', () => {
    const conf = fontsConf(['/t/2/fonts/opentype', '/t/2/fonts/truetype']);
    expect(conf).toContain('<dir>/t/2/fonts/opentype</dir>');
    expect(conf).toContain('<cachedir>/v/fonts/cache</cachedir>');
    expect(conf).toContain('<include ignore_missing="yes">/v/fonts/conf/local.conf</include>');
    expect(conf).not.toMatch(/type1/);
    expect(localConf(['/t/5', '/t/6'])).toMatch(/<dir>\/t\/5<\/dir>\n {2}<dir>\/t\/6<\/dir>/);
    expect(fontsConf(['/t/1/a&b'])).toContain('<dir>/t/1/a&amp;b</dir>');
  });

  it('prepareXeVar makes the cache directory and local.conf, and leaves an unchanged local.conf alone', () => {
    const dir = path.join(scratch, 'prepare');
    prepareXeVar(dir, { xetexFonts: { treeDirs: [], folders: [{ engine: '/t/4', host: '/Library/Fonts' }] } });
    expect(fs.statSync(path.join(dir, 'fonts/cache')).isDirectory()).toBe(true);
    const conf = path.join(dir, 'fonts/conf/local.conf');
    expect(fs.readFileSync(conf, 'utf8')).toContain('<dir>/t/4</dir>');
    const t = fs.statSync(conf).mtimeMs;
    fs.utimesSync(conf, new Date(0), new Date(0));
    prepareXeVar(dir, { xetexFonts: { treeDirs: [], folders: [{ engine: '/t/4', host: '/Library/Fonts' }] } });
    expect(fs.statSync(conf).mtimeMs).not.toBe(t);
    expect(fs.statSync(conf).mtimeMs).toBe(0);
  });
});

describe("the cache tree's key and state", () => {
  const fps = ['cnf:a', 'user:b', 'tl:c', 'fonts:d', 'xetex:e'];
  it('is the engine build and the trees: not the generated texmf.cnf, not the formats mounted', () => {
    const k = xeVarKey({ fingerprints: fps }, 'build1');
    expect(xeVarKey({ fingerprints: ['cnf:other', ...fps.slice(1)] }, 'build1')).toBe(k);
    expect(xeVarKey({ fingerprints: [...fps, 'fmt:123'] }, 'build1')).toBe(k);
    expect(xeVarKey({ fingerprints: fps }, 'build2')).not.toBe(k);
    expect(xeVarKey({ fingerprints: [...fps.slice(0, 2), 'tl:changed', ...fps.slice(3)] }, 'build1')).not.toBe(k);
  });

  it("unseeded, ready, or fonts-changed by the computer's font files", () => {
    const dir = path.join(scratch, 'state');
    fs.mkdirSync(dir, { recursive: true });
    expect(xeVarState(dir, 'fonts:a')).toBe('unseeded');
    writeXeVarManifest(dir, { engine: 'e', key: 'k', fonts: 'fonts:a' }, 1234, false);
    expect(xeVarState(dir, 'fonts:a')).toBe('ready');
    expect(xeVarState(dir, null)).toBe('ready');
    expect(xeVarState(dir, 'fonts:b')).toBe('fonts-changed');
    writeXeVarManifest(dir, { engine: 'e', key: 'k', fonts: 'fonts:b' }, 50, true);
    const m = JSON.parse(fs.readFileSync(path.join(dir, XETEX_VAR_MANIFEST), 'utf8'));
    expect(m).toMatchObject({ version: XETEX_VAR_VERSION, fonts: 'fonts:b', seededMs: 1234, refreshedMs: 50 });
    expect(xeVarState(dir, 'fonts:b')).toBe('ready');
    fs.writeFileSync(path.join(dir, XETEX_VAR_MANIFEST), JSON.stringify({ ...m, version: XETEX_VAR_VERSION - 1 }));
    expect(xeVarState(dir, 'fonts:b')).toBe('unseeded');
  });
});

describe("the font folders' caches", () => {
  it("reads a cache file's directory, and forgets only the font folders' caches (and stale locks)", () => {
    expect(cacheFileDir(cacheFile('/t/2/fonts/opentype/public/lm'))).toBe('/t/2/fonts/opentype/public/lm');
    expect(cacheFileDir(new Uint8Array(10))).toBeNull();
    const dir = path.join(scratch, 'forget');
    const cache = path.join(dir, 'fonts/cache');
    fs.mkdirSync(cache, { recursive: true });
    const files: Record<string, string> = { a: '/t/2/fonts/opentype/public/lm', b: '/t/5', c: '/t/5/Supplemental', d: '/t/6', e: '/t/50' };
    for (const [n, d] of Object.entries(files)) fs.writeFileSync(path.join(cache, `${n}-le32d8.cache-12`), cacheFile(d));
    fs.writeFileSync(path.join(cache, 'junk-le32d8.cache-12'), 'not a cache');
    fs.mkdirSync(path.join(cache, 'a-le32d8.cache-12.LCK'));
    expect(forgetFontFolderCaches(dir, ['/t/5', '/t/6'])).toBe(4);
    expect(fs.readdirSync(cache).sort()).toEqual(['a-le32d8.cache-12', 'e-le32d8.cache-12']);
  });
});

describe('what fontconfig is given', () => {
  const stats: Record<string, FileStat> = {
    '/t/2/fonts': { kind: 'dir', size: 0, mtime: 1700000000 },
    '/t/2/fonts/a.otf': { kind: 'file', size: 10, mtime: 1700000000 },
  };
  const base = { stat: (p: string) => stats[p] ?? null, readdir: () => ['a.otf'] } as unknown as EngineFs;
  it("directories at time 0 on a lookup's stat; files, and a full stat, as they are", () => {
    const v = fontconfigView(base);
    expect(v.stat('/t/2/fonts', 'probe')).toEqual({ kind: 'dir', size: 0, mtime: 0 });
    expect(v.stat('/t/2/fonts', 'full')).toEqual(stats['/t/2/fonts']);
    expect(v.stat('/t/2/fonts/a.otf', 'probe')).toEqual(stats['/t/2/fonts/a.otf']);
    expect(v.stat('/none', 'probe')).toBeNull();
    expect(v.readdir('/t/2/fonts')).toEqual(['a.otf']);
  });

  it("the cache tree hears the first cache file looked for and not found, and removes fontconfig's lock directories", () => {
    const dir = path.join(scratch, 'disk');
    fs.mkdirSync(path.join(dir, 'fonts/cache'), { recursive: true });
    let misses = 0;
    const d = xeVarDisk(dir, () => misses++);
    expect(d.stat('fonts/conf/local.conf')).toBeNull();
    expect(misses).toBe(0);
    expect(d.stat('fonts/cache/x-le32d8.cache-12')).toBeNull();
    expect(d.read('fonts/cache/y-le32d8.cache-12')).toBeNull();
    expect(misses).toBe(1);
    expect(d.mkdir('fonts/cache/x-le32d8.cache-12.LCK')).toBe(true);
    expect(d.unlink('fonts/cache/x-le32d8.cache-12.LCK')).toBe(true);
    expect(fs.existsSync(path.join(dir, 'fonts/cache/x-le32d8.cache-12.LCK'))).toBe(false);
    expect(new NodeDisk(dir, { writable: true }).unlink('fonts')).toBe(false);
  });
});

describe('the seeding thread', () => {
  it('is found beside the module, and fails cleanly when the distribution cannot be opened', async () => {
    expect(seedWorkerFile()).toMatch(/xetex-seed-worker\.ts$/);
    const engineDir = path.join(scratch, 'engine');
    fs.mkdirSync(engineDir, { recursive: true });
    fs.writeFileSync(path.join(engineDir, 'tfxetex.wasm'), 'not an engine');
    const resources: SessionResources = { engineDir, toolDir: null, texdistData: path.join(scratch, 'texdist'), builtinTree: null, xetexSupport: null, dataDir: path.join(scratch, 'data') };
    const dir = path.join(scratch, 'seed');
    const tree: TexTree = { label: 'x', kind: 'builtin', disks: [], fingerprints: ['cnf:a', 'b'], fingerprint: 'x', env: {}, formats: {} };
    const r = await seedXeVar({ tree, dir, resources, refresh: false, now: 0 });
    expect(r).toMatchObject({ ok: false, where: 'worker' });
    expect(r.error).toMatch(/font list could not be prepared/);
    expect(xeVarState(dir, null)).toBe('unseeded');
  });
});
