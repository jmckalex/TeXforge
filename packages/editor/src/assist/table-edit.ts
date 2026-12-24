/**
 * The table editor in the source (docs/25 §4, §5; stage 2): the Table submenu's commands on the
 * table at the cursor, Tab and ⇧Tab between its cells, a block pasted into its cells, and Insert →
 * Table…'s new table with the packages it needs. Each is one undo step, the packages included
 * when this file is the main file; the edits themselves are packages/tables' pure functions.
 *
 * The table at the cursor is the innermost closed table environment holding it, outside a
 * definition, read with the column types and row-making commands this file defines.
 */

import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, Prec, type ChangeSet, type ChangeSpec, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import * as T from '@texforge/tables';
import { constructSpec, hasInsertFields, packagesLoaded, usepackageChange, type InsertSpec } from '../insert.ts';
import { wrapSettings } from '../wrap.ts';
import { tableEditing, tableHost } from './table-host.ts';
import { lineUpOptions } from './tidy-table.ts';

/** The user event of a table edit: no input event, so wrap and the pair filters leave it alone. */
export const TABLE_EDIT_EVENT = 'assist.table-edit';

export type Report = (text: string, tone: 'info' | 'warning') => void;

// ---------------------------------------------------------------- the table at the cursor

export interface TableHere {
  /** The table environment's offsets in the document. */
  from: number;
  to: number;
  text: string;
  env: string;
  grid: T.Grid;
  o: T.ParseOptions & T.GridOptions;
  /** The cursor's cell, or null (on a rule's line, in the spec). */
  cell: T.CellPlace | null;
}

/** The table at `pos`, or why there is none to edit. */
export function tableHere(state: EditorState, pos = state.selection.main.head): TableHere | string {
  const doc = state.doc.toString();
  const found = T.tablesIn(doc).filter((t) => t.from <= pos && pos <= t.to).pop();
  if (!found) return 'the cursor is not in a table';
  if (found.kind !== 'environment') return `its rows are written by ${found.env}`;
  if (!found.closed) return `the ${found.env} has no \\end{${found.env}}`;
  if (found.inDefinition) return `the ${found.env} is inside a definition`;
  const o = { types: T.columnTypesIn(doc), rowMakers: T.rowMakersIn(doc) };
  const text = doc.slice(found.from, found.to);
  const grid = T.gridOf(T.parseTable(text, o), o);
  return { from: found.from, to: found.to, text, env: found.env, grid, o, cell: T.cellAtOffset(grid, pos - found.from) };
}

// ---------------------------------------------------------------- packages

/** This file is the document's main file (its preamble takes the `\usepackage` lines in the same step). */
function mainHere(state: EditorState): boolean {
  const h = state.facet(tableHost)?.() ?? null;
  const main = h?.main() ?? null;
  const file = h?.file() ?? null;
  if (main !== null && file !== null) return main === file;
  return /^[ \t]*\\documentclass\b/m.test(state.doc.toString());
}

/**
 * The line a package is loaded with: xcolor with its `table` option (for `\rowcolors`); a
 * `tblr-<name>` package is tabularray's library (`\UseTblrLibrary{<name>}`, table stage 7).
 */
export const packageLine = (pkg: string): string => (pkg === 'xcolor' ? '\\usepackage[table]{xcolor}' : pkg.startsWith('tblr-') ? `\\UseTblrLibrary{${pkg.slice(5)}}` : `\\usepackage{${pkg}}`);

/** The tabularray libraries a text's preamble loads (`\UseTblrLibrary{…}`, comments skipped). */
export function tblrLibrariesLoaded(text: string): Set<string> {
  const end = text.search(/\\begin\s*\{document\}/);
  const pre = (end >= 0 ? text.slice(0, end) : text).replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');
  const out = new Set<string>();
  for (const m of pre.matchAll(/\\UseTblrLibrary\s*\{([^}]*)\}/g)) for (const p of m[1]!.split(',')) if (p.trim()) out.add(p.trim());
  return out;
}

