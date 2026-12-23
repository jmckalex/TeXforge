/**
 * The picture window's diagram mode (docs/24-tikz-cd.md §4): Edit Picture on a `tikzcd` opens the
 * same window, with the same session, link, Apply, Undo, source pane, zoom and status bar, and
 * this mode instead of the item-by-item one. The model is diagram-model.ts; main.ts hands this
 * module what it draws into and calls it where the item mode would draw.
 *
 * - **The canvas**: TeX's page, and over it the grid (a dashed line through each row's and
 *   column's origin, and one more row and column of places beyond the last), a dot at each empty
 *   place, headings above and at the left with the column and row numbers (a click selects the
 *   column or row), each cell's node box and each arrow's path to point at and click. A shown
 *   cell or arrow is marked, its reason in its tooltip; arrows the run drew that no `\arrow`
 *   accounts for are drawn faint and take no click.
 * - **The structure list**: each row, its cells, each cell's arrows under it, with the marks.
 * - **The Inspector** shows what is selected: a cell's text, colour, name and place; an arrow's
 *   ends, labels and keys; a row's or column's extra space; with nothing selected, the diagram's
 *   separations and options. diagram-inspector.ts puts a control in each field the model can edit.
 * - Selecting in any of canvas, list and source selects in the others; the arrow keys move the
 *   selection from place to place; Escape selects nothing.
 * - The canvas bar's **Grid** and **Places** switches hide the grid's lines and the empty places'
 *   dots. The item mode's snapping, its Arrange tab and its drawing tools are not shown: nothing
 *   in a diagram is placed freely.
 * - **Editing** (docs/24 §3, stages C3 to C5): the tools Select, Arrow and Text; a cell's text in
 *   a field over it; a selected cell dragged to another place; the headings' `+` and the lines
 *   between them (separations); arrows drawn cell to cell, their ends, middle and labels dragged;
 *   the keys of §4.4. Each edit is one transaction of the source pane (one Undo step), made by
 *   diagram-edit.ts; an edit of the grid is held to the next run and taken back, with the reason
 *   in the status line, when TeX draws another graph (tikz `checkEdit`).
 */

import './diagram.css';

import { arrowShift, BEND_STEP, bendThrough, checkEdit, diagramCell, diagramSeparation, readDiagram, separationText, type Diagram, type DiagramMatch, type LoopSide, type Palette, type Place, type Pt, type Replacement, type ToGeometry } from '@texforge/tikz';
import type { Typeset } from './model.ts';
import * as E from './diagram-edit.ts';
import { inspectorControls, type InspectorActions } from './diagram-inspector.ts';
import { h, s } from './dom.ts';
import { section } from './fields.ts';
import {
  diagramChip,
  diagramCounts,
  diagramTypesetOf,
  diagramView,
  inspectorOf,
  moveSelection,
  sameSelection,
  selectionAt,
  selectionSpan,
  structureOf,
  type CdSelection,
  type DiagramTypeset,
  type DiagramView,
  type StructureRow,
  unreadWhy,
} from './diagram-model.ts';

/** What the page gives the mode: its elements, and the few things only it can do. */
export interface DiagramHost {
  doc(): string;
  /** The last typeset picture (null before the first). */
  typeset(): Typeset | null;
  /** Select text in the source pane (scrolled into view) without the pane selecting back. */
  selectSource(from: number, to: number): void;
  /** Canvas points per screen pixel at the zoom shown. */
  px(): number;
  clientAt(p: Pt): { x: number; y: number } | null;
  /** Everything drawn again (the list, the canvas, the Inspector). */
  render(): void;
  status(words: string): void;
  overlayRoot: SVGGElement;
  tree: HTMLElement;
  counts: HTMLElement;
  inspector: HTMLElement;
  hint: HTMLElement;
  palette: HTMLElement;
  titleEl: HTMLElement;
  /** The item mode's parts this mode does not show. */
  hide: HTMLElement[];
  /** The canvas bar's element the mode's switches go before (the zoom). */
  barBefore: HTMLElement;
  /** Replacements made on the source pane's text: one transaction, one Undo step. */
  edit(reps: Replacement[]): void;
  /** Undo the last step when the text is still `after` (an edit the run refused); false when it has moved on. */
  takeBack(after: string): boolean;
  /** A pointer's place on the canvas, in canvas points. */
  canvasAt(e: { clientX: number; clientY: number }): Pt | null;
  /** The canvas's box: the field for a cell's text goes in it. */
  canvas: HTMLElement;
  /** The paper's and the picture's colour names. */
  colours(): readonly string[];
  /** The document's colours, for the colour choosers' swatches. */
  colourPalette?(): Palette;
}

export interface DiagramMode {
  /** The canvas's parts in canvas points: the grid's lines, the cells' and arrows' hit areas, the selection. */
  drawOverlay(): void;
  /** The parts of a fixed size on the screen: headings, the empty places' dots (again on zoom). */
  drawHands(): void;
  drawTree(): void;
  drawInspector(): void;
  /** The source pane's cursor moved to `offset`: select what is there. */
  fromSource(offset: number): void;
  /** Select nothing (a click on the page's background). */
  clear(): void;
  /** Select a place, an arrow, a row or a column, and its text in the source pane (a new diagram's first cell). */
  select(sel: CdSelection | null): void;
  /** A key the page did not give to a field or the source pane; true when the mode took it. */
  key(e: KeyboardEvent, where: { typing: boolean; listing: boolean }): boolean;
  /** A run came back for `text`: an edit of the grid waiting for it is checked (and taken back when TeX drew another graph). */
  ran(text: string, outcome: string): void;
  /** A command of the window's menu (menu.ts `commandAction`): true when the mode takes it (Delete, View → Grid), or it is the item mode's and means nothing here. */
  command(action: string): boolean;
  /** The canvas bar's Grid switch (the menu's View → Grid shows it). */
  grid(): boolean;
  /** For the tests and the help's pictures: the mode's state, read only. */
  probe(): DiagramProbe;
}

export interface DiagramProbe {
  chip: string;
  selection: CdSelection | null;
  mode: DiagramView['mode'];
  why: string | null;
  current: boolean;
  rows: number;
  columns: number;
  /** The structure list. */
  list: Array<{ kind: StructureRow['kind']; label: string; detail: string; status: StructureRow['status']; why: string; labelsShown: string | null }>;
  /** Each arrow's status as the canvas has it, and whether it has a path to click. */
  arrows: Array<{ status: string; why: string | null; labels: string; drawn: boolean }>;
  places: number;
  dots: number;
  lines: number;
  inspector: { head: string; detail: string; fields: Record<string, string>; why: string[] };
  /** Where to click: a place's centre, a point on an arrow's path, a heading. */
  cellClient(row: number, column: number): { x: number; y: number } | null;
  arrowClient(index: number): { x: number; y: number } | null;
  headingClient(kind: 'row' | 'column', n: number): { x: number; y: number } | null;
  unread: number;
  /** The tool chosen: select, arrow, text. */
  tool: string;
  /** An edit of the grid waits for its run. */
  pending: boolean;
  /** The field over a cell or a label, when one is open: its text. */
  field: string | null;
  /** A handle's centre (`start`, `target`, `middle`, `label:0`, `flip:0`, `plus-row:2`, `sep-column:1`). */
  handleClient(name: string): { x: number; y: number } | null;
  /** A point along the selected arrow's path (0 at its start, 1 at its end), and one off it to its left by `off` canvas pt. */
  alongClient(t: number, off?: number): { x: number; y: number } | null;
}

/** The structure list's glyphs: a cell, an arrow, a row, a note. */
const GLYPHS: Record<StructureRow['kind'], string> = {
  row: 'M1.5 4.5h10v4h-10z',
  cell: 'M2.5 2.5h8v8h-8z',
  arrow: 'M1.5 6.5h9M8 4l2.5 2.5L8 9',
  unread: 'M1.5 6.5h9M8 4l2.5 2.5L8 9',
  note: 'M6.5 2v6M6.5 10.5v.5',
};
const glyph = (kind: StructureRow['kind']): SVGSVGElement => {
  const g = s('svg', { class: 'tp-ico', viewBox: '0 0 13 13', 'aria-hidden': 'true', 'data-icon': `cd-${kind}` });
  g.append(s('path', { d: GLYPHS[kind] }));
  return g;
};

