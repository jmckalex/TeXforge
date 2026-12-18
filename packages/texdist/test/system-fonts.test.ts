/**
 * The computer's font folders for LuaLaTeX (system-fonts.ts, docs/10 §5): which folders, the
 * fingerprint of the font files in them, and how the trees mount them (OSFONTDIR).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfinedDisk } from '../src/confined-disk.ts';
import { fakeHost, nodeHost } from '../src/platform.ts';
import { fontFiles, systemFontDirs } from '../src/system-fonts.ts';
import { openTrees } from '../src/trees.ts';

const tmp = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'texforge-system-fonts-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('systemFontDirs', () => {
  it("macOS: the user's, the computer's, the network's and the system's folders, then the fonts it downloads", () => {
    const host = fakeHost('darwin');
    host.fs.dir('/System/Library/AssetsV2/com_apple_MobileAsset_Font7/abc.asset/AssetData');
    host.fs.dir('/System/Library/AssetsV2/com_apple_MobileAsset_Font6');
    host.fs.dir('/System/Library/AssetsV2/com_apple_MobileAsset_DictionaryServices');
    expect(systemFontDirs(host)).toEqual([
      '/Users/user/Library/Fonts',
      '/Library/Fonts',
      '/Network/Library/Fonts',
      '/System/Library/Fonts',
      '/System/Library/AssetsV2/com_apple_MobileAsset_Font6',
      '/System/Library/AssetsV2/com_apple_MobileAsset_Font7',
    ]);
    // The fixed folders whether or not they exist: the list, and the texmf.cnf, do not change when one is made.
    expect(systemFontDirs(fakeHost('darwin'))).toHaveLength(4);
  });

  it("Windows: the user's fonts, then Windows'", () => {
    expect(systemFontDirs(fakeHost('win32', { env: { LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local', WINDIR: 'D:\\Windows' } }))).toEqual([
      'C:\\Users\\user\\AppData\\Local\\Microsoft\\Windows\\Fonts',
      'D:\\Windows\\Fonts',
    ]);
    expect(systemFontDirs(fakeHost('win32'))).toEqual(['C:\\Users\\user\\AppData\\Local\\Microsoft\\Windows\\Fonts', 'C:\\Windows\\Fonts']);
  });

  it("Linux: fontconfig's default folders, the user's first", () => {
    expect(systemFontDirs(fakeHost('linux'))).toEqual(['/home/user/.local/share/fonts', '/home/user/.fonts', '/usr/local/share/fonts', '/usr/share/fonts']);
    expect(systemFontDirs(fakeHost('linux', { env: { XDG_DATA_HOME: '/data' } }))[0]).toBe('/data/fonts');
  });
});

describe('fontFiles', () => {
  it('changes when a font is installed, replaced or removed, and not for other files', () => {
    const root = nodePath.join(tmp, 'walk');
    const user = nodePath.join(root, 'user');
    const local = nodePath.join(root, 'local');
    fs.mkdirSync(nodePath.join(local, 'sub'), { recursive: true });
    fs.mkdirSync(user);
    fs.writeFileSync(nodePath.join(local, 'A.otf'), 'a');
    fs.writeFileSync(nodePath.join(local, 'sub', 'B.ttc'), 'bb');
    fs.writeFileSync(nodePath.join(user, 'C.TTF'), 'c');
    const host = nodeHost({ allowRun: false });
    const dirs = [user, local, nodePath.join(root, 'absent')];
    const first = fontFiles(host, dirs);
    expect(first.count).toBe(3);
    expect(first.truncated).toBe(false);
    expect(first.fingerprint).toMatch(/^fonts:[0-9a-f]{32}$/);
    expect(fontFiles(host, dirs).fingerprint).toBe(first.fingerprint);

    fs.writeFileSync(nodePath.join(local, '.DS_Store'), 'x');
    fs.writeFileSync(nodePath.join(local, 'catalogue.xml'), 'x');
    expect(fontFiles(host, dirs).fingerprint).toBe(first.fingerprint);

    fs.writeFileSync(nodePath.join(local, 'D.pfb'), 'd');
    const installed = fontFiles(host, dirs);
    expect(installed.count).toBe(4);
    expect(installed.fingerprint).not.toBe(first.fingerprint);

    fs.writeFileSync(nodePath.join(local, 'A.otf'), 'a, a newer version');
    const replaced = fontFiles(host, dirs).fingerprint;
    expect(replaced).not.toBe(installed.fingerprint);

    fs.rmSync(nodePath.join(local, 'sub', 'B.ttc'));
    const removed = fontFiles(host, dirs);
    expect(removed.count).toBe(3);
    expect(removed.fingerprint).not.toBe(replaced);
    // The same files in folders in another order are another set.
    expect(fontFiles(host, [local, user]).fingerprint).not.toBe(fontFiles(host, [user, local]).fingerprint);
  });

  it('stops at its limit, and says so', () => {
    const host = fakeHost('linux');
    for (let i = 0; i < 5; i++) host.fs.file(`/usr/share/fonts/f${i}.ttf`, 'x');
    const r = fontFiles(host, ['/usr/share/fonts'], { limit: 3 });
    expect(r.truncated).toBe(true);
    expect(fontFiles(host, ['/usr/share/fonts']).truncated).toBe(false);
  });
});

describe('the trees with the font folders', () => {
  // A built-in tree of one file, and two font folders (one absent).
  const tree = nodePath.join(tmp, 'tree');
  fs.mkdirSync(nodePath.join(tree, 'tex'), { recursive: true });
  fs.writeFileSync(nodePath.join(tree, 'tex', 'a.sty'), '');
  fs.writeFileSync(nodePath.join(tree, 'ls-R'), '% ls-R -- filename database for kpathsea; do not change this line.\n./:\ntex\nls-R\n\n./tex:\na.sty\n');
  const fontsA = nodePath.join(tmp, 'fonts-a');
  const fontsB = nodePath.join(tmp, 'fonts-b');
  fs.mkdirSync(fontsA);
  fs.writeFileSync(nodePath.join(fontsA, 'One.otf'), 'one');
  const open = (systemFonts?: string[]) =>
    openTrees({ host: nodeHost({ allowRun: false, env: {} }), prefer: 'builtin', builtinTree: tree, userTree: null, ...(systemFonts ? { systemFonts } : {}) });

  it('mounts them after the trees, outside TEXMF, named by OSFONTDIR, which every font path searches below', () => {
    const plain = open();
    const ts = open([fontsA, fontsB]);
    expect(ts.fontTrees.map((t) => [t.enginePath, t.role, t.hostPath])).toEqual([
      ['/t/2', 'fonts', fontsA],
      ['/t/3', 'fonts', fontsB],
    ]);
    const cnf = ts.engineCnf('lualatex');
    expect(cnf.raw('OSFONTDIR')).toBe('{/t/2,/t/3}');
    expect(cnf.path('TEXMF').map((e) => e.spec)).toEqual(['!!/t/1']);
    expect(cnf.value('TEXMFDBS')).toBe('{!!/t/1}');
    expect(cnf.value('SYSTEXMF')).toBe('/t/1');
    for (const v of ['OPENTYPEFONTS', 'TTFONTS', 'T1FONTS', 'AFMFONTS']) {
      const elts = cnf.path(v).filter((e) => e.dir.startsWith('/t/2') || e.dir.startsWith('/t/3'));
      expect(elts.map((e) => [e.dir, e.recursive]), v).toEqual([
        ['/t/2', true],
        ['/t/3', true],
      ]);
    }
    // Without font folders the trees are as they were.
    expect(plain.fontTrees).toEqual([]);
    expect(plain.engineCnf('lualatex').raw('OSFONTDIR')).toBe('/please/set/osfontdir/in/the/environment');
    expect(open([fontsA]).engineCnf('lualatex').raw('OSFONTDIR')).toBe('/t/2');
  });

  it('a font installed changes the font files, not the trees (formats and caches keyed by them stay)', () => {
    const before = open([fontsA, fontsB]);
    const files = before.fontFiles();
    expect(files.count).toBe(1);
    fs.writeFileSync(nodePath.join(fontsA, 'Two.ttf'), 'two');
    try {
      const after = open([fontsA, fontsB]);
      expect(after.fingerprint).toBe(before.fingerprint);
      expect(after.texmfCnf).toBe(before.texmfCnf);
      expect(after.fontFiles().count).toBe(2);
      expect(after.fontFiles().fingerprint).not.toBe(files.fingerprint);
      // Read once per set: a set is opened afresh for each session.
      expect(before.fontFiles()).toBe(files);
      // The engine reads the folder as it is.
      expect(after.fontTrees[0]!.source.list('')).toEqual(['One.otf', 'Two.ttf']);
      expect(after.fontTrees[1]!.source.stat('')).toBeNull();
    } finally {
      fs.rmSync(nodePath.join(fontsA, 'Two.ttf'));
    }
  });
});

describe.skipIf(process.platform === 'win32')('ConfinedDisk with followLinks', () => {
  it('reads a link that leads out of the folder, which it otherwise refuses', () => {
    const dir = nodePath.join(tmp, 'linked');
    const elsewhere = nodePath.join(tmp, 'elsewhere');
    fs.mkdirSync(dir);
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(nodePath.join(elsewhere, 'Kept.otf'), 'kept');
    fs.symlinkSync(nodePath.join(elsewhere, 'Kept.otf'), nodePath.join(dir, 'Kept.otf'));
    expect(new ConfinedDisk(dir).read('Kept.otf')).toBeNull();
    expect(new TextDecoder().decode(new ConfinedDisk(dir, { followLinks: true }).read('Kept.otf')!)).toBe('kept');
    expect(new ConfinedDisk(dir, { followLinks: true }).list('')).toEqual(['Kept.otf']);
    // Still no climbing out by name.
    expect(new ConfinedDisk(dir, { followLinks: true }).read('../elsewhere/Kept.otf')).toBeNull();
  });
});
