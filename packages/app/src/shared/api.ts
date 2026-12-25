/**
 * The narrow API the preload script exposes to the renderer as `window.texforge`, and the IPC
 * channels behind it (docs/11 §3). Everything the renderer can ask of the privileged side is
 * listed here. Paths are project-relative (`FileId`); the project root is known only to main,
 * which resolves and checks every path against it.
 */

import type { ScriptsApi } from './scripts-api.ts';
import type { DocsOpened } from './docs-api.ts';
import type { PictureApplyResult, PictureDataFile, PictureDataRead, PictureOpened, PictureOpenRequest, PictureWrap } from './picture-api.ts';
import type { TableApplyResult, TableOpened, TableOpenRequest } from './table-api.ts';
import type { AssistantAnswer, AssistantRequest, AssistantState, SideBarAccess } from './assistant-api.ts';
import type { TexFilesApi } from './tex-files-api.ts';
import type { BuildSettings, DocumentEngine as EngineName, FileId } from '@texforge/protocol';
import type { NewColour, PreambleStyleIntent } from '@texforge/tikz';
import type { TextFormat } from './text-format.ts';
import type { CommandsApi } from './commands-api.ts';
import type { ProjectToolsApi } from './project-tools-api.ts';
import type { AssistApi, SpellingApi } from './assist-api.ts';
import type { BibToolsApi } from './bib-tools-api.ts';
import type { RenameApi } from './rename-api.ts';
import type { BibFetchApi } from './bib-fetch-api.ts';
import type { AiApi, AiBackendId, AiEvent, AiModel } from './ai-api.ts';
import type { AiEffort } from './ai-effort.ts';
import type { AiFavorite } from './ai-favorites.ts';
import type { FrontPlace, PanelId, Place } from './panels.ts';

// ---------------------------------------------------------------- projects and files

/**
 * Where the document being typeset came from: main's choice when the project opens (main-file.ts),
 * or `opened`, a document the user showed in a tab (renderer/shell.ts).
 */
export type MainSource = 'toml' | 'magic-root' | 'documentclass' | 'only-tex' | 'remembered' | 'guess' | 'opened' | 'none';
/**
 * `toml-file`: the document's own entry in `.texforge.toml`'s `[engines]` table. `toml`: the
 * project's `[project] engine`. `magic`: a `% !TeX program` line.
 * `plain`: the document is plain TeX (it ends with `\bye`), so pdfTeX. `package`: its preamble
 * loads a package that needs a Unicode engine: XeLaTeX for one written for XeTeX alone (xeCJK,
 * bidi…), LuaLaTeX for the rest (fontspec, luacode…), also when the class or a package it loads
 * needs one (main/engine-scan.ts). `pstricks`: its preamble loads PSTricks, which needs DVI and
 * dvips, so `latex`. `run`: chosen automatically for pdfTeX, the document's last run stopped with
 * a message that it needs LuaTeX or XeTeX (shared/engine-fallback.ts), so the window typesets it
 * with that engine.
 */
export type EngineSource = 'toml-file' | 'toml' | 'magic' | 'plain' | 'context' | 'package' | 'pstricks' | 'run' | 'default';

/**
 * The engines `.texforge.toml` asks for: `[project] engine`, for every document, and the
 * `[engines]` table, a document's own (project-settings.ts `parseProjectToml`). `files` is keyed
 * by the documents' paths in the project, `./` taken out, as written otherwise; look a document up
 * with standalone.ts `fileEngine`, which compares paths as the file system does.
 */
export interface AskedEngines {
  project?: EngineName;
  files: Readonly<Record<string, EngineName>>;
}

/**
 * An engine a run of a document asked for (shared/engine-fallback.ts: pdfTeX, chosen
 * automatically, stopped with a message that the document needs LuaTeX or XeTeX), kept for the
 * project by main (main/run-engines.ts) so that the next window starts with it: the engine, what
 * asked for it (`luacas`, `\directlua`), and the document's preamble then, as `preambleKey` gives
 * it. A window takes it only while the preamble is the same (renderer/shell.ts `#afterRuns`).
 */
export interface RunSwitch {
  engine: 'lualatex' | 'xelatex';
  found: string;
  preamble: string;
}

