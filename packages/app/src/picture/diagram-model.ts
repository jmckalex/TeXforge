/**
 * The picture window's diagram mode, its model (docs/24-tikz-cd.md §4), pure: no DOM. A tikz-cd
 * diagram is looked at as what it is: a grid of places, cells with text at some of them, arrows
 * between them. What the canvas draws over TeX's page (the grid's lines through each row's and
 * column's origin and one more row and column beyond, the places, the cells' boxes, the arrows'
 * paths and their labels' boxes), the structure list's rows (the cells by row, each with the
 * arrows written in it), what the Inspector shows, and how a selection is tied to the source.
 *
 * Geometry is TeX's: the capture's G record (the grid's origins, em and ex), its C records (each
 * cell's node, placed) and each arrow's statement (its path from border to border, its label
 * nodes), tied to the source by packages/tikz `matchDiagram`. A cell is found by its place, an
 * arrow by its place in reading order, so the canvas keeps showing the last typeset diagram while
 * the source pane is a keystroke ahead (an arrow only while the arrows read are the same in number
 * and homes). Nothing is tied by line: a diagram read whole (amsmath's alignments, an argument)
 * has every arrow on one line.
 */

import type { ArrowMatch, CapCell, CapNode, CdArrow, CdCell, CdLabel, Diagram, DiagramMatch, Option, Pt } from '@texforge/tikz';
import { COLOURS, diagramCell, diagramCells, endText, isColour, matchDiagram, readDiagram, WIDTHS } from '@texforge/tikz';
import { nodeBox, pathData, type Box, type Typeset } from './model.ts';

// ---------------------------------------------------------------- a typeset diagram

/** A capture read as a diagram, against the text it was made for. */
export interface DiagramTypeset {
  text: string;
  diagram: Diagram | null;
  match: DiagramMatch;
}

/** The diagram of a typeset picture (its capture checked against its text, docs/24 §2.4). */
export function diagramTypesetOf(t: Typeset): DiagramTypeset {
  const diagram = readDiagram(t.text);
  return { text: t.text, diagram, match: matchDiagram(diagram, t.match.capture) };
}

/** A picture window's text is a tikz-cd diagram (`\begin{tikzcd}` or plain TeX's `\tikzcd`): the window opens in diagram mode. */
export const isDiagramText = (text: string): boolean => readDiagram(text) !== null;

// ---------------------------------------------------------------- selection

/** What is selected in a diagram: a place (a cell, or an empty place), an arrow (by reading order), a row or a column. */
export type CdSelection = { kind: 'cell'; row: number; column: number } | { kind: 'arrow'; index: number } | { kind: 'row'; row: number } | { kind: 'column'; column: number };

export const sameSelection = (a: CdSelection | null, b: CdSelection | null): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The text a selection stands for in the source: a cell's own text (its content when it has none of its own), an arrow's command, a row; for an empty place, a point inside it. */
export function selectionSpan(d: Diagram, sel: CdSelection): { from: number; to: number } | null {
  switch (sel.kind) {
    case 'arrow': {
      const a = d.arrows[sel.index];
      return a ? { ...a.span } : null;
    }
    case 'row': {
      const r = d.rows[sel.row - 1];
      if (!r) return null;
      const cells = r.cells.filter((c) => !c.empty);
      return cells.length ? { from: cells[0]!.content.from, to: cells[cells.length - 1]!.content.to } : { from: r.span.from, to: r.span.from };
    }
    case 'column': {
      const c = d.rows.map((r) => r.cells[sel.column - 1]).find((x) => x && !x.empty);
      return c ? cellSpan(c) : null;
    }
    case 'cell': {
      const c = diagramCell(d, sel.row, sel.column);
      if (!c) return null;
      if (c.empty) {
        // between the separators: after a blank when there is one
        const at = Math.min(c.span.to, c.span.from + (d.text[c.span.from] === ' ' ? 1 : 0));
        return { from: at, to: at };
      }
      return cellSpan(c);
    }
  }
}

const cellSpan = (c: CdCell): { from: number; to: number } => (c.text.from < c.text.to ? { ...c.text } : { ...c.content });

/** What the source pane's cursor at `offset` is in: an arrow's command, else a cell or an empty place; null between them (a separator, the options). */
export function selectionAt(d: Diagram, offset: number): CdSelection | null {
  const ai = d.arrows.findIndex((a) => a.span.from <= offset && offset < a.span.to);
  if (ai >= 0) return { kind: 'arrow', index: ai };
  for (const c of diagramCells(d)) {
    const inside = c.empty ? c.span.from <= offset && offset <= c.span.to : c.content.from <= offset && offset <= c.content.to;
    if (inside) return { kind: 'cell', row: c.row, column: c.column };
  }
  return null;
}