export interface PackagePlan {
  changes: ChangeSpec[];
  /** Added to this file's preamble in the same transaction. */
  added: string[];
  /** Needed and not added here (another file is the main file, or it is not known). */
  missing: string[];
  /** Said to the author: xcolor loaded without its `table` option, say. */
  notes: string[];
}

/** The `\usepackage` lines the packages need in this file, inserted before `before` only. */
export function packagePlan(state: EditorState, packages: readonly string[], before = state.doc.length): PackagePlan {
  const text = state.doc.toString();
  const loaded = packagesLoaded(text);
  for (const lib of tblrLibrariesLoaded(text)) loaded.add(`tblr-${lib}`);
  const out: PackagePlan = { changes: [], added: [], missing: [], notes: [] };
  const here = mainHere(state);
  // tabularray's libraries after the packages (after tabularray itself)
  for (const pkg of [...packages].sort((a, b) => Number(a.startsWith('tblr-')) - Number(b.startsWith('tblr-')))) {
    if (loaded.has(pkg)) {
      if (pkg === 'xcolor' && !/\\usepackage\s*\[[^\]]*\btable\b[^\]]*\]\s*\{xcolor\}/.test(text) && !loaded.has('colortbl')) {
        out.notes.push('\\rowcolors needs xcolor’s table option: \\usepackage[table]{xcolor}.');
      }
      continue;
    }
    const c = here ? usepackageChange(text, pkg) : null;
    if (c && c.from <= before) {
      out.changes.push({ from: c.from, insert: `\n${packageLine(pkg)}` });
      out.added.push(pkg);
    } else out.missing.push(pkg);
  }
  return out;
}

/** What to say of the packages: added (Undo takes them away too), or still needed. */
function packageWords(p: PackagePlan): string {
  const words: string[] = [];
  if (p.added.length) words.push(`Added ${p.added.map(packageLine).join(' and ')} to the preamble; Undo takes ${p.added.length > 1 ? 'them' : 'it'} away too.`);
  if (p.missing.length) words.push(`The document needs ${p.missing.map(packageLine).join(' and ')} in its preamble.`);
  return [...words, ...p.notes].join(' ');
}

/** The packages not added here: to the main file through the host, when it can (another file, another undo). */
function addElsewhere(state: EditorState, p: PackagePlan, report: Report): void {
  const h = state.facet(tableHost)?.() ?? null;
  if (!p.missing.length || !h?.addPackage || mainHere(state) || h.main() === null) return;
  void (async () => {
    const said: string[] = [];
    for (const pkg of p.missing) {
      const r = await h.addPackage!(pkg).catch((err: unknown) => ({ error: String((err as Error)?.message ?? err) }));
      if ('added' in r) said.push(`Added ${r.added} to ${r.file}.`);
      else if ('error' in r) said.push(`The document needs ${packageLine(pkg)}: ${r.error}`);
    }
    if (said.length) report(said.join(' '), 'info');
  })();
}

// ---------------------------------------------------------------- an edit as a transaction

/** Where the caret goes in a cell: at its text's start, past the separator's blank in an empty one. */
function caretIn(text: string, g: T.Grid, c: T.GridCell): number {
  const cell = c.cell;
  if (c.text.from < c.text.to || c.text !== cell.content) return c.text.from;
  const first = cell === g.rows[c.row]!.row.cells[0];
  return !first && text[cell.span.from] === ' ' && cell.span.from < cell.span.to ? cell.span.from + 1 : cell.content.from;
}

/** The offset of a cell's caret in a table's new text, or null. `rel`: the caret's place in its text, kept when it fits. */
function caretAt(text: string, o: TableHere['o'], row: number, col: number, rel?: number): number | null {
  const g = T.gridOf(T.parseTable(text, o), o);
  const r = Math.max(0, Math.min(row, g.rows.length - 1));
  const c = T.cellOver(g, r, Math.max(0, Math.min(col, g.columns - 1))) ?? g.rows[r]?.cells[0] ?? null;
  if (!c) return null;
  if (rel !== undefined && c.text.from < c.text.to) return c.text.from + Math.max(0, Math.min(rel, c.text.to - c.text.from));
  return caretIn(text, g, c);
}

