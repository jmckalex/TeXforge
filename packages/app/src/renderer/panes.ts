/**
 * The two panes of the window (docs/11 §5) behind small interfaces, so that the real editor
 * (`@texforge/editor`, CodeMirror 6, M8b) and the real viewer (`@texforge/preview`, M7) replace
 * the placeholders by changing `panes-config.ts` and nothing else in the shell.
 *
 * The shell owns the session's life (open, reopen after a core restart, the port), the side bar,
 * the status bar and saving. It passes every `SessionMessage` to both panes; each takes what it
 * needs. Epochs the panes see only ever increase, across restarts of the core too (the shell
 * renumbers them; see session-link.ts), so a pane needs no notion of a restart.
 *
 * These interfaces are written so that `@texforge/editor` and `@texforge/preview` can satisfy
 * them structurally, without importing `@texforge/app` (they depend on `protocol` only).
 */

import type { Definition, Diagnostic, FileId, FilesChanged, Request, SessionMessage, Version, View } from '@texforge/protocol';
import type { PagesShown, PeekAnswer, PeekRequest, ProgressView, SourcePoint } from '@texforge/preview/pane';
import type { Found, PageText } from '@texforge/editor';
import type { EditorMenuTarget, FileRead, FileStamp, WrapChoice, WrapMode } from '../shared/api.ts';
import type { PreviewPlace, TabView } from '../shared/project-tools-api.ts';
import type { TextFormat } from '../shared/text-format.ts';
import type { BibOutlineRow } from './bib-outline-order.ts';
import type { QuickFix } from '@texforge/editor/fixes';

// ---------------------------------------------------------------- editor

export interface EditorHost {
  /**
   * Send to the session. `files`: offsets and text are bytes of the file *as it will be on
   * disk*, i.e. in the buffer's `TextFormat` (encoding, line ending; offsets count a BOM), which
   * is what the engine reads (see edits.ts). Dropped while the core restarts; the shell then
   * re-sends every buffer whole, so nothing is lost.
   *
   * A file whose text does not survive decoding (`FileRead.roundTrips` false: mixed line
   * endings) must be sent whole, with a new version, when it is opened: the session read the
   * disk bytes, and the buffer will save different ones.
   *
   * `view`: the editor fills `cursor`; the shell merges it with the preview's `pages` and
   * `follow` and sends the whole View.
   */
  send(message: FilesChanged | View): void;
  /** A buffer was opened, shown, changed or saved: the shell updates its title, status bar and dirty flag. */
  changed(): void;
  /** The cursor rests at this 1-based line of this file (the outline follows it). */
  cursor?(file: FileId, line: number): void;
  /** The cursor moved with no edit (a click, a key, Go to Line, a reveal), at once: the preview follows it (shell.ts #followCursor). */
  moved?(file: FileId, line: number): void;
  /** The user closed a file's tab (its close button, a middle click, Delete): save it if need be, then `close` it. */
  closeTab?(file: FileId): void;
  /** A notice in the window's strip (editing assistance: a pasted image saved, why Tidy Table left a table alone). */
  notice?(n: { id: string; tone: 'info' | 'warning' | 'error'; text: string; detail?: string; actions?: Array<{ label: string; run(): void; testId?: string }>; timeoutMs?: number }): void;
  /** Diagnostics `held` while an insertion's fields were filled in are to be shown now (its fields ended with one unfilled). */
  heldChanged?(): void;
  /**
   * A hover preview of a `\ref` or a `\cite` (editor ref-preview.ts): its target cut from the
   * preview's page (the shell asks the preview, and if need be the session where the label is).
   */
  referencePreview?(request: ReferencePreviewRequest): Promise<ReferencePreviewAnswer>;
  /** What a command means after the preamble, for the editor's hover over it (the session's `definition` request); null if not defined or not known. */
  definition?(name: string): Promise<Definition | null>;
  /** The fixes to offer in a diagnostic's error mark: buttons in its tooltip (renderer/quick-fixes.ts). */
  fixes?(d: Diagnostic): ReadonlyArray<{ name: string; run(): void }>;
  /**
   * Add `\usepackage{pkg}` to the document's main file, open or not, as an edit of that file: a
   * table pasted into another file needs booktabs (editor assist/paste-table.ts). What was done.
   */
  addPackage?(pkg: string): Promise<PackageAdded>;
  /** The problems an open `.bib` file's checks found (editor bib/watch.ts), all of them each time: the Problems list shows them. */
  bibProblems?(file: FileId, items: Diagnostic[]): void;
  /** ChkTeX's warnings on a TeX file (editor lint/watch.ts), all of them each time: Problems lists them in a group of their own. */
  lintProblems?(file: FileId, items: Diagnostic[]): void;
  /** Open a project file at a 1-based line (a "cited here" mark's place in a `.bib` file). */
  openAt?(file: FileId, line: number): void;
  /**
   * A right click in the editor on a package or class name, a label or a citation key, or in a
   * TikZ picture (editor context-menu.ts): main's menu (main/editor-menu.ts), then what was
   * chosen. `place` puts the cursor on the clicked key (or in the picture) first; false if the
   * text changed meanwhile.
   */
  contextMenu?(target: EditorMenuTarget & { from: number; to: number }, place: () => boolean): void;
  /** A click on an open picture's gutter mark (editor picture-link.ts): its window brought forward. */
  pictureMark?(id: number): void;
  /** A click on an open table's gutter mark (editor table-link.ts): its window brought forward. */
  tableMark?(id: number): void;
  /**
   * Open a file of the TeX installation in a read-only tab, at a 1-based line: a file name as
   * kpsewhich takes it (`amsmath.sty`) or its path in its tree (shell.ts `openInstallationFile`).
   */
  openInstallationFile?(what: string, line?: number): void;
}

