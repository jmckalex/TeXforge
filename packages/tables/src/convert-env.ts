/**
 * Converting a table between environments (docs/25 stage 7): `tabular`, `tabular*`, `tabularx`,
 * `tabulary`, `longtable`, `xltabular`, `array` (in math) and tabularray's `tblr`. The body is kept;
 * the spec is translated (X ↔ `p{…}`, tabulary's L C R J ↔ ragged paragraph columns,
 * `@{\extracolsep{\fill}}` for `tabular*`); longtable is its own float, so a float's caption moves
 * into it as its first (or last) row and back out to a `table` float; an array's cells are math, so
 * text goes into `\text{…}` and back into `$…$`; and tblr's spans and rules are written its way
 * (`\multicolumn` ↔ `\SetCell[c=…]`, `\multirow` ↔ `\SetCell[r=…]`, `hlines` ↔ `\hline`). What has
 * no exact form in the target is refused with the reason, not approximated, except widths: an X
 * column becoming `p{…}` takes its measured width (`measureColumns`) or, without one, a width
 * estimated from what the line leaves, and the result's notes say which.
 */
import type { ColumnInfo, ColumnMeasure } from './widths.ts';
import { chooseXColumns, columnInfo, COMMAND, HSIZE, normaliseShares, paragraphWidths, preWithout, RAGGED } from './widths.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements } from './edit.ts';
import type { FoundTable } from './find.ts';
import { FLOATS } from './find.ts';
import type { Grid, GridOptions } from './grid.ts';
import { gridOf } from './grid.ts';
import type { LayoutResult, Need } from './layout-util.ts';
import { done, library, need, no } from './layout-util.ts';
import type { Cell, ParseOptions, Row } from './parse.ts';
import { parseTable } from './parse.ts';
import { argAt, skipSpaces, skipTrivia } from './scan.ts';
import type { SpecEntry } from './spec.ts';
import { expandColumns, parseSpec } from './spec.ts';
import { readKeys, readSelector, resolveSelector, spanOptions } from './tblr-spec.ts';
import type { PaperMetrics, Unit } from './units.ts';
import { formatLength, metricsOf, recommendUnit } from './units.ts';
import { envParts, indentOf, innermost, lineStartOf, onlyThese, startsLine } from './layout-around.ts';
import { placeOf } from './around.ts';
import { stripesOf } from './colours.ts';
import { NOTE_TABLES } from './notes.ts';

export type TableEnv = 'tabular' | 'tabular*' | 'tabularx' | 'tabulary' | 'longtable' | 'xltabular' | 'array' | 'tblr';
export const TABLE_ENV_TARGETS: readonly TableEnv[] = ['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'xltabular', 'array', 'tblr'];

type ColumnEntry = Extract<SpecEntry, { kind: 'column' }>;
const LONG: ReadonlySet<string> = new Set(['longtable', 'xltabular']);
const WIDTH: ReadonlySet<string> = new Set(['tabular*', 'tabularx', 'tabulary', 'xltabular']);
/** Environments whose `[t]`/`[b]` is the vertical position (longtable's `[l]`/`[c]`/`[r]` is the horizontal). */
const VPOS: ReadonlySet<string> = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'array', 'tblr']);
const CLASSIC: ReadonlySet<string> = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'xltabular', 'array']);
const PACKAGE: Partial<Record<TableEnv, [string, string]>> = {
  tabularx: ['tabularx', 'tabularx: its X columns'],
  tabulary: ['tabulary', "tabulary: its L, C, R and J columns"],
  longtable: ['longtable', 'longtable'],
  xltabular: ['xltabular', 'xltabular: a longtable with X columns'],
  tblr: ['tabularray', "tabularray's tblr"],
};
/** What may hold a longtable: the page's own environments (a table float, which goes in the conversion, is checked apart). */
const LONG_HOSTS: ReadonlySet<string> = new Set(['table', 'center', 'flushleft', 'flushright', 'landscape', 'small', 'footnotesize', 'scriptsize', 'tiny', 'normalsize', 'large', 'raggedright', 'singlespace', 'onehalfspace', 'doublespace', 'spacing']);
const MATH_ENVS: ReadonlySet<string> = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'flalign', 'flalign*', 'alignat', 'alignat*', 'displaymath', 'math', 'eqnarray', 'eqnarray*', 'split', 'gathered', 'aligned']);

export interface ConvertOptions extends ParseOptions, GridOptions {
  /** The width of a `tabular*`, `tabularx`, `tabulary` or `xltabular` (the source's own when it has one; `\linewidth` otherwise). */
  width?: string;
  /** The columns (0-based) that become X (or tabulary's L, C, R, J); `chooseXColumns` by default. */
  xColumns?: readonly number[];
  /** Columns' measured widths, for X and tabulary columns that become `p{…}`. */
  measures?: readonly ColumnMeasure[];
  metrics?: PaperMetrics;
  /** The unit of widths written (`recommendUnit` by default). */
  unit?: Unit;
}

interface Ctx {
  o: ConvertOptions;
  m: PaperMetrics;
  unit: Unit;
  inMath: boolean;
  needs: Need[];
  notes: string[];
}

/** A step's result: the table's new text, or why not. */
type StepR = { text: string; caption?: { text: string; above: boolean } } | string;

// ---------------------------------------------------------------- spec walking

/** The number of columns entries make. */
const columnsOf = (entries: readonly SpecEntry[]): number => [...expandColumns(entries)].length;

/**
 * The spec's text with each column entry written by `col` (given the entry and its first column),
 * the rest kept; a repeat's copies kept as `*{n}{…}` when they come out the same, written out when
 * they do not.
 */
function walkSpec(s: string, entries: readonly SpecEntry[], from: number, to: number, col0: number, col: (e: ColumnEntry, c: number) => string | { why: string }): string | { why: string } {
  let out = '';
  let pos = from;
  let c = col0;
  for (const e of entries) {
    out += s.slice(pos, e.span.from);
    pos = e.span.to;
    if (e.kind === 'column') {
      const r = col(e, c);
      if (typeof r !== 'string') return r;
      out += r;
      c += e.columns;
    } else if (e.kind === 'repeat') {
      if (e.count === null) return { why: 'a *{…}{…} whose count is not a number' };
      const n = columnsOf(e.entries);
      const copies: string[] = [];
      for (let k = 0; k < e.count; k++) {
        const r = walkSpec(s, e.entries, e.body.inner.from, e.body.inner.to, c + k * n, col);
        if (typeof r !== 'string') return r;
        copies.push(r);
      }
      out += copies.every((x) => x === copies[0]) ? `${s.slice(e.span.from, e.body.inner.from)}${copies[0] ?? ''}${s.slice(e.body.inner.to, e.span.to)}` : copies.join('');
      c += e.count * n;
    } else if (e.kind === 'unknown') return { why: `the spec holds ${e.text}, which is not a column type` };
    else out += s.slice(e.span.from, e.span.to);
  }
  return out + s.slice(pos, to);
}

