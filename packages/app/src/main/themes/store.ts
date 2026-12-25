/**
 * The installed colour themes: one JSON file each in the folder given to `load`, holding the ID,
 * the name, its kind, where it came from, VS Code's `uiTheme` and the VS Code theme as far as
 * TeXforge reads it, with the files it includes merged into it. The conversion to TeXforge's colours
 * happens when a theme is asked for, so that a better conversion reaches themes installed before it,
 * and a start reads one theme's colours, not all of them. A file is written under a temporary name
 * and renamed into place. One that cannot be read is skipped with a warning and left where it is,
 * and only a file the store read as its own, or wrote, is ever deleted.
 *
 * IDs are lower case: `<publisher>.<extension>/<label>` for an extension's themes, `file/<name>`
 * for a theme read from a file. No Electron: main gives the folder and the Marketplace.
 */

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { convertVsCodeTheme, vsCodeThemeKind, type ColorTheme, type ThemeKind, type VsCodeTheme } from '../../shared/color-theme.ts';
import { atomicWrite } from '../files.ts';
import { isWithin } from '../paths.ts';
import { extensionIdValid, MARKETPLACE_DOWNLOAD_MAX_BYTES } from './marketplace-rules.ts';
import type { Marketplace } from './marketplace.ts';
import { MAX_THEME_FILE_BYTES, MAX_THEMES_BYTES, readThemeWithIncludes, readVsix, shown, type ThemePackage } from './vsix.ts';

export interface InstalledTheme {
  id: string;
  name: string;
  kind: ThemeKind;
  source: string;
}

/** A theme's file. */
interface ThemeFile {
  texforgeTheme: 1;
  id: string;
  name: string;
  kind: ThemeKind;
  /** The extension's ID and version, or the name of the theme file. */
  source: string;
  /** The theme file's full path, for a theme read from a file. */
  path?: string;
  uiTheme?: string;
  theme: VsCodeTheme;
}

interface Stored {
  info: InstalledTheme;
  path?: string;
  /** The theme converted, once it has been asked for and could be. */
  colors?: ColorTheme;
}

const ID = /^(?:[a-z0-9_-]+\.[a-z0-9_-]+|file)\/[a-z0-9._-]+$/;
/** A theme's file: what its theme files may come to, three times that for bytes that grow when they are decoded, and room for the rest. */
const MAX_STORED_BYTES = 4 * MAX_THEMES_BYTES;

const fileName = (id: string): string => `${id.replace('/', '~')}.json`;
const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? (err as Error).message;

/** A label in a theme ID's alphabet; a label with none of it gets a hash of itself. */
function slug(label: string): string {
  const plain = label
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .slice(0, 48)
    .replace(/^[-.]+|[-.]+$/g, '');
  return plain || `theme-${createHash('sha256').update(label).digest('hex').slice(0, 8)}`;
}

