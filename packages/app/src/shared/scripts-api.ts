/**
 * The window's API for snippets and scripts (docs/18): the snippet files main reads (TeXforge's
 * own, the user's, the project's), what the Scripts menu shows for the window, the snippets
 * folder, importing a file, saving a snippet file. `window.texforge.scripts` (preload.ts); main's
 * side is main/snippets.ts.
 *
 * Main reads and writes snippet files only in two folders: the user's `snippets` folder beside
 * settings.json, and the project's `.texforge/snippets/`. Nothing a script does reaches this
 * API: scripts run in the window's QuickJS worker and change only the editor's buffers.
 */

export type SnippetSource = 'builtin' | 'user' | 'project';

export interface SnippetFileText {
  source: SnippetSource;
  /** The file's name in its folder (`latex.snippets`). */
  name: string;
  /** How problems and the Scripts menu name it (`.texforge/snippets/maths.snippets`). */
  file: string;
  text: string;
}

export interface SnippetFiles {
  files: SnippetFileText[];
  /** The user's snippets folder (shown in the Snippets page). */
  userDir: string;
  /** Files that could not be read, with the reason. */
  unreadable: string[];
}

/** What the Scripts menu shows for a window, sent by the window whenever it changes. */
export interface ScriptMenuState {
  /** The files in use, in order (TeXforge's own first). */
  files: Array<{ source: SnippetSource; file: string; snippets: number; code: number; problems: number }>;
  /** The project has snippet files that are not used (the setting `snippets.project` is off). */
  projectOff: number;
  /** Commands from snippet files: in the Scripts menu, under their `menu` if they name one. */
  commands: Array<{ id: string; title: string; menu?: string; accelerator?: string }>;
  /** A keyboard macro is being recorded. */
  recording: boolean;
  /** There is a recorded macro to replay. */
  hasMacro: boolean;
}

export interface ScriptsApi {
  /** Every snippet file: TeXforge's own, the user's, the window's project's. */
  load(): Promise<SnippetFiles>;
  /** The Scripts menu's state for this window. */
  menu(state: ScriptMenuState): void;
  /** Show the user's snippets folder in Finder (Explorer, the file manager), made if needed. */
  openFolder(): Promise<void>;
  /** The open dialog of Import Snippets…: the chosen file's name and text, or null. */
  importDialog(): Promise<{ name: string; text: string } | null>;
  /**
   * Save a snippet file: the user's (`source: 'user'`) or the project's. `name` is a plain file
   * name ending in `.snippets`. `expect`: the text the file had when read ('' for a new file);
   * if it changed on disk since, nothing is written and the result says so.
   */
  write(source: 'user' | 'project', name: string, text: string, expect: string | null): Promise<{ ok: boolean; message?: string }>;
}

export const SCRIPTS_INVOKE = {
  load: 'scripts:load',
  openFolder: 'scripts:open-folder',
  importDialog: 'scripts:import-dialog',
  write: 'scripts:write',
} as const;

export const SCRIPTS_SEND = {
  menu: 'scripts:menu',
} as const;

/** A snippet file's name: a plain name in its folder. */
export const SNIPPET_FILE_NAME = /^[A-Za-z0-9][\w .+-]{0,80}\.snippets$/;
/** At most this many bytes in a snippet file, and this many files in a folder. */
export const SNIPPET_FILE_MAX = 1024 * 1024;
export const SNIPPET_FILES_MAX = 64;
/** An imported file: at most this many bytes. */
export const IMPORT_FILE_MAX = 4 * 1024 * 1024;