/**
 * An edit followed by the caret landing in a cell of its result (row, col) as Tab lands: an empty
 * cell gets the separator's blanks, in the same replacements. The caret is an offset in the new text.
 */
function landedIn(here: TableHere, r: T.EditResult & { ok: true }, row: number, col: number): { r: T.EditResult & { ok: true }; caret: (text: string) => number | null } {
  const text = T.applyReplacements(here.text, r.replacements);
  const g = T.gridOf(T.parseTable(text, here.o), here.o);
  const rr = Math.max(0, Math.min(row, g.rows.length - 1));
  const c = T.cellOver(g, rr, Math.max(0, Math.min(col, g.columns - 1)));
  if (!c) return { r, caret: () => null };
  const land = landing(text, g, c);
  const done = T.applyReplacements(text, land.changes);
  return { r: { ...r, replacements: T.diffReplacement(here.text, done) }, caret: () => land.anchor };
}

export interface EditSpec {
  spec: TransactionSpec;
  packages: PackagePlan;
}

/** The transaction of an edit of the table: its replacements, the packages it needs, the caret (an offset in the new table text) or the selection mapped. */
export function editSpec(state: EditorState, here: TableHere, r: T.EditResult & { ok: true }, caret?: (text: string) => number | null): EditSpec {
  const pk = packagePlan(state, r.packages ?? [], here.from);
  const changes = state.changes([...pk.changes, ...r.replacements.map((x) => ({ from: here.from + x.from, to: here.from + x.to, insert: x.insert }))]);
  const start = changes.mapPos(here.from, -1);
  const at = caret?.(T.applyReplacements(here.text, r.replacements)) ?? null;
  const selection = at !== null ? EditorSelection.cursor(start + at) : state.selection.map(changes);
  return { spec: { changes, selection, userEvent: TABLE_EDIT_EVENT, annotations: isolateHistory.of('full'), scrollIntoView: true }, packages: pk };
}

// ---------------------------------------------------------------- the commands

export type TableCommand =
  | 'insert-row-above'
  | 'insert-row-below'
  | 'insert-column-left'
  | 'insert-column-right'
  | 'delete-row'
  | 'delete-column'
  | 'move-row-up'
  | 'move-row-down'
  | 'move-column-left'
  | 'move-column-right'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'align-paragraph'
  | 'merge-right'
  | 'merge-down'
  | 'split-cell'
  | 'sort-ascending'
  | 'sort-descending'
  | 'transpose'
  | 'publication';

/** The menu's words for each command, for its messages. */
export const TABLE_COMMAND_TITLES: Record<TableCommand, string> = {
  'insert-row-above': 'Insert Row Above',
  'insert-row-below': 'Insert Row Below',
  'insert-column-left': 'Insert Column Left',
  'insert-column-right': 'Insert Column Right',
  'delete-row': 'Delete Row',
  'delete-column': 'Delete Column',
  'move-row-up': 'Move Row Up',
  'move-row-down': 'Move Row Down',
  'move-column-left': 'Move Column Left',
  'move-column-right': 'Move Column Right',
  'align-left': 'Align Column Left',
  'align-center': 'Center Column',
  'align-right': 'Align Column Right',
  'align-paragraph': 'Paragraph Column',
  'merge-right': 'Merge Cell Right',
  'merge-down': 'Merge Cell Down',
  'split-cell': 'Split Cell',
  'sort-ascending': 'Sort Rows Ascending',
  'sort-descending': 'Sort Rows Descending',
  'transpose': 'Transpose',
  'publication': 'Make It Publication Quality',
};

const NEEDS_CELL = new Set<TableCommand>(['transpose', 'publication']);

export type TableCommandResult = { ok: true; edit: EditSpec; message: string | null } | { ok: false; why: string };