export interface WrapSummary {
  mode: WrapMode;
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
  /**
   * `engineSource: 'package'` or `'pstricks'`: what in the preamble chose the engine (`fontspec`,
   * `\RequireXeTeX`, `pstricks`, or the class or package through which a need was found);
   * `'run'`: what the run's message named (`luacas`, `\directlua`).
   */
  engineFound?: string;
  /** What `.texforge.toml` asks for, for the window to choose the engine of each document it shows. */
  askedEngines: AskedEngines;
  /**
   * Engines earlier runs of the project's documents asked for, by document (`RunSwitch`): the
   * app's own memory, not the project's (`.texforge.toml` is the user's). Absent when none.
   */
  runEngines?: Readonly<Record<FileId, RunSwitch>>;
  /** Effective build settings: the project's request, capped by the user's trust (docs/10 §6). */
  build: BuildSettings;
  wrap: WrapSummary;
  /** Tags and note commands the project's `[notes]` table adds to each person's own (the Notes panel). Absent: none. */
  notes?: { tags: string[]; commands: string[] };
  /** Problems with `.texforge.toml` or with finding the main file. */
  warnings: string[];
  /**
   * Why the project wants to run programs before it has been allowed to (its `.texforge.toml`
   * asks for full shell escape): the window offers the grant on opening (effectiveBuild).
   */
  wantsPrograms?: string;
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
  /**
   * Its real path lies outside the project's folder: the kind of the file there, by its own name.
   * Or it is a link to a hidden file of the project (a part of its real path begins with a dot):
   * 'other'.
   */
  outside?: FileKind;
}

/** The side bar's file list: the files, and every folder (so that an empty one is shown too). */
export interface ProjectListing {
  files: FileEntry[];
  folders: FileId[];
}

/** An entry of the file list, or the list itself (`path` ''), for its context menu. */
export interface FileTarget {
  path: FileId | '';
  folder: boolean;
  /** A file the editor opens (the menu's Open). */
  editable: boolean;
}

/** What was chosen in the file list's context menu. */
export type FileAction = 'open' | 'reveal' | 'rename' | 'trash' | 'new-file' | 'new-folder';

/**
 * What a right click in the editor was on, for its context menu (editor/src/context-menu.ts): a
 * package name, a class name, a label (or a reference to one), a citation key; or a TikZ picture
 * (`picture`, key ''), or a table (`table`, key ''). Only the name: main builds the menu from it,
 * and the window does what is chosen. `picture`: the click is also in a picture (a label in one),
 * and Edit Picture is offered; `table`: the click is also in a table, and Edit Table is offered.
 */
export interface EditorMenuTarget {
  kind: 'package' | 'class' | 'label' | 'cite' | 'picture' | 'table';
  key: string;
  picture?: true;
  table?: true;
}

/**
 * What was chosen in the editor's context menu: the package's documentation, its file of the TeX
 * installation in a read-only tab, Rename, or Edit Picture (Cut, Copy and Paste are the menu's own).
 */
export type EditorMenuChoice = 'docs' | 'source' | 'rename' | 'picture' | 'table';

/** The file a package or class name stands for (`siunitx.sty`, `article.cls`), for the menu's Open item. */
export const packageFileOf = (t: EditorMenuTarget): string => `${t.key}.${t.kind === 'class' ? 'cls' : 'sty'}`;

/**
 * What the window says after a file operation that was done but left something as it was: a
 * rename `.texforge.toml` could not follow (main/windows.ts `#followMove`), shown as a notice.
 */
export interface FileOpNote {
  text: string;
  detail: string;
}

/** A file operation: done (the entry's path now, and a note to show), or not, with why (null: the user cancelled). */
export type FileOpResult = { ok: true; path: FileId; note?: FileOpNote } | { ok: false; message: string | null };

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

/**
 * File → Save As… (main/save-as.ts): what the window sends. The text goes to a file the user
 * names in main's own save panel, never to a path the window names: `file` (or `key` and `name`
 * for a read-only tab) only says where the panel starts and which file the tab has, and `open`
 * only refuses (a name chosen among the window's other tabs is not written).
 */
export interface SaveAsRequest {
  /** The project file the tab has; null for a read-only tab of the TeX installation. */
  file: FileId | null;
  /** A read-only tab's key (the installation file's real path): the copy may not be the file itself. */
  key: string | null;
  /** The file's name, suggested in the panel (a read-only tab's starts in the project's folder). */
  name: string;
  /** The tab's text, '\n' line ends. */
  text: string;
  /** The encoding and line ends to write it with; null: UTF-8 with LF. */
  format: TextFormat | null;
  /** The project files open in the window's tabs. */
  open: FileId[];
}

/**
 * Where Save As… wrote: a file of the window's project (the tab follows it), or a file outside
 * it (main has opened it as File → Open File… opens one). `same`: the panel chose the tab's own
 * file, which the window then saves as File → Save does.
 */
export type SaveAsResult =
  | { ok: true; where: 'project'; path: FileId; stamp: FileStamp }
  | { ok: true; where: 'outside'; path: string }
  | { ok: false; reason: 'cancelled' | 'same' }
  | { ok: false; reason: 'open' | 'refused' | 'unencodable' | 'io'; message: string };

// ---------------------------------------------------------------- settings

/**
 * When modified buffers are written to disk without being asked (docs/09 §7): never; after the
 * typing has paused for `autosaveDelayMs`; or when the window loses focus.
 */
