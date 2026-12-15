/**
 * The narrow API the preload script exposes to the renderer as `window.texforge`, and the IPC
 * channels behind it (docs/11 §3). Everything the renderer can ask of the privileged side is
 * listed here. Paths are project-relative (`FileId`); the project root is known only to main,
 * which resolves and checks every path against it.
 */

import type { BuildSettings, EngineName, FileId } from '@texforge/protocol';
import type { TextFormat } from './text-format.ts';
import type { CommandsApi } from './commands-api.ts';
import type { ProjectToolsApi } from './project-tools-api.ts';
import type { AssistApi, SpellingApi } from './assist-api.ts';

// ---------------------------------------------------------------- projects and files

export type MainSource = 'toml' | 'magic-root' | 'documentclass' | 'only-tex' | 'asked' | 'remembered' | 'guess' | 'none';
export type EngineSource = 'toml' | 'magic' | 'default';

export interface WrapSummary {
  mode: 'fill' | 'sentence' | 'off';
  column: number;
  /** The `[wrap]` table as written, for the editor's own parser (`@texforge/wrap`). */
  table: Record<string, unknown>;
}

export interface ProjectInfo {
  /** Absolute path of the project folder, symbolic links resolved. */
  root: string;
  name: string;
  main: FileId | null;
  mainSource: MainSource;
  engine: EngineName;
  engineSource: EngineSource;
  /** Effective build settings: the project's request, capped by the user's trust (docs/10 §6). */
  build: BuildSettings;
  wrap: WrapSummary;
  /** Problems with `.texforge.toml` or with finding the main file. */
  warnings: string[];
}

export type FileKind = 'tex' | 'bib' | 'text' | 'image' | 'pdf' | 'other';

export interface FileEntry {
  path: FileId;
  size: number;
  kind: FileKind;
  /** The file is a symbolic link (the side bar marks it). */
  link?: true;
  /** It is reached through this linked folder of the project (the side bar marks the folder). */
  via?: FileId;
}

/** What identifies the version of a file on disk that a buffer was read from or saved as. */
export interface FileStamp {
  mtimeMs: number;
  size: number;
}

export interface FileRead {
  path: FileId;
  /** Decoded, with '\n' line ends. */
  text: string;
  format: TextFormat;
  stamp: FileStamp;
  /** Encoding `text` with `format` gives back the bytes on disk (false for mixed line endings). */
  roundTrips: boolean;
}

export type WriteResult =
  | { ok: true; stamp: FileStamp }
  | { ok: false; reason: 'conflict' | 'unencodable' | 'refused' | 'io'; message: string };

// ---------------------------------------------------------------- settings

/**
 * When modified buffers are written to disk without being asked (docs/09 §7): never; after the
 * typing has paused for `autosaveDelayMs`; or when the window loses focus.
 */
export type AutosaveMode = 'off' | 'delay' | 'focus';
export type WrapMode = 'fill' | 'sentence' | 'off';
export type ThemeChoice = 'system' | 'light' | 'dark';

/** The part of the user settings the renderer may read and change. */
export interface RendererSettings {
  editor: {
    fontSize: number;
    /** A CSS font-family list for the source text; '' is the platform's monospace. */
    fontFamily: string;
    keymap: 'default' | 'emacs' | 'vim';
    autosave: AutosaveMode;
    autosaveDelayMs: number;
    /**
     * Hard wrap for projects whose `.texforge.toml` does not say: each key the project's `[wrap]`
     * table sets wins over this (docs/11 §4).
     */
    wrap: { mode: WrapMode; column: number };
    /** Edit → Spelling → Check Spelling While Typing (docs/09 §7). Absent: on on a Mac, off elsewhere (it downloads dictionaries there). */
    spellcheck?: boolean;
    /** View → Typewriter Mode: the cursor's line stays in the middle while typing. */
    typewriter?: boolean;
  };
  ui: {
    sidebar: boolean;
    sidebarTab: SidebarTab;
    /** Fraction of the split given to the editor, 0.15–0.85. */
    split: number;
    /** Preview on the left. */
    swapped: boolean;
    previewTheme: 'paper' | 'night';
    /** The interface's colours: follow the system, or always light or dark. */
    theme: ThemeChoice;
    /** The editor's toolbar (View → Hide Toolbar). Absent: shown. */
    toolbar?: boolean;
    /** Change marks from git in the editor's gutter (View → Show Changes from Git). Absent: shown. */
    gitMarks?: boolean;
  };
  /**
   * The user's keys for registry commands, by command id (docs/11 §5a): a key in CodeMirror's
   * notation, or null for none. Written whole by the Keyboard Shortcuts page.
   */
  keys?: Record<string, string | null>;
}