/** The document's language for sorting (babel's or polyglossia's main language), as a BCP 47 tag; undefined when none is named. */
export function documentLanguage(text: string): string | undefined {
  const pre = text.slice(0, Math.max(0, text.search(/\\begin\s*\{document\}/)) || text.length);
  const names: Record<string, string> = {
    english: 'en', british: 'en-GB', american: 'en-US', UKenglish: 'en-GB', USenglish: 'en-US', german: 'de', ngerman: 'de', naustrian: 'de-AT', french: 'fr', francais: 'fr',
    spanish: 'es', italian: 'it', dutch: 'nl', portuguese: 'pt', brazilian: 'pt-BR', swedish: 'sv', danish: 'da', norwegian: 'nb', norsk: 'nb', finnish: 'fi',
    polish: 'pl', czech: 'cs', slovak: 'sk', hungarian: 'hu', russian: 'ru', ukrainian: 'uk', greek: 'el', turkish: 'tr', catalan: 'ca', croatian: 'hr',
    slovene: 'sl', romanian: 'ro', icelandic: 'is', estonian: 'et', latvian: 'lv', lithuanian: 'lt', welsh: 'cy', irish: 'ga', japanese: 'ja', chinese: 'zh',
  };
  const poly = /\\setmainlanguage\s*(?:\[[^\]]*\])?\s*\{([A-Za-z]+)\}/.exec(pre);
  if (poly) return names[poly[1]!];
  const babel = /\\usepackage\s*\[([^\]]*)\]\s*\{babel\}/.exec(pre);
  if (babel) {
    const opts = babel[1]!.split(',').map((x) => x.trim()).filter((x) => names[x]);
    // babel's main language is the last one named
    if (opts.length) return names[opts[opts.length - 1]!];
  }
  return undefined;
}