/** The selection after an arrow key: the next place that way (within the grid as read), the next row or column for a row's or column's; the first place from nothing. */
export function moveSelection(d: Diagram, sel: CdSelection | null, key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'): CdSelection | null {
  const rows = d.rows.length;
  const columns = Math.max(1, d.columns);
  if (rows === 0) return null;
  const [dr, dc] = key === 'ArrowLeft' ? [0, -1] : key === 'ArrowRight' ? [0, 1] : key === 'ArrowUp' ? [-1, 0] : [1, 0];
  const clamp = (v: number, n: number): number => Math.max(1, Math.min(n, v));
  if (!sel) return { kind: 'cell', row: 1, column: 1 };
  if (sel.kind === 'row') return dr ? { kind: 'row', row: clamp(sel.row + dr, rows) } : { kind: 'cell', row: sel.row, column: dc > 0 ? 1 : columns };
  if (sel.kind === 'column') return dc ? { kind: 'column', column: clamp(sel.column + dc, columns) } : { kind: 'cell', row: dr > 0 ? 1 : rows, column: sel.column };
  if (sel.kind === 'arrow') {
    const a = d.arrows[sel.index];
    return a ? { kind: 'cell', row: a.home.row, column: a.home.column } : null;
  }
  return { kind: 'cell', row: clamp(sel.row + dr, rows), column: clamp(sel.column + dc, columns) };
}

// ---------------------------------------------------------------- words

/** TeX squashed to one short line. */
export const short = (s: string, n = 18): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A cell's text, short; `r-c` for an empty place. */
export function placeWords(d: Diagram, row: number, column: number): string {
  const c = diagramCell(d, row, column);
  const t = c && !c.empty ? d.text.slice(c.text.from, c.text.to) : '';
  return t ? short(t) : `${row}-${column}`;
}

/** An arrow's end in words: its cell's text, or the name it ends at. */
export function endWords(d: Diagram, a: CdArrow, which: 'start' | 'target'): string {
  const e = which === 'start' ? a.start : a.target;
  return e.kind === 'place' ? placeWords(d, e.row, e.column) : e.name;
}

/** A label's text as written. */
export const labelText = (d: Diagram, l: CdLabel): string => d.text.slice(l.text.from, l.text.to);

/** An arrow in words for the structure list: "A → B". */
export const arrowWords = (d: Diagram, a: CdArrow): string => `${endWords(d, a, 'start')} → ${endWords(d, a, 'target')}`;

// ---------------------------------------------------------------- geometry

export interface PlaceView {
  row: number;
  column: number;
  /** Its node's centre as TeX placed it; for an empty place, its dot (canvas pt). */
  centre: Pt;
  /** Its node's box; for an empty place, a small box round its dot. */
  box: Box;
  /** A cell with text (or `{}`) in the source pane's text, and a node in the run. */
  filled: boolean;
  /** One row or column beyond the grid's last. */
  beyond: boolean;
}

export interface ArrowView {
  /** Its place in the source pane's diagram's `arrows` (reading order: TeX's drawing order). */
  index: number;
  /** editable: confirmed (docs/24 §2.4); shown: drawn by TeX, not edited by hand; unknown: not typeset yet. */
  status: 'editable' | 'shown' | 'unknown';
  why: string | null;
  labels: 'editable' | 'shown' | 'unknown';
  labelsWhy: string | null;
  /** Its path as TeX built it (SVG path data, canvas pt); null without geometry for it. */
  path: string | null;
  /** Its label nodes' boxes. */
  labelBoxes: Box[];
}

export interface DiagramView {
  /** The grid as the source pane's text has it (the most cells in a row). */
  rows: number;
  columns: number;
  /** Column and row origins on the canvas, with one more of each beyond the last (columns + 1, rows + 1); empty without a grid from the run. */
  xs: number[];
  ys: number[];
  /** What the grid's lines cover: the picture's box with the places beyond; null without a grid. */
  frame: Box | null;
  /** Every place of the grid and the row and column beyond. */
  places: PlaceView[];
  arrows: ArrowView[];
  /** Arrows the run drew that no `\arrow` of the text accounts for: drawn, not selectable. */
  unread: Array<{ row: number; column: number; path: string | null }>;
  /** block: the diagram as a whole is shown (its grid is not what its text shows, or the capture macros refused). */
  mode: 'editable' | 'block' | 'unknown';
  why: string | null;
  /** The canvas shows the source pane's text. */
  current: boolean;
  em: number;
  ex: number;
}

