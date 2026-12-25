/**
 * longtable's heads and feet (docs/25 §4 "longtable heads and feet repeated on each page"; stage 5).
 *
 * longtable takes the rows before `\endfirsthead` as the first page's head, those before `\endhead`
 * as every other page's, before `\endfoot` as every page's foot but the last, before `\endlastfoot`
 * as the last page's; these come before the body (each section is the rows since the marker before
 * it), and a `\caption` row is a row of the head.
 *
 * - `longtableParts`: the sections, their rows and markers.
 * - `setRepeatedHead`: the header rows (and the caption row above them, if any) become the first
 *   page's head, and a copy of the header rows, their rules with them, every other page's: after
 *   the rules under the header, `\endfirsthead`, a "continued" line, the copy, `\endhead`, each on a
 *   line of its own. The continued line is longtable's own idiom when the table has a caption,
 *   `\caption[]{(continued)}\\` (numbered as the first, no second entry in the list of tables), else
 *   `\multicolumn{n}{l}{\emph{(continued)}}\\`; or none. Without a caption and without a continued
 *   line, `\endhead` alone (the head is every page's, the first's too). `removeRepeatedHead` is the
 *   inverse: the copy and the markers go, and the first head's rows are rows of the body again.
 * - `setContinuedFoot`: a foot on every page but the last, `\multicolumn{n}{r}{\emph{continued on
 *   the next page}}\\` under a rule in the table's style, and an empty last foot (the body's own
 *   closing rule ends the last page). `removeFoot` takes away the foot and an empty last foot.
 * - `setContinuedCaption`: the continued caption of a head changed, added or taken away.
 *
 * Refused: a table not built on longtable, rows shown, a head there already (or none, to take
 * away), a `\label` in the header rows (it would be written twice), header rows sharing a line
 * with the body, a caption row sharing its line.
 */
import type { Grid, Section } from './grid.ts';
import { LINE_RULES } from './grid.ts';
import type { RowEnd } from './parse.ts';
import { lineEnd, lineStart, mannerOf, rowStart, rowStop } from './manner.ts';
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse, structureRefusal } from './edit.ts';
import { headerRows } from './sort.ts';
import { endsLine, removeSpan, startsLine } from './around.ts';
import type { Span } from './scan.ts';

/** Environments built on longtable, which take heads and feet. */
export const LONG_TABLES: ReadonlySet<string> = new Set(['longtable', 'longtable*', 'xltabular']);

export type MarkerKind = 'endfirsthead' | 'endhead' | 'endfoot' | 'endlastfoot';

export interface Marker {
  kind: MarkerKind;
  /** Index into `table.rows` of the source row the marker ends. */
  source: number;
  span: Span;
}

export interface LongtableParts {
  /** Logical rows of each section, in order. */
  sections: Record<Section, number[]>;
  /** The caption rows (a `\caption` row spans every column), by logical row. */
  captions: number[];
  markers: Marker[];
}

const MARKERS: ReadonlySet<string> = new Set(['endfirsthead', 'endhead', 'endfoot', 'endlastfoot']);

/** A longtable's sections and markers. */
export function longtableParts(g: Grid): LongtableParts {
  const sections: Record<Section, number[]> = { body: [], firsthead: [], head: [], foot: [], lastfoot: [], kill: [] };
  g.rows.forEach((r, k) => sections[r.section].push(k));
  const markers: Marker[] = [];
  g.table.rows.forEach((r, source) => {
    const e: RowEnd | null = r.end;
    if (e && MARKERS.has(e.kind)) markers.push({ kind: e.kind as MarkerKind, source, span: e.span });
  });
  const captions = g.rows.flatMap((r, k) => (r.cells.some((c) => c.whole === 'caption') ? [k] : []));
  return { sections, captions, markers };
}

/** Where the first item (lead or cell) of source row `source` starts. */
function firstItem(g: Grid, source: number): number {
  const r = g.table.rows[source]!;
  const lead = r.lead.find((x) => x.kind === 'lead');
  if (lead) return lead.span.from;
  const c = r.cells[0];
  if (!c) return r.span.to;
  return c.content.from !== c.content.to ? c.content.from : c.amp ? c.amp.from : r.end ? r.end.span.from : c.span.from;
}

const why = (g: Grid): string | null =>
  g.table.env === 'longtblr' ? "a longtblr repeats its head and foot by its rowhead and rowfoot keys, and writes its own continuation (a later stage)" : !LONG_TABLES.has(g.table.env) ? 'only a longtable repeats its head and foot' : structureRefusal(g);

export interface RepeatedHeadOptions {
  /** Header rows below the caption row; default the rows above the header's rule (sort.ts `headerRows`). */
  rows?: number;
  /** The line at the top of the repeated head: a `\caption[]` (default when the table has a caption), a line of text (default otherwise), or none. */
  continued?: 'caption' | 'line' | 'none';
  /** Its text; default `(continued)`. */
  text?: string;
}

