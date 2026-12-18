/**
 * Snippet files (docs/18 §3.1): main's side of `window.texforge.scripts` (shared/scripts-api.ts).
 *
 * Main reads three kinds of file and hands their text to the window, which parses them, builds
 * the library and runs what needs running (in its QuickJS worker): TeXforge's own
 * `latex.snippets` (beside main.cjs), the user's `snippets/*.snippets` beside settings.json, and
 * the project's `.texforge/snippets/*.snippets`. Both folders are watched; a change is told to
 * the windows it concerns, which read the files again (live reload).
 *
 * Main writes only there: the Snippets page saves a file of the user's or of the project, with
 * the text the window had read as the expected content (so a change on disk is not lost). A
 * script never reaches this: scripts write no files.
 *
 * The Scripts menu (menu.ts) shows, for the focused window, the files in use and the commands
 * they define, as that window last said (`menu`).
 */

import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import {
  IMPORT_FILE_MAX,
  SCRIPTS_INVOKE,
  SCRIPTS_SEND,
  SNIPPET_FILE_MAX,
  SNIPPET_FILE_NAME,
  SNIPPET_FILES_MAX,
  type ScriptMenuState,
  type SnippetFileText,
  type SnippetFiles,
} from '../shared/scripts-api.ts';
import { pickOpen } from './prompt.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

/** The project's folder of snippet files, relative to its root. */
export const PROJECT_SNIPPETS = '.texforge/snippets';
/** How long changes are gathered before the windows are told. */
const SETTLE_MS = 150;

export interface SnippetsContext {
  windows: WindowManager;
  /** The user's snippets folder (beside settings.json). */
  userDir: string;
  /** TeXforge's own snippet file. */
  builtinFile: string;
  headless: boolean;
}

// ---------------------------------------------------------------- the Scripts menu's state per window

const menuStates = new Map<number, ScriptMenuState>();
const menuListeners = new Set<() => void>();

/** What the Scripts menu shows for this window (null: it has not said yet). */
export function scriptMenuState(record: WindowRecord | null): ScriptMenuState | null {
  return record ? (menuStates.get(record.id) ?? null) : null;
}

export function onScriptMenuChanged(fn: () => void): void {
  menuListeners.add(fn);
}

/** A window's word on its Scripts menu, checked: plain data, bounded. */
export function sanitizeMenuState(raw: unknown): ScriptMenuState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
  const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e6 ? v : 0);
  const files: ScriptMenuState['files'] = [];
  for (const f of Array.isArray(r.files) ? r.files.slice(0, 200) : []) {
    const o = f as Record<string, unknown>;
    const source = o?.source === 'builtin' || o?.source === 'user' || o?.source === 'project' ? o.source : null;
    const file = str(o?.file, 300);
    if (source && file) files.push({ source, file, snippets: count(o.snippets), code: count(o.code), problems: count(o.problems) });
  }
  const commands: ScriptMenuState['commands'] = [];
  for (const c of Array.isArray(r.commands) ? r.commands.slice(0, 500) : []) {
    const o = c as Record<string, unknown>;
    const id = str(o?.id, 120);
    const title = str(o?.title, 120);
    if (!id || !title || !/^script\.(user|project|builtin)\.[\w.-]{1,100}$/.test(id)) continue;
    const menu = str(o.menu, 60) ?? undefined;
    const accelerator = str(o.accelerator, 60) ?? undefined;
    commands.push({ id, title, ...(menu ? { menu } : {}), ...(accelerator ? { accelerator } : {}) });
  }
  return { files, projectOff: count(r.projectOff), commands, recording: r.recording === true, hasMacro: r.hasMacro === true };
}

// ---------------------------------------------------------------- reading

