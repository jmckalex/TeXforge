/**
 * The check of a tikz-cd diagram against its run (docs/24-tikz-cd.md §2.4): the reading (cd.ts) tied
 * to the capture's A, G and C records, per cell and per arrow.
 *
 * 1. The cells read with content and the C nodes named `<matrix>-r-c` are the same places; if not,
 *    the diagram is a block (its grid is not what its text shows).
 * 2. Per cell, the arrows read and the A records of that cell are as many; they are then tied in
 *    order (TeX runs them in the order read). If not, that cell's arrows are shown, and only those.
 * 3. Per tied arrow, A's two nodes are the ends read; if not, the arrow is shown.
 * 4. Per tied arrow, the label nodes on its path are as many as the labels read; if not, its labels
 *    are shown and its ends and styles stay editable.
 *
 * A cell or an arrow that passes is confirmed and editable; the rest is drawn by TeX and shown.
 */
import type { CapCell, CapGrid, CapNode, CapStatement, Capture } from './capture.ts';
import type { CdArrow, CdCell, CdEnd, Diagram } from './cd.ts';
import { diagramCells, endText } from './cd.ts';
import { COLOURS, DASHES, isColour, WIDTHS } from './style.ts';

export type CdWhyCode = 'not-a-diagram' | 'unsupported' | 'incomplete' | 'grid' | 'arrows' | 'ends' | 'labels' | 'form';

export interface CdWhy {
  code: CdWhyCode;
  /** One line for the Inspector and the report. */
  text: string;
}

export interface DiagramCellMatch {
  cell: CdCell;
  /** Its node as the run placed it (C). */
  node: CapCell | null;
}

export interface ArrowMatch {
  arrow: CdArrow;
  /** The run's path for it, with its A record, once tied. */
  statement: CapStatement | null;
  /** editable: tied, its ends as read; shown: drawn by TeX, not edited by hand. */
  status: 'editable' | 'shown';
  why: CdWhy | null;
  /** Its labels: as many label nodes as labels read (editable), or not (shown; the arrow itself may still be editable). */
  labels: 'editable' | 'shown';
  labelsWhy: CdWhy | null;
  /** The label nodes the run made on its path, in order. */
  labelNodes: CapNode[];
}

export interface DiagramMatch {
  /** editable: cells and arrows checked one by one; block: the diagram as a whole. */
  mode: 'editable' | 'block';
  why: CdWhy | null;
  diagram: Diagram | null;
  /** The diagram's grid (G and its C records). */
  grid: CapGrid | null;
  /** The cells with content, in reading order. */
  cells: DiagramCellMatch[];
  /** Every arrow read, in reading order. */
  arrows: ArrowMatch[];
  /** The run's arrows (statements with an A record), in drawing order. */
  ran: CapStatement[];
  /** Those of them tied to no arrow read (made by an author's command, or in a cell whose arrows are shown). */
  unread: CapStatement[];
  capture: Capture;
}

/** Nodes tikz-cd makes on a path for itself (`shift`, `start anchor` …), not labels. */
const HELPERS = new Set(['tikzcd@nodea', 'tikzcd@nodeb']);