/** A command on the table at the cursor, as a transaction (not dispatched), or why not. `arg`: the width of a paragraph column. */
export function tableCommandSpec(state: EditorState, cmd: TableCommand, arg?: string): TableCommandResult {
  if (state.readOnly) return { ok: false, why: 'the file cannot be changed' };
  const head = state.selection.main.head;
  const here = tableHere(state, head);
  if (typeof here === 'string') return { ok: false, why: here };
  const g = here.grid;
  const place = here.cell;
  if (!place && !NEEDS_CELL.has(cmd)) return { ok: false, why: 'the cursor is not in a cell of the table' };
  const row = place?.row ?? 0;
  const col = place?.col ?? 0;
  const rel = place ? head - here.from - place.cell.text.from : undefined;
  const finish: T.FinishOptions = { lineUp: lineUpOptions(state.facet(wrapSettings).tabWidth, state.facet(wrapSettings).column) };
  const span = place?.cell.colSpan ?? 1;
  let r: T.EditResult;
  let caret: ((text: string) => number | null) | undefined;
  let message: string | null = null;
  let land: [number, number] | null = null;
  switch (cmd) {
    case 'insert-row-above':
      r = T.insertRow(g, row, { side: 'above' });
      land = [row, 0];
      break;
    case 'insert-row-below':
      r = T.insertRow(g, row + place!.cell.rowSpan, { side: 'below' });
      land = [row + place!.cell.rowSpan, 0];
      break;
    case 'insert-column-left':
      r = T.insertColumn(g, col, { side: 'left' });
      land = [row, col];
      break;
    case 'insert-column-right':
      r = T.insertColumn(g, col + span, { side: 'right' });
      land = [row, col + span];
      break;
    case 'delete-row':
      if (g.rows.length <= 1) return { ok: false, why: 'it is the table’s only row' };
      r = T.deleteRow(g, row);
      caret = (t) => caretAt(t, here.o, Math.min(row, g.rows.length - 2), col);
      break;
    case 'delete-column':
      if (g.columns <= 1) return { ok: false, why: 'it is the table’s only column' };
      if (span > 1) return { ok: false, why: 'the cell spans columns: split it first' };
      r = T.deleteColumn(g, col);
      caret = (t) => caretAt(t, here.o, row, Math.min(col, g.columns - 2));
      break;
    case 'move-row-up':
    case 'move-row-down': {
      const to = row + (cmd === 'move-row-up' ? -1 : 1);
      r = T.moveRow(g, row, to);
      caret = (t) => caretAt(t, here.o, to, col, rel);
      break;
    }
    case 'move-column-left':
    case 'move-column-right': {
      if (span > 1) return { ok: false, why: 'the cell spans columns: move one of its columns from another row' };
      const to = col + (cmd === 'move-column-left' ? -1 : 1);
      r = T.moveColumn(g, col, to, finish);
      caret = (t) => caretAt(t, here.o, row, to, rel);
      break;
    }
    case 'align-left':
    case 'align-center':
    case 'align-right':
      if (span > 1) return { ok: false, why: 'the cell spans columns (its \\multicolumn has its own alignment)' };
      r = T.setAlignment(g, col, cmd === 'align-left' ? 'l' : cmd === 'align-center' ? 'c' : 'r');
      break;
    case 'align-paragraph': {
      const width = (arg ?? '').trim();
      if (!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|cm|mm|in|em|ex|bp|pc|dd|cc|sp)$|^(?:\d*\.?\d+)?\s*\\(?:linewidth|textwidth|columnwidth|hsize)$/.test(width)) {
        return { ok: false, why: width ? `“${width}” is not a width TeX takes here (3cm, 4em, 0.3\\linewidth)` : 'a paragraph column needs a width' };
      }
      if (span > 1) return { ok: false, why: 'the cell spans columns (its \\multicolumn has its own alignment)' };
      r = T.setAlignment(g, col, { p: width });
      break;
    }
    case 'merge-right':
      r = T.mergeRight(g, row, col, finish);
      caret = (t) => caretAt(t, here.o, row, col);
      break;
    case 'merge-down':
      r = T.mergeDown(g, row, col, finish);
      caret = (t) => caretAt(t, here.o, place!.cell.row, col);
      break;
    case 'split-cell':
      r = T.splitCell(g, row, col, finish);
      caret = (t) => caretAt(t, here.o, place!.cell.row, col);
      break;
    case 'sort-ascending':
    case 'sort-descending': {
      const lang = documentLanguage(state.doc.toString());
      const s = T.sortRows(g, col, cmd === 'sort-descending', lang ? { locale: lang } : {});
      r = s;
      // the cursor stays in the sorted column, at the same row
      caret = (t) => caretAt(t, here.o, row, col);
      if (s.ok) {
        const how = s.kind === 'numeric' ? 'as numbers' : s.kind === 'locale' ? `in the document’s language (${lang})` : 'as text';
        const kept = s.header ? `; ${s.header === 1 ? 'the header row stays' : `the ${s.header} header rows stay`}` : '';
        message = s.replacements.length ? `Sorted ${s.sorted} rows by column ${col + 1}, ${how}, ${cmd === 'sort-descending' ? 'descending' : 'ascending'}${kept}.` : `The rows are already in that order (column ${col + 1}, ${how}).`;
      }
      break;
    }
    case 'transpose':
      r = T.transpose(g, finish);
      caret = place ? (t) => caretAt(t, here.o, col, row) : undefined;
      if (r.ok) message = `Transposed: ${g.columns} rows of ${g.rows.length} columns.`;
      break;
    case 'publication': {
      const p = T.publicationStyle(g);
      r = p;
      if (p.ok) message = `In booktabs’ style: ${(p.changed ?? []).join(', ')}.`;
      break;
    }
  }
  if (!r.ok) return { ok: false, why: r.why };
  let done: T.EditResult & { ok: true } = r;
  // a new row or column: the caret in its cell, as Tab would put it
  if (land) {
    const l = landedIn(here, done, land[0], land[1]);
    done = l.r;
    caret = l.caret;
  }
  const edit = editSpec(state, here, done, caret);
  const words = packageWords(edit.packages);
  if (words) message = message ? `${message} ${words}` : words;
  return { ok: true, edit, message };
}