async function readFolder(dir: string, source: 'user' | 'project', label: (name: string) => string, unreadable: string[]): Promise<SnippetFileText[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => SNIPPET_FILE_NAME.test(n)).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
  if (names.length > SNIPPET_FILES_MAX) {
    unreadable.push(`${label('')}: only the first ${SNIPPET_FILES_MAX} of ${names.length} files are read`);
    names = names.slice(0, SNIPPET_FILES_MAX);
  }
  const out: SnippetFileText[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const st = await stat(file);
      if (!st.isFile()) continue;
      if (st.size > SNIPPET_FILE_MAX) {
        unreadable.push(`${label(name)}: larger than ${SNIPPET_FILE_MAX / 1024 / 1024} MB, not read`);
        continue;
      }
      out.push({ source, name, file: label(name), text: await readFile(file, 'utf8') });
    } catch (err) {
      unreadable.push(`${label(name)}: ${(err as Error).message}`);
    }
  }
  return out;
}

export async function readSnippetFiles(ctx: Pick<SnippetsContext, 'userDir' | 'builtinFile'>, projectRoot: string | null): Promise<SnippetFiles> {
  const unreadable: string[] = [];
  const files: SnippetFileText[] = [];
  try {
    files.push({ source: 'builtin', name: path.basename(ctx.builtinFile), file: path.basename(ctx.builtinFile), text: await readFile(ctx.builtinFile, 'utf8') });
  } catch (err) {
    unreadable.push(`TeXforge’s own snippets: ${(err as Error).message}`);
  }
  files.push(...(await readFolder(ctx.userDir, 'user', (n) => n || 'your snippets folder', unreadable)));
  if (projectRoot) files.push(...(await readFolder(path.join(projectRoot, PROJECT_SNIPPETS), 'project', (n) => (n ? `${PROJECT_SNIPPETS}/${n}` : PROJECT_SNIPPETS), unreadable)));
  return { files, userDir: ctx.userDir, unreadable };
}

// ---------------------------------------------------------------- watching

/**
 * Watches a folder that may not exist yet: the folder itself when it does, else the nearest
 * existing folder above it (up to `stop`), armed again when something appears.
 */
class FolderWatch {
  #watcher: FSWatcher | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  readonly dir: string;
  readonly stop: string;
  readonly changed: () => void;

  constructor(dir: string, stop: string, changed: () => void) {
    this.dir = dir;
    this.stop = stop;
    this.changed = changed;
    void this.#arm();
  }

  async #arm(): Promise<void> {
    this.#watcher?.close();
    this.#watcher = null;
    let at = this.dir;
    while (!(await isDir(at))) {
      if (at === this.stop || path.dirname(at) === at) return;
      at = path.dirname(at);
    }
    if (this.#closed) return;
    try {
      const target = at;
      this.#watcher = watch(target, { persistent: false }, (_e, name) => {
        if (target !== this.dir) {
          // only the next folder on the way matters; the rest of a project folder is not ours
          const next = path.relative(target, this.dir).split(path.sep)[0];
          if (name && name.toString() !== next) return;
          void this.#arm();
        }
        this.#soon();
      });
      this.#watcher.on('error', () => void this.#arm());
    } catch {
      /* not watchable: reloads come from the app's own saves only */
    }
  }

  #soon(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#closed) this.changed();
    }, SETTLE_MS);
  }

  close(): void {
    this.#closed = true;
    this.#watcher?.close();
    if (this.#timer) clearTimeout(this.#timer);
  }
}

