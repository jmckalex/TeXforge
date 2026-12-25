/**
 * A tikz-cd diagram's part of `tf picture report` (docs/24 §2.4, §8 stage C1): "commutative diagram,
 * r × c: n cells, m arrows, k editable", where it sits, and what is shown and why; with `items`, a
 * line per cell and per arrow. The corpus keeps it in each paper's golden `.report`.
 */
import type { CdArrow, CdCell, DiagramPlace } from './cd.ts';
import { diagramCells, endText, placeText, readDiagram } from './cd.ts';
import type { DiagramMatch } from './cdmatch.ts';
import type { FoundPicture } from './find.ts';
import type { Why } from './match.ts';
import type { PictureReport } from './report.ts';

export interface DiagramReport {
  /** As read (a last row ended by `\\` is not a row; pgf counts one more). */
  rows: number;
  columns: number;
  /** Cells with content: the nodes TeX makes. */
  cells: number;
  /** Arrows read; of them editable and shown. */
  arrows: number;
  editable: number;
  shown: number;
  /** Arrows whose labels are shown (the arrow itself may be editable). */
  labelsShown: number;
  /** Arrows the run drew (A records); null with no run. */
  drawn: number | null;
  /** Where it sits, in words; the manner of its arrows; other facts (syntax, separator). */
  place: string | null;
  facts: string[];
  /** Why arrows are shown, and why labels are: the reason's line → how many. */
  reasons: Record<string, number>;
  labelReasons: Record<string, number>;
  /** Each cell and each arrow: its line in the file, status, reason, and its first characters. */
  items: Array<{ line: number; kind: 'cell' | 'arrow'; what: string; status: 'editable' | 'shown'; why: string | null; head: string }>;
}

const squash = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A diagram's report from its check (null: not typeset, a block for `blockWhy`). */
export function reportDiagram(index: number, found: FoundPicture, text: string, match: DiagramMatch | null, o: { blockWhy?: Why; place?: DiagramPlace } = {}): PictureReport {
  const d = match?.diagram ?? readDiagram(text);
  const lineOf = (at: number): number => {
    let n = found.line;
    for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) n++;
    return n;
  };
  const blockText = o.blockWhy?.text ?? (match?.mode === 'block' ? (match.why?.text ?? null) : !match && !d ? 'the text is not a tikzcd environment' : null);
  const r: DiagramReport = {
    rows: d?.rows.length ?? 0,
    columns: d?.columns ?? 0,
    cells: d ? diagramCells(d).filter((c) => !c.empty).length : 0,
    arrows: d?.arrows.length ?? 0,
    editable: 0,
    shown: 0,
    labelsShown: 0,
    drawn: match && match.mode === 'editable' ? match.ran.length : null,
    place: o.place && !found.inDefinition ? placeText(o.place) : null,
    facts: [],
    reasons: {},
    labelReasons: {},
    items: [],
  };
  if (d) {
    if (d.manner !== 'none') r.facts.push(d.manner);
    const older = d.arrows.filter((a) => a.syntax === 'older').length;
    const short = d.arrows.filter((a) => a.syntax === 'short').length;
    if (older) r.facts.push(`the older syntax (${older})`);
    if (short) r.facts.push(`short commands (${short})`);
    if (d.command === 'ar') r.facts.push('\\ar');
    if (d.ampersand !== '&') r.facts.push(`separator ${d.ampersand}`);
    if (!d.mathMode) r.facts.push('text cells');
    if (d.form === 'plain') r.facts.push('plain TeX form');
    const arrowMatch = new Map((match?.arrows ?? []).map((m) => [m.arrow, m]));
    const cellLine = (c: CdCell): void => {
      const own = c.prefix ? { from: c.content.from, to: Math.max(c.prefix.span.to, c.text.to) } : c.text;
      const head = own.from < own.to ? squash(text.slice(own.from, own.to), 50) : '(its arrows only)';
      r.items.push({ line: lineOf(c.content.from), kind: 'cell', what: `${c.row}-${c.column}`, status: blockText ? 'shown' : 'editable', why: null, head: c.mixed ? `${head} …` : head });
    };
    const arrowLine = (a: CdArrow): void => {
      const m = arrowMatch.get(a);
      const status = blockText || !m ? 'shown' : m.status;
      if (status === 'editable') r.editable++;
      else r.shown++;
      const why = blockText ? null : status === 'shown' ? (m?.why?.text ?? null) : null;
      if (why) r.reasons[why] = (r.reasons[why] ?? 0) + 1;
      const labelsWhy = !blockText && m?.labels === 'shown' && m.labelsWhy ? m.labelsWhy.text : null;
      if (labelsWhy) {
        r.labelsShown++;
        r.labelReasons[labelsWhy] = (r.labelReasons[labelsWhy] ?? 0) + 1;
      }
      const note = [why, labelsWhy ? `labels shown: ${labelsWhy}` : null].filter(Boolean).join('; ');
      r.items.push({ line: lineOf(a.span.from), kind: 'arrow', what: `${endText(a.start)} → ${endText(a.target)}`, status, why: note || null, head: squash(text.slice(a.span.from, a.span.to), 60) });
    };
    for (const c of diagramCells(d)) {
      if (!c.empty) cellLine(c);
      for (const a of c.arrows) arrowLine(a);
    }
  }
  return {
    index,
    line: found.line,
    kind: found.kind,
    mode: blockText ? 'block' : 'editable',
    why: blockText,
    counts: { items: 0, editable: 0, shown: 0, inert: 0, points: 0, draggable: 0, nodes: 0, reasons: {} },
    items: [],
    diagram: r,
  };
}

