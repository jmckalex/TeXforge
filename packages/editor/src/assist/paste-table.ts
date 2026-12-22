/**
 * Tables from a spreadsheet (docs/09 §7, "Assistance"). Cells copied in Excel, Numbers, Google
 * Sheets or LibreOffice, a table copied from a web page, or tab-separated text, pasted into a
 * LaTeX source, become a booktabs table (table-read.ts reads the clipboard, table-write.ts writes
 * the LaTeX):
 *
 * - in the body, a `table` float with `\centering`, the `tabular`, and `\caption{}` and
 *   `\label{tab:}` as fields to fill in (as Insert → Table has them);
 * - inside a float or a box (`table`, `figure`, `minipage` …), the `tabular` alone;
 * - inside a `tabular` (and its relatives), only the rows;
 * - inside mathematics, verbatim text, a comment, the preamble or a command's argument, nothing:
 *   the paste is the ordinary one.
 *
 * The document must load booktabs (and multirow for a cell merged down). When it does not, the
 * `\usepackage` line is added to the main file's preamble (insert.ts `usepackageChange`): in the
 * same undo step when that is the file being edited, otherwise as an edit of the main file. The
 * conversion is one undo step; its notice offers Paste as Text, which puts the clipboard's text in
 * its place as an ordinary paste would have. Comma-separated text is a table only through Paste as
 * Table (commas are common in prose); Paste and Match Style always pastes the text. The automatic
 * conversion follows `editor.pasteTables`.
 */