/** What `EditorHost.addPackage` did: added the line (and where), found it loaded, or why not. */
export type PackageAdded = { added: string; file: FileId } | { loaded: true } | { error: string };

/** The editor's question for a hover preview (as `@texforge/editor`'s, written out here). */
export interface ReferencePreviewRequest {
  kind: 'ref' | 'cite';
  key: string;
  /** Destination names to try, in order (a label's hyperref anchor, `cite.<key>`). */
  names: string[];
  citeKey?: string;
  /** The label's source: its block's lines, its own line, of `version`; its byte offset in what the session has. */
  source?: { file: FileId; from: number; to: number; line: number; version?: number; offset: number };
  /** An environment's or a heading's name, or a destination's kind. */
  what: string;
  zoom: number;
  maxWidth: number;
  maxHeight: number;
}

export type ReferencePreviewAnswer =
  | { ok: true; image: HTMLElement; width: number; height: number; page: number; pageLabel: string; cut: boolean; go(): void }
  | { ok: false; reason: 'no-pages' | 'not-found' };

export type EditorCommand = 'find' | 'rewrap-paragraph' | 'rewrap-file';

export interface BufferState {
  file: FileId;
  /** Editor text, '\n' line ends. */
  text: string;
  /** The version last sent to the session (0: as read from disk). */
  version: Version;
  format: TextFormat;
  /** The disk stamp the buffer was read or last saved with; null for a file not yet on disk. */
  stamp: FileStamp | null;
  /** The text differs from what was last read or saved. */
  dirty: boolean;
}

export interface EditorPane {
  /** Build the editor inside `element`. Called once, before anything else. */
  mount(element: HTMLElement): void;
  /** Open a file read from disk (or switch to it if it is already open); `show: false`, open its tab without showing it. */
  open(file: FileRead, show?: boolean): void;
  /** Switch to an open buffer. False if it is not open. */
  show(file: FileId): boolean;
  /** The buffer on screen. */
  readonly active: FileId | null;
  /** The open files, in the order of their tabs. */
  tabs(): FileId[];
  /** Show the tab `step` places along from the active one, wrapping round. False with fewer than two tabs. */
  cycle(step: number): boolean;
  /**
   * Close a file's tab (unsaved changes are lost: save first). The session is told nothing; the
   * neighbouring tab is shown, or with none left the empty state.
   */
  close(file: FileId): boolean;
  /**
   * The file was renamed on disk: its buffer (text, unsaved changes, undo history, place among
   * the tabs) goes on under the new name. The session is told the old name is gone and given the
   * text under the new one. False if `from` is not open or `to` is.
   */
  rename(from: FileId, to: FileId): boolean;
  /** The version the session has of a file (open or not) as far as the pane knows; 0: none sent. */
  baseVersion(file: FileId): number;
  /** The session has `version` of a file that is not open: a later open continues from there. */
  setBaseVersion(file: FileId, version: number): void;
  buffers(): BufferState[];
  /** `text` (which may be older than the buffer) is now on disk with `stamp`. */
  markSaved(file: FileId, text: string, stamp: FileStamp): void;
  /** Every session message (diagnostics, structure, …). Inverse-search replies are the shell's: it calls `reveal`. */
  receive(message: SessionMessage): void;
  /**
   * Show a source position (outline, problems list, inverse search). 1-based line, of `version`
   * of the file if given (mapped through the edits since). The shell opens the file first if it
   * is not open.
   */
  reveal(file: FileId, line: number, column?: number, version?: Version): void;
  focus(): void;
  /**
   * Select in an open file the source of what a drag over the pages highlighted (editor
   * from-page.ts). `kind`: the words, the part of them the source holds in the pages' order, whole
   * lines when they were not found, or only the lines where the drag began when all of them reach
   * far beyond the highlight. `cutsNote`: one end is inside a footnote and the other is not.
   * `moved`: the text has changed since the page was typeset, and this is not where the words on
   * the page are now. Null: the drag began on text that has no place of its own in this file, and
   * nothing is selected.
   */
  selectFromPage?(file: FileId, page: PageText): { kind: Found['kind']; cutsNote: boolean; moved: boolean } | null;
  dispose(): void;