/** Keys of tikz-cd and TikZ an arrow is commonly written with (docs/24 §1.4), for naming the others in a reason. */
const KNOWN_KEYS = new Set([
  'swap', "'", 'two heads', 'harpoon', "harpoon'", 'no head', 'no tail', 'hook', "hook'", 'tail', 'maps to', 'squiggly', 'Rightarrow', 'Leftarrow', 'Leftrightarrow',
  'equal', 'dash', 'phantom', 'hookrightarrow', 'hookleftarrow', 'twoheadrightarrow', 'twoheadleftarrow', 'rightarrowtail', 'leftarrowtail', 'mapsto', 'mapsfrom',
  'dashrightarrow', 'dashleftarrow', 'rightsquigarrow', 'leftsquigarrow', 'leftrightsquigarrow', 'leftrightarrow', 'leftarrow', 'rightarrow', 'Rrightarrow', 'Lleftarrow',
  'rightharpoonup', 'rightharpoondown', 'leftharpoonup', 'leftharpoondown', 'rightleftharpoons', 'leftrightharpoons', 'shift left', 'shift right', 'shift', 'xshift',
  'yshift', 'start anchor', 'end anchor', 'shorten', 'shorten <', 'shorten >', 'bend left', 'bend right', 'in', 'out', 'looseness', 'loop', 'loop left', 'loop right',
  'loop above', 'loop below', 'controls', 'to path', 'crossing over', 'crossing over clearance', 'line width', 'draw', 'color', 'opacity', 'dash pattern', 'preaction',
  'postaction', 'rounded corners', 'description', 'marking', 'near start', 'near end', 'very near start', 'very near end', 'pos', 'sloped', 'above', 'below', 'left',
  'right', 'arrows', 'arrow style', 'double', 'decorate', 'decoration', 'font', 'anchor', 'inner sep', 'outer sep', 'text', 'fill', 'labels',
  ...WIDTHS, ...DASHES,
]);

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const was = (n: number): string => (n === 1 ? 'was' : 'were');
const listed = (xs: readonly string[], n = 3): string => (xs.length > n ? `${xs.slice(0, n).join(', ')} …` : xs.join(', '));

