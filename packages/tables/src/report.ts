/**
 * The report (docs/25 §8 stage 1, `tf table report`): per table, how many rows, columns and cells
 * it has, which rows are editable and which shown and why, its spans and rules, and the manner
 * read from it. The corpus keeps one per paper as its expected result (`corpus/tables/*.report`),
 * so that a change to the parser shows as a difference.
 */
import type { FoundTable } from './find.ts';
import type { Grid, GridOptions, Section } from './grid.ts';
import { gridOf } from './grid.ts';
import type { Manner } from './manner.ts';
import { mannerOf } from './manner.ts';
import type { ParseOptions, Table } from './parse.ts';
import { parseTable } from './parse.ts';
import { lineCounter } from './scan.ts';

export interface TableReport {
  /** 1-based, in the file's order. */
  index: number;
  line: number;
  env: string;
  kind: FoundTable['kind'];
  mode: 'editable' | 'block';
  why: string | null;
  rows: number;
  columns: number;
  /** Cells written in the source (a multicolumn counts once). */
  cells: number;
  editable: number;
  shown: number;
  shownRows: number;
  multicolumn: number;
  multirow: number;
  /** Lead commands by name: rules, spaces, colours. */
  rules: Record<string, number>;
  /** longtable's sections other than the body: rows in each. */
  sections: Partial<Record<Section, number>>;
  assumed: string[];
  /** What holds the table, outermost first (environments by name, commands with their backslash). */
  containers: string[];
  float: { env: string; captions: number; labels: number } | null;
  manner: Manner | null;
  /** Why rows are shown: the reason → how many rows. */
  reasons: Record<string, number>;
  problems: string[];
  /** Each data row: its line in the file, status, the reason and its first characters. */
  detail: Array<{ line: number; status: 'editable' | 'shown'; why: string | null; head: string }>;
}

/** Why a found table opens as one block, before parsing: generated, in a definition, not closed, another syntax. */
export function foundBlock(f: FoundTable): string | null {
  if (f.kind === 'generated') return `made by ${f.env} from data: shown as one block (its data may be edited instead, a later stage)`;
  if (f.inDefinition) return "inside a macro's definition: typeset where the macro is used";
  if (!f.closed) return 'the table is not closed';
  return null;
}

/** Why a parsed table opens as one block: its columns cannot be counted. */
export function tableBlock(t: Table, g: Grid): string | null {
  if (g.uncounted) {
    const macro = t.spec.find((e) => e.kind === 'unknown');
    return macro ? `the column spec holds ${macro.kind === 'unknown' ? macro.text : ''}: its columns are known only when TeX runs` : 'the column spec cannot be read';
  }
  return null;
}

/** One table's report. `text` is the buffer the table was found in. */
export function reportTable(index: number, f: FoundTable, text: string, o: ParseOptions & GridOptions = {}): TableReport {
  const lineOf = lineCounter(text);
  const base: TableReport = {
    index, line: f.line, env: f.env, kind: f.kind, mode: 'block', why: null, rows: 0, columns: 0, cells: 0, editable: 0, shown: 0, shownRows: 0, multicolumn: 0,
    multirow: 0, rules: {}, sections: {}, assumed: [], containers: f.containers.map((c) => c.name),
    float: f.float ? { env: f.float.env, captions: f.float.captions.length, labels: f.float.labels.length } : null, manner: null, reasons: {}, problems: [], detail: [],
  };
  const block = foundBlock(f);
  if (block) return { ...base, why: block };
  const t = parseTable(text.slice(f.from, f.to), o);
  const g = gridOf(t, o);
  const r: TableReport = { ...base, rows: g.rows.length, columns: g.columns, assumed: g.assumed, problems: g.problems };
  const why = tableBlock(t, g);
  r.mode = why ? 'block' : 'editable';
  r.why = why;
  for (const gr of g.rows) {
    const n = gr.row.cells.length;
    r.cells += n;
    const shown = why !== null || gr.shown !== null;
    if (shown) {
      r.shown += n;
      if (gr.shown) {
        r.shownRows++;
        r.reasons[gr.shown] = (r.reasons[gr.shown] ?? 0) + 1;
      }
    } else r.editable += n;
    if (gr.section !== 'body') r.sections[gr.section] = (r.sections[gr.section] ?? 0) + 1;
    for (const c of gr.cells) {
      if (c.cell.multicolumn) r.multicolumn++;
      if (c.cell.multirow) r.multirow++;
    }
    const from = gr.row.cells[0]!.span.from;
    const to = gr.row.end ? gr.row.end.span.to : gr.row.cells[n - 1]!.span.to;
    r.detail.push({ line: lineOf(f.from + from), status: shown ? 'shown' : 'editable', why: gr.shown, head: t.text.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 60) });
  }
  for (const b of g.boundaries) for (const rule of b) r.rules[rule.name] = (r.rules[rule.name] ?? 0) + 1;
  r.manner = g.rows.length ? mannerOf(g) : null;
  return r;
}

/** The reports of every table of a buffer. */
export function reportTables(text: string, found: readonly FoundTable[], o: ParseOptions & GridOptions = {}): TableReport[] {
  return found.map((f, i) => reportTable(i + 1, f, text, o));
}

