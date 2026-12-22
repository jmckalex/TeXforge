// LuaLaTeX's cache tree and the computer's fonts (luatex-var.ts; docs/10 §5): when the names
// database must be made or brought up to date, and what the trees' memo keeps of font files. The
// runs themselves are in integration/system-fonts.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { faceRequest, luaCleanName, LUATEX_VAR_MANIFEST, LUATEX_VAR_VERSION, luaotfloadVersionOf, luaVarSeeded, luaVarState, namesDatabaseIn, namesMissingWords, REFRESH_DOC, SEED_DOC } from '../../src/host/luatex-var.ts';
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

describe('a seeding run that saved no names database (luaotfload before 3.27 under LuaTeX 1.18 and later)', () => {
  it("luaotfload's version from its log line, with or without ltluatex's v", () => {
    expect(luaotfloadVersionOf('x\nLua module: luaotfload 2023-08-31 3.26 Lua based OpenType font support\n')).toBe('3.26');
    expect(luaotfloadVersionOf('Lua module: luaotfload 2024-12-03 v3.29 Lua based OpenType font support')).toBe('3.29');
    expect(luaotfloadVersionOf('Lua module: luaotfload-database 2024-12-03 v3.29')).toBeNull();
    expect(luaotfloadVersionOf('')).toBeNull();
  });

  it('the words: TeX Live 2024 or later for an older luaotfload; plainer otherwise', () => {
    expect(namesMissingWords('3.26')).toMatch(/luaotfload \(3\.26\) is older than 3\.27.*LuaLaTeX needs TeX Live 2024 or later/);
    expect(namesMissingWords('3.21')).toMatch(/TeX Live 2024 or later/);
    expect(namesMissingWords('3.29')).not.toMatch(/TeX Live 2024/);
    expect(namesMissingWords(null)).toBe("LuaLaTeX's font name database could not be made: this TeX Live's luaotfload saved none");
  });

  it('namesDatabaseIn: any of the forms luaotfload saves', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'names-'));
    expect(namesDatabaseIn(dir)).toBe(false);
    const names = path.join(dir, 'texmf-var/luatex-cache/generic/names');
    fs.mkdirSync(names, { recursive: true });
    fs.writeFileSync(path.join(names, 'luaotfload-lookup-cache.luc'), '');
    expect(namesDatabaseIn(dir)).toBe(false);
    fs.writeFileSync(path.join(names, 'luaotfload-names.luc.gz'), '');
    expect(namesDatabaseIn(dir)).toBe(true);
  });
});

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
    // a TeX without unicode-math (a basic MiKTeX) still seeds: it is loaded only if installed
    expect(SEED_DOC).toContain('\\IfFileExists{unicode-math.sty}{\\usepackage{unicode-math}}{}');
    expect(SEED_DOC).not.toMatch(/^\\usepackage\{unicode-math\}$/m);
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

describe('a face made elsewhere (face-work.ts): the request from the miss and the font file the run named', () => {
  it("luaotfload's cleanname: lower case, every run of other characters one hyphen", () => {
    expect(luaCleanName('EBGaramond-Regular')).toBe('ebgaramond-regular');
    expect(luaCleanName('Garamond Math_v1.2')).toBe('garamond-math-v1-2');
  });
  it('a face from its file: the name otf.load would give it, or a collection with its subfont', () => {
    expect(faceRequest('ebgaramond-regular', '/t/5/fonts/opentype/public/ebgaramond/EBGaramond-Regular.otf')).toEqual({ face: 'ebgaramond-regular', file: '/t/5/fonts/opentype/public/ebgaramond/EBGaramond-Regular.otf', sub: null });
    expect(faceRequest('lmroman10-regular', '/t/5/fonts/opentype/public/lm/lmroman10-regular.otf')).toMatchObject({ sub: null });
    expect(faceRequest('helvetica-2', '/t/9/Helvetica.ttc')).toEqual({ face: 'helvetica-2', file: '/t/9/Helvetica.ttc', sub: 2 });
  });
  it('none when the file is not the face’s, is not a font, or the face is an instance (the run builds it)', () => {
    expect(faceRequest('ebgaramond-regular', null)).toBeNull();
    expect(faceRequest('ebgaramond-regular', '/t/5/fonts/opentype/public/ebgaramond/EBGaramond-Italic.otf')).toBeNull();
    expect(faceRequest('main', '/p/main.tex')).toBeNull();
    expect(faceRequest('helvetica-2', '/t/9/Helvetica.otf')).toBeNull();
    expect(faceRequest('roboto-wght-400', '/t/6/Roboto.ttf')).toBeNull();
  });
});
