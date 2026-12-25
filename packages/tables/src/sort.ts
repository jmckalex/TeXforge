/**
 * Sorting rows by a column (docs/25 §3.11; one key in stage 2).
 *
 * - **What moves.** The rows of the body, never the header: the rows above booktabs' first
 *   `\midrule`, above the first full rule of an `\hline` table that is not a grid (in a grid, a
 *   doubled rule, else the first row), or, with no such rule, a first row that reads as a header
 *   (all its cells bold, small capitals or `\thead`, or text over a column of numbers).
 *   longtable's head and foot rows stay too.
 * - **Groups.** `\midrule`, `\addlinespace`, `\cmidrule`, `\cline`, `\specialrule`, and full rules
 *   in a table that is not a grid divide the body into groups (in a grid, a rule at every
 *   boundary, only `\addlinespace`, partial rules and doubled rules do); a row whose key cell is spanned by a
 *   `\multicolumn` is a group's heading. Each group is sorted on its own; headings and rules stay
 *   where they are (rules belong to positions). With a row given, only its group.
 * - **Rows tied** by a `\multirow` move together, keyed by their first row.
 * - **Comparison**, detected from the keys: numeric when every non-empty key reads as a number
 *   (`−1.5`, `1,234.5`, `1.23(4)`, `1.2 \pm 0.1`, `$-3$`, `\num{1.2e3}`, `\SI{3}{\metre}`, `12\%`);
 *   else the text with its markup taken out, in the document's language (`locale`) when it has
 *   one, else in the root collation. Empty keys go last either way. The sort is stable.
 *
 * The oracle: the multiset of rows is the same, and the keys are in the order asked for.
 */
import type { Grid, Rule } from './grid.ts';
import { cellOver, LINE_RULES } from './grid.ts';
import { mannerOf } from './manner.ts';
import type { EditResult } from './edit.ts';
import { ok, refuse, structureRefusal } from './edit.ts';
import { multirowRanges, permuteRows } from './move.ts';

export type SortKind = 'numeric' | 'text' | 'locale';

export interface SortOptions {
  /** Sort only the group holding this row (when it is a body row). */
  row?: number;
  /** The comparison; default detected from the keys. */
  kind?: SortKind;
  /** The document's language (a BCP 47 tag, `de`, `en-GB`), for `locale`. */
  locale?: string;
  /** Header rows that stay at the top; default detected (`headerRows`). */
  header?: number;
}

/** A number as a table cell writes one, or null. */
export function numberOf(text: string): number | null {
  let t = text.trim();
  if (t === '') return null;
  for (let k = 0; k < 4; k++) {
    const before = t;
    // siunitx: \num{x}, \SI{x}{unit}, \qty{x}{unit}, with options
    t = t.replace(/^\\(?:num|SI|qty|tablenum)\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}[\s\S]*$/, '$1');
    // mathematics around it, a brace group, a text command around it
    t = t.replace(/^\$([\s\S]*)\$$/, '$1').replace(/^\\\(([\s\S]*)\\\)$/, '$1').replace(/^\{([\s\S]*)\}$/, '$1');
    t = t.replace(/^\\(?:textbf|textit|emph|textsc|textrm|textsf|texttt|mathrm|mathbf|text|bfseries|itshape)\s*\{([\s\S]*)\}$/, '$1');
    t = t.replace(/^\\(?:bfseries|itshape|small|footnotesize)\s+/, '');
    t = t.trim();
    if (t === before) break;
  }
  // an uncertainty: 1.23(4), 1.23 \pm 0.04
  t = t.replace(/\s*(?:\\pm|±|\+-)[\s\S]*$/, '').replace(/\(\d+\)$/, '');
  // a percent sign, currency, spaces and thin spaces between digits
  t = t.replace(/\\%$|%$/, '').replace(/^(?:\\\$|\$|€|£|¥|\\euro\{\})/, '').replace(/(?:\\\$|€|£|¥)$/, '');
  t = t.replace(/\\[,;: !]|~|\{\}|[\s\u00a0\u2009\u202f]/g, '');
  t = t.replace(/^(?:\u2212|\\textminus|\\textendash|--?)(?=\d|\.)/, '-').replace(/^\\?\+/, '+');
  // scientific notation in TeX's forms
  t = t.replace(/(?:\\times|\\cdot|×|x)10\^\{?([-+\u2212]?\d+)\}?$/, 'e$1').replace(/\u2212/g, '-');
  // thousands separators (1,234,567.5), or a decimal comma (1,5)
  if (/^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(t)) t = t.replace(/,/g, '');
  else if (/^[-+]?\d+,\d+(?:e[-+]?\d+)?$/i.test(t)) t = t.replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** A cell's text with its markup taken out, for comparing as text. */
