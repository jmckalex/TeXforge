// LuaLaTeX's cache tree and the computer's fonts (luatex-var.ts; docs/10 §5): when the names
// database must be made or brought up to date, and what the trees' memo keeps of font files. The
// runs themselves are in integration/system-fonts.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LUATEX_VAR_MANIFEST, LUATEX_VAR_VERSION, luaVarSeeded, luaVarState, REFRESH_DOC, SEED_DOC } from '../../src/host/luatex-var.ts';
import { MemoDisk } from '../../src/host/tree.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-luatex-var-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function cacheTree(name: string, manifest: object | null): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  if (manifest) fs.writeFileSync(path.join(dir, LUATEX_VAR_MANIFEST), JSON.stringify(manifest));
  return dir;
}

const seeded = { version: LUATEX_VAR_VERSION, engine: 'e', fingerprint: 'trees:x', seededMs: 1, seeded: '' };

describe('luaVarState', () => {
  it('unseeded without a manifest of this version', () => {
    expect(luaVarState(cacheTree('none', null), 'fonts:a')).toBe('unseeded');
    expect(luaVarState(cacheTree('old', { ...seeded, version: LUATEX_VAR_VERSION - 1 }), null)).toBe('unseeded');
    expect(luaVarSeeded(cacheTree('old', null))).toBe(false);
  });

  it("ready when the computer's font files are those the names database was made from, or none is mounted", () => {
    expect(luaVarState(cacheTree('same', { ...seeded, fonts: 'fonts:a' }), 'fonts:a')).toBe('ready');
    expect(luaVarState(cacheTree('no-folders', seeded), null)).toBe('ready');
    expect(luaVarSeeded(cacheTree('same', null))).toBe(true);
  });

  it('fonts-changed when they differ, or the database was made without them', () => {
    expect(luaVarState(cacheTree('changed', { ...seeded, fonts: 'fonts:a' }), 'fonts:b')).toBe('fonts-changed');
    expect(luaVarState(cacheTree('before-folders', seeded), 'fonts:a')).toBe('fonts-changed');
  });

  it("the refresh run is the seeding document with luaotfload's own update, guarded", () => {
    expect(REFRESH_DOC.replace(/\\directlua\{[^]*?\}\n(?=\\begin\{document\})/, '')).toBe(SEED_DOC);
    expect(REFRESH_DOC).toMatch(/pcall\(n\.update, .*, false, false\)/);
  });
});

describe('MemoDisk and font files', () => {
  it("keeps a TeX file's bytes for the life of the process, not a font's", () => {
    const dir = path.join(scratch, 'memo');
    fs.mkdirSync(dir);
    for (const f of ['a.sty', 'f.otf', 'g.TTC', 'h.pfb', 'h.afm']) fs.writeFileSync(path.join(dir, f), f);
    const d = new MemoDisk(new NodeDisk(dir));
    expect(d.read('a.sty')).toBe(d.read('a.sty'));
    for (const f of ['f.otf', 'g.TTC', 'h.pfb', 'h.afm']) {
      const a = d.read(f);
      expect(new TextDecoder().decode(a!), f).toBe(f);
      expect(d.read(f), f).not.toBe(a);
    }
    expect(d.read('absent.otf')).toBeNull();
  });
});