/** Make the header rows a head repeated on every page. */
export function setRepeatedHead(g: Grid, o: RepeatedHeadOptions = {}): EditResult {
  const w = why(g);
  if (w) return refuse(w);
  const s = g.table.text;
  const parts = longtableParts(g);
  if (parts.markers.some((x) => x.kind === 'endhead' || x.kind === 'endfirsthead')) return refuse('the table has a repeated head already');
  const first = g.rows.findIndex((r) => r.section === 'body');
  if (first < 0) return refuse('the table has no rows in its body');
  const caption = g.rows[first]!.cells.some((c) => c.whole === 'caption') ? first : -1;
  const headStart = caption >= 0 ? first + 1 : first;
  const headEnd = o.rows !== undefined ? headStart + o.rows : headerRows(g);
  if (headEnd <= headStart) return refuse('no header rows: say how many rows the head has');
  if (headEnd >= g.rows.length) return refuse('no rows would be left in the body');
  for (let r = headStart; r < headEnd; r++) {
    const gr = g.rows[r]!;
    if (gr.section !== 'body') return refuse("a header row is in another of longtable's sections");
    if (gr.cells.some((c) => c.whole)) return refuse('a caption row among the header rows');
    if (/\\label(?![A-Za-z@])/.test(s.slice(rowStart(gr.row), rowStop(gr.row)))) return refuse('a \\label in the header rows would be written twice');
  }
  const m = mannerOf(g);
  const ind = m.indent;
  // the header block: from the line after the caption row (or the first header row's line) to the end of the rules under it
  let from: number;
  if (caption >= 0) {
    const stop = rowStop(g.rows[caption]!.row);
    if (!endsLine(s, stop)) return refuse('the caption row shares its line with the header');
    from = lineEnd(s, stop) + 1;
  } else {
    const at = firstItem(g, g.rows[headStart]!.source);
    if (!startsLine(s, at)) return refuse('the header shares its line with what comes before it');
    from = lineStart(s, at);
  }
  const RULE = (n: string): boolean => LINE_RULES.has(n) || n === 'addlinespace' || n === 'morecmidrules';
  const under = g.boundaries[headEnd]!;
  let k = 0;
  while (k < under.length && RULE(under[k]!.name)) k++;
  const end = k > 0 ? under[k - 1]!.lead.span.to : rowStop(g.rows[headEnd - 1]!.row);
  if (!endsLine(s, end)) return refuse('the header shares its line with the body');
  const to = Math.min(s.length, lineEnd(s, end) + 1);
  if (to <= from || s[to - 1] !== '\n') return refuse('the header is not on lines of its own');
  const head = s.slice(from, to);
  const kind = o.continued ?? (caption >= 0 ? 'caption' : 'line');
  const text = o.text ?? '(continued)';
  if (kind === 'none' && caption < 0) return ok(s, [{ from: to, to, insert: `${ind}\\endhead\n` }]);
  // the continued caption ends as the caption row does (`\caption{…}\\` or `… \\`)
  const capRow = caption >= 0 ? g.rows[caption]!.row : null;
  const capEnd = capRow && capRow.end ? s.slice(capRow.cells[capRow.cells.length - 1]!.content.to, capRow.end.span.from).replace(/\\label\s*\{[^{}]*\}/g, '') : m.endSep;
  const cont = kind === 'caption' ? `${ind}\\caption[]{${text}}${/^[ \t]*$/.test(capEnd) ? capEnd : ''}${m.rowEnd}\n` : kind === 'line' ? `${ind}\\multicolumn{${g.columns}}{l}{\\emph{${text}}}${m.endSep}${m.rowEnd}\n` : '';
  return ok(s, [{ from: to, to, insert: `${ind}\\endfirsthead\n${cont}${head}${ind}\\endhead\n` }]);
}

/** The span a marker takes with its line (when it has it to itself) or with the blanks before it. */
function markerFrom(s: string, sp: Span): number {
  if (startsLine(s, sp.from)) return lineStart(s, sp.from);
  let k = sp.from;
  while (k > 0 && (s[k - 1] === ' ' || s[k - 1] === '\t')) k--;
  return k;
}
const markerTo = (s: string, sp: Span): number => (endsLine(s, sp.to) ? Math.min(s.length, lineEnd(s, sp.to) + 1) : sp.to);

/** Take the repeated head away: its rows and markers; the first head's rows become rows of the body. */
export function removeRepeatedHead(g: Grid): EditResult {
  const w = why(g);
  if (w) return refuse(w);
  const s = g.table.text;
  const { markers } = longtableParts(g);
  const fh = markers.find((x) => x.kind === 'endfirsthead');
  const h = markers.find((x) => x.kind === 'endhead');
  if (!fh && !h) return refuse('the table has no repeated head');
  if (fh && h) {
    if (h.source < fh.source) return refuse('the head comes before the first head: take it away by hand');
    return ok(s, [{ from: markerFrom(s, fh.span), to: markerTo(s, h.span), insert: '' }]);
  }
  return ok(s, [removeSpan(s, (fh ?? h)!.span)]);
}

