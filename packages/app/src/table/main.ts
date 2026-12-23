/**
 * A table window's page (docs/25 §5; main/table-window.ts, shared/table-api.ts): one table of a
 * paper, typeset in the paper by its table session (core table/), edited as a spreadsheet.
 *
 * - **The typeset view** is the table as the paper typesets it, drawn by the preview's own viewer,
 *   with the cells over it: each cell's box found from SyncTeX's records of the alignment (model.ts
 *   `cellBoxes`), once the measured rows and cells are the ones the parse predicts ("confirmed";
 *   else the status says why, and the cells are edited in the source grid). Click, ⇧-click and
 *   ⌘-click select cells, ranges and several ranges; the strips above and beside the table select
 *   columns and rows, and drag them to a new place. Typing, Return or a double click edits a cell
 *   in a field over it, with its source text, the table typeset again as one types.
 * - **The source grid** is the same cells as uniform boxes of their source text: the same
 *   selection, keys and commands, for any table the parse reads (a longtable's too).
 * - **The source** is the working copy as text: the paper's text of the range plus the edits not
 *   yet applied, the source of truth of the other two. Each edit is one transaction in it (one Undo).
 * - **Commands** (toolbar, the window's own menu, the grid's context menu, the keys): insert and
 *   delete rows and columns (as many as are selected), merge and split, alignment, Borders (Word's
 *   presets, line style, colour and a painter; borders.ts in packages/tables), sort (one key or
 *   several), transpose, Publication Quality, fill down, right and series, find and replace in the
 *   table or the selection, copy and paste blocks (TSV and HTML both ways), clear; import (CSV,
 *   TSV, xlsx, Markdown, HTML: the bytes read by main) and export (CSV, TSV, Markdown).
 * - **The Inspector** (inspector.ts): the cell's, the column's, the row's and the table's settings,
 *   each calling an edit of packages/tables; a setting whose edit has not landed yet is not shown.
 * - **Apply** writes the working copy into the paper, through the project window's editor, as one
 *   Undo step there, with the packages the edits need added to the preamble; **Revert** drops the
 *   edits; Close asks when there are edits not applied. A change of the paper's text of the range
 *   in the main window is taken (as a picture window takes one).
 *
 * The page talks to its session over the port main hands it, and to main only through
 * `window.table` (Apply, Import, Export, its state, its view, Close).
 */

import './table.css';

import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { Annotation, ChangeSet, EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { followAppearance, latex } from '@texforge/editor';
import { createPreviewPane, type PreviewPaneLike } from '@texforge/preview/pane';
import type { SessionMessage, TableLink, TableResult } from '@texforge/protocol';
import {
  analyzeColumn,
  applyReplacements,
  captionOf,
  cellAtOffset,
  cellMath,
  cellText,
  cellTextProblem,
  clearRange,
  conversions,
  convertColumn,
  convertEnvironment,
  copyBlock,
  decodeText,
  deleteColumns,
  deleteRows,
  dragColumnWidth,
  fillDown,
  fillRight,
  fillSeries,
  findInTable,
  fitChoices,
  fittedBy,
  fitToLine,
  formatLength,
  gridOfText,
  headerRows,
  insertColumns,
  insertRows,
  joinTables,
  landscapeChoice,
  landscapeOf,
  LONG_TABLES,
  longtableParts,
  makeLandscape,
  measureColumns,
  mergeRange,
  metricsOf,
  missingPackages,
  moveColumns,
  moveRows,
  NOTE_TABLES,
  parseLength,
  pasteBlock,
  publicationStyle,
  queryError,
  readClipboard,
  readDelimited,
  readHtmlTable,
  readMarkdownTable,
  readXlsx,
  recognizeComputed,
  recommendUnit,
  removeRepeatedHead,
  removeStripes,
  replaceInTable,
  rotateCells,
  roundColumn,
  setAlignment,
  setCellText,
  setRepeatedHead,
  setStripes,
  sortByKeys,
  spacingOf,
  splitMerged,
  splitTable,
  stripesOf,
  styleCells,
  suggestAlignment,
  tablesIn,
  tableToDelimited,
  tableToMarkdown,
  tblrSetAlignment,
  transpose,
  unfit,
  unLandscape,
  unrotateCells,
  unstyleCells,
  updateComputed,
  type Block,
  type CellRange,
  type ColumnAlignment,
  type ColumnMeasure,
  type DataGrid,
  type EditResult,
  type FindMatch,
  type FitChoice,
  type FoundTable,
  type Grid,
  type LayoutResult,
  type Need,
  type PaperMetrics,
  type Place as AroundPlace,
  type SortKey,
  type Spacing,
  type TableEnv,
  type TableSplitOptions,
  type Unit,
} from '@texforge/tables';

import { CORE_PORT_MESSAGE, type CorePortMessage } from '../shared/api.ts';
import { tableTitle, type TableExportKind, type TableImportKind, type TableView, type TableWindowApi, type TableWindowState } from '../shared/table-api.ts';
import { CONVERT_NONE, envOfSlug, slugOfEnv, type BorderPresetName, type ConvertSlug, type ConvertState, type TableCommand, type TableMenuState } from '../shared/table-menu-api.ts';
import { h, s } from '../picture/dom.ts';
import { BordersControl, type BordersHost } from './borders-ui.ts';
import { Inspector, type InspectorHost } from './inspector.ts';
import { cellBoxes, cellOf, cellRange, cellsIn, columnName, diffChanges, docOptions, grow, lookOf, moveCell, normalise, paperChanged, rangeRect, SESSION_PACKAGES, slotAt, tabCell, tableOf, toWorking, type Measure, type Measured, type Place, type Rect, type Table } from './model.ts';

declare global {
  interface Window {
    table: TableWindowApi;
  }
}

const api = window.table;
const mac = navigator.platform.startsWith('Mac');
const MOD = mac ? '⌘' : 'Ctrl+';

// ---------------------------------------------------------------- the page

const root = document.getElementById('root')!;

const titleEl = h('div', { class: 'tt-title', 'data-testid': 'table-title' });
const pendingChip = h('span', { class: 'tt-chip', hidden: '' }, 'Not applied');
const revertBtn = h('button', { class: 'tt-btn', 'data-testid': 'table-revert', title: 'Drop the edits not applied' }, 'Revert');
const applyBtn = h('button', { class: 'tt-btn primary', 'data-testid': 'table-apply', title: 'Replace the table in the paper: one Undo step there' }, 'Apply', h('span', { class: 'tt-kbd' }, `${MOD}S`));
const bar = h('div', { class: 'tt-bar' }, titleEl, pendingChip, h('span', { class: 'tt-grow' }), revertBtn, applyBtn);

const notice = h('div', { class: 'tt-notice', hidden: '', 'data-testid': 'table-notice', role: 'status' });

// toolbar
const toolbar = h('div', { class: 'tt-toolbar', role: 'toolbar', 'data-testid': 'table-toolbar' });
const cellRef = h('span', { class: 'tt-ref', 'data-testid': 'table-cell-ref' });
const cellSrc = h('input', { class: 'tt-cellsrc', 'data-testid': 'table-cell-source', spellcheck: 'false', placeholder: 'The cell’s source', 'aria-label': 'The selected cell’s source text' });
const cellChip = h('span', { class: 'tt-chip tt-colchip', 'data-testid': 'table-column-chip' });
const cellbar = h('div', { class: 'tt-cellbar' }, cellRef, cellSrc, cellChip);

// views
const canvasBox = h('div', { class: 'tt-canvas', 'data-testid': 'table-canvas' });
const waiting = h('div', { class: 'tt-waiting' }, 'Starting: the paper is typeset up to the table…');
canvasBox.append(waiting);
const gridBox = h('div', { class: 'tt-grid', 'data-testid': 'table-grid', hidden: '' });
const sourceBox = h('div', { class: 'tt-source', 'data-testid': 'table-source-pane', hidden: '' });
const findBar = h('div', { class: 'tt-find', hidden: '', 'data-testid': 'table-find' });
const views = h('div', { class: 'tt-views', tabindex: '0', 'data-testid': 'table-views' }, canvasBox, gridBox, sourceBox);
const centre = h('div', { class: 'tt-centre' }, findBar, views);
const side = h('div', { class: 'tt-side', 'data-testid': 'table-inspector' });
const body = h('div', { class: 'tt-body' }, centre, side);

const statusWords = h('span', { class: 'tt-status-words', 'data-testid': 'table-status' });
const statusCheck = h('span', { class: 'tt-status-check', 'data-testid': 'table-confirmed' });
const statusSel = h('span', { class: 'tt-status-sel', 'data-testid': 'table-selection' });
const zoomLabel = h('span', { class: 'tt-zoom' });
const zoomOutBtn = h('button', { class: 'tt-zoombtn', title: `Zoom Out (${MOD}−)`, 'data-testid': 'table-zoom-out' }, '−');
const zoomInBtn = h('button', { class: 'tt-zoombtn', title: `Zoom In (${MOD}=)`, 'data-testid': 'table-zoom-in' }, '+');
const zoomFitBtn = h('button', { class: 'tt-zoombtn', title: `Fit the Table (${MOD}0)` }, 'Fit');
const zoomBox = h('span', { class: 'tt-zoombox' }, zoomOutBtn, zoomLabel, zoomInBtn, zoomFitBtn);
const status = h('div', { class: 'tt-status' }, statusWords, statusCheck, h('span', { class: 'tt-grow' }), statusSel, zoomBox);

root.append(bar, toolbar, cellbar, notice, body, status);

// ---------------------------------------------------------------- state

let st: TableWindowState | null = null;
/** The paper's text of the range as last reported: what the edits are made against. */
let base = '';
/** The edits from `base` to the source pane's text. */
let pending = ChangeSet.empty(0);
let link: { file: string; version: number; from: number; to: number } | null = null;
let gone = false;
/** After an Apply: the paper should soon hold this text. */
let applied: string | null = null;
let conflict: string | null = null;
/** The paper's preamble (to read its column types, packages and colours). */
let paperPre = '';
/** Packages the window's edits asked for, not in the paper yet: typeset with, added on Apply. */
const needs = new Set<string>();
let port: MessagePort | null = null;
let textId = 0;
const sent = new Map<number, { text: string; place: Place }>();
let lastSentText: string | null = null;
let inflight: number | null = null;
let queued = false;
let pane: PreviewPaneLike | null = null;
/** The last typeset table: its text, its grid and where its cells are. */
let typeset: { id: number; text: string; table: Table; measure: Measure; box: [number, number, number, number] | null; line: number } | null = null;
let lastResult: TableResult | null = null;
let shownView: TableView = 'typeset';
let inspectorOn = true;

/** The selection: the anchor and active cell (slots), and its ranges (the last the primary, from anchor to active). */
interface Selection {
  anchor: { row: number; col: number };
  active: { row: number; col: number };
  ranges: CellRange[];
}
let sel: Selection = { anchor: { row: 0, col: 0 }, active: { row: 0, col: 0 }, ranges: [{ top: 0, left: 0, bottom: 0, right: 0 }] };

/** A cell being edited in its field: its slot, its text when the edit began, the field. */
let editing: { row: number; col: number; original: string; field: HTMLTextAreaElement } | null = null;
/** Find's matches, shown outlined; the one chosen. */
let matches: FindMatch[] = [];
let matchAt = -1;

const fromPaper = Annotation.define<boolean>();

// ---------------------------------------------------------------- the source pane

const sheet = new CSSStyleSheet();
sheet.replaceSync(':host { display: flex; flex-direction: column; height: 100%; }');
const editorHost = h('div', { class: 'tt-editor-host' });
sourceBox.append(editorHost);
const shadow = editorHost.attachShadow({ mode: 'open' });
shadow.adoptedStyleSheets = [sheet];

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px' },
  '.cm-scroller': { fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', lineHeight: '1.5' },
});

const view = new EditorView({
  parent: shadow,
  root: shadow,
  state: EditorState.create({
    doc: '',
    extensions: [
      lineNumbers(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      EditorState.tabSize.of(4),
      keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
      latex(),
      theme,
      followAppearance(),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          for (const tr of u.transactions) {
            if (!tr.docChanged || tr.annotation(fromPaper)) continue;
            try {
              pending = pending.compose(tr.changes);
            } catch {
              pending = diffChanges(base, tr.newDoc.toString());
            }
          }
          docChanged();
        } else if (u.selectionSet && shownView === 'source' && u.view.hasFocus) selectFromSource(u.state.selection.main.head);
      }),
    ],
  }),
});
view.contentDOM.dataset['testid'] = 'table-source';

function doc(): string {
  return view.state.doc.toString();
}

function takePaper(text: string): void {
  const changes = diffChanges(doc(), text);
  if (!changes.empty) view.dispatch({ changes, annotations: [fromPaper.of(true), Transaction.addToHistory.of(false)] });
}

// ---------------------------------------------------------------- the working copy's table

let curText: string | null = null;
let cur: Table | { why: string } = { why: 'The table is being read.' };

/** The working copy's table, read again when the text changed. */
function table(): Table | null {
  const t = doc();
  if (t !== curText) {
    curText = t;
    cur = tableOf(t, paperPre);
  }
  return 'why' in cur ? null : cur;
}

function grid(): Grid | null {
  return table()?.grid ?? null;
}

/** Options the table edits take: the document's column types and row makers (for edits that read the grid again). */
function editOptions(): ReturnType<typeof docOptions> {
  return docOptions(paperPre, doc());
}

function docChanged(): void {
  const t = table();
  if (t) clampSelection(t.grid);
  if (editing && t && !cellOf(t.grid, editing.row, editing.col)) cancelEdit();
  sendText();
  render();
  updatePending();
}

// ---------------------------------------------------------------- edits (one transaction each: one Undo)

/**
 * Make an edit of the table: `make` gets the grid and returns packages/tables' result; its
 * replacements become one transaction of the working copy, its packages are remembered for the
 * typesetting and for Apply. A refusal is said, and nothing changes. True when made.
 */
function edit(what: string, make: (g: Grid) => EditResult | (EditResult & { notices?: string[]; notes?: string[] }), after?: (g: Grid) => void): boolean {
  const t = table();
  if (!t) {
    say(`${what}: ${'why' in cur ? cur.why : 'the table cannot be read'}`, 'warning');
    return false;
  }
  let r: EditResult & { notices?: string[]; notes?: string[]; needs?: string[] };
  try {
    r = make(t.grid);
  } catch (e) {
    say(`${what}: ${e instanceof Error ? e.message : String(e)}`, 'error');
    return false;
  }
  return made(what, r, r.ok ? toWorking(t.place, r.replacements) : [], after);
}

