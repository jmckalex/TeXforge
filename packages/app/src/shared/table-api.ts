/**
 * The table windows (docs/25 §5; main/table-window.ts, src/table/): one table of a paper, typeset in
 * the paper by a table session of its own (core table/), edited as a spreadsheet over the typeset
 * table, as a grid of its source, or as text.
 *
 * What crosses which boundary:
 * - A project window asks main to open a window for a table its editor has linked (Edit → Table →
 *   Edit Table, or the editor's right click in a table), naming the link, the file, its own
 *   session's slot and the range, with the paper's preamble to read (its packages, its colours);
 *   main checks it and opens the window, or brings the table's window forward.
 * - A table window asks main for its port to the table session (main makes it and tells the core
 *   which session is the parent and which file it may open), and sends Apply: its text, the base
 *   its edits were made against and the packages its edits need (names from a fixed list); main
 *   hands them to the project window, whose editor makes the change; the answer comes back by nonce.
 * - Import asks main to show an open dialog: main reads the file chosen (at most
 *   `TABLE_IMPORT_MAX` bytes) and hands its name and bytes to the window, which reads them with
 *   packages/tables io/ (bounded readers). Export sends a kind and the text: main shows a save
 *   dialog and writes the text where the user chose. The window names no path either way.
 * - The table window talks to its session directly over the port (protocol table.ts).
 */

import type { FileId } from '@texforge/protocol';

import type { TableCommand, TableMenuState } from './table-menu-api.ts';

export const TABLE_PAGE = 'table.html';

/** The longest text of a table that crosses to main, in UTF-8 bytes (core's `TABLE_TEXT_MAX`). */
export const TABLE_TEXT_MAX = 1 << 20;
/** The largest file Import reads. */
export const TABLE_IMPORT_MAX = 16 << 20;

/** From a project window. */
export const TABLE_INVOKE = {
  /** (TableOpenRequest) → TableOpened */
  open: 'table:open',
} as const;
export const TABLE_SEND = {
  /** (nonce, TableApplyResult): the answer to a `table-apply` event */
  applied: 'table:applied',
  /** (link) bring the table window of the editor's link forward (its gutter mark clicked) */
  focus: 'table:focus',
} as const;

/** From a table window. */
export const TABLE_WINDOW_INVOKE = {
  /** () → TableWindowState */
  state: 'table-window:state',
  /** () → a port to the table session arrives (the page listens for it first) */
  ready: 'table-window:ready',
  /** (text, base, packages) → TableApplyResult */
  apply: 'table-window:apply',
  /** (kind: TableImportKind) → TableImported | null (cancelled) */
  importFile: 'table-window:import',
  /** (kind: TableExportKind, text) → TableApplyResult */
  exportFile: 'table-window:export',
} as const;
export const TABLE_WINDOW_SEND = {
  /** (boolean) the window has edits not applied (Close asks) */
  pending: 'table-window:pending',
  /** () close, the question answered (or nothing to ask) */
  close: 'table-window:close',
  /** (TableMenuState) what the window's own menu shows */
  menu: 'table-window:menu',
  /** (TableView) the view shown, for the next window */
  view: 'table-window:view',
  /** (key, to) the table's label and its uses renamed through the project window's Rename (its dialog asks) */
  renameLabel: 'table-window:rename-label',
} as const;

/** Main → a table window. */
export const TABLE_WINDOW_EVENT = {
  /** () Close was answered with Apply: apply, then close */
  applyAndClose: 'table-window:apply-and-close',
  /** (command: TableCommand, byKey: boolean) an item of the window's own menu, chosen or by its key */
  command: 'table-window:command',
} as const;

/** The views of a table window: the typeset table with the cells over it, a grid of the cells' source, the source as text. */
export type TableView = 'typeset' | 'grid' | 'source';
export const TABLE_VIEWS: readonly TableView[] = ['typeset', 'grid', 'source'];
export const isTableView = (x: unknown): x is TableView => typeof x === 'string' && (TABLE_VIEWS as readonly string[]).includes(x);