export type AutosaveMode = 'off' | 'delay' | 'focus';
/**
 * Wrapping, one choice (docs/09 §4): hard wrap, filling lines to the column (`fill`) or one sentence
 * per line (`sentence`), which puts line breaks into the file; or soft wrap (`soft`), which puts
 * none in and shows long lines on several rows. `"off"`, an earlier name, is read as `soft`.
 */
export type WrapMode = 'fill' | 'sentence' | 'soft';
/**
 * What became of the first-wrap question (`editor.wrapChoice`, internal): answered (`hard`, `soft`),
 * or not needed because the user chose a mode another way (`set`). Absent: not asked yet.
 */
export type WrapChoice = 'hard' | 'soft' | 'set';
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
     * Wrapping for projects whose `.texforge.toml` does not say: each key the project's `[wrap]`
     * table sets wins over this (docs/11 §4). `column` is where hard wrap breaks lines, and where
     * soft wrap draws them on a new row (or the pane's edge, if that comes first).
     */
    wrap: {
      mode: WrapMode;
      column: number;
      /**
       * Project → Wrap → Keep Typed Line Breaks: Return inside a paragraph ends the line with
       * a tab, which TeX ignores, and rewrapping keeps that break (shown ↵; docs/09 §4.2).
       */
      keepBreaks: boolean;
      /**
       * Brace indentation: a line of a paragraph that begins inside braces (a footnote's second
       * line) is indented one step more for each brace still open (docs/09 §4.1).
       */
      braceIndent: boolean;
      /** `\item` at its list's own level (`hanging`, AUCTeX's; the default), or one step inside it (`nested`). */
      itemIndent: 'nested' | 'hanging';
    };
    /** The first-wrap question's outcome (internal; absent: not asked yet). */
    wrapChoice?: WrapChoice;
    /**
     * The pointer resting on a `\ref`, `\eqref`, `\cref` or a `\cite` shows what it points to,
     * cut from the preview's page: the equation, the figure, the heading, the bibliography entry
     * (docs/09 §7). Absent: on.
     */
    referencePreviews?: boolean;
    /**
     * Cells pasted from a spreadsheet (Excel, Numbers, Google Sheets, LibreOffice), or
     * tab-separated text, become a booktabs table where a table may go (docs/09 §7, "Tables from
     * a spreadsheet"). Off: a paste is text; Edit → Paste as Table still converts. Absent: on.
     */
    pasteTables?: boolean;
    /**
     * Text pasted with its formatting (Word, Google Docs, Pages, TextEdit, a web page) becomes
     * LaTeX: emphasis, footnotes, lists, links, headings, quotes and dashes (docs/09 §7,
     * "Formatted text as LaTeX"). Off: a paste is text; Edit → Paste as LaTeX still converts.
     * Absent: on.
     */
    pasteRichText?: boolean;
    /**
     * Tab re-indents the cursor's line, or each line of the selection, to the indentation hard
     * wrap gives it, as AUCTeX's Tab does (docs/09 §6). Off: Tab indents by one unit.
     */
    tabReindents: boolean;
    /** Edit → Spelling → Check Spelling While Typing (docs/09 §7). Absent: on on a Mac, off elsewhere (it downloads dictionaries there). */
    spellcheck?: boolean;
    /** View → Typewriter Mode: the cursor's line stays in the middle while typing. */
    typewriter?: boolean;
    /** View → Wrap to Window Width (⌥Z): soft-wrapped rows break at the editor's edge, not at the fill column, and no ruler is drawn. */
    wrapToWindow?: boolean;
    /** View → Scale Text to Editor Width: the size of the text follows the editor's width, so that the fill column stands at its edge; `fontSize` is not changed. */
    scaleText?: boolean;
  };
  ui: {
    /** Whether the left side bar may be shown (View → Toggle Left Side Bar). */
    sidebar: boolean;
    /** The panel in front in the left side bar's top place (shared/panels.ts). */
    sidebarTab: SidebarTab;
    /** Fraction of the split given to the editor, 0.15–0.85. */
    split: number;
    /** The left side bar's width in pixels, 150–600 (dragged by its right edge). Absent: 230. */
    sidebarWidth?: number;
    /** Whether the AI panel is on (docs/27). */
    aiBar: boolean;
    /** The right side bar's width in pixels, within `AI_BAR_WIDTH` (dragged by its left edge). */
    aiBarWidth: number;
    /** Whether the right side bar may be shown (View → Toggle Right Side Bar). */
    rightSidebar: boolean;
    /** The place of each panel (docs/11 §5 "Panels"). */
    panelPlaces: Record<PanelId, Place>;
    /** The panel in front in each place, but the left side bar's top one (`sidebarTab`); absent: its first. */
    frontPanels: Partial<Record<FrontPlace, SidebarTab>>;
    /** The AI panel covers the other panels of its place. */
    aiInFront: boolean;
    /** The top place's share of the left (and the right) side bar's height, 0.05–0.95, while both places have panels. */
    sidebarSplit: number;
    rightSidebarSplit: number;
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
  /** Snippets and scripts (docs/18 §3.1). Each absent: on, but `enabled`: off. */
  snippets?: SnippetSettings;
  /** What the Notes panel lists (docs/11 §5d "Notes"). Absent: the defaults (shared/notes.ts). */
  notes?: NoteSettings;
  /** Bibliography (`.bib`) files (docs/09 §7 "Bibliography files"). Each absent: the default. */
  bib?: BibSettings;
  /** The lint: ChkTeX's warnings on TeX files as hints (docs/09 §7 "Lint"). Each absent: the default. */
  lint?: LintSettings;
  /** The model of the AI side bar (docs/27). */
  ai: AiSettings;
}