function within(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- IPC

export function registerSnippets(ctx: SnippetsContext): { close(): void } {
  const { windows } = ctx;
  const projectWatches = new Map<string, FolderWatch>();
  const tell = (root: string | null): void => {
    for (const r of windows.all()) if (root === null || r.project?.root === root) windows.send(r, 'snippets-changed', null);
  };
  void mkdir(ctx.userDir, { recursive: true }).catch(() => undefined);
  const userWatch = new FolderWatch(ctx.userDir, path.dirname(ctx.userDir), () => tell(null));

  /** Watch the project folders of open windows; stop watching those no window has any more. */
  const followProjects = (): void => {
    const roots = new Set(windows.all().flatMap((r) => (r.project ? [r.project.root] : [])));
    for (const root of roots) if (!projectWatches.has(root)) projectWatches.set(root, new FolderWatch(path.join(root, PROJECT_SNIPPETS), root, () => tell(root)));
    for (const [root, w] of projectWatches) {
      if (roots.has(root)) continue;
      w.close();
      projectWatches.delete(root);
    }
    let gone = false;
    const live = new Set(windows.all().map((r) => r.id));
    for (const id of menuStates.keys()) {
      if (live.has(id)) continue;
      menuStates.delete(id);
      gone = true;
    }
    if (gone) for (const fn of menuListeners) fn();
  };
  windows.onChanged(followProjects);

  const sender = (event: IpcMainInvokeEvent | IpcMainEvent): WindowRecord => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    return record;
  };
  const handle = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => fn(sender(event), ...args));
  };

  handle(SCRIPTS_INVOKE.load, (record) => readSnippetFiles(ctx, record.project?.root ?? null));

  ipcMain.on(SCRIPTS_SEND.menu, (event, raw: unknown) => {
    let record: WindowRecord;
    try {
      record = sender(event);
    } catch {
      return;
    }
    const state = sanitizeMenuState(raw);
    if (!state) return;
    const before = JSON.stringify(menuStates.get(record.id) ?? null);
    if (before === JSON.stringify(state)) return;
    menuStates.set(record.id, state);
    for (const fn of menuListeners) fn();
  });

  handle(SCRIPTS_INVOKE.openFolder, async () => {
    await mkdir(ctx.userDir, { recursive: true });
    if (!ctx.headless) await shell.openPath(ctx.userDir);
  });

  handle(SCRIPTS_INVOKE.importDialog, async (record) => {
    const file = await pickOpen(ctx.headless, 'import-snippets', record.win, {
      title: 'Import Snippets',
      properties: ['openFile'],
      filters: [
        { name: 'Snippets', extensions: ['json', 'code-snippets', 'snippets', 'hsnips'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (!file) return null;
    const st = await stat(file);
    if (!st.isFile() || st.size > IMPORT_FILE_MAX) throw new Error(`${path.basename(file)} is not a file of at most ${IMPORT_FILE_MAX / 1024 / 1024} MB`);
    return { name: path.basename(file), text: await readFile(file, 'utf8') };
  });

  handle(SCRIPTS_INVOKE.write, async (record, source, name, text, expect) => {
    if ((source !== 'user' && source !== 'project') || typeof name !== 'string' || !SNIPPET_FILE_NAME.test(name)) return { ok: false, message: 'Not a snippet file’s name.' };
    if (typeof text !== 'string' || Buffer.byteLength(text) > SNIPPET_FILE_MAX) return { ok: false, message: 'The file is too large.' };
    if (expect !== null && typeof expect !== 'string') return { ok: false, message: 'Refused.' };
    const root = record.project?.root;
    if (source === 'project' && !root) return { ok: false, message: 'This window has no project.' };
    const dir = source === 'user' ? ctx.userDir : path.join(root!, PROJECT_SNIPPETS);
    const file = path.join(dir, name);
    let now: string | null = null;
    try {
      now = await readFile(file, 'utf8');
    } catch {
      now = null;
    }
    // null: a new file, which must not be there yet; else what the window read
    if (expect === null && now !== null) return { ok: false, message: `${name} is there already; open it from the list.` };
    if (expect !== null && (now ?? '') !== expect) return { ok: false, message: `${name} changed on disk since it was opened; it was not saved.` };
    await mkdir(dir, { recursive: true });
    // a project's folder that is a link out of the project is not written through (writing stays in the project)
    if (source === 'project' && !within(await realpath(root!), await realpath(dir))) return { ok: false, message: `${PROJECT_SNIPPETS} leads out of the project; nothing was saved there.` };
    const tmp = path.join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
    try {
      await writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' });
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      return { ok: false, message: `${name} was not saved: ${(err as Error).message}` };
    }
    tell(source === 'user' ? null : root!);
    return { ok: true };
  });

  return {
    close: () => {
      userWatch.close();
      for (const w of projectWatches.values()) w.close();
    },
  };
}