  /**
   * The file changed on disk and the buffer follows it: one undoable change, sent to the session
   * as an edit; the buffer is clean afterwards with the disk's stamp.
   */
  reload(file: FileRead): void;
  /** The user keeps the buffer although the disk changed: adopt the disk's stamp, send the session the whole text. */
  keep(file: FileId, stamp: FileStamp): void;
  /** The text last read or saved, or null if the file is not open. */
  savedText(file: FileId): string | null;
  /** Carry a line between versions of a file, through the editor's change history (docs/03 §3). */
  mapLine(file: FileId, line: number, from: Version | undefined, to: Version | undefined): number;
  /** The line now of line `line` of `version`. */
  lineNow(file: FileId, line: number, version: Version | undefined): number;
  /**
   * Whether a diagnostic is not to be shown now: the session reported it for text an insertion
   * was being filled in, on that insertion's lines (editor field-hold.ts). The window leaves it
   * out of everything it shows (markers, Problems, the error count) and keeps it in its list.
   */
  held(d: Diagnostic): boolean;
  /** The cursor: its file, byte offset in what the session has, and line now. */
  cursorPosition(): { file: FileId; offset: number; line: number } | null;
  /** Each open file's cursor, selection and the line at the top of its view, in tab order (session-view.ts). */
  places?(): TabView[];
  /** Put back a file's cursor, selection and top line from an earlier session, brought inside its text; nothing follows the move. */
  setPlace?(file: FileId, place: Omit<TabView, 'file'>): boolean;
  command(name: EditorCommand): boolean;
  /**
   * The entries of the `.bib` file on screen, for the Outline (bib-outline.ts), in file order;
   * null when the file on screen is not a `.bib`.
   */
  bibOutline?(): { file: FileId; rows: BibOutlineRow[] } | null;
  // settings that apply at once (docs/11 §4)
  setFontSize(px: number): void;
  setFontFamily(family: string): void;
  setKeymap(name: 'default' | 'emacs' | 'vim'): void;
  /** The user's wrapping settings (`editor.wrap`), and the first-wrap question's outcome (`editor.wrapChoice`; absent: not asked). */
  setUserWrap(wrap: { mode: WrapMode; column: number; keepBreaks?: boolean; braceIndent?: boolean; itemIndent?: 'nested' | 'hanging' }, choice?: WrapChoice): void;
  /** Hover previews of references (`editor.referencePreviews`). */
  setReferencePreviews(on: boolean): void;
  /** Tab re-indents the line as AUCTeX's does (`editor.tabReindents`), or indents by a unit. */
  setTabReindents(on: boolean): void;
  /** Wrap to Window Width and Scale Text to Editor Width; where hard wrap breaks the file on screen; and how far the editor is from the fill column (pane.ts). */
  setWrapToWindow?(on: boolean): void;
  setScaleText?(on: boolean): void;
  hardWrapShown?(): { mode: WrapMode; column: number } | null;
  fit?(): { delta: number; column: number; soft: boolean } | null;
  /** The checks of `.bib` files (`bib.checks`) and their hints (`bib.hints`). */
  setBibChecks?(on: boolean, hints: boolean): void;
  /** The lint (`lint.chktex`), and what else decides its warnings (`lint.warnings`: a change checks again). */
  setLint?(on: boolean, key?: string): void;
  /** The document the window typesets: file names are completed from its folder. */
  setDocument?(main: FileId | null): void;
  /** The language of the TeX files: ConTeXt's for a document typeset with ConTeXt, else LaTeX's. */
  setTexLanguage?(language: 'latex' | 'context'): void;
  /** The fixes of a `.bib` file's problem listed in Problems, against the text now (editor bib/watch.ts); empty when it is gone. */
  bibFixes?(d: Diagnostic): QuickFix[];
  /** The fix of a ChkTeX warning listed in Problems, against the text now (editor lint/watch.ts); empty when it has none. */
  lintFixes?(d: Diagnostic): QuickFix[];
  /**
   * Open a file of the TeX installation, as main read it, in a read-only tab and show it, at a
   * 1-based line (docs/11 §5h). It is none of the buffers: not `active`, not in `tabs()` or
   * `buffers()`, never sent, saved, linted or typeset. `key` is its real path.
   */
  openReadOnly?(file: { key: string; name: string; shown: string; text: string }, line?: number): boolean;
  /** The read-only tab on screen (then `active` is null), or null. */
  readOnlyShown?(): { key: string; name: string; shown: string } | null;
  /** The read-only tabs' keys, in tab order (`close` closes one). */
  readOnlyTabs?(): string[];
  /** Change an open file for the AI side bar, as one undo step (pane.ts `applyEdit`; `fills`: the held place the changes fill): the first and last line of the new texts, or null if nothing was changed. */
  applyEdit?(file: FileId, changes: ReadonlyArray<{ from: number; to: number; insert: string; expect: string; ahead?: true }>, fills?: string): { fromLine: number; toLine: number; version?: number } | null;
  /** Remember the selection of the file on screen under `name`; later edits carry it along. */
  holdPlace?(name: string): { file: FileId; from: number; to: number } | null;
  /** Hold from..to of an open file under `name` until `dropPlaces`: what a waiting suggestion is about. */
  holdStretch?(name: string, file: FileId, from: number, to: number): void;
  dropPlaces?(names: readonly string[]): void;
  /** Where a held place is now, what was selected there, who changed that since, and what insert_at_cursor has put in front of it; null if its file was closed. */
  heldPlace?(name: string): { file: FileId; from: number; to: number; selected: string; changedBy?: 'own' | 'user'; filled?: { from: number; to: number } } | null;
  /** What keeps the AI side bar from changing a file now: an input method composing in it, or a group of steps open. */
  busyWith?(file: FileId): 'composing' | 'command' | null;
  /** Undo or redo in the file on screen, as with the keyboard in the editor. */
  undoOrRedo?(step: 'undo' | 'redo'): boolean;
  /** A read-only tab's text (for File → Save As…'s copy), or null if no tab has `key`. */
  readOnlyText?(key: string): string | null;
}