/** Run a table command on the view: true when it changed the table; its message or its reason goes to `report`. */
export function runTableCommand(view: EditorView, cmd: TableCommand, report: Report, arg?: string): boolean {
  const r = tableCommandSpec(view.state, cmd, arg);
  if (!r.ok) {
    report(`${TABLE_COMMAND_TITLES[cmd]}: ${r.why}.`, 'warning');
    return false;
  }
  if (!(r.edit.spec.changes as ChangeSet).empty) view.dispatch(r.edit.spec);
  if (r.message) report(r.message, 'info');
  addElsewhere(view.state, r.edit.packages, report);
  return true;
}

// ---------------------------------------------------------------- Tab between cells

/** Vim's normal or visual mode, where Tab keeps its old meaning. */
function vimCommandMode(view: EditorView): boolean {
  const v = getCM(view)?.state.vim;
  return v !== null && v !== undefined && !v.insertMode;
}

/**
 * Where Tab lands in a cell, in a table's text: its text selected, or in an empty cell the caret
 * where typing keeps the separator's spacing (`& | &`), the blanks made when the gap is shorter.
 */
export function landing(text: string, g: T.Grid, c: T.GridCell): { changes: T.Replacement[]; anchor: number; head: number } {
  const cell = c.cell;
  if (c.text.from < c.text.to) return { changes: [], anchor: c.text.from, head: c.text.to };
  if (c.text !== cell.content) return { changes: [], anchor: c.text.from, head: c.text.from };
  const row = g.rows[c.row]!.row;
  const first = cell === row.cells[0];
  const last = cell === row.cells[row.cells.length - 1];
  const stop = cell.amp ? cell.amp.from : row.end && last ? row.end.span.from : -1;
  const from = first ? cell.content.from : cell.span.from;
  if (stop < 0 || !/^[ \t]*$/.test(text.slice(from, stop))) return { changes: [], anchor: cell.content.from, head: cell.content.from };
  const m = T.mannerOf(g);
  const k = m.sep.indexOf('&');
  const left = m.sep.slice(0, k);
  const right = m.sep.slice(k + 1);
  const before = first ? '' : right;
  const after = cell.amp ? left : m.endSep;
  const gap = text.slice(from, stop);
  if (gap.length >= before.length + after.length) {
    const at = from + Math.min(before.length, gap.length);
    return { changes: [], anchor: at, head: at };
  }
  const at = from + before.length;
  return { changes: [{ from, to: stop, insert: before + after }], anchor: at, head: at };
}