/** A C record's node box. */
const cellBox = (c: CapCell): Box | null => nodeBox({ anchors: c.anchors } as CapNode);

/** The step to the place beyond the last (canvas pt): the last gap, or a default of the separations' order. */
const beyondStep = (vs: readonly number[], fallback: number): number => (vs.length >= 2 ? vs[vs.length - 1]! - vs[vs.length - 2]! : fallback);

/**
 * What the canvas shows of the source pane's diagram `now`, from the last typeset diagram `t`:
 * places by place, arrows by reading order while the two read the same arrows (as many, from the
 * same homes).
 */
export function diagramView(now: Diagram | null, t: DiagramTypeset | null): DiagramView {
  const d = now ?? t?.diagram ?? null;
  const rows = d ? d.rows.length : 0;
  const columns = d ? d.columns : 0;
  const view: DiagramView = { rows, columns, xs: [], ys: [], frame: null, places: [], arrows: [], unread: [], mode: 'unknown', why: null, current: !!t && !!now && t.text === now.text, em: 10, ex: 4.3 };
  const m = t?.match ?? null;
  if (m) {
    view.mode = m.mode;
    view.why = m.why?.text ?? null;
  }
  // the arrows: their status and paths, tied by reading order while the readings agree
  const then = t?.diagram ?? null;
  const tied = !!now && !!then && !!m && now.arrows.length === then.arrows.length && now.arrows.every((a, i) => a.home.row === then.arrows[i]!.home.row && a.home.column === then.arrows[i]!.home.column);
  view.arrows = (now?.arrows ?? []).map((_, index): ArrowView => {
    const am: ArrowMatch | undefined = tied ? m!.arrows[index] : undefined;
    if (!am) return { index, status: 'unknown', why: null, labels: 'unknown', labelsWhy: null, path: null, labelBoxes: [] };
    const st = am.statement;
    const p = st ? pathData(st.path ?? st.drawn[0] ?? '') : '';
    return {
      index,
      status: am.status,
      why: am.why?.text ?? null,
      labels: am.labels,
      labelsWhy: am.labelsWhy?.text ?? null,
      path: p || null,
      labelBoxes: am.labelNodes.map(nodeBox).filter((b): b is Box => b !== null),
    };
  });
  const grid = m?.grid ?? null;
  if (!m || !grid || !d) return view;
  view.em = grid.em || 10;
  view.ex = grid.ex || 4.3;
  for (const s of m.unread) {
    const p = pathData(s.path ?? s.drawn[0] ?? '');
    view.unread.push({ row: s.arrow!.row, column: s.arrow!.column, path: p || null });
  }
  // origins: the run's, then on by the last gap (a column or row typed since is placed so until TeX says)
  const along = (vs: readonly number[], n: number, step: number): number[] => {
    const out = vs.slice(0, n);
    while (out.length < n + 1) out.push((out[out.length - 1] ?? 0) + step);
    return out;
  };
  view.xs = along(grid.x, Math.max(columns, 1), beyondStep(grid.x, 3.6 * view.em));
  view.ys = along(grid.y, Math.max(rows, 1), beyondStep(grid.y, -3.6 * view.em));
  const nodes = new Map<string, CapCell>();
  for (const c of m.cells) if (c.node) nodes.set(`${c.cell.row}-${c.cell.column}`, c.node);
  const dot = (x: number, y: number): { centre: Pt; box: Box } => {
    const centre: Pt = [x, y + 0.55 * view.ex];
    return { centre, box: [x - 0.6 * view.em, y - 0.45 * view.ex, x + 0.6 * view.em, y + 1.6 * view.ex] };
  };
  for (let r = 1; r <= Math.max(rows, 1) + 1; r++)
    for (let c = 1; c <= Math.max(columns, 1) + 1; c++) {
      const cell = r <= rows ? diagramCell(d, r, c) : null;
      const node = cell && !cell.empty ? nodes.get(`${r}-${c}`) : undefined;
      const box = node ? cellBox(node) : null;
      const beyond = r > rows || c > columns;
      if (node && box) view.places.push({ row: r, column: c, centre: node.anchors['center'] ?? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], box, filled: true, beyond });
      else view.places.push({ row: r, column: c, ...dot(view.xs[c - 1]!, view.ys[r - 1]!), filled: false, beyond });
    }
  // the lines' extent: the picture's box, with the places beyond and a margin of half a gap
  const bb = m.capture.bbox;
  const xs = [...view.xs, ...(bb ? [bb[0], bb[2]] : [])];
  const ys = [...view.ys, ...(bb ? [bb[1], bb[3]] : [])];
  const pad = 1.2 * view.em;
  view.frame = [Math.min(...xs) - (bb ? 0 : pad), Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + (bb ? 0 : pad)];
  return view;
}