const reasonsLine = (reasons: Record<string, number>): string =>
  Object.entries(reasons)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, v]) => (v > 1 ? `${k} (${v})` : k))
    .join('; ');

/** A diagram's paragraph of the report. */
export function formatDiagram(rep: PictureReport, o: { items?: boolean } = {}): string[] {
  const r = rep.diagram!;
  const out: string[] = [];
  const size = `commutative diagram, ${r.rows} × ${r.columns}: ${r.cells} cell${r.cells === 1 ? '' : 's'}, ${r.arrows} arrow${r.arrows === 1 ? '' : 's'}`;
  const head = `picture ${rep.index} (tikzcd), line ${rep.line}`;
  if (rep.mode === 'block') out.push(`${head}: a block, ${size}: ${rep.why}`);
  else {
    const more = r.drawn !== null && r.drawn > r.arrows ? `; the run drew ${r.drawn - r.arrows} more` : '';
    out.push(`${head}: ${size}, ${r.editable} editable${r.shown ? `, ${r.shown} shown` : ''}${more}`);
  }
  const facts = [r.place, ...r.facts].filter(Boolean);
  if (facts.length) out.push(`  ${facts.join('; ')}`);
  if (Object.keys(r.reasons).length) out.push(`  shown: ${reasonsLine(r.reasons)}`);
  if (Object.keys(r.labelReasons).length) out.push(`  labels shown: ${reasonsLine(r.labelReasons)}`);
  if (o.items)
    for (const it of r.items)
      out.push(it.kind === 'cell' ? `    ${String(it.line).padStart(4)} cell  ${it.what.padEnd(6)} ${it.head}` : `    ${String(it.line).padStart(4)} arrow ${it.what.padEnd(12)} ${it.status.padEnd(8)} ${it.head}${it.why ? `  [${it.why}]` : ''}`);
  return out;
}

/** Totals over the diagrams of a report (null when it has none). */
export function diagramTotals(reports: readonly PictureReport[]): string | null {
  const ds = reports.filter((r) => r.diagram);
  if (ds.length === 0) return null;
  const t = { blocks: 0, cells: 0, arrows: 0, editable: 0, shown: 0, labels: 0, more: 0 };
  for (const r of ds) {
    const d = r.diagram!;
    if (r.mode === 'block') t.blocks++;
    t.cells += d.cells;
    t.arrows += d.arrows;
    t.editable += d.editable;
    t.shown += d.shown;
    t.labels += d.labelsShown;
    if (d.drawn !== null && d.drawn > d.arrows) t.more += d.drawn - d.arrows;
  }
  const extra = [t.labels ? `labels shown on ${t.labels}` : '', t.more ? `the run drew ${t.more} more` : ''].filter(Boolean).join('; ');
  return `${ds.length} commutative diagram${ds.length === 1 ? '' : 's'} (${t.blocks} as blocks); ${t.cells} cells, ${t.arrows} arrows: ${t.editable} editable, ${t.shown} shown${extra ? `; ${extra}` : ''}`;
}