/** The text between columns at each boundary (0 … columns): rules and `@{…}`/`!{…}`, blanks and comments left out. */
export function specBoundaryTexts(specText: string, o: { tblr?: boolean } = {}): string[] {
  const entries = parseSpec(specText, 0, specText.length, o);
  const out: string[] = [''];
  const walk = (es: readonly SpecEntry[]): void => {
    for (const e of es) {
      if (e.kind === 'column') for (let k = 0; k < e.columns; k++) out.push('');
      else if (e.kind === 'repeat') for (let k = 0; k < (e.count ?? 1); k++) walk(e.entries);
      else if (e.kind === 'rule' || e.kind === 'sep') out[out.length - 1] += specText.slice(e.span.from, e.span.to);
    }
  };
  walk(entries);
  return out;
}

const raggedOnly = new RegExp(RAGGED.source, 'g');
const raggedAndHsize = new RegExp(`${RAGGED.source}|${HSIZE.source}`, 'g');
const hsizeOnly = new RegExp(HSIZE.source, 'g');
const UPPER: Record<string, string> = { l: 'L', c: 'C', r: 'R', j: 'J' };

// ---------------------------------------------------------------- tabular, tabularx, tabulary, longtable, xltabular, array

/** The begin's arguments: `{width}`, `[pos]`, `{spec}` in the target's order. */
function beginText(to: TableEnv, width: string | null, pos: string | null, spec: string): string {
  const w = WIDTH.has(to) ? `{${width ?? '\\linewidth'}}` : '';
  const p = pos ? `[${pos}]` : '';
  return to === 'xltabular' ? `\\begin{${to}}${p}${w}{${spec}}` : `\\begin{${to}}${w}${p}{${spec}}`;
}

/** Whether position `at` of the buffer is in math: a math environment round the table, or `$`, `\(` or `\[` open in its paragraph. */
export function mathAt(doc: string, f: FoundTable): boolean {
  if (f.containers.some((c) => MATH_ENVS.has(c.name))) return true;
  const para = Math.max(0, doc.lastIndexOf('\n\n', f.from));
  let math: string | null = null;
  for (let i = para; i < f.from; i++) {
    const ch = doc[i];
    if (ch === '%') {
      const nl = doc.indexOf('\n', i);
      i = nl < 0 ? f.from : nl;
    } else if (ch === '\\') {
      const nx = doc[i + 1];
      if ((nx === '(' || nx === '[') && math === null) math = nx === '(' ? ')' : ']';
      else if ((nx === ')' || nx === ']') && math === nx) math = null;
      i++;
    } else if (ch === '$') {
      const dd = doc[i + 1] === '$';
      const tok = dd ? '$$' : '$';
      if (math === null) math = tok;
      else if (math === tok) math = null;
      if (dd) i++;
    }
  }
  return math !== null;
}

/** An array's cell from a tabular's: `$…$` unwrapped, text in `\text{…}` (amsmath), numbers as they are. */
function toMathCell(t: string, ctx: Ctx): string {
  const m = /^\$([^$]*)\$$/.exec(t);
  if (m) return m[1]!;
  if (/^\\\(([\s\S]*)\\\)$/.test(t)) return t.slice(2, -2);
  const bare = t.replace(/\\[A-Za-z@]+\*?/g, '').replace(/[{}$]/g, '');
  if (!/[A-Za-z]/.test(bare)) return t;
  ctx.needs.push(need('amsmath', "amsmath: \\text in the array's cells"));
  return `\\text{${t}}`;
}

/** A tabular's cell from an array's: `\text{…}` unwrapped, the rest in `$…$`. */
function toTextCell(t: string): string {
  if (t.startsWith('\\text{') && t.endsWith('}')) {
    const a = argAt(t, 5);
    if (a && a.span.to === t.length) return t.slice(6, -1);
  }
  return `$${t}$`;
}