/** What a window knows of the AI settings; the server's address and key stay in main. */
export interface AiSettings {
  /** Which kind of model answers. */
  backend: AiBackendId;
  /** The model on the server; '': none chosen yet. */
  model: string;
  /** Claude Code's model; '': its own choice. */
  claudeModel: string;
  /** How much effort Claude Code has the model make; '': the model's own level. */
  claudeEffort: AiEffort | '';
  /** The favorite models of the side bar, in the order they were added (shared/ai-favorites.ts). */
  favorites: AiFavorite[];
  /** Where the text goes with the backend 'openai': 'On this Mac', a host name, or '' while no server is set up. Main works it out; what a window sends for it is ignored. */
  where: string;
  /**
   * The rows for Claude Code's models, with the versions once the program has told them; one of
   * them stands for `claudeModel`. Main works them out; what a window sends for them is ignored.
   */
  claudeModels: AiModel[];
}

/**
 * The lint (editor lint/watch.ts, main/assist/chktex-service.ts). On by default: its marks are
 * hints, faint and listed apart from TeX's errors, it runs off the interface thread after typing
 * pauses, and what it finds (a missing `~` before `\cite`, `-` for a range) is otherwise seen only
 * in the PDF, if at all.
 */
export interface LintSettings {
  /** ChkTeX checks the TeX file shown as it is typed. */
  chktex?: boolean;
  /**
   * The warnings changed, after ChkTeX's defaults and the project's `.chktexrc`: `-N` leaves
   * warning N out, `+N` turns on one ChkTeX leaves off (`"-24 -36 +46"`). Empty: none changed.
   */
  warnings?: string;
}

/**
 * Settings for `.bib` files: the checks, Tidy's field order, pasted entries laid out, and the
 * patterns new citation keys are made from (`@texforge/editor/bibfile` `makeKey`, `KeyPatterns`):
 * `%a%y%t` (`nash1950equilibrium`) unless the user sets another.
 */
export interface BibSettings {
  /** Mistakes marked as the file is typed (editor bib/check.ts), and listed in Problems. */
  checks?: boolean;
  /** The checks' hints: capitalised words in titles a style may lower-case, page ranges with one hyphen. */
  hints?: boolean;
  /**
   * The order Tidy Entry, Tidy File, templates and pasted entries give fields: names separated by
   * commas or blanks (`"author, title, journal, year"`), the rest after them in the file's usual
   * order. Empty: the file's usual order.
   */
  fieldOrder?: string;
  /** Text pasted that reads as complete entries is written in the file's layout. Absent: on. */
  layOutPastes?: boolean;
  /** For one author, and for more when the next two are empty: `"%A:%y"`. Empty: `%a%y%t`. */
  keyPattern?: string;
  /** For two authors: `"%A/%B:%y"`. Empty: as `keyPattern`. */
  keyPatternTwoAuthors?: string;
  /** For three or more: `"%A/etal:%y"`. Empty: as `keyPattern`. */
  keyPatternManyAuthors?: string;
}

/**
 * The Notes panel's tags and commands, each a list of names separated by commas or blanks
 * (shared/notes.ts `noteNames`); empty: none; absent: the defaults. A project's `[notes]` table
 * adds to them.
 */
export interface NoteSettings {
  /** Comment tags: `"TODO, FIXME, FIX, XXX"`. */
  tags?: string;
  /** Note commands, the backslash optional: `"todo, missingfigure"`. */
  commands?: string;
}

export interface SnippetSettings {
  /** Snippets expand at all (Tab, as typed, Snippets Here…). */
  enabled?: boolean;
  /** Snippets marked `A` expand as they are typed. */
  autoExpand?: boolean;
  /** TeXforge's own LaTeX snippets. */
  builtin?: boolean;
  /** A project's own snippets and scripts (`.texforge/snippets/`). */
  project?: boolean;
}

export type SidebarTab = 'files' | 'outline' | 'problems' | 'search' | 'notes';

/** The tab a menu was asked for, and the place it is in (main/panel-menu.ts). */
export interface PanelMenuTarget {
  panel: PanelId;
  place: Place;
}

/** What was chosen in a tab's menu: a place for the panel, or Put All Panels Back. */
export type PanelMenuChoice = Place | 'back';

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

