/**
 * The project tools' side of `window.texforge` (handover/project-tools.md): Find in Project,
 * Replace in files not open, the HEAD copy of a file for the change marks, the preview's view
 * state remembered per project, and the window as it was left (its tabs, places and the last
 * session's pages, renderer/session-view.ts and last-pages.ts). Channels are handled in
 * main/project-tools/index.ts, which checks every argument; nothing here lets the page run a
 * program or write outside the project.
 */

import type { BuildSettings, DocumentEngine as EngineName, FileId, SessionMessage } from '@texforge/protocol';

import type { ReplaceRequest, SearchRequest, SearchResponse } from './project-search.ts';

export const PROJECT_TOOLS_INVOKE = {
  search: 'project-tools:search',
  cancelSearch: 'project-tools:cancel-search',
  replace: 'project-tools:replace',
  undoReplace: 'project-tools:undo-replace',
  gitHead: 'project-tools:git-head',
  viewState: 'project-tools:view-state',
  setViewState: 'project-tools:set-view-state',
  readInput: 'project-tools:read-input',
  sessionView: 'project-tools:session-view',
  setSessionView: 'project-tools:set-session-view',
  lastPages: 'project-tools:last-pages',
  saveLastPages: 'project-tools:save-last-pages',
} as const;

/** The largest file `readInput` reads (a TeX input, for the word count). */
export const READ_INPUT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * A file named by `\input` or `\include`, for the word count, read under the outside rule
 * (docs/11 §3): `refused` when it is outside the project and the user's `outsideFiles: ask`
 * has no grant for it (never a question: the word count says what it did not count).
 */
export type ReadInputReply = { kind: 'text'; text: string } | { kind: 'missing' } | { kind: 'refused'; reason: 'outside' | 'not-text' | 'too-large' };

export interface FileStampLike {
  mtimeMs: number;
  size: number;
}

/** A file not open, changed on disk by main: the new bytes go to the session as its text. */
export type ReplaceReply =
  | { path: string; ok: true; count: number; missed: number; stamp: FileStampLike; bytes: Uint8Array }
  | { path: string; ok: false; reason: 'refused' | 'outside' | 'changed' | 'unencodable' | 'mixed-eol' | 'io' | 'nothing'; message: string };

export type UndoReplaceReply = { path: string; ok: true; stamp: FileStampLike; bytes: Uint8Array } | { path: string; ok: false; message: string };

/** Why there are no change marks for a file (none of these is an error to show). */
export type GitNoneReason = 'no-repo' | 'outside' | 'untracked' | 'unborn' | 'filtered' | 'binary' | 'symlink' | 'submodule' | 'too-large' | 'unsupported' | 'error' | 'off';

export type GitHeadReply = (
  | { kind: 'text'; blob: string; commit: string; text: string; path: string }
  | { kind: 'same'; blob: string; commit: string }
  | { kind: 'none'; reason: GitNoneReason; detail?: string }
) & {
  /** The worker thread that read it (main/project-tools/git-host.ts): never main's (thread 0). */
  thread?: number;
};

export type PreviewZoom = { mode: 'fit-width' } | { mode: 'fit-page' } | { mode: 'scale'; scale: number };
export type PreviewSpread = 'single' | 'pairs' | 'book';

/** What the preview shows, remembered per project. */
export interface ProjectViewState {
  zoom?: PreviewZoom;
  spread?: PreviewSpread;
  thumbnails?: boolean;
  /** The horizontal lock: a page wider than the pane scrolls only up and down. */
  horizontalLock?: boolean;
  /** In a spread, the first page alone on the right (odd pages on the right): kept while the spread is off. */
  firstAlone?: boolean;
}

export interface ToolsViewState {
  project: ProjectViewState;
  /** Where the preview was when the project was last left (`SessionView.preview`), put back after the zoom. */
  place?: PreviewPlace;
}

/** A place in a file's text: a 1-based line and a 0-based column (in UTF-16 units of the editor's text). */
export interface TextPlace {
  line: number;
  column: number;
}

/**
 * A tab as it was left: the cursor (`head`) and the other end of the selection (`anchor`), and
 * the line at the top of its view with how far (pixels) the view's top edge was below that
 * line's top.
 */
export interface TabView {
  file: FileId;
  anchor: TextPlace;
  head: TextPlace;
  top?: { line: number; offset: number };
}

/** Where the preview was: the page at the top of the view, and the view's top left on it in points. */
export interface PreviewPlace {
  page: number;
  x: number;
  y: number;
}

/**
 * The window as it was left, kept per project beside the preview's view (`project-view.json`)
 * and given back when the project is opened again (renderer/session-view.ts): the editor's tabs
 * in their order with their places, the one in front, the preview's place, and the file list's
 * open folders.
 */
export interface SessionView {
  tabs: TabView[];
  active: FileId | null;
  preview?: PreviewPlace;
  folders?: string[];
  /**
   * The tabs whose text has changes not saved: not used to restore, but read by the MCP server's
   * `list_tabs` (mcp/app-link.ts), which sees the files on disk only.
   */
  unsaved?: FileId[];
  /** The AI side bar's switches in this project (docs/24): APA 7th. Absent: off. */
  ai?: { style: 'apa7' };
}

/** What the last session's pages were typeset as: they are shown again only for the same (renderer/last-pages.ts). */
export interface LastPagesDocument {
  main: FileId;
  engine: EngineName;
  build: BuildSettings;
}

/**
 * The pages the project's last session settled on, kept on disk in TeXforge's own data folder
 * (main/last-pages.ts) and shown while a newly opened project is typeset from the beginning:
 * an `invalidated` with the page count, the shared objects, then the pages, at epochs from 0.
 */
export interface LastPages {
  doc: LastPagesDocument;
  messages: SessionMessage[];
}

export interface ProjectToolsApi {
  /** Find in Project: the files on disk (in a worker thread of main) and the open buffers given. */
  search(request: SearchRequest): Promise<SearchResponse>;
  /** Stop the search running, if any (its promise resolves with what it found, `ok: false`). */
  cancelSearch(): Promise<void>;
  /** Replace in a file that is not open: main reads, replaces and writes it (inside the project only). */
  replace(request: ReplaceRequest): Promise<ReplaceReply>;
  /** Put back what the last `replace` of this file changed, if the file is as that replace left it. */
  undoReplace(path: string): Promise<UndoReplaceReply>;
  /** HEAD's copy of a project file ('\n' line ends), `same` if its blob is still `known`, or why there is none. */
  gitHead(path: string, known?: string): Promise<GitHeadReply>;
  viewState(): Promise<ToolsViewState>;
  setViewState(patch: { project?: ProjectViewState }): Promise<void>;
  /**
   * A TeX input for the word count: `name` relative to the project folder (it may leave it, or
   * lead out through a link) or a full path. Read only; outside the project only as the user's
   * setting `outsideFiles` allows (by default, or under the project's grants).
   */
  readInput(name: string): Promise<ReadInputReply>;
  /** The window as it was left in this project (tabs of files gone or now outside the project left out), or null. */
  sessionView(): Promise<SessionView | null>;
  /** Keep the window as it is now, for the next time the project is opened. */
  setSessionView(root: string, view: SessionView): Promise<void>;
  /** The pages the project's last session settled on, or null (none kept, or the file is damaged). */
  lastPages(): Promise<LastPages | null>;
  /** Keep the pages the session has settled on, for the next time the project is opened. */
  saveLastPages(root: string, pages: LastPages): Promise<void>;
}