import { isolateHistory, undo } from '@codemirror/commands';
import { ChangeSet, EditorSelection, Facet, StateEffect, StateField, type ChangeSpec, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { contextFactsAt } from '../snippets/tex-context.ts';
import { fieldsOrigin, packagesLoaded, setFields, usepackageChange } from '../insert.ts';
import { wrapSettings } from '../wrap.ts';
import { settledPosition, type ImageNotice } from './images.ts';
import { readRich } from './rich-read.ts';
import { clipboardTable, type ClipboardData, type TableGrid } from './table-read.ts';
import { tableLatex } from './table-write.ts';
import { tableAt } from './tidy-table.ts';

/** The user event of a table insertion: not an input event, so hard wrap leaves it alone. */
export const TABLE_EVENT = 'assist.table';

/** Environments whose rows a pasted table adds to. */
export const TABULAR_ENVS = /^(?:tabular\*?|tabularx|tabulary|longtable\*?|xltabular|supertabular\*?|mpsupertabular\*?|NiceTabular\*?|tblr|longtblr|talltblr)$/;
/** Floats and boxes, where a `table` float may not go: the tabular alone. */
const FLOAT_OR_BOX = /^(?:table\*?|figure\*?|sidewaystable|sidewaysfigure|wraptable|wrapfigure|subtable|subfigure|SCtable|SCfigure|margintable|marginfigure|threeparttable|minipage|adjustbox|tcolorbox|center)$/;
/** Pictures and plots, whose data are not tables. */
const PICTURES = /^(?:tikzpicture|scope|axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis|groupplot|pspicture|picture|filecontents\*?)$/;

/** Files that are LaTeX sources: the only ones a paste makes tables in. */
export const TEX_SOURCE = /\.(?:tex|ltx|latex)$/i;

export type TablePlace =
  | { kind: 'table' }
  | { kind: 'tabular'; inside: string }
  | { kind: 'rows'; env: string; columns: number | null }
  | { kind: 'none'; reason: string };

/** What a table pasted at `pos` becomes (or why it stays text). */
export function tablePlace(state: EditorState, pos: number): TablePlace {
  const f = contextFactsAt(state, pos);
  if (f.comment) return { kind: 'none', reason: 'the cursor is in a comment' };
  if (f.verbatim) return { kind: 'none', reason: 'the cursor is in verbatim text' };
  if (f.math) return { kind: 'none', reason: 'the cursor is in mathematics' };
  if (f.preamble) return { kind: 'none', reason: 'the cursor is in the preamble' };
  if (f.arg !== null) return { kind: 'none', reason: f.arg ? `the cursor is in the argument of \\${f.arg}` : 'the cursor is inside braces' };
  for (const env of f.envs) {
    if (TABULAR_ENVS.test(env)) return { kind: 'rows', env, columns: tabularColumns(state, pos) };
    if (PICTURES.test(env)) return { kind: 'none', reason: `the cursor is in a ${env}` };
    if (FLOAT_OR_BOX.test(env)) return { kind: 'tabular', inside: env };
  }
  return { kind: 'table' };
}

/** The number of columns a tabular's column specification gives (`lr|p{3cm}*{2}{c}` is 5), or null. */
export function columnCount(spec: string): number | null {
  // tabularray's keys (`colspec={…}, hlines`) are not a column specification; siunitx's `S[table-format=…]` is
  if (/[=,]/.test(spec.replace(/\[[^\]]*\]/g, '').replace(/\{[^{}]*\}/g, ''))) return null;
  let n = 0;
  let i = 0;
  /** The braced group at `at` (blanks before it skipped): its contents and where it ends. */
  const group = (at: number): { body: string; end: number } | null => {
    let k = at;
    while (spec[k] === ' ') k++;
    if (spec[k] !== '{') return null;
    let depth = 0;
    for (let j = k; j < spec.length; j++) {
      if (spec[j] === '{') depth++;
      else if (spec[j] === '}' && --depth === 0) return { body: spec.slice(k + 1, j), end: j + 1 };
    }
    return null;
  };
  const optional = (at: number): number => {
    if (spec[at] !== '[') return at;
    const close = spec.indexOf(']', at);
    return close < 0 ? at : close + 1;
  };
  while (i < spec.length) {
    const c = spec[i]!;
    if (c === ' ' || c === '|' || c === ':' || c === '\n') {
      i++;
      continue;
    }
    if (c === '@' || c === '!' || c === '>' || c === '<') {
      const g = group(i + 1);
      if (!g) return null;
      i = g.end;
      continue;
    }
    if (c === '*') {
      const times = group(i + 1);
      const what = times ? group(times.end) : null;
      if (!times || !what || !/^\s*\d+\s*$/.test(times.body)) return null;
      const inner = columnCount(what.body);
      if (inner === null) return null;
      n += Number(times.body) * inner;
      i = what.end;
      continue;
    }
    if (/[pmbPMB]/.test(c)) {
      const g = group(i + 1);
      if (!g) return null;
      n++;
      i = g.end;
      continue;
    }
    if (c === 'w' || c === 'W') {
      const a = group(i + 1);
      const b = a ? group(a.end) : null;
      if (!b) return null;
      n++;
      i = b.end;
      continue;
    }
    if (/[A-Za-z]/.test(c)) {
      // l c r X S and the column types \newcolumntype makes; X and S may take options
      n++;
      i = optional(i + 1);
      continue;
    }
    return null;
  }
  return n;
}

/** The columns of the tabular around `pos`, from its specification, or null when it cannot be read. */
function tabularColumns(state: EditorState, pos: number): number | null {
  const text = state.doc.toString();
  const span = tableAt(text, pos);
  if (!span || !TABULAR_ENVS.test(span.name)) return null;
  const after = text.slice(span.beginEnd, Math.min(text.length, span.beginEnd + 2000));
  // tabular*, tabularx and their kind: a width first; tabular and longtable: a position in brackets
  const width = /^(?:tabular\*|tabularx|tabulary|xltabular|supertabular\*|mpsupertabular\*)$/.test(span.name);
  const m = (width ? /^\s*\{[^{}]*\}\s*(?:\[[^\]]*\])?\s*\{/ : /^\s*(?:\[[^\]]*\])?\s*\{/).exec(after);
  if (!m) return null;
  let depth = 1;
  for (let j = m[0].length; j < after.length; j++) {
    if (after[j] === '{') depth++;
    else if (after[j] === '}' && --depth === 0) return columnCount(after.slice(m[0].length, j));
  }
  return null;
}

