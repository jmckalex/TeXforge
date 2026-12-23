/**
 * A table window's own menu (docs/25 §5; main/table-menu.ts, src/table/menu.ts): while a table
 * window has the focus the application menu is the window's (on Windows and Linux the window has
 * its own menu bar with the same items). Main builds it from what the window says about itself
 * (`TableMenuState`: booleans only) and sends the item chosen to the window's page as a command
 * from a fixed list (`TABLE_COMMANDS`). The window's keys (`tableKey`) are the items' keys.
 */

import { TABLE_KEYS, type TableKey } from './table-api.ts';

/** The Borders presets (packages/tables borders.ts), as the menu and the toolbar name them. */
export const BORDER_PRESETS = ['bottom', 'top', 'left', 'right', 'none', 'all', 'outside', 'inside', 'inside-h', 'inside-v', 'thick-box', 'top-bottom', 'top-thick-bottom', 'double-bottom'] as const;
export type BorderPresetName = (typeof BORDER_PRESETS)[number];

/** The environments Convert To offers (packages/tables `TABLE_ENV_TARGETS`), as the menu names them: `tabular*` is `tabular-star`. */
export const CONVERT_SLUGS = ['tabular', 'tabular-star', 'tabularx', 'tabulary', 'longtable', 'xltabular', 'array', 'tblr'] as const;
export type ConvertSlug = (typeof CONVERT_SLUGS)[number];
/** The environment a slug names. */
export const envOfSlug = (s: ConvertSlug): string => (s === 'tabular-star' ? 'tabular*' : s);
/** The slug of an environment, or null when Convert To does not offer it. */
export const slugOfEnv = (e: string): ConvertSlug | null => {
  const s = e === 'tabular*' ? 'tabular-star' : e;
  return (CONVERT_SLUGS as readonly string[]).includes(s) ? (s as ConvertSlug) : null;
};

/** What a table window's menu item asks of its page. */
export type TableCommand =
  | TableKey
  | 'revert'
  | 'import-delimited'
  | 'import-xlsx'
  | 'import-markdown'
  | 'import-html'
  | 'export-csv'
  | 'export-tsv'
  | 'export-markdown'
  | 'delete'
  | 'select-all'
  | 'fill-series'
  | 'insert-row-above'
  | 'insert-row-below'
  | 'insert-column-left'
  | 'insert-column-right'
  | 'delete-rows'
  | 'delete-columns'
  | 'merge'
  | 'split'
  | 'sort'
  | 'sort-ascending'
  | 'sort-descending'
  | 'transpose'
  | 'publication'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | `border-${BorderPresetName}`
  | 'border-painter'
  | 'zoom-actual'
  | 'inspector'
  | 'bold'
  | 'italic'
  | 'smallcaps'
  | 'turn'
  | 'cell-colour'
  | 'caption'
  | 'add-note'
  | 'stripes'
  | 'repeat-head'
  | 'fit'
  | 'unfit'
  | 'landscape'
  | 'split-table'
  | 'join-tables'
  | 'layout'
  | `convert-${ConvertSlug}`;

export const TABLE_COMMANDS: readonly TableCommand[] = [
  ...TABLE_KEYS,
  'revert', 'import-delimited', 'import-xlsx', 'import-markdown', 'import-html', 'export-csv', 'export-tsv', 'export-markdown',
  'delete', 'select-all', 'fill-series',
  'insert-row-above', 'insert-row-below', 'insert-column-left', 'insert-column-right', 'delete-rows', 'delete-columns', 'merge', 'split',
  'sort', 'sort-ascending', 'sort-descending', 'transpose', 'publication', 'align-left', 'align-center', 'align-right',
  ...BORDER_PRESETS.map((p) => `border-${p}` as const), 'border-painter',
  'zoom-actual', 'inspector',
  'bold', 'italic', 'smallcaps', 'turn', 'cell-colour', 'caption', 'add-note', 'stripes', 'repeat-head',
  'fit', 'unfit', 'landscape', 'split-table', 'join-tables', 'layout', ...CONVERT_SLUGS.map((x) => `convert-${x}` as const),
];