/** What MiKTeX's package manager did with a package the user asked TeXforge to install (main/miktex-install.ts). */
export interface MiKTeXInstallOutcome {
  ok: boolean;
  package: string;
  /** One sentence for the notice. */
  message: string;
  /** What to do next, or MiKTeX's own words. */
  detail?: string;
}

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
  /** File → Save As…: the tab on screen to a new file, named in main's save panel. */
  | 'save-as'
  | 'save-all'
  | 'export-pdf'
  | 'typeset-from-scratch'
  | 'toggle-sidebar'
  /** View → Toggle Right Side Bar. */
  | 'toggle-right-sidebar'
  /** View → Move Panel (docs/11 §5 "Panels"): one panel to one place, or all back. */
  | `move-panel:${PanelId}:${Place}`
  | 'panels-back'
  /** View → AI Side Bar (docs/27). */
  | 'toggle-ai-bar'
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
  /** View → Go Back, Go Forward: through the links followed in the preview. */
  | 'go-back'
  | 'go-forward'
  | 'rewrap-paragraph'
  | 'rewrap-file'
  /** Project → Files Outside the Project…: list what the project may read outside its folder. */
  | 'outside-files';

export type CoreState =
  | { state: 'starting'; generation: number }
  | { state: 'up'; generation: number; pid: number | undefined }
  | { state: 'down'; generation: number; code: number; restartInMs: number };

/** What an update notice's button asks of main (`updates.answer`). */
export type UpdateChoice = 'get' | 'page' | 'skip' | 'cancel' | 'reveal';

/**
 * Download and Open, step by step (main/updates.ts sends it; the window shows one notice):
 * downloading with the bytes so far, checking, saved (opened in the Finder or not; `unchecked`
 * when the signature was not checked because this copy of TeXforge is unsigned), failed with the
 * reason in words, or `gone` (cancelled, or shown in another window now).
 */
export type UpdateDownloadState =
  | { phase: 'downloading'; version: string; received: number; total: number }
  | { phase: 'checking'; version: string }
  | { phase: 'saved'; version: string; name: string; opened: boolean; unchecked: boolean }
  | { phase: 'failed'; version: string; reason: string; deleted: boolean }
  | { phase: 'gone' };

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
  /** Open this file of the project at this line (an AI assistant's `open_in_app`, through main.ts; docs/23-mcp.md). */
  'reveal-file': { file: FileId; line: number };
  /** A registry command chosen in the native menu (`viaKey`: by its key); docs/11 §5a. */
  'run-command': { id: string; viaKey: boolean };
  /** A click in the symbol palette: insert the table entry `id` (or add the `\usepackage` it needs). */
  symbol: { id: string; addPackage?: boolean };
  /**
   * The bibliography panel's Insert (main/bib-panel.ts): cite these keys, each one main served the
   * panel, with this command (no backslash; '' for the keys alone).
   */
  cite: { keys: string[]; command: string };
  /** The bibliography panel wants to know which bibliographies the document names: ask main for them again. */
  'bib-names-wanted': null;
  /** Help → Report a Problem…: answer with `commands.sessionFacts(nonce, …)` (main/report.ts). */
  'session-facts-wanted': { nonce: string };
  /**
   * The automatic check found a newer release (main/updates.ts): show a notice; `updates.answer`
   * replies. `download`: offer Download and Open (a Mac), not only the release page.
   */
  'update-available': { version: string; current: string; download: boolean };
  /** Download and Open's progress and outcome (main/updates.ts): one notice, replaced at each step. */
  'update-download': UpdateDownloadState;
  /**
   * The sessions of all windows hold more memory than their budget (main/session-memory.ts): let
   * the hidden session on this slot go, unless its document is shown by now.
   */
  'release-session': number;
  /** Snippet files of the user or of this window's project changed (main/snippets.ts): read them again. */
  'snippets-changed': null;
  /** What the model says and asks, for the AI side bar (shared/ai-api.ts; main/ai/service.ts). */
  ai: AiEvent;
  /** Whether the AI side bar's model may work in this window's project has changed. */
  'ai-access': SideBarAccess;
  /** Claude Code has listed its models: `ai.claudeModels` of the settings are these now. */
  'claude-models': AiModel[];
  /**
   * A picture window's Apply (main/picture-window.ts, docs/22 §2.4): replace the editor's link
   * `link` with `text` if it still holds `base`, with the TikZ libraries it needs added to the
   * preamble (names of `PICTURE_LIBRARIES`, checked by main), the layers' preamble lines
   * (`checkPreambleLines`, checked by main), named styles' intents and new colours for the
   * preamble (packages/tikz `checkPreambleExtra`, checked by main; made in the same Undo step when
   * the picture is in the main file) and a new picture's figure; answer with
   * `picture.applied(nonce, …)`.
   */
  'picture-apply': { nonce: string; link: number; base: string; text: string; libraries: string[]; preamble: string[]; styles?: PreambleStyleIntent[]; colours?: NewColour[]; wrap?: PictureWrap; files?: PictureDataFile[] };
  /**
   * A picture window's Save as Figure File… (main checked `name`): write `figures/<name>.tex` with
   * `text` through the project write path, then replace the link (if it still holds `base`) with
   * `\input{figures/<name>}`, the libraries and the layers' preamble lines added; answer with
   * `picture.applied(nonce, …)`.
   */
  'picture-figure': { nonce: string; link: number; base: string; text: string; name: string; libraries: string[]; preamble: string[]; styles?: PreambleStyleIntent[]; colours?: NewColour[] };
  /** The picture window of the editor's link `link` closed: the link goes. */
  'picture-closed': { link: number };
  /** A data file a picture's plot reads, to read (docs/26 P5): the path as the picture writes it; answer with `picture.applied(nonce, PictureDataRead)`. */
  'picture-read-data': { nonce: string; link: number; path: string };
  /** The picture window of the editor's link `link` has changes not applied, or no longer has (its gutter mark). */
  'picture-pending': { link: number; pending: boolean };
  /**
   * A table window's Apply (main/table-window.ts, docs/25 §5.4): replace the editor's link `link`
   * with `text` if it still holds `base`, with the packages its edits need (names of
   * `TABLE_APPLY_PACKAGES`, checked by main) added to the main file's preamble, in the same Undo
   * step when the table is in the main file; answer with `table.applied(nonce, …)`.
   */
  'table-apply': { nonce: string; link: number; base: string; text: string; packages: string[] };
  /** The table window of the editor's link `link` closed: the link goes. */
  'table-closed': { link: number };
  /** The table window of the editor's link `link` has changes not applied, or no longer has (its gutter mark). */
  'table-pending': { link: number; pending: boolean };
  /** A table window's Rename Everywhere: the project's Rename dialog opened for label `key`, `to` in its field (checked by main: shared/table-api.ts `isLabelKey`). */
  'table-rename': { key: string; to: string };
  /**
   * A connected AI assistant's request (main/assistant/server.ts, docs/23 §8), checked by main:
   * answer with `assistant.answer(nonce, …)` (renderer/assistant-link.ts).
   */
  'assistant-request': AssistantRequest;
  /** The assistants connected to this window now (none: the indicator goes). */
  'assistant-state': AssistantState;
}