/** Check a diagram's reading against its capture. */
export function matchDiagram(d: Diagram | null, cap: Capture): DiagramMatch {
  const out: DiagramMatch = { mode: 'editable', why: null, diagram: d, grid: null, cells: [], arrows: [], ran: [], unread: [], capture: cap };
  if (!d) return block(out, { code: 'not-a-diagram', text: 'the text is not a tikzcd environment' });
  out.cells = diagramCells(d)
    .filter((c) => !c.empty)
    .map((cell) => ({ cell, node: null }));
  out.arrows = d.arrows.map((arrow) => ({ arrow, statement: null, status: 'shown', why: null, labels: 'shown', labelsWhy: null, labelNodes: [] }));
  if (cap.unsupported.length > 0) return block(out, { code: 'unsupported', text: `the capture macros do not support this pgf (${cap.pgf || '?'}): ${cap.unsupported.slice(0, 3).join('; ')}` });
  if (cap.cdUnsupported.length > 0)
    return block(out, { code: 'unsupported', text: `the capture macros do not support this tikz-cd or pgf's matrices (pgf ${cap.pgf || '?'}): ${cap.cdUnsupported.slice(0, 3).join('; ')}` });
  if (cap.truncated || cap.close !== 'page' || cap.version !== 1)
    return block(out, { code: 'incomplete', text: cap.truncated ? 'the capture was cut short' : cap.version !== 1 ? `a capture of format ${cap.version || '?'}` : 'the run did not finish the picture' });
  const statements = cap.segments.flatMap((s) => s.statements);
  out.ran = statements.filter((s) => s.arrow && s.depth === 1);
  // 1. the grid: the marked picture's first matrix with nodes in cells
  const grid = cap.grids.find((g) => !g.nested) ?? null;
  out.grid = grid;
  if (!grid) {
    if (out.cells.length > 0) return block(out, { code: 'grid', text: `the run made no grid where ${plural(out.cells.length, 'cell')} ${was(out.cells.length)} read` });
  } else {
    const key = (r: number, c: number): string => `${r}-${c}`;
    const nodes = new Map<string, CapCell>();
    for (const c of grid.cells) if (c.name === `${grid.name}-${c.row}-${c.column}` && !nodes.has(key(c.row, c.column))) nodes.set(key(c.row, c.column), c);
    const read = new Set(out.cells.map((m) => key(m.cell.row, m.cell.column)));
    const extra = [...nodes.keys()].filter((k) => !read.has(k));
    const missing = [...read].filter((k) => !nodes.has(k));
    if (extra.length > 0 || missing.length > 0) {
      const parts: string[] = [];
      if (extra.length) parts.push(`the run made ${plural(extra.length, 'cell')} where the text has none (${listed(extra, 6)})`);
      if (missing.length) parts.push(`the text has ${plural(missing.length, 'cell')} where the run made none (${listed(missing, 6)})`);
      const macros = [...new Set(out.cells.flatMap((m) => m.cell.macros))];
      const options = d.options?.list.map((o) => o.key) ?? [];
      const cause = options.includes('nodes in empty cells') ? ': nodes in empty cells' : macros.length ? `: commands in its cells (${listed(macros.map((m) => `\\${m}`))})` : '';
      return block(out, { code: 'grid', text: `its cells are not the ones its text shows: ${parts.join('; ')}${cause}` });
    }
    for (const m of out.cells) m.node = nodes.get(key(m.cell.row, m.cell.column)) ?? null;
  }
  // 2–4. the arrows, cell by cell
  const nameOf = (e: CdEnd): string => (e.kind === 'place' ? `${grid?.name ?? '?'}-${e.row}-${e.column}` : e.name);
  const placeOf = (node: string): string => (grid && node.startsWith(`${grid.name}-`) ? node.slice(grid.name.length + 1) : node);
  const byCell = new Map<string, CapStatement[]>();
  for (const s of out.ran) {
    const k = `${s.arrow!.row}-${s.arrow!.column}`;
    byCell.set(k, [...(byCell.get(k) ?? []), s]);
  }
  const readByCell = new Map<string, ArrowMatch[]>();
  for (const m of out.arrows) {
    const k = `${m.arrow.home.row}-${m.arrow.home.column}`;
    readByCell.set(k, [...(readByCell.get(k) ?? []), m]);
  }
  const tied = new Set<CapStatement>();
  for (const [k, list] of readByCell) {
    const run = byCell.get(k) ?? [];
    if (run.length !== list.length) {
      const cell = d.rows[list[0]!.arrow.home.row - 1]?.cells[list[0]!.arrow.home.column - 1];
      const macros = cell?.macros ?? [];
      const text =
        run.length > list.length && macros.length
          ? `an arrow here is made by a command (${listed(macros.map((m) => `\\${m}`))})`
          : `the run drew ${plural(run.length, 'arrow')} from this cell where ${list.length} ${was(list.length)} read`;
      for (const m of list) m.why = { code: 'arrows', text };
      continue;
    }
    list.forEach((m, i) => {
      const st = run[i]!;
      const a = m.arrow;
      const ran = st.arrow!;
      m.statement = st;
      tied.add(st);
      const labels = st.nodes.filter((n) => !HELPERS.has(n.name));
      m.labelNodes = labels;
      if (labels.length === a.labels.length) m.labels = 'editable';
      else {
        const unknown = (a.options?.list ?? []).filter((o) => o.key !== 'to' && o.key !== 'from' && !o.key.startsWith('"') && !/^[lrud]+$/.test(o.key) && !KNOWN_KEYS.has(o.key) && !(isColour(o.key) && (COLOURS.includes(o.key) || o.key.includes('!')))).map((o) => o.key);
        m.labelsWhy = {
          code: 'labels',
          text: `the run made ${plural(labels.length, 'label')} where ${a.labels.length || 'none'} ${was(a.labels.length)} read${unknown.length ? ` (keys the editor does not know: ${listed(unknown)})` : ''}`,
        };
      }
      if (!a.whole) {
        m.why = { code: 'form', text: `not read whole: ${a.problem ?? 'a form the reader does not know'}` };
        return;
      }
      if (ran.start !== nameOf(a.start) || ran.target !== nameOf(a.target)) {
        m.why = { code: 'ends', text: `the run joined ${placeOf(ran.start)} and ${placeOf(ran.target)} where the text says ${endText(a.start)} and ${endText(a.target)}` };
        return;
      }
      m.status = 'editable';
    });
  }
  out.unread = out.ran.filter((s) => !tied.has(s));
  return out;
}

function block(out: DiagramMatch, why: CdWhy): DiagramMatch {
  out.mode = 'block';
  out.why = why;
  for (const m of out.arrows) {
    m.status = 'shown';
    m.why = why;
    m.labels = 'shown';
  }
  return out;
}