export function plainText(text: string): string {
  return text
    .replace(/\\([^A-Za-z@])/g, '$1')
    .replace(/\\[A-Za-z@]+\*?\s*(?:\[[^\]]*\])?/g, '')
    .replace(/[{}$]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DIVIDERS = new Set(['midrule', 'addlinespace', 'cmidrule', 'cline', 'cdashline', 'Xcline', 'specialrule', 'noalign']);
const HEADING = /^\s*\\(?:textbf|textsc|bfseries|scshape|thead|textit|emph|bf|sc)(?![A-Za-z@])/;

/** Whether every boundary between rows has a rule (full or partial): a grid, whose rules divide nothing. */
export function ruledEverywhere(g: Grid): boolean {
  const n = g.rows.length;
  if (n < 3) return false;
  for (let b = 1; b < n; b++) if (!g.boundaries[b]!.some((r) => LINE_RULES.has(r.name))) return false;
  return true;
}

/** The number of header rows at the table's top (rows the sort never moves). */
export function headerRows(g: Grid): number {
  const n = g.rows.length;
  // longtable's head sections are headers by their own word
  let k = 0;
  while (k < n && g.rows[k]!.section !== 'body') k++;
  if (k > 0) return k;
  const m = mannerOf(g);
  const full = (b: number): number => g.boundaries[b]!.filter((r) => r.cols === undefined && LINE_RULES.has(r.name)).length;
  if (m.rules === 'booktabs') {
    for (let b = 1; b < n; b++) if (g.boundaries[b]!.some((r) => r.name === 'midrule')) return b;
  } else if (m.rules === 'hline') {
    const grid = ruledEverywhere(g);
    for (let b = 1; b < n; b++) if (grid ? full(b) >= 2 : full(b) >= 1) return b;
    // a grid of rules, no rule doubled: tables have a header row far more often than not
    if (grid) return 1;
  }
  if (n < 2) return 0;
  // a first row that reads as a header: all its cells set off, or text over a column of numbers
  const s = g.table.text;
  const first = g.rows[0]!.cells.filter((c) => c.text.from !== c.text.to);
  if (first.length && first.every((c) => HEADING.test(s.slice(c.text.from, c.text.to)))) return 1;
  const key = (r: number, col: number): string => {
    const c = cellOver(g, r, col);
    return c ? s.slice(c.text.from, c.text.to) : '';
  };
  for (let col = 0; col < g.columns; col++) {
    const below = Array.from({ length: n - 1 }, (_, i) => key(i + 1, col)).filter((x) => x.trim() !== '');
    if (key(0, col).trim() !== '' && numberOf(key(0, col)) === null && below.length > 0 && below.every((x) => numberOf(x) !== null)) return 1;
  }
  return 0;
}

export interface SortGroup {
  /** The rows of the group, in order. */
  rows: number[];
}

/** The groups a sort by column `col` works in (header rows, headings and rules left out). */
export function sortGroups(g: Grid, col: number, header = headerRows(g)): SortGroup[] {
  const grid = ruledEverywhere(g);
  const head = header;
  // in a grid only space, partial rules and doubled rules divide; elsewhere every rule does
  const divides = (rules: readonly Rule[]): boolean =>
    rules.some((x) => x.name === 'addlinespace' || x.name === 'noalign' || x.cols !== undefined) ||
    (grid ? rules.filter((y) => y.cols === undefined && LINE_RULES.has(y.name)).length >= 2 : rules.some((x) => DIVIDERS.has(x.name) || LINE_RULES.has(x.name)));
  const groups: SortGroup[] = [];
  let cur: number[] = [];
  const close = (): void => {
    if (cur.length) groups.push({ rows: cur });
    cur = [];
  };
  for (let r = head; r < g.rows.length; r++) {
    const gr = g.rows[r]!;
    // a divider above this row ends the group before it
    const above = g.boundaries[r]!;
    if (r > head && divides(above)) close();
    if (gr.section !== 'body' || gr.cells.some((c) => c.whole)) {
      close();
      continue;
    }
    const over = cellOver(g, r, col);
    const heading = !over || (over.colSpan > 1 && over.row === r);
    if (heading) {
      close();
      continue;
    }
    cur.push(r);
  }
  close();
  return groups;
}

/** Sort the body's rows by column `col`, ascending or descending. */
export function sortRows(g: Grid, col: number, descending = false, o: SortOptions = {}): EditResult & { kind?: SortKind; sorted?: number; header?: number } {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  if (col < 0 || col >= g.columns) return refuse(`no column ${col + 1}`);
  const header = o.header ?? headerRows(g);
  let groups = sortGroups(g, col, header);
  if (o.row !== undefined) {
    const mine = groups.find((x) => x.rows.includes(o.row!));
    if (mine) groups = [mine];
  }
  groups = groups.filter((x) => x.rows.length > 1);
  if (!groups.length) return refuse('no rows to sort here (the header and group headings stay where they are)');
  // rows tied by a \multirow move as one, keyed by their first row
  const ties = multirowRanges(g);
  const units: number[][][] = [];
  for (const grp of groups) {
    const list: number[][] = [];
    for (const r of grp.rows) {
      const tie = ties.find(([a, b]) => a <= r && r <= b);
      if (tie && (!grp.rows.includes(tie[0]) || !grp.rows.includes(tie[1]))) return refuse('a \\multirow crosses the edge of the rows sorted');
      if (tie && r !== tie[0]) continue;
      list.push(tie ? Array.from({ length: tie[1] - tie[0] + 1 }, (_, k) => tie[0] + k) : [r]);
    }
    units.push(list);
  }
  const keyOf = (r: number): string => {
    const c = cellOver(g, r, col);
    return c ? s.slice(c.text.from, c.text.to).trim() : '';
  };
  const keys = units.flat().map((u) => keyOf(u[0]!));
  const kind: SortKind = o.kind ?? (keys.filter((k) => k !== '').every((k) => numberOf(k) !== null) && keys.some((k) => k !== '') ? 'numeric' : o.locale ? 'locale' : 'text');
  let collator: Intl.Collator;
  try {
    collator = new Intl.Collator(kind === 'locale' ? o.locale : 'und', { numeric: true, sensitivity: kind === 'locale' ? 'variant' : 'base' });
  } catch {
    collator = new Intl.Collator('und', { numeric: true, sensitivity: 'base' });
  }
  const cmp = (a: string, b: string): number => {
    if (a === '' || b === '') return a === b ? 0 : a === '' ? 1 : -1;
    let d: number;
    if (kind === 'numeric') {
      const x = numberOf(a);
      const y = numberOf(b);
      d = x === null || y === null ? collator.compare(plainText(a), plainText(b)) : x - y;
    } else d = collator.compare(plainText(a), plainText(b));
    return descending ? -d : d;
  };
  const reps = [];
  let sorted = 0;
  for (const list of units) {
    const order = list.map((u, i) => ({ u, i, k: keyOf(u[0]!) })).sort((a, b) => cmp(a.k, b.k) || a.i - b.i);
    const positions = list.flat();
    const rows = order.flatMap((x) => x.u);
    sorted += positions.length;
    reps.push(...permuteRows(g, positions, rows, { endEmpty: true }));
  }
  const r = ok(s, reps);
  return r.ok ? { ...r, kind, sorted, header } : r;
}
