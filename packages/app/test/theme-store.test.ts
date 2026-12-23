// The store of installed colour themes, in a folder of its own for each test: installing from the
// Marketplace (a stand-in) and from files, loading, replacing, removing, and what it leaves alone.
// The conversion to TeXforge's colours has its own tests (color-theme.test.ts); here a stand-in
// takes its place, but for one test with the real one.

import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sanitizeUserSettings } from '../src/main/settings.ts';
import type { Marketplace } from '../src/main/themes/marketplace.ts';
import { ThemeStore } from '../src/main/themes/store.ts';
import { readThemeWithIncludes, readVsix } from '../src/main/themes/vsix.ts';
import type * as ColorThemes from '../src/shared/color-theme.ts';

const conversion = vi.hoisted(() => ({ real: false, mark: '', calls: 0 }));

vi.mock('../src/shared/color-theme.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof ColorThemes>();
  return {
    ...actual,
    convertVsCodeTheme: (theme: ColorThemes.VsCodeTheme, meta: { id: string; name: string; uiTheme?: string }): ColorThemes.ColorTheme => {
      conversion.calls++;
      if (conversion.real) return actual.convertVsCodeTheme(theme, meta);
      const background = theme.colors!['editor.background']!;
      // colours that refuse or break the conversion, as the real one never does
      if (background === '#bad000') throw new Error('The theme’s background is not a colour.');
      if (background === '#bad001') throw new TypeError('Cannot read properties of undefined');
      const kind = meta.uiTheme === 'vs' || theme.type === 'light' ? 'light' : 'dark';
      return { id: meta.id, name: meta.name, kind, background, vars: { '--bg': background + conversion.mark } };
    },
  };
});