export interface ContinuedFootOptions {
  /** The foot's text; default `continued on the next page`. */
  text?: string;
}

/** A foot on every page but the last: a rule and a "continued on the next page" line; an empty last foot. */
export function setContinuedFoot(g: Grid, o: ContinuedFootOptions = {}): EditResult {
  const w = why(g);
  if (w) return refuse(w);
  const s = g.table.text;
  const { markers } = longtableParts(g);
  if (markers.some((x) => x.kind === 'endfoot' || x.kind === 'endlastfoot')) return refuse('the table has a foot already');
  const m = mannerOf(g);
  const ind = m.indent;
  let at: number;
  const last = markers[markers.length - 1];
  if (last) {
    if (!endsLine(s, last.span.to)) return refuse('the head’s end shares its line with the body');
    at = Math.min(s.length, lineEnd(s, last.span.to) + 1);
  } else {
    const r = g.rows[0];
    if (!r) return refuse('the table has no rows');
    const item = firstItem(g, 0);
    if (!startsLine(s, item)) return refuse('the first row shares its line with the table’s start');
    at = lineStart(s, item);
  }
  const rule = m.rules === 'booktabs' ? `${ind}\\midrule\n` : m.rules === 'hline' ? `${ind}\\hline\n` : '';
  const text = o.text ?? 'continued on the next page';
  return ok(s, [{ from: at, to: at, insert: `${rule}${ind}\\multicolumn{${g.columns}}{r}{\\emph{${text}}}${m.endSep}${m.rowEnd}\n${ind}\\endfoot\n${ind}\\endlastfoot\n` }]);
}

/** Take the foot away (and a last foot left empty right after it); a last foot with rows of its own stays. */
export function removeFoot(g: Grid): EditResult {
  const w = why(g);
  if (w) return refuse(w);
  const s = g.table.text;
  const { markers } = longtableParts(g);
  const f = markers.find((x) => x.kind === 'endfoot');
  if (!f) return refuse('the table has no foot');
  const before = markers.filter((x) => x.source < f.source).map((x) => x.source);
  const startSource = before.length ? Math.max(...before) + 1 : 0;
  const item = firstItem(g, startSource);
  const from = startsLine(s, item) ? lineStart(s, item) : item;
  let to = markerTo(s, f.span);
  const lf = markers.find((x) => x.kind === 'endlastfoot');
  if (lf && lf.source === f.source + 1) {
    const r = g.table.rows[lf.source]!;
    const empty = r.lead.every((x) => x.kind === 'trivia') && r.cells.length === 1 && r.cells[0]!.content.from === r.cells[0]!.content.to;
    if (empty && startsLine(s, lf.span.from) && to === lineStart(s, lf.span.from)) to = markerTo(s, lf.span);
  }
  return ok(s, [{ from, to, insert: '' }]);
}

/** The continued caption of a head: changed, added (at the head's top), or taken away (`null`). */
export function setContinuedCaption(g: Grid, text: string | null): EditResult {
  const w = why(g);
  if (w) return refuse(w);
  const s = g.table.text;
  const { markers, sections } = longtableParts(g);
  const fh = markers.find((x) => x.kind === 'endfirsthead');
  if (!fh || !markers.some((x) => x.kind === 'endhead')) return refuse('the table has no head of its own on the following pages (repeat the head first)');
  const cap = sections.head.find((r) => g.rows[r]!.cells.some((c) => c.whole === 'caption'));
  const m = mannerOf(g);
  if (cap !== undefined) {
    const row = g.rows[cap]!.row;
    if (text === null) {
      const from = rowStart(row);
      const to = rowStop(row);
      if (!startsLine(s, from) || !endsLine(s, to)) return refuse('the caption row shares its line');
      return ok(s, [{ from: lineStart(s, from), to: Math.min(s.length, lineEnd(s, to) + 1), insert: '' }]);
    }
    const c = row.cells[0]!;
    const body = /^\\caption\*?\s*(?:\[[^\]]*\])?\s*\{/.exec(s.slice(c.content.from, c.content.to));
    if (!body) return refuse('the caption row is not read');
    const open = c.content.from + body[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let k = open; k < c.content.to; k++) {
      if (s[k] === '\\') k++;
      else if (s[k] === '{') depth++;
      else if (s[k] === '}' && --depth === 0) {
        close = k;
        break;
      }
    }
    if (close < 0) return refuse('the caption row is not read');
    return ok(s, [{ from: open + 1, to: close, insert: text }]);
  }
  if (text === null) return ok(s, []);
  if (!endsLine(s, fh.span.to)) return refuse('\\endfirsthead shares its line');
  const at = Math.min(s.length, lineEnd(s, fh.span.to) + 1);
  const rep: Replacement = { from: at, to: at, insert: `${m.indent}\\caption[]{${text}}${m.rowEnd}\n` };
  return ok(s, [rep]);
}
