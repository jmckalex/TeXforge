// Reading colour themes out of a .vsix: packages built in memory, among them ones that are hostile,
// too large, damaged or not packages at all.

import { crc32, deflateRawSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readVsix } from '../src/main/themes/vsix.ts';

interface Entry {
  name: string;
  data: string | Buffer;
  /** 8 (deflate) unless said otherwise; anything else is written as it is. */
  method?: number;
  encrypted?: boolean;
  /** The unpacked size the directory claims, when it is not the truth. */
  claims?: number;
}

/** A ZIP file; with `descriptors`, the local headers leave the sizes to the directory, as vsce's do. */
function zip(entries: Entry[], o: { descriptors?: boolean; comment?: string } = {}): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data);
    const method = e.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const flags = (e.encrypted ? 1 : 0) | (o.descriptors ? 8 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    if (!o.descriptors) {
      local.writeUInt32LE(crc32(data), 14);
      local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(data.length, 22);
    }
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(e.claims ?? data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, name, packed);
    directory.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const comment = Buffer.from(o.comment ?? '');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...files, central, end, comment]);
}

const json = (value: unknown): string => JSON.stringify(value);
const colours = (background: string): string => json({ colors: { 'editor.background': background } });

function manifest(themes: unknown, more: Record<string, unknown> = {}): Entry {
  return { name: 'extension/package.json', data: json({ publisher: 'Someone', name: 'themes', version: '1.0.0', displayName: 'Some Themes', contributes: { themes }, ...more }) };
}

/** A package of themes given as label → file under themes/. */
function pack(themes: Record<string, Entry['data']>, more: Entry[] = []): Buffer {
  const labels = Object.keys(themes);
  return zip([
    manifest(labels.map((label, i) => ({ label, uiTheme: 'vs-dark', path: `./themes/${i}.json` }))),
    ...labels.map((label, i) => ({ name: `extension/themes/${i}.json`, data: themes[label]! })),
    ...more,
  ]);
}

const warnings: string[] = [];
beforeEach(() => {
  warnings.length = 0;
  vi.spyOn(console, 'warn').mockImplementation((message) => void warnings.push(String(message)));
});
afterEach(() => vi.restoreAllMocks());

const labels = async (vsix: Buffer): Promise<string[]> => (await readVsix(vsix)).themes.map((t) => t.label);