export interface ReportTotals {
  tables: number;
  blocks: number;
  rows: number;
  cells: number;
  editable: number;
  shown: number;
  shownRows: number;
  multicolumn: number;
  multirow: number;
  rules: Record<string, number>;
  reasons: Record<string, number>;
}

export function totals(reports: readonly TableReport[]): ReportTotals {
  const t: ReportTotals = { tables: reports.length, blocks: 0, rows: 0, cells: 0, editable: 0, shown: 0, shownRows: 0, multicolumn: 0, multirow: 0, rules: {}, reasons: {} };
  for (const r of reports) {
    if (r.mode === 'block') {
      t.blocks++;
      t.reasons[r.why!] = (t.reasons[r.why!] ?? 0) + 1;
    }
    for (const k of ['rows', 'cells', 'editable', 'shown', 'shownRows', 'multicolumn', 'multirow'] as const) t[k] += r[k];
    for (const [k, v] of Object.entries(r.rules)) t.rules[k] = (t.rules[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.reasons)) t.reasons[k] = (t.reasons[k] ?? 0) + v;
  }
  return t;
}

const counts = (o: Record<string, number>): string =>
  Object.entries(o)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, v]) => (v > 1 ? `${k} ${v}` : k))
    .join(', ');

const reasonsLine = (o: Record<string, number>): string =>
  Object.entries(o)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, v]) => (v > 1 ? `${k} (${v})` : k))
    .join('; ');

/** The manner in words. */
export function mannerLine(m: Manner): string {
  const parts = [m.perLine === 'one' ? 'a row per line' : m.perLine === 'several' ? 'rows sharing lines' : 'rows over several lines'];
  if (m.aligned) parts.push('lined up');
  parts.push(`sep ${JSON.stringify(m.sep)}`);
  if (m.rowEnd !== '\\\\') parts.push(`ends ${m.rowEnd}`);
  if (m.rules !== 'none') parts.push(`${m.rules}${m.grid ? ' grid' : ''}${m.ruleOnRowLine ? ' on the row line' : ''}`);
  if (!m.lastEnds) parts.push('last row without a row end');
  if (m.indent) parts.push(`indent ${JSON.stringify(m.indent)}`);
  return parts.join(', ');
}

/** The reports as text: a paragraph per table, then the totals. With `rows`, a line per row. */
export function formatReport(reports: readonly TableReport[], o: { rows?: boolean } = {}): string {
  const out: string[] = [];
  for (const r of reports) {
    const where = [...r.containers, ...(r.float ? [] : [])].join(' > ');
    const head = `table ${r.index}, ${r.env}, line ${r.line}${where ? ` (in ${where})` : ''}`;
    if (r.mode === 'block' && r.rows === 0) {
      out.push(`${head}: a block: ${r.why}`);
      continue;
    }
    const size = `${r.rows} row${r.rows === 1 ? '' : 's'} × ${r.columns} column${r.columns === 1 ? '' : 's'}, ${r.cells} cell${r.cells === 1 ? '' : 's'}`;
    if (r.mode === 'block') out.push(`${head}: a block, ${size}: ${r.why}`);
    else out.push(`${head}: ${size}: ${r.editable} editable${r.shown ? `, ${r.shown} shown (${r.shownRows} row${r.shownRows === 1 ? '' : 's'})` : ''}`);
    const facts: string[] = [];
    if (r.multicolumn || r.multirow) facts.push(`spans: ${[r.multicolumn ? `multicolumn ${r.multicolumn}` : '', r.multirow ? `multirow ${r.multirow}` : ''].filter(Boolean).join(', ')}`);
    if (Object.keys(r.rules).length) facts.push(`rules: ${counts(r.rules)}`);
    if (Object.keys(r.sections).length) facts.push(`sections: ${counts(r.sections as Record<string, number>)}`);
    if (r.assumed.length) facts.push(`assumed one column each: ${r.assumed.join(' ')}`);
    if (r.float) facts.push(`float ${r.float.env}${r.float.captions ? `, ${r.float.captions} caption${r.float.captions > 1 ? 's' : ''}` : ''}${r.float.labels ? `, ${r.float.labels} label${r.float.labels > 1 ? 's' : ''}` : ''}`);
    if (facts.length) out.push(`  ${facts.join('; ')}`);
    if (r.manner) out.push(`  manner: ${mannerLine(r.manner)}`);
    if (Object.keys(r.reasons).length) out.push(`  shown: ${reasonsLine(r.reasons)}`);
    for (const p of r.problems) out.push(`  problem: ${p}`);
    if (o.rows) for (const d of r.detail) out.push(`    ${String(d.line).padStart(4)} ${d.status.padEnd(8)} ${d.head}${d.why ? `  [${d.why}]` : ''}`);
  }
  const t = totals(reports);
  out.push('');
  out.push(`${t.tables} table${t.tables === 1 ? '' : 's'} (${t.blocks} as blocks); ${t.rows} rows, ${t.cells} cells: ${t.editable} editable, ${t.shown} shown (${t.shownRows} rows); multicolumn ${t.multicolumn}, multirow ${t.multirow}`);
  if (Object.keys(t.rules).length) out.push(`rules: ${counts(t.rules)}`);
  if (Object.keys(t.reasons).length) out.push(`blocks and shown rows: ${reasonsLine(t.reasons)}`);
  return `${out.join('\n')}\n`;
}