/** An edit's result made: its changes of the working copy one transaction (one Undo), its packages remembered, its notes said. */
function made(what: string, r: EditResult & { notices?: string[]; notes?: string[]; needs?: Array<string | Need> }, changes: Array<{ from: number; to: number; insert: string }>, after?: (g: Grid) => void): boolean {
  if (!r.ok) {
    say(`${what}: ${r.why}.`, 'warning');
    return false;
  }
  // stage 7's needs are data (a package, or tabularray's library as `tblr-<name>`); one Apply cannot add is said
  const unknown: string[] = [];
  for (const n of r.needs ?? []) {
    const name = typeof n === 'string' ? n : n.library ? `tblr-${n.library}` : n.package;
    if (SESSION_PACKAGES.has(name)) {
      if (!loaded(name)) needs.add(name);
    } else if (typeof n !== 'string' && !loaded(name)) unknown.push(n.line);
  }
  for (const p of r.packages ?? []) if (SESSION_PACKAGES.has(p) && !loaded(p)) needs.add(p);
  if (changes.length > 0) view.dispatch({ changes, userEvent: 'input.table', annotations: isolateHistory.of('full'), scrollIntoView: false });
  const words = [...(r.notices ?? []), ...(r.notes ?? []), ...(unknown.length ? [`The paper needs ${unknown.join(' and ')} in its preamble; Apply does not add ${unknown.length > 1 ? 'them' : 'it'}.`] : [])];
  if (words.length > 0) say(words.join(' '), 'info');
  else hideNotice();
  const g = grid();
  if (g && after) after(g);
  render();
  return true;
}

/** The table and the text round it: the whole working copy (packages/tables around.ts), or null when the table cannot be read. */
function aroundPlace(): AroundPlace | null {
  const t = table();
  return t ? { text: doc(), found: t.place.found, grid: t.grid, options: editOptions() } : null;
}

/**
 * An edit that reaches round the table (its caption and label, stripes before it, threeparttable's
 * notes round it): `make` gets the place, and its replacements are of the whole working copy.
 */
function editPlace(what: string, make: (p: AroundPlace) => EditResult): boolean {
  const p = aroundPlace();
  if (!p) {
    say(`${what}: ${'why' in cur ? cur.why : 'the table cannot be read'}`, 'warning');
    return false;
  }
  let r: EditResult & { notes?: string[] };
  try {
    r = make(p);
  } catch (e) {
    say(`${what}: ${e instanceof Error ? e.message : String(e)}`, 'error');
    return false;
  }
  return made(what, r, r.ok ? r.replacements.map((x) => ({ from: x.from, to: x.to, insert: x.insert })) : []);
}

// ---------------------------------------------------------------- stage 7: widths and layout

/** The paper's metrics (its class options: the line's width, the em), for lengths. */
function paperMetrics(): PaperMetrics {
  return metricsOf(paperPre);
}

/** The unit a width is written in (the table's own, the paper's tables', \linewidth for a table set to the line, else cm). */
function widthUnit(g: Grid): { unit: Unit; why: string } {
  return recommendUnit(`${paperPre}\n${doc()}`, { spec: g.table.text.slice(0, g.table.body.from), env: g.table.env });
}

/** The table's \arraystretch and \tabcolsep as set round it (or tblr's keys), or null when the table cannot be read. */
function spacingNow(): Spacing | null {
  const t = table();
  if (!t) return null;
  try {
    return spacingOf(doc(), t.place.found);
  } catch {
    return null;
  }
}

/** The columns' widths as TeX made them (SyncTeX), when the typeset table is the window's and confirmed. */
function columnMeasures(g: Grid): ColumnMeasure[] | undefined {
  const m = measured();
  const tg = typeset?.table.grid;
  if (!m || !tg || !measuredFits(g)) return undefined;
  const set = spacingNow()?.tabcolsep?.value;
  const colsep = set ? parseLength(set, paperMetrics()) : null;
  try {
    return measureColumns(tg, m.alignment, colsep !== null ? { colsep } : {});
  } catch {
    return undefined;
  }
}

/** What stage 7's edits are given: the document's column types, the measured widths, the paper's metrics and the unit. */
function layoutOptions(g: Grid): ReturnType<typeof editOptions> & { measures?: ColumnMeasure[]; metrics: PaperMetrics; unit: Unit } {
  const measures = columnMeasures(g);
  return { ...editOptions(), ...(measures ? { measures } : {}), metrics: paperMetrics(), unit: widthUnit(g).unit };
}

/**
 * An edit of the working copy round the table (stage 7: fit, landscape, split and join, conversions,
 * spacing): `make` gets the whole text, the table found in it and its grid; the result's
 * replacements are of the whole text, its needs data (`made`).
 */
function editLayout(what: string, make: (text: string, found: FoundTable, g: Grid, second?: FoundTable) => LayoutResult): boolean {
  const v = paperView();
  if (!v) {
    say(`${what}: ${'why' in cur ? cur.why : 'the table cannot be read'}`, 'warning');
    return false;
  }
  let r: LayoutResult;
  try {
    r = make(v.text, v.found, v.grid, v.second);
  } catch (e) {
    say(`${what}: ${e instanceof Error ? e.message : String(e)}`, 'error');
    return false;
  }
  if (r.ok && r.replacements.some((x) => x.from < v.shift)) {
    say(`${what}: the edit reaches into the paper’s preamble, which the window does not edit.`, 'warning');
    return false;
  }
  return made(what, r, r.ok ? r.replacements.map((x) => ({ from: x.from - v.shift, to: x.to - v.shift, insert: x.insert })) : []);
}

/**
 * The working copy behind the paper's preamble and `\begin{document}`: what stage 7 reads (the
 * class's options for the line's width, the packages loaded for landscape and fit), with the table
 * (and the second, after a split) found there. Its edits' offsets less `shift` are the working copy's.
 */
function paperView(): { text: string; shift: number; found: FoundTable; second?: FoundTable; grid: Grid } | null {
  const t = table();
  if (!t) return null;
  const head = `${paperPre}${paperPre && !paperPre.endsWith('\n') ? '\n' : ''}\\begin{document}\n`;
  const text = head + doc();
  const shift = head.length;
  const all = tablesIn(text);
  const at = (f: FoundTable): FoundTable | undefined => all.find((x) => x.from === shift + f.from && x.to === shift + f.to);
  const found = at(t.place.found);
  if (!found) return null;
  const second = t.place.second ? at(t.place.second) : undefined;
  return { text, shift, found, grid: t.grid, ...(second ? { second } : {}) };
}

/** Stage 7's menu state for each working copy: fitted, landscape and two at once; Convert To (which tries each environment) a moment later. */
let layoutFor: { text: string; flags: Pick<TableMenuState, 'fitted' | 'landscape' | 'two'> } | null = null;
let convertFor: { text: string; flags: ConvertState } | null = null;
let convertTimer: ReturnType<typeof setTimeout> | null = null;
function layoutFlags(): Pick<TableMenuState, 'fitted' | 'landscape' | 'two'> & ConvertState {
  const text = doc();
  if (layoutFor?.text !== text) {
    const flags = { fitted: false, landscape: false, two: false };
    const v = paperView();
    if (v) {
      try {
        flags.fitted = fittedBy(v.text, v.found) !== null;
        flags.landscape = landscapeOf(v.found) !== null;
        flags.two = !!v.second;
      } catch {
        // the items stay off
      }
    }
    layoutFor = { text, flags };
  }
  if (convertFor?.text !== text && convertTimer === null)
    convertTimer = setTimeout(() => {
      convertTimer = null;
      convertFlags();
      sendMenu();
    }, 250);
  // the last working copy's while this one's are worked out (a refusal says why, if one no longer applies)
  return { ...layoutFor.flags, ...(convertFor?.flags ?? CONVERT_NONE) };
}

/** Convert To's items for the working copy: the environments `conversions` allows. */
function convertFlags(): ConvertState {
  const text = doc();
  if (convertFor?.text === text) return convertFor.flags;
  const flags = { ...CONVERT_NONE };
  const v = paperView();
  if (v) {
    try {
      for (const c of conversions(v.text, v.found, layoutOptions(v.grid))) {
        const slug = slugOfEnv(c.to);
        if (slug && c.ok) flags[`convert-${slug}`] = true;
      }
    } catch {
      // the items stay off
    }
  }
  convertFor = { text, flags };
  return flags;
}

/** A column's alignment: tabularray's own edit for a tblr table (stage 7), else stage 2's. */
function alignColumn(g: Grid, col: number, a: ColumnAlignment): EditResult {
  if (g.tblr && typeof a === 'string') return tblrSetAlignment(g, col, a);
  return setAlignment(g, col, a);
}

/** Why a text would break the cell over (row, col), or null (packages/tables mathcells.ts: braces, \$, environments, an & or a row end; a \$ in a math cell). */
function cellProblem(g: Grid, row: number, col: number, text: string): string | null {
  let context: 'math' | 'text' = 'text';
  try {
    context = cellMath(g, row, col, editOptions().types)?.context ?? 'text';
  } catch {
    context = 'text';
  }
  return cellTextProblem(text, { context });
}

/** A cell's text written, unless it would break the table: then nothing is written, and the notice offers it again. */
function writeCell(row: number, col: number, text: string): void {
  const g = grid();
  const why = g ? cellProblem(g, row, col, text) : null;
  if (why) {
    say(`Not written: in ${columnName(col)}${row + 1} that text would break the table (${why}).`, 'warning', [
      {
        label: 'Edit Again',
        id: 'table-edit-again',
        run: () => {
          hideNotice();
          select({ row, col });
          beginEdit(text);
        },
      },
      { label: 'Write It Anyway', id: 'table-write-anyway', run: () => edit('Edit Cell', (gg) => setCellText(gg, row, col, text)) },
    ]);
    return;
  }
  edit('Edit Cell', (gg) => setCellText(gg, row, col, text));
}

/** Several edits as one step: each on the table its predecessor left. */
function chain(steps: ReadonlyArray<(g: Grid) => EditResult>): (g: Grid) => EditResult {
  return (g0) => {
    let text = g0.table.text;
    const packages = new Set<string>();
    let g = g0;
    for (const step of steps) {
      const r = step(g);
      if (!r.ok) return r;
      for (const p of r.packages ?? []) packages.add(p);
      text = applyReplacements(text, r.replacements);
      g = gridOfText(text, editOptions());
    }
    const d = diffChanges(g0.table.text, text);
    const replacements: Array<{ from: number; to: number; insert: string }> = [];
    d.iterChanges((fromA, toA, _fb, _tb, ins) => replacements.push({ from: fromA, to: toA, insert: ins.toString() }));
    return { ok: true, replacements, packages: [...packages] };
  };
}