/**
 * The table window's keys, its own menu's (main/table-menu.ts): ⌘S, ⌘Return, ⌘W (main's), ⌘Z, ⇧⌘Z,
 * ⌘=, ⌘−, ⌘0, ⌘D (Fill Down), ⌘R (Fill Right), ⌘F (Find), ⌥⌘F (Find and Replace), ⌘1 ⌘2 ⌘3 (the
 * views). Main reads them before the page, wherever the focus is in the window; the page leaves
 * Undo, Redo and Find to the source pane when it has the focus.
 */
export type TableKey = 'apply' | 'apply-close' | 'undo' | 'redo' | 'zoom-in' | 'zoom-out' | 'zoom-fit' | 'fill-down' | 'fill-right' | 'find' | 'replace' | 'view-typeset' | 'view-grid' | 'view-source';

export const TABLE_KEYS: readonly TableKey[] = ['apply', 'apply-close', 'undo', 'redo', 'zoom-in', 'zoom-out', 'zoom-fit', 'fill-down', 'fill-right', 'find', 'replace', 'view-typeset', 'view-grid', 'view-source'];

/** A key in a table window that is the window's, not the menu's (Ctrl in place of ⌘ off the Mac). */
export function tableKey(i: { type: string; key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean; code?: string }, mac: boolean): TableKey | 'close' | null {
  if (i.type !== 'keyDown' || !(mac ? i.meta && !i.control : i.control && !i.meta)) return null;
  const k = i.key.toLowerCase();
  if (i.alt) return (k === 'f' || i.code === 'KeyF') && !i.shift ? 'replace' : null;
  if (k === 's' && !i.shift) return 'apply';
  if (k === 'enter') return 'apply-close';
  if (k === 'w' && !i.shift) return 'close';
  if (k === 'z') return i.shift ? 'redo' : 'undo';
  if (k === 'y' && !mac && !i.shift) return 'redo';
  if (k === '=' || k === '+') return 'zoom-in';
  if (k === '-' && !i.shift) return 'zoom-out';
  if (k === '0' && !i.shift) return 'zoom-fit';
  if (k === 'd' && !i.shift) return 'fill-down';
  if (k === 'r' && !i.shift) return 'fill-right';
  if (k === 'f' && !i.shift) return 'find';
  if (k === '1' && !i.shift) return 'view-typeset';
  if (k === '2' && !i.shift) return 'view-grid';
  if (k === '3' && !i.shift) return 'view-source';
  return null;
}

/** A project window's request for a table window (its editor's `tableAtCursor`). */
export interface TableOpenRequest {
  /** The editor's link. */
  link: number;
  file: FileId;
  /** The project window's session the table's paper is typeset in. */
  slot: number;
  /** The version of `file` that session has, and the range there, in bytes. */
  version: number;
  from: number;
  to: number;
  /** The range's text, shown while the session starts. */
  text: string;
  line: number;
  label: string | null;
  /** The paper's preamble, to read (its packages, its colours): the main file up to `\begin{document}`. */
  preamble: string;
}

export type TableOpened = 'opened' | 'shown' | 'refused';

/** What a table window is told about its table. */
export interface TableWindowState {
  file: FileId;
  line: number;
  label: string | null;
  text: string;
  version: number;
  from: number;
  to: number;
  mac: boolean;
  preamble: string;
  /** The view the last table window showed (this run of the app). */
  view: TableView;
}

export type TableApplyResult = { ok: true } | { ok: false; reason: string };

/** Packages an Apply may add (packages/tables' edits ask for these; core table/ `TABLE_PACKAGES`, the same names). */
export const TABLE_APPLY_PACKAGES: readonly string[] = [
  'booktabs', 'multirow', 'array', 'colortbl', 'xcolor', 'makecell', 'hhline', 'longtable', 'tabularx', 'tabulary', 'siunitx', 'dcolumn',
  'threeparttable', 'rotating', 'pdflscape', 'diagbox', 'graphicx', 'adjustbox', 'tabularray', 'caption', 'float', 'ltablex', 'xltabular', 'bigstrut',
  // stage 7: amsmath (\text in an array's cells), lscape, and tabularray's booktabs library (`\UseTblrLibrary{booktabs}`)
  'amsmath', 'lscape', 'tblr-booktabs',
];