const selKey = (sel: CdSelection): string => (sel.kind === 'cell' ? `cell:${sel.row}-${sel.column}` : sel.kind === 'arrow' ? `arrow:${sel.index}` : sel.kind === 'row' ? `row:${sel.row}` : `column:${sel.column}`);
function selOf(key: string | null): CdSelection | null {
  const m = /^(cell|arrow|row|column):(\d+)(?:-(\d+))?$/.exec(key ?? '');
  if (!m) return null;
  const n = Number(m[2]);
  if (m[1] === 'cell') return { kind: 'cell', row: n, column: Number(m[3]) };
  if (m[1] === 'arrow') return { kind: 'arrow', index: n };
  return m[1] === 'row' ? { kind: 'row', row: n } : { kind: 'column', column: n };
}

const num = (n: number): string => String(Math.round(n * 1000) / 1000);
const rect = (b: readonly number[], attrs: Record<string, string>): SVGRectElement =>
  s('rect', { x: num(b[0]!), y: num(b[1]!), width: num(Math.max(0.5, b[2]! - b[0]!)), height: num(Math.max(0.5, b[3]! - b[1]!)), ...attrs });
const titled = <T extends SVGElement>(el: T, words: string): T => {
  const t = s('title');
  t.textContent = words;
  el.append(t);
  return el;
};