export type SidebarTab = 'files' | 'outline' | 'problems' | 'search';

/**
 * Rights a project can be given, each only by the user in a native dialog shown by main.
 * `programs`: run programs outside the sandbox (biber, `full` shell escape; docs/03 "Programs
 * outside the sandbox"), kept by main outside every project, keyed by the project's real path.
 * Reading files outside the project is asked path by path (`project.allowOutside`).
 */
export type TrustKind = 'programs';

/** A file or folder outside the project that the user allowed it to read (main's store, outside.ts). */
export interface OutsideGrant {
  /** Absolute, as the document asked for it (or its folder). */
  path: string;
  kind: 'file' | 'folder';
  /** Its real path, if symbolic links make it another. */
  real?: string;
  grantedAt?: string;
}

/** Allow the file the document asked for, or the folder it is in. */
export type OutsideScope = 'file' | 'folder';

/** What main can offer for a refused outside path. */
export interface OutsideOptions {
  path: string;
  real?: string;
  /** The folder that may be allowed instead, or null (home, `/`, or a place that holds secrets). */
  folder: string | null;
  /** A sentence for a path in a folder that often holds secrets, or null. */
  caution: string | null;
}

// ---------------------------------------------------------------- events from main

export type MenuCommand =
  | 'save'
  | 'save-all'
  | 'export-pdf'
  | 'typeset-from-scratch'
  | 'toggle-sidebar'
  | 'swap-panes'
  | 'show-files'
  | 'show-outline'
  | 'show-problems'
  | 'focus-editor'
  | 'focus-preview'
  | 'find-editor'
  | 'find-preview'
  | 'forward-search'
  | 'toggle-follow'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-actual'
  | 'zoom-fit-width'
  | 'zoom-fit-page'
  | 'rewrap-paragraph'
  | 'rewrap-file'
  /** Project → Files Outside the Project…: list what the project may read outside its folder. */
  | 'outside-files';

export type CoreState =
  | { state: 'starting'; generation: number }
  | { state: 'up'; generation: number; pid: number | undefined }
  | { state: 'down'; generation: number; code: number; restartInMs: number };

export interface AppEvents {
  /** This window now has a project (opened from the menu or the command line), or its settings changed. */
  project: ProjectInfo;
  command: MenuCommand;
  'core-state': CoreState;
  /** Save every modified buffer, then call `window.closeAfterSave()` (from the close prompt). */
  'save-and-close': null;
  /** The user settings changed (in another window, or `settings.json` edited by hand). */
  settings: RendererSettings;
  /**
   * Files of the project changed on disk, not through this window's own saves as far as main
   * knows (another program: an editor, `git checkout`). `listing`: files were added or removed.
   */
  'files-changed': { paths: FileId[]; listing: boolean };
  /** Open this file of the project in the editor (File → Open File…). */
  'open-file': FileId;
  /** A registry command chosen in the native menu (`viaKey`: by its key); docs/11 §5a. */
  'run-command': { id: string; viaKey: boolean };
  /** A click in the symbol palette: insert the table entry `id` (or add the `\usepackage` it needs). */
  symbol: { id: string; addPackage?: boolean };
}

/** Posted with `window.postMessage` from the preload script to hand over a port to the core. */
export interface CorePortMessage {
  type: 'texforge:core-port';
  /** Increases with every port; a restart of the core gives a new generation. */
  generation: number;
  /** The generation of the core process at the other end (`CoreState.generation`). */
  core: number;
  reason: 'connect' | 'restart';
}

export const CORE_PORT_MESSAGE = 'texforge:core-port';

// ---------------------------------------------------------------- the API