/** `base`, or `base-2`, `base-3`, …: the first that is not taken. */
function firstFree(base: string, taken: (id: string) => boolean): string {
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}-${n}`;
  return id;
}

/** A file's bytes, when it is a file of at most `max`; otherwise a sentence saying why not. */
async function readLimited(file: string, max: number): Promise<Buffer> {
  const name = shown(path.basename(file));
  const unreadable = (err: unknown): never => {
    throw new Error(`TeXforge could not read ${name} (${codeOf(err)}).`);
  };
  const st = await stat(file).catch(unreadable);
  if (!st.isFile()) throw new Error(`${name} is not a file.`);
  if (st.size > max) throw new Error(`${name} is larger than TeXforge reads.`);
  return await readFile(file).catch(unreadable);
}

/** The text of the theme file chosen, or of one it includes, which must stay in its folder. */
async function readBeside(root: string, file: string, chosen: string): Promise<string> {
  const target = path.join(root, file);
  const bytes = await readLimited(target, MAX_THEME_FILE_BYTES);
  if (file !== chosen && !isWithin(await realpath(root), await realpath(target))) {
    throw new Error('The theme includes a file from outside its own folder or package, which TeXforge does not read.');
  }
  return bytes.toString('utf8');
}

/** Convert a theme. The converter's own refusals are sentences; anything else it throws is not. */
function converted(file: ThemeFile): ColorTheme {
  try {
    return convertVsCodeTheme(file.theme, { id: file.id, name: file.name, ...(file.uiTheme ? { uiTheme: file.uiTheme } : {}) });
  } catch (err) {
    if (err instanceof Error && err.constructor === Error) throw err;
    throw new Error(`TeXforge could not convert the theme ${file.name}.`);
  }
}

/** What a file called `name` holds, when it is a theme this store wrote. */
function themeFile(name: string, content: Buffer): ThemeFile {
  const value = JSON.parse(content.toString('utf8')) as Partial<ThemeFile> | null;
  const ours =
    value?.texforgeTheme === 1 &&
    typeof value.id === 'string' &&
    ID.test(value.id) &&
    fileName(value.id) === name &&
    typeof value.name === 'string' &&
    (value.kind === 'light' || value.kind === 'dark') &&
    typeof value.source === 'string' &&
    (value.path === undefined || typeof value.path === 'string') &&
    (value.uiTheme === undefined || typeof value.uiTheme === 'string') &&
    typeof value.theme === 'object' &&
    value.theme !== null;
  if (!ours) throw new Error('it is not a theme TeXforge saved');
  return value as ThemeFile;
}

/** What the list and a later install need of a theme's file. */
function stored({ id, name, kind, source, path: from }: ThemeFile): Stored {
  return { info: { id, name, kind, source }, ...(from !== undefined ? { path: from } : {}) };
}

/**
 * A theme's file, written under a temporary name and renamed into place, but not flushed to the
 * disk: the hundreds of a large package would take seconds. One lost to a power cut is skipped at
 * the next start, and installed again.
 */
async function writeUnflushed(target: string, content: Buffer): Promise<void> {
  const temporary = path.join(path.dirname(target), `.${randomBytes(6).toString('hex')}.tf-save`);
  try {
    await writeFile(temporary, content, { flag: 'wx' });
    await rename(temporary, target);
  } catch (err) {
    await rm(temporary, { force: true });
    throw err;
  }
}

export class ThemeStore {
  #dir: string;
  #marketplace: Marketplace;
  #themes = new Map<string, Stored>();
  #listeners = new Set<() => void>();
  /** The end of the queue of changes: they are made one at a time. */
  #last: Promise<unknown> = Promise.resolve();

  private constructor(dir: string, marketplace: Marketplace) {
    this.#dir = dir;
    this.#marketplace = marketplace;
  }

  static async load(dir: string, marketplace: Marketplace): Promise<ThemeStore> {
    const store = new ThemeStore(dir, marketplace);
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch (err) {
      if (codeOf(err) !== 'ENOENT') console.warn(`themes: ${dir} could not be read (${codeOf(err)})`);
    }
    for (const name of names) {
      if (name.startsWith('.') || !name.endsWith('.json')) continue;
      try {
        const theme = stored(themeFile(name, await readLimited(path.join(dir, name), MAX_STORED_BYTES)));
        store.#themes.set(theme.info.id, theme);
      } catch (err) {
        console.warn(`themes: ${path.join(dir, name)} was skipped: ${(err as Error).message}`);
      }
    }
    return store;
  }

  list(): InstalledTheme[] {
    return [...this.#themes.values()].map((t) => ({ ...t.info })).sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en'));
  }

  /** The theme's colours, converted when first asked for; null if they cannot be, to be tried again. */
  get(id: string): ColorTheme | null {
    const theme = this.#themes.get(id);
    if (!theme) return null;
    theme.colors ??= this.#convert(id) ?? undefined;
    return theme.colors ? { ...theme.colors, vars: { ...theme.colors.vars } } : null;
  }

  /** The colours of an installed theme, from its file; null, with a warning, if it cannot be done. */
  #convert(id: string): ColorTheme | null {
    const file = path.join(this.#dir, fileName(id));
    try {
      return converted(themeFile(fileName(id), readFileSync(file)));
    } catch (err) {
      console.warn(`themes: ${file} could not be used: ${(err as Error).message}`);
      return null;
    }
  }

  async installExtension(extensionId: string): Promise<InstalledTheme[]> {
    if (!extensionIdValid(extensionId)) throw new Error(`“${extensionId.slice(0, 80)}” is not an extension ID of the form publisher.extension.`);
    const { version, vsix } = await this.#marketplace.download(extensionId);
    return this.#installPackage(extensionId.toLowerCase(), version, await readVsix(vsix));
  }

  async installFile(file: string): Promise<InstalledTheme[]> {
    const name = path.basename(file);
    const type = path.extname(name).toLowerCase();
    if (type === '.vsix') {
      const pack = await readVsix(await readLimited(file, MARKETPLACE_DOWNLOAD_MAX_BYTES));
      const extension = `${pack.publisher}.${pack.name}`;
      if (!extensionIdValid(extension)) throw new Error(`${shown(name)} does not say which extension it is, so TeXforge cannot install it.`);
      return this.#installPackage(extension.toLowerCase(), pack.version, pack);
    }
    if (type !== '.json' && type !== '.jsonc') throw new Error('TeXforge reads colour themes from .vsix, .json and .jsonc files.');
    const from = path.resolve(file);
    // as for a package: the theme and all it includes are held to a size together
    let total = 0;
    const theme = await readThemeWithIncludes(name, async (included) => {
      const content = await readBeside(path.dirname(from), included, name);
      total += Buffer.byteLength(content);
      if (total > MAX_THEMES_BYTES) throw new Error('The theme and the files it includes come to more than TeXforge reads.');
      return content;
    });
    const label = shown(theme.name ?? '') || shown(name.slice(0, -type.length).replace(/-color-theme$/i, ''));
    return this.#save(() => {
      // the same file again replaces its own theme; a file of the same name elsewhere stays
      const own = [...this.#themes].find(([, t]) => t.path === from)?.[0];
      const id = own ?? firstFree(`file/${slug(label)}`, (taken) => this.#themes.has(taken));
      return [{ texforgeTheme: 1, id, name: label, kind: vsCodeThemeKind(theme), source: shown(name), path: from, theme }];
    }, null);
  }

  remove(id: string): Promise<void> {
    return this.#inTurn(async () => {
      const theme = this.#themes.get(id);
      if (!theme) return;
      try {
        await this.#delete(id);
      } catch (err) {
        throw new Error(`TeXforge could not remove the theme ${theme.info.name} (${codeOf(err)}).`);
      }
      this.#tell();
    });
  }

  onChange(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }

  #installPackage(extension: string, version: string, pack: ThemePackage): Promise<InstalledTheme[]> {
    const used = new Set<string>();
    const files = pack.themes.map(({ label, uiTheme, theme }): ThemeFile => {
      const id = firstFree(`${extension}/${slug(label)}`, (taken) => used.has(taken));
      used.add(id);
      return { texforgeTheme: 1, id, name: label, kind: vsCodeThemeKind(theme, uiTheme), source: `${extension} ${version}`.trim(), ...(uiTheme ? { uiTheme } : {}), theme };
    });
    return this.#save(() => files, `${extension}/`);
  }

  /**
   * Write themes: the first that converts, which is used at once, and those after it; when none
   * converts, nothing changes. `replaced` is the start of the IDs of an extension installed again:
   * what it no longer has goes.
   */
  #save(make: () => ThemeFile[], replaced: string | null): Promise<InstalledTheme[]> {
    return this.#inTurn(async () => {
      const files = make();
      let first: ColorTheme | null = null;
      let failure: unknown = null;
      while (files.length > 0 && !first) {
        try {
          first = converted(files[0]!);
        } catch (err) {
          failure ??= err;
          console.warn(`themes: ${files.shift()!.id}: ${(err as Error).message}`);
        }
      }
      if (!first) throw failure;
      let changed = false;
      try {
        await mkdir(this.#dir, { recursive: true });
        for (const [i, file] of files.entries()) {
          const target = path.join(this.#dir, fileName(file.id));
          const content = Buffer.from(JSON.stringify(file));
          await (i === 0 ? atomicWrite(target, content) : writeUnflushed(target, content));
          this.#themes.set(file.id, { ...stored(file), ...(i === 0 ? { colors: first } : {}) });
          changed = true;
        }
        if (replaced !== null) {
          const kept = new Set(files.map((file) => file.id));
          for (const id of [...this.#themes.keys()]) {
            if (!id.startsWith(replaced) || kept.has(id)) continue;
            await this.#delete(id);
            changed = true;
          }
        }
      } catch (err) {
        throw new Error(`TeXforge could not save the theme (${codeOf(err)}).`);
      } finally {
        if (changed) this.#tell();
      }
      return files.map((file) => stored(file).info);
    });
  }

  /** Delete the file of a theme in the map, and forget it. */
  async #delete(id: string): Promise<void> {
    await unlink(path.join(this.#dir, fileName(id))).catch((err: unknown) => {
      if (codeOf(err) !== 'ENOENT') throw err;
    });
    this.#themes.delete(id);
  }

  #tell(): void {
    for (const fn of this.#listeners) {
      try {
        fn();
      } catch (err) {
        console.warn(`themes: a listener failed: ${(err as Error).message}`);
      }
    }
  }

  #inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#last.then(task);
    this.#last = run.catch(() => undefined);
    return run;
  }
}