export function createDiagramMode(host: DiagramHost): DiagramMode {
  let selection: CdSelection | null = null;
  /** The source pane's diagram, read again when its text changes. */
  let now: { text: string; d: Diagram | null } = { text: '\0', d: null };
  /** The typeset picture read as a diagram, read again when a new one comes. */
  let typeset: { t: Typeset; dt: DiagramTypeset } | null = null;
  let view: DiagramView = diagramView(null, null);
  let inspectorKey = '';

  const diagram = (): Diagram | null => {
    const text = host.doc();
    if (now.text !== text) now = { text, d: readDiagram(text) };
    return now.d;
  };
  const typesetDiagram = (): DiagramTypeset | null => {
    const t = host.typeset();
    if (!t) return null;
    if (typeset?.t !== t) typeset = { t, dt: diagramTypesetOf(t) };
    return typeset.dt;
  };
  const refresh = (): DiagramView => (view = diagramView(diagram(), typesetDiagram()));

  // ---------------------------------------------------------------- the window's parts

  const chip = h('span', { class: 'tp-chip cd-chip', 'data-testid': 'picture-diagram-chip', title: 'A tikz-cd diagram: a grid of cells with arrows between them' }, 'commutative diagram');
  host.titleEl.after(chip);
  for (const el of host.hide) el.hidden = true;
  for (const b of host.palette.querySelectorAll<HTMLElement>('[data-tool]')) b.hidden = true;
  const gridBox = h('input', { type: 'checkbox', checked: '', 'data-testid': 'picture-diagram-grid' });
  const placesBox = h('input', { type: 'checkbox', checked: '', 'data-testid': 'picture-diagram-places' });
  const switches = h(
    'span',
    { class: 'tp-snap cd-switches' },
    h('label', { title: 'A dashed line through each row’s and column’s origin, and the row and column beyond the last' }, gridBox, 'Grid'),
    h('label', { title: 'A dot at each empty place of the grid' }, placesBox, 'Places'),
  );
  host.barBefore.before(switches);
  gridBox.addEventListener('change', () => drawOverlay());
  placesBox.addEventListener('change', () => drawHands());

  // the mode's layers, in the overlay's canvas frame: lines under the items, the selection over them, fixed-size parts on top
  const gLines = s('g', { class: 'cd-lines', 'data-testid': 'picture-diagram-lines' });
  const gItems = s('g', { class: 'cd-items' });
  const gSel = s('g', { class: 'cd-sel' });
  const gHands = s('g', { class: 'cd-hands', 'data-testid': 'picture-diagram-hands' });
  host.overlayRoot.append(gLines, gItems, gSel, gHands);

  for (const g of [gItems, gHands]) {
    g.addEventListener('click', (e) => {
      // a handle's click is its drag's: it selects nothing (nor does the page behind)
      if ((e.target as Element).closest('[data-cdh]')) {
        e.stopPropagation();
        return;
      }
      const el = (e.target as Element).closest('[data-cd]');
      if (!el) return;
      e.stopPropagation();
      const sel = selOf(el.getAttribute('data-cd'));
      // the same again draws nothing: a redraw would take the element away before its double-click
      if (sel && !sameSelection(sel, selection)) select(sel, 'canvas');
    });
  }
  host.tree.addEventListener('click', (e) => {
    const li = (e.target as Element).closest('li[data-cd]');
    if (!li) return;
    const sel = selOf(li.getAttribute('data-cd'));
    if (sel) select(sel, 'list');
  });

  // ---------------------------------------------------------------- selection

  function select(sel: CdSelection | null, from: 'canvas' | 'list' | 'source' | 'key'): void {
    selection = sel;
    const d = diagram();
    if (sel && d && from !== 'source') {
      const span = selectionSpan(d, sel);
      if (span) host.selectSource(span.from, span.to);
    }
    host.render();
    if (from === 'list' || from === 'key') host.tree.querySelector('li.sel')?.scrollIntoView({ block: 'nearest' });
  }

  /** The selection still names something of the diagram (an arrow removed in the source, a row gone: nothing). */
  function checkSelection(d: Diagram | null): void {
    if (!selection) return;
    const ok = !!d && (selection.kind === 'arrow' ? selection.index < d.arrows.length : selection.kind === 'row' ? selection.row <= d.rows.length : selection.kind === 'column' ? selection.column <= Math.max(1, d.columns) : selection.row <= d.rows.length + 1 && selection.column <= d.columns + 1);
    if (!ok) selection = null;
  }

  // ---------------------------------------------------------------- editing (docs/24 §3; stages C3 to C5)

  type CdTool = 'select' | 'arrow' | 'text';
  let tool: CdTool = 'select';
  /** An edit of the grid waiting for its run: checked against the run before it (tikz `checkEdit`). */
  let pending: { before: DiagramMatch; text: string; after: string; check: E.GridCheck; words: string } | null = null;
  /** An edit taken back: its words stay in the status line through the run of the text it went back to. */
  let restored: { text: string; words: string } | null = null;
  /** The field over a cell or a label. */
  let field: { input: HTMLInputElement; commit: (text: string) => void; tab?: (back: boolean) => void } | null = null;
  const gDrag = s('g', { class: 'cd-drag', 'data-testid': 'picture-diagram-drag' });
  host.overlayRoot.append(gDrag);

  const TOOLS: ReadonlyArray<{ tool: CdTool; name: string; key: string; glyph: string; hint: string }> = [
    {
      tool: 'select',
      name: 'Select',
      key: 'V',
      glyph: 'M3 1.5v10l2.8-2.6 1.8 3.6 1.6-.8-1.8-3.5H11z',
      hint: 'Click a cell, an arrow or a heading; drag a selected cell to another place; double-click or type to edit a cell. The arrow keys go from place to place.',
    },
    { tool: 'arrow', name: 'Arrow', key: 'A', glyph: 'M2 11L11 2M7.5 2H11v3.5', hint: 'Drag from a cell to a cell: an arrow (back into the cell it began in: a loop). From one arrow to another: a 2-cell.' },
    { tool: 'text', name: 'Text', key: 'T', glyph: 'M2.5 2.5h8M6.5 2.5v8.5M4.5 11h4', hint: 'Click a cell or an empty place to type its text: Return sets it, Tab goes on to the next place, Escape leaves it.' },
  ];
  const toolButtons = TOOLS.map((t) => {
    const b = h('button', { type: 'button', class: `tp-tool${t.tool === tool ? ' on' : ''}`, title: `${t.name} (${t.key})`, 'aria-label': t.name, 'data-cdtool': t.tool, 'data-testid': `picture-diagram-tool-${t.tool}` });
    const g = s('svg', { viewBox: '0 0 13 13', class: 'tp-ico', 'aria-hidden': 'true' });
    g.append(s('path', { d: t.glyph }));
    b.append(g);
    b.addEventListener('click', () => setTool(t.tool));
    host.palette.append(b);
    return b;
  });
  function setTool(t: CdTool): void {
    cancelGesture();
    tool = t;
    for (const b of toolButtons) b.classList.toggle('on', b.dataset['cdtool'] === t);
    host.hint.textContent = TOOLS.find((x) => x.tool === t)!.hint;
    host.hint.title = host.hint.textContent;
    host.canvas.classList.toggle('cd-drawing', t !== 'select');
    // the selected arrow's handles are the Select tool's
    drawHands();
  }

  /** The run's reading of the source pane's text, when the last typeset picture is of that very text. */
  const current = (): DiagramMatch | null => {
    const t = typesetDiagram();
    return t && t.text === host.doc() ? t.match : null;
  };
  /** Why the canvas makes no edit now (null: it does). */
  const notEditable = (): string | null => {
    if (!diagram()) return 'The text is not a tikzcd environment';
    if (view.mode === 'block') return `The whole diagram is shown (${view.why ?? 'its grid is not what its text shows'}): edit it in the source pane`;
    return null;
  };

  /** One edit made: its replacements one Undo step, what it leaves selected, the words in the status line; an edit of the grid waits for its run. */
  function run(make: (d: Diagram, c: E.EditContext) => E.EditOutcome, o: { grid?: boolean } = {}): boolean {
    const d = diagram();
    const why = notEditable();
    if (!d || why) {
      host.status(why ?? '');
      return false;
    }
    const match = current();
    if (o.grid && !match) {
      host.status('A moment: the diagram is being typeset');
      return false;
    }
    const out = make(d, { match });
    if ('refused' in out) {
      host.status(out.refused);
      return false;
    }
    if (out.reps.length === 0) {
      if (out.words) host.status(out.words);
      return false;
    }
    if (out.check && !match) {
      host.status('A moment: the diagram is being typeset');
      return false;
    }
    const text = host.doc();
    host.edit(out.reps);
    const after = host.doc();
    pending = out.check && match ? { before: match, text, after, check: out.check, words: out.words } : null;
    restored = null;
    const d2 = diagram();
    if (out.select === E.WRITTEN) {
      const i = d2 ? E.writtenArrow(d2, out.reps) : null;
      selection = i === null ? selection : { kind: 'arrow', index: i };
    } else if (out.select !== undefined) selection = out.select;
    checkSelection(d2);
    const span = selection && d2 ? selectionSpan(d2, selection) : null;
    if (span) host.selectSource(span.from, span.to);
    host.status(out.words);
    host.render();
    return true;
  }

  function ran(text: string, outcome: string): void {
    if (restored && text === restored.text) {
      host.status(restored.words);
      restored = null;
    }
    const p = pending;
    if (!p || text !== p.after) return;
    pending = null;
    if (outcome === 'error') return takeBack(p, 'TeX stopped with an error');
    const t = typesetDiagram();
    if (outcome !== 'ok' || !t || t.text !== text) return;
    const r = checkEdit(p.before, t.match, p.check);
    if (r.ok) host.status(p.words);
    else takeBack(p, r.why ?? 'TeX drew another diagram');
  }
  function takeBack(p: { text: string; after: string; words: string }, why: string): void {
    if (host.takeBack(p.after)) {
      restored = { text: p.text, words: `Taken back: ${why}` };
      host.status(restored.words);
    } else host.status(`${p.words}; but ${why}: Undo takes it back`);
  }

  /** The Inspector's controls run their edits here. */
  const actions: InspectorActions = {
    run: (make, o) => void run(make, o),
    colours: () => host.colours(),
    ...(host.colourPalette ? { palette: () => host.colourPalette!() } : {}),
    newLabel: (i) => labelField(i, null),
  };

  // ---------------------------------------------------------------- geometry

  const placeView = (p: Place): DiagramView['places'][number] | null => view.places.find((x) => x.row === p.row && x.column === p.column) ?? null;
  const inside = (b: readonly number[], p: Pt): boolean => p[0] >= b[0]! && p[0] <= b[2]! && p[1] >= b[1]! && p[1] <= b[3]!;
  const nearestOf = (vs: readonly number[], x: number): number => vs.reduce((best, v, i) => (Math.abs(v - x) < Math.abs(vs[best]! - x) ? i : best), 0) + 1;
  /** The place under a canvas point: a cell whose box holds it, else the nearest origins'; null off the grid. */
  function placeAt(pt: Pt): Place | null {
    const v = view;
    if (!v.frame || v.xs.length === 0 || v.ys.length === 0) return null;
    const f = v.frame;
    const m = 24 * host.px();
    if (pt[0] < f[0] - m || pt[0] > f[2] + m || pt[1] < f[1] - m || pt[1] > f[3] + m) return null;
    const hit = v.places.find((p) => p.filled && inside(p.box, pt));
    return hit ? { row: hit.row, column: hit.column } : { row: nearestOf(v.ys, pt[1]), column: nearestOf(v.xs, pt[0]) };
  }
  const samePlace = (p: Place | null | undefined, q: Place | null | undefined): boolean => !!p && !!q && p.row === q.row && p.column === q.column;
  /** The selected arrow's path as drawn: its ends and middle (canvas pt). */
  function pathPoints(i: number): { start: Pt; end: Pt; mid: Pt; el: SVGPathElement; len: number } | null {
    const el = gItems.querySelector<SVGPathElement>(`[data-cd="arrow:${i}"] path.hit`);
    if (!el) return null;
    let len = 0;
    try {
      len = el.getTotalLength();
    } catch {
      return null;
    }
    if (!(len > 0)) return null;
    const at = (x: number): Pt => {
      const q = el.getPointAtLength(x);
      return [q.x, q.y];
    };
    return { start: at(0), end: at(len), mid: at(len / 2), el, len };
  }
  /** Where along a path a point is nearest, 0 … 1 (by length). */
  function alongPath(pts: { el: SVGPathElement; len: number }, p: Pt): number {
    let best = 0;
    let dist = Infinity;
    const N = 80;
    for (let k = 0; k <= N; k++) {
      const q = pts.el.getPointAtLength((pts.len * k) / N);
      const dd = Math.hypot(q.x - p[0], q.y - p[1]);
      if (dd < dist) {
        dist = dd;
        best = k / N;
      }
    }
    return best;
  }
  /** The ends an arrow's shift and bend are measured between: its cells' centres (a name's end: its path's end). */
  function arrowLine(i: number): [Pt, Pt] | null {
    const d = diagram();
    const a = d?.arrows[i];
    const pts = pathPoints(i);
    if (!a || !pts) return null;
    const centre = (e: typeof a.start, fallback: Pt): Pt => (e.kind === 'place' ? (placeView(e)?.centre ?? fallback) : fallback);
    const p = centre(a.start, pts.start);
    const q = centre(a.target, pts.end);
    return Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6 ? null : [p, q];
  }
  const IDENTITY = [1, 0, 0, 1, 0, 0, 0, 0, 0, 0] as ToGeometry['frame'];

  // ---------------------------------------------------------------- the field over a cell or a label

  function openField(at: Pt, value: string, o: { id: string; label: string; selectAll: boolean; commit: (text: string) => void; tab?: (back: boolean) => void }): void {
    closeField(false);
    const c = host.clientAt(at);
    if (!c) return;
    const r = host.canvas.getBoundingClientRect();
    const input = h('input', { type: 'text', class: 'tp-nodefield cd-field', value, spellcheck: 'false', 'data-testid': o.id, 'aria-label': o.label, placeholder: 'empty' });
    input.style.left = `${c.x - r.left + host.canvas.scrollLeft}px`;
    input.style.top = `${c.y - r.top + host.canvas.scrollTop}px`;
    host.canvas.append(input);
    const f = { input, commit: o.commit, ...(o.tab ? { tab: o.tab } : {}) };
    field = f;
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        closeField(true);
        host.canvas.focus({ preventScroll: true });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeField(false);
        host.canvas.focus({ preventScroll: true });
      } else if (e.key === 'Tab' && f.tab) {
        e.preventDefault();
        const next = f.tab;
        closeField(true);
        next(e.shiftKey);
      }
    });
    input.addEventListener('blur', () => {
      if (field === f) closeField(true);
    });
    // focused at once: a key pressed right after the one that opened it is its
    input.focus({ preventScroll: true });
    if (o.selectAll) input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
  }
  function closeField(take: boolean): void {
    const f = field;
    if (!f) return;
    field = null;
    f.input.remove();
    if (take) f.commit(f.input.value);
  }

  /** A cell's text in a field over it (`typed`: the key that opened it, which replaces the text). */
  function cellField(p: Place, typed: string | null): void {
    const d = diagram();
    const why = notEditable();
    if (!d || why) {
      host.status(why ?? '');
      return;
    }
    const c = diagramCell(d, p.row, p.column);
    if (c?.mixed) {
      host.status(`Cell ${p.row}-${p.column}’s text is in pieces with an arrow between them: edit it in the source pane`);
      return;
    }
    const pv = placeView(p);
    if (!pv) return;
    const own = c && !c.empty ? d.text.slice(c.text.from, c.text.to) : '';
    select({ kind: 'cell', row: p.row, column: p.column }, 'canvas');
    const text0 = host.doc();
    openField(pv.centre, typed ?? own, {
      id: 'picture-diagram-field',
      label: `The text of cell ${p.row}-${p.column}`,
      selectAll: typed === null,
      commit: (t) => {
        if (t === own || host.doc() !== text0) return;
        run((dd) => E.cellText(dd, p, t));
      },
      tab: (back) => {
        const dd = diagram();
        const next = dd ? nextPlace(dd, p, back) : null;
        if (next) cellField(next, null);
      },
    });
  }
  /** Tab's next place: along the row to the grid's last column, then the next row's first (to the row beyond). */
  function nextPlace(d: Diagram, p: Place, back: boolean): Place | null {
    const cols = Math.max(1, d.columns);
    if (!back) return p.column < cols ? { row: p.row, column: p.column + 1 } : p.row <= d.rows.length ? { row: p.row + 1, column: 1 } : null;
    return p.column > 1 ? { row: p.row, column: p.column - 1 } : p.row > 1 ? { row: p.row - 1, column: cols } : null;
  }

  /** A label's text in a field over it; k null: a new label, typed at once (L). */
  function labelField(i: number, k: number | null): void {
    const d = diagram();
    const why = notEditable();
    const a = d?.arrows[i];
    if (!d || !a || why) {
      host.status(why ?? '');
      return;
    }
    const av = view.arrows[i];
    if (av?.status === 'shown') {
      host.status('TeX draws this arrow exactly: edit it in the source pane');
      return;
    }
    const box = k !== null && av && av.labelBoxes.length === a.labels.length ? av.labelBoxes[k] : null;
    const at: Pt | null = box ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : (pathPoints(i)?.mid ?? null);
    if (!at) return;
    const l = k !== null ? a.labels[k] : null;
    const raw = l ? d.text.slice(l.text.from, l.text.to) : '';
    const own = l?.form === 'quotes' && /^\{.*\}$/s.test(raw) ? raw.slice(1, -1) : raw;
    const text0 = host.doc();
    openField(at, own, {
      id: 'picture-diagram-label-field',
      label: k === null ? 'A new label' : 'The label’s text',
      selectAll: true,
      commit: (t) => {
        if (host.doc() !== text0) return;
        if (k === null) {
          if (t.trim()) run((dd) => E.labelAdd(dd, i, t.trim()));
        } else if (t !== own) run((dd) => E.labelText(dd, i, k, t));
      },
    });
  }

  // ---------------------------------------------------------------- gestures

  type GestureKind = 'move' | 'draw' | 'two' | 'end' | 'middle' | 'label' | 'sep';
  interface Gesture {
    kind: GestureKind;
    client: { x: number; y: number };
    now: { x: number; y: number };
    start: Pt;
    at: Pt;
    moved: boolean;
    shift: boolean;
    alt: boolean;
    from?: Place;
    index?: number;
    end?: 'start' | 'target';
    k?: number;
    axis?: 'row' | 'column';
    anchor?: Pt;
    left?: LoopSide | null;
    line?: [Pt, Pt];
  }
  let gesture: Gesture | null = null;

  /** The click a drag ends with selects nothing. */
  function swallowClick(): void {
    const stop = (ev: Event): void => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    window.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', stop, true), 0);
  }

  function down(e: PointerEvent): void {
    if (e.button !== 0 || gesture) return;
    if (field) closeField(true);
    const t = e.target as Element;
    const at = host.canvasAt(e);
    if (!at) return;
    const base = { client: { x: e.clientX, y: e.clientY }, now: { x: e.clientX, y: e.clientY }, start: at, at, moved: false, shift: e.shiftKey, alt: e.altKey };
    const hEl = t.closest('[data-cdh]');
    if (hEl) {
      e.stopPropagation();
      e.preventDefault();
      const [what, arg] = (hEl.getAttribute('data-cdh') ?? '').split(':');
      const n = Number(arg);
      const arrow = selection?.kind === 'arrow' ? selection.index : null;
      if (what === 'plus-row' || what === 'plus-column') {
        run((d) => E.insertLine(d, what === 'plus-row' ? 'row' : 'column', n), { grid: true });
        swallowClick();
      } else if (what === 'flip' && arrow !== null) {
        run((d) => E.flipLabel(d, arrow, n));
        swallowClick();
      } else if ((what === 'start' || what === 'target') && arrow !== null) {
        const pts = pathPoints(arrow);
        if (pts) begin({ ...base, kind: 'end', index: arrow, end: what, anchor: what === 'start' ? pts.end : pts.start });
      } else if (what === 'middle' && arrow !== null) {
        const line = arrowLine(arrow);
        if (line) begin({ ...base, kind: 'middle', index: arrow, line });
      } else if (what === 'label' && arrow !== null) begin({ ...base, kind: 'label', index: arrow, k: n });
      else if (what === 'sep-row' || what === 'sep-column') begin({ ...base, kind: 'sep', axis: what === 'sep-row' ? 'row' : 'column', k: n });
      return;
    }
    const el = t.closest('[data-cd]');
    const sel = el ? selOf(el.getAttribute('data-cd')) : null;
    if (!sel) return;
    if (tool === 'text' && sel.kind === 'cell') {
      e.stopPropagation();
      e.preventDefault();
      cellField({ row: sel.row, column: sel.column }, null);
      swallowClick();
    } else if (tool === 'arrow' && sel.kind === 'cell' && placeView(sel)?.filled) {
      e.stopPropagation();
      e.preventDefault();
      begin({ ...base, kind: 'draw', from: { row: sel.row, column: sel.column }, left: null });
    } else if (tool === 'arrow' && sel.kind === 'arrow') {
      e.stopPropagation();
      e.preventDefault();
      begin({ ...base, kind: 'two', index: sel.index });
    } else if (tool === 'select' && sel.kind === 'cell' && selection?.kind === 'cell' && samePlace(selection, sel) && placeView(sel)?.filled) {
      // a click selects; then a drag moves what is selected
      e.stopPropagation();
      e.preventDefault();
      begin({ ...base, kind: 'move', from: { row: sel.row, column: sel.column } });
    }
  }

  function begin(g: Gesture): void {
    gesture = g;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancelGesture, true);
  }
  function stopListening(): void {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancelGesture, true);
  }
  function move(e: PointerEvent): void {
    const g = gesture;
    if (!g) return;
    const at = host.canvasAt(e);
    if (!at) return;
    g.at = at;
    g.now = { x: e.clientX, y: e.clientY };
    g.shift = e.shiftKey;
    g.alt = e.altKey;
    if (!g.moved && Math.hypot(e.clientX - g.client.x, e.clientY - g.client.y) < 3) return;
    g.moved = true;
    e.preventDefault();
    if (g.kind === 'draw' && g.from && !g.left) {
      // a loop goes out on the side the pointer left its cell by
      const pv = placeView(g.from);
      if (pv && !inside(pv.box, at)) {
        const dx = at[0] - pv.centre[0];
        const dy = at[1] - pv.centre[1];
        g.left = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'above' : 'below';
      }
    }
    predict(g);
  }
  function up(e: PointerEvent): void {
    const g = gesture;
    if (!g) return;
    stopListening();
    gesture = null;
    gDrag.replaceChildren();
    if (!g.moved) return;
    e.preventDefault();
    swallowClick();
    finish(g);
  }
  function cancelGesture(): void {
    if (!gesture) return;
    stopListening();
    gesture = null;
    gDrag.replaceChildren();
    host.status('');
  }

  /** The arrow under a client point other than `but` (a 2-cell's other end). */
  function arrowUnder(x: number, y: number, but: number): number | null {
    for (const el of document.elementsFromPoint(x, y)) {
      const g = el.closest('[data-cd^="arrow:"]');
      const sel = g ? selOf(g.getAttribute('data-cd')) : null;
      if (sel?.kind === 'arrow' && sel.index !== but) return sel.index;
    }
    return null;
  }

  /** A drag of the diamond: the shift across the arrow in tikz-cd's steps (Option: free, in ex), or with Shift the bend through the pointer. */
  function middleValue(g: Gesture): { words: string; make: (d: Diagram) => E.EditOutcome } | null {
    const d = diagram();
    const a = d?.arrows[g.index!];
    if (!d || !a || !g.line) return null;
    const [p, q] = g.line;
    const i = g.index!;
    if (g.shift) {
      const deg = bendThrough({ from: p, to: q, frame: IDENTITY }, g.at, 1, BEND_STEP);
      if (deg === null) return null;
      return { words: deg === 0 ? 'Straight' : `Bend ${Math.abs(deg)}° ${deg > 0 ? 'left' : 'right'}`, make: (dd) => E.bend(dd, i, deg) };
    }
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const n: Pt = [-(q[1] - p[1]) / L, (q[0] - p[0]) / L];
    const across = (g.at[0] - g.start[0]) * n[0] + (g.at[1] - g.start[1]) * n[1];
    const sh = arrowShift(d, a);
    const steps0 = sh && 'steps' in sh ? sh.steps : 0;
    if (g.alt) {
      const ex = Math.round((steps0 * 0.56 + across / view.ex) * 10) / 10;
      return { words: ex === 0 ? 'No shift' : `Shift ${Math.abs(ex)}ex ${ex > 0 ? 'left' : 'right'}`, make: (dd) => E.shift(dd, i, ex === 0 ? 0 : `${ex}ex`) };
    }
    const steps = steps0 + Math.round(across / (0.56 * view.ex));
    return { words: steps === 0 ? 'No shift' : `Shift ${Math.abs(steps)} ${steps > 0 ? 'left' : 'right'}`, make: (dd) => E.shift(dd, i, steps) };
  }

  /** A drag of the line between two headings: the diagram's separation (snapped to tikz-cd's words; Option: free), or with Shift that one gap. */
  function sepValue(g: Gesture): { words: string; make: (d: Diagram) => E.EditOutcome } | null {
    const d = diagram();
    const axis = g.axis!;
    const k = g.k!;
    const em = view.em;
    if (!d || !(em > 0)) return null;
    const delta = axis === 'column' ? g.at[0] - g.start[0] : g.start[1] - g.at[1];
    if (g.shift) {
      const written = axis === 'row' ? d.rows[k - 1]?.gap : null;
      const sep = axis === 'column' ? d.rows[0]?.cells[k - 1]?.next : null;
      const raw = written ? d.text.slice(written.from, written.to) : sep ? (/\[([^\]]*)\]$/.exec(d.text.slice(sep.from, sep.to))?.[0] ?? '') : '';
      const inner = raw.replace(/^\[|\]$/g, '').trim();
      const m = /^(-?\d*\.?\d+)\s*em$/.exec(inner);
      if (inner && !m) return { words: 'Its extra space is not in em: set it in the Inspector', make: () => ({ refused: 'Its extra space is not written in em: set it in the Inspector' }) };
      const v = Math.round(((m ? Number(m[1]) : 0) + delta / em) * 10) / 10;
      const where = axis === 'column' ? `between columns ${k} and ${k + 1}` : `below row ${k}`;
      return { words: v <= 0 ? `No extra space ${where}` : `${v}em extra ${where}`, make: (dd) => E.gap(dd, axis, k, v <= 0 ? null : `${v}em`) };
    }
    const now = diagramSeparation(d, axis, em);
    if (now.em === null) return { words: `${axis} sep is not a length the editor can measure`, make: () => ({ refused: `Its ${axis} sep (${now.text}) is not a length the editor can measure: set it in the Inspector` }) };
    const text = separationText(d, axis, now.em + delta / em, { free: g.alt, emPt: em });
    return { words: `${axis === 'row' ? 'Row' : 'Column'} sep: ${text}`, make: (dd) => E.separation(dd, axis, text) };
  }

  /** The gesture's prediction while TeX has not answered: a line, a box, the words of what it will write. */
  function predict(g: Gesture): void {
    gDrag.replaceChildren();
    const line = (p: Pt, q: Pt): void => void gDrag.append(s('line', { x1: num(p[0]), y1: num(p[1]), x2: num(q[0]), y2: num(q[1]), class: 'cd-predict' }));
    const u = host.px();
    switch (g.kind) {
      case 'move': {
        const pv = placeView(g.from!);
        const to = placeAt(g.at);
        const tv = to ? placeView(to) : null;
        if (pv) {
          const w = (pv.box[2] - pv.box[0]) / 2;
          const hh = (pv.box[3] - pv.box[1]) / 2;
          const c = tv ? tv.centre : g.at;
          gDrag.append(rect([c[0] - w, c[1] - hh, c[0] + w, c[1] + hh], { class: 'cd-predict-box' }));
        }
        host.status(!to || samePlace(to, g.from) ? '' : tv?.filled ? `Exchange with ${to.row}-${to.column}` : `Move to ${to.row}-${to.column}`);
        break;
      }
      case 'draw': {
        const pv = placeView(g.from!);
        const to = placeAt(g.at);
        const tv = to ? placeView(to) : null;
        if (pv) line(pv.centre, tv?.filled && !samePlace(to, g.from) ? tv.centre : g.at);
        host.status(!to ? '' : samePlace(to, g.from) ? (g.left ? (g.left === 'left' || g.left === 'right' ? `A loop on the ${g.left}` : `A loop ${g.left}`) : '') : tv?.filled ? `An arrow to ${to.row}-${to.column}` : `${to.row}-${to.column} is empty: an arrow ends at a cell`);
        break;
      }
      case 'two': {
        const pts = pathPoints(g.index!);
        const j = arrowUnder(g.now.x, g.now.y, g.index!);
        const qts = j !== null ? pathPoints(j) : null;
        if (pts) line(pts.mid, qts ? qts.mid : g.at);
        host.status(j !== null ? 'A 2-cell between the two arrows' : '');
        break;
      }
      case 'end': {
        const to = placeAt(g.at);
        const tv = to ? placeView(to) : null;
        line(g.anchor!, tv?.filled ? tv.centre : g.at);
        host.status(tv?.filled ? `The ${g.end} at ${to!.row}-${to!.column}` : '');
        break;
      }
      case 'middle': {
        const r = middleValue(g);
        gDrag.append(s('circle', { cx: num(g.at[0]), cy: num(g.at[1]), r: num(3.5 * u), class: 'cd-predict-dot' }));
        host.status(r?.words ?? '');
        break;
      }
      case 'label': {
        const pts = pathPoints(g.index!);
        if (!pts) break;
        const t = alongPath(pts, g.at);
        const q = pts.el.getPointAtLength(pts.len * t);
        gDrag.append(s('circle', { cx: num(q.x), cy: num(q.y), r: num(4 * u), class: 'cd-predict-dot' }));
        host.status(`The label at ${Math.round(t * 100) / 100} of the way`);
        break;
      }
      case 'sep': {
        const f = view.frame;
        if (f) line(g.axis === 'column' ? [g.at[0], f[1]] : [f[0], g.at[1]], g.axis === 'column' ? [g.at[0], f[3]] : [f[2], g.at[1]]);
        host.status(sepValue(g)?.words ?? '');
        break;
      }
    }
  }

  function finish(g: Gesture): void {
    switch (g.kind) {
      case 'move': {
        const to = placeAt(g.at);
        if (to && g.from && !samePlace(to, g.from)) run((d, c) => E.moveCell(d, g.from!, to, c), { grid: true });
        else host.status('');
        break;
      }
      case 'draw': {
        const to = placeAt(g.at);
        if (!to || !g.from || (samePlace(to, g.from) && !g.left)) {
          host.status('');
          break;
        }
        run((d) => E.draw(d, g.from!, to, g.left ?? 'right'), { grid: true });
        break;
      }
      case 'two': {
        const j = arrowUnder(g.now.x, g.now.y, g.index!);
        if (j !== null) run((d) => E.twoCell(d, g.index!, j), { grid: true });
        else host.status('');
        break;
      }
      case 'end': {
        const to = placeAt(g.at);
        if (to) run((d, c) => E.moveEnd(d, g.index!, g.end!, to, c), { grid: true });
        break;
      }
      case 'middle': {
        const r = middleValue(g);
        if (r) run(r.make);
        break;
      }
      case 'label': {
        const pts = pathPoints(g.index!);
        if (pts) {
          const t = alongPath(pts, g.at);
          run((d) => E.labelPos(d, g.index!, g.k!, t, true));
        }
        break;
      }
      case 'sep': {
        const r = sepValue(g);
        if (r) run(r.make);
        break;
      }
    }
  }

  for (const g of [gItems, gHands]) {
    g.addEventListener('pointerdown', down);
    g.addEventListener('dblclick', (e) => {
      const t = e.target as Element;
      const hEl = t.closest('[data-cdh^="label:"]');
      const el = t.closest('[data-cd]');
      const sel = el ? selOf(el.getAttribute('data-cd')) : null;
      if (!hEl && !sel) return;
      e.stopPropagation();
      e.preventDefault();
      if (hEl && selection?.kind === 'arrow') labelField(selection.index, Number(hEl.getAttribute('data-cdh')!.split(':')[1]));
      else if (sel?.kind === 'cell') cellField({ row: sel.row, column: sel.column }, null);
      else if (sel?.kind === 'arrow') {
        select(sel, 'canvas');
        labelField(sel.index, diagram()?.arrows[sel.index]?.labels.length ? 0 : null);
      }
    });
  }

  /** Delete: a cell's text (a cell arrows touch keeps them as `{}`; again, or a cell with no text, takes them too), an arrow, a row or a column. */
  function removeSelected(sel: CdSelection): void {
    if (sel.kind === 'arrow') run((d) => E.removeOne(d, sel.index), { grid: true });
    else if (sel.kind === 'row' || sel.kind === 'column') run((d, c) => E.removeLine(d, sel.kind, sel.kind === 'row' ? sel.row : sel.column, c), { grid: true });
    else {
      const p = { row: sel.row, column: sel.column };
      run((d, c) => {
        const o = E.cellText(d, p, '');
        return 'refused' in o || o.reps.length === 0 ? E.clearCell(d, p, c) : o;
      });
    }
  }

  /** Option + an arrow key: the nearest cell that way along the row or column. */
  function cellThatWay(d: Diagram, p: Place, k: string): Place | null {
    const [dr, dc] = k === 'ArrowRight' ? [0, 1] : k === 'ArrowLeft' ? [0, -1] : k === 'ArrowDown' ? [1, 0] : [-1, 0];
    for (let r = p.row + dr, c = p.column + dc; r >= 1 && c >= 1 && r <= d.rows.length && c <= d.columns; r += dr, c += dc) {
      const cell = diagramCell(d, r, c);
      if (cell && !cell.empty) return { row: r, column: c };
    }
    return null;
  }

  /** The window's menu: Delete removes the selection, View → Grid is the canvas bar's Grid; the item mode's arranging does nothing in a diagram. */
  const ITEM_ONLY = /^(select-all|duplicate|group|ungroup|forward|backward|front|back|align-.*|distribute-.*|layer-.*|clip-.*|make-style|make-repeat|unroll|snap-grid|snap-points|guides)$/;
  function command(action: string): boolean {
    if (action === 'delete') {
      if (selection) removeSelected(selection);
      return true;
    }
    if (action === 'grid') {
      gridBox.checked = !gridBox.checked;
      drawOverlay();
      return true;
    }
    return ITEM_ONLY.test(action);
  }

  // the tools' state, once every binding above exists (setTool reads the gesture and draws the hands)
  setTool('select');

  // ---------------------------------------------------------------- the canvas

  function drawOverlay(): void {
    gLines.replaceChildren();
    gItems.replaceChildren();
    gSel.replaceChildren();
    const d = diagram();
    const v = refresh();
    checkSelection(d);
    chip.textContent = diagramChip(d);
    if (!d || !v.frame) {
      drawHands();
      return;
    }
    const f = v.frame;
    if (gridBox.checked) {
      v.xs.forEach((x, i) => gLines.append(s('line', { x1: num(x), x2: num(x), y1: num(f[1]), y2: num(f[3]), class: `cd-line${i >= v.columns ? ' beyond' : ''}` })));
      v.ys.forEach((y, i) => gLines.append(s('line', { y1: num(y), y2: num(y), x1: num(f[0]), x2: num(f[2]), class: `cd-line${i >= v.rows ? ' beyond' : ''}` })));
    }
    const block = v.mode === 'block' ? (v.why ?? 'the diagram is shown as a whole') : null;
    if (block) gLines.append(titled(rect(f, { class: 'cd-block' }), `Shown as a whole: ${block}`));
    // cells: their nodes' boxes
    for (const p of v.places) {
      if (!p.filled) continue;
      const g = s('g', { class: `item cd-cell${block ? ' shown' : ''}`, 'data-cd': `cell:${p.row}-${p.column}` });
      g.append(rect(p.box, { class: 'hit-box' }));
      if (block) g.append(rect(p.box, { class: 'cd-shown' }));
      titled(g, block ? `Cell ${p.row}-${p.column}, shown: ${block}` : `Cell ${p.row}-${p.column}`);
      gItems.append(g);
    }
    // arrows over the cells: their paths and labels
    for (const a of v.arrows) {
      if (!a.path) continue;
      const shown = block !== null || a.status === 'shown';
      const g = s('g', { class: `item cd-arrow${shown ? ' shown' : ''}`, 'data-cd': `arrow:${a.index}` });
      g.append(s('path', { d: a.path, class: 'hit' }));
      for (const b of a.labelBoxes) g.append(rect(b, { class: 'hit-box' }));
      if (shown) g.append(s('path', { d: a.path, class: 'cd-shown' }));
      else if (a.labels === 'shown') for (const b of a.labelBoxes) g.append(rect(b, { class: 'cd-shown' }));
      const arrow = d.arrows[a.index]!;
      const words = `Arrow ${arrow.home.row}-${arrow.home.column}`;
      titled(g, block ? `${words}, shown: ${block}` : a.status === 'shown' ? `${words}, shown: ${a.why ?? ''}` : a.labels === 'shown' ? `${words}; its labels are shown: ${a.labelsWhy ?? ''}` : words);
      gItems.append(g);
    }
    for (const u of v.unread) if (u.path) gItems.append(titled(s('path', { d: u.path, class: 'cd-unread' }), unreadWhy(d, v, u)));
    // the selection
    if (selection) {
      const sel = selection;
      if (sel.kind === 'cell') {
        const p = v.places.find((x) => x.row === sel.row && x.column === sel.column);
        if (p) gSel.append(rect(p.box, { class: `sel-box cd-selbox${block ? ' shown' : ''}` }));
      } else if (sel.kind === 'arrow') {
        const a = v.arrows[sel.index];
        const shown = block !== null || a?.status === 'shown';
        if (a?.path) gSel.append(s('path', { d: a.path, class: `sel${shown ? ' shown' : ''}` }));
        for (const b of a?.labelBoxes ?? []) gSel.append(rect(b, { class: `sel-box${shown ? ' shown' : ''}` }));
      } else {
        const band = bandOf(v, sel);
        if (band) gSel.append(rect(band, { class: 'cd-band' }));
      }
    }
    drawHands();
  }

  /** A row's or column's band across the grid: between the midpoints to its neighbours. */
  function bandOf(v: DiagramView, sel: CdSelection): number[] | null {
    if (!v.frame) return null;
    const f = v.frame;
    if (sel.kind === 'column') {
      const [a, b] = extent(v.xs, sel.column, f[0], f[2]);
      return [a, f[1], b, f[3]];
    }
    if (sel.kind === 'row') {
      const [a, b] = extent(v.ys, sel.row, f[3], f[1]);
      return [f[0], Math.min(a, b), f[2], Math.max(a, b)];
    }
    return null;
  }

  /** The extent of the n-th of origins `vs` (1-based): to the midpoints with its neighbours, the frame's edges at the ends. */
  function extent(vs: readonly number[], n: number, first: number, last: number): [number, number] {
    const at = vs[n - 1]!;
    const before = n >= 2 ? (vs[n - 2]! + at) / 2 : first;
    const after = n < vs.length ? (vs[n]! + at) / 2 : last;
    return [before, after];
  }

  /** Headings and dots: a fixed size on the screen, drawn again at each zoom. */
  function drawHands(): void {
    gHands.replaceChildren();
    const d = diagram();
    const v = view;
    if (!d || !v.frame) return;
    const u = host.px();
    const f = v.frame;
    // empty places: a dot, a place to click
    if (placesBox.checked)
      for (const p of v.places) {
        if (p.filled) continue;
        const g = s('g', { class: `item cd-place${p.beyond ? ' beyond' : ''}`, 'data-cd': `cell:${p.row}-${p.column}` });
        g.append(s('circle', { cx: num(p.centre[0]), cy: num(p.centre[1]), r: num(7 * u), class: 'hit-box' }));
        g.append(s('circle', { cx: num(p.centre[0]), cy: num(p.centre[1]), r: num(2.2 * u), class: 'cd-dot' }));
        titled(g, p.beyond ? `Place ${p.row}-${p.column}, beyond the grid` : `An empty place, ${p.row}-${p.column}`);
        gHands.append(g);
      }
    // headings: a strip above the grid, one at its left
    const H = 16 * u;
    const gap = 6 * u;
    const top = f[3] + gap;
    const left = f[0] - gap - 2 * H;
    const label = (x: number, y: number, words: string): SVGTextElement => {
      const t = s('text', { transform: `matrix(${num(u)} 0 0 ${num(-u)} ${num(x)} ${num(y)})`, class: 'cd-head-text', 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      t.textContent = words;
      return t;
    };
    const edits = notEditable() === null;
    const columns = s('g', { class: 'cd-heads columns' });
    const rows = s('g', { class: 'cd-heads rows' });
    gHands.append(columns, rows);
    /** A `+` that inserts a row or column there, shown while the pointer is over the headings. */
    const plus = (x: number, y: number, kind: 'row' | 'column', k: number): SVGGElement => {
      const g = s('g', { class: 'cd-plus', 'data-cdh': `plus-${kind}:${k}`, 'data-testid': `picture-diagram-plus-${kind}-${k}` });
      const r = 5.5 * u;
      g.append(s('circle', { cx: num(x), cy: num(y), r: num(r), class: 'cd-plus-disc' }), s('path', { d: `M${num(x - r / 2)} ${num(y)}H${num(x + r / 2)}M${num(x)} ${num(y - r / 2)}V${num(y + r / 2)}`, class: 'cd-plus-mark' }));
      return titled(g, `Insert a ${kind} before ${kind} ${k}`);
    };
    for (let c = 1; c <= v.columns; c++) {
      const [a, b] = extent(v.xs, c, f[0], f[2]);
      const on = selection?.kind === 'column' && selection.column === c;
      const g = s('g', { class: `cd-head column${on ? ' sel' : ''}`, 'data-cd': `column:${c}`, 'data-testid': `picture-diagram-column-${c}` });
      g.append(rect([a + 0.5 * u, top, b - 0.5 * u, top + H], { class: 'cd-head-box' }), label(v.xs[c - 1]!, top + H / 2, String(c)));
      columns.append(titled(g, `Column ${c}: select it`));
      if (edits) columns.append(plus(a, top + H + 8 * u, 'column', c));
      if (edits && c < v.columns) {
        const x = (v.xs[c - 1]! + v.xs[c]!) / 2;
        columns.append(titled(rect([x - 3 * u, top, x + 3 * u, top + H], { class: 'cd-sep column', 'data-cdh': `sep-column:${c}`, 'data-testid': `picture-diagram-sep-column-${c}` }), 'Drag: the column sep of the whole diagram (tikz-cd’s words; with ⌥, free); with Shift, this gap only'));
      }
    }
    for (let r = 1; r <= v.rows; r++) {
      const [a, b] = extent(v.ys, r, f[3], f[1]);
      const on = selection?.kind === 'row' && selection.row === r;
      const g = s('g', { class: `cd-head row${on ? ' sel' : ''}`, 'data-cd': `row:${r}`, 'data-testid': `picture-diagram-row-${r}` });
      g.append(rect([left, Math.min(a, b) + 0.5 * u, left + 2 * H, Math.max(a, b) - 0.5 * u], { class: 'cd-head-box' }), label(left + H, v.ys[r - 1]! + 0.55 * v.ex, String(r)));
      rows.append(titled(g, `Row ${r}: select it`));
      if (edits) rows.append(plus(left - 8 * u, Math.max(a, b), 'row', r));
      if (edits && r < v.rows) {
        const y = (v.ys[r - 1]! + v.ys[r]!) / 2;
        rows.append(titled(rect([left, y - 3 * u, left + 2 * H, y + 3 * u], { class: 'cd-sep row', 'data-cdh': `sep-row:${r}`, 'data-testid': `picture-diagram-sep-row-${r}` }), 'Drag: the row sep of the whole diagram (tikz-cd’s words; with ⌥, free); with Shift, this gap only'));
      }
    }
    // the selected arrow's handles: its ends, its middle, its labels and their flips
    if (edits && tool === 'select' && selection?.kind === 'arrow' && view.arrows[selection.index]?.status === 'editable') {
      const i = selection.index;
      const pts = pathPoints(i);
      const a = d.arrows[i];
      const av = view.arrows[i]!;
      if (pts && a) {
        // the labels first: the ends and the diamond over them, where a label sits on the path
        if (av.labels !== 'shown' && av.labelBoxes.length === a.labels.length)
          av.labelBoxes.forEach((b, k) => {
            gHands.append(titled(rect(b, { class: 'cd-handle label', 'data-cdh': `label:${k}`, 'data-testid': `picture-diagram-handle-label-${k}` }), 'Drag along the arrow to move the label; double-click to edit its text'));
            const cx = b[2] + 5 * u;
            const cy = b[3] + 5 * u;
            const g = s('g', { class: 'cd-handle flip', 'data-cdh': `flip:${k}`, 'data-testid': `picture-diagram-handle-flip-${k}` });
            g.append(s('circle', { cx: num(cx), cy: num(cy), r: num(4 * u) }), s('path', { d: `M${num(cx - 2 * u)} ${num(cy + 1 * u)}L${num(cx)} ${num(cy + 2.5 * u)}L${num(cx + 2 * u)} ${num(cy + 1 * u)}M${num(cx - 2 * u)} ${num(cy - 1 * u)}L${num(cx)} ${num(cy - 2.5 * u)}L${num(cx + 2 * u)} ${num(cy - 1 * u)}`, class: 'cd-flip-mark' }));
            gHands.append(titled(g, 'Put the label on the arrow’s other side (\')'));
          });
        const r = 4.5 * u;
        const end = (name: 'start' | 'target', p: Pt): void =>
          void gHands.append(titled(s('circle', { cx: num(p[0]), cy: num(p[1]), r: num(r), class: `cd-handle end ${name}`, 'data-cdh': name, 'data-testid': `picture-diagram-handle-${name}` }), name === 'start' ? 'Drag to another cell: the arrow starts there' : 'Drag to another cell: the arrow ends there'));
        end('start', pts.start);
        end('target', pts.end);
        if (arrowLine(i)) {
          const [x, y] = pts.mid;
          gHands.append(titled(s('path', { d: `M${num(x)} ${num(y - r)}L${num(x + r)} ${num(y)}L${num(x)} ${num(y + r)}L${num(x - r)} ${num(y)}Z`, class: 'cd-handle middle', 'data-cdh': 'middle', 'data-testid': 'picture-diagram-handle-middle' }), 'Drag across the arrow to shift it (with ⌥, freely); with Shift, to bend it'));
        }
      }
    }
  }

  // ---------------------------------------------------------------- the structure list

  function drawTree(): void {
    const d = diagram();
    const v = refresh();
    checkSelection(d);
    const rows = structureOf(d, v);
    const c = diagramCounts(d, v);
    host.counts.textContent = d ? `${c.cells} ${c.cells === 1 ? 'cell' : 'cells'}, ${c.arrows} ${c.arrows === 1 ? 'arrow' : 'arrows'}${c.shown ? `, ${c.shown} shown` : ''}` : '';
    const key = selection ? selKey(selection) : null;
    host.tree.replaceChildren(
      ...rows.map((r) => {
        const attrs: Record<string, string> = { class: `cd-${r.kind}`, 'data-status': r.status, role: 'option', title: r.why };
        if (r.select) attrs['data-cd'] = selKey(r.select);
        const li = h('li', attrs, glyph(r.kind), h('span', { class: 'tp-label' }, r.label));
        if (r.detail) li.append(h('span', { class: 'tp-detail' }, r.detail));
        li.style.paddingLeft = `${10 + 14 * r.depth}px`;
        if (r.status === 'shown') li.append(h('span', { class: 'tp-pill' }, 'shown'));
        else if (r.labelsShown) li.append(h('span', { class: 'tp-pill', title: r.labelsShown }, 'labels shown'));
        if (key && r.select && selKey(r.select) === key) {
          li.classList.add('sel');
          li.setAttribute('aria-selected', 'true');
        }
        return li;
      }),
    );
    if (rows.length === 0) host.tree.append(h('li', {}, h('span', { class: 'note' }, 'The text is not a tikzcd environment.')));
  }

  // ---------------------------------------------------------------- the Inspector

  function drawInspector(): void {
    const d = diagram();
    const data = inspectorOf(d, view, selection);
    const key = `${JSON.stringify(data)}\0${d?.text ?? ''}\0${view.mode}\0${view.arrows.map((a) => a.status + a.labels).join()}`;
    if (key === inspectorKey) return;
    inspectorKey = key;
    const ctl = inspectorControls(d, view, selection, actions);
    const out: Node[] = [h('p', { class: 'tp-ihead' }, h('b', { 'data-testid': 'picture-diagram-head' }, data.head), h('span', { class: 'tp-detail' }, data.detail))];
    for (const sec of data.sections)
      out.push(
        section(
          sec.name,
          sec.fields.map((f) => {
            const control = f.id ? ctl.controls.get(f.id) : undefined;
            // the words stay, hidden, for the tests' probe; the control is what is seen
            const value = h('span', { class: `cd-value${f.mono ? ' mono' : ''}` }, f.value);
            if (f.id) value.dataset['testid'] = f.id;
            if (control) {
              value.hidden = true;
              control.append(value);
            }
            const shown = control ?? value;
            return f.label ? ([f.label, shown] as const) : shown;
          }),
          sec.id,
        ),
      );
    out.push(...ctl.after);
    for (const w of data.why) out.push(h('p', { class: 'why', 'data-testid': 'picture-why' }, w));
    if (data.note) out.push(h('p', { class: 'note' }, data.note));
    host.inspector.replaceChildren(...out);
  }

  // ---------------------------------------------------------------- keys

  function key(e: KeyboardEvent, where: { typing: boolean; listing: boolean }): boolean {
    if (where.typing || e.metaKey || e.ctrlKey) return false;
    const active = document.activeElement;
    const inControl = !!(active && active.closest('input, select, textarea, button, .tp-tree'));
    if (e.key === 'Escape') {
      if (gesture) cancelGesture();
      else if (tool !== 'select') setTool('select');
      else if (selection) select(null, 'key');
      else return false;
      e.preventDefault();
      return true;
    }
    if (where.listing) return false;
    const d = diagram();
    const sel = selection;
    const arrowKey = e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if (arrowKey) {
      if (inControl || !d) return false;
      e.preventDefault();
      e.stopPropagation();
      if (e.altKey) {
        // a new arrow from the selected cell to the nearest cell that way
        if (sel?.kind !== 'cell') return true;
        const to = cellThatWay(d, sel, e.key);
        if (!to) host.status('No cell that way');
        else run((dd) => E.draw(dd, { row: sel.row, column: sel.column }, to), { grid: true });
        return true;
      }
      const next = moveSelection(d, sel, e.key);
      if (!sameSelection(next, sel)) select(next, 'key');
      return true;
    }
    if (inControl || e.altKey || !d) return false;
    if (e.key === 'Enter' && sel?.kind === 'cell') {
      e.preventDefault();
      cellField({ row: sel.row, column: sel.column }, null);
      return true;
    }
    if (e.key === 'Enter' && sel?.kind === 'arrow') {
      e.preventDefault();
      labelField(sel.index, d.arrows[sel.index]?.labels.length ? 0 : null);
      return true;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
      e.preventDefault();
      removeSelected(sel);
      return true;
    }
    // with a cell or a place selected, typing starts its text; otherwise V, A and T choose the tools
    if (sel?.kind === 'cell' && e.key.length === 1 && e.key !== ' ') {
      e.preventDefault();
      cellField({ row: sel.row, column: sel.column }, e.key);
      return true;
    }
    if (sel?.kind === 'arrow' && e.key === "'") {
      e.preventDefault();
      run((dd) => E.flipLabel(dd, sel.index));
      return true;
    }
    if (sel?.kind === 'arrow' && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      labelField(sel.index, null);
      return true;
    }
    const t = ({ v: 'select', a: 'arrow', t: 'text' } as const)[e.key.toLowerCase() as 'v' | 'a' | 't'];
    if (t) {
      e.preventDefault();
      setTool(t);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- the probe

  function probe(): DiagramProbe {
    const d = diagram();
    const v = refresh();
    const data = inspectorOf(d, v, selection);
    const fields: Record<string, string> = {};
    for (const sec of data.sections) for (const f of sec.fields) if (f.id) fields[f.id] = f.value;
    const centre = (el: Element | null): { x: number; y: number } | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    return {
      chip: diagramChip(d),
      selection,
      mode: v.mode,
      why: v.why,
      current: v.current,
      rows: v.rows,
      columns: v.columns,
      list: structureOf(d, v).map((r) => ({ kind: r.kind, label: r.label, detail: r.detail, status: r.status, why: r.why, labelsShown: r.labelsShown ?? null })),
      arrows: v.arrows.map((a) => ({ status: a.status, why: a.why, labels: a.labels, drawn: !!a.path })),
      places: v.places.length,
      dots: gHands.querySelectorAll('.cd-dot').length,
      lines: gLines.querySelectorAll('.cd-line').length,
      inspector: { head: data.head, detail: data.detail, fields, why: data.why },
      cellClient: (row, column) => {
        const p = v.places.find((x) => x.row === row && x.column === column);
        return p ? host.clientAt(p.centre) : null;
      },
      arrowClient: (index) => {
        const path = gItems.querySelector<SVGPathElement>(`[data-cd="arrow:${index}"] path.hit`);
        if (!path) return null;
        const m = path.getScreenCTM();
        const len = path.getTotalLength();
        if (!m || !(len > 0)) return null;
        const p = path.getPointAtLength(len / 2).matrixTransform(m);
        return { x: p.x, y: p.y };
      },
      headingClient: (kind, n) => centre(gHands.querySelector(`[data-cd="${kind}:${n}"] .cd-head-box`)),
      unread: v.unread.length,
      tool,
      pending: pending !== null,
      field: field ? field.input.value : null,
      handleClient: (name) => centre(gHands.querySelector(`[data-cdh="${name}"]`)),
      alongClient: (t, off = 0) => {
        if (selection?.kind !== 'arrow') return null;
        const pts = pathPoints(selection.index);
        const line = arrowLine(selection.index);
        if (!pts) return null;
        const q = pts.el.getPointAtLength(pts.len * t);
        let p: Pt = [q.x, q.y];
        if (off && line) {
          const [a, b] = line;
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          p = [p[0] - ((b[1] - a[1]) / L) * off, p[1] + ((b[0] - a[0]) / L) * off];
        }
        return host.clientAt(p);
      },
    };
  }

  return {
    drawOverlay,
    drawHands,
    drawTree,
    drawInspector,
    fromSource(offset) {
      const d = diagram();
      select(d ? selectionAt(d, offset) : null, 'source');
    },
    clear() {
      if (selection) select(null, 'canvas');
    },
    select(sel) {
      select(sel, 'canvas');
    },
    key,
    ran,
    command,
    grid: () => gridBox.checked,
    probe,
  };
}
