/**
 * Fitting a table to the line (docs/25 stage 7), three ways, offered in this order:
 *
 * 1. **tabularx** (recommended): `\begin{tabularx}{\linewidth}` with X for the columns of running
 *    text (`chooseXColumns`: the paragraph columns, else the widest column that is not numbers, by
 *    measured width when there is one), so the text wraps and the type stays the paper's; a longtable
 *    becomes an xltabular, a tblr gets X columns of its own.
 * 2. **`\resizebox{\linewidth}{!}{…}`** (discouraged): the whole table scaled, text and rules, to the
 *    line. Its type no longer matches the paper's (smaller for a wide table, larger for a narrow
 *    one, as `\resizebox` scales up too), its rules thin or thicken, and tables side by side get
 *    different sizes. Offered second, with that said.
 * 3. **adjustbox's `max width=\linewidth`**: scaled like `\resizebox`, but only when the table is
 *    wider than the line.
 *
 * And the reverse (`unfit`): X columns back to paragraph columns of their measured widths (or
 * estimated), a `tabular*` back to tabular, the box taken away.
 */
import { lastArgOpen, lineEndOf, lineStartOf, wrapperOf, envParts, indentOf, startsLine } from './layout-around.ts';
import type { ConvertOptions } from './convert-env.ts';
import { convertEnvironment } from './convert-env.ts';
import type { Replacement } from './edit.ts';
import type { Container, FoundTable } from './find.ts';
import { gridOf } from './grid.ts';
import type { LayoutResult } from './layout-util.ts';
import { done, need, no } from './layout-util.ts';
import { parseTable } from './parse.ts';
import { argAt } from './scan.ts';
import type { ColumnMeasure } from './widths.ts';
import { chooseXColumns, columnInfo, entryReplacement, paragraphWidths, preWithout } from './widths.ts';
import { metricsOf, formatLength, recommendUnit } from './units.ts';

export type FitMethod = 'tabularx' | 'resizebox' | 'adjustbox';

export interface FitChoice {
  method: FitMethod;
  /** What the window shows. */
  label: string;
  recommended: boolean;
  discouraged: boolean;
  why: string;
  /** Whether it applies to this table, and why not. */
  ok: boolean;
  refusal?: string;
}

export interface FitOptions extends ConvertOptions {
  /** The width to fit (`\linewidth` by default: right in a column, a list or a minipage as on the page). */
  width?: string;
}

const WHY: Record<FitMethod, string> = {
  tabularx: 'the text columns wrap to fill the line; the type stays the size of the paper’s',
  resizebox: '\\resizebox scales the whole table, text and rules, to the line: its type no longer matches the paper’s (smaller when the table is wide, larger when it is narrow), its rules thin or thicken, and tables side by side come out at different sizes. Prefer tabularx, or adjustbox’s max width, which only shrinks',
  adjustbox: 'scaled like \\resizebox, but only when the table is wider than the line; its type is still smaller than the paper’s when it is',
};
const LABEL: Record<FitMethod, string> = { tabularx: 'Wrap text columns (tabularx)', resizebox: 'Scale to the line (\\resizebox)', adjustbox: 'Shrink when too wide (adjustbox)' };

/** The box commands and environments that scale a table to a width. */
const BOXES: ReadonlySet<string> = new Set(['\\resizebox', '\\resizebox*', '\\adjustbox', 'adjustbox', '\\scalebox']);

/** How a table is fitted to the line now, or null. */
export function fittedBy(doc: string, f: FoundTable): { method: FitMethod | 'tabular*' | 'tabulary'; box?: Container } | null {
  const box = wrapperOf(doc, f, BOXES);
  if (box) {
    if (box.name === 'adjustbox' || box.name === '\\adjustbox') return { method: 'adjustbox', box };
    if (box.name.startsWith('\\resizebox')) return { method: 'resizebox', box };
  }
  if (f.kind !== 'environment') return null;
  const t = parseTable(doc.slice(f.from, f.to));
  if (t.env === 'tabularx' || t.env === 'xltabular') return { method: 'tabularx' };
  if (t.env === 'tabular*') return { method: 'tabular*' };
  if (t.env === 'tabulary') return { method: 'tabulary' };
  if (t.tblr && t.columns.some((c) => c.entry.letter === 'X')) return { method: 'tabularx' };
  return null;
}