export type EditorPaneFactory = (host: EditorHost) => EditorPane;

// ---------------------------------------------------------------- preview

export interface PreviewHost {
  /**
   * Send to the session: forward and inverse search, resources, and `view` with the visible
   * `pages` and `follow` (the shell adds the editor's cursor).
   */
  send(message: View | Request): void;
  /** Put the editor at a source position (done when the file is open and the cursor there). */
  reveal(file: FileId, line: number, column?: number): void | Promise<void>;
  /**
   * Select in the editor the source of what a drag over the pages highlighted (preview
   * drag-select.ts). False: the text where it began has no place of its own in the project's files.
   */
  select?(page: PageText): Promise<boolean>;
  /** Open a link in the system browser; main asks the user first (http, https, mailto only). */
  openExternal?(url: string): void;
  /** Carry a source line between file versions (scroll anchoring on stale pages). */
  mapLine?(file: FileId, line: number, from: Version | undefined, to: Version | undefined): number;
  /** Whether a page is on screen yet, each time that changes (preview-progress.ts). */
  pagesShown?(state: PagesShown): void;
  /** A right click on a page (preview controller `placeUnder`): true if a menu is shown for it (Edit Picture). */
  contextMenu?(point: SourcePoint): boolean;
}

export type PreviewCommand = 'zoom-in' | 'zoom-out' | 'zoom-actual' | 'zoom-fit-width' | 'zoom-fit-page' | 'find' | 'toggle-follow' | 'go-back' | 'go-forward';

export interface PreviewPane {
  /** Build the viewer inside `element`. Called once, before anything else. */
  mount(element: HTMLElement): void;
  /** Every session message: pages, resources, invalidations, sync, status, replies. */
  receive(message: SessionMessage): void;
  focus(): void;
  dispose(): void;
  command(name: PreviewCommand): boolean;
  /** The preview follows the cursor. */
  readonly follow: boolean;
  goToPage(index: number): void;
  /** Find `text` on a page and ask the session for its source; false if it is not there. */
  locate(index: number, text: string): Promise<boolean>;
  /** Whether a double click on a page goes to its source, as ⌘-click does (a graphics file's drawing). */
  setDoubleClickToSource?(on: boolean): void;
  /** The top of each heading on its page (display points), found by its text; null where not found. */
  headingTops(entries: ReadonlyArray<{ page: number; titles: readonly string[] }>): Promise<Array<number | null>>;
  /** The top of a forward-search hit in display points. */
  hitTop(page: number, rect: readonly [number, number, number, number]): number | null;
  /** What the pane shows while it has no page (preview-progress.ts): a spinner and words, a failure, a quiet line, or nothing. */
  progress?(view: ProgressView | null): void;
  /** A picture of a reference's target cut from its page, for a hover preview in the editor (preview peek.ts). */
  peek?(request: PeekRequest): Promise<PeekAnswer>;
  /** Where the view is: the page at its top and the view's top left on it, in points (session-view.ts). */
  place?(): PreviewPlace | null;
  /** Go back to a place from an earlier session: at once if its page is there, else when it arrives, unless the user scrolls first. */
  restorePlace?(place: PreviewPlace): void;
}

export type PreviewPaneFactory = (host: PreviewHost) => PreviewPane;
