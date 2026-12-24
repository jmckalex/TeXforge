/**
 * The report (docs/22 §8 stage 1, `tf picture report`): per picture, how many items are editable,
 * shown and why, how many of their points may be dragged. The corpus keeps one per paper as its
 * expected result, so a change to the parser or to pgf shows as a difference.
 */
import type { DiagramReport } from './cdreport.ts';
import { diagramTotals, formatDiagram } from './cdreport.ts';
import type { AxisCounts, AxisMatch } from './axis.ts';
import { countAxes } from './axis.ts';
import type { FoundPicture } from './find.ts';
import type { PictureMatch, Why } from './match.ts';
import type { Item } from './parse.ts';

export interface ReportCounts {
  /** Items (statements and opaque items; scopes are structure and not counted). */
  items: number;
  editable: number;
  /** Shown items, drawing something. */
  shown: number;
  /** Items that draw nothing (definitions: \tikzset, \def, …). */
  inert: number;
  /** Points, controls and `at`s of editable statements, and of those how many may be dragged. */
  points: number;
  draggable: number;
  /** Nodes of editable statements. */
  nodes: number;
  /** Why items are shown: the reason's line → how many. */
  reasons: Record<string, number>;
}

export interface PictureReport {
  /** 1-based, in the file's order. */
  index: number;
  line: number;
  kind: FoundPicture['kind'];
  /** editable: items matched; block: the picture as one block (why says why). */
  mode: 'editable' | 'block';
  why: string | null;
  counts: ReportCounts;
  /** Each item: its line in the file, status, the reason and its first characters. */
  items: Array<{ line: number; status: 'editable' | 'shown' | 'inert'; why: string | null; head: string }>;
  /** A tikz-cd diagram's report (cdreport.ts); its counts and items are then empty. */
  diagram?: DiagramReport;
  /** pgfplots axes (docs/26): their plots matched to the run and their inline data points; absent without axes. */
  axes?: AxisCounts;
}

/** A reason as the report groups it (the check's failures by kind, the rest by their line). */
export function reasonLabel(why: Why): string {
  switch (why.code) {
    case 'tokens':
      return 'TikZ acted on other tokens than the parse predicted';
    case 'paths':
      return 'the run made another number of paths than the parse read';
    case 'nodes':
      return 'the run made another number of nodes than the parse read';
    case 'slide':
      return 'not on the slide typeset (an overlay specification)';
    default:
      return why.text;
  }
}

/**
 * Why a picture found in a buffer is not opened item by item, before any run: inline, in a definition,
 * not closed. With `inline`, an inline `\tikz` is read as a picture (stage 8a: the parser, the marks
 * and the matching read one; the window and the session do not open one yet). With `diagram`, a
 * tikz-cd diagram is read (cd.ts, docs/24 stage C1); without, it is a library's block, as the picture
 * window still has it.
 */
export function foundBlock(found: FoundPicture, o: { inline?: boolean; diagram?: boolean } = {}): Why | null {
  if (found.kind === 'library' || (found.kind === 'diagram' && !o.diagram)) return { code: 'library', text: `a ${found.env} environment: drawn by its library, shown as one block` };
  if (found.kind === 'inline' && !o.inline) return { code: 'inline', text: 'an inline \\tikz: the first version opens tikzpicture environments' };
  if (found.inDefinition) return { code: 'in-definition', text: "inside a macro's definition: typeset where the macro is used" };
  if (!found.closed) return { code: 'not-a-picture', text: 'the picture is not closed' };
  return null;
}

const emptyCounts = (): ReportCounts => ({ items: 0, editable: 0, shown: 0, inert: 0, points: 0, draggable: 0, nodes: 0, reasons: {} });

/** One picture's report from its match (null: no capture, the picture is a block for `why`). */
export function reportPicture(index: number, found: FoundPicture, text: string, match: PictureMatch | null, blockWhy?: Why, axes?: readonly AxisMatch[]): PictureReport {
  const counts = emptyCounts();
  const items: PictureReport['items'] = [];
  const lineOf = (it: Item): number => {
    let n = found.line;
    for (let i = 0; i < it.span.from; i++) if (text.charCodeAt(i) === 10) n++;
    return n;
  };
  const why = blockWhy ?? (match?.mode === 'block' ? match.why : null);
  for (const m of match?.items ?? []) {
    counts.items++;
    const status = why ? 'shown' : m.status;
    counts[status]++;
    const reason = why ?? m.why;
    if (status === 'shown' && reason) {
      const label = reasonLabel(reason);
      counts.reasons[label] = (counts.reasons[label] ?? 0) + 1;
    }
    if (status === 'editable') {
      counts.points += m.vertices.length;
      counts.draggable += m.vertices.filter((v) => v.draggable).length;
      counts.nodes += m.nodeMatches.length;
    }
    items.push({ line: lineOf(m.item), status, why: status === 'editable' ? null : (reason?.text ?? null), head: text.slice(m.item.span.from, m.item.span.to).replace(/\s+/g, ' ').slice(0, 60) });
  }
  const r: PictureReport = { index, line: found.line, kind: found.kind, mode: why ? 'block' : 'editable', why: why ? why.text : null, counts, items };
  if (axes?.length && !why) r.axes = countAxes(axes);
  return r;
}