/** The ways to fit the table, in the order offered, each with why and whether it applies. */
export function fitChoices(doc: string, f: FoundTable, o: FitOptions = {}): FitChoice[] {
  return (['tabularx', 'resizebox', 'adjustbox'] as const).map((method) => {
    const r = fitToLine(doc, f, method, o);
    return { method, label: LABEL[method], recommended: method === 'tabularx', discouraged: method === 'resizebox', why: WHY[method], ok: r.ok, ...(r.ok ? {} : { refusal: r.why }) };
  });
}

/** A tblr's chosen columns made X (`X[l]`…), keeping their `>{…}`; X columns are `\linewidth` wide together by default. */
function tblrFit(doc: string, f: FoundTable, o: FitOptions): LayoutResult {
  const text = doc.slice(f.from, f.to);
  const t = parseTable(text, o);
  const g = gridOf(t, o);
  if (!t.tblr?.colspec) return no('the tblr table has no colspec');
  if (t.columns.some((c) => c.entry.letter === 'X')) return done(doc, []);
  const cols = o.xColumns ?? chooseXColumns(g, o.measures, o.metrics ?? metricsOf(doc));
  if (!cols.length) return no('no column of text to take the width of the line');
  const reps: Replacement[] = [];
  for (const c of cols) {
    const info = columnInfo(t, c);
    if (!info || info.kind === 'other') return no(`column ${c + 1} cannot share the width of the line`);
    const e = t.columns[c]!.entry;
    const a = info.halign && info.halign !== 'j' ? `[${info.halign}]` : '';
    const r = entryReplacement(t, c, `${preWithout(t.text, e, /(?!)/)}X${a}${t.text.slice(e.core.to, e.span.to)}`);
    if (typeof r === 'string') return no(r);
    reps.push({ from: r.from + f.from, to: r.to + f.from, insert: r.insert });
  }
  return done(doc, reps, [], o.width && o.width !== '\\linewidth' ? ['tblr X columns fill \\linewidth; set its width key for another width'] : [], doc);
}

/**
 * Fit the table to the line by `method`. The replacements are the buffer's. A table already fitted
 * another way is refused (take that away first); fitted the same way, nothing changes.
 */
export function fitToLine(doc: string, f: FoundTable, method: FitMethod, o: FitOptions = {}): LayoutResult {
  if (f.kind !== 'environment' || !f.closed) return no('not a whole table environment');
  const width = o.width ?? '\\linewidth';
  const now = fittedBy(doc, f);
  if (now && now.method === method) return done(doc, []);
  if (now && now.method !== 'tabular*' && now.method !== 'tabulary') return no(`the table is fitted already (${now.method}): take that away first`);
  const t = parseTable(doc.slice(f.from, f.to), o);
  const long = t.env === 'longtable' || t.env === 'xltabular';
  if (method === 'tabularx') {
    if (t.tblr) return tblrFit(doc, f, o);
    if (t.env === 'array') return no('an array in math: fit it by hand');
    return convertEnvironment(doc, f, long ? 'xltabular' : 'tabularx', { ...o, width });
  }
  if (long) return no(`a ${t.env} breaks across pages: it cannot be put in a box to scale it`);
  if (t.env === 'array') return no('an array is math: a box would set it as text');
  if (now) return no(`a ${now.method} fills the line already: make it a tabular first`);
  const ind = indentOf(doc, f.from);
  const line = startsLine(doc, f.from);
  const ls = lineStartOf(doc, f.from);
  if (method === 'resizebox') {
    const open = `\\resizebox{${width}}{!}{%`;
    const reps: Replacement[] = line
      ? [{ from: ls, to: ls, insert: `${ind}${open}\n` }, { from: f.to, to: f.to, insert: `%\n${ind}}` }]
      : [{ from: f.from, to: f.from, insert: `\\resizebox{${width}}{!}{` }, { from: f.to, to: f.to, insert: '}' }];
    return done(doc, reps, [need('graphicx', 'graphicx: \\resizebox')], [WHY.resizebox], doc);
  }
  const reps: Replacement[] = line
    ? [{ from: ls, to: ls, insert: `${ind}\\begin{adjustbox}{max width=${width}}\n` }, { from: f.to, to: f.to, insert: `\n${ind}\\end{adjustbox}` }]
    : [{ from: f.from, to: f.from, insert: `\\begin{adjustbox}{max width=${width}}` }, { from: f.to, to: f.to, insert: '\\end{adjustbox}' }];
  return done(doc, reps, [need('adjustbox', 'adjustbox: max width')], [WHY.adjustbox], doc);
}