/** Tab (dir 1) or ⇧Tab (−1) in a table's cell: the next or previous cell; past the last, a new row. False when the key is not the table's. */
export function tableTab(view: EditorView, dir: 1 | -1): boolean {
  const state = view.state;
  if (state.readOnly || state.selection.ranges.length !== 1 || hasInsertFields(state) || vimCommandMode(view)) return false;
  const sel = state.selection.main;
  const here = tableHere(state, sel.head);
  if (typeof here === 'string' || !here.cell || here.cell.after) return false;
  const g = here.grid;
  if (T.structureRefusal(g)) return false;
  // a selection reaching out of the cell is not the cell's: Tab indents it as ever
  if (!sel.empty) {
    const other = T.cellAtOffset(g, sel.anchor - here.from);
    if (!other || other.row !== here.cell.row || other.col !== here.cell.col) return false;
  }
  let text = here.text;
  let grid = g;
  let target = T.nextCell(g, here.cell.row, here.cell.col, dir);
  if (!target) {
    if (dir === -1) return true;
    // past the last cell: a row at the table's end, in its manner
    const r = T.insertRow(g, g.rows.length);
    if (!r.ok) {
      view.state.facet(tableHost)?.()?.notify({ id: 'assist-table-edit', tone: 'warning', text: `Tab: no new row, ${r.why}.`, timeoutMs: 8000 });
      return true;
    }
    text = T.applyReplacements(text, r.replacements);
    grid = T.gridOf(T.parseTable(text, here.o), here.o);
    target = grid.rows[grid.rows.length - 1]?.cells[0] ?? null;
    if (!target) return true;
  }
  const land = landing(text, grid, target);
  const done = T.applyReplacements(text, land.changes);
  const reps = T.diffReplacement(here.text, done);
  if (!reps.length) {
    view.dispatch({ selection: EditorSelection.range(here.from + land.anchor, here.from + land.head), scrollIntoView: true, userEvent: 'select.table' });
    return true;
  }
  // the caret's place in the final text: the landing's offsets are in `text`, which the blanks change after the caret only
  view.dispatch({
    changes: reps.map((x) => ({ from: here.from + x.from, to: here.from + x.to, insert: x.insert })),
    selection: EditorSelection.range(here.from + land.anchor, here.from + land.head),
    userEvent: TABLE_EDIT_EVENT,
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
  return true;
}

/** Tab and ⇧Tab between cells: above the editor's own Tab (re-indent), below the fields' and the snippets'. */
export function tableTabKeys(): Extension {
  return Prec.high(keymap.of([{ key: 'Tab', run: (v) => tableEditing() && tableTab(v, 1), shift: (v) => tableEditing() && tableTab(v, -1) }]));
}

// ---------------------------------------------------------------- a block pasted into cells

/** A block pasted at the cursor's cell, growing the table as needed; null when the cursor is not in an editable table's cell. */
export function pasteIntoCells(state: EditorState, block: readonly (readonly string[])[]): { ok: true; edit: EditSpec; rows: number; columns: number; grew: string } | { ok: false; why: string } | null {
  const sel = state.selection.main;
  const here = tableHere(state, sel.from);
  // after a row's \\ (its line's end): rows after it, as before (paste-table.ts)
  if (typeof here === 'string' || !here.cell || here.cell.after) return null;
  const g = here.grid;
  const s = state.facet(wrapSettings);
  const r = T.pasteGrid(g, here.cell.row, here.cell.col, block, { ...here.o, lineUp: lineUpOptions(s.tabWidth, s.column) });
  if (!r.ok) return { ok: false, why: r.why };
  const rows = block.length;
  const columns = Math.max(0, ...block.map((x) => x.length));
  const grew = [r.rowsAdded ? `${r.rowsAdded} ${r.rowsAdded === 1 ? 'row' : 'rows'}` : '', r.columnsAdded ? `${r.columnsAdded} ${r.columnsAdded === 1 ? 'column' : 'columns'}` : ''].filter(Boolean).join(' and ');
  const caret = (t: string): number | null => caretAt(t, here.o, here.cell!.row + rows - 1, here.cell!.col + columns - 1, Number.MAX_SAFE_INTEGER);
  return { ok: true, edit: editSpec(state, here, r, caret), rows, columns, grew };
}

// ---------------------------------------------------------------- Insert → Table…

export interface GalleryChoice {
  style: T.NewTableStyle;
  rows: number;
  columns: number;
  float: boolean;
  caption: 'above' | 'below';
}

/** The new table as a construct with its fields, and the packages it needs. */
export function galleryTable(c: GalleryChoice): { spec: InsertSpec; packages: string[] } {
  const t = T.newTable({ style: c.style, rows: c.rows, columns: c.columns, float: c.float, caption: c.caption });
  return { spec: { template: t.text, block: true, ...(t.wrap !== undefined ? { wrap: t.wrap } : {}) }, packages: t.packages };
}

/** Insert a gallery table at the cursor with its packages in the same undo step: what was added, and what is still missing. */
export function insertGalleryTable(view: EditorView, c: GalleryChoice, report: Report): boolean {
  const state = view.state;
  if (state.readOnly) return false;
  const { spec, packages } = galleryTable(c);
  const pk = packagePlan(state, packages, state.selection.main.from);
  const base = pk.changes.length ? state.update({ changes: pk.changes }).state : state;
  const ins = constructSpec(base, spec);
  const common = { annotations: isolateHistory.of('full'), scrollIntoView: true };
  view.dispatch(pk.changes.length ? state.update({ changes: pk.changes }, { ...ins, sequential: true, ...common }) : state.update({ ...ins, ...common }));
  view.focus();
  const words = packageWords(pk);
  if (words) report(words, 'info');
  addElsewhere(view.state, pk, report);
  return true;
}
