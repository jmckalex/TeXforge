// The store of installed colour themes, in a folder of its own for each test: installing from the
// Marketplace (a stand-in) and from files, loading, replacing, removing, and what it leaves alone.
// The conversion to TeXforge's colours has its own tests (color-theme.test.ts); here a stand-in
// takes its place, but for one test with the real one.

import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Marketplace } from '../src/main/themes/marketplace.ts';
import { ThemeStore } from '../src/main/themes/store.ts';
import type * as ColorThemes from '../src/shared/color-theme.ts';

const conversion = vi.hoisted(() => ({ real: false, mark: '' }));

vi.mock('../src/shared/color-theme.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof ColorThemes>();
  return {
    ...actual,
    convertVsCodeTheme: (theme: ColorThemes.VsCodeTheme, meta: { id: string; name: string; uiTheme?: string }): ColorThemes.ColorTheme => {
      if (conversion.real) return actual.convertVsCodeTheme(theme, meta);
      const background = theme.colors!['editor.background']!;
      if (background === 'refused') throw new Error('The theme’s background is not a colour.');
      if (background === 'broken') throw new TypeError('Cannot read properties of undefined');
      const kind = meta.uiTheme === 'vs' || theme.type === 'light' ? 'light' : 'dark';
      return { id: meta.id, name: meta.name, kind, background, vars: { '--bg': background + conversion.mark } };
    },
  };
});

/** A .vsix holding these files under extension/. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [file, content] of Object.entries(files)) {
    const name = Buffer.from(`extension/${file}`);
    const packed = deflateRawSync(content);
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
      source: `${DRACULA} 2.25.1`,
      uiTheme: 'vs-dark',
      theme: { colors: { 'editor.background': '#282a36' } },
    });
    expect((await load()).list()).toEqual(installed);
    expect(warnings).toEqual([]);
  });

  it('converts at loading, so that a better conversion reaches themes installed before it', async () => {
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
    packages.set('mixed.pack', { version: '1.0.0', vsix: extension({ Refused: 'refused', Broken: 'broken', Good: '#000000' }) });
    expect((await store.installExtension('mixed.pack')).map((t) => t.name)).toEqual(['Good']);
    expect(await readdir(dir)).toEqual(['mixed.pack~good.json']);
    // installed again with none that converts: what was there stays
    packages.set('mixed.pack', { version: '2.0.0', vsix: extension({ Refused: 'refused' }) });
    await expect(store.installExtension('mixed.pack')).rejects.toThrow('The theme’s background is not a colour.');
    packages.set('mixed.pack', { version: '2.0.0', vsix: extension({ Broken: 'broken' }) });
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
      // one the conversion refuses
      'file~refused.json': JSON.stringify({ texforgeTheme: 1, id: 'file/refused', name: 'R', source: 'r.json', theme: { colors: { 'editor.background': 'refused' } } }),
    };
    for (const [name, content] of Object.entries(damaged)) await writeFile(path.join(dir, name), content);
    await mkdir(path.join(dir, 'file~folder.json'));
    await writeFile(path.join(dir, '.0123456789ab.tf-save'), 'half written');
    warnings.length = 0;
    const store = await load();
    expect(ids(store)).toEqual([`${DRACULA}/dracula-theme`, `${DRACULA}/dracula-theme-soft`]);
    expect(warnings).toHaveLength(6);
    expect(warnings.every((w) => w.includes('was skipped'))).toBe(true);
    for (const id of ['file/cut', 'file/null', 'file/refused']) await store.remove(id);
    for (const [name, content] of Object.entries(damaged)) expect(await readFile(path.join(dir, name), 'utf8'), name).toBe(content);
  });

  it('starts empty, and makes no folder, when there is none', async () => {
    expect((await load()).list()).toEqual([]);
    await expect(readdir(dir)).rejects.toThrow(/ENOENT/);
    expect(warnings).toEqual([]);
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