// ---------------------------------------------------------------- the structure list

export interface StructureRow {
  /** What a click selects (null: a row that is not selectable, as an arrow drawn by a command). */
  select: CdSelection | null;
  kind: 'row' | 'cell' | 'arrow' | 'unread' | 'note';
  depth: number;
  label: string;
  detail: string;
  status: 'editable' | 'shown' | 'unknown' | 'none';
  /** The reason it is shown, or what its status means (the tooltip). */
  why: string;
  /** A second mark: an arrow whose labels are shown while it is editable. */
  labelsShown?: string;
}

const STATUS_WORDS = { editable: 'Editable: read whole, and TeX agrees with the reading', unknown: 'Not typeset yet' } as const;

/** The structure list: each row of the grid, its cells (each with the arrows written in it under it), then what the run drew that the text does not account for. */
export function structureOf(d: Diagram | null, v: DiagramView): StructureRow[] {
  if (!d) return [];
  const out: StructureRow[] = [];
  const block = v.mode === 'block' ? (v.why ?? 'the diagram is shown as a whole') : null;
  for (const r of d.rows) {
    const filled = r.cells.filter((c) => !c.empty);
    out.push({ select: { kind: 'row', row: r.row }, kind: 'row', depth: 0, label: `Row ${r.row}`, detail: `${filled.length} of ${r.cells.length} ${r.cells.length === 1 ? 'place' : 'places'} filled`, status: 'none', why: `Row ${r.row}: select it` });
    for (const c of r.cells) {
      if (c.empty && c.arrows.length === 0) continue;
      const text = d.text.slice(c.text.from, c.text.to);
      const status = block ? 'shown' : v.mode === 'unknown' ? 'unknown' : 'editable';
      out.push({
        select: { kind: 'cell', row: c.row, column: c.column },
        kind: 'cell',
        depth: 1,
        label: text ? short(text, 28) : c.arrows.length && !c.empty ? '(no text)' : '(empty)',
        detail: `${c.row}-${c.column}`,
        status,
        why: block ?? STATUS_WORDS[status === 'shown' ? 'editable' : status],
      });
      for (const a of c.arrows) {
        const i = d.arrows.indexOf(a);
        const av = v.arrows[i];
        const status = block ? 'shown' : (av?.status ?? 'unknown');
        const labels = a.labels.map((l) => short(labelText(d, l), 12)).filter((x) => x);
        const row: StructureRow = {
          select: { kind: 'arrow', index: i },
          kind: 'arrow',
          depth: 2,
          label: arrowWords(d, a),
          detail: labels.join(', '),
          status,
          why: block ?? (status === 'shown' ? (av?.why ?? 'Shown') : STATUS_WORDS[status]),
        };
        if (!block && status === 'editable' && av?.labels === 'shown') row.labelsShown = av.labelsWhy ?? 'Its labels are shown';
        out.push(row);
      }
    }
  }
  if (v.unread.length > 0) {
    out.push({ select: null, kind: 'note', depth: 0, label: 'Drawn by TeX alone', detail: 'not selectable', status: 'none', why: UNREAD_WORDS });
    for (const u of v.unread) out.push({ select: null, kind: 'unread', depth: 1, label: `An arrow from ${u.row}-${u.column}`, detail: unreadDetail(d, u), status: 'shown', why: unreadWhy(d, v, u) });
  }
  return out;
}

const UNREAD_WORDS = 'Arrows the run drew that the editor cannot tie to an \\arrow of the text: made by a command, or in a cell whose arrows are shown. TeX draws them; they take no click.';

/** The commands in an unread arrow's cell. */
const unreadDetail = (d: Diagram, u: { row: number; column: number }): string => (diagramCell(d, u.row, u.column)?.macros ?? []).map((x) => `\\${x}`).join(', ');

/** Why an arrow the run drew is not tied: its cell's arrows are shown (the reason), or a command made it. */
export function unreadWhy(d: Diagram, v: DiagramView, u: { row: number; column: number }): string {
  const i = d.arrows.findIndex((a) => a.home.row === u.row && a.home.column === u.column);
  const why = i >= 0 ? v.arrows[i]?.why : null;
  if (why) return `Drawn by TeX from ${u.row}-${u.column}, whose arrows are shown: ${why}. Not selectable.`;
  const macros = unreadDetail(d, u);
  return macros ? `Made by a command (${macros}) in ${u.row}-${u.column}: drawn by TeX, not selectable.` : `Drawn by TeX from ${u.row}-${u.column}, by no \\arrow of the text: not selectable.`;
}