/** Posted with `window.postMessage` from the preload script to hand over a port to the core. */
export interface CorePortMessage {
  type: 'texforge:core-port';
  /** Increases with every port; a restart of the core gives a new generation. */
  generation: number;
  /** The generation of the core process at the other end (`CoreState.generation`). */
  core: number;
  reason: 'connect' | 'restart';
  /**
   * Which of the window's sessions the port is for: a window keeps one session per document it
   * has shown (renderer/document-sessions.ts), each on a slot of its own. 0 for the first.
   */
  slot: number;
}

/**
 * The slots a window may ask main for, 0 to CORE_SLOTS − 1: each is a session in the core. The
 * window keeps KEPT_DOCUMENTS (renderer/document-sessions.ts), fewer; main refuses others.
 */
export const CORE_SLOTS = 16;

/** A slot as the window sent it, checked: a whole number from 0 to CORE_SLOTS − 1, or null. */
export const coreSlot = (raw: unknown): number | null => (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < CORE_SLOTS ? raw : null);

/** `ui.sidebarWidth`: the side bar's width in pixels, its bounds and its default. */
export const SIDEBAR_WIDTH = { min: 150, max: 600, default: 230 } as const;

/** `ui.aiBarWidth`: the same for the AI side bar on the right. */
export const AI_BAR_WIDTH = { min: 240, max: 700, default: 340 };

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
    /** The project's files. */
    files(): Promise<FileEntry[]>;
    /** The project's files and folders, for the side bar. */
    listing(): Promise<ProjectListing>;
    /** The file list's context menu (native, shown by main) on an entry or the list: what was chosen, or null. */
    fileMenu(target: FileTarget): Promise<FileAction | null>;
    /**
     * Show an entry of the file list in the Finder ('' the folder opened); a link as the link it
     * is. Refused for a path that is none of the project's, or that is gone.
     */
    reveal(path: FileId | ''): Promise<FileOpResult>;
    /**
     * Rename a file or folder of the project (`name`: its new name, in the same folder). Refused
     * for a name that is not valid or is taken, and for an entry in a linked folder outside the
     * project. Main follows it: the document it remembers, its watcher.
     */
    rename(path: FileId, name: string): Promise<FileOpResult>;
    /**
     * Move a file or folder of the project to the Trash. `unsaved`: the open files in it with
     * unsaved changes; main asks first if there are any (`message` null if the user cancelled).
     */
    trash(path: FileId, unsaved: FileId[]): Promise<FileOpResult>;
    /** Make a folder `untitled folder` (or `untitled folder 2`, …) in a folder of the project ('' its top). */
    newFolder(parent: FileId | ''): Promise<FileOpResult>;
    /** File → New File… with its panel starting in this folder of the project ('' its top). */
    newFile(folder: FileId | ''): Promise<void>;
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
    /**
     * Install a MiKTeX package with MiKTeX's own package manager, for the user's account only (the
     * button on a run that stopped on a file in it, `needs: 'miktex-package'`). Resolves when MiKTeX
     * is done, with what to tell the user; the window then opens its session again.
     */
    installMiktexPackage(pkg: string): Promise<MiKTeXInstallOutcome>;
    /** Forget one of those (no question: it only takes a right away). The window gets a `project` event. */
    removeOutside(path: string): Promise<boolean>;
    /**
     * Set the project's wrap mode in its `.texforge.toml` (the one key, the rest of the file
     * untouched). The window then gets a `project` event with the new settings.
     */
    setWrapMode(mode: WrapMode): Promise<void>;
    /**
     * The window now typesets this document of the project (its tab was shown): main remembers it,
     * so that the project opens with it next time. Changes nothing else.
     */
    showDocument(file: FileId): Promise<void>;
    /**
     * What the class and packages a document's preamble loads (`TexFacts.loads`: `article.cls`,
     * `luacas.sty`) need of the engine, read by main from the project's folder and the TeX trees
     * (main/engine-scan.ts): what chooses LuaLaTeX or XeLaTeX for it, or null.
     */
    engineNeeds(file: FileId, loads: string[]): Promise<{ found: string; xetexOnly: boolean } | null>;
    /**
     * Remember the engine a run of this document asked for, for the next window on the project
     * (`ProjectInfo.runEngines`), or forget it (null). Main keeps it outside the project.
     */
    runEngine(file: FileId, run: RunSwitch | null): Promise<void>;
    /**
     * The save dialog of *Export PDF*: an absolute path the user chose, or null. Main remembers
     * it, so that `shell.reveal` may show it later.
     */
    /** `document`: the file shown, whose name the PDF's is made from (else the project's main file). */
    exportDialog(document?: FileId): Promise<string | null>;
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
    /** A project file's bytes as they are on disk (for the session); rejects for files over 16 MiB. */
    readBytes(path: FileId): Promise<Uint8Array>;
    /**
     * Save atomically. `format` null means a new file (UTF-8, LF). `expect` is the stamp the
     * buffer was read or last saved with; if the file changed on disk since, nothing is written
     * and the result is a conflict. null: the file must not exist yet.
     */
    write(path: FileId, text: string, format: TextFormat | null, expect: FileStamp | null): Promise<WriteResult>;
    /** File → Save As…: main asks where in its save panel, writes there, and says where (main/save-as.ts). */
    saveAs(request: SaveAsRequest): Promise<SaveAsResult>;
  };
  settings: {
    get(): Promise<RendererSettings>;
    set(patch: DeepPartial<RendererSettings>): Promise<RendererSettings>;
  };
  core: {
    /**
     * Ask for a port to the core for this window's project, on `slot` (default 0): a new session,
     * replacing the slot's old one. It arrives as a `CorePortMessage` with that slot.
     */
    connect(slot?: number): void;
    /** Close the session on `slot` (a document no longer kept). */
    disconnect(slot: number): void;
    /** The window now shows the document on `slot` (main's memory limit never takes its session). */
    show(slot: number): void;
  };
  window: {
    setDirty(dirty: boolean): void;
    closeAfterSave(): void;
    /** Close the window as File → Close Window does (asking first about unsaved changes). */
    close(): void;
    /** Open the help at a section (its anchor, such as `wrapping`). */
    openHelp(anchor: string): void;
    /** The size Scale Text shows now, or null: Larger and Smaller go on from it. */
    shownTextSize(px: number | null): void;
    /** Make the window `dx` px wider (narrower below 0), as far as the screen allows (in full screen: not at all). */
    changeWidth(dx: number): Promise<void>;
    /** The editor's context menu (native, shown by main) on a package name, a label, a citation key or a picture: what was chosen, or null. */
    editorMenu(target: EditorMenuTarget): Promise<EditorMenuChoice | null>;
    /**
     * The preview's context menu (native, shown by main) on a TikZ picture: Edit Picture, or for a
     * beamer frame with several, Edit Picture at Line N for each (`lines`, at most eight); the
     * index chosen, or null.
     */
    previewMenu(lines: number[]): Promise<number | null>;
    /** The menu of a panel's tab (native, shown by main: panel-menu.ts): where to move it, or all back; or null. */
    panelMenu(target: PanelMenuTarget): Promise<PanelMenuChoice | null>;
  };
  /** The command registry's side of main (shared/commands-api.ts). */
  commands: CommandsApi;
  /** Find in Project, change marks, the preview's view per project (shared/project-tools-api.ts). */
  projectTools: ProjectToolsApi;
  /** Editing assistance: bibliographies, images, the spell checker's menu (shared/assist-api.ts). */
  assist: AssistApi;
  /** Edit → Rename Label or Citation Key…: bibliographies outside the project (shared/rename-api.ts). */
  rename: RenameApi;
  /** Add Entry from DOI or arXiv…: the lookup, made by main (shared/bib-fetch-api.ts). */
  bibFetch: BibFetchApi;
  /** The platform's spell checker, asked in the window (shared/assist-api.ts). */
  spelling: SpellingApi;
  /** Extract Cited References…: the new .bib read, saved and written in main (shared/bib-tools-api.ts). */
  bibTools: BibToolsApi;
  /** The AI side bar's model (shared/ai-api.ts; main/ai/service.ts). */
  ai: AiApi;
  /** Snippet files and the Scripts menu (shared/scripts-api.ts). */
  scripts: ScriptsApi;
  /** Package documentation (shared/docs-api.ts): main shows it in a window of its own. */
  assistant: {
    /** The answer to an `assistant-request` event. */
    answer(nonce: string, answer: AssistantAnswer): void;
    /** The indicator's Disconnect: every assistant connected to this window is let go, and the project's Allow forgotten. */
    disconnect(): void;
  };
  picture: {
    /** Edit Picture: a picture window for the editor's link (docs/22 §3.1), or the open one brought forward. */
    open(request: PictureOpenRequest): Promise<PictureOpened>;
    /** The answer to a `picture-apply`, `picture-figure` or `picture-read-data` event. */
    applied(nonce: string, result: PictureApplyResult | PictureDataRead): void;
    /** The picture window of the editor's link `link` brought forward (a click on its gutter mark). */
    focus(link: number): void;
  };
  table: {
    /** Edit Table: a table window for the editor's link (docs/25 §5), or the open one brought forward. */
    open(request: TableOpenRequest): Promise<TableOpened>;
    /** The answer to a `table-apply` event. */
    applied(nonce: string, result: TableApplyResult): void;
    /** The table window of the editor's link `link` brought forward (a click on its gutter mark). */
    focus(link: number): void;
  };
  docs: {
    /** Show a package's documentation (or why there is none) in a documentation window. */
    open(name: string): Promise<DocsOpened>;
  };
  /** Files of the TeX installation for read-only tabs (shared/tex-files-api.ts; main/tex-files.ts). */
  texFiles: TexFilesApi;
  updates: {
    /**
     * The update notices' buttons, for a version main offered (`update-available`) or is
     * downloading (`update-download`): download and open its disk image (`get`), open its release
     * page in the browser (`page`), offer it no more (`skip`), stop its download (`cancel`), show
     * the downloaded image in the Finder (`reveal`). False for any other version.
     */
    answer(version: string, choice: UpdateChoice): Promise<boolean>;
  };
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
  projectListing: 'project:listing',
  projectFileMenu: 'project:file-menu',
  editorMenu: 'editor:menu',
  panelMenu: 'window:panel-menu',
  windowChangeWidth: 'window:change-width',
  previewMenu: 'preview:menu',
  projectRename: 'project:rename',
  projectReveal: 'project:reveal',
  projectTrash: 'project:trash',
  projectNewFolder: 'project:new-folder',
  projectNewFile: 'project:new-file',
  projectRequestTrust: 'project:request-trust',
  projectOutsideOptions: 'project:outside-options',
  projectAllowOutside: 'project:allow-outside',
  projectOutsideList: 'project:outside-list',
  projectInstallMiktex: 'project:install-miktex',
  projectRemoveOutside: 'project:remove-outside',
  projectSetWrapMode: 'project:set-wrap-mode',
  projectShowDocument: 'project:show-document',
  projectEngineNeeds: 'project:engine-needs',
  projectRunEngine: 'project:run-engine',
  projectExportDialog: 'project:export-dialog',
  shellOpenExternal: 'shell:open-external',
  shellReveal: 'shell:reveal',
  fsRead: 'fs:read',
  fsReadBytes: 'fs:read-bytes',
  fsWrite: 'fs:write',
  fsSaveAs: 'fs:save-as',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  updatesAnswer: 'updates:answer',
} as const;

/** `ipcRenderer.send` channels (no reply). */
export const SEND = {
  coreConnect: 'core:connect',
  coreDisconnect: 'core:disconnect',
  coreShow: 'core:show',
  windowSetDirty: 'window:set-dirty',
  windowCloseAfterSave: 'window:close-after-save',
  windowClose: 'window:close',
  windowOpenHelp: 'window:open-help',
  windowTextSize: 'window:text-size',
} as const;

/** main → renderer. */
export const EVENT = {
  app: 'app:event',
  corePort: 'core:port',
} as const;

/** The origin the renderer is served from (a privileged custom scheme, not file://). */
export const APP_SCHEME = 'texforge';
export const APP_ORIGIN = 'texforge://app';