/** Totals over pictures (tikz-cd diagrams apart: diagramTotals). */
export function countReport(reports: readonly PictureReport[]): ReportCounts & { pictures: number; blocks: number } {
  const pictures = reports.filter((r) => !r.diagram);
  const t = { ...emptyCounts(), pictures: pictures.length, blocks: 0 };
  for (const r of pictures) {
    if (r.mode === 'block') t.blocks++;
    for (const k of ['items', 'editable', 'shown', 'inert', 'points', 'draggable', 'nodes'] as const) t[k] += r.counts[k];
    for (const [k, v] of Object.entries(r.counts.reasons)) t.reasons[k] = (t.reasons[k] ?? 0) + v;
  }
  return t;
}

const reasonsLine = (reasons: Record<string, number>): string =>
  Object.entries(reasons)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, v]) => (v > 1 ? `${k} (${v})` : k))
    .join('; ');

/** The report as text: a paragraph per picture, then the totals. With `items`, a line per item. */
export function formatReport(reports: readonly PictureReport[], o: { items?: boolean } = {}): string {
  const out: string[] = [];
  for (const r of reports) {
    if (r.diagram) {
      out.push(...formatDiagram(r, o));
      continue;
    }
    const c = r.counts;
    const parts = [`${c.editable} editable`];
    if (c.shown) parts.push(`${c.shown} shown`);
    if (c.inert) parts.push(`${c.inert} drawing nothing`);
    const head = `picture ${r.index}${r.kind === 'inline' ? ' (\\tikz)' : r.kind === 'library' ? ' (library)' : ''}, line ${r.line}`;
    if (r.mode === 'block') out.push(`${head}: a block, ${c.items} item${c.items === 1 ? '' : 's'}: ${r.why}`);
    else {
      out.push(`${head}: ${c.items} item${c.items === 1 ? '' : 's'}: ${parts.join(', ')}`);
      if (c.editable) out.push(`  points ${c.points}, ${c.draggable} draggable; nodes ${c.nodes}`);
      if (c.shown) out.push(`  shown: ${reasonsLine(c.reasons)}`);
      if (r.axes) out.push(`  ${axesLine(r.axes)}`);
    }
    if (o.items) for (const it of r.items) out.push(`    ${String(it.line).padStart(4)} ${it.status.padEnd(8)} ${it.head}${it.why ? `  [${it.why}]` : ''}`);
  }
  const t = countReport(reports);
  const diagrams = diagramTotals(reports);
  out.push('');
  if (t.pictures > 0 || !diagrams)
    out.push(`${t.pictures} picture${t.pictures === 1 ? '' : 's'} (${t.blocks} as blocks); ${t.items} items: ${t.editable} editable, ${t.shown} shown, ${t.inert} drawing nothing; points ${t.points}, ${t.draggable} draggable; nodes ${t.nodes}`);
  if (t.shown) out.push(`shown: ${reasonsLine(t.reasons)}`);
  if (diagrams) out.push(diagrams);
  const axes = reports.filter((r) => r.axes).map((r) => r.axes!);
  if (axes.length) {
    const a: AxisCounts = { axes: 0, plots: 0, matched: 0, points: 0, draggable: 0 };
    for (const x of axes) for (const k of ['axes', 'plots', 'matched', 'points', 'draggable'] as const) a[k] += x[k];
    out.push(axesLine(a));
  }
  return `${out.join('\n')}\n`;
}

/** The axes' counts in a line. */
const axesLine = (a: AxisCounts): string =>
  `pgfplots: ${a.axes} ax${a.axes === 1 ? 'is' : 'es'}, ${a.plots} plot${a.plots === 1 ? '' : 's'} (${a.matched} matched to the run); data points ${a.points}, ${a.draggable} draggable`;