/** A list of packages that may cross: names from `TABLE_APPLY_PACKAGES`, each once; none when absent. */
export function checkPackages(x: unknown): string[] | null {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x) || x.length > TABLE_APPLY_PACKAGES.length || !x.every((p) => typeof p === 'string' && TABLE_APPLY_PACKAGES.includes(p))) return null;
  return [...new Set(x as string[])];
}

/** What Import reads: delimited text, a workbook, a Markdown table, an HTML table. */
export type TableImportKind = 'delimited' | 'xlsx' | 'markdown' | 'html';
export const TABLE_IMPORT_KINDS: readonly TableImportKind[] = ['delimited', 'xlsx', 'markdown', 'html'];
/** The file chosen for Import, as main read it. */
export interface TableImported {
  /** Its name, without the folders. */
  name: string;
  bytes: Uint8Array;
}

/** What Export writes. */
export type TableExportKind = 'csv' | 'tsv' | 'markdown';
export const TABLE_EXPORT_KINDS: readonly TableExportKind[] = ['csv', 'tsv', 'markdown'];
/** The most Export writes (UTF-16 units). */
export const TABLE_EXPORT_MAX = 16 << 20;

/** `window.table` in a table window (preload/table-preload.ts). */
export interface TableWindowApi {
  state(): Promise<TableWindowState>;
  ready(): Promise<void>;
  apply(text: string, base: string, packages: string[]): Promise<TableApplyResult>;
  importFile(kind: TableImportKind): Promise<TableImported | null>;
  exportFile(kind: TableExportKind, text: string): Promise<TableApplyResult>;
  pending(pending: boolean): void;
  close(): void;
  view(view: TableView): void;
  renameLabel(key: string, to: string): void;
  onApplyAndClose(listener: () => void): void;
  menuState(state: TableMenuState): void;
  onCommand(listener: (command: TableCommand, byKey: boolean) => void): void;
}

const utf8 = new TextEncoder();
const whole = (x: unknown, min = 0): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= min;

/** The longest label key Rename Everywhere takes from a table window (UTF-16 units). */
export const TABLE_LABEL_MAX = 200;

/** A label key as a table window may send it for Rename Everywhere: a string of 1–200 units without blanks, braces, backslashes, #, %, commas or ~ (packages/tables `labelKeyProblem`). */
export function isLabelKey(x: unknown): x is string {
  return typeof x === 'string' && x.length > 0 && x.length <= TABLE_LABEL_MAX && !/[\s{}\\#%,~]/.test(x) && !/[\u0000-\u001f\u007f]/.test(x);
}

/** A project path as the session protocol has them. */
export function isProjectPath(x: unknown): x is FileId {
  if (typeof x !== 'string' || x.length === 0 || x.length > 4096 || x.startsWith('/') || x.includes('\\') || x.includes('\0')) return false;
  return x.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** A table's text that may cross: a string of at most `TABLE_TEXT_MAX` UTF-8 bytes, no NUL. */
export function isTableText(x: unknown): x is string {
  if (typeof x !== 'string' || x.includes('\0')) return false;
  return x.length <= TABLE_TEXT_MAX / 3 || (x.length <= TABLE_TEXT_MAX && utf8.encode(x).length <= TABLE_TEXT_MAX);
}

/** A project window's request, checked field by field; null when it does not pass. */
export function checkTableOpenRequest(x: unknown): TableOpenRequest | null {
  if (typeof x !== 'object' || x === null) return null;
  const r = x as Record<string, unknown>;
  if (!whole(r.link, 1) || !isProjectPath(r.file) || !whole(r.slot) || r.slot > 64 || !whole(r.version) || !whole(r.from) || !whole(r.to) || r.to <= r.from) return null;
  if (!isTableText(r.text) || r.text === '' || !whole(r.line, 1)) return null;
  if (r.label !== null && (typeof r.label !== 'string' || r.label.length > 200)) return null;
  if (!isTableText(r.preamble)) return null;
  return { link: r.link, file: r.file, slot: r.slot, version: r.version, from: r.from, to: r.to, text: r.text, line: r.line, label: r.label, preamble: r.preamble };
}

/** The window's title: the table's label, else its line, and its file. */
export function tableTitle(s: { file: FileId; line: number; label: string | null }): string {
  return `Table: ${s.label ?? `line ${s.line}`} — ${s.file}`;
}