/** Counts for the list's head: cells, arrows, and those shown. */
export function diagramCounts(d: Diagram | null, v: DiagramView): { cells: number; arrows: number; shown: number } {
  if (!d) return { cells: 0, arrows: 0, shown: 0 };
  const cells = diagramCells(d).filter((c) => !c.empty).length;
  const shown = v.mode === 'block' ? d.arrows.length : v.arrows.filter((a) => a.status === 'shown').length;
  return { cells, arrows: d.arrows.length, shown };
}

/** The title bar's chip: "commutative diagram, 3 × 3" (rows × columns as the text has them). */
export const diagramChip = (d: Diagram | null): string => (d ? `commutative diagram, ${d.rows.length} × ${d.columns}` : 'commutative diagram');

// ---------------------------------------------------------------- an arrow's keys, read (the Inspector shows them; later stages set them)

/** Whole arrows by name (docs/24 §1.4), as head, tail and line. */
const WHOLE: Readonly<Record<string, { head?: string; tail?: string; line?: string; reversed?: boolean }>> = {
  rightarrow: {},
  leftarrow: { reversed: true },
  hookrightarrow: { tail: 'hook' },
  hookleftarrow: { tail: 'hook', reversed: true },
  twoheadrightarrow: { head: 'two heads' },
  twoheadleftarrow: { head: 'two heads', reversed: true },
  rightarrowtail: { tail: 'tail' },
  leftarrowtail: { tail: 'tail', reversed: true },
  mapsto: { tail: 'maps to' },
  mapsfrom: { tail: 'maps to', reversed: true },
  dashrightarrow: { line: 'dashed' },
  dashleftarrow: { line: 'dashed', reversed: true },
  rightsquigarrow: { line: 'squiggly' },
  leftsquigarrow: { line: 'squiggly', reversed: true },
  rightharpoonup: { head: 'harpoon' },
  rightharpoondown: { head: "harpoon'" },
  leftharpoonup: { head: 'harpoon', reversed: true },
  leftharpoondown: { head: "harpoon'", reversed: true },
};
const HEADS = new Set(['two heads', 'harpoon', "harpoon'", 'no head']);
const TAILS = new Set(['hook', "hook'", 'tail', 'maps to', 'no tail']);
const LINES = new Set(['dashed', 'dotted', 'squiggly', 'Rightarrow', 'Leftarrow', 'Leftrightarrow', 'equal', 'dash', 'phantom', 'leftrightarrow', 'leftrightsquigarrow', 'rightleftharpoons', 'leftrightharpoons', 'Rrightarrow', 'Lleftarrow']);

/** What an arrow's bracket says, in words, for the Inspector: its heads, tails, line, shift, bend, crossing over, colour, width, and the keys the editor has no field for. */
export interface ArrowKeys {
  head: string;
  tail: string;
  line: string;
  shift: string;
  bend: string;
  crossingOver: boolean;
  colour: string;
  width: string;
  /** Every other key, as written. */
  other: string[];
}

/** An option's value as written, without one pair of braces round it. */
const valueOf = (text: string, o: Option): string => {
  if (!o.value) return '';
  const v = text.slice(o.value.from, o.value.to).trim();
  return v.startsWith('{') && v.endsWith('}') ? v.slice(1, -1).trim() : v;
};

export function arrowKeys(text: string, a: CdArrow): ArrowKeys {
  const k: ArrowKeys = { head: 'arrow (the default)', tail: 'none', line: 'solid', shift: '', bend: '', crossingOver: false, colour: '', width: '', other: [] };
  for (const o of a.options?.list ?? []) {
    if (o === a.direction || o === a.to || o === a.from || text[o.span.from] === '"' || o.key === 'swap' || o.key === "'") continue;
    const key = o.key;
    const v = valueOf(text, o);
    const whole = WHOLE[key];
    if (whole && !o.value) {
      if (whole.head) k.head = whole.head;
      if (whole.tail) k.tail = whole.tail;
      if (whole.line) k.line = whole.line;
      if (whole.reversed) k.other.push(`${key} (drawn from its target to its start)`);
    } else if (HEADS.has(key) && !o.value) k.head = key;
    else if (TAILS.has(key) && !o.value) k.tail = key;
    else if (LINES.has(key) && !o.value) k.line = key === 'Rightarrow' ? 'double (Rightarrow)' : key === 'equal' ? 'double, no head (equal)' : key === 'dash' ? 'no head (dash)' : key === 'phantom' ? 'none: a phantom (its labels alone)' : key;
    else if (key === 'shift left' || key === 'shift right') k.shift = `${key.slice(6)}${v ? ` ${v}` : ''}`;
    else if (key === 'bend left' || key === 'bend right') k.bend = `${key.slice(5)} ${v || '30'}°`;
    else if (key === 'crossing over' && !o.value) k.crossingOver = true;
    else if ((key === 'draw' || key === 'color') && v && isColour(v)) k.colour = v;
    else if (!o.value && isColour(key) && (COLOURS.includes(key) || key.includes('!'))) k.colour = key;
    else if (key === 'line width' && v) k.width = v;
    else if (WIDTHS.includes(key) && !o.value) k.width = key;
    else k.other.push(text.slice(o.span.from, o.span.to));
  }
  return k;
}

