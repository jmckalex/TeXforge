/**
 * The colour themes inside a VS Code extension's package (.vsix, a ZIP file), read with node:zlib.
 * Only what is needed is unpacked, each file held to 4 MB before and after: extension/package.json,
 * extension/package.nls.json, the files `contributes.themes` names and the files those include.
 * Nothing in a package is run or written to disk, encrypted files and paths that lead out of the
 * package are refused, and a theme that cannot be read leaves the others. No Electron.
 *
 * The reading of the ZIP directory and the size limits are adapted from Hermes Agent's desktop app,
 * under the MIT License: Copyright (c) 2025 Nous Research. Permission is hereby granted, free of
 * charge, to any person obtaining a copy of this software and associated documentation files (the
 * "Software"), to deal in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software,
 * and to permit persons to whom the Software is furnished to do so, subject to the following
 * conditions: The above copyright notice and this permission notice shall be included in all copies
 * or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
 * ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 * HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 * TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */

import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { mergeThemes, parseThemeFile, type VsCodeTheme } from '../../shared/color-theme.ts';
import { MARKETPLACE_DOWNLOAD_MAX_BYTES } from './marketplace-rules.ts';

/** One file of a theme, unpacked or on disk (theirs are some tens of kilobytes). */
export const MAX_THEME_FILE_BYTES = 4 * 1024 * 1024;
/** What a package's themes may come to together, an included file counted for each that includes it. */
const MAX_THEMES_BYTES = 64 * 1024 * 1024;
const MAX_THEMES = 500;
const MAX_CHAIN = 8;

export interface PackageTheme {
  label: string;
  uiTheme?: string;
  theme: VsCodeTheme;
}