// ---------------------------------------------------------------- the record Paste as Text uses

interface PasteRecord {
  id: number;
  /** The inserted table, mapped through later edits. */
  from: number;
  to: number;
  /** What was inserted there. */
  text: string;
  /** The clipboard's text. */
  plain: string;
  /** Edits made since. */
  edits: number;
}

const setPasteRecord = StateEffect.define<PasteRecord | null>();

/** The last pasted table of this file's state, for its notice's Paste as Text. */
export const pasteRecord = StateField.define<PasteRecord | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPasteRecord)) return e.value;
    if (!value || !tr.docChanged) return value;
    return { ...value, from: tr.changes.mapPos(value.from, 1), to: tr.changes.mapPos(value.to, -1), edits: value.edits + 1 };
  },
});

let pastes = 0;

// ---------------------------------------------------------------- the transaction

export interface TablePaste {
  tr: Transaction;
  place: Exclude<TablePlace, { kind: 'none' }>;
  /** Packages the table needs. */
  needs: string[];
  /** Of those, the ones added to this file's preamble in the same transaction. */
  added: string[];
  /** Needed, not loaded by this file, and not added here (the main file is another file, or unknown). */
  missing: string[];
  rows: number;
  columns: number;
  id: number;
}

export interface TablePasteOptions {
  /** The clipboard's text, for Paste as Text. */
  plain: string;
  /**
   * This file is the document's main file (its preamble gets the `\usepackage` lines in the same
   * transaction). Absent: when it has a `\documentclass`.
   */
  mainHere?: boolean;
}

/** One unit of the file's indentation (the wrap settings': a tab, or spaces). */
export function indentUnit(state: EditorState): string {
  const s = state.facet(wrapSettings);
  return s.indentStyle === 'tab' ? '\t' : ' '.repeat(Math.max(1, s.indent || 2));
}

/**
 * The transaction pasting `grid` over the main selection: one undo step, not re-wrapped. Null when
 * the place takes no table (the reason in `place`).
 */