/** Where a label sits along its arrow, from its options. */
const POSITIONS: ReadonlyArray<[RegExp, string]> = [
  [/(^|,)\s*very near start\s*(,|$)/, 'very near start'],
  [/(^|,)\s*very near end\s*(,|$)/, 'very near end'],
  [/(^|,)\s*near start\s*(,|$)/, 'near start'],
  [/(^|,)\s*near end\s*(,|$)/, 'near end'],
  [/(^|,)\s*at start\s*(,|$)/, 'at start'],
  [/(^|,)\s*at end\s*(,|$)/, 'at end'],
  [/(^|,)\s*midway\s*(,|$)/, 'the middle'],
];

/** A label in words: its side seen along the arrow, on the arrow or beside it, where along it. */
export function labelWords(text: string, a: CdArrow, l: CdLabel): { side: 'left' | 'right'; on: boolean; position: string; options: string } {
  const raw = l.options ? text.slice(l.options.from, l.options.to).trim() : '';
  const opts = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw.startsWith('{') && raw.endsWith('}') ? raw.slice(1, -1) : raw;
  const on = /(^|,)\s*description\s*(,|$)/.test(opts);
  const pos = /(^|,)\s*pos\s*=\s*([^,]+)/.exec(opts);
  const position = pos ? `pos=${pos[2]!.trim()}` : (POSITIONS.find(([re]) => re.test(opts))?.[1] ?? 'the middle');
  return { side: l.swap !== a.swap ? 'right' : 'left', on, position, options: opts.trim() };
}

// ---------------------------------------------------------------- the Inspector (its words; diagram-inspector.ts puts controls in the fields that can be edited)

export interface InspectorField {
  label: string;
  value: string;
  /** TeX as written: in the source's type. */
  mono?: boolean;
  /** The test's handle. */
  id?: string;
}

export interface InspectorSection {
  name: string;
  id: string;
  fields: InspectorField[];
}

export interface InspectorData {
  head: string;
  detail: string;
  sections: InspectorSection[];
  /** Why what is selected is shown (each a line). */
  why: string[];
  note: string;
}

const STATUS_HEAD = { editable: 'Editable', shown: 'Shown only', unknown: 'Not typeset yet' } as const;
const placeName = (row: number, column: number): string => `row ${row}, column ${column} (${row}-${column})`;