describe('the themes of a .vsix', () => {
  it('reads an extension with two themes, in its order, and nothing else of it', async () => {
    const vsix = zip(
      [
        { name: 'extension.vsixmanifest', data: '<x/>' },
        manifest([
          { label: 'Night', uiTheme: 'vs-dark', path: './themes/night.json' },
          { label: 'Day', uiTheme: 'vs', path: 'themes/day.json' },
        ]),
        // an entry no theme names is never unpacked, so what is wrong with it does not matter
        { name: 'extension/README.md', data: 'secret', encrypted: true },
        { name: 'extension/themes/night.json', data: colours('#000000') },
        { name: 'extension/themes/day.json', data: colours('#ffffff'), method: 0 },
      ],
      { comment: 'packed by hand' },
    );
    await expect(readVsix(vsix)).resolves.toEqual({
      publisher: 'Someone',
      name: 'themes',
      version: '1.0.0',
      themes: [
        { label: 'Night', uiTheme: 'vs-dark', theme: { colors: { 'editor.background': '#000000' } } },
        { label: 'Day', uiTheme: 'vs', theme: { colors: { 'editor.background': '#ffffff' } } },
      ],
    });
  });

  it('reads sizes from the directory when the local headers leave them out', async () => {
    const vsix = zip([manifest([{ label: 'Night', path: 'n.json' }]), { name: 'extension/n.json', data: colours('#000000') }], { descriptors: true });
    expect(await labels(vsix)).toEqual(['Night']);
  });

  it('gives placeholders in labels what package.nls.json has for them', async () => {
    const theme = json({ name: 'From The File', colors: { a: '#000000' } });
    const vsix = zip([
      manifest(
        [
          { label: '%plain%', path: 't.json' },
          { label: '%object%', path: 't.json' },
          { label: '%missing%', path: 't.json' },
          { id: 'only-an-id', path: 't.json' },
          { path: 't.json' },
        ],
        { displayName: '%title%' },
      ),
      { name: 'extension/package.nls.json', data: `\uFEFF${json({ plain: 'Plain', object: { message: 'In An Object', comment: [] }, title: 'Titled' })}` },
      { name: 'extension/t.json', data: theme },
    ]);
    expect(await labels(vsix)).toEqual(['Plain', 'In An Object', 'From The File', 'only-an-id', 'From The File']);
    // the extension's own name is a placeholder too
    await expect(readVsix(zip([manifest([], { displayName: '%title%' }), { name: 'extension/package.nls.json', data: json({ title: 'Titled' }) }]))).rejects.toThrow('Titled has no colour theme.');
  });

  it('merges the files a theme includes, its own values over theirs', async () => {
    const vsix = zip([
      manifest([{ label: 'Over', path: './themes/variants/over.json' }]),
      {
        name: 'extension/themes/variants/over.json',
        // no colours of its own, comments and trailing commas, a byte order mark
        data: `\uFEFF// a variant {\n/* of the middle one */\n{ "include": "../middle.json", "tokenColors": [{ "scope": "keyword", "settings": { "foreground": "#333333" } },], }`,
      },
      { name: 'extension/themes/middle.json', data: json({ include: './base.json', colors: { b: '#222222' } }) },
      { name: 'extension/themes/base.json', data: json({ name: 'Base', type: 'dark', colors: { a: '#111111', b: '#000000' }, tokenColors: [{ scope: 'comment', settings: { fontStyle: 'italic' } }] }) },
    ]);
    const [over] = (await readVsix(vsix)).themes;
    expect(over!.theme).toEqual({
      name: 'Base',
      type: 'dark',
      colors: { a: '#111111', b: '#222222' },
      tokenColors: [{ scope: 'comment', settings: { fontStyle: 'italic' } }, { scope: 'keyword', settings: { foreground: '#333333' } }],
    });
  });

  it('refuses paths that lead out of the package, and keeps the other themes', async () => {
    const outside = [
      { name: 'outside.json', data: colours('#ff0000') },
      { name: 'extension/sly.json', data: json({ include: '../outside.json' }) },
      { name: 'extension/good.json', data: colours('#000000') },
    ];
    const hostile = [
      { label: 'Path', path: '../outside.json' },
      { label: 'Backslashes', path: 'a\\..\\..\\outside.json' },
      { label: 'Include', path: 'sly.json' },
    ];
    expect(await labels(zip([manifest([...hostile, { label: 'Good', path: 'good.json' }]), ...outside]))).toEqual(['Good']);
    expect(warnings).toHaveLength(3);
    await expect(readVsix(zip([manifest(hostile), ...outside]))).rejects.toThrow(/outside its package/);
    await expect(readVsix(zip([manifest([hostile[2]]), ...outside]))).rejects.toThrow(/outside its own folder or package/);
  });

  it('refuses a file over 2 MB, whatever the directory says of it', async () => {
    const big = Buffer.alloc(2 * 1024 * 1024 + 1, ' ');
    for (const entry of [
      { name: 'extension/themes/0.json', data: big }, // said
      { name: 'extension/themes/0.json', data: big, method: 0 }, // said, and stored as it is
      { name: 'extension/themes/0.json', data: big, claims: 100 }, // found out while unpacking
      { name: 'extension/themes/0.json', data: colours('#000000'), claims: 3 * 1024 * 1024 }, // only said
    ]) {
      const vsix = zip([manifest([{ label: 'Big', path: 'themes/0.json' }]), entry]);
      await expect(readVsix(vsix)).rejects.toThrow(/themes\/0\.json in the extension’s package is larger than TeXforge reads/);
    }
    await expect(readVsix(zip([{ name: 'extension/package.json', data: big }]))).rejects.toThrow(/package\.json .* is larger/);
    const lying = zip([manifest([{ label: 'Short', path: 't.json' }]), { name: 'extension/t.json', data: colours('#000000'), claims: 5 }]);
    await expect(readVsix(lying)).rejects.toThrow(/damaged/);
    await expect(readVsix(Buffer.alloc(40 * 1024 * 1024 + 1))).rejects.toThrow(/larger than TeXforge reads/);
  });

  it('holds what all the themes of a package come to', async () => {
    // 1.95 MB each time it is included: 8 themes come to 15.6 MB, the 9th goes over 16 MB
    // (in characters of three bytes, so that there is a third as much to parse)
    const base = `{ "colors": { "a": "#000000" } } /*${'中'.repeat(650_000)}*/`;
    const themes = Array.from({ length: 20 }, (_, i) => ({ label: `T${i}`, path: 't.json' }));
    const vsix = zip([manifest(themes), { name: 'extension/t.json', data: json({ include: 'base.json' }) }, { name: 'extension/base.json', data: base }]);
    expect(await labels(vsix)).toHaveLength(8);
    expect(warnings).toHaveLength(12);
    expect(warnings[0]).toMatch(/come to more than TeXforge reads/);
  });

  it('refuses encrypted files and ways of packing it does not read', async () => {
    const one = (entry: Partial<Entry>): Buffer => zip([manifest([{ label: 'T', path: 't.json' }]), { name: 'extension/t.json', data: colours('#000000'), ...entry }]);
    await expect(readVsix(one({ encrypted: true }))).rejects.toThrow(/is encrypted/);
    await expect(readVsix(one({ method: 12 }))).rejects.toThrow(/compressed in a way/);
    await expect(readVsix(one({ method: 0, claims: 3 }))).rejects.toThrow(/damaged/);
    await expect(readVsix(zip([{ ...manifest([]), encrypted: true }]))).rejects.toThrow(/package\.json .* is encrypted/);
  });

  it('says that a truncated file is damaged, and that another kind of file is no package', async () => {
    const whole = pack({ Night: colours('#000000') });
    for (const length of [40, Math.floor(whole.length / 2), whole.length - 1]) {
      await expect(readVsix(whole.subarray(0, length)), String(length)).rejects.toThrow('The extension’s package is incomplete or damaged.');
    }
    for (const other of [Buffer.alloc(0), Buffer.from('PK'), Buffer.from('a theme, but not a package, and longer than a ZIP end record')]) {
      await expect(readVsix(other)).rejects.toThrow(/not a ZIP package/);
    }
  });

  it('rejects a package that is no extension, or has no themes', async () => {
    await expect(readVsix(zip([{ name: 'package.json', data: '{}' }]))).rejects.toThrow(/no extension\/package\.json/);
    await expect(readVsix(zip([{ name: 'extension/package.json', data: '{' }]))).rejects.toThrow(/package\.json is not valid JSON/);
    await expect(readVsix(zip([{ name: 'extension/package.json', data: '[]' }]))).rejects.toThrow(/package\.json is not valid JSON/);
    await expect(readVsix(zip([manifest(undefined)]))).rejects.toThrow('Some Themes has no colour theme.');
    await expect(readVsix(zip([manifest([])]))).rejects.toThrow('Some Themes has no colour theme.');
    await expect(readVsix(zip([manifest([null])]))).rejects.toThrow('Some Themes lists a theme without a file.');
  });

  it('installs the themes it can read, and rejects with the reason when it can read none', async () => {
    const xml = '<?xml version="1.0"?><plist/>';
    const themes = [
      { label: 'Old', path: 'old.tmTheme' },
      { label: 'Gone', path: 'gone.json' },
      { label: 'Loop', path: 'loop.json' },
      { label: 'Bare', path: 'bare.json' },
      { label: 'Good', path: 'good.json' },
      { label: 'Tokens', path: 'tokens.json' },
    ];
    const files = [
      { name: 'extension/old.tmTheme', data: xml },
      { name: 'extension/loop.json', data: json({ include: './loop.json', colors: { a: '#000000' } }) },
      { name: 'extension/bare.json', data: json({ name: 'Bare' }) },
      { name: 'extension/good.json', data: colours('#000000') },
      // token colours alone make a theme
      { name: 'extension/tokens.json', data: json({ tokenColors: [] }) },
    ];
    expect(await labels(zip([manifest(themes), ...files]))).toEqual(['Good', 'Tokens']);
    expect(warnings).toHaveLength(4);
    for (const [theme, reason] of [
      [themes[0], /old XML \.tmTheme file/],
      [themes[1], /does not contain extension\/gone\.json/],
      [themes[2], /includes itself/],
      [themes[3], /has no colours/],
    ] as const) {
      await expect(readVsix(zip([manifest([theme]), ...files]))).rejects.toThrow(reason);
    }
  });
});