/** The replacements that take a box away round the table, with the lines they stood on when nothing else is there. */
function unbox(doc: string, f: FoundTable, box: Container): Replacement[] {
  if (box.name.startsWith('\\')) {
    const open = lastArgOpen(doc, box);
    let headTo = open + 1;
    if (doc[headTo] === '%') headTo++;
    if (doc[headTo] === '\n' && startsLine(doc, box.from)) headTo++;
    const headFrom = startsLine(doc, box.from) && doc[headTo - 1] === '\n' ? lineStartOf(doc, box.from) : box.from;
    return [{ from: headFrom, to: headTo, insert: '' }, { from: f.to, to: box.to, insert: '' }];
  }
  const p = envParts(doc, box);
  const begin = startsLine(doc, box.from) && /^\s*\n/.test(doc.slice(p.headTo, lineEndOf(doc, p.headTo) + 1)) ? { from: lineStartOf(doc, box.from), to: lineEndOf(doc, p.headTo) + 1 } : { from: box.from, to: p.headTo };
  const endLine = /^[ \t]*\n\s*$/.test(doc.slice(f.to, p.endFrom));
  const end = endLine ? { from: f.to, to: box.to } : { from: p.endFrom, to: box.to };
  return [{ ...begin, insert: '' }, { ...end, insert: '' }];
}

/**
 * Take the fit away: a box round the table goes; tabularx (xltabular) becomes tabular (longtable),
 * its X columns paragraph columns of their measured widths (or estimated: the notes say); a
 * `tabular*` and a tabulary become tabular; a tblr's X columns get fixed widths (`Q[…,wd=…]`).
 */
export function unfit(doc: string, f: FoundTable, o: { measures?: readonly ColumnMeasure[] } & ConvertOptions = {}): LayoutResult {
  const now = fittedBy(doc, f);
  if (!now) return no('the table is not fitted to the line');
  if (now.box) return done(doc, unbox(doc, f, now.box), [], [], doc);
  const t = parseTable(doc.slice(f.from, f.to), o);
  if (t.tblr) {
    const g = gridOf(t, o);
    const m = o.metrics ?? metricsOf(doc);
    const xs = t.columns.map((c, i) => ({ c, i })).filter((x) => x.c.entry.letter === 'X').map((x) => x.i);
    const shares = new Map(xs.map((c) => [c, columnInfo(t, c)!.share] as const));
    const widths = paragraphWidths(g, xs, { ...(o.measures ? { measures: o.measures } : {}), metrics: m, shares });
    const unit = o.unit ?? recommendUnit(doc).unit;
    const reps: Replacement[] = [];
    for (const c of xs) {
      const info = columnInfo(t, c)!;
      const e = t.columns[c]!.entry;
      const r = entryReplacement(t, c, `${preWithout(t.text, e, /(?!)/)}Q[${info.halign ?? 'j'},t,wd=${formatLength(widths.get(c)!, unit, m)}]${t.text.slice(e.core.to, e.span.to)}`);
      if (typeof r === 'string') return no(r);
      reps.push({ from: r.from + f.from, to: r.to + f.from, insert: r.insert });
    }
    return done(doc, reps, [], [xs.every((c) => o.measures?.some((x) => x.col === c)) ? 'the X columns take their measured widths' : "the X columns' widths are estimated (measured widths come from SyncTeX)"], doc);
  }
  return convertEnvironment(doc, f, t.env === 'xltabular' ? 'longtable' : 'tabular', o);
}

/** The arguments of a box command after its name (for readers of `fittedBy`'s box). */
export function boxArgs(doc: string, box: Container): string[] {
  const out: string[] = [];
  let k = box.from + box.name.length;
  for (;;) {
    while (doc[k] === ' ') k++;
    if (doc[k] !== '{' && doc[k] !== '[') break;
    const a = argAt(doc, k);
    if (!a || a.span.to > box.to) break;
    out.push(doc.slice(a.inner.from, a.inner.to));
    k = a.span.to;
  }
  return out;
}