export interface TexforgeApi {
  project: {
    /** This window's project, or null. */
    current(): Promise<ProjectInfo | null>;
    /** Show the open-folder dialog. Opens in this window if it has no project, else in a new one. */
    openDialog(): Promise<void>;
    /** Reopen a project from the recent list; any other path is refused. */
    openRecent(root: string): Promise<void>;
    recent(): Promise<string[]>;
    /** The project's files, for the side bar. */
    files(): Promise<FileEntry[]>;
    /**
     * Ask the user, in a native dialog shown by main, to give this project a right. True if
     * given; the window then gets a `project` event with the new build settings. The renderer
     * can only ask: main decides, after the user answers, and keeps the grant itself.
     */
    requestTrust(kind: TrustKind): Promise<boolean>;
    /** What can be offered for a path the session refused (`needs: 'outside-file'`). Asks nothing. */
    outsideOptions(path: string): Promise<OutsideOptions>;
    /**
     * Ask the user, in main's own dialog (the full path; read, not change; Don't Allow by
     * default), to let this project read `path` or its folder. True if it may now; the window then
     * gets a `project` event whose `build.outside` has it, and the session is re-opened.
     */
    allowOutside(path: string, scope: OutsideScope): Promise<boolean>;
    /** What this project may read outside its folder. */
    outsideList(): Promise<OutsideGrant[]>;
    /** Forget one of those (no question: it only takes a right away). The window gets a `project` event. */
    removeOutside(path: string): Promise<boolean>;
    /**
     * Set the project's hard-wrap mode in its `.texforge.toml` (the one key, the rest of the file
     * untouched). The window then gets a `project` event with the new settings.
     */
    setWrapMode(mode: WrapMode): Promise<void>;
    /**
     * The save dialog of *Export PDF*: an absolute path the user chose, or null. Main remembers
     * it, so that `shell.reveal` may show it later.
     */
    exportDialog(): Promise<string | null>;
  };
  shell: {
    /**
     * Open a link from the document in the system's browser or mail program. Only http, https
     * and mailto; main asks the user first, in a native dialog. Resolves to what happened.
     */
    openExternal(url: string): Promise<'opened' | 'copied' | 'cancelled' | 'refused'>;
    /** Show an exported file in Finder (Explorer, the file manager); only paths from `exportDialog`. */
    reveal(path: string): Promise<boolean>;
  };
  fs: {
    /** Read a project file. Rejects for paths outside the project. */
    read(path: FileId): Promise<FileRead>;
    /**
     * Save atomically. `format` null means a new file (UTF-8, LF). `expect` is the stamp the
     * buffer was read or last saved with; if the file changed on disk since, nothing is written
     * and the result is a conflict. null: the file must not exist yet.
     */
    write(path: FileId, text: string, format: TextFormat | null, expect: FileStamp | null): Promise<WriteResult>;
  };
  settings: {
    get(): Promise<RendererSettings>;
    set(patch: DeepPartial<RendererSettings>): Promise<RendererSettings>;
  };
  core: {
    /** Ask for a port to the core for this window's project. It arrives as a `CorePortMessage`. */
    connect(): void;
  };
  window: {
    setDirty(dirty: boolean): void;
    closeAfterSave(): void;
    /** Close the window as File → Close Window does (asking first about unsaved changes). */
    close(): void;
  };
  /** The command registry's side of main (shared/commands-api.ts). */
  commands: CommandsApi;
  /** Find in Project, change marks, the preview's view per project (shared/project-tools-api.ts). */
  projectTools: ProjectToolsApi;
  /** Editing assistance: bibliographies, images, the spell checker's menu (shared/assist-api.ts). */
  assist: AssistApi;
  /** The platform's spell checker, asked in the window (shared/assist-api.ts). */
  spelling: SpellingApi;
  on<K extends keyof AppEvents>(event: K, listener: (payload: AppEvents[K]) => void): () => void;
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

// ---------------------------------------------------------------- IPC channels

/** `ipcRenderer.invoke` channels. */
export const INVOKE = {
  projectCurrent: 'project:current',
  projectOpenDialog: 'project:open-dialog',
  projectOpenRecent: 'project:open-recent',
  projectRecent: 'project:recent',
  projectFiles: 'project:files',
  projectRequestTrust: 'project:request-trust',
  projectOutsideOptions: 'project:outside-options',
  projectAllowOutside: 'project:allow-outside',
  projectOutsideList: 'project:outside-list',
  projectRemoveOutside: 'project:remove-outside',
  projectSetWrapMode: 'project:set-wrap-mode',
  projectExportDialog: 'project:export-dialog',
  shellOpenExternal: 'shell:open-external',
  shellReveal: 'shell:reveal',
  fsRead: 'fs:read',
  fsWrite: 'fs:write',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
} as const;

/** `ipcRenderer.send` channels (no reply). */
export const SEND = {
  coreConnect: 'core:connect',
  windowSetDirty: 'window:set-dirty',
  windowCloseAfterSave: 'window:close-after-save',
  windowClose: 'window:close',
} as const;

/** main → renderer. */
export const EVENT = {
  app: 'app:event',
  corePort: 'core:port',
} as const;

/** The origin the renderer is served from (a privileged custom scheme, not file://). */
export const APP_SCHEME = 'texforge';
export const APP_ORIGIN = 'texforge://app';