/** Whether the paper's preamble loads a package. */
function loaded(pkg: string): boolean {
  if (pkg.startsWith('tblr-')) return new RegExp(`\\\\UseTblrLibrary\\s*\\{[^}]*\\b${pkg.slice(5)}\\b`).test(paperPre);
  const re = new RegExp(`\\\\(?:usepackage|RequirePackage)\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^}]*\\b${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  return re.test(paperPre);
}

// ---------------------------------------------------------------- selection

function primary(): CellRange {
  return sel.ranges[sel.ranges.length - 1]!;
}

function rangeFrom(g: Grid, a: { row: number; col: number }, b: { row: number; col: number }): CellRange {
  return grow(g, { top: Math.min(a.row, b.row), left: Math.min(a.col, b.col), bottom: Math.max(a.row, b.row), right: Math.max(a.col, b.col) });
}

/** Select: a cell (from the anchor when `extend`), added as another range when `add`. */
function select(at: { row: number; col: number }, o: { extend?: boolean; add?: boolean } = {}): void {
  const g = grid();
  if (!g) return;
  commitEdit();
  const c = cellOf(g, at.row, at.col);
  const active = c ? { row: c.row, col: c.col } : at;
  if (o.extend) {
    sel = { anchor: sel.anchor, active, ranges: [...sel.ranges.slice(0, -1), rangeFrom(g, sel.anchor, active)] };
  } else {
    const r = rangeFrom(g, active, active);
    sel = { anchor: active, active, ranges: o.add ? [...sel.ranges, r] : [r] };
  }
  render();
}

function selectRange(r: CellRange, o: { add?: boolean } = {}): void {
  const g = grid();
  if (!g) return;
  commitEdit();
  const rr = grow(g, r);
  sel = { anchor: { row: rr.top, col: rr.left }, active: { row: rr.top, col: rr.left }, ranges: o.add ? [...sel.ranges, rr] : [rr] };
  render();
}

function selectRows(a: number, b: number, add = false): void {
  const g = grid();
  if (g) selectRange({ top: Math.min(a, b), bottom: Math.max(a, b), left: 0, right: g.columns - 1 }, { add });
}

function selectColumns(a: number, b: number, add = false): void {
  const g = grid();
  if (g) selectRange({ top: 0, bottom: g.rows.length - 1, left: Math.min(a, b), right: Math.max(a, b) }, { add });
}

function selectAll(): void {
  const g = grid();
  if (g && g.rows.length > 0) selectRange({ top: 0, left: 0, bottom: g.rows.length - 1, right: g.columns - 1 });
}

function clampSelection(g: Grid): void {
  const rows = g.rows.length;
  const cols = g.columns;
  if (rows === 0 || cols === 0) {
    sel = { anchor: { row: 0, col: 0 }, active: { row: 0, col: 0 }, ranges: [{ top: 0, left: 0, bottom: 0, right: 0 }] };
    return;
  }
  const clampAt = (p: { row: number; col: number }) => ({ row: Math.min(rows - 1, Math.max(0, p.row)), col: Math.min(cols - 1, Math.max(0, p.col)) });
  const clampR = (r: CellRange): CellRange => grow(g, { top: Math.min(rows - 1, r.top), left: Math.min(cols - 1, r.left), bottom: Math.min(rows - 1, r.bottom), right: Math.min(cols - 1, r.right) });
  sel = { anchor: clampAt(sel.anchor), active: clampAt(sel.active), ranges: sel.ranges.map(clampR) };
}

/** The selected rows (each once, in order), and columns. */
function selectedRows(): number[] {
  const out = new Set<number>();
  for (const r of sel.ranges) for (let k = r.top; k <= r.bottom; k++) out.add(k);
  return [...out].sort((a, b) => a - b);
}
function selectedColumns(): number[] {
  const out = new Set<number>();
  for (const r of sel.ranges) for (let k = r.left; k <= r.right; k++) out.add(k);
  return [...out].sort((a, b) => a - b);
}

function inSelection(row: number, col: number): boolean {
  return sel.ranges.some((r) => row >= r.top && row <= r.bottom && col >= r.left && col <= r.right);
}

/** The source pane's cursor moved: the cell there selected. */
function selectFromSource(head: number): void {
  const t = table();
  if (!t || head < t.place.from || head > t.place.to) return;
  const c = cellAtOffset(t.grid, head - t.place.from);
  if (!c) return;
  const r = { top: c.row, left: c.col, bottom: c.row, right: c.col };
  sel = { anchor: { row: c.row, col: c.col }, active: { row: c.row, col: c.col }, ranges: [grow(t.grid, r)] };
  render();
}

/** The active cell's text in the source pane, selected (for the source view). */
function showInSource(): void {
  const t = table();
  if (!t) return;
  const c = cellOf(t.grid, sel.active.row, sel.active.col);
  if (!c) return;
  const from = t.place.from + c.text.from;
  const to = t.place.from + c.text.to;
  view.dispatch({ selection: EditorSelection.range(from, to), scrollIntoView: true });
}

// ---------------------------------------------------------------- the session

function send(m: unknown): void {
  port?.postMessage(m);
}

/** The text to typeset: the working copy, with the cell being edited as its field has it. */
function candidate(): { text: string; place: Place } | null {
  const t = table();
  if (!t) return null;
  if (editing) {
    const r = setCellText(t.grid, editing.row, editing.col, editing.field.value);
    if (r.ok) {
      const text = applyReplacements(doc(), toWorking(t.place, r.replacements));
      const again = tableOf(text, paperPre);
      if (!('why' in again)) return { text, place: again.place };
    }
  }
  return { text: doc(), place: t.place };
}

function sendText(): void {
  if (!port || !link || gone) return;
  const c = candidate();
  if (!c) return;
  if (c.text === lastSentText) return;
  if (inflight !== null) {
    queued = true;
    return;
  }
  textId++;
  sent.set(textId, c);
  // keep a few: a result names its candidate
  for (const k of sent.keys()) if (k < textId - 8) sent.delete(k);
  lastSentText = c.text;
  inflight = textId;
  queued = false;
  send({ type: 'table-text', id: textId, text: c.text, table: { from: c.place.from, to: c.place.to, env: c.place.env }, packages: [...needs] });
}

function connect(p: MessagePort): void {
  port?.close();
  port = p;
  sent.clear();
  lastSentText = null;
  inflight = null;
  queued = false;
  newPane();
  p.onmessage = (e: MessageEvent) => receive(e.data as SessionMessage | TableLink | TableResult);
  p.start();
  const at = link ?? (st ? { file: st.file, version: st.version, from: st.from, to: st.to } : null);
  if (!at) return;
  send({ type: 'table-open', file: at.file, version: Math.max(1, at.version), from: at.from, to: at.to });
  send({ type: 'table-view', visible: !document.hidden });
}

function receive(m: SessionMessage | TableLink | TableResult): void {
  switch (m.type) {
    case 'table-link':
      linkMessage(m);
      return;
    case 'table':
      result(m);
      return;
    case 'page':
    case 'resources':
    case 'invalidated':
      pane?.receive(m);
      if (m.type === 'page') queueMicrotask(placeOverlay);
      return;
    case 'status':
      pane?.receive(m);
      if (m.phase === 'booting') statusWords.textContent = 'Starting: the paper is typeset up to the table…';
      else if (m.phase === 'typesetting') statusWords.textContent = 'Typesetting…';
      else if (m.phase === 'failed') {
        inflight = null;
        statusWords.textContent = 'The table cannot be typeset';
        say(`The table cannot be typeset: ${m.detail ?? 'the session stopped'}.`, 'error');
        waiting.textContent = m.detail ?? 'The table cannot be typeset.';
      }
      return;
    case 'diagnostics': {
      const first = m.items.find((d) => d.severity === 'error' || d.kind === 'internal');
      if (first) say(first.message.replace(/^table session: /, ''), first.severity === 'error' ? 'error' : 'warning');
      return;
    }
    default:
      return;
  }
}

function linkMessage(m: TableLink): void {
  if (m.state === 'gone') {
    gone = true;
    link = null;
    updatePending();
    say('The table is no longer in the paper: it was deleted in the main window, or replaced with the text around it. Your text is still here to copy; Apply is off.', 'error', [{ label: 'Close Without Applying', run: () => api.close(), id: 'table-discard' }]);
    return;
  }
  gone = false;
  link = { file: m.file, version: m.version, from: m.from, to: m.to };
  const paper = normalise(m.text);
  const mine = doc();
  if (applied !== null && paper === applied) {
    applied = null;
    base = paper;
    pending = ChangeSet.empty(paper.length);
    needs.clear();
    hideNotice();
    statusWords.textContent = 'Applied: one Undo in the main window takes it back';
    updatePending();
    sendText();
    return;
  }
  applied = null;
  if (conflict !== null) {
    conflict = paper;
    return;
  }
  const outcome = paperChanged(base, mine, pending, paper);
  base = paper;
  switch (outcome.kind) {
    case 'unchanged':
    case 'same':
      if (outcome.kind === 'same') pending = ChangeSet.empty(paper.length);
      break;
    case 'follow':
      pending = ChangeSet.empty(paper.length);
      takePaper(paper);
      break;
    case 'merged':
      view.dispatch({ changes: outcome.changes, annotations: [fromPaper.of(true), Transaction.addToHistory.of(false)] });
      pending = outcome.pending;
      say('The table was changed in the main window too: both changes are kept.', 'info');
      break;
    case 'conflict':
      conflict = paper;
      say('The table was changed in the main window where you have edits too.', 'warning', [
        { label: 'Keep Mine', run: keepMine, id: 'table-keep-mine' },
        { label: 'Take the Paper’s', run: takePapers, id: 'table-take-paper' },
      ]);
      break;
  }
  updatePending();
  lastSentText = null;
  sendText();
}

function keepMine(): void {
  if (conflict === null) return;
  base = conflict;
  conflict = null;
  pending = diffChanges(base, doc());
  hideNotice();
  updatePending();
}

function takePapers(): void {
  if (conflict === null) return;
  const paper = conflict;
  conflict = null;
  base = paper;
  pending = ChangeSet.empty(paper.length);
  takePaper(paper);
  hideNotice();
  updatePending();
}

function result(m: TableResult): void {
  lastResult = m;
  if (inflight === m.id) inflight = null;
  const c = sent.get(m.id);
  if (m.outcome === 'ok' && c) {
    waiting.hidden = true;
    const t = tableOf(c.text, paperPre);
    const measure: Measure = 'why' in t ? { ok: false, why: t.why } : cellBoxes(m.sync, m.tag, m.line, c.text, t.place, t.grid);
    const page = measure.ok ? measure.measured.page : 1;
    typeset = 'why' in t ? null : { id: m.id, text: c.text, table: t, measure, box: m.boxes[page - 1] ?? m.boxes[0] ?? null, line: m.line };
    statusWords.textContent = `Typeset in ${Math.round(m.ms.total)} ms${m.ms.from !== 'none' ? ` (from the paper’s ${m.ms.from === 'line' ? 'line' : m.ms.from} checkpoint)` : ''}${m.long ? `: the paper’s ${m.pages === 1 ? 'page' : `${m.pages} pages`}` : ''}`;
    if (!editing && notice.dataset['kind'] === 'tex') hideNotice();
  } else if (m.outcome === 'error') {
    const d = m.diagnostics.find((x) => x.severity === 'error') ?? m.diagnostics[0];
    const at = d?.line && d.at === 'table' ? ` (line ${d.line - m.line + 1} of the table)` : '';
    statusWords.textContent = 'TeX reports an error: the last good typesetting is shown';
    // a text typed in a cell and not written (refused: its notice says why) is not the table's: its error is not said over that notice
    const stale = !c || (c.text !== doc() && !editing);
    if (d && !stale) say(`${d.message}${at}`, 'error', [], 'tex');
  } else if (m.outcome === 'missing') {
    statusWords.textContent = 'The table is not typeset in the paper';
    waiting.hidden = false;
    waiting.textContent = 'The paper does not typeset this table (it is inside \\iffalse, or in a file the paper does not read).';
  }
  render();
  if (queued) sendText();
}

// ---------------------------------------------------------------- the typeset view

/** The canvas's margin round the table's page, px: room for the row and column strips. */
const CANVAS_MARGIN = 56;
/** The most a fitted table is drawn at: its strips (13 pt beyond it) stay inside the margin. */
const FIT_MAX = 2.5;
let pinned = false;

function newPane(): void {
  pane?.dispose();
  for (const c of [...canvasBox.children]) if (c !== waiting) c.remove();
  typeset = null;
  pinned = false;
  waiting.hidden = false;
  pane = createPreviewPane(
    {
      send: (m) => {
        if (m.type === 'resource') send(m);
      },
      reveal: () => undefined,
      pagesShown: (state) => {
        root.dataset['drawn'] = state;
        if (state === 'shown') requestAnimationFrame(() => {
          if (!pinned) {
            pinned = true;
            pinZoom();
          }
          placeOverlay();
          showZoom();
        });
      },
    },
    { zoom: 'fit-page', workers: 1, padding: CANVAS_MARGIN },
  );
  pane.mount(canvasBox);
}

interface Viewer {
  controller: { layout: { zoom: number }; setZoom(z: number | 'fit-page'): void };
}
function viewer(): Viewer | null {
  const el = canvasBox.querySelector('.tfv-root') as (HTMLElement & { texforgeViewer?: Viewer }) | null;
  return el?.texforgeViewer ?? null;
}
/** Fitted, but a small table not drawn larger than FIT_MAX (its strips in view). */
function pinZoom(): void {
  const v = viewer();
  if (v && v.controller.layout.zoom > FIT_MAX) v.controller.setZoom(FIT_MAX);
  showZoom();
}
function showZoom(): void {
  const z = viewer()?.controller.layout.zoom;
  zoomLabel.textContent = z ? `${Math.round(z * 100)}%` : '';
  zoomBox.hidden = shownView !== 'typeset';
  placeField();
}
zoomOutBtn.addEventListener('click', () => run('zoom-out'));
zoomInBtn.addEventListener('click', () => run('zoom-in'));
zoomFitBtn.addEventListener('click', () => run('zoom-fit'));
canvasBox.addEventListener('wheel', () => requestAnimationFrame(showZoom), { passive: true });
canvasBox.addEventListener('scroll', () => requestAnimationFrame(placeField), { passive: true, capture: true });
new ResizeObserver(() => requestAnimationFrame(placeField)).observe(canvasBox);

const overlay = s('svg', { class: 'tt-overlay', 'data-testid': 'table-overlay' });
const ovCells = s('g', { class: 'cells' });
const ovMatches = s('g', { class: 'matches' });
const ovSel = s('g', { class: 'sel' });
const ovPreview = s('g', { class: 'preview', 'data-testid': 'table-border-preview' });
const ovStrips = s('g', { class: 'strips' });
const ovDrop = s('g', { class: 'drop' });
overlay.append(ovCells, ovMatches, ovSel, ovPreview, ovStrips, ovDrop);

function pageEl(): HTMLElement | null {
  const m = typeset?.measure.ok ? typeset.measure.measured : null;
  return canvasBox.querySelector(`.tfv-page[data-index="${m ? m.page - 1 : 0}"]`);
}

function placeOverlay(): void {
  const page = pageEl();
  if (page && overlay.parentElement !== page) page.append(overlay);
  placeField();
}

function measured(): Measured | null {
  return typeset?.measure.ok ? typeset.measure.measured : null;
}

/** Whether the typeset table's grid has the working copy's rows and columns (else its boxes are stale). */
function measuredFits(g: Grid): boolean {
  const t = typeset?.table.grid;
  return !!t && t.rows.length === g.rows.length && t.columns === g.columns;
}

const rect = (r: Rect, attrs: Record<string, string> = {}): SVGRectElement => s('rect', { x: String(r[0]), y: String(r[1]), width: String(Math.max(0, r[2] - r[0])), height: String(Math.max(0, r[3] - r[1])), ...attrs });

/** The strips' size and gap from the table, PDF points. */
const STRIP = 9;
const STRIP_GAP = 4;
/** Half the width of a column edge's handle, in page points. */
const EDGE = 1.6;

function drawOverlay(): void {
  const m = measured();
  const g = grid();
  ovCells.replaceChildren();
  ovSel.replaceChildren();
  ovMatches.replaceChildren();
  ovStrips.replaceChildren();
  if (!m || !g || !typeset?.box) {
    overlay.setAttribute('hidden', '');
    return;
  }
  overlay.removeAttribute('hidden');
  const W = typeset.box[2] - typeset.box[0];
  const H = typeset.box[3] - typeset.box[1];
  overlay.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const fits = measuredFits(g);
  overlay.classList.toggle('stale', !fits);
  if (!fits) return;
  // each cell, to point at
  for (const [key, r] of m.cells) {
    const [row, col] = key.split(',').map(Number) as [number, number];
    ovCells.append(rect(r, { 'data-row': String(row), 'data-col': String(col), class: inSelection(row, col) ? 'on' : '' }));
  }
  // the selection's ranges, and its active cell
  for (const r of sel.ranges) {
    const b = rangeRect(m, r);
    if (b) ovSel.append(rect(b, { class: 'range' }));
  }
  const act = cellOf(g, sel.active.row, sel.active.col);
  const ab = act ? (m.cells.get(`${act.row},${act.col}`) ?? rangeRect(m, cellRange(act))) : null;
  if (ab) ovSel.append(rect(ab, { class: 'active', 'data-testid': 'table-active-cell' }));
  // find's matches
  matches.forEach((x, k) => {
    const b = m.cells.get(`${x.row},${x.col}`);
    if (b) ovMatches.append(rect(b, { class: k === matchAt ? 'match now' : 'match' }));
  });
  // the strips: a column's above the table, a row's to its left
  const t = m.table;
  const rows = new Set(selectedRows());
  const cols = new Set(selectedColumns());
  m.columns.forEach((c, k) => {
    const g2 = s('g', { 'data-strip': 'column', 'data-index': String(k), class: cols.has(k) ? 'on' : '' });
    g2.append(rect([c[0], t[1] - STRIP_GAP - STRIP, c[2], t[1] - STRIP_GAP]));
    const label = s('text', { x: String((c[0] + c[2]) / 2), y: String(t[1] - STRIP_GAP - 2.4) });
    label.textContent = columnName(k);
    g2.append(label);
    ovStrips.append(g2);
  });
  // each column's right edge, in its strip: dragged, the column's width (stage 7 `dragColumnWidth`)
  if (!g.uncounted && g.table.begin !== null)
    m.columns.forEach((c, k) => {
      if (c[2] - c[0] < 0.5) return;
      ovStrips.append(rect([c[2] - EDGE, t[1] - STRIP_GAP - STRIP, c[2] + EDGE, t[1] - STRIP_GAP], { class: 'edge', 'data-edge': String(k), 'data-testid': `table-edge-${k}` }));
    });
  m.rows.forEach((b, k) => {
    const g2 = s('g', { 'data-strip': 'row', 'data-index': String(k), class: rows.has(k) ? 'on' : '' });
    g2.append(rect([t[0] - STRIP_GAP - STRIP, b[1], t[0] - STRIP_GAP, b[3]]));
    const label = s('text', { x: String(t[0] - STRIP_GAP - STRIP / 2), y: String((b[1] + b[3]) / 2 + 2.2) });
    label.textContent = String(k + 1);
    g2.append(label);
    ovStrips.append(g2);
  });
}

/** The page point under a client point. */
function pagePoint(e: { clientX: number; clientY: number }): [number, number] | null {
  const page = pageEl();
  if (!page || !typeset?.box) return null;
  const r = page.getBoundingClientRect();
  const W = typeset.box[2] - typeset.box[0];
  const H = typeset.box[3] - typeset.box[1];
  return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
}

/** A drag of a row's or a column's strip: where it would go, drawn; dropped, moved. */
let stripDrag: { kind: 'row' | 'column'; first: number; count: number; start: [number, number]; moved: boolean; to: number } | null = null;
/** A drag over cells: the range grows. */
let cellDrag = false;
/** A drag of a column's right edge: its width in TeX points at the start and now. */
let edgeDrag: { col: number; start: number; width: number; now: number; moved: boolean } | null = null;

overlay.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const g = grid();
  const m = measured();
  if (!g || !m) return;
  const edge = (e.target as Element).closest('[data-edge]');
  const p0 = pagePoint(e);
  if (edge && p0) {
    e.preventDefault();
    e.stopPropagation();
    const col = Number(edge.getAttribute('data-edge'));
    const measures = columnMeasures(g);
    const me = measures?.find((x) => x.col === col);
    if (!me) {
      say('Column width: the typeset table is not the window’s yet (or the column has no cell of its own); type its width in the Inspector.', 'warning');
      return;
    }
    edgeDrag = { col, start: p0[0], width: me.paragraph ?? me.content, now: me.paragraph ?? me.content, moved: false };
    overlay.setPointerCapture(e.pointerId);
    return;
  }
  const strip = (e.target as Element).closest('[data-strip]');
  if (strip) {
    e.preventDefault();
    e.stopPropagation();
    const kind = strip.getAttribute('data-strip') as 'row' | 'column';
    const k = Number(strip.getAttribute('data-index'));
    const selectedLines = kind === 'row' ? selectedRows() : selectedColumns();
    const whole = kind === 'row' ? primary().left === 0 && primary().right === g.columns - 1 : primary().top === 0 && primary().bottom === g.rows.length - 1;
    if (e.shiftKey) {
      if (kind === 'row') selectRows(sel.anchor.row, k);
      else selectColumns(sel.anchor.col, k);
      return;
    }
    if (!(whole && selectedLines.includes(k)) || e.metaKey || e.ctrlKey) {
      if (kind === 'row') selectRows(k, k, e.metaKey || e.ctrlKey);
      else selectColumns(k, k, e.metaKey || e.ctrlKey);
    }
    const lines = kind === 'row' ? selectedRows() : selectedColumns();
    const contiguous = lines.length > 0 && lines[lines.length - 1]! - lines[0]! === lines.length - 1;
    const p = pagePoint(e);
    if (contiguous && p) {
      stripDrag = { kind, first: lines[0]!, count: lines.length, start: p, moved: false, to: lines[0]! };
      overlay.setPointerCapture(e.pointerId);
    }
    return;
  }
  const p = pagePoint(e);
  const at = p ? slotAt(m, p[0], p[1]) : null;
  if (!at) return;
  e.preventDefault();
  views.focus();
  if (painterOn()) {
    borders.paintAt(p!, m, g, e.altKey);
    return;
  }
  select(at, { extend: e.shiftKey, add: (e.metaKey || e.ctrlKey) && !e.shiftKey });
  cellDrag = true;
  overlay.setPointerCapture(e.pointerId);
});

overlay.addEventListener('pointermove', (e) => {
  const m = measured();
  const g = grid();
  if (!m || !g) return;
  const p = pagePoint(e);
  if (!p) return;
  if (edgeDrag) {
    const dx = p[0] - edgeDrag.start;
    if (Math.abs(dx) > 1) edgeDrag.moved = true;
    // page points (bp) to TeX's points
    edgeDrag.now = Math.max(2, edgeDrag.width + (dx * 72.27) / 72);
    drawEdge(m, g, p[0]);
    return;
  }
  if (painterOn() && !cellDrag && !stripDrag) {
    borders.hoverAt(p, m, g);
    return;
  }
  if (stripDrag) {
    const d = stripDrag.kind === 'row' ? p[1] - stripDrag.start[1] : p[0] - stripDrag.start[0];
    if (Math.abs(d) > 3) stripDrag.moved = true;
    if (!stripDrag.moved) return;
    const bands = stripDrag.kind === 'row' ? m.rows.map((b) => [b[1], b[3]] as const) : m.columns.map((c) => [c[0], c[2]] as const);
    const v = stripDrag.kind === 'row' ? p[1] : p[0];
    // the boundary nearest the pointer: the lines go before line `to`
    let to = 0;
    let best = Infinity;
    for (let k = 0; k <= bands.length; k++) {
      const edge = k < bands.length ? bands[k]![0] : bands[bands.length - 1]![1];
      if (Math.abs(v - edge) < best) [best, to] = [Math.abs(v - edge), k];
    }
    stripDrag.to = to;
    drawDrop(m);
    return;
  }
  if (cellDrag) {
    const at = slotAt(m, p[0], p[1]);
    if (at && (at.row !== sel.active.row || at.col !== sel.active.col)) {
      const c = cellOf(g, at.row, at.col);
      const active = c ? { row: c.row, col: c.col } : at;
      sel = { anchor: sel.anchor, active, ranges: [...sel.ranges.slice(0, -1), rangeFrom(g, sel.anchor, active)] };
      render();
    }
  }
});

function drawDrop(m: Measured): void {
  ovDrop.replaceChildren();
  if (!stripDrag?.moved) return;
  const t = m.table;
  if (stripDrag.kind === 'row') {
    const y = stripDrag.to < m.rows.length ? m.rows[stripDrag.to]![1] : m.rows[m.rows.length - 1]![3];
    ovDrop.append(s('line', { x1: String(t[0] - STRIP_GAP - STRIP), x2: String(t[2]), y1: String(y), y2: String(y), 'data-testid': 'table-drop-line' }));
  } else {
    const x = stripDrag.to < m.columns.length ? m.columns[stripDrag.to]![0] : m.columns[m.columns.length - 1]![2];
    ovDrop.append(s('line', { y1: String(t[1] - STRIP_GAP - STRIP), y2: String(t[3]), x1: String(x), x2: String(x), 'data-testid': 'table-drop-line' }));
  }
}

/** The dragged edge's line and the width it would write. */
function drawEdge(m: Measured, g: Grid, x: number): void {
  ovDrop.replaceChildren();
  if (!edgeDrag?.moved) return;
  const t = m.table;
  const { unit } = widthUnit(g);
  ovDrop.append(s('line', { x1: String(x), x2: String(x), y1: String(t[1] - STRIP_GAP - STRIP), y2: String(t[3]), 'data-testid': 'table-edge-line' }));
  const label = s('text', { x: String(x + 2), y: String(t[1] - STRIP_GAP - STRIP - 2), class: 'edge-label' });
  label.textContent = formatLength(edgeDrag.now, unit, paperMetrics());
  ovDrop.append(label);
}

overlay.addEventListener('pointerup', () => {
  const ed = edgeDrag;
  edgeDrag = null;
  if (ed) {
    ovDrop.replaceChildren();
    const g = grid();
    if (ed.moved && g) {
      const o = layoutOptions(g);
      edit('Column Width', (gg) => dragColumnWidth(gg, ed.col, ed.now, { ...(o.measures ? { measures: o.measures } : {}), unit: o.unit, metrics: o.metrics }));
    }
    return;
  }
  cellDrag = false;
  const d = stripDrag;
  stripDrag = null;
  ovDrop.replaceChildren();
  if (!d?.moved) return;
  moveLines(d.kind, d.first, d.count, d.to);
});

/** Rows or columns `first`..`first + count − 1` moved to go before line `to` (of the table as it is). */
function moveLines(kind: 'row' | 'column', first: number, count: number, to: number): void {
  if (to >= first && to <= first + count) return;
  const dest = to > first ? to - count : to;
  if (kind === 'row')
    edit(count > 1 ? 'Move Rows' : 'Move Row', (g) => moveRows(g, first, first + count - 1, dest, editOptions()), () => selectRows(dest, dest + count - 1));
  else edit(count > 1 ? 'Move Columns' : 'Move Column', (g) => moveColumns(g, first, first + count - 1, dest, editOptions()), () => selectColumns(dest, dest + count - 1));
}

overlay.addEventListener('dblclick', (e) => {
  if ((e.target as Element).closest('[data-strip]') || painterOn()) return;
  const m = measured();
  const p = pagePoint(e);
  const at = m && p ? slotAt(m, p[0], p[1]) : null;
  if (at) beginEdit(null);
});

overlay.addEventListener('contextmenu', (e) => {
  const m = measured();
  const p = pagePoint(e);
  const at = m && p ? slotAt(m, p[0], p[1]) : null;
  if (at && !inSelection(at.row, at.col)) select(at);
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY);
});

// ---------------------------------------------------------------- the source grid

function drawGrid(): void {
  const g = grid();
  gridBox.replaceChildren();
  if (!g) {
    gridBox.append(h('div', { class: 'tt-why' }, 'why' in cur ? cur.why : 'The table cannot be read.'));
    return;
  }
  const tbl = h('table', { class: 'tt-sg', 'data-testid': 'table-source-grid' });
  // the table's rules, drawn as the cells' borders
  const bmap = borders.map(g);
  const head = h('tr', {}, h('th', { class: 'corner', title: 'Select All' }));
  const rows = new Set(selectedRows());
  const cols = new Set(selectedColumns());
  for (let c = 0; c < g.columns; c++) head.append(h('th', { class: `colh${cols.has(c) ? ' on' : ''}`, 'data-strip': 'column', 'data-index': String(c), draggable: 'true' }, columnName(c)));
  tbl.append(head);
  g.rows.forEach((gr, r) => {
    const tr = h('tr', { class: gr.shown ? 'shown' : gr.section !== 'body' ? `section-${gr.section}` : '' });
    tr.append(h('th', { class: `rowh${rows.has(r) ? ' on' : ''}`, 'data-strip': 'row', 'data-index': String(r), draggable: 'true', ...(gr.shown ? { title: gr.shown } : {}) }, String(r + 1)));
    for (let c = 0; c < g.columns; c++) {
      const sl = g.slots[r]?.[c];
      // a multicolumn's other slots are in its box (colspan); a row's own cell under a multirow is a box of its own
      let cell = sl?.kind === 'cell' ? sl.cell : sl?.kind === 'covered' ? sl.own : null;
      if (sl?.kind === 'spanned' || (sl?.kind === 'covered' && sl.own && sl.own.col !== c)) continue;
      if (cell && cell.col !== c) cell = null;
      if (!cell) {
        const words = sl?.kind === 'covered' ? `Under the \\multirow of row ${sl.by.row + 1}: no cell of its own` : 'No cell: the row ends before this column';
        tr.append(h('td', { class: `absent${inSelection(r, c) ? ' on' : ''}`, 'data-row': String(r), 'data-col': String(c), title: words }));
        continue;
      }
      const text = cellText(g, cell.row, cell.col) ?? '';
      const td = h('td', { 'data-row': String(cell.row), 'data-col': String(cell.col), class: `${inSelection(cell.row, cell.col) ? 'on' : ''}${sel.active.row === cell.row && sel.active.col === cell.col ? ' active' : ''}` }, text);
      if (cell.colSpan > 1) td.setAttribute('colspan', String(cell.colSpan));
      if (cell.colSpan > 1 || cell.rowSpan > 1) {
        td.classList.add('merged');
        td.title = [cell.colSpan > 1 ? `\\multicolumn over ${cell.colSpan} columns` : '', cell.rowSpan > 1 ? `\\multirow over ${cell.rowSpan} rows` : ''].filter(Boolean).join(', ');
      }
      if (sl?.kind === 'covered') td.classList.add('covered');
      const b = bmap;
      if (b) {
        if (b.h[r]?.[c]) td.classList.add('bt');
        if (b.h[r + 1]?.[c] && r === g.rows.length - 1) td.classList.add('bb');
        if (b.v[r]?.[c]) td.classList.add('bl');
        if (b.v[r]?.[c + cell.colSpan] && c + cell.colSpan === g.columns) td.classList.add('br');
      }
      if (matches.some((x) => x.row === cell!.row && x.col === cell!.col)) td.classList.add('match');
      tr.append(td);
    }
    tbl.append(tr);
  });
  gridBox.append(tbl);
}

let gridDrag = false;
gridBox.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const t = e.target as HTMLElement;
  if (t.closest('.corner')) {
    selectAll();
    return;
  }
  const strip = t.closest('[data-strip]');
  if (strip) {
    const k = Number(strip.getAttribute('data-index'));
    const add = e.metaKey || e.ctrlKey;
    if (strip.getAttribute('data-strip') === 'row') e.shiftKey ? selectRows(sel.anchor.row, k) : selectRows(k, k, add);
    else e.shiftKey ? selectColumns(sel.anchor.col, k) : selectColumns(k, k, add);
    return;
  }
  const td = t.closest('td[data-row]');
  if (!td) return;
  e.preventDefault();
  views.focus();
  const at = { row: Number(td.getAttribute('data-row')), col: Number(td.getAttribute('data-col')) };
  select(at, { extend: e.shiftKey, add: (e.metaKey || e.ctrlKey) && !e.shiftKey });
  gridDrag = true;
});
gridBox.addEventListener('pointerover', (e) => {
  if (!gridDrag) return;
  const td = (e.target as HTMLElement).closest('td[data-row]');
  const g = grid();
  if (!td || !g) return;
  const at = { row: Number(td.getAttribute('data-row')), col: Number(td.getAttribute('data-col')) };
  if (at.row === sel.active.row && at.col === sel.active.col) return;
  sel = { anchor: sel.anchor, active: at, ranges: [...sel.ranges.slice(0, -1), rangeFrom(g, sel.anchor, at)] };
  render();
});
window.addEventListener('pointerup', () => (gridDrag = false));
gridBox.addEventListener('dblclick', (e) => {
  if ((e.target as HTMLElement).closest('td[data-row]')) beginEdit(null);
});
gridBox.addEventListener('contextmenu', (e) => {
  const td = (e.target as HTMLElement).closest('td[data-row]');
  if (td) {
    const at = { row: Number(td.getAttribute('data-row')), col: Number(td.getAttribute('data-col')) };
    if (!inSelection(at.row, at.col)) select(at);
  }
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY);
});
// a row or column header dragged to another: moved there
let headerDrag: { kind: 'row' | 'column'; first: number; count: number } | null = null;
gridBox.addEventListener('dragstart', (e) => {
  const strip = (e.target as HTMLElement).closest('[data-strip]');
  if (!strip) return;
  const kind = strip.getAttribute('data-strip') as 'row' | 'column';
  const lines = kind === 'row' ? selectedRows() : selectedColumns();
  const k = Number(strip.getAttribute('data-index'));
  const run = lines.includes(k) && lines[lines.length - 1]! - lines[0]! === lines.length - 1 ? lines : [k];
  headerDrag = { kind, first: run[0]!, count: run.length };
  e.dataTransfer?.setData('text/plain', '');
});
gridBox.addEventListener('dragover', (e) => {
  if (headerDrag && (e.target as HTMLElement).closest(`[data-strip="${headerDrag.kind}"]`)) e.preventDefault();
});
gridBox.addEventListener('drop', (e) => {
  const d = headerDrag;
  headerDrag = null;
  const strip = (e.target as HTMLElement).closest('[data-strip]');
  if (!d || !strip || strip.getAttribute('data-strip') !== d.kind) return;
  e.preventDefault();
  const k = Number(strip.getAttribute('data-index'));
  const r = (strip as HTMLElement).getBoundingClientRect();
  const after = d.kind === 'row' ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
  moveLines(d.kind, d.first, d.count, after ? k + 1 : k);
});

// ---------------------------------------------------------------- the cell's field

/** Where a cell is on the screen in the view shown, relative to the views' box; null when not shown. */
function cellClient(row: number, col: number): { left: number; top: number; width: number; height: number } | null {
  const box = views.getBoundingClientRect();
  if (shownView === 'grid') {
    const td = gridBox.querySelector(`td[data-row="${row}"][data-col="${col}"]`);
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { left: r.left - box.left, top: r.top - box.top, width: r.width, height: r.height };
  }
  if (shownView !== 'typeset') return null;
  const m = measured();
  const g = grid();
  const page = pageEl();
  if (!m || !g || !page || !typeset?.box) return null;
  const c = cellOf(g, row, col);
  const b = c ? (m.cells.get(`${c.row},${c.col}`) ?? rangeRect(m, cellRange(c))) : null;
  if (!b) return null;
  const pr = page.getBoundingClientRect();
  const W = typeset.box[2] - typeset.box[0];
  const H = typeset.box[3] - typeset.box[1];
  const sx = pr.width / W;
  const sy = pr.height / H;
  return { left: pr.left - box.left + b[0] * sx, top: pr.top - box.top + b[1] * sy, width: (b[2] - b[0]) * sx, height: (b[3] - b[1]) * sy };
}

function placeField(): void {
  if (!editing) return;
  const c = cellClient(editing.row, editing.col);
  const f = editing.field;
  if (!c) {
    f.style.left = '12px';
    f.style.top = '12px';
    f.style.minWidth = '200px';
    return;
  }
  f.style.left = `${Math.round(c.left - 2)}px`;
  f.style.top = `${Math.round(c.top - 2)}px`;
  f.style.minWidth = `${Math.max(60, Math.round(c.width + 4))}px`;
  f.style.minHeight = `${Math.max(22, Math.round(c.height + 4))}px`;
  growField();
}

function growField(): void {
  if (!editing) return;
  const f = editing.field;
  f.style.width = '0px';
  f.style.width = `${Math.min(views.clientWidth - 24, f.scrollWidth + 6)}px`;
  f.style.height = '0px';
  f.style.height = `${f.scrollHeight}px`;
}

/** Edit the active cell in a field over it: with `typed` its text starts as that (a key typed), else as the cell's source. */
function beginEdit(typed: string | null): void {
  const g = grid();
  if (!g || shownView === 'source') return;
  commitEdit();
  const c = cellOf(g, sel.active.row, sel.active.col);
  const sl = g.slots[sel.active.row]?.[sel.active.col];
  if (g.rows[sel.active.row]?.shown) {
    say(`Row ${sel.active.row + 1} is not edited here: ${g.rows[sel.active.row]!.shown}.`, 'warning');
    return;
  }
  const original = c ? (cellText(g, c.row, c.col) ?? '') : '';
  if (!c && sl?.kind !== 'absent') return;
  const field = h('textarea', { class: 'tt-field', 'data-testid': 'table-field', spellcheck: 'false', rows: '1', wrap: 'off' });
  field.value = typed ?? original;
  editing = { row: c ? c.row : sel.active.row, col: c ? c.col : sel.active.col, original, field };
  views.append(field);
  placeField();
  field.focus();
  if (typed === null) field.select();
  else field.setSelectionRange(field.value.length, field.value.length);
  field.addEventListener('input', () => {
    growField();
    cellSrc.value = field.value;
    sendText();
  });
  field.addEventListener('keydown', (e) => fieldKey(e, field));
  field.addEventListener('blur', () => {
    // a click elsewhere in the window commits (Esc has already cancelled)
    setTimeout(() => {
      if (editing?.field === field && document.activeElement !== field) commitEdit();
    }, 0);
  });
  render();
}

function fieldKey(e: KeyboardEvent, field: HTMLTextAreaElement): void {
  if (e.isComposing) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    cancelEdit();
    views.focus();
  } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    commitEdit();
    move(e.metaKey || e.ctrlKey ? 0 : 1, 0);
    views.focus();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    commitEdit();
    tab(e.shiftKey ? -1 : 1);
    views.focus();
  } else if (e.key === 'Enter') {
    // ⇧Return or ⌥Return: a line break in the cell's source
    e.preventDefault();
    const a = field.selectionStart;
    field.setRangeText('\n', a, field.selectionEnd, 'end');
    field.dispatchEvent(new Event('input'));
  }
}

function commitEdit(): void {
  const e = editing;
  if (!e) return;
  editing = null;
  e.field.remove();
  if (e.field.value !== e.original) writeCell(e.row, e.col, e.field.value);
  else sendText();
  render();
}

function cancelEdit(): void {
  const e = editing;
  if (!e) return;
  editing = null;
  e.field.remove();
  lastSentText = null;
  sendText();
  render();
}

// the cell bar's field: the active cell's source, edited there too
cellSrc.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    writeCell(sel.active.row, sel.active.col, cellSrc.value);
    views.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    render();
    views.focus();
  }
});

// ---------------------------------------------------------------- keys

function move(dr: number, dc: number, extend = false): void {
  const g = grid();
  if (!g) return;
  const to = moveCell(g, sel.active, dr, dc);
  if (extend) {
    sel = { anchor: sel.anchor, active: to, ranges: [...sel.ranges.slice(0, -1), rangeFrom(g, sel.anchor, to)] };
    render();
  } else select(to);
  scrollToActive();
}

function tab(dir: 1 | -1): void {
  const g = grid();
  if (!g) return;
  const to = tabCell(g, sel.active, dir);
  if (to) {
    select(to);
    scrollToActive();
    return;
  }
  // Tab past the last cell: a new row below, as in a word processor's table
  if (dir === 1 && g.rows.length > 0) {
    const last = g.rows.length - 1;
    edit('Insert Row', (gg) => insertRows(gg, last + 1, 1, { ...editOptions(), side: 'below' }), () => select({ row: last + 1, col: 0 }));
  }
}

function scrollToActive(): void {
  if (shownView === 'grid') gridBox.querySelector('td.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

views.addEventListener('keydown', (e) => {
  if (editing || e.target !== views) return;
  if (shownView === 'source') return;
  const mod = mac ? e.metaKey : e.ctrlKey;
  switch (e.key) {
    case 'ArrowUp':
    case 'ArrowDown':
    case 'ArrowLeft':
    case 'ArrowRight': {
      e.preventDefault();
      const g = grid();
      if (!g) return;
      const far = mod;
      const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key] as [number, number];
      if (far) move(d[0] * g.rows.length, d[1] * g.columns, e.shiftKey);
      else move(d[0], d[1], e.shiftKey);
      return;
    }
    case 'Tab':
      e.preventDefault();
      tab(e.shiftKey ? -1 : 1);
      return;
    case 'Enter':
      e.preventDefault();
      if (e.shiftKey) move(-1, 0);
      else beginEdit(null);
      return;
    case 'F2':
      e.preventDefault();
      beginEdit(null);
      return;
    case 'Escape':
      if (painterOn()) {
        e.preventDefault();
        borders.setPainter(false);
      } else if (!findBar.hidden) {
        e.preventDefault();
        closeFind();
      }
      return;
    case 'Backspace':
    case 'Delete':
      e.preventDefault();
      clearSelection();
      return;
    case 'Home':
      e.preventDefault();
      move(0, -10_000, e.shiftKey);
      return;
    case 'End':
      e.preventDefault();
      move(0, 10_000, e.shiftKey);
      return;
    default:
      break;
  }
  if (mod && e.key.toLowerCase() === 'a' && !e.shiftKey) {
    e.preventDefault();
    selectAll();
    return;
  }
  // a printable key starts an edit with it, as in a spreadsheet
  if (!mod && !e.altKey && e.key.length === 1 && !e.isComposing) {
    e.preventDefault();
    beginEdit(e.key);
  }
});

// ---------------------------------------------------------------- the clipboard

function clipboardHere(e: Event): boolean {
  const a = document.activeElement;
  return !editing && shownView !== 'source' && (a === views || a === document.body) && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement);
}

document.addEventListener('copy', (e) => {
  if (!clipboardHere(e)) return;
  const g = grid();
  if (!g || !e.clipboardData) return;
  e.preventDefault();
  const b = copyBlock(g, primary());
  e.clipboardData.setData('text/plain', b.tsv);
  e.clipboardData.setData('text/html', b.html);
  statusSel.textContent = `Copied ${rangeWords(primary())}`;
});

document.addEventListener('cut', (e) => {
  if (!clipboardHere(e)) return;
  const g = grid();
  if (!g || !e.clipboardData) return;
  e.preventDefault();
  const b = copyBlock(g, primary());
  e.clipboardData.setData('text/plain', b.tsv);
  e.clipboardData.setData('text/html', b.html);
  const r = primary();
  edit('Cut', (gg) => clearRange(gg, r));
});

document.addEventListener('paste', (e) => {
  if (!clipboardHere(e) || !e.clipboardData) return;
  e.preventDefault();
  const html = e.clipboardData.getData('text/html');
  const text = e.clipboardData.getData('text/plain');
  const read = readClipboard({ ...(html ? { html } : {}), ...(text ? { text } : {}) });
  if (!read.ok) {
    say(`Paste: ${read.why}.`, 'warning');
    return;
  }
  pasteInto(read.block, read.notices);
});

/** A block written at the selection (a single cell: from it, growing the table when the block is larger). */
function pasteInto(block: Block, notices: readonly string[] = []): void {
  const target = primary();
  const rows = block.cells.length;
  const cols = Math.max(0, ...block.cells.map((r) => r.length));
  const ok = edit('Paste', (g) => pasteBlock(g, target, block, editOptions()), () => selectRange({ top: target.top, left: target.left, bottom: target.top + Math.max(rows, 1) - 1, right: target.left + Math.max(cols, 1) - 1 }));
  if (ok && notices.length > 0) say(notices.join(' '), 'info');
}

// ---------------------------------------------------------------- commands

function clearSelection(): void {
  const ranges = [...sel.ranges];
  edit('Clear', chain(ranges.map((r) => (g: Grid) => clearRange(g, r))));
}

function rangeWords(r: CellRange): string {
  const n = (r.bottom - r.top + 1) * (r.right - r.left + 1);
  return n === 1 ? `${columnName(r.left)}${r.top + 1}` : `${columnName(r.left)}${r.top + 1}:${columnName(r.right)}${r.bottom + 1}`;
}

function insertRowsCmd(side: 'above' | 'below'): void {
  const rows = selectedRows();
  if (rows.length === 0) return;
  // as many rows as are selected, above the first or below the last: the first new one becomes row `at`
  const at = side === 'above' ? rows[0]! : rows[rows.length - 1]! + 1;
  const n = rows.length;
  edit(n > 1 ? `Insert ${n} Rows` : 'Insert Row', (g) => insertRows(g, at, n, { ...editOptions(), side }), () => selectRows(at, at + n - 1));
}

function insertColumnsCmd(side: 'left' | 'right'): void {
  const cols = selectedColumns();
  if (cols.length === 0) return;
  const at = side === 'left' ? cols[0]! : cols[cols.length - 1]! + 1;
  const n = cols.length;
  edit(n > 1 ? `Insert ${n} Columns` : 'Insert Column', (g) => insertColumns(g, at, n, { ...editOptions(), side }), () => selectColumns(at, at + n - 1));
}

/** Runs of neighbours in a sorted list, the last first (deleted from the bottom up, the others stay where they are). */
function runs(xs: readonly number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const x of xs) {
    const last = out[out.length - 1];
    if (last && x === last[1] + 1) last[1] = x;
    else out.push([x, x]);
  }
  return out.reverse();
}

function deleteRowsCmd(): void {
  const rows = selectedRows();
  edit(rows.length > 1 ? 'Delete Rows' : 'Delete Row', chain(runs(rows).map(([a, b]) => (g: Grid) => deleteRows(g, a, b, editOptions()))));
}

function deleteColumnsCmd(): void {
  const cols = selectedColumns();
  edit(cols.length > 1 ? 'Delete Columns' : 'Delete Column', chain(runs(cols).map(([a, b]) => (g: Grid) => deleteColumns(g, a, b, editOptions()))));
}

/** Merge Cells: the primary range as one cell (across a row: \multicolumn; down a column: \multirow; a block: both). */
function mergeCmd(): void {
  const r = primary();
  const g = grid();
  if (!g) return;
  if (r.top === r.bottom && r.left === r.right) {
    say('Merge Cells: select two cells or more first.', 'info');
    return;
  }
  // across a row \multicolumn, down a column \multirow, a block both (packages/tables structure.ts)
  edit('Merge Cells', (gg) => mergeRange(gg, r, { types: editOptions().types }), () => select({ row: r.top, col: r.left }));
}

function splitCmd(): void {
  const at = { ...sel.active };
  const c = grid() ? cellOf(grid()!, at.row, at.col) : null;
  const start = c ? { row: c.row, col: c.col } : at;
  edit('Split Cell', (g) => splitMerged(g, start.row, start.col), () => select(start));
}

function alignCmd(a: ColumnAlignment): void {
  const cols = selectedColumns();
  edit('Align', chain(cols.map((c) => (g: Grid) => alignColumn(g, c, a))));
}

const STYLE_WORDS: Record<'bold' | 'italic' | 'smallcaps', string> = { bold: 'Bold', italic: 'Italic', smallcaps: 'Small Capitals' };

/** Format → Bold, Italic, Small Capitals: the selected cells in the style, or out of it when the active cell has it. */
function styleCmd(st: 'bold' | 'italic' | 'smallcaps'): void {
  const g = grid();
  if (!g) return;
  const refs = cellsIn(g, sel.ranges);
  const types = editOptions().types;
  const words = STYLE_WORDS[st];
  if (lookOf(g, sel.active.row, sel.active.col).style === st) edit(`No ${words}`, (gg) => unstyleCells(gg, refs, st, { types }));
  else edit(words, (gg) => styleCells(gg, refs, st, { types }));
}

/** Format → Turn Text Upward: the selected cells turned (\rotatebox{90}, or makecell's \rothead where the paper uses it), or upright again. */
function turnCmd(): void {
  const g = grid();
  if (!g) return;
  const refs = cellsIn(g, sel.ranges);
  const types = editOptions().types;
  if (lookOf(g, sel.active.row, sel.active.col).turned) edit('Upright', (gg) => unrotateCells(gg, refs, { types }));
  else edit('Turn Text Upward', (gg) => rotateCells(gg, refs, { types, preamble: paperPre }));
}

/** The Inspector shown at a tab, a field of it focused. */
function showInInspector(tab: 'cell' | 'table', testid: string): void {
  if (!inspectorOn) run('inspector');
  inspector.show(tab);
  const f = inspector.element.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  if (f) f.focus();
  else say(tab === 'table' ? 'The table is in no float, so it has no caption here.' : 'Notes go in a tabular, tabular* or tabularx (threeparttable).', 'info');
}

function stripesNow(): boolean {
  const p = aroundPlace();
  try {
    return !!p && stripesOf(p) !== null;
  } catch {
    return false;
  }
}

function headNow(): boolean {
  const g = grid();
  try {
    return !!g && LONG_TABLES.has(g.table.env) && longtableParts(g).markers.some((m) => m.kind === 'endhead');
  } catch {
    return false;
  }
}

function sortCmd(descending: boolean): void {
  const col = sel.active.col;
  const rows = primary();
  const g = grid();
  if (!g) return;
  const header = headerRows(g);
  const only: [number, number] | undefined = rows.bottom > rows.top && (rows.top > header || rows.bottom < g.rows.length - 1) ? [rows.top, rows.bottom] : undefined;
  edit(descending ? 'Sort Descending' : 'Sort Ascending', (gg) => sortByKeys(gg, [{ col, descending }], { ...(only ? { rows: only } : {}), locale: navigator.language }));
}

function fillCmd(kind: 'down' | 'right' | 'series'): void {
  const r = primary();
  if (kind === 'down') edit('Fill Down', (g) => fillDown(g, r, editOptions()));
  else if (kind === 'right') edit('Fill Right', (g) => fillRight(g, r, editOptions()));
  else edit('Fill Series', (g) => fillSeries(g, r, r.bottom > r.top ? 'down' : 'right', editOptions()));
}

function run(c: TableCommand, byKey = false): void {
  // the source pane's own keys, when it has the focus
  const inSource = shownView === 'source' && view.hasFocus;
  const inField = editing !== null && document.activeElement === editing.field;
  const inInput = document.activeElement instanceof HTMLInputElement || (document.activeElement instanceof HTMLTextAreaElement && !inField);
  if (c.startsWith('convert-')) {
    convertCmd(envOfSlug(c.slice(8) as ConvertSlug) as TableEnv);
    return;
  }
  switch (c) {
    case 'apply':
      void doApply(false);
      return;
    case 'apply-close':
      void doApply(true);
      return;
    case 'revert':
      revert();
      return;
    case 'undo':
      if (inField || inInput) document.execCommand('undo');
      else {
        commitEdit();
        undo(view);
      }
      return;
    case 'redo':
      if (inField || inInput) document.execCommand('redo');
      else redo(view);
      return;
    case 'zoom-in':
      pane?.command('zoom-in');
      requestAnimationFrame(showZoom);
      return;
    case 'zoom-out':
      pane?.command('zoom-out');
      requestAnimationFrame(showZoom);
      return;
    case 'zoom-fit':
      pane?.command('zoom-fit-page');
      requestAnimationFrame(pinZoom);
      return;
    case 'zoom-actual':
      viewer()?.controller.setZoom(1);
      requestAnimationFrame(showZoom);
      return;
    case 'view-typeset':
      setView('typeset');
      return;
    case 'view-grid':
      setView('grid');
      return;
    case 'view-source':
      setView('source');
      return;
    case 'inspector':
      inspectorOn = !inspectorOn;
      body.classList.toggle('no-side', !inspectorOn);
      sendMenu();
      return;
    case 'find':
    case 'replace':
      openFind(c === 'replace');
      return;
    case 'select-all':
      if (inSource || inField || inInput) document.execCommand('selectAll');
      else selectAll();
      return;
    case 'delete':
      clearSelection();
      return;
    case 'fill-down':
      if (byKey && (inField || inInput || inSource)) return;
      fillCmd('down');
      return;
    case 'fill-right':
      if (byKey && (inField || inInput || inSource)) return;
      fillCmd('right');
      return;
    case 'fill-series':
      fillCmd('series');
      return;
    case 'insert-row-above':
      insertRowsCmd('above');
      return;
    case 'insert-row-below':
      insertRowsCmd('below');
      return;
    case 'insert-column-left':
      insertColumnsCmd('left');
      return;
    case 'insert-column-right':
      insertColumnsCmd('right');
      return;
    case 'delete-rows':
      deleteRowsCmd();
      return;
    case 'delete-columns':
      deleteColumnsCmd();
      return;
    case 'merge':
      mergeCmd();
      return;
    case 'split':
      splitCmd();
      return;
    case 'align-left':
      alignCmd('l');
      return;
    case 'align-center':
      alignCmd('c');
      return;
    case 'align-right':
      alignCmd('r');
      return;
    case 'sort':
      showSort();
      return;
    case 'sort-ascending':
      sortCmd(false);
      return;
    case 'sort-descending':
      sortCmd(true);
      return;
    case 'transpose':
      edit('Transpose', (g) => transpose(g), (g) => clampSelection(g));
      return;
    case 'publication':
      edit('Make It Publication Quality', (g) => publicationStyle(g));
      return;
    case 'border-painter':
      borders.setPainter(!borders.painter);
      return;
    case 'bold':
    case 'italic':
    case 'smallcaps':
      styleCmd(c);
      return;
    case 'turn':
      turnCmd();
      return;
    case 'cell-colour':
      showInInspector('cell', 'table-inspector-cell-colour');
      return;
    case 'caption':
      showInInspector('table', 'table-inspector-caption');
      return;
    case 'add-note':
      showInInspector('cell', 'table-inspector-note');
      return;
    case 'stripes':
      editPlace(stripesNow() ? 'No Stripes' : 'Stripes', (p) => (stripesOf(p) ? removeStripes(p) : setStripes(p)));
      return;
    case 'repeat-head':
      edit(headNow() ? 'Head on the First Page Only' : 'Repeat the Head', (g) => (headNow() ? removeRepeatedHead(g) : setRepeatedHead(g)));
      return;
    case 'fit':
    case 'layout':
      showLayout();
      return;
    case 'unfit':
      editLayout('Unfit', (d, f, g) => unfit(d, f, layoutOptions(g)));
      return;
    case 'landscape':
      landscapeCmd();
      return;
    case 'split-table':
      showSplit();
      return;
    case 'join-tables':
      editLayout('Join Tables', (d, f, g, second) => (second ? joinTables(d, f, second, editOptions()) : { ok: false, why: 'there is one table' }));
      return;
    case 'import-delimited':
    case 'import-xlsx':
    case 'import-markdown':
    case 'import-html':
      void importFile(c.slice('import-'.length) as TableImportKind);
      return;
    case 'export-csv':
    case 'export-tsv':
    case 'export-markdown':
      void exportFile(c.slice('export-'.length) as TableExportKind);
      return;
    default:
      if (c.startsWith('border-')) borders.preset(c.slice('border-'.length) as BorderPresetName);
  }
}

api.onCommand((c, byKey) => run(c, byKey));

// ---------------------------------------------------------------- import and export

async function importFile(kind: TableImportKind): Promise<void> {
  const got = (await api.importFile(kind).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))) as { name: string; bytes: Uint8Array } | { error: string } | null;
  if (!got) return;
  if ('error' in got) {
    say(`Import: ${got.error}.`, 'error');
    return;
  }
  let read: { ok: true; value: DataGrid; notices: string[] } | { ok: false; why: string };
  switch (kind) {
    case 'delimited':
      read = readDelimited(got.bytes);
      break;
    case 'xlsx':
      read = readXlsx(got.bytes);
      break;
    case 'markdown':
      read = readMarkdownTable(decodeText(got.bytes).text);
      break;
    case 'html':
      read = readHtmlTable(decodeText(got.bytes).text);
      break;
  }
  if (!read.ok) {
    say(`Import of ${got.name}: ${read.why}.`, 'error');
    return;
  }
  const block: Block = { cells: read.value.rows, spans: read.value.spans };
  pasteInto(block, [`Imported ${got.name}: ${read.value.rows.length} rows, ${read.value.columns} columns, from cell ${rangeWords({ ...primary(), bottom: primary().top, right: primary().left })}.`, ...read.notices]);
}

async function exportFile(kind: TableExportKind): Promise<void> {
  const g = grid();
  if (!g) return;
  const out = kind === 'markdown' ? tableToMarkdown(g) : tableToDelimited(g, kind === 'tsv' ? { separator: '\t' } : {});
  const r = await api.exportFile(kind, out.text);
  if (r.ok) say(`Exported as ${kind === 'markdown' ? 'Markdown' : kind.toUpperCase()}.${out.notices.length ? ` ${out.notices.join('; ')}.` : ''}`, 'info');
  else if (r.reason !== 'cancelled') say(`Export: ${r.reason}`, 'error');
}

// ---------------------------------------------------------------- find and replace

const findQuery = h('input', { class: 'tt-findq', placeholder: 'Find in the cells', spellcheck: 'false', 'data-testid': 'table-find-query' });
const replaceQuery = h('input', { class: 'tt-findq', placeholder: 'Replace with', spellcheck: 'false', 'data-testid': 'table-replace-query' });
const findCase = h('input', { type: 'checkbox' });
const findRegex = h('input', { type: 'checkbox' });
const findWhole = h('input', { type: 'checkbox' });
const findInSel = h('input', { type: 'checkbox' });
const findCount = h('span', { class: 'tt-findn', 'data-testid': 'table-find-count' });
const replaceRow = h('span', { class: 'tt-replace' }, replaceQuery, h('button', { class: 'tt-btn small', 'data-testid': 'table-replace-one' }, 'Replace'), h('button', { class: 'tt-btn small', 'data-testid': 'table-replace-all' }, 'Replace All'));
findBar.append(
  findQuery,
  h('button', { class: 'tt-btn small', title: 'Previous', 'data-dir': '-1' }, '‹'),
  h('button', { class: 'tt-btn small', title: 'Next', 'data-dir': '1' }, '›'),
  findCount,
  h('label', { title: 'Match case' }, findCase, 'Aa'),
  h('label', { title: 'A regular expression' }, findRegex, '.*'),
  h('label', { title: 'Only whole cells' }, findWhole, 'Cell'),
  h('label', { title: 'Only in the selection' }, findInSel, 'Selection'),
  replaceRow,
  h('button', { class: 'tt-btn small', title: 'Close', 'data-close': '' }, '×'),
);
let findRange: CellRange | null = null;

function findOptions(): { regex: boolean; caseSensitive: boolean; wholeCell: boolean; range?: CellRange } {
  return { regex: findRegex.checked, caseSensitive: findCase.checked, wholeCell: findWhole.checked, ...(findInSel.checked && findRange ? { range: findRange } : {}) };
}

function openFind(replace: boolean): void {
  findBar.hidden = false;
  replaceRow.hidden = !replace;
  findRange = primary().top !== primary().bottom || primary().left !== primary().right ? { ...primary() } : null;
  findInSel.checked = findRange !== null;
  findQuery.focus();
  findQuery.select();
  runFind();
}

function closeFind(): void {
  findBar.hidden = true;
  matches = [];
  matchAt = -1;
  render();
  views.focus();
}

function runFind(): void {
  const g = grid();
  const q = findQuery.value;
  if (!g || q === '') {
    matches = [];
    matchAt = -1;
    findCount.textContent = '';
    render();
    return;
  }
  const why = queryError(q, findOptions());
  if (why) {
    matches = [];
    findCount.textContent = why;
    render();
    return;
  }
  matches = findInTable(g, q, findOptions());
  matchAt = matches.length ? 0 : -1;
  findCount.textContent = matches.length === 0 ? 'None' : `${matches.length} found`;
  render();
}

function stepFind(dir: 1 | -1): void {
  if (matches.length === 0) return runFind();
  matchAt = (matchAt + dir + matches.length) % matches.length;
  const m = matches[matchAt]!;
  sel = { anchor: { row: m.row, col: m.col }, active: { row: m.row, col: m.col }, ranges: [{ top: m.row, left: m.col, bottom: m.row, right: m.col }] };
  findCount.textContent = `${matchAt + 1} of ${matches.length}`;
  render();
  scrollToActive();
  if (shownView === 'source') {
    const t = table();
    if (t) view.dispatch({ selection: EditorSelection.range(t.place.from + m.from, t.place.from + m.to), scrollIntoView: true });
  }
}

findQuery.addEventListener('input', runFind);
for (const x of [findCase, findRegex, findWhole, findInSel]) x.addEventListener('change', runFind);
findQuery.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    stepFind(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
});
replaceQuery.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
});
findBar.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const dir = t.closest('[data-dir]')?.getAttribute('data-dir');
  if (dir) stepFind(Number(dir) as 1 | -1);
  else if (t.closest('[data-close]')) closeFind();
  else if (t.closest('[data-testid="table-replace-all"]')) {
    const q = findQuery.value;
    const rep = replaceQuery.value;
    const o = findOptions();
    const g = grid();
    const n = g ? replaceInTable(g, q, rep, o).count : 0;
    if (edit('Replace All', (gg) => replaceInTable(gg, q, rep, o))) say(`Replaced ${n} ${n === 1 ? 'match' : 'matches'}.`, 'info');
    runFind();
  } else if (t.closest('[data-testid="table-replace-one"]')) {
    const m = matches[matchAt];
    if (!m) return;
    const q = findQuery.value;
    const rep = replaceQuery.value;
    const o = { ...findOptions(), range: { top: m.row, left: m.col, bottom: m.row, right: m.col } };
    edit('Replace', (gg) => replaceInTable(gg, q, rep, o));
    runFind();
  }
});

// ---------------------------------------------------------------- sort (several keys)

const sortBox = h('div', { class: 'tt-pop', hidden: '', 'data-testid': 'table-sort' });
document.body.append(sortBox);

function showSort(): void {
  const g = grid();
  if (!g) return;
  const header = headerRows(g);
  const cols = Array.from({ length: g.columns }, (_, c) => {
    const head = header > 0 ? (cellText(g, header - 1, c) ?? '').trim().slice(0, 24) : '';
    return { c, label: `${columnName(c)}${head ? ` (${head})` : ''}` };
  });
  const keyRow = (k: number): HTMLElement => {
    const col = h('select', { 'data-key': String(k) }, ...(k > 0 ? [h('option', { value: '-1' }, '(none)')] : []), ...cols.map((x) => h('option', { value: String(x.c) }, x.label)));
    if (k === 0) col.value = String(sel.active.col);
    else col.value = '-1';
    const order = h('select', { 'data-order': String(k) }, h('option', { value: 'asc' }, 'Ascending'), h('option', { value: 'desc' }, 'Descending'));
    const kind = h('select', { 'data-kind': String(k) }, h('option', { value: 'auto' }, 'Numbers or text'), h('option', { value: 'number' }, 'Numbers'), h('option', { value: 'text' }, 'Text'));
    return h('div', { class: 'tt-sortkey' }, h('span', {}, k === 0 ? 'Sort by' : 'Then by'), col, order, kind);
  };
  const headerInput = h('input', { type: 'number', min: '0', max: String(g.rows.length), value: String(header), class: 'tt-num' });
  const ok = h('button', { class: 'tt-btn primary small', 'data-testid': 'table-sort-ok' }, 'Sort');
  const cancel = h('button', { class: 'tt-btn small' }, 'Cancel');
  sortBox.replaceChildren(h('div', { class: 'tt-pophead' }, 'Sort Rows'), keyRow(0), keyRow(1), keyRow(2), h('div', { class: 'tt-sortkey' }, h('span', {}, 'Header rows'), headerInput, h('span', { class: 'tt-muted' }, 'stay at the top')), h('div', { class: 'tt-popbtns' }, cancel, ok));
  sortBox.hidden = false;
  const r = toolbar.getBoundingClientRect();
  sortBox.style.left = `${Math.max(8, r.left + 280)}px`;
  sortBox.style.top = `${r.bottom + 4}px`;
  cancel.onclick = () => (sortBox.hidden = true);
  ok.onclick = () => {
    const keys: SortKey[] = [];
    for (let k = 0; k < 3; k++) {
      const col = Number((sortBox.querySelector(`[data-key="${k}"]`) as HTMLSelectElement).value);
      if (col < 0) continue;
      const desc = (sortBox.querySelector(`[data-order="${k}"]`) as HTMLSelectElement).value === 'desc';
      const kind = (sortBox.querySelector(`[data-kind="${k}"]`) as HTMLSelectElement).value as SortKey['kind'];
      keys.push({ col, descending: desc, kind });
    }
    const hdr = Math.max(0, Math.min(g.rows.length, Number(headerInput.value) || 0));
    sortBox.hidden = true;
    edit('Sort', (gg) => sortByKeys(gg, keys, { header: hdr, locale: navigator.language }));
  };
}

// ---------------------------------------------------------------- stage 7: the table's layout

/** Landscape: the table turned (sidewaystable, or a landscape page), or back. */
function landscapeCmd(): void {
  const v = paperView();
  if (!v) return;
  if (landscapeOf(v.found)) {
    editLayout('Portrait', (d, f) => unLandscape(d, f));
    return;
  }
  const choice = landscapeChoice(v.text, v.found);
  if (editLayout('Landscape', (d, f) => makeLandscape(d, f, choice.method))) say(`Landscape: ${choice.why}.`, 'info');
}

/** Convert To: the table in another environment (its columns' widths, its rules and spans kept as the environment allows). */
function convertCmd(to: TableEnv): void {
  editLayout(`Convert to ${to}`, (d, f, g) => convertEnvironment(d, f, to, layoutOptions(g)));
}

const layoutBox = h('div', { class: 'tt-pop tt-layout', hidden: '', 'data-testid': 'table-layout' });
document.body.append(layoutBox);

/** The Layout popup: Fit to Line's ways (each with why; \resizebox discouraged), Landscape, Split and Join, Convert To (with why an environment is not offered). */
function showLayout(): void {
  const v = paperView();
  if (!v) {
    say(`Layout: ${'why' in cur ? cur.why : 'the table cannot be read'}`, 'warning');
    return;
  }
  const o = layoutOptions(v.grid);
  const close = (): void => {
    layoutBox.hidden = true;
  };
  const body: Node[] = [h('div', { class: 'tt-pophead' }, 'Fit to Line')];
  let fitted: ReturnType<typeof fittedBy> = null;
  let fits: FitChoice[] = [];
  let conv: ReturnType<typeof conversions> = [];
  try {
    fitted = fittedBy(v.text, v.found);
    fits = fitChoices(v.text, v.found, o);
    conv = conversions(v.text, v.found, o);
  } catch (e) {
    body.push(h('div', { class: 'note' }, e instanceof Error ? e.message : String(e)));
  }
  if (fitted) {
    const un = h('button', { class: 'tt-btn small', 'data-testid': 'table-unfit' }, 'Unfit');
    un.onclick = () => {
      close();
      run('unfit');
    };
    body.push(h('div', { class: 'tt-lrow' }, h('span', {}, `Fitted by ${fitted.method}.`), un));
  }
  for (const c of fits) {
    const b = h('button', { class: `tt-btn small${c.recommended ? ' primary' : ''}`, 'data-testid': `table-fit-${c.method}`, ...(c.ok ? {} : { disabled: '' }) }, c.label);
    b.onclick = () => {
      close();
      editLayout('Fit to Line', (d, f, g) => fitToLine(d, f, c.method, layoutOptions(g)));
    };
    const tag = c.recommended ? h('span', { class: 'tt-tag ok' }, 'Recommended') : c.discouraged ? h('span', { class: 'tt-tag warn' }, 'Discouraged') : '';
    body.push(h('div', { class: 'tt-lchoice' }, h('div', { class: 'tt-lrow' }, b, tag), h('div', { class: 'tt-muted' }, c.ok ? c.why : `${c.why}. Not here: ${c.refusal ?? ''}`)));
  }
  // landscape
  const turned = landscapeOf(v.found);
  const choice = landscapeChoice(v.text, v.found);
  const land = h('button', { class: 'tt-btn small', 'data-testid': 'table-landscape' }, turned ? 'Back to Portrait' : `Landscape (${choice.method})`);
  land.onclick = () => {
    close();
    landscapeCmd();
  };
  body.push(h('hr'), h('div', { class: 'tt-pophead' }, 'Landscape'), h('div', { class: 'tt-lchoice' }, land, h('div', { class: 'tt-muted' }, turned ? `The table is in ${turned.method}.` : `${choice.why}.`)));
  // split and join
  const split = h('button', { class: 'tt-btn small', 'data-testid': 'table-split-open', ...(v.second ? { disabled: '' } : {}) }, 'Split Table…');
  split.onclick = () => {
    close();
    showSplit();
  };
  const join = h('button', { class: 'tt-btn small', 'data-testid': 'table-join', ...(v.second ? {} : { disabled: '' }) }, 'Join Tables');
  join.onclick = () => {
    close();
    run('join-tables');
  };
  body.push(h('hr'), h('div', { class: 'tt-pophead' }, 'Split and Join'), h('div', { class: 'tt-lrow' }, split, join), h('div', { class: 'tt-muted' }, v.second ? 'The window holds two tables (a split): Join puts them back as one.' : 'Two tables side by side or one after the other, the key columns in both.'));
  // convert
  body.push(h('hr'), h('div', { class: 'tt-pophead' }, `Convert To (now ${v.grid.table.env})`));
  for (const c of conv) {
    const slug = slugOfEnv(c.to);
    const b = h('button', { class: 'tt-btn small', 'data-testid': `table-convert-${slug ?? c.to}`, ...(c.ok ? {} : { disabled: '', title: c.why ?? '' }) }, c.to);
    b.onclick = () => {
      close();
      convertCmd(c.to);
    };
    body.push(h('div', { class: 'tt-lrow' }, b, c.ok ? '' : h('span', { class: 'tt-muted' }, c.why ?? '')));
  }
  const done = h('button', { class: 'tt-btn small' }, 'Close');
  done.onclick = close;
  body.push(h('div', { class: 'tt-popbtns' }, done));
  layoutBox.replaceChildren(...body);
  layoutBox.hidden = false;
  const r = toolbar.getBoundingClientRect();
  layoutBox.style.left = `${Math.max(8, Math.min(window.innerWidth - 440, r.left + 360))}px`;
  layoutBox.style.top = `${r.bottom + 4}px`;
}

const splitBox = h('div', { class: 'tt-pop', hidden: '', 'data-testid': 'table-split' });
document.body.append(splitBox);

/** Split Table…: which columns go to the second table, which are repeated in both (the key), and how the captions read. */
function showSplit(): void {
  const g = grid();
  if (!g) return;
  if (g.columns < 3) {
    say('Split Table: a table of fewer than three columns has nothing to split beside its key.', 'warning');
    return;
  }
  const header = headerRows(g);
  const name = (c: number): string => {
    const head = header > 0 ? (cellText(g, header - 1, c) ?? '').trim().slice(0, 18) : '';
    return `${columnName(c)}${head ? ` (${head})` : ''}`;
  };
  // splitTable's defaults: the first column the key, the right half of the others in the second table
  const others = Array.from({ length: g.columns - 1 }, (_, k) => k + 1);
  const half = new Set(others.slice(Math.ceil(others.length / 2)));
  const rows = Array.from({ length: g.columns }, (_, c) => {
    const role = h('select', { 'data-split-col': String(c) }, h('option', { value: 'key' }, 'Both (key)'), h('option', { value: 'first' }, 'First table'), h('option', { value: 'second' }, 'Second table'));
    role.value = c === 0 ? 'key' : half.has(c) ? 'second' : 'first';
    return h('div', { class: 'tt-sortkey' }, h('span', {}, name(c)), role);
  });
  const captions = h('select', { 'data-testid': 'table-split-captions' }, h('option', { value: 'continued' }, 'The second “(continued)”'), h('option', { value: 'ab' }, 'Table 3a and 3b'));
  const ok = h('button', { class: 'tt-btn primary small', 'data-testid': 'table-split-ok' }, 'Split');
  const cancel = h('button', { class: 'tt-btn small' }, 'Cancel');
  splitBox.replaceChildren(h('div', { class: 'tt-pophead' }, 'Split Table'), ...rows, h('div', { class: 'tt-sortkey' }, h('span', {}, 'Captions'), captions), h('div', { class: 'tt-popbtns' }, cancel, ok));
  splitBox.hidden = false;
  const r = toolbar.getBoundingClientRect();
  splitBox.style.left = `${Math.max(8, r.left + 320)}px`;
  splitBox.style.top = `${r.bottom + 4}px`;
  cancel.onclick = () => (splitBox.hidden = true);
  ok.onclick = () => {
    const key: number[] = [];
    const second: number[] = [];
    splitBox.querySelectorAll<HTMLSelectElement>('[data-split-col]').forEach((x) => {
      const c = Number(x.getAttribute('data-split-col'));
      if (x.value === 'key') key.push(c);
      else if (x.value === 'second') second.push(c);
    });
    if (second.length === 0 || second.length + key.length === g.columns) {
      say('Split Table: each table needs a column of its own besides the key.', 'warning');
      return;
    }
    splitBox.hidden = true;
    const o: TableSplitOptions = { ...editOptions(), key, second, captions: captions.value as 'continued' | 'ab' };
    editLayout('Split Table', (d, f) => splitTable(d, f, o));
  };
}

// ---------------------------------------------------------------- the context menu (the grid's and the typeset view's)

const ctxMenu = h('div', { class: 'tt-menu', hidden: '', role: 'menu', 'data-testid': 'table-context-menu' });
document.body.append(ctxMenu);
function showContextMenu(x: number, y: number): void {
  const items: Array<[TableCommand, string] | null> = [
    ['insert-row-above', 'Insert Row Above'],
    ['insert-row-below', 'Insert Row Below'],
    ['insert-column-left', 'Insert Column Left'],
    ['insert-column-right', 'Insert Column Right'],
    null,
    ['delete-rows', 'Delete Rows'],
    ['delete-columns', 'Delete Columns'],
    ['delete', 'Clear Cells'],
    null,
    ['merge', 'Merge Cells'],
    ['split', 'Split Cell'],
    null,
    ['bold', 'Bold'],
    ['turn', 'Turn Text Upward'],
    ['cell-colour', 'Cell Colour…'],
    ['add-note', 'Add Note…'],
    null,
    ['fill-down', 'Fill Down'],
    ['fill-right', 'Fill Right'],
    ['fill-series', 'Fill Series'],
    null,
    ['sort-ascending', 'Sort Ascending'],
    ['sort-descending', 'Sort Descending'],
    null,
    ['border-all', 'All Borders'],
    ['border-outside', 'Outside Borders'],
    ['border-none', 'No Border'],
  ];
  ctxMenu.replaceChildren(...items.map((i) => (i === null ? h('div', { class: 'sep' }) : h('div', { class: 'it', role: 'menuitem', 'data-command': i[0] }, i[1]))));
  ctxMenu.hidden = false;
  ctxMenu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
  ctxMenu.style.top = `${Math.min(y, window.innerHeight - ctxMenu.offsetHeight - 8)}px`;
}
ctxMenu.addEventListener('click', (e) => {
  const c = (e.target as HTMLElement).closest('[data-command]')?.getAttribute('data-command');
  ctxMenu.hidden = true;
  if (c) run(c as TableCommand);
});
document.addEventListener('pointerdown', (e) => {
  if (!ctxMenu.hidden && !ctxMenu.contains(e.target as Node)) ctxMenu.hidden = true;
  if (!sortBox.hidden && !sortBox.contains(e.target as Node)) sortBox.hidden = true;
  if (!layoutBox.hidden && !layoutBox.contains(e.target as Node)) layoutBox.hidden = true;
  if (!splitBox.hidden && !splitBox.contains(e.target as Node)) splitBox.hidden = true;
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  for (const box of [layoutBox, splitBox, sortBox])
    if (!box.hidden) {
      box.hidden = true;
      e.preventDefault();
    }
});

// ---------------------------------------------------------------- the toolbar

function icon(d: string): SVGSVGElement {
  const g = s('svg', { viewBox: '0 0 16 16', class: 'tt-ico', 'aria-hidden': 'true' });
  g.append(s('path', { d }));
  return g;
}

function tool(c: TableCommand, title: string, content: Node | string, testid?: string): HTMLButtonElement {
  const b = h('button', { class: 'tt-tb', title, 'data-command': c, ...(testid ? { 'data-testid': testid } : {}) }, content);
  b.addEventListener('click', () => run(c));
  return b;
}

const sep = (): HTMLElement => h('span', { class: 'tt-tsep' });
const viewSeg = h('span', { class: 'tt-seg', title: 'The window remembers the last view' });
for (const [v, label] of [['typeset', 'Typeset'], ['grid', 'Source Grid'], ['source', 'Source']] as const) {
  const b = h('button', { 'data-view': v, 'data-testid': `table-view-${v}` }, label);
  b.addEventListener('click', () => setView(v));
  viewSeg.append(b);
}

const borders = new BordersControl({
  grid: () => grid(),
  table: () => table(),
  selection: () => sel.ranges,
  measured: () => (shownView === 'typeset' && grid() && measuredFits(grid()!) ? measured() : null),
  preview: ovPreview,
  edit: (what, make) => edit(what, make),
  chain: (steps) => chain(steps),
  say: (text, tone) => say(text, tone),
  menuChanged: () => sendMenu(),
  paperPreamble: () => paperPre,
} satisfies BordersHost);

const importMenu = h('select', { class: 'tt-tbsel', title: 'Import a table into the selection (CSV, TSV, Excel, Markdown, HTML)', 'data-testid': 'table-import' }, h('option', { value: '' }, 'Import…'), h('option', { value: 'delimited' }, 'CSV or TSV…'), h('option', { value: 'xlsx' }, 'Excel Workbook…'), h('option', { value: 'markdown' }, 'Markdown Table…'), h('option', { value: 'html' }, 'HTML Table…'));
importMenu.addEventListener('change', () => {
  const k = importMenu.value as TableImportKind | '';
  importMenu.value = '';
  if (k) void importFile(k);
});
const exportMenu = h('select', { class: 'tt-tbsel', title: 'Export the table (CSV, TSV, Markdown)', 'data-testid': 'table-export' }, h('option', { value: '' }, 'Export…'), h('option', { value: 'csv' }, 'CSV…'), h('option', { value: 'tsv' }, 'TSV…'), h('option', { value: 'markdown' }, 'Markdown…'));
exportMenu.addEventListener('change', () => {
  const k = exportMenu.value as TableExportKind | '';
  exportMenu.value = '';
  if (k) void exportFile(k);
});

toolbar.append(
  tool('undo', `Undo (${MOD}Z)`, icon('M5 5H10a3.5 3.5 0 0 1 0 7H6M5 5l2.5-2.5M5 5l2.5 2.5')),
  tool('redo', `Redo (${mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`, icon('M11 5H6a3.5 3.5 0 0 0 0 7h4M11 5L8.5 2.5M11 5L8.5 7.5')),
  sep(),
  tool('insert-row-above', 'Insert Row Above', icon('M2 8h12v6H2zM8 1v5M5.5 3.5h5')),
  tool('insert-row-below', 'Insert Row Below', icon('M2 2h12v6H2zM8 10v5M5.5 12.5h5')),
  tool('insert-column-left', 'Insert Column Left', icon('M8 2h6v12H8zM1 8h5M3.5 5.5v5')),
  tool('insert-column-right', 'Insert Column Right', icon('M2 2h6v12H2zM10 8h5M12.5 5.5v5')),
  tool('delete-rows', 'Delete Rows', icon('M2 5h12v6H2zM5.5 6.5l5 3M10.5 6.5l-5 3')),
  tool('delete-columns', 'Delete Columns', icon('M5 2h6v12H5zM6.5 5.5l3 5M9.5 5.5l-3 5')),
  sep(),
  tool('merge', 'Merge Cells', icon('M2 4h12v8H2zM5 8h6M9 6l2 2-2 2')),
  tool('split', 'Split Cell', icon('M2 4h12v8H2zM8 4v8')),
  sep(),
  tool('align-left', 'Align Left', icon('M2 3h12M2 6.5h8M2 10h12M2 13.5h8')),
  tool('align-center', 'Centre', icon('M2 3h12M4 6.5h8M2 10h12M4 13.5h8')),
  tool('align-right', 'Align Right', icon('M2 3h12M6 6.5h8M2 10h12M6 13.5h8')),
  sep(),
  tool('bold', 'Bold: the selected cells’ text (\\textbf)', h('b', {}, 'B'), 'table-tool-bold'),
  tool('italic', 'Italic: the selected cells’ text (\\textit)', h('i', {}, 'I'), 'table-tool-italic'),
  tool('turn', 'Turn Text Upward: header text running up the column (\\rotatebox{90})', icon('M4 13V3M2 5l2-2 2 2M9 13h5M9 9h5M9 5h3'), 'table-tool-turn'),
  tool('cell-colour', 'Cell Colour…: a shade for the selected cells (\\cellcolor)', icon('M3 9l5-5 5 5-5 5zM13 10.5c0 1 .7 2 1.2 2'), 'table-tool-colour'),
  sep(),
  borders.element,
  sep(),
  tool('publication', 'Make It Publication Quality: booktabs rules, no vertical rules', 'Publication'),
  tool('sort', 'Sort…', icon('M4 3v10M2 11l2 2 2-2M9 4h5M9 8h4M9 12h3')),
  tool('transpose', 'Transpose', icon('M3 3h10v10M3 3l10 10')),
  tool('layout', 'Layout: Fit to Line, Landscape, Split and Join, Convert To', 'Layout ▾', 'table-tool-layout'),
  sep(),
  importMenu,
  exportMenu,
  h('span', { class: 'tt-grow' }),
  viewSeg,
);

// ---------------------------------------------------------------- the inspector

const inspector = new Inspector({
  grid: () => grid(),
  table: () => table(),
  selection: () => ({ active: sel.active, ranges: sel.ranges }),
  edit: (what, make) => edit(what, make),
  editPlace: (what, make) => editPlace(what, make),
  place: () => aroundPlace(),
  types: () => editOptions().types,
  renameLabel: (key, to) => {
    api.renameLabel(key, to);
    say(`Rename Everywhere: the main window’s Rename lists the uses of ${key} before it changes them. This window follows the paper’s change.`, 'info');
  },
  say: (text, tone) => say(text, tone),
  paperPreamble: () => paperPre,
  analyze: (g, col) => analyzeColumn(g, col),
  convert: (g, col, to) => convertColumn(g, col, to),
  round: (g, col, places) => roundColumn(g, col, { mode: 'places', precision: places }),
  suggest: () => suggestAlignment(paperPre),
  computed: (g) => recognizeComputed(g),
  updateComputed: (g, found) => updateComputed(g, found),
  align: (col, a) => {
    edit('Align', (g) => alignColumn(g, col, a));
  },
  editLayout: (what, make) => editLayout(what, make),
  layoutOptions: (g) => layoutOptions(g),
  spacing: () => spacingNow(),
  doc: () => doc(),
  setText: (row, col, text) => writeCell(row, col, text),
  borders,
} satisfies InspectorHost);
side.append(inspector.element);

// ---------------------------------------------------------------- views

function setView(v: TableView): void {
  if (v === shownView) {
    if (v === 'source') view.focus();
    return;
  }
  commitEdit();
  shownView = v;
  api.view(v);
  canvasBox.hidden = v !== 'typeset';
  gridBox.hidden = v !== 'grid';
  sourceBox.hidden = v !== 'source';
  zoomBox.hidden = v !== 'typeset';
  for (const b of viewSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === v));
  if (v === 'source') {
    showInSource();
    view.focus();
  } else views.focus();
  render();
  if (v === 'typeset') requestAnimationFrame(() => {
    placeOverlay();
    showZoom();
  });
}

// ---------------------------------------------------------------- render

function render(): void {
  const g = grid();
  // the cell bar
  if (g) {
    const c = cellOf(g, sel.active.row, sel.active.col);
    cellRef.textContent = rangeWords(primary()) + (sel.ranges.length > 1 ? ` +${sel.ranges.length - 1}` : '');
    if (document.activeElement !== cellSrc && !editing) cellSrc.value = c ? (cellText(g, c.row, c.col) ?? '') : '';
    cellSrc.disabled = !c && g.slots[sel.active.row]?.[sel.active.col]?.kind !== 'absent';
    const spec = g.table.columns[sel.active.col];
    cellChip.textContent = spec ? `column ${g.table.text.slice(spec.entry.span.from, spec.entry.span.to)}` : '';
    cellChip.hidden = !spec;
    const r = primary();
    const n = (r.bottom - r.top + 1) * (r.right - r.left + 1);
    statusSel.textContent = n > 1 ? `${r.bottom - r.top + 1} × ${r.right - r.left + 1} cells` : '';
  } else {
    cellRef.textContent = '';
    cellSrc.value = '';
    cellSrc.disabled = true;
    cellChip.hidden = true;
  }
  // the check against TeX
  const m = typeset?.measure;
  if (!g) statusCheck.textContent = 'why' in cur ? cur.why : '';
  else if (!m) statusCheck.textContent = '';
  else if (m.ok && measuredFits(g)) {
    statusCheck.textContent = 'Cells confirmed by TeX';
    statusCheck.className = 'tt-status-check ok';
    statusCheck.title = 'The rows and cells TeX made are the ones the parse predicts: the overlay is where TeX put each cell';
  } else {
    statusCheck.textContent = m.ok ? 'Typesetting the change…' : 'Cells not placed';
    statusCheck.className = 'tt-status-check';
    statusCheck.title = m.ok ? '' : `The overlay is off: ${m.why}. Edit the cells in the source grid (${MOD}2).`;
  }
  root.dataset['confirmed'] = String(!!(m?.ok && g && measuredFits(g)));
  if (shownView === 'typeset') drawOverlay();
  if (shownView === 'grid') drawGrid();
  placeField();
  inspector.render();
  borders.render();
  sendMenu();
}

// ---------------------------------------------------------------- pending, Apply, Revert

function dirty(): boolean {
  return doc() !== base;
}

function updatePending(): void {
  const d = dirty();
  pendingChip.hidden = !d;
  applyBtn.disabled = !d || gone || conflict !== null;
  revertBtn.disabled = !d;
  api.pending(d);
  sendMenu();
}

applyBtn.addEventListener('click', () => void doApply(false));
revertBtn.addEventListener('click', revert);

async function doApply(close: boolean): Promise<void> {
  commitEdit();
  if (!dirty()) {
    if (close) api.close();
    return;
  }
  if (gone) {
    say('The table is no longer in the paper; Apply is off.', 'error');
    return;
  }
  if (conflict !== null) {
    say('Choose first: keep your text, or take the paper’s.', 'warning');
    return;
  }
  const text = doc();
  const packages = [...needs].filter((p) => !loaded(p));
  applied = text;
  const r = await api.apply(text, base, packages);
  if (!r.ok) {
    applied = null;
    say(`Not applied: ${r.reason}`, 'error');
    return;
  }
  statusWords.textContent = 'Applied: one Undo in the main window takes it back';
  // what the preamble lacks beyond the lines added (xcolor without its table option; array and a column spec written as a macro)
  const lacking = missingPackages(paperPre, [...needs]).notes;
  if (lacking.length > 0 && !close) say(lacking.join(' '), 'warning');
  if (close) api.close();
}

api.onApplyAndClose(() => void doApply(true));

function revert(): void {
  cancelEdit();
  if (!dirty()) return;
  view.dispatch({ changes: { from: 0, to: doc().length, insert: base }, userEvent: 'input.table', annotations: isolateHistory.of('full') });
  pending = ChangeSet.empty(base.length);
  needs.clear();
  updatePending();
}

// ---------------------------------------------------------------- notices

function say(text: string, tone: 'info' | 'warning' | 'error', actions: Array<{ label: string; run: () => void; id?: string }> = [], kind = ''): void {
  notice.hidden = false;
  notice.className = `tt-notice ${tone}`;
  notice.dataset['kind'] = kind;
  const close = h('button', { class: 'tt-btn small', title: 'Dismiss' }, '×');
  close.addEventListener('click', hideNotice);
  notice.replaceChildren(
    h('span', { class: 'tt-grow' }, text),
    ...actions.map((a) => {
      const b = h('button', { class: 'tt-btn small', ...(a.id ? { 'data-testid': a.id } : {}) }, a.label);
      b.addEventListener('click', a.run);
      return b;
    }),
    close,
  );
}

function hideNotice(): void {
  notice.hidden = true;
  notice.dataset['kind'] = '';
}

// ---------------------------------------------------------------- the window's menu

let menuSent = '';
function menuNow(): TableMenuState {
  const g = grid();
  const r = primary();
  const c = g ? cellOf(g, sel.active.row, sel.active.col) : null;
  return {
    apply: dirty() && !gone && conflict === null,
    revert: dirty(),
    undo: undoDepth(view.state) > 0,
    redo: redoDepth(view.state) > 0,
    cells: !!g && g.rows.length > 0,
    structure: !!g && !g.uncounted && g.table.begin !== null,
    merge: !!g && (r.bottom > r.top || r.right > r.left),
    split: !!c && (c.colSpan > 1 || c.rowSpan > 1),
    painter: borders.painter,
    typeset: shownView === 'typeset',
    grid: shownView === 'grid',
    source: shownView === 'source',
    inspector: inspectorOn,
    ...looks(g),
    ...layoutFlags(),
  };
}

/** The menu's checks for the active cell's look and the table's parts. */
function looks(g: Grid | null): Pick<TableMenuState, 'bold' | 'italic' | 'smallcaps' | 'turned' | 'float' | 'notes' | 'long' | 'stripes' | 'head'> {
  if (!g) return { bold: false, italic: false, smallcaps: false, turned: false, float: false, notes: false, long: false, stripes: false, head: false };
  let look: ReturnType<typeof lookOf> = { turned: false, style: null };
  let float = false;
  try {
    look = lookOf(g, sel.active.row, sel.active.col);
    const p = aroundPlace();
    float = !!p && captionOf(p).kind !== 'none';
  } catch {
    float = false;
  }
  return { bold: look.style === 'bold', italic: look.style === 'italic', smallcaps: look.style === 'smallcaps', turned: look.turned, float, notes: NOTE_TABLES.has(g.table.env), long: LONG_TABLES.has(g.table.env), stripes: stripesNow(), head: headNow() };
}
function sendMenu(): void {
  const m = menuNow();
  const k = JSON.stringify(m);
  if (k === menuSent) return;
  menuSent = k;
  api.menuState(m);
  for (const b of toolbar.querySelectorAll<HTMLButtonElement>('button[data-command]')) {
    const c = b.getAttribute('data-command');
    b.disabled =
      (c === 'undo' && !m.undo) ||
      (c === 'redo' && !m.redo) ||
      (c === 'merge' && !m.merge) ||
      (c === 'split' && !m.split) ||
      (['insert-row-above', 'insert-row-below', 'insert-column-left', 'insert-column-right', 'delete-rows', 'delete-columns', 'sort', 'transpose', 'publication', 'layout'].includes(c ?? '') && !m.structure) ||
      (['bold', 'italic', 'turn', 'cell-colour'].includes(c ?? '') && !m.cells);
    // the active cell's look, pressed
    if (c === 'bold' || c === 'italic') b.setAttribute('aria-pressed', String(m[c]));
    else if (c === 'turn') b.setAttribute('aria-pressed', String(m.turned));
  }
}

function painterOn(): boolean {
  return borders.painter;
}

document.addEventListener('visibilitychange', () => send({ type: 'table-view', visible: !document.hidden }));

// ---------------------------------------------------------------- start

window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window || e.origin !== window.location.origin) return;
  const m = e.data as CorePortMessage | undefined;
  if (m?.type !== CORE_PORT_MESSAGE || !e.ports[0]) return;
  connect(e.ports[0]);
});

void (async () => {
  st = await api.state();
  paperPre = st.preamble;
  document.title = tableTitle(st);
  titleEl.replaceChildren(`Table: ${st.label ?? `line ${st.line}`} `, h('span', {}, `in ${st.file}`));
  base = normalise(st.text);
  pending = ChangeSet.empty(base.length);
  takePaper(base);
  view.dispatch({ selection: EditorSelection.cursor(0) });
  root.classList.toggle('mac', st.mac);
  // the last view (this run of the app)
  shownView = 'typeset';
  setView(st.view);
  for (const b of viewSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === shownView));
  const g = grid();
  if (g) {
    // the first body cell, past the header
    const hr = Math.min(headerRows(g), Math.max(0, g.rows.length - 1));
    select({ row: hr, col: 0 });
  }
  render();
  updatePending();
  views.focus();
  await api.ready();
})();

/** For the tests (e2e:table-window) and the help's pictures: the page's state, read only, and a few actions. */
Object.defineProperty(window, 'texforgeTable', {
  value: {
    text: () => doc(),
    base: () => base,
    view: () => shownView,
    selection: () => JSON.parse(JSON.stringify(sel)) as Selection,
    editing: () => (editing ? { row: editing.row, col: editing.col, value: editing.field.value } : null),
    confirmed: () => root.dataset['confirmed'] === 'true',
    why: () => (typeset?.measure.ok === false ? typeset.measure.why : null),
    typesetText: () => typeset?.text ?? null,
    current: () => typeset !== null && typeset.text === doc() && inflight === null,
    cells: () => {
      const m = measured();
      return m ? [...m.cells.entries()].map(([k, r]) => ({ key: k, rect: r })) : [];
    },
    /** A cell's centre on the screen (the typeset view's or the grid's), or null. */
    cellClient: (row: number, col: number) => {
      const c = cellClient(row, col);
      const b = views.getBoundingClientRect();
      return c ? { x: b.left + c.left + c.width / 2, y: b.top + c.top + c.height / 2 } : null;
    },
    /** A cell's box on the screen, or null. */
    cellBox: (row: number, col: number) => {
      const c = cellClient(row, col);
      const b = views.getBoundingClientRect();
      return c ? { left: b.left + c.left, top: b.top + c.top, width: c.width, height: c.height } : null;
    },
    /** A column's right edge (its handle in the strip) on the screen, or null. */
    edgeClient: (col: number) => {
      const el = overlay.querySelector(`[data-edge="${col}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    /** The columns' widths as TeX made them (points), when the typeset table is confirmed. */
    measures: () => {
      const g = grid();
      return g ? (columnMeasures(g) ?? null) : null;
    },
    /** A strip's centre on the screen (typeset view). */
    stripClient: (kind: 'row' | 'column', index: number) => {
      const el = overlay.querySelector(`[data-strip="${kind}"][data-index="${index}"] rect`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    rows: () => grid()?.rows.length ?? 0,
    columns: () => grid()?.columns ?? 0,
    needs: () => [...needs],
    lastResult: () => (lastResult ? { id: lastResult.id, outcome: lastResult.outcome, pages: lastResult.pages, long: lastResult.long, ms: lastResult.ms } : null),
    menu: () => ({ ...menuNow(), ...convertFlags() }),
    dirty: () => dirty(),
    matches: () => matches.map((m) => ({ row: m.row, col: m.col })),
    painter: () => borders.painter,
    preview: () => ovPreview.childElementCount,
    run: (c: TableCommand) => run(c),
    select: (r: CellRange) => selectRange(r),
    undo: () => undo(view),
  },
});