/** Convert To's items: whether each environment is offered (the table may be converted to it; packages/tables `conversions`). */
export type ConvertState = { [K in `convert-${ConvertSlug}`]: boolean };
const CONVERT_KEYS = CONVERT_SLUGS.map((x) => `convert-${x}` as const);

/** What the window's menu shows (and Convert To's items, `ConvertState`). */
export interface TableMenuFlags {
  /** Apply (edits not applied, the table still in the paper). */
  apply: boolean;
  /** Revert (edits not applied). */
  revert: boolean;
  undo: boolean;
  redo: boolean;
  /** Cells selected (in the typeset view or the grid): Delete, Fill, Borders, alignment. */
  cells: boolean;
  /** The table's rows and columns may be inserted, deleted, moved (its structure is understood). */
  structure: boolean;
  /** Merge Cells (a range of two or more cells), Split Cell (a merged cell). */
  merge: boolean;
  split: boolean;
  /** The border painter is on: checked. */
  painter: boolean;
  /** The view shown: checked. */
  typeset: boolean;
  grid: boolean;
  source: boolean;
  /** The Inspector shown: checked. */
  inspector: boolean;
  /** The active cell's look (Format → Bold, Italic, Small Capitals, Turn Text Upward): checked. */
  bold: boolean;
  italic: boolean;
  smallcaps: boolean;
  turned: boolean;
  /** The table is in a float (Caption…), may have notes (Add Note…: tabular, tabular*, tabularx), is a longtable (Repeat Header on Each Page). */
  float: boolean;
  notes: boolean;
  long: boolean;
  /** Stripes (`\rowcolors`) and a longtable's repeated head are there: checked. */
  stripes: boolean;
  head: boolean;
  /** Stage 7: the table is fitted to the line (Unfit), in landscape (checked), a split left two tables (Join Tables). */
  fitted: boolean;
  landscape: boolean;
  two: boolean;
}

export type TableMenuState = TableMenuFlags & ConvertState;

export const TABLE_MENU_KEYS: ReadonlyArray<keyof TableMenuState> = [
  'apply', 'revert', 'undo', 'redo', 'cells', 'structure', 'merge', 'split', 'painter', 'typeset', 'grid', 'source', 'inspector', 'bold', 'italic', 'smallcaps', 'turned', 'float', 'notes', 'long', 'stripes', 'head',
  'fitted', 'landscape', 'two', ...CONVERT_KEYS,
];

/** Convert To with nothing offered. */
export const CONVERT_NONE: ConvertState = Object.fromEntries(CONVERT_KEYS.map((k) => [k, false])) as ConvertState;

export const TABLE_MENU_START: TableMenuState = {
  apply: false, revert: false, undo: false, redo: false, cells: false, structure: false, merge: false, split: false, painter: false, typeset: true, grid: false, source: false, inspector: true,
  bold: false, italic: false, smallcaps: false, turned: false, float: false, notes: false, long: false, stripes: false, head: false,
  fitted: false, landscape: false, two: false, ...CONVERT_NONE,
};

/** A menu state from a table window, checked: exactly the keys of `TableMenuState`, each a boolean; else null. */
export function checkTableMenuState(x: unknown): TableMenuState | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  if (Object.keys(r).length !== TABLE_MENU_KEYS.length || !TABLE_MENU_KEYS.every((k) => typeof r[k] === 'boolean')) return null;
  return Object.fromEntries(TABLE_MENU_KEYS.map((k) => [k, r[k] as boolean])) as unknown as TableMenuState;
}

/** Whether a value is one of the commands (the preload passes nothing else to the page). */
export const isTableCommand = (x: unknown): x is TableCommand => typeof x === 'string' && (TABLE_COMMANDS as readonly string[]).includes(x);