/** A .vsix holding these files under extension/, each packed by `pack`. */
function zip(files: Record<string, string | Buffer>, pack: (content: string | Buffer) => Buffer = (content) => deflateRawSync(content)): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [file, content] of Object.entries(files)) {
    const name = Buffer.from(`extension/${file}`);
    const packed = pack(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(Buffer.byteLength(content), 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    directory.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

/** An extension whose themes are label → background colour. */
function extension(themes: Record<string, string>, id = { publisher: 'dracula-theme', name: 'theme-dracula', version: '2.25.1' }): Buffer {
  const labels = Object.keys(themes);
  return zip({
    'package.json': JSON.stringify({ ...id, contributes: { themes: labels.map((label, i) => ({ label, uiTheme: 'vs-dark', path: `./${i}.json` })) } }),
    ...Object.fromEntries(labels.map((label, i) => [`${i}.json`, JSON.stringify({ colors: { 'editor.background': themes[label] } })])),
  });
}

/** Colours the stand-in conversion refuses, or breaks on. */
const REFUSED = '#bad000';
const BROKEN = '#bad001';

const DRACULA = 'dracula-theme.theme-dracula';
const dracula = (): Buffer => extension({ 'Dracula Theme': '#282a36', 'Dracula Theme Soft': '#343746' });

/** The Marketplace as far as the store sees it: what `packages` holds can be downloaded. */
const packages = new Map<string, { version: string; vsix: Buffer }>();
const marketplace: Marketplace = {
  search: async () => [],
  download: async (id) => {
    const found = packages.get(id);
    if (!found) throw new Error(`The VS Code Marketplace has no extension called ${id}.`);
    return found;
  },
};

let tmp = '';
let dir = '';
const warnings: string[] = [];

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'tf-themes-'));
  dir = path.join(tmp, 'themes');
  packages.clear();
  packages.set(DRACULA, { version: '2.25.1', vsix: dracula() });
  conversion.real = false;
  conversion.mark = '';
  conversion.calls = 0;
  warnings.length = 0;
  vi.spyOn(console, 'warn').mockImplementation((message) => void warnings.push(String(message)));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

const load = (): Promise<ThemeStore> => ThemeStore.load(dir, marketplace);
const ids = (store: ThemeStore): string[] => store.list().map((t) => t.id);
/** A file in the test's folder (outside the store's), and its path. */
const put = async (name: string, content: string | Buffer): Promise<string> => {
  const file = path.join(tmp, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
};

describe('installing from the Marketplace', () => {
  it('installs an extension’s themes and has them at the next start', async () => {
    const store = await load();
    expect(store.list()).toEqual([]);
    const changes = vi.fn();
    store.onChange(changes);
    const installed = await store.installExtension(DRACULA);
    expect(installed).toEqual([
      { id: `${DRACULA}/dracula-theme`, name: 'Dracula Theme', kind: 'dark', source: `${DRACULA} 2.25.1` },
      { id: `${DRACULA}/dracula-theme-soft`, name: 'Dracula Theme Soft', kind: 'dark', source: `${DRACULA} 2.25.1` },
    ]);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(store.list()).toEqual(installed);
    expect(store.get(`${DRACULA}/dracula-theme-soft`)).toEqual({ id: `${DRACULA}/dracula-theme-soft`, name: 'Dracula Theme Soft', kind: 'dark', background: '#343746', vars: { '--bg': '#343746' } });
    expect(store.get('')).toBeNull();
    expect(store.get(`${DRACULA}/other`)).toBeNull();
    // what is handed out is a copy
    store.get(`${DRACULA}/dracula-theme`)!.vars['--bg'] = 'red';
    store.list()[0]!.name = 'changed';
    expect(store.get(`${DRACULA}/dracula-theme`)!.vars['--bg']).toBe('#282a36');
    expect(store.list()[0]!.name).toBe('Dracula Theme');

    // one file each, and no temporary one left
    expect((await readdir(dir)).sort()).toEqual([`${DRACULA}~dracula-theme-soft.json`, `${DRACULA}~dracula-theme.json`]);
    expect(JSON.parse(await readFile(path.join(dir, `${DRACULA}~dracula-theme.json`), 'utf8'))).toEqual({
      texforgeTheme: 1,
      id: `${DRACULA}/dracula-theme`,
      name: 'Dracula Theme',
      kind: 'dark',
      source: `${DRACULA} 2.25.1`,
      uiTheme: 'vs-dark',
      theme: { colors: { 'editor.background': '#282a36' } },
    });
    expect((await load()).list()).toEqual(installed);
    expect(warnings).toEqual([]);
  });

  it('converts when a theme is asked for, so that a better conversion reaches themes installed before it', async () => {
    await (await load()).installExtension(DRACULA);
    conversion.mark = ' better';
    expect((await load()).get(`${DRACULA}/dracula-theme`)!.vars['--bg']).toBe('#282a36 better');
  });

  it('gives each label an ID of its own, in lower case', async () => {
    packages.set('Some.Pack', { version: '1.0.0', vsix: extension({ Dark: '#000000', 'Dark+': '#000001', 'Dárk  2': '#000002', 'Dark 2': '#000003', 暗い: '#000004' }) });
    const installed = await (await load()).installExtension('Some.Pack');
    expect(installed.slice(0, 4).map((t) => t.id)).toEqual(['some.pack/dark', 'some.pack/dark-2', 'some.pack/dark-2-2', 'some.pack/dark-2-3']);
    expect(installed[4]!.id).toMatch(/^some\.pack\/theme-[0-9a-f]{8}$/);
    expect(installed[4]!.name).toBe('暗い');
  });

  it('replaces the themes of an extension installed again, and leaves the others', async () => {
    const store = await load();
    await store.installExtension(DRACULA);
    await store.installFile(await put('mine.json', JSON.stringify({ name: 'Mine', colors: { 'editor.background': '#111111' } })));
    packages.set(DRACULA, { version: '3.0.0', vsix: extension({ 'Dracula Theme Soft': '#000000', 'Dracula Day': '#ffffff' }) });
    const changes = vi.fn();
    store.onChange(changes);
    await store.installExtension(DRACULA);
    expect(ids(store)).toEqual([`${DRACULA}/dracula-day`, `${DRACULA}/dracula-theme-soft`, 'file/mine']);
    expect(store.get(`${DRACULA}/dracula-theme-soft`)!.background).toBe('#000000');
    expect(store.list()[1]!.source).toBe(`${DRACULA} 3.0.0`);
    expect((await readdir(dir)).sort()).toEqual([`${DRACULA}~dracula-day.json`, `${DRACULA}~dracula-theme-soft.json`, 'file~mine.json']);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ids(await load())).toEqual(ids(store));
  });

  it('makes changes asked for at once one after another', async () => {
    packages.set('other.pack', { version: '1.0.0', vsix: extension({ Other: '#000000' }) });
    const store = await load();
    await Promise.all([store.installExtension(DRACULA), store.installExtension('other.pack'), store.installExtension(DRACULA)]);
    await Promise.all([store.remove('other.pack/other'), store.remove('other.pack/other')]);
    expect(ids(store)).toEqual([`${DRACULA}/dracula-theme`, `${DRACULA}/dracula-theme-soft`]);
    expect(await readdir(dir)).toHaveLength(2);
  });

  it('rejects with a sentence, and changes nothing, when there is nothing to install', async () => {
    const store = await load();
    const changes = vi.fn();
    store.onChange(changes);
    await expect(store.installExtension('../../etc')).rejects.toThrow(/not an extension ID/);
    await expect(store.installExtension('no.such')).rejects.toThrow('The VS Code Marketplace has no extension called no.such.');
    packages.set('no.themes', { version: '1.0.0', vsix: zip({ 'package.json': '{}' }) });
    await expect(store.installExtension('no.themes')).rejects.toThrow(/has no colour theme/);
    packages.set('no.zip', { version: '1.0.0', vsix: Buffer.from('<html>') });
    await expect(store.installExtension('no.zip')).rejects.toThrow(/not a ZIP package/);
    expect(changes).not.toHaveBeenCalled();
    await expect(readdir(dir)).rejects.toThrow(/ENOENT/);
  });

  it('installs the themes that convert, and rejects with the reason when none does', async () => {
    const store = await load();
    packages.set('mixed.pack', { version: '1.0.0', vsix: extension({ Refused: REFUSED, Broken: BROKEN, Good: '#000000' }) });
    expect((await store.installExtension('mixed.pack')).map((t) => t.name)).toEqual(['Good']);
    expect(await readdir(dir)).toEqual(['mixed.pack~good.json']);
    // installed again with none that converts: what was there stays
    packages.set('mixed.pack', { version: '2.0.0', vsix: extension({ Refused: REFUSED }) });
    await expect(store.installExtension('mixed.pack')).rejects.toThrow('The theme’s background is not a colour.');
    packages.set('mixed.pack', { version: '2.0.0', vsix: extension({ Broken: BROKEN }) });
    await expect(store.installExtension('mixed.pack')).rejects.toThrow('TeXforge could not convert the theme Broken.');
    expect(ids(store)).toEqual(['mixed.pack/good']);
  });

  it('gets TeXforge’s colours from the real conversion', async () => {
    conversion.real = true;
    const installed = await (await load()).installExtension(DRACULA);
    expect(installed.map((t) => [t.name, t.kind])).toEqual([['Dracula Theme', 'dark'], ['Dracula Theme Soft', 'dark']]);
    const theme = (await load()).get(`${DRACULA}/dracula-theme`)!;
    expect(theme).toMatchObject({ id: `${DRACULA}/dracula-theme`, name: 'Dracula Theme', kind: 'dark', background: '#282a36' });
    expect(theme.vars['--bg']).toBe('#282a36');
  });

  it('says so when a theme cannot be saved', async () => {
    await writeFile(dir, 'a file where the folder should be');
    const store = await load();
    await expect(store.installExtension(DRACULA)).rejects.toThrow(/TeXforge could not save the theme \(E/);
    expect(store.list()).toEqual([]);
  });
});

describe('removing and loading', () => {
  it('removes a theme and its file, and nothing else', async () => {
    const store = await load();
    await store.installExtension(DRACULA);
    await writeFile(path.join(dir, 'notes.json'), '{}');
    const changes = vi.fn();
    const unsubscribe = store.onChange(changes);
    await store.remove(`${DRACULA}/dracula-theme`);
    expect(ids(store)).toEqual([`${DRACULA}/dracula-theme-soft`]);
    expect((await readdir(dir)).sort()).toEqual([`${DRACULA}~dracula-theme-soft.json`, 'notes.json']);
    expect(changes).toHaveBeenCalledTimes(1);
    // what is not installed, a file's name among it, is left alone
    for (const id of [`${DRACULA}/dracula-theme`, 'notes', '../notes', '']) await store.remove(id);
    expect(await readdir(dir)).toHaveLength(2);
    expect(changes).toHaveBeenCalledTimes(1);
    // a file that has gone already is no failure
    await rm(path.join(dir, `${DRACULA}~dracula-theme-soft.json`));
    unsubscribe();
    await store.remove(`${DRACULA}/dracula-theme-soft`);
    expect(store.list()).toEqual([]);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('keeps going when a listener fails', async () => {
    const store = await load();
    const second = vi.fn();
    store.onChange(() => {
      throw new Error('boom');
    });
    store.onChange(second);
    await store.installExtension(DRACULA);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('skips a damaged file with a warning and leaves it where it is', async () => {
    await (await load()).installExtension(DRACULA);
    const good = await readFile(path.join(dir, `${DRACULA}~dracula-theme.json`), 'utf8');
    const damaged: Record<string, string> = {
      'file~cut.json': good.slice(0, 40),
      'file~null.json': 'null',
      // a theme of someone's own, not saved by TeXforge
      'mine.json': JSON.stringify({ colors: { 'editor.background': '#000000' } }),
      // a saved theme under another name
      'copy.json': good,
      // one without its kind
      'file~kindless.json': JSON.stringify({ texforgeTheme: 1, id: 'file/kindless', name: 'K', source: 'k.json', theme: { colors: {} } }),
    };
    for (const [name, content] of Object.entries(damaged)) await writeFile(path.join(dir, name), content);
    await mkdir(path.join(dir, 'file~folder.json'));
    await writeFile(path.join(dir, '.0123456789ab.tf-save'), 'half written');
    warnings.length = 0;
    const store = await load();
    expect(ids(store)).toEqual([`${DRACULA}/dracula-theme`, `${DRACULA}/dracula-theme-soft`]);
    expect(warnings).toHaveLength(6);
    expect(warnings.every((w) => w.includes('was skipped'))).toBe(true);
    for (const id of ['file/cut', 'file/null', 'file/kindless']) await store.remove(id);
    for (const [name, content] of Object.entries(damaged)) expect(await readFile(path.join(dir, name), 'utf8'), name).toBe(content);
  });

  it('gives TeXforge’s own colours for a theme that cannot be converted when asked for', async () => {
    await mkdir(dir, { recursive: true });
    const refused = { texforgeTheme: 1, id: 'file/refused', name: 'R', kind: 'dark', source: 'r.json', path: '/r.json', theme: { colors: { 'editor.background': REFUSED } } };
    await writeFile(path.join(dir, 'file~refused.json'), JSON.stringify(refused));
    const store = await load();
    expect(ids(store)).toEqual(['file/refused']);
    expect(store.get('file/refused')).toBeNull();
    expect(warnings.join()).toContain('file~refused.json');
  });

  it('reads a theme again when it could not be read before: only what was converted is kept', async () => {
    await (await load()).installExtension(DRACULA);
    const store = await load();
    const file = path.join(dir, `${DRACULA}~dracula-theme-soft.json`);
    const content = await readFile(file);
    await rm(file);
    expect(store.get(`${DRACULA}/dracula-theme-soft`)).toBeNull();
    await writeFile(file, content);
    expect(store.get(`${DRACULA}/dracula-theme-soft`)!.background).toBe('#343746');
  });

  it('converts nothing at a start but the theme asked for', async () => {
    await (await load()).installExtension(DRACULA);
    conversion.calls = 0;
    const store = await load();
    expect(store.list().map((t) => [t.name, t.kind])).toEqual([['Dracula Theme', 'dark'], ['Dracula Theme Soft', 'dark']]);
    expect(conversion.calls).toBe(0);
    expect(store.get(`${DRACULA}/dracula-theme-soft`)!.background).toBe('#343746');
    store.get(`${DRACULA}/dracula-theme-soft`);
    expect(conversion.calls).toBe(1);
  });

  it('starts empty, and makes no folder, when there is none', async () => {
    expect((await load()).list()).toEqual([]);
    await expect(readdir(dir)).rejects.toThrow(/ENOENT/);
    expect(warnings).toEqual([]);
  });
});

describe('a package cannot take much room or time', () => {
  const colours = { colors: { 'editor.background': '#000000' } };
  /** A theme file of `json`, as large as `size` with blanks. */
  const padded = (json: unknown, size: number): string => JSON.stringify(json).padEnd(size, ' ');
  const storedBytes = async (): Promise<number> => {
    let total = 0;
    for (const name of await readdir(dir)) total += (await stat(path.join(dir, name))).size;
    return total;
  };
  const stored = async (name: string): Promise<{ theme: Record<string, unknown> }> => JSON.parse(await readFile(path.join(dir, name), 'utf8')) as { theme: Record<string, unknown> };

  it('limits every text it takes from a package', async () => {
    const long = 'x'.repeat(100_000);
    const vsix = zip({
      'package.json': JSON.stringify({ publisher: 'long', name: 'pack', version: long, displayName: long, contributes: { themes: [1, 2, 3].map(() => ({ label: long, uiTheme: long, path: './t.json' })) } }),
      't.json': JSON.stringify({ ...colours, name: long, type: long }),
    });
    const installed = await (await load()).installFile(await put('long.vsix', vsix));
    expect(installed).toHaveLength(3);
    for (const theme of installed) {
      expect(theme.name.length).toBeLessThanOrEqual(100);
      expect(theme.source.length).toBeLessThanOrEqual('long.pack '.length + 64);
    }
    expect(await storedBytes()).toBeLessThan(5_000);
    // a theme file of its own: its name, or the file’s
    const named = await (await load()).installFile(await put('mine.json', JSON.stringify({ ...colours, name: long })));
    expect(named[0]!.name).toBe('x'.repeat(100));
  });

  it('reads no more than 16 MB of themes from one package, a file named twice counted twice', async () => {
    const vsix = zip({
      'package.json': JSON.stringify({ publisher: 'big', name: 'pack', contributes: { themes: Array.from({ length: 10 }, (_, i) => ({ label: `T${i + 1}`, path: './t.json' })) } }),
      't.json': padded(colours, 1_900_000),
    });
    expect((await readVsix(vsix)).themes.map((t) => t.label)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8']);
  });

  it('keeps of a theme only what the conversion reads', async () => {
    const theme = {
      name: 'T',
      semanticTokenColors: { class: '#ffffff' },
      colors: { 'editor.background': '#000000', unset: null, odd: 'red' },
      tokenColors: [
        {},
        { settings: {} },
        { scope: 'comment', settings: {} },
        { name: 'Comments', scope: 'comment', settings: { foreground: '#111111', other: 1 } },
        { scope: '', settings: { foreground: '#222222' } },
        { settings: { background: '#333333' } },
        { scope: 'a, b,', settings: { fontStyle: '' } },
        { scope: ['c d'], settings: { foreground: 'red', fontStyle: 'bold' } },
        { scope: [], settings: { foreground: '#444444' } },
      ],
    };
    await (await load()).installFile(await put('t.json', JSON.stringify(theme)));
    expect((await stored('file~t.json')).theme).toEqual({
      name: 'T',
      colors: { 'editor.background': '#000000', unset: '', odd: '' },
      tokenColors: [
        { settings: { foreground: '#222222', background: '#333333' } },
        { scope: 'comment', settings: { foreground: '#111111' } },
        { scope: 'a,b', settings: { fontStyle: '' } },
        { scope: 'c d', settings: { fontStyle: 'bold' } },
      ],
    });
  });

  it('reads at most 5000 selectors of one scope text and 20 000 of one theme', async () => {
    const scope = Array.from({ length: 6000 }, (_, i) => `s${i}`).join(',');
    const rule = { scope, settings: { foreground: '#111111' } };
    await (await load()).installFile(await put('many.json', JSON.stringify({ ...colours, tokenColors: [rule, rule, rule, rule, rule] })));
    const rules = (await stored('file~many.json')).theme['tokenColors'] as Array<{ scope: string }>;
    expect(rules.map((r) => r.scope.split(',').length)).toEqual([5000, 5000, 5000, 5000]);
  });

  it('keeps a limit on the colours of a theme', async () => {
    const colors = Object.fromEntries(Array.from({ length: 10_500 }, (_, i) => [`k${i}`, '#000000']));
    await (await load()).installFile(await put('colourful.json', JSON.stringify({ colors })));
    expect(Object.keys((await stored('file~colourful.json')).theme['colors'] as object)).toHaveLength(10_000);
  });

  it('counts that limit for the merged theme, keeping the including file’s colours', async () => {
    const many = (prefix: string, length: number): Record<string, string> => Object.fromEntries(Array.from({ length }, (_, i) => [`${prefix}${i}`, '#000000']));
    await put('in/base.json', JSON.stringify({ colors: { 'editor.background': '#222222', ...many('base', 10_000) } }));
    await (await load()).installFile(await put('in/chain.json', JSON.stringify({ include: './base.json', colors: { 'editor.background': '#111111', ...many('own', 100) } })));
    const colors = (await stored('file~chain.json')).theme['colors'] as Record<string, string>;
    expect(Object.keys(colors)).toHaveLength(10_000);
    expect(colors).toMatchObject({ 'editor.background': '#111111', own0: '#000000', own99: '#000000', base0: '#000000' });
  });

  it('holds a theme file and all it includes to 16 MB together', async () => {
    const chain = async (folder: string, files: number): Promise<string> => {
      for (let n = 1; n <= files; n++) await put(`${folder}/${n}.json`, padded(n < files ? { include: `./${n + 1}.json` } : colours, 1_900_000));
      return path.join(tmp, folder, '1.json');
    };
    const store = await load();
    await store.installFile(await chain('eight', 8)); // 15.2 MB
    await expect(store.installFile(await chain('nine', 9))).rejects.toThrow(/come to more than TeXforge reads/);
    expect(ids(store)).toEqual(['file/1']);
  });

  it('reads at the next start whatever it installs, also bytes that grow when they are decoded', async () => {
    // a byte that is no UTF-8 takes three once decoded: 11 MB of them in a package, 34 MB saved
    const bytes = Buffer.alloc(1_900_000, 0xff);
    const link = (n: number): Buffer =>
      Buffer.concat([Buffer.from(`{${n < 5 ? `"include":"./${n + 1}.json",` : ''}"colors":{"editor.background":"#000000","k${n}`), bytes, Buffer.from('":"#000000"}}')]);
    const vsix = zip({
      'package.json': JSON.stringify({ publisher: 'raw', name: 'bytes', contributes: { themes: [{ label: 'Raw', path: './0.json' }] } }),
      ...Object.fromEntries(Array.from({ length: 6 }, (_, n) => [`${n}.json`, link(n)])),
    });
    await (await load()).installFile(await put('raw.vsix', vsix));
    expect((await load()).get('raw.bytes/raw')).not.toBeNull();
    expect(warnings).toEqual([]);
  });

  it('refuses an entry that is packed far larger than it unpacks', async () => {
    // empty blocks of deflate before the content: a few MB to work through for a few bytes
    const blocks = Buffer.alloc(5 * Math.ceil((4 * 1024 * 1024 + 64 * 1024) / 5));
    for (let at = 0; at < blocks.length; at += 5) blocks.writeUInt32LE(0xffff0000, at + 1);
    const vsix = zip(
      { 'package.json': JSON.stringify({ publisher: 'slow', name: 'pack', contributes: { themes: [{ label: 'T', path: 't.json' }] } }), 't.json': JSON.stringify(colours) },
      (content) => (content.includes('contributes') ? deflateRawSync(content) : Buffer.concat([blocks, deflateRawSync(content)])),
    );
    await expect(readVsix(vsix)).rejects.toThrow(/t\.json .* is larger than TeXforge reads/);
  });

  it('follows a chain of 40 files and no longer one', async () => {
    const chain = (length: number) => (file: string): string => {
      const n = Number(/\d+/.exec(file)![0]);
      return JSON.stringify(n < length ? { include: `./${n + 1}.json` } : colours);
    };
    await expect(readThemeWithIncludes('1.json', chain(40))).resolves.toEqual({ colors: colours.colors });
    await expect(readThemeWithIncludes('1.json', chain(41))).rejects.toThrow(/more files than TeXforge follows/);
    await expect(readThemeWithIncludes('1.json', () => JSON.stringify({ include: `./${'a/'.repeat(600)}t.json` }))).rejects.toThrow(/too long/);
  });

  it('takes the first 500 themes of a package', async () => {
    const many = Array.from({ length: 501 }, (_, i) => ({ label: `T${i}`, path: './t.json' }));
    const vsix = zip({ 'package.json': JSON.stringify({ publisher: 'many', name: 'pack', contributes: { themes: many } }), 't.json': JSON.stringify(colours) });
    const themes = (await readVsix(vsix)).themes;
    expect(themes).toHaveLength(500);
    expect(themes.at(-1)!.label).toBe('T499');
  });

  it('gives way to other work between two files of a chain', async () => {
    let turned = false;
    const before: boolean[] = [];
    await readThemeWithIncludes('1.json', (file) => {
      before.push(turned);
      turned = false;
      setImmediate(() => (turned = true));
      return JSON.stringify(file === '3.json' ? colours : { include: `./${Number.parseInt(file, 10) + 1}.json` });
    });
    expect(before).toEqual([false, true, true]);
  });

  it('gives way to other work between two themes', async () => {
    let ran = false;
    setImmediate(() => (ran = true));
    await readVsix(dracula());
    expect(ran).toBe(true);
  });

  it('converts at an install only the first theme that converts', async () => {
    packages.set('mixed.pack', { version: '1.0.0', vsix: extension({ Refused: REFUSED, Good: '#000000', Also: '#000001', Broken: BROKEN }) });
    const installed = await (await load()).installExtension('mixed.pack');
    expect(installed.map((t) => t.name)).toEqual(['Good', 'Also', 'Broken']);
    expect(conversion.calls).toBe(2);
  });

  it('makes IDs that the settings take, the longest too', async () => {
    const id = `${'p'.repeat(69)}.${'e'.repeat(70)}`;
    packages.set(id, { version: '1.0.0', vsix: extension({ [`${'L'.repeat(99)}a`]: '#000000', [`${'L'.repeat(99)}b`]: '#000001' }, { publisher: 'p'.repeat(69), name: 'e'.repeat(70), version: '1.0.0' }) });
    const store = await load();
    const installed = await store.installExtension(id);
    expect(installed).toHaveLength(2);
    for (const theme of installed) {
      expect(theme.id.length).toBeLessThanOrEqual(200);
      expect(sanitizeUserSettings({ ui: { colorTheme: theme.id } }).problems).toEqual([]);
    }
    // one character more, and the extension is not installed at all
    packages.set(`${id}e`, { version: '1.0.0', vsix: dracula() });
    await expect(store.installExtension(`${id}e`)).rejects.toThrow(/not an extension ID/);
  });
});

describe('installing from a file', () => {
  const theme = (more: Record<string, unknown> = {}): string => JSON.stringify({ colors: { 'editor.background': '#000000' }, ...more });

  it('reads a theme file with its comments and the files it includes', async () => {
    const file = await put(
      'in/night.json',
      '// my theme\n{ "name": "My Night", "include": "./base/dark.jsonc", "colors": { "b": "#222222", }, }',
    );
    await put('in/base/dark.jsonc', `\uFEFF{ /* the base */ "include": "../common.json", "colors": { "b": "#000000" } }`);
    await put('in/common.json', theme());
    const store = await load();
    expect(await store.installFile(file)).toEqual([{ id: 'file/my-night', name: 'My Night', kind: 'dark', source: 'night.json' }]);
    const saved = JSON.parse(await readFile(path.join(dir, 'file~my-night.json'), 'utf8')) as { theme: unknown };
    expect(saved.theme).toEqual({ name: 'My Night', colors: { 'editor.background': '#000000', b: '#222222' } });
  });

  it('takes a theme without a name from its file, and keeps two of one name apart', async () => {
    const store = await load();
    await store.installFile(await put('Quiet-color-theme.jsonc', theme({ type: 'light' })));
    expect(store.list()).toEqual([{ id: 'file/quiet', name: 'Quiet', kind: 'light', source: 'Quiet-color-theme.jsonc' }]);
    const first = await put('first.json', theme({ name: 'Same' }));
    const second = await put('second.json', theme({ name: 'Same' }));
    await store.installFile(first);
    await store.installFile(second);
    await writeFile(second, theme({ name: 'Same', type: 'light' }));
    await store.installFile(second); // the same file again replaces its own
    await store.installFile(first);
    expect(store.list().map((t) => [t.id, t.kind, t.source])).toEqual([
      ['file/quiet', 'light', 'Quiet-color-theme.jsonc'],
      ['file/same', 'dark', 'first.json'],
      ['file/same-2', 'light', 'second.json'],
    ]);
  });

  it('keeps two files of one name in two folders, and replaces only a file’s own theme', async () => {
    const store = await load();
    const first = await put('a/theme.json', theme({ name: 'Same' }));
    const second = await put('b/theme.json', theme({ name: 'Same' }));
    await store.installFile(first);
    await store.installFile(second);
    expect(store.list().map((t) => [t.id, t.source])).toEqual([['file/same', 'theme.json'], ['file/same-2', 'theme.json']]);
    await store.remove('file/same');
    await writeFile(second, theme({ name: 'Same', type: 'light' }));
    await store.installFile(second);
    expect(store.list().map((t) => [t.id, t.kind])).toEqual([['file/same-2', 'light']]);
    // after a restart too, and under a new name
    await writeFile(second, theme({ name: 'Renamed' }));
    await (await load()).installFile(second);
    expect((await load()).list().map((t) => [t.id, t.name])).toEqual([['file/same-2', 'Renamed']]);
  });

  it('keeps apart two files of one theme name that are installed at once', async () => {
    const store = await load();
    const files = [await put('a/one.json', theme({ name: 'Same' })), await put('b/two.json', theme({ name: 'Same' }))];
    await Promise.all(files.map((file) => store.installFile(file)));
    expect(ids(store)).toEqual(['file/same', 'file/same-2']);
    expect(ids(await load())).toEqual(['file/same', 'file/same-2']);
  });

  it('installs a .vsix file as the extension it says it is', async () => {
    const store = await load();
    const installed = await store.installFile(await put('dracula.VSIX', dracula()));
    expect(installed.map((t) => [t.id, t.source])).toEqual([
      [`${DRACULA}/dracula-theme`, `${DRACULA} 2.25.1`],
      [`${DRACULA}/dracula-theme-soft`, `${DRACULA} 2.25.1`],
    ]);
    const unnamed = await put('unnamed.vsix', zip({ 'package.json': JSON.stringify({ contributes: { themes: [{ label: 'T', path: 't.json' }] } }), 't.json': theme() }));
    await expect(store.installFile(unnamed)).rejects.toThrow(/does not say which extension it is/);
  });

  it('refuses what is not a theme file, and includes from outside its folder', async () => {
    const store = await load();
    const changes = vi.fn();
    store.onChange(changes);
    await put('secret.json', theme());
    const outside = /from outside its own folder or package/;
    await expect(store.installFile(await put('in/up.json', theme({ include: '../secret.json' })))).rejects.toThrow(outside);
    await symlink(path.join(tmp, 'secret.json'), path.join(tmp, 'in', 'link.json'));
    await expect(store.installFile(await put('in/linked.json', theme({ include: 'link.json' })))).rejects.toThrow(outside);
    // an include that says it starts at the root is read from the theme's folder
    await expect(store.installFile(await put('in/root.json', theme({ include: path.join(tmp, 'secret.json') })))).rejects.toThrow(/could not read secret\.json \(ENOENT\)/);
    await expect(store.installFile(await put('in/gone.json', theme({ include: 'no.json' })))).rejects.toThrow('TeXforge could not read no.json (ENOENT).');
    await expect(store.installFile(path.join(tmp, 'no.json'))).rejects.toThrow('TeXforge could not read no.json (ENOENT).');
    await expect(store.installFile(await put('old.tmTheme', '<plist/>'))).rejects.toThrow('TeXforge reads colour themes from .vsix, .json and .jsonc files.');
    await expect(store.installFile(await put('in/old.json', theme({ include: 'x.tmTheme' })))).rejects.toThrow(/old XML \.tmTheme file/);
    await expect(store.installFile(await put('list.json', '[]'))).rejects.toThrow(/has no colours/);
    await expect(store.installFile(await put('text.json', 'no'))).rejects.toThrow('The theme file is not valid JSON with comments.');
    await mkdir(path.join(tmp, 'folder.json'));
    await expect(store.installFile(path.join(tmp, 'folder.json'))).rejects.toThrow('folder.json is not a file.');
    await expect(store.installFile(await put('big.json', Buffer.alloc(4 * 1024 * 1024 + 1, ' ')))).rejects.toThrow('big.json is larger than TeXforge reads.');
    expect(changes).not.toHaveBeenCalled();
    expect(store.list()).toEqual([]);
  });
});