/** The Inspector for a selection (null: the diagram itself). */
export function inspectorOf(d: Diagram | null, v: DiagramView, sel: CdSelection | null): InspectorData {
  if (!d) return { head: 'Not a diagram', detail: '', sections: [], why: [], note: 'The text is not a tikzcd environment: the editor reads it again once it is one.' };
  const block = v.mode === 'block' ? (v.why ?? 'the diagram is shown as a whole') : null;
  const text = d.text;
  if (!sel) {
    const opts = d.options?.list ?? [];
    const known = new Set(['row sep', 'column sep', 'sep', 'cramped']);
    const sepWords = (o: Option | null): string => (o ? valueOf(text, o) || 'normal' : 'normal (the default)');
    const forms = new Set(d.arrows.map((a) => a.syntax));
    const fields: InspectorField[] = [
      { label: 'Row sep', value: d.rowSep ? sepWords(d.rowSep) : d.sep ? `${valueOf(text, d.sep)} (sep)` : sepWords(null), mono: !!(d.rowSep || d.sep), id: 'diagram-row-sep' },
      { label: 'Column sep', value: d.columnSep ? sepWords(d.columnSep) : d.sep ? `${valueOf(text, d.sep)} (sep)` : sepWords(null), mono: !!(d.columnSep || d.sep), id: 'diagram-column-sep' },
      { label: 'Cramped', value: opts.some((o) => o.key === 'cramped') ? 'yes' : 'no', id: 'diagram-cramped' },
    ];
    const other = opts.filter((o) => !known.has(o.key)).map((o) => text.slice(o.span.from, o.span.to));
    const about: InspectorField[] = [
      { label: 'Manner', value: d.manner === 'absolute' ? 'absolute: every arrow names its places (from=, to=)' : d.manner === 'relative' ? 'relative: arrows by directions from their cells' : d.manner === 'mixed' ? 'both manners' : 'no arrows yet', id: 'diagram-manner' },
    ];
    if (forms.has('older')) about.push({ label: 'Syntax', value: 'the older syntax, \\arrow{dr}{f}, kept as written' });
    if (forms.has('short')) about.push({ label: 'Short commands', value: '\\rar, \\dar … kept as written' });
    if (d.ampersand !== '&') about.push({ label: 'Separator', value: d.ampersand, mono: true });
    if (d.form === 'plain') about.push({ label: 'Form', value: 'plain TeX: \\tikzcd … \\endtikzcd' });
    const sections: InspectorSection[] = [{ name: 'Layout', id: 'diagram-layout', fields }];
    if (other.length) sections.push({ name: 'Other', id: 'diagram-other', fields: other.map((o) => ({ label: '', value: o, mono: true })) });
    sections.push({ name: 'Diagram', id: 'diagram-about', fields: about });
    const c = diagramCounts(d, v);
    return {
      head: diagramChip(d).replace(/^c/, 'C'),
      detail: `${c.cells} ${c.cells === 1 ? 'cell' : 'cells'}, ${c.arrows} ${c.arrows === 1 ? 'arrow' : 'arrows'}${c.shown ? `, ${c.shown} shown` : ''}`,
      sections,
      why: block ? [`The whole diagram is shown: ${block}.`] : [],
      note: 'Select a cell, an arrow, or a row’s or column’s heading to see it here. Drag the line between two headings to change a separation; the source pane takes anything.',
    };
  }
  if (sel.kind === 'row' || sel.kind === 'column') {
    const n = sel.kind === 'row' ? sel.row : sel.column;
    const cells = sel.kind === 'row' ? (d.rows[n - 1]?.cells ?? []) : d.rows.map((r) => r.cells[n - 1]).filter((c): c is CdCell => !!c);
    // its extra space: `\\[…]` after the row, `&[…]` on the first row's separator before the column
    let extra = '';
    if (sel.kind === 'row') {
      const gap = d.rows[n - 1]?.gap;
      if (gap) extra = text.slice(gap.from, gap.to);
    } else if (n > 1) {
      const sep = d.rows[0]?.cells[n - 2]?.next;
      const b = sep ? /\[[^\]]*\]$/.exec(text.slice(sep.from, sep.to)) : null;
      if (b) extra = b[0];
    }
    return {
      head: `${sel.kind === 'row' ? 'Row' : 'Column'} ${n}`,
      detail: `${cells.filter((c) => !c.empty).length} of ${sel.kind === 'row' ? d.columns : d.rows.length} places filled`,
      sections: [{ name: sel.kind === 'row' ? 'Row' : 'Column', id: 'diagram-line', fields: [{ label: 'Extra space', value: extra || 'none', mono: !!extra, id: 'diagram-extra-space' }] }],
      why: block ? [`The whole diagram is shown: ${block}.`] : [],
      note: `${sel.kind === 'row' ? 'Its text is' : 'Its first cell is'} selected in the source pane. The + by the headings inserts a ${sel.kind} there.`,
    };
  }
  if (sel.kind === 'cell') {
    const c = diagramCell(d, sel.row, sel.column);
    if (!c || (c.empty && c.arrows.length === 0)) {
      return {
        head: `An empty place, ${sel.row}-${sel.column}`,
        detail: 'no node: no arrow can end here',
        sections: [{ name: 'Place', id: 'diagram-place', fields: [{ label: 'Text', value: '(none)', id: 'diagram-cell-text' }, { label: 'Place', value: placeName(sel.row, sel.column), id: 'diagram-cell-place' }] }],
        why: [],
        note: 'Type to give it text (or double-click it); the separators and rows it lacks are added.',
      };
    }
    const opts = c.prefix?.options?.list ?? [];
    const colour = opts.map((o) => (!o.value && isColour(o.key) && (COLOURS.includes(o.key) || o.key.includes('!')) ? o.key : (o.key === 'text' || o.key === 'color') && o.value ? valueOf(text, o) : '')).find((x) => x) ?? '';
    const status = block ? 'shown' : v.mode === 'unknown' ? 'unknown' : 'editable';
    const fields: InspectorField[] = [
      { label: 'Text', value: text.slice(c.text.from, c.text.to) || (c.empty ? '(none)' : '{}'), mono: true, id: 'diagram-cell-text' },
      { label: 'Colour', value: colour || 'none', mono: !!colour, id: 'diagram-cell-colour' },
      { label: 'Name', value: c.names.join(', ') || 'none', mono: c.names.length > 0, id: 'diagram-cell-name' },
      { label: 'Place', value: placeName(c.row, c.column), id: 'diagram-cell-place' },
      { label: 'Arrows', value: c.arrows.length ? `${c.arrows.length} written in it` : 'none written in it', id: 'diagram-cell-arrows' },
    ];
    const notes: string[] = [];
    if (c.mixed) notes.push('Its text is in pieces with an arrow between them: edit it in the source pane.');
    if (c.macros.length) notes.push(`Commands in it: ${c.macros.map((m) => `\\${m}`).join(', ')}.`);
    return {
      head: `Cell ${c.row}-${c.column}`,
      detail: STATUS_HEAD[status],
      sections: [{ name: 'Cell', id: 'diagram-cell', fields }],
      why: block ? [`The whole diagram is shown: ${block}.`] : [],
      note: [...notes, 'Type or double-click to edit it on the canvas; drag it, once selected, to another place.'].join(' '),
    };
  }
  const a = d.arrows[sel.index];
  if (!a) return inspectorOf(d, v, null);
  const av = v.arrows[sel.index];
  const status = block ? 'shown' : (av?.status ?? 'unknown');
  const keys = arrowKeys(text, a);
  const end = (which: 'start' | 'target'): string => {
    const e = which === 'start' ? a.start : a.target;
    return e.kind === 'place' ? `${endText(e)} (${placeWords(d, e.row, e.column)})` : `the node named ${e.name}`;
  };
  const sections: InspectorSection[] = [
    {
      name: 'Arrow',
      id: 'diagram-arrow',
      fields: [
        { label: 'From', value: end('start'), id: 'diagram-arrow-from' },
        { label: 'To', value: end('target'), id: 'diagram-arrow-to' },
        { label: 'Written in', value: `${a.home.row}-${a.home.column}${a.syntax === 'older' ? ', the older syntax' : a.syntax === 'short' ? `, \\${a.command}` : ''}`, id: 'diagram-arrow-home' },
      ],
    },
    {
      name: 'Style',
      id: 'diagram-arrow-style',
      fields: [
        { label: 'Head', value: keys.head, id: 'diagram-arrow-head' },
        { label: 'Tail', value: keys.tail, id: 'diagram-arrow-tail' },
        { label: 'Line', value: keys.line, id: 'diagram-arrow-line' },
        { label: 'Shift', value: keys.shift || 'none', id: 'diagram-arrow-shift' },
        { label: 'Bend', value: keys.bend || 'none', id: 'diagram-arrow-bend' },
        { label: 'Crossing over', value: keys.crossingOver ? 'yes' : 'no', id: 'diagram-arrow-crossing' },
        { label: 'Colour', value: keys.colour || 'the text’s', mono: !!keys.colour, id: 'diagram-arrow-colour' },
        { label: 'Line width', value: keys.width || 'the default', mono: !!keys.width, id: 'diagram-arrow-width' },
      ],
    },
  ];
  if (a.labels.length) {
    sections.splice(1, 0, {
      name: a.labels.length === 1 ? 'Label' : `Labels (${a.labels.length})`,
      id: 'diagram-arrow-labels',
      fields: a.labels.map((l, i) => {
        const w = labelWords(text, a, l);
        return { label: labelText(d, l) || '(empty)', value: `${w.on ? 'on the arrow' : `on its ${w.side}`}, ${w.position}`, mono: false, id: `diagram-arrow-label-${i}` };
      }),
    });
  }
  if (keys.other.length) sections.push({ name: 'Other', id: 'diagram-arrow-other', fields: keys.other.map((o) => ({ label: '', value: o, mono: true })) });
  const why: string[] = [];
  if (block) why.push(`The whole diagram is shown: ${block}.`);
  else if (status === 'shown' && av?.why) why.push(`Shown: ${av.why}.`);
  else if (status === 'editable' && av?.labels === 'shown' && av.labelsWhy) why.push(`Its labels are shown: ${av.labelsWhy}.`);
  return {
    head: `Arrow ${arrowWords(d, a)}`,
    detail: STATUS_HEAD[status],
    sections,
    why,
    note: status === 'shown' ? 'TeX draws it exactly; the editor will not change it by hand. Edit its text in the source pane.' : 'Drag an end to another cell, the diamond across it to shift it (Shift: bend), a label along it. L adds a label, \' flips the first, Delete removes the arrow.',
  };
}