export function tablePaste(state: EditorState, grid: TableGrid, o: TablePasteOptions): TablePaste | { none: string } {
  const sel = state.selection.main;
  const place = tablePlace(state, sel.from);
  if (place.kind === 'none') return { none: place.reason };
  // the selection goes first; the table is placed in what is left
  const base = sel.empty ? state : state.update({ changes: { from: sel.from, to: sel.to } }).state;
  const at = sel.empty ? settledPosition(state, sel.from) : sel.from;
  const unit = indentUnit(base);
  const latex = tableLatex(grid, { unit, rules: place.kind !== 'rows', tabWidth: base.facet(wrapSettings).tabWidth, column: base.facet(wrapSettings).column });
  const line = base.doc.lineAt(at);
  const indent = /^[ \t]*/.exec(line.text)![0];
  const before = base.sliceDoc(line.from, at);
  const after = base.sliceDoc(at, line.to);

  // the text, its lines at the indentation of the place, and the fields' offsets in it
  let body: string;
  if (place.kind === 'rows') {
    // the rows at the indentation of the tabular's rows: the cursor's line's, else the \begin's and a step
    body = latex.body.join('\n');
  } else {
    const tabular = [`\\begin{tabular}{${latex.spec}}`, ...latex.body.map((l) => unit + l), '\\end{tabular}'];
    if (place.kind === 'tabular') body = tabular.join('\n');
    else {
      const lines = ['\\begin{table}[htbp]', `${unit}\\centering`, ...tabular.map((l) => unit + l), `${unit}\\caption{}`, `${unit}\\label{tab:}`, '\\end{table}'];
      body = lines.join('\n');
    }
  }

  // on lines of its own: rows never split a row (after the line when it has text before the cursor)
  let from: number;
  let to: number;
  let prefix: string;
  let suffix: string;
  const rowsIndent = place.kind === 'rows' ? rowIndent(base, at, unit) : indent;
  const indented = (s: string, ind: string): string => s.split('\n').map((l, k) => (k === 0 || l === '' ? l : ind + l)).join('\n');
  if (before.trim() === '' && after.trim() === '') {
    [from, to, prefix, suffix] = [line.from, line.to, rowsIndent, ''];
  } else if (before.trim() === '') {
    [from, to, prefix, suffix] = [line.from, line.from, rowsIndent, '\n'];
  } else if (place.kind === 'rows' || after.trim() === '') {
    [from, to, prefix, suffix] = place.kind === 'rows' ? [line.to, line.to, '\n' + rowsIndent, ''] : [line.from + before.trimEnd().length, line.to, '\n' + indent, ''];
  } else {
    [from, to, prefix, suffix] = [line.from + before.trimEnd().length, at + (after.length - after.trimStart().length), '\n' + indent, '\n' + indent];
  }
  const text = indented(body, rowsIndent);
  const insert = prefix + text + suffix;

  // the packages: in this file's preamble, in the same transaction, when it is the main file
  const loaded = packagesLoaded(base.doc.toString());
  const wanted = latex.packages.filter((p) => !loaded.has(p));
  const changes: ChangeSpec[] = [];
  const added: string[] = [];
  const mainHere = o.mainHere ?? /^[ \t]*\\documentclass\b/m.test(base.doc.toString());
  if (mainHere) {
    for (const p of wanted) {
      const c = usepackageChange(base.doc.toString(), p);
      if (c && c.from <= from) {
        changes.push({ from: c.from, insert: c.insert });
        added.push(p);
      }
    }
  }
  changes.push({ from, to, insert });
  const set = ChangeSet.of(changes, base.doc.length);
  const start = set.mapPos(from, -1) + prefix.length;
  const end = start + text.length;
  const id = ++pastes;
  // fields at the caption and the label, then the end of the table; a lone cursor at the end otherwise
  // (the cells are escaped: no `\caption{` of theirs)
  const offsets = place.kind === 'table' ? [text.lastIndexOf('\\caption{') + '\\caption{'.length, text.lastIndexOf('\\label{tab:') + '\\label{tab:'.length] : [];
  const stops: Array<Array<[number, number]>> = offsets.map((k) => [[start + k, start + k]]);
  stops.push([[end, end]]);
  const live = offsets.length > 0;
  const effects = [
    setFields.of(live ? { stops, active: 0, origin: fieldsOrigin([[start, end]], stops.map(() => '')) } : null),
    setPasteRecord.of({ id, from: start, to: end, text, plain: o.plain, edits: 0 }),
  ];
  const selection = EditorSelection.cursor(live ? stops[0]![0]![0] : end);
  const common = { userEvent: TABLE_EVENT, annotations: isolateHistory.of('full'), scrollIntoView: true };
  const tr = sel.empty
    ? state.update({ changes: set, selection, effects, ...common })
    : state.update({ changes: { from: sel.from, to: sel.to } }, { changes: set, selection, effects, sequential: true, ...common });
  return {
    tr,
    place,
    needs: latex.packages,
    added,
    missing: wanted.filter((p) => !added.includes(p)),
    rows: latex.rows,
    columns: latex.columns,
    id,
  };
}