export interface ThemePackage {
  publisher: string;
  name: string;
  version: string;
  /** In the extension's own order. */
  themes: PackageTheme[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** A name from a package, fit to be shown. */
const shown = (name: string): string => name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100);

// ---------------------------------------------------------------- the ZIP file

interface ZipEntry {
  encrypted: boolean;
  method: number;
  packed: number;
  size: number;
  offset: number;
}

const damaged = (): Error => new Error('The extension’s package is incomplete or damaged.');

/** The package's directory: each name and where its bytes are. */
function zipDirectory(zip: Buffer): Map<string, ZipEntry> {
  let end = zip.length - 22;
  const lowest = Math.max(0, end - 0xffff); // the end record may be followed by a comment
  while (end >= lowest && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < lowest) {
    if (zip.length >= 4 && zip.readUInt32LE(0) === 0x04034b50) throw damaged();
    throw new Error('The file is not a ZIP package, so TeXforge cannot read it as a VS Code extension.');
  }
  const entries = new Map<string, ZipEntry>();
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (at + 46 > end || zip.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    entries.set(zip.toString('utf8', at + 46, nameEnd), {
      encrypted: (zip.readUInt16LE(at + 8) & 1) !== 0,
      method: zip.readUInt16LE(at + 10),
      packed: zip.readUInt32LE(at + 20),
      size: zip.readUInt32LE(at + 24),
      offset: zip.readUInt32LE(at + 42),
    });
    at = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

/** One entry's bytes, held to the limit by what the directory says and by what comes out. */
function unpack(zip: Buffer, entry: ZipEntry, name: string): Buffer {
  const refuse = (why: string): Error => new Error(`${shown(name)} in the extension’s package ${why}.`);
  const tooLarge = (): Error => refuse('is larger than TeXforge reads');
  if (entry.encrypted) throw refuse('is encrypted, which TeXforge does not read');
  if (entry.method !== 0 && entry.method !== 8) throw refuse('is compressed in a way TeXforge does not read');
  if (entry.size > MAX_THEME_FILE_BYTES) throw tooLarge();
  const at = entry.offset;
  if (at + 30 > zip.length || zip.readUInt32LE(at) !== 0x04034b50) throw damaged();
  const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  if (start + entry.packed > zip.length) throw damaged();
  let data = zip.subarray(start, start + entry.packed);
  if (entry.method === 8) {
    try {
      data = inflateRawSync(data, { maxOutputLength: MAX_THEME_FILE_BYTES });
    } catch (err) {
      throw (err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge() : damaged();
    }
  }
  if (data.length > MAX_THEME_FILE_BYTES) throw tooLarge();
  if (data.length !== entry.size) throw damaged();
  return data;
}

// ---------------------------------------------------------------- theme files

/** `to` as seen from the folder `from` ('/' between folders), or null when it leads above the root. */
function within(from: string, to: string): string | null {
  const parts = from.split('/').filter((p) => p !== '' && p !== '.');
  for (const part of to.split(/[\\/]/)) {
    if (part === '..') {
      if (parts.pop() === undefined) return null;
    } else if (part !== '' && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/**
 * The theme in `file` with the files it includes merged into it, its own values over theirs. Paths
 * are relative to the root of the package (or the folder of the theme file chosen), which none may
 * leave; `read` gives a file's text.
 */
export async function readThemeWithIncludes(file: string, read: (file: string) => string | Promise<string>): Promise<VsCodeTheme> {
  const seen = new Set<string>();
  const parse = async (next: string): Promise<VsCodeTheme> => {
    if (/\.tmTheme$/i.test(next)) throw new Error('The theme uses an old XML .tmTheme file, which TeXforge does not support.');
    if (seen.has(next) || seen.size === MAX_CHAIN) throw new Error('The theme includes itself, or more files than TeXforge follows.');
    seen.add(next);
    return parseThemeFile(await read(next));
  };
  let current = file;
  let theme = await parse(current);
  while (theme.include !== undefined) {
    const next = within(posix.dirname(current), theme.include);
    if (next === null) throw new Error('The theme includes a file from outside its own folder or package, which TeXforge does not read.');
    current = next;
    theme = mergeThemes(await parse(current), theme);
  }
  return theme;
}

// ---------------------------------------------------------------- the package

/** A manifest's string, or what package.nls.json has for its `%placeholder%`; '' when neither. */
function localised(value: unknown, nls: Record<string, unknown>): string {
  const given = text(value);
  const key = /^%(.+)%$/.exec(given)?.[1];
  if (key === undefined) return shown(given);
  const found = Object.hasOwn(nls, key) ? nls[key] : undefined;
  return shown(text(isRecord(found) ? found['message'] : found));
}

/**
 * The themes of a .vsix: those that can be read, in the manifest's order. Rejects when the package
 * cannot be read or none of its themes can.
 */
export async function readVsix(vsix: Buffer): Promise<ThemePackage> {
  if (vsix.length > MARKETPLACE_DOWNLOAD_MAX_BYTES) throw new Error('The extension’s package is larger than TeXforge reads.');
  const entries = zipDirectory(vsix);
  const unpacked = new Map<string, string>();
  let total = 0;
  const read = (file: string): string => {
    const name = `extension/${file}`;
    const entry = entries.get(name);
    if (!entry) throw new Error(`The extension’s package does not contain ${shown(name)}.`);
    total += entry.size; // before unpacking: a file included many times counts each time
    if (total > MAX_THEMES_BYTES) throw new Error('The themes of this extension come to more than TeXforge reads.');
    let content = unpacked.get(name);
    if (content === undefined) unpacked.set(name, (content = unpack(vsix, entry, name).toString('utf8')));
    return content;
  };
  const readObject = (file: string): Record<string, unknown> => {
    const content = read(file).replace(/^\uFEFF/, '');
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      value = null;
    }
    if (!isRecord(value)) throw new Error(`The extension’s ${file} is not valid JSON.`);
    return value;
  };

  if (!entries.has('extension/package.json')) throw new Error('The package has no extension/package.json, so it is not a VS Code extension.');
  const manifest = readObject('package.json');
  let nls: Record<string, unknown> = {};
  if (entries.has('extension/package.nls.json')) {
    try {
      nls = readObject('package.nls.json');
    } catch (err) {
      console.warn(`themes: ${(err as Error).message}`); // the labels stay as they are
    }
  }
  const title = localised(manifest['displayName'], nls) || shown(text(manifest['name'])) || 'This extension';
  const contributes = isRecord(manifest['contributes']) ? manifest['contributes'] : {};
  const contributed: unknown[] = Array.isArray(contributes['themes']) ? contributes['themes'] : [];
  if (contributed.length === 0) throw new Error(`${title} has no colour theme.`);

  const themes: PackageTheme[] = [];
  let failure: unknown = null;
  for (const item of contributed.slice(0, MAX_THEMES)) {
    const contribution = isRecord(item) ? item : {};
    const label = localised(contribution['label'], nls) || shown(text(contribution['id']));
    try {
      const given = text(contribution['path']);
      if (given === '') throw new Error(`${title} lists a theme without a file.`);
      const file = within('', given);
      if (file === null) throw new Error(`${title} names a theme file outside its package, which TeXforge does not read.`);
      const theme = await readThemeWithIncludes(file, read);
      const uiTheme = text(contribution['uiTheme']);
      themes.push({ label: label || shown(text(theme.name)) || title, ...(uiTheme ? { uiTheme } : {}), theme });
    } catch (err) {
      failure ??= err;
      console.warn(`themes: ${title}, ${label || 'a theme'}: ${(err as Error).message}`);
    }
  }
  if (themes.length === 0) throw failure;
  return { publisher: text(manifest['publisher']), name: text(manifest['name']), version: text(manifest['version']), themes };
}