/** The classic conversions (every environment but tblr). */
function classic(text: string, to: TableEnv, ctx: Ctx, insertCaption?: { text: string; above: boolean }): StepR {
  const o = ctx.o;
  const t = parseTable(text, o);
  const g = gridOf(t, o);
  const from = t.env;
  const s = t.text;
  if (!CLASSIC.has(from)) return `a ${from} table`;
  if (t.begin === null || t.end === null || t.specArg === null) return 'not a whole table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  const reps: Replacement[] = [];
  let caption: { text: string; above: boolean } | undefined;
  const toX = to === 'tabularx' || to === 'xltabular';
  const toY = to === 'tabulary';
  const fromX = from === 'tabularx' || from === 'xltabular';
  const fromY = from === 'tabulary';
  // which columns become paragraph columns that share the line
  const infos: ColumnInfo[] = t.columns.map((_, c) => columnInfo(t, c)!);
  let chosen = new Set<number>();
  if ((toX && !fromX) || (toY && !fromY)) {
    const own = infos.filter((i) => i.kind === 'X' || i.kind === 'tabulary').map((i) => i.col);
    chosen = new Set(o.xColumns ?? (own.length ? own : chooseXColumns(g, o.measures, ctx.m)));
    if (!chosen.size) return 'no column of text to take the width of the line';
    if (toX) for (const i of infos) if (i.kind === 'X' || i.kind === 'tabulary') chosen.add(i.col);
  }
  // X and tabulary columns that become fixed paragraph columns, with their widths
  const fixing = infos.filter((i) => (i.kind === 'X' && !toX && !toY) || (i.kind === 'tabulary' && !toY && !toX)).map((i) => i.col);
  const widthText = t.widthArg !== null ? s.slice(t.args[t.widthArg]!.inner.from, t.args[t.widthArg]!.inner.to) : null;
  const shares = new Map(infos.filter((i) => i.kind === 'X').map((i) => [i.col, i.share] as const));
  const widths = fixing.length ? paragraphWidths(g, fixing, { ...(o.measures ? { measures: o.measures } : {}), metrics: ctx.m, ...(widthText ? { width: widthText } : {}), shares }) : new Map<number, number>();
  if (fixing.length) ctx.notes.push(fixing.every((c) => o.measures?.some((x) => x.col === c)) ? 'the paragraph columns take their measured widths' : `the paragraph columns' widths are estimated from what the line leaves (measured widths come from SyncTeX)`);
  const fmt = (c: number): string => formatLength(widths.get(c)!, ctx.unit, ctx.m);
  if (to === 'array') {
    const para = infos.find((i) => i.kind !== 'simple' && i.kind !== 'other');
    if (para) return `column ${para.col + 1} is a paragraph column: an array's are in text mode, unlike its other cells`;
    if (!ctx.inMath) return 'an array is set in math: the table is not in math (put it in \\[…\\] first, or keep it a tabular)';
  }
  const col = (e: ColumnEntry, c: number): string | { why: string } => {
    const info = infos[c]!;
    const text0 = s.slice(e.span.from, e.span.to);
    const post = s.slice(e.core.to, e.span.to);
    const lead = (a: string | null): string => (a && a !== 'j' ? `>{${COMMAND[a as 'l' | 'c' | 'r']}\\arraybackslash}` : '');
    switch (info.kind) {
      case 'X':
        if (toX) return text0;
        if (toY) return `${preWithout(s, e, raggedAndHsize)}${UPPER[info.halign ?? 'j']}${post}`;
        return `${preWithout(s, e, hsizeOnly)}p{${fmt(c)}}${post}`;
      case 'tabulary':
        if (toY) return text0;
        if (toX) return `${lead(info.halign)}${preWithout(s, e, /(?!)/)}X${post}`;
        return `${lead(info.halign)}${preWithout(s, e, /(?!)/)}p{${fmt(c)}}${post}`;
      default:
        if (!chosen.has(c)) return text0;
        // tabulary measures its L, C, R and J cells in a first pass where a >{…} or <{…} of the author's may not stand
        if (toY && (e.post.length || e.pre.some((p) => !RAGGED.test(s.slice(p.inner.from, p.inner.to))))) return text0;
        if (info.kind === 'simple') return toX ? `${lead(info.halign)}${preWithout(s, e, /(?!)/)}X${post}` : `${preWithout(s, e, /(?!)/)}${UPPER[info.halign!]}${post}`;
        if (info.kind === 'para') {
          // a ragged declaration without \arraybackslash keeps \\ a line break in the cell: L would end the row there
          if (toY && !info.backslash) return text0;
          if (info.valign !== 'p') ctx.notes.push(`column ${c + 1}'s ${info.valign}{…} becomes top-aligned: X and tabulary's columns are p columns`);
          return toX ? `${preWithout(s, e, /(?!)/)}X${post}` : `${preWithout(s, e, raggedOnly)}${UPPER[info.halign ?? 'j']}${post}`;
        }
        return { why: `column ${c + 1} (${e.letter}) cannot share the width of the line` };
    }
  };
  const specArg = t.args[t.specArg]!;
  let spec = walkSpec(s, t.spec, specArg.inner.from, specArg.inner.to, 0, col);
  if (typeof spec !== 'string') return spec.why;
  // tabular*: the stretch between columns
  if (from === 'tabular*' && to !== 'tabular*') spec = spec.replace(/@\{\s*\\extracolsep\s*\{\s*\\fill\s*\}\s*\}/g, '').replace(/\\extracolsep\s*\{\s*\\fill\s*\}/g, '');
  if (to === 'tabular*' && !/\\extracolsep/.test(spec)) spec = `@{\\extracolsep{\\fill}}${spec}`;
  if (/(?:^|[^\\])[<>]\{|(?:^|[^A-Za-z\\])[mb]\{|(?:^|[^A-Za-z\\])w\{/.test(spec) && !toX && !toY) ctx.needs.push(need('array', 'array: the column spec'));
  // the position: the same meaning both sides, or dropped
  let pos = t.posArg !== null ? s.slice(t.args[t.posArg]!.inner.from, t.args[t.posArg]!.inner.to) : null;
  if (pos !== null && !((VPOS.has(from) && VPOS.has(to)) || (LONG.has(from) && LONG.has(to)))) {
    ctx.notes.push(`the position [${pos}] means ${VPOS.has(from) ? 'the vertical alignment' : 'the horizontal placement'} in a ${from}, something else in a ${to}: dropped`);
    pos = null;
  }
  const width = WIDTH.has(to) ? (WIDTH.has(from) && widthText !== null ? widthText : (o.width ?? '\\linewidth')) : null;
  if (widthText !== null && !WIDTH.has(to)) ctx.notes.push(`the width ${widthText} goes: a ${to} takes its columns' widths`);
  reps.push({ from: 0, to: specArg.span.to, insert: beginText(to, width, pos, spec) });
  reps.push({ from: t.end.from, to: t.end.to, insert: `\\end{${to}}` });
  // a longtable's own rows: its caption leaves with it; its head stays as the first rows
  if (to === 'xltabular' && g.rows.some((gr) => gr.section === 'kill')) return "a \\kill row has no place in an xltabular (tabularx's passes)";
  if (LONG.has(from) && !LONG.has(to)) {
    for (const gr of g.rows) {
      if (gr.section === 'firsthead' || gr.section === 'foot' || gr.section === 'lastfoot') return `the longtable's ${gr.section === 'firsthead' ? 'first head' : gr.section === 'foot' ? 'foot' : 'last foot'} has no place in a ${to}`;
      if (gr.section === 'kill') return "the longtable's \\kill row has no place in a " + to;
    }
    for (const r of t.rows) if (r.end && r.end.kind === 'endhead') reps.push({ from: r.end.span.from, to: r.end.span.to, insert: '' });
    const caps = g.rows.filter((gr) => gr.cells.some((c) => c.whole === 'caption'));
    if (caps.length > 1) return 'the longtable has more than one caption row';
    const cap = caps[0];
    if (cap) {
      const r = cap.row;
      const first = r.cells[0]!;
      const last = r.cells[r.cells.length - 1]!;
      const capText = s.slice(first.content.from, last.content.to);
      if (r.lead.some((l) => l.kind === 'lead')) return "the longtable's caption row holds a rule";
      const dataIndex = g.rows.findIndex((gr) => !gr.cells.some((c) => c.whole === 'caption'));
      caption = { text: capText, above: dataIndex < 0 || g.rows.indexOf(cap) < dataIndex };
      const ls = lineStartOf(s, first.content.from);
      const end = r.end ? r.end.span.to : last.content.to;
      const fromAt = startsLine(s, first.content.from) ? ls : first.content.from;
      let toAt = end;
      if (fromAt === ls && s[toAt] === '\n') toAt++;
      reps.push({ from: fromAt, to: toAt, insert: '' });
    }
  }
  // an array's cells are math
  if ((to === 'array') !== (from === 'array')) {
    if (g.rows.some((r) => r.shown)) return `a row is shown, not editable: ${g.rows.find((r) => r.shown)!.shown}`;
    for (const gr of g.rows)
      for (const c of gr.cells) {
        if (c.whole) continue;
        const ct = s.slice(c.text.from, c.text.to);
        if (!ct.trim()) continue;
        reps.push({ from: c.text.from, to: c.text.to, insert: to === 'array' ? toMathCell(ct, ctx) : toTextCell(ct) });
      }
    if (to === 'array') ctx.notes.push("an array's cells are set with \\arraycolsep (5pt) where a tabular's have \\tabcolsep (6pt)");
  }
  let out = applyReplacements(s, reps);
  if (insertCaption && LONG.has(to)) out = withCaptionRow(out, insertCaption, o);
  return caption ? { text: out, caption } : { text: out };
}

/** A longtable's text with a caption row put first (after its begin) or last. */
function withCaptionRow(text: string, cap: { text: string; above: boolean }, o: ParseOptions): string {
  const t = parseTable(text, o);
  const s = t.text;
  const rowLine = `${cap.text}\\\\`;
  const rows = t.rows.filter((r) => r.cells.length);
  if (cap.above) {
    const first = t.rows[0];
    const at = first ? skipTrivia(s, first.span.from, first.span.to) : t.body.to;
    if (startsLine(s, at)) {
      const ls = lineStartOf(s, at);
      return `${s.slice(0, ls)}${indentOf(s, at)}${rowLine}\n${s.slice(ls)}`;
    }
    return `${s.slice(0, at)}${rowLine} ${s.slice(at)}`;
  }
  const last = rows[rows.length - 1];
  let out = s;
  let shift = 0;
  if (last && !last.end) {
    const k = last.cells[last.cells.length - 1]!.content.to;
    out = `${out.slice(0, k)} \\\\${out.slice(k)}`;
    shift = 3;
  }
  const endAt = t.end!.from + shift;
  if (startsLine(out, endAt)) {
    const ls = lineStartOf(out, endAt);
    const ind = last ? indentOf(s, last.cells[0]!.content.from) : `${indentOf(out, endAt)}  `;
    return `${out.slice(0, ls)}${ind}${rowLine}\n${out.slice(ls)}`;
  }
  return `${out.slice(0, endAt)} ${rowLine}${out.slice(endAt)}`;
}

// ---------------------------------------------------------------- tabular → tblr

const TBLR_LEADS_OK: ReadonlySet<string> = new Set(['hline', 'cline', 'toprule', 'midrule', 'bottomrule', 'cmidrule']);
const BOOKTABS_LEADS: ReadonlySet<string> = new Set(['toprule', 'midrule', 'bottomrule', 'cmidrule']);

/** A row's leads in tblr's terms (`\cmidrule(lr)` → `\cmidrule[lr]`), or why not. */
function leadsToTblr(s: string, r: Row, reps: Replacement[], ctx: Ctx): string | null {
  for (const l of r.lead) {
    if (l.kind !== 'lead') continue;
    if (!TBLR_LEADS_OK.has(l.name)) return `\\${l.name} has no tblr form here`;
    if (BOOKTABS_LEADS.has(l.name)) ctx.needs.push(library('booktabs', "tabularray's booktabs library: \\toprule, \\midrule, \\bottomrule and \\cmidrule in a tblr"));
    for (const a of l.args) {
      if (l.range && a.span.from <= l.range.span.from && l.range.span.to <= a.span.to) continue;
      const open = s[a.span.from];
      if (l.name === 'cmidrule' && open === '(') {
        const trim = s.slice(a.inner.from, a.inner.to).trim();
        if (!/^[lr]{1,2}$/.test(trim)) return `\\cmidrule(${trim}): a trim with a width has no tblr form here`;
        reps.push({ from: a.span.from, to: a.span.to, insert: `[${trim}]` });
      } else return `\\${l.name}${s.slice(a.span.from, a.span.to)}: its optional argument has no tblr form here`;
    }
  }
  if (r.end && r.end.kind === 'tabularnewline') reps.push({ from: r.end.span.from, to: r.end.span.from + '\\tabularnewline'.length, insert: '\\\\' });
  else if (r.end && r.end.kind !== '\\\\') return `the row end \\${r.end.kind} has no tblr form here`;
  return null;
}

/** tabular, tabularx or tabulary → tblr. */
function toTblr(text: string, ctx: Ctx): StepR {
  const o = ctx.o;
  const t = parseTable(text, o);
  const g = gridOf(t, o);
  const s = t.text;
  const from = t.env;
  if (from === 'longtable' || from === 'xltabular') return "a longtable becomes tabularray's longtblr, whose head, foot and caption are keys (a later stage)";
  if (from === 'array') return 'an array becomes a tblr in math only with its cells made text: convert it to tabular first';
  if (from === 'tabular*') return "tabular*'s stretched gaps have no tblr form: make its text columns X instead (fit to the line)";
  if (t.begin === null || t.end === null || t.specArg === null) return 'not a whole table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  const shown = g.rows.find((r) => r.shown);
  if (shown) return `a row is shown, not editable: ${shown.shown}`;
  const reps: Replacement[] = [];
  const specArg = t.args[t.specArg]!;
  const specText = s.slice(specArg.inner.from, specArg.inner.to);
  const bounds = specBoundaryTexts(specText);
  // the spec
  const col = (e: ColumnEntry, c: number): string | { why: string } => {
    const info = columnInfo(t, c)!;
    const text0 = s.slice(e.span.from, e.span.to);
    const post = s.slice(e.core.to, e.span.to);
    const a = info.halign && info.halign !== 'j' ? info.halign : null;
    switch (info.kind) {
      case 'simple':
        return text0;
      case 'para': {
        if (!a) return text0;
        return `${preWithout(s, e, raggedOnly)}Q[${a},${info.valign === 'p' ? 't' : info.valign},wd=${info.width}]${post}`;
      }
      case 'X': {
        const opts = [...(info.share !== 1 ? [String(info.share)] : []), ...(a ? [a] : [])];
        return `${preWithout(s, e, raggedAndHsize)}X${opts.length ? `[${opts.join(',')}]` : ''}${post}`;
      }
      case 'tabulary':
        ctx.notes.push(`column ${c + 1}'s ${e.letter} becomes X${a ? `[${a}]` : ''}: tblr's X columns share the line equally, tabulary's by their content`);
        return `${preWithout(s, e, /(?!)/)}X${a ? `[${a}]` : ''}${post}`;
      case 'fixed':
        return `${preWithout(s, e, /(?!)/)}Q[${info.halign ?? 'l'},wd=${info.width}]${post}`;
      default:
        return { why: `column ${c + 1}'s type ${e.letter} has no tblr form here${e.letter === 'S' ? " (tabularray's siunitx library: a later stage)" : ''}` };
    }
  };
  const spec = walkSpec(s, t.spec, specArg.inner.from, specArg.inner.to, 0, col);
  if (typeof spec !== 'string') return spec.why;
  // the body
  for (const r of t.rows) {
    const why = leadsToTblr(s, r, reps, ctx);
    if (why) return why;
  }
  if (/\\(?:columncolor|rowcolor|cellcolor|arrayrulecolor|rowcolors|doublerulesepcolor)(?![A-Za-z@])/.test(s)) return "colortbl's colours have no tblr form here (tabularray's bg= keys: a later stage)";
  if (/\\verb(?![A-Za-z@])|\\begin\{(?:verbatim|lstlisting|minted)\}/.test(s.slice(t.body.from, t.body.to))) return 'a cell holds \\verb: tabularray reads its cells as arguments, where \\verb cannot stand';
  for (const gr of g.rows)
    for (const gc of gr.cells)
      if (/\\\\/.test(s.slice(gc.text.from, gc.text.to).replace(/\{[^{}]*\}/g, ''))) return `a cell breaks its lines with \\\\ (row ${gc.row + 1}, column ${gc.col + 1}): a tblr would end the row there unless the cell is braced`;
  for (const gr of g.rows) {
    for (const gc of gr.cells) {
      const cell = gc.cell;
      const mc = cell.multicolumn;
      const mr = cell.multirow;
      if (!mc && !mr) continue;
      const n = mc ? mc.n : 1;
      if (n === null) return 'a \\multicolumn whose count is not a number';
      if (mr && (mr.n === null || mr.n < 1)) return 'a \\multirow upwards, or whose count is not a number';
      const rowsSpanned = mr ? mr.n! : 1;
      // the cell's alignment from the \multicolumn's spec, its rules the table's own
      let a = '';
      if (mc) {
        const cols = mc.specEntries.filter((x) => x.kind === 'column') as ColumnEntry[];
        if (cols.length !== 1 || !/^[lcr]$/.test(cols[0]!.letter) || cols[0]!.pre.length || cols[0]!.post.length) return `the \\multicolumn's spec ${s.slice(mc.spec.inner.from, mc.spec.inner.to)} has no tblr form here`;
        const inner = s.slice(mc.spec.inner.from, mc.spec.inner.to);
        const at = inner.indexOf(cols[0]!.letter, cols[0]!.core.from - mc.spec.inner.from);
        const left = inner.slice(0, at).replace(/\s+/g, '');
        const right = inner.slice(at + 1).replace(/\s+/g, '');
        if (left !== (gc.col === 0 ? bounds[0]!.replace(/\s+/g, '') : '') || right !== (bounds[gc.col + n]?.replace(/\s+/g, '') ?? '')) return `the \\multicolumn's rules ${inner} are not the table's: tabularray draws rules by column`;
        a = cols[0]!.letter;
      }
      const opts = [...(rowsSpanned > 1 ? [`r=${rowsSpanned}`] : []), ...(n > 1 ? [`c=${n}`] : [])];
      // the covered placeholders below a \multirow inside a \multicolumn are empty cells in tblr
      const owner = gc.rowSpan >= 1 && g.slots[gc.row]?.[gc.col]?.kind === 'cell';
      const textArg = mr ? mr.body : mc!.body;
      if (!owner) continue;
      const isPlaceholder = !mr && mc && rowsSpanned === 1 && gc.row > 0 && g.slots[gc.row]![gc.col]!.kind !== 'cell';
      if (isPlaceholder) continue;
      const head = opts.length ? `\\SetCell[${opts.join(',')}]{${a}} ` : `\\SetCell{${a}} `;
      const outer = mc ?? mr!;
      reps.push({ from: outer.span.from, to: textArg.inner.from, insert: head });
      reps.push({ from: textArg.inner.to, to: outer.span.to, insert: '' });
      if (n > 1) reps.push({ from: cell.content.to, to: cell.content.to, insert: ' &'.repeat(n - 1) });
    }
    // placeholders a multirow-in-multicolumn left in the rows below: empty cells
    for (const gc of gr.cells) {
      const slot = g.slots[gc.row]?.[gc.col];
      if (!slot || slot.kind !== 'covered' || slot.own !== gc) continue;
      const mc = gc.cell.multicolumn;
      if (!mc) continue;
      if (s.slice(mc.body.inner.from, mc.body.inner.to).trim()) return 'a cell under a \\multirow holds text';
      reps.push({ from: mc.span.from, to: mc.span.to, insert: ' &'.repeat(Math.max(0, (mc.n ?? 1) - 1)).slice(1) });
    }
  }
  // begin and end
  const widthText = t.widthArg !== null ? s.slice(t.args[t.widthArg]!.inner.from, t.args[t.widthArg]!.inner.to).trim() : null;
  const keys: string[] = [];
  if (widthText && widthText !== '\\linewidth') keys.push(`width=${widthText}`);
  const pos = t.posArg !== null ? s.slice(t.args[t.posArg]!.inner.from, t.args[t.posArg]!.inner.to) : null;
  const inner = keys.length ? `colspec={${spec}}, ${keys.join(', ')}` : spec;
  reps.push({ from: 0, to: specArg.span.to, insert: `\\begin{tblr}${pos ? `[${pos}]` : ''}{${inner}}` });
  reps.push({ from: t.end.from, to: t.end.to, insert: '\\end{tblr}' });
  if (g.rows.some((gr) => gr.cells.some((c) => c.cell.multirow))) ctx.notes.push("a \\multirow's position, width and fixup arguments go: tabularray sizes its spans and centres them");
  return { text: applyReplacements(s, reps) };
}

// ---------------------------------------------------------------- tblr → tabular

/** A span's styles in tabular's terms: the horizontal alignment, or why not. */
function tblrStyles(s: string, inner: { from: number; to: number } | null): { halign: string | null } | string {
  if (!inner) return { halign: null };
  let halign: string | null = null;
  for (const k of readKeys(s, inner)) {
    const v = k.value ? s.slice(k.value.from, k.value.to).trim() : null;
    if (v === null && /^[lcr]$/.test(k.name)) halign = k.name;
    else if (k.name === 'halign' && v && /^[lcr]$/.test(v)) halign = v;
    else if ((v === null && /^[mtbhf]$/.test(k.name)) || k.name === 'valign') continue;
    else return `the style ${s.slice(k.span.from, k.span.to)} has no tabular form here`;
  }
  return { halign };
}

/** tblr → tabular (or tabularx, when it has X columns). */
function fromTblr(text: string, ctx: Ctx): StepR {
  const o = ctx.o;
  const t = parseTable(text, o);
  const s = t.text;
  if (!t.tblr || t.env !== 'tblr') return `a ${t.env}: its keys for pages and notes have no tabular form here (a later stage)`;
  if (t.begin === null || t.end === null || t.specArg === null) return 'not a whole table environment';
  if (!t.tblr.colspec) return 'the tblr table has no colspec';
  const g = gridOf(t, o);
  const flat = gridOf(t, { ...o, flat: true });
  const nRows = g.rows.length;
  const nCols = g.columns;
  const reps: Replacement[] = [];
  // outer spec: a position at most
  let pos: string | null = null;
  if (t.tblr.outer) {
    const ou = s.slice(t.tblr.outer.inner.from, t.tblr.outer.inner.to).trim();
    const m = /^(?:baseline\s*=\s*)?([tbm])$/.exec(ou);
    if (ou && !m) return `the outer spec [${ou}] has no tabular form here`;
    if (m && m[1] !== 'm') pos = m[1]!;
  }
  // keys
  let width: string | null = null;
  const hb = new Set<number>();
  const vb = new Set<number>();
  for (const k of t.tblr.keys) {
    if (t.tblr.form !== 'keys') break;
    const v = k.value ? s.slice(k.value.from, k.value.to).trim() : null;
    const bare = (v === null || v === '') && !k.groups.length;
    if (k.name === 'colspec') continue;
    if (k.name === 'width' && v) width = v;
    else if (k.name === 'hlines' && bare) for (let b = 1; b <= nRows + 1; b++) hb.add(b);
    else if (k.name === 'vlines' && bare) for (let b = 1; b <= nCols + 1; b++) vb.add(b);
    else if ((k.name === 'hline' || k.name === 'vline') && k.selectors.length === 1 && (bare || (k.groups.length === 1 && !s.slice(k.groups[0]!.inner.from, k.groups[0]!.inner.to).trim()))) {
      const r = resolveSelector(readSelector(s, k.selectors[0]!.inner), k.name === 'hline' ? nRows + 1 : nCols + 1);
      if (r.unknown) return `the selector of ${s.slice(k.span.from, k.span.to)} is not read here`;
      for (const i of r.indices) (k.name === 'hline' ? hb : vb).add(i);
    } else if (k.name === 'cell' && k.groups.length === 2 && spanOptions(s, k.groups[0])) {
      const st = tblrStyles(s, k.groups[1]!.inner);
      if (typeof st === 'string') return st;
    } else return `tblr's ${k.name} key has no tabular form here`;
  }
  // the spec
  const specText = s.slice(t.tblr.colspec.from, t.tblr.colspec.to);
  const xs = t.columns.map((c, i) => ({ i, e: c.entry })).filter((x) => x.e.letter === 'X');
  const coOf = (c: number): number => columnInfo(t, c)!.share;
  if (xs.some((x) => coOf(x.i) <= 0)) return 'an X column of natural width (a negative coefficient) has no tabularx form';
  const shares = normaliseShares(xs.map((x) => coOf(x.i)));
  if (vb.size && t.spec.some((e) => e.kind === 'repeat')) return 'vertical rules by key with a *{n}{…} in the colspec';
  const col = (e: ColumnEntry, c: number): string | { why: string } => {
    const info = columnInfo(t, c)!;
    const opt = e.args.find((a) => s[a.span.from] === '[');
    const optKeys = opt ? readKeys(s, opt.inner) : [];
    for (const q of optKeys) {
      const ok = /^(?:[lcrjtmbhfp]|-?\d*\.?\d+)$/.test(q.name) && !q.value ? true : ['wd', 'halign', 'valign', 'co'].includes(q.name);
      if (!ok) return { why: `column ${c + 1}'s option ${s.slice(q.span.from, q.span.to)} has no tabular form here` };
    }
    if (e.pre.some((p) => s[p.span.from - 1] === ']') || /[<>]\[/.test(s.slice(e.span.from, e.core.from))) return { why: `column ${c + 1}'s >[…]{…} has no tabular form here` };
    const pre = preWithout(s, e, /(?!)/);
    const post = s.slice(e.core.to, e.span.to);
    const lead = (a: string | null): string => (a && a !== 'j' ? `>{${COMMAND[a as 'l' | 'c' | 'r']}\\arraybackslash}` : '');
    const v = info.valign === 'm' ? 'm' : info.valign === 'b' ? 'b' : 'p';
    if (info.valign === 'h' || info.valign === 'f') return { why: `column ${c + 1}'s ${info.valign} alignment has no tabular form` };
    switch (info.kind) {
      case 'simple':
        if (info.halign === 'j') return { why: `column ${c + 1}'s j has no tabular form` };
        return s.slice(e.span.from, e.span.to);
      case 'para':
        return `${pre}${e.letter === 't' ? 'p' : e.letter}${s.slice(e.core.from + 1, e.span.to)}`;
      case 'Q':
        if (info.width) return `${lead(info.halign)}${pre}${v}{${info.width}}${post}`;
        if (info.halign && /^[lcr]$/.test(info.halign) && (!info.valign || info.valign === 'm' || info.valign === 't')) return `${pre}${info.halign}${post}`;
        return { why: `column ${c + 1}'s ${s.slice(e.core.from, e.core.to)} has no tabular form` };
      case 'X': {
        const k = xs.findIndex((x) => x.i === c);
        const f = shares[k]!;
        const h = f !== 1 ? `\\hsize=${String(f)}\\hsize` : '';
        const rag = info.halign && info.halign !== 'j' ? `${COMMAND[info.halign as 'l' | 'c' | 'r']}\\arraybackslash` : '';
        return `${rag || h ? `>{${rag}${h}}` : ''}${pre}X${post}`;
      }
      default:
        return { why: `column ${c + 1}'s type ${e.letter} has no tabular form here` };
    }
  };
  let spec = walkSpec(s, t.spec, t.tblr.colspec.from, t.tblr.colspec.to, 0, col);
  if (typeof spec !== 'string') return spec.why;
  if (vb.size) {
    // a | at each boundary the keys name that has none
    const es = parseSpec(spec, 0, spec.length);
    const have = specBoundaryTexts(spec);
    let out = '';
    let pos2 = 0;
    let b = 1;
    for (const e of es) {
      if (e.kind === 'column') {
        out += spec.slice(pos2, e.span.from);
        if (vb.has(b) && !have[b - 1]!.includes('|')) out += '|';
        out += spec.slice(e.span.from, e.span.to);
        pos2 = e.span.to;
        b += e.columns;
      }
    }
    out += spec.slice(pos2);
    if (vb.has(nCols + 1) && !have[nCols]!.includes('|')) out += '|';
    spec = out;
  }
  const hasX = xs.length > 0;
  if (width && !hasX) return "tblr's width without X columns has no tabular form";
  const env = hasX ? 'tabularx' : 'tabular';
  if (/(?:^|[^\\])[<>]\{|(?:^|[^A-Za-z\\])[mb]\{/.test(spec) && !hasX) ctx.needs.push(need('array', 'array: the column spec'));
  // body: rules and row ends
  for (const r of t.rows) {
    for (const l of r.lead) {
      if (l.kind !== 'lead') continue;
      if (!TBLR_LEADS_OK.has(l.name)) return `\\${l.name} has no tabular form here`;
      if (BOOKTABS_LEADS.has(l.name)) ctx.needs.push(need('booktabs', 'booktabs: the rules'));
      for (const a of l.args) {
        if (l.range && a.span.from <= l.range.span.from && l.range.span.to <= a.span.to) continue;
        const trim = s.slice(a.inner.from, a.inner.to).trim();
        if (l.name === 'cmidrule' && s[a.span.from] === '[' && /^[lr]{1,2}$/.test(trim)) reps.push({ from: a.span.from, to: a.span.to, insert: `(${trim})` });
        else return `\\${l.name}${s.slice(a.span.from, a.span.to)}: its options have no tabular form here`;
      }
    }
  }
  // cells: \SetCell and cell keys
  const textStart = (c: Cell): number => (c.commands ? skipSpaces(s, c.commands.to, c.span.to, false) : c.content.from);
  for (const gr of flat.rows)
    for (const gc of gr.cells) {
      const c = gc.cell;
      if (!c.commands) continue;
      if (!c.setCell || c.setCell.span.from !== c.commands.from || c.setCell.span.to !== c.commands.to) return `the cell commands ${s.slice(c.commands.from, c.commands.to)} have no tabular form here`;
    }
  const spans = g.tblr?.spans ?? [];
  const spanAt = new Map(spans.map((sp) => [`${sp.row},${sp.col}`, sp] as const));
  const bounds = specBoundaryTexts(spec);
  const mcSpec = (col: number, n: number, a: string): string => `${col === 0 ? bounds[0] : ''}${a}${bounds[col + n] ?? ''}`;
  const colLetter = (col: number): string => {
    const i = columnInfo(t, col);
    return i?.halign && /^[lcr]$/.test(i.halign) ? i.halign : 'c';
  };
  let multirow = false;
  for (let ri = 0; ri < flat.rows.length; ri++) {
    for (const gc of flat.rows[ri]!.cells) {
      const c = gc.cell;
      const sp = spanAt.get(`${ri},${gc.col}`);
      const sc = c.setCell;
      if (!sp && !sc) continue;
      const stylesInner = sp && sp.source === 'key' ? sp.key!.groups[1]!.inner : sc ? sc.styles.inner : null;
      const st = tblrStyles(s, stylesInner);
      if (typeof st === 'string') return st;
      const r = sp ? sp.r : 1;
      const n = sp ? sp.c : 1;
      const a = st.halign ?? colLetter(gc.col);
      const ts = textStart(c);
      const headFrom = sc ? sc.span.from : ts;
      if (r === 1 && n === 1) {
        if (st.halign) {
          reps.push({ from: headFrom, to: ts, insert: `\\multicolumn{1}{${mcSpec(gc.col, 1, a)}}{` });
          reps.push({ from: c.content.to, to: c.content.to, insert: '}' });
        } else if (sc) reps.push({ from: sc.span.from, to: ts, insert: '' });
        continue;
      }
      // covered cells must be empty: tabularray ignores their text, a tabular would not
      for (let dr = 0; dr < r; dr++)
        for (let dc = 0; dc < n; dc++) {
          if (!dr && !dc) continue;
          const cov = flat.rows[ri + dr]?.cells.find((x) => x.col === gc.col + dc);
          if (!cov) return 'a span reaches past the table';
          if (s.slice(cov.cell.content.from, cov.cell.content.to).trim()) return `a cell a span covers holds text (row ${ri + dr + 1}, column ${gc.col + dc + 1}), which tabularray ignores`;
        }
      if (r > 1) multirow = true;
      const open = n > 1 ? `\\multicolumn{${n}}{${mcSpec(gc.col, n, a)}}{${r > 1 ? `\\multirow{${r}}{*}{` : ''}` : `\\multirow{${r}}{*}{`;
      const close = n > 1 && r > 1 ? '}}' : '}';
      reps.push({ from: headFrom, to: ts, insert: open });
      reps.push({ from: c.content.to, to: c.content.to, insert: close });
      for (let dr = 0; dr < r; dr++) {
        if (n === 1) break;
        const rowCells = flat.rows[ri + dr]!.cells;
        const first = rowCells.find((x) => x.col === gc.col)!;
        const last = rowCells.find((x) => x.col === gc.col + n - 1)!;
        const after = dr === 0 ? c.content.to : first.cell.content.to;
        if (dr > 0) reps.push({ from: first.cell.content.from, to: first.cell.content.to, insert: `\\multicolumn{${n}}{${mcSpec(gc.col, n, a)}}{}` });
        reps.push({ from: after, to: last.cell.content.to, insert: '' });
      }
    }
  }
  if (multirow) ctx.needs.push(need('multirow', 'multirow: the spans down'));
  // hlines by key
  for (const b of [...hb].sort((x, y) => x - y)) {
    if (b <= nRows) {
      const src = t.rows[g.rows[b - 1]!.source]!;
      if (src.lead.some((l) => l.kind === 'lead' && l.name === 'hline')) continue;
      const at = skipTrivia(s, src.span.from, src.span.to);
      reps.push({ from: at, to: at, insert: '\\hline ' });
    } else {
      const lastRow = t.rows[g.rows[nRows - 1]!.source]!;
      const tail = t.rows[t.rows.length - 1]!;
      if (tail !== lastRow && tail.lead.some((l) => l.kind === 'lead' && l.name === 'hline')) continue;
      if (lastRow.end) reps.push({ from: lastRow.end.span.to, to: lastRow.end.span.to, insert: ' \\hline' });
      else {
        const k = lastRow.cells[lastRow.cells.length - 1]!.content.to;
        reps.push({ from: k, to: k, insert: ' \\\\ \\hline' });
      }
    }
  }
  const specArg = t.args[t.specArg]!;
  reps.push({ from: 0, to: specArg.span.to, insert: beginText(env, hasX ? (width ?? '\\linewidth') : null, pos, spec) });
  reps.push({ from: t.end.from, to: t.end.to, insert: `\\end{${env}}` });
  if (hasX) ctx.needs.push(need('tabularx', 'tabularx: the X columns'));
  return { text: applyReplacements(s, reps) };
}

// ---------------------------------------------------------------- the table's text

/** A table's text converted to `to`, or why not. */
function convertText(text: string, to: TableEnv, ctx: Ctx, insertCaption?: { text: string; above: boolean }): StepR {
  const t = parseTable(text, ctx.o);
  const from = t.env;
  if (from === to) return { text };
  if (!CLASSIC.has(from) && from !== 'tblr') return `a ${from || 'table'} environment: not converted here`;
  if (from === 'array' && to !== 'tabular') return 'an array in math becomes a tabular first: convert it to tabular, then on';
  if (from === 'tblr') {
    const r = fromTblr(text, ctx);
    if (typeof r === 'string') return r;
    const mid = parseTable(r.text, ctx.o).env as TableEnv;
    return mid === to ? r : classic(r.text, to, ctx, insertCaption);
  }
  if (to === 'tblr') return toTblr(text, ctx);
  return classic(text, to, ctx, insertCaption);
}

/** The one replacement that turns `a` into `b` at `offset`, their common start and end left alone. */
function diffReplacement(a: string, b: string, offset: number): Replacement {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return { from: offset + p, to: offset + a.length - q, insert: b.slice(p, b.length - q) };
}

/** The whole `\caption…{…}` (with `[short]`) whose `{…}` is `arg`. */
function captionCommand(doc: string, arg: { from: number; to: number }, name: 'caption' | 'label'): { from: number; to: number } {
  const k = doc.lastIndexOf(`\\${name}`, arg.from);
  return { from: k < 0 ? arg.from : k, to: arg.to };
}

/** Text with each line that starts with `extra` dedented by it. */
const dedent = (text: string, extra: string): string => (extra ? text.split('\n').map((l) => (l.startsWith(extra) ? l.slice(extra.length) : l)).join('\n') : text);
const indentBy = (text: string, by: string): string => text.split('\n').map((l) => (l.trim() ? by + l : l)).join('\n');

/** The paper's float placement (`[htbp]` of its first table float) and the indentation of a float's content. */
function floatHabits(doc: string): { place: string; indent: string } {
  const m = /\\begin\{table\}(\[[^\]]*\])?[ \t]*\n([ \t]*)\S/.exec(doc);
  const head = m ? /^[ \t]*/.exec(doc.slice(lineStartOf(doc, m.index), m.index))![0] : '';
  const inner = m ? m[2]! : '  ';
  return { place: m?.[1] ?? '', indent: inner.startsWith(head) && inner.length > head.length ? inner.slice(head.length) : m ? '' : '  ' };
}

/**
 * Convert the table `f` of the buffer `doc` to environment `to`. The replacements are the buffer's:
 * the table's text, and the float round it when a longtable comes or goes (its caption and label
 * moving in or out). Packages the result needs are in `needs`; what changed beyond the environment
 * (widths estimated, a position dropped) is in `notes`.
 */
export function convertEnvironment(doc: string, f: FoundTable, to: TableEnv, o: ConvertOptions = {}): LayoutResult {
  if (f.kind !== 'environment' || !f.closed) return no('not a whole table environment');
  if (f.inDefinition) return no("the table is in a macro's definition");
  const text = doc.slice(f.from, f.to);
  const t = parseTable(text, o);
  const from = t.env;
  if (from === to) return done(doc, []);
  const m = o.metrics ?? metricsOf(doc);
  const spec = t.specArg !== null ? text.slice(t.args[t.specArg]!.inner.from, t.args[t.specArg]!.inner.to) : '';
  const ctx: Ctx = { o, m, unit: o.unit ?? recommendUnit(doc, { spec, env: to }).unit, inMath: mathAt(doc, f), needs: [], notes: [] };
  const pkg = PACKAGE[to];
  const base: Need[] = pkg ? [need(pkg[0], pkg[1])] : [];
  const fromLong = LONG.has(from);
  const toLong = LONG.has(to);
  // threeparttable measures its notes by the tabular, tabular* or tabularx it hooks
  if (f.containers.some((c) => c.name === 'threeparttable') && !NOTE_TABLES.has(to)) return no(`threeparttable sets its notes as wide as a tabular, tabular* or tabularx, not ${/^[aeiou]|^x/.test(to) ? 'an' : 'a'} ${to}`);
  // colortbl's \rowcolors is not tabularray's: its stripes would be lost
  if (to === 'tblr' && stripesOf(placeOf(doc, f, o))) return no("the table is striped by \\rowcolors, which tabularray does not read (its stripes are row{odd}/row{even} keys: stripe it again after)");
  // into a longtable: the float goes, its caption and label become the first row (or the last)
  if (!fromLong && toLong) {
    const inside = f.containers.find((c) => !LONG_HOSTS.has(c.name) && !FLOATS.has(c.name));
    if (inside) return no(`a longtable sets itself on the page: it cannot be inside ${inside.name.startsWith('\\') ? inside.name : `the ${inside.name} environment`}`);
    if (ctx.inMath) return no('a longtable cannot be in math');
    const fl = f.float;
    if (fl) {
      if (fl.env !== 'table') return no(`a longtable is its own float: it cannot be in a ${fl.env}${fl.env === 'table*' ? ' (a longtable is one column wide)' : ''}`);
      const c = innermost(f)!;
      if (c.name !== 'table') return no(`the table is inside a ${c.name} in its float`);
      if (fl.captions.length > 1) return no('the float has more than one caption');
      const p = envParts(doc, c);
      // what the float holds besides the table: \centering, the caption, the label
      const skip = [...fl.captions.map((x) => captionCommand(doc, x, 'caption')), ...fl.labels.map((x) => captionCommand(doc, x, 'label'))].filter((x) => x.from < f.from || x.from >= f.to);
      let rest = '';
      let k = p.headTo;
      for (const x of [...skip, { from: f.from, to: f.to }].sort((a, b) => a.from - b.from)) {
        if (x.from < k) continue;
        rest += doc.slice(k, x.from);
        k = x.to;
      }
      rest += doc.slice(k, p.endFrom);
      // settings for the table (\arraystretch, \tabcolsep, a size) go with it, in a group of their own
      const SETTING = /^(?:\\renewcommand\*?\s*\{?\s*\\arraystretch\s*\}?\s*\{[^{}]*\}|\\setlength\s*\{?\s*\\tabcolsep\s*\}?\s*\{[^{}]*\}|\\(?:tiny|scriptsize|footnotesize|small|normalsize|large)(?![A-Za-z@]))/;
      if (!onlyThese(rest, 0, rest.length, new RegExp(`${SETTING.source}|^\\\\centering(?![A-Za-z@])`))) return no('the float holds more than the table, its caption and its label (and settings for it)');
      const settings: string[] = [];
      for (let i = 0; i < rest.length; ) {
        i = skipTrivia(rest, i);
        const m = SETTING.exec(rest.slice(i)) ?? /^\\centering/.exec(rest.slice(i));
        if (!m) break;
        if (!m[0].startsWith('\\centering')) settings.push(m[0]);
        i += m[0].length;
      }
      const cap = fl.captions[0] ? captionCommand(doc, fl.captions[0], 'caption') : null;
      const capText = [cap ? doc.slice(cap.from, cap.to) : '', ...fl.labels.map((x) => captionCommand(doc, x, 'label')).filter((x) => !cap || x.from >= cap.to || x.from < cap.from).map((x) => doc.slice(x.from, x.to))].join('');
      const r = convertText(text, to, ctx, capText ? { text: capText, above: cap ? cap.from < f.from : true } : undefined);
      if (typeof r === 'string') return no(r);
      const ls = lineStartOf(doc, fl.from);
      const fi = indentOf(doc, fl.from);
      const ti = indentOf(doc, f.from);
      const table = dedent(doc.slice(lineStartOf(doc, f.from), f.from) + r.text, ti.startsWith(fi) ? ti.slice(fi.length) : '');
      const block = settings.length ? `${fi}\\begingroup\n${settings.map((x) => `${fi}${x}\n`).join('')}${table}\n${fi}\\endgroup` : table;
      if (settings.length) ctx.notes.push(`${settings.join(', ')}: in a group round the longtable, as they were in the float`);
      const placement = /^\\begin\{table\}\s*\[([^\]]*)\]/.exec(doc.slice(fl.from, fl.to))?.[1];
      if (placement) ctx.notes.push(`the float's placement [${placement}] goes: a longtable starts where it stands`);
      ctx.notes.push('the float goes: a longtable is its own float, its caption a row of it');
      return done(doc, [{ from: ls, to: fl.to, insert: block }], [...base, ...ctx.needs], ctx.notes, doc);
    }
    const r = convertText(text, to, ctx);
    if (typeof r === 'string') return no(r);
    return done(doc, [diffReplacement(text, r.text, f.from)], [...base, ...ctx.needs], ctx.notes, doc);
  }
  const r = convertText(text, to, ctx);
  if (typeof r === 'string') return no(r);
  // out of a longtable: a float round it with the caption, or a center without one
  if (fromLong && !toLong) {
    const h = floatHabits(doc);
    const ind = indentOf(doc, f.from);
    const posArg = t.posArg !== null ? text.slice(t.args[t.posArg]!.inner.from, t.args[t.posArg]!.inner.to).trim() : 'c';
    const align = posArg === 'l' ? '\\raggedright' : posArg === 'r' ? '\\raggedleft' : '\\centering';
    if (!startsLine(doc, f.from)) return no('the longtable does not start its line');
    const ls = lineStartOf(doc, f.from);
    const body = indentBy(r.text, h.indent).replace(/^\s+/, '');
    const inner = `${ind}${h.indent}`;
    let block: string;
    if (r.caption) {
      const cap = `${inner}${r.caption.text}\n`;
      block = `${ind}\\begin{table}${h.place}\n${inner}${align}\n${r.caption.above ? cap : ''}${inner}${body}\n${r.caption.above ? '' : cap}${ind}\\end{table}`;
      ctx.notes.push('the table goes into a table float with its caption: a tabular does not break across pages');
    } else {
      const env = posArg === 'l' ? 'flushleft' : posArg === 'r' ? 'flushright' : 'center';
      block = `${ind}\\begin{${env}}\n${inner}${body}\n${ind}\\end{${env}}`;
      ctx.notes.push(`the table goes into a ${env} environment, as a longtable is set: a tabular does not break across pages`);
    }
    return done(doc, [{ from: ls, to: f.to, insert: block }], [...base, ...ctx.needs], ctx.notes, doc);
  }
  return done(doc, [diffReplacement(text, r.text, f.from)], [...base, ...ctx.needs], ctx.notes, doc);
}

/** The environments a table may be converted to, each with the reason when it may not. */
export function conversions(doc: string, f: FoundTable, o: ConvertOptions = {}): Array<{ to: TableEnv; ok: boolean; why?: string }> {
  const from = f.kind === 'environment' ? parseTable(doc.slice(f.from, f.to), o).env : '';
  return TABLE_ENV_TARGETS.filter((e) => e !== from).map((to) => {
    const r = convertEnvironment(doc, f, to, o);
    return r.ok ? { to, ok: true } : { to, ok: false, why: r.why };
  });
}