/** The indentation of rows inserted at `at`: the row on the cursor's line, else the nearest row above, else the `\begin`'s and a step. */
function rowIndent(state: EditorState, at: number, unit: string): string {
  const doc = state.doc;
  const here = doc.lineAt(at);
  if (here.text.trim() !== '') return /^[ \t]*/.exec(here.text)![0];
  for (let n = here.number - 1; n >= Math.max(1, here.number - 200); n--) {
    const t = doc.line(n).text;
    if (t.trim() === '') continue;
    const ind = /^[ \t]*/.exec(t)![0];
    return /\\begin\s*\{/.test(t) ? ind + unit : ind;
  }
  return unit;
}

// ---------------------------------------------------------------- the DOM side

export type PackageAdded = { added: string; file: string } | { loaded: true } | { error: string };

/** What the pane gives the paste handler and the commands. */
export interface TableHost {
  /** Paste converts tables by itself (`editor.pasteTables`). */
  auto(): boolean;
  /** The file on screen (only LaTeX sources get tables). */
  file(): string | null;
  /** The document's main file, when the window knows it. */
  main(): string | null;
  /** Add `\usepackage{pkg}` to the main file, another file than the one on screen: what was done. */
  addPackage?(pkg: string): Promise<PackageAdded>;
  /** The clipboard's text and HTML (main reads them), for Paste as Table and Paste and Match Style. */
  clipboard?(): Promise<ClipboardData>;
  notify(n: ImageNotice): void;
}

/** The host of the state's view: the pane's (assist/index.ts); none in tests. */
export const tableHost = Facet.define<() => TableHost | null, (() => TableHost | null) | null>({ combine: (v) => v[0] ?? null });

/**
 * Paste `data` as a table in the view: true when it did (the notice shown, the packages seen to),
 * false when the clipboard holds no table or the place takes none (`report` gets the reason).
 */
export function pasteTable(view: EditorView, data: ClipboardData, h: TableHost | null, explicit: boolean, report?: (why: string) => void): boolean {
  const state = view.state;
  if (state.readOnly || state.selection.ranges.length !== 1) {
    report?.(state.readOnly ? 'the file cannot be changed' : 'there are several cursors');
    return false;
  }
  const place = tablePlace(state, state.selection.main.from);
  if (place.kind === 'none') {
    report?.(place.reason);
    return false;
  }
  // a single row is a table inside a tabular; elsewhere two rows and two columns at least
  const grid = clipboardTable(data, explicit ? { explicit } : place.kind === 'rows' ? { minRows: 1, minColumns: 2 } : {});
  if (!grid) {
    report?.('the clipboard holds no table');
    return false;
  }
  const main = h?.main() ?? null;
  const file = h?.file() ?? null;
  const p = tablePaste(state, grid, { plain: data.text ?? '', ...(main !== null && file !== null ? { mainHere: main === file } : {}) });
  if ('none' in p) {
    report?.(p.none);
    return false;
  }
  view.dispatch(p.tr);
  view.focus();
  if (!h) return true;
  const what = p.place.kind === 'rows' ? `Pasted as ${p.rows === 1 ? 'a table row' : `${p.rows} table rows`}` : `Pasted as a table (${p.needs.join(', ')})`;
  const notes: string[] = [];
  if (p.added.length > 0) notes.push(`Added ${p.added.map((x) => `\\usepackage{${x}}`).join(' and ')} to the preamble; Undo takes ${p.added.length > 1 ? 'them' : 'it'} away with the table.`);
  if (p.place.kind === 'rows' && p.place.columns !== null && p.place.columns !== p.columns) notes.push(`The ${p.place.env} has ${p.place.columns} columns; the pasted rows have ${p.columns}.`);
  const show = (extra: string[] = []): void => {
    const detail = [...notes, ...extra].join(' ');
    h.notify({
      id: 'assist-table',
      tone: 'info',
      text: what,
      ...(detail ? { detail } : {}),
      actions: [{ label: 'Paste as Text', run: () => pasteAsText(view, p.id, h), testId: 'paste-table-text' }],
      timeoutMs: 15000,
    });
  };
  show();
  if (p.missing.length > 0) void addMissing(p.missing, h, main === null || file === null || main === file).then((extra) => show(extra));
  return true;
}

/** The packages the table needs and this file does not load: added to the main file, and what to say of it (paste-rich.ts too). */
export async function addMissing(missing: string[], h: TableHost, noMain: boolean): Promise<string[]> {
  if (noMain || !h.addPackage) return [`The document needs ${missing.map((x) => `\\usepackage{${x}}`).join(' and ')} in its preamble.`];
  const out: string[] = [];
  for (const pkg of missing) {
    const r = await h.addPackage(pkg).catch((err: unknown) => ({ error: String((err as Error)?.message ?? err) }));
    if ('added' in r) out.push(`Added ${r.added} to ${r.file}.`);
    else if ('error' in r) out.push(`The document needs \\usepackage{${pkg}}: ${r.error}`);
  }
  return out;
}

/**
 * The notice's Paste as Text: the clipboard's text in the table's place, as an ordinary paste
 * would have put it. Straight after the paste that is Undo and the paste again (so the
 * `\usepackage` lines it added to this file go too); after other edits, the table alone is
 * replaced, if it is still as it was inserted.
 */
export function pasteAsText(view: EditorView, id: number, h?: TableHost | null): boolean {
  const r = view.state.field(pasteRecord, false);
  if (!r || r.id !== id) {
    h?.notify({ id: 'assist-table', tone: 'warning', text: 'Paste as Text: the table is not in the file shown.', timeoutMs: 6000 });
    return false;
  }
  if (r.edits === 0 && undo(view)) {
    plainPaste(view, r.plain);
    view.dispatch({ effects: setPasteRecord.of(null) });
    h?.notify({ id: 'assist-table', tone: 'info', text: 'Pasted as text', timeoutMs: 3000 });
    return true;
  }
  if (view.state.sliceDoc(r.from, r.to) !== r.text) {
    h?.notify({ id: 'assist-table', tone: 'warning', text: 'Paste as Text: the table has been changed since; it is left as it is.', timeoutMs: 8000 });
    return false;
  }
  view.dispatch({ changes: { from: r.from, to: r.to, insert: view.state.toText(r.plain) }, selection: EditorSelection.cursor(r.from + view.state.toText(r.plain).length), userEvent: 'input.paste', scrollIntoView: true, effects: setPasteRecord.of(null) });
  h?.notify({ id: 'assist-table', tone: 'info', text: 'Pasted as text', timeoutMs: 3000 });
  return true;
}

/** Text pasted as CodeMirror pastes it: over the selection, one input event that hard wrap fills. */
export function plainPaste(view: EditorView, text: string): boolean {
  if (view.state.readOnly || text === '') return false;
  view.dispatch(view.state.replaceSelection(view.state.toText(text)), { userEvent: 'input.paste', scrollIntoView: true });
  return true;
}

/** The paste handler: a table on the clipboard, in a LaTeX source, where a table may go, becomes one. */
function pasteHandler(host: () => TableHost | null) {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const h = host();
      const data = event.clipboardData;
      if (!h || !data || !h.auto() || !TEX_SOURCE.test(h.file() ?? '')) return false;
      const html = data.getData('text/html') ?? '';
      const text = data.getData('text/plain') ?? '';
      if (!html && !text.includes('\t')) return false;
      if (!pasteTable(view, { html, text }, h, false)) return false;
      event.preventDefault();
      return true;
    },
  });
}

/** The extensions: the handler, the record Paste as Text reads, the host for the commands. */
export function tablePasting(host: () => TableHost | null): Extension {
  return [pasteHandler(host), pasteRecord, tableHost.of(host)];
}

// ---------------------------------------------------------------- the commands

/** Paste as Table (`edit.paste-table`): whatever the clipboard holds that has a table's shape, CSV included. */
export function pasteTableCommand(view: EditorView): boolean {
  const h = view.state.facet(tableHost)?.() ?? null;
  if (!h?.clipboard) return false;
  void h.clipboard().then((data) => {
    pasteTable(view, data, h, true, (why) => h.notify({ id: 'assist-table', tone: 'warning', text: `Paste as Table: ${why}.`, timeoutMs: 8000 }));
  });
  return true;
}

/**
 * Paste and Match Style (`edit.paste-plain`): the clipboard's text, never a table or LaTeX made of
 * formatting. Formatted text with no plain text beside it (RTF, which macOS hands over as HTML
 * only) gives the text its HTML shows.
 */
export function pastePlainCommand(view: EditorView): boolean {
  const h = view.state.facet(tableHost)?.() ?? null;
  if (!h?.clipboard) return false;
  void h.clipboard().then((data) => {
    plainPaste(view, data.text || (data.html ? readRich(data.html).plain : ''));
    view.focus();
  });
  return true;
}
