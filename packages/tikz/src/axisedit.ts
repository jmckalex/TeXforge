/**
 * Edits of pgfplots axes (docs/26-pgfplots.md §4): pure, from the axis read (pgfplots.ts), the
 * run's map (axis.ts) and an intent to replacements of spans of the picture's text, as docs/22's
 * edit functions are. A key is written where the author wrote it, else into the axis's (or the
 * plot's) own option list; numbers are written as short as a step under 0.3 pt on the page allows;
 * a value that would not change keeps its text; an intent the text cannot say gives null.
 */
import type { Pt } from './capture.ts';
import type { AxisCapture, AxisMatch, DataPoint, PlotMatch } from './axis.ts';
import { canvasToData, dataPoints, ptPerUnit, valueAt } from './axis.ts';
import type { Replacement } from './edit.ts';
import { decimalsFor } from './geometry.ts';
import type { Option, Options, Span } from './parse.ts';
import type { AxisPart, AxisText, InlineTable, PlotText } from './pgfplots.ts';
import { colSepText, findOption, forgotten, group, legendOf, legendPlots, optionText } from './pgfplots.ts';
import { COLOURS, DASHES, isColour, WIDTHS } from './style.ts';

// --- helpers: like edit.ts's and 8a's texts.ts's (copied here so that those stay as they are) ---

const changed = (text: string, reps: Replacement[]): Replacement[] => reps.filter((r) => text.slice(r.from, r.to) !== r.insert);

/** The blanks a line starts with, for the line at `offset`. */
export function indentAt(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))![0];
}

/** A value as an option's value: in braces when a comma, `=`, a bracket or blanks at either end would break the list. */
export function optionValue(v: string): string {
  if (v === '' || /[,=\][]/.test(v) || /^\s|\s$/.test(v)) return `{${v}}`;
  return v;
}

/** A new value for an existing option: braces kept when the author had them. */
function valueFor(text: string, o: Option, v: string): string {
  const old = o.value ? text.slice(o.value.from, o.value.to) : '';
  if (old.startsWith('{') && group(old, 0) === old.length) return `{${v}}`;
  return optionValue(v);
}

/**
 * Set a key in an option list (`list`, or a new one at `at`): its value replaced where it is
 * (`true`: the key alone), added at the list's end, or (null) removed with its comma.
 */
export function setKey(text: string, list: Options | null | undefined, at: number, key: string, value: string | true | null): Replacement[] {
  const found = findOption(list, key);
  const entry = value === true ? key : `${key}=${value === null ? '' : optionValue(value)}`;
  if (found) {
    if (value === null) return removeEntry(list!, found);
    if (value === true) return changed(text, [{ from: found.span.from, to: found.span.to, insert: key }]);
    if (found.value) return changed(text, [{ from: found.value.from, to: found.value.to, insert: valueFor(text, found, value) }]);
    return [{ from: found.keySpan.to, to: found.keySpan.to, insert: `=${optionValue(value)}` }];
  }
  if (value === null) return [];
  if (!list) return [{ from: at, to: at, insert: `[${entry}]` }];
  return addEntry(text, list, entry);
}

/** An entry added at a list's end, with the separator the list uses (a new line when its entries are one per line). */
function addEntry(text: string, list: Options, entry: string): Replacement[] {
  const last = list.list[list.list.length - 1];
  if (!last) return [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry }];
  const inner = text.slice(list.span.from, list.span.to);
  if (list.list.length > 1 && /,[ \t]*(%[^\n]*)?\n/.test(inner)) {
    // one per line: the new one on its own line, at the last one's indentation
    return [{ from: last.span.to, to: last.span.to, insert: `,\n${indentAt(text, last.span.from)}${entry}` }];
  }
  const sep = /,\s/.test(inner) || list.list.length === 1 ? ', ' : ',';
  return [{ from: last.span.to, to: last.span.to, insert: `${sep}${entry}` }];
}

/** An entry removed with its comma; the brackets too when it was the only one. */
function removeEntry(list: Options, op: Option): Replacement[] {
  const i = list.list.indexOf(op);
  const next = list.list[i + 1];
  const prev = list.list[i - 1];
  if (next) return [{ from: op.span.from, to: next.span.from, insert: '' }];
  if (prev) return [{ from: prev.span.to, to: op.span.to, insert: '' }];
  return [{ from: list.span.from, to: list.span.to, insert: '' }];
}

// --- numbers ---

/** A number with `d` decimals, without trailing zeros. */
function fixed(v: number, d: number): string {
  const s = v.toFixed(d).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

/**
 * A data value as text, as short as a step under 0.3 pt on the page allows: `per` pt per unit at
 * the value. A log axis's scale depends on the value, so its digits are significant ones. Null
 * when the value is within half a step of `old` (the text stays).
 */
export function dataText(v: number, per: number, log: boolean, old?: number | null): string | null {
  if (!Number.isFinite(v)) return null;
  let step: number;
  let s: string;
  if (log && v !== 0) {
    const e = Math.floor(Math.log10(Math.abs(v)));
    let sig = 1;
    while (sig < 15 && Math.pow(10, e - sig + 1) * per > 0.3) sig++;
    step = Math.pow(10, e - sig + 1);
    const d = Math.max(0, sig - 1 - e);
    s = d <= 6 ? fixed(v, d) : Number(v.toPrecision(sig)).toString();
  } else {
    const d = decimalsFor(per);
    step = Math.pow(10, -d);
    s = fixed(v, d);
  }
  if (old !== undefined && old !== null && Number.isFinite(old) && Math.abs(v - old) <= step / 2 + 1e-12) return null;
  return s;
}

/** The text for a value of an axis's data, by the run's scale (without one: up to 4 decimals). */
function valueText(cap: AxisCapture | null, axis: 0 | 1 | 2, v: number, old?: number | null): string | null {
  if (!cap) return dataText(v, 3000, false, old);
  return dataText(v, ptPerUnit(cap, axis, v), cap.scales[axis]!.mode === 'log', old);
}

// --- axis options ---

const AXES = ['x', 'y', 'z'] as const;

/** Where an axis's own keys go: the environment's options (a groupplot's panel: its `\nextgroupplot`'s). */
const own = (axis: AxisText): { list: Options | null; at: number } => ({ list: axis.options, at: axis.optionsAt });

/** Set one of the axis's keys (`true`: the key alone; null: removed). */
export function setAxisOption(text: string, axis: AxisText, key: string, value: string | true | null): Replacement[] {
  const { list, at } = own(axis);
  return setKey(text, list, at, key, value);
}

/** An axis key as written: its own options, then a groupplot's shared ones. */
export function axisOption(text: string, axis: AxisText, key: string): string | null {
  return optionText(text, axis.options, key) ?? optionText(text, axis.shared, key);
}

/** The limit as written (`xmin=…`), or null when pgfplots computes it. */
export function limitWritten(text: string, axis: AxisText, a: 0 | 1 | 2, end: 'min' | 'max'): number | null {
  const v = axisOption(text, axis, `${AXES[a]}${end}`);
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Set a limit (null: pgfplots computes it again). Written as short as the axis's scale allows. */
export function setLimit(text: string, m: Pick<AxisMatch, 'text' | 'cap'>, a: 0 | 1 | 2, end: 'min' | 'max', value: number | null): Replacement[] {
  const key = `${AXES[a]}${end}`;
  if (value === null) return setAxisOption(text, m.text, key, null);
  const old = limitWritten(text, m.text, a, end);
  const t = valueText(m.cap, a, value, findOption(m.text.options, key) ? old : undefined);
  if (t === null) return [];
  return setAxisOption(text, m.text, key, t);
}

/** A limit's edge dragged to a canvas point: the value under the point becomes the limit (the plot is zoomed to it). */
export function dragLimit(text: string, m: Pick<AxisMatch, 'text' | 'cap'>, a: 0 | 1, end: 'min' | 'max', canvas: Pt): Replacement[] | null {
  if (!m.cap) return null;
  const v = valueAt(m.cap, a, canvas);
  if (v === null || !Number.isFinite(v)) return null;
  if (m.cap.scales[a]!.mode === 'log' && v <= 0) return null;
  // the other limit stays where it is: a drag past it is refused
  const other = m.cap.scales[a]!;
  const otherEnd = end === 'min' ? other.max : other.min;
  if (otherEnd !== null) {
    const t = other.mode === 'log' ? Math.log(v) / Math.log(other.basis) : v;
    if (end === 'min' ? t >= otherEnd : t <= otherEnd) return null;
  }
  return setLimit(text, m, a, end, v);
}

export type LabelKey = 'xlabel' | 'ylabel' | 'zlabel' | 'title';

/** Set an axis label or the title (null or '': removed). */
export function setLabel(text: string, axis: AxisText, key: LabelKey, value: string | null): Replacement[] {
  return setAxisOption(text, axis, key, value === null || value === '' ? null : value);
}

export const LEGEND_POSITIONS: readonly string[] = ['north east', 'north west', 'south east', 'south west', 'outer north east'];

/** Set where the legend goes (`legend pos`); null when a `legend style` places it (`at=`), which the key would not move. */
export function setLegendPos(text: string, axis: AxisText, pos: string | null): Replacement[] | null {
  const style = axisOption(text, axis, 'legend style');
  if (style !== null && /(^|[,\s{])at\s*=/.test(style)) return null;
  return setAxisOption(text, axis, 'legend pos', pos);
}

export type GridValue = 'major' | 'minor' | 'both' | 'none';

/** Set the grid. `none` removes the key, unless other keys (`xmajorgrids`, …) draw one. */
export function setGrid(text: string, axis: AxisText, value: GridValue): Replacement[] {
  if (value !== 'none') return setAxisOption(text, axis, 'grid', value);
  const others = ['xmajorgrids', 'ymajorgrids', 'zmajorgrids', 'xminorgrids', 'yminorgrids', 'zminorgrids'].some((k) => findOption(axis.options, k));
  return setAxisOption(text, axis, 'grid', others ? 'none' : null);
}

/** The scale an environment gives an axis: semilogxaxis's x is log, and so on. */
export function envMode(env: string, a: 0 | 1 | 2): 'log' | 'linear' {
  if (env === 'loglogaxis') return a < 2 ? 'log' : 'linear';
  if (env === 'semilogxaxis') return a === 0 ? 'log' : 'linear';
  if (env === 'semilogyaxis') return a === 1 ? 'log' : 'linear';
  return 'linear';
}

/** Set an axis to log or linear (`xmode=`); the key goes when the environment says the same. The environment is never renamed. */
export function setMode(text: string, axis: AxisText, a: 0 | 1 | 2, mode: 'log' | 'linear'): Replacement[] {
  const key = `${AXES[a]}mode`;
  const same = envMode(axis.env, a) === mode;
  if (same) return findOption(axis.options, key) ? setAxisOption(text, axis, key, null) : [];
  return setAxisOption(text, axis, key, mode === 'log' ? 'log' : 'linear');
}

/** Ticks every `d` (`xtick distance`), or (null) as pgfplots chooses. Removes an explicit `xtick` list. */
export function setTickDistance(text: string, axis: AxisText, a: 0 | 1 | 2, d: number | null): Replacement[] {
  const key = `${AXES[a]}tick distance`;
  const reps = setAxisOption(text, axis, key, d === null ? null : String(Number(d.toPrecision(6))));
  const list = findOption(axis.options, `${AXES[a]}tick`);
  if (d !== null && list) reps.push(...removeEntry(axis.options!, list));
  return mergeRemovals(reps);
}

/** Ticks at these values (`xtick={…}`), or (null) as pgfplots chooses. */
export function setTicks(text: string, axis: AxisText, a: 0 | 1 | 2, values: readonly number[] | null): Replacement[] {
  const key = `${AXES[a]}tick`;
  return setAxisOption(text, axis, key, values === null ? null : values.map((v) => String(Number(v.toPrecision(6)))).join(','));
}

/** Two removals of neighbouring entries can touch: one replacement for both. */
function mergeRemovals(reps: Replacement[]): Replacement[] {
  const sorted = [...reps].sort((a, b) => a.from - b.from);
  const out: Replacement[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from < last.to) {
      last.to = Math.max(last.to, r.to);
      last.insert += r.insert;
    } else out.push({ ...r });
  }
  return out;
}

/** Stack an axis's bars (`ybar` ↔ `ybar stacked`, the same for xbar), or `stack plots=y` ↔ off. */
export function setStacked(text: string, axis: AxisText, on: boolean): Replacement[] | null {
  const list = axis.options;
  if (!list) return null;
  for (const o of list.list) {
    if (o.value) continue;
    if (on && (o.key === 'ybar' || o.key === 'xbar')) return [{ from: o.keySpan.from, to: o.keySpan.to, insert: `${o.key} stacked` }];
    if (!on && (o.key === 'ybar stacked' || o.key === 'xbar stacked')) return [{ from: o.keySpan.from, to: o.keySpan.to, insert: o.key.replace(' stacked', '') }];
  }
  const sp = findOption(list, 'stack plots');
  if (sp) return on ? setKey(text, list, axis.optionsAt, 'stack plots', 'y') : removeEntry(list, sp);
  // ybar=… with a value (ybar=2pt): stacked takes no value
  return null;
}

// --- plot style ---

export type PlotField = 'color' | 'mark' | 'line' | 'width' | 'smooth' | 'onlyMarks' | 'barWidth' | 'fill';

export const MARKS: readonly string[] = ['*', 'o', 'x', '+', '-', '|', 'square', 'square*', 'triangle', 'triangle*', 'diamond', 'diamond*', 'pentagon', 'pentagon*', 'star', 'asterisk', 'otimes', 'oplus', 'none'];

/** Whether a key alone is a colour: xcolor's names (and dvipsnames, capitalised), or a mix with `!`. */
function colourKey(k: string): boolean {
  if (!isColour(k)) return false;
  const base = k.split('!')[0]!;
  return k.includes('!') || COLOURS.includes(base) || BASE_COLOURS.has(base) || /^[A-Z][a-z]+(?:[A-Z][a-z]*)*$/.test(base);
}

const BASE_COLOURS = new Set(['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'black', 'gray', 'white', 'darkgray', 'lightgray', 'brown', 'lime', 'olive', 'orange', 'pink', 'purple', 'teal', 'violet']);

/** The option of a plot that says a field, as written. */
function fieldOption(list: Options | null | undefined, field: PlotField): Option | undefined {
  if (!list) return undefined;
  const match = (o: Option): boolean => {
    switch (field) {
      case 'color':
        return (!o.value && colourKey(o.key)) || o.key === 'color' || o.key === 'draw';
      case 'mark':
        return o.key === 'mark' || o.key === 'no marks' || o.key === 'no markers';
      case 'line':
        return !o.value && DASHES.includes(o.key);
      case 'width':
        return (!o.value && WIDTHS.includes(o.key)) || o.key === 'line width';
      case 'smooth':
        return !o.value && (o.key === 'smooth' || o.key === 'sharp plot');
      case 'onlyMarks':
        return !o.value && o.key === 'only marks';
      case 'barWidth':
        return o.key === 'bar width';
      case 'fill':
        return o.key === 'fill';
    }
  };
  for (let i = list.list.length - 1; i >= 0; i--) if (match(list.list[i]!)) return list.list[i];
  return undefined;
}

/** A plot's style as written in its own options: each field's text (null: from the cycle list or the axis). */
export function plotStyleOf(text: string, plot: PlotText): Record<PlotField, string | null> {
  const out = {} as Record<PlotField, string | null>;
  for (const f of ['color', 'mark', 'line', 'width', 'smooth', 'onlyMarks', 'barWidth', 'fill'] as PlotField[]) {
    const o = fieldOption(plot.options, f);
    out[f] = !o ? null : o.key === 'no marks' || o.key === 'no markers' ? 'none' : o.value ? text.slice(o.value.from, o.value.to) : o.key;
  }
  return out;
}

/**
 * Add an entry to a plot's options. A plot without options draws in the cycle list's style:
 * `\addplot+[…]` keeps that style and adds to it (pgfplots: `[…]` alone would replace it).
 */
function addPlotEntry(text: string, plot: PlotText, entry: string): Replacement[] {
  if (plot.options) return addEntry(text, plot.options, entry);
  if (plot.plus) return [{ from: plot.optionsAt, to: plot.optionsAt, insert: `[${entry}]` }];
  return [{ from: plot.optionsAt, to: plot.optionsAt, insert: `+[${entry}]` }];
}

/** Remove an entry from a plot's options (`\addplot+[x]` keeps its `+`: `\addplot+`). */
function removePlotEntry(plot: PlotText, o: Option): Replacement[] {
  return removeEntry(plot.options!, o);
}

/**
 * Set a field of a plot's style: written where the plot's options say it, else added to them.
 * Values: color a colour; mark one of MARKS; line one of DASHES; width one of WIDTHS or a length;
 * smooth and onlyMarks true or false; barWidth a length (written in the axis when the axis says it);
 * null removes what the plot says (the cycle list's or the axis's comes back).
 */
export function setPlotStyle(text: string, axis: AxisText, plot: PlotText, field: PlotField, value: string | boolean | null): Replacement[] | null {
  const found = fieldOption(plot.options, field);
  if (field === 'barWidth') {
    const inAxis = findOption(axis.options, 'bar width');
    if (!found && (inAxis || value !== null)) return setAxisOption(text, axis, 'bar width', value === null || value === false ? null : String(value));
    if (!found) return [];
    return value === null || value === false ? removePlotEntry(plot, found) : setKey(text, plot.options, plot.optionsAt, 'bar width', String(value));
  }
  if (value === null || value === false) {
    if (field === 'smooth' && value === false && !found) {
      // smooth from the axis or a style: sharp plot undoes it for this plot
      const axisSmooth = findOption(axis.options, 'smooth') ?? findOption(axis.shared, 'smooth');
      return axisSmooth ? addPlotEntry(text, plot, 'sharp plot') : [];
    }
    if (!found) return [];
    if (field === 'smooth' && found.key === 'sharp plot') return [];
    return removePlotEntry(plot, found);
  }
  const v = String(value);
  switch (field) {
    case 'color':
      if (!isColour(v)) return null;
      if (found?.value) return changed(text, [{ from: found.value.from, to: found.value.to, insert: v }]);
      if (found) return changed(text, [{ from: found.span.from, to: found.span.to, insert: v }]);
      return addPlotEntry(text, plot, v);
    case 'mark':
      if (!MARKS.includes(v)) return null;
      if (found?.value) return changed(text, [{ from: found.value.from, to: found.value.to, insert: v }]);
      if (found) return [{ from: found.span.from, to: found.span.to, insert: `mark=${v}` }];
      return addPlotEntry(text, plot, `mark=${v}`);
    case 'line':
      if (!DASHES.includes(v)) return null;
      if (found) return changed(text, [{ from: found.span.from, to: found.span.to, insert: v }]);
      return addPlotEntry(text, plot, v);
    case 'width': {
      const bare = WIDTHS.includes(v);
      if (!bare && !/^\d*\.?\d+\s*(pt|mm|cm|bp)$/.test(v)) return null;
      const entry = bare ? v : `line width=${v}`;
      if (found) return changed(text, [{ from: found.span.from, to: found.span.to, insert: entry }]);
      return addPlotEntry(text, plot, entry);
    }
    case 'smooth':
      if (found?.key === 'smooth') return [];
      if (found) return [{ from: found.span.from, to: found.span.to, insert: 'smooth' }];
      return addPlotEntry(text, plot, 'smooth');
    case 'onlyMarks':
      return found ? [] : addPlotEntry(text, plot, 'only marks');
    case 'fill':
      if (!isColour(v)) return null;
      if (found?.value) return changed(text, [{ from: found.value.from, to: found.value.to, insert: v }]);
      return addPlotEntry(text, plot, `fill=${v}`);
  }
  return null;
}

/** Set any key of a plot's options (`true`: the key alone; null: removed), with the cycle list kept (`\addplot+`). */
export function setPlotOption(text: string, plot: PlotText, key: string, value: string | true | null): Replacement[] {
  const found = findOption(plot.options, key);
  if (found || value === null) return setKey(text, plot.options, plot.optionsAt, key, value);
  return addPlotEntry(text, plot, value === true ? key : `${key}=${optionValue(value)}`);
}

// --- data points ---

/** The data as text for each axis (null: the number stays), by the run's scale. */
function pointTexts(cap: AxisCapture | null, p: DataPoint | null, values: ReadonlyArray<number | null>): Array<string | null> {
  return values.map((v, i) => (v === null ? null : valueText(cap, i as 0 | 1 | 2, v, p?.nums[i]?.value)));
}

/**
 * Set a data point's values (x, y[, z]; null: that one stays), in its own place: the numbers of
 * `(x,y)` or the table's cells. Null when the point is not written as numbers there.
 */
export function setPoint(text: string, plot: PlotText, index: number, values: ReadonlyArray<number | null>, cap: AxisCapture | null = null): Replacement[] | null {
  const { points, unread } = dataPoints(text, plot);
  const p = points[index];
  if (!p || unread) return null;
  const texts = pointTexts(cap, p, values);
  const reps: Replacement[] = [];
  const table = plot.source.kind === 'table' ? plot.source.inline : null;
  for (let i = 0; i < values.length; i++) {
    if (values[i] === null) continue;
    const n = p.nums[i];
    if (!n || n.value === null) return null;
    if (texts[i] === null) continue;
    reps.push(table && table.colSep === 'space' ? alignedCell(text, table.rows[index]!, n.span, texts[i]!) : { from: n.span.from, to: n.span.to, insert: texts[i]! });
  }
  return changed(text, reps);
}

/** A space-separated table's cell replaced, the next column kept where it was when the blanks after the cell allow. */
function alignedCell(text: string, row: InlineTable['rows'][number], span: Span, value: string): Replacement {
  const k = row.cells.findIndex((c) => c.span.from === span.from);
  const next = row.cells[k + 1];
  if (k < 0 || !next) return { from: span.from, to: span.to, insert: value };
  const gap = text.slice(span.to, next.span.from);
  if (!/^ +$/.test(gap)) return { from: span.from, to: span.to, insert: value };
  const keep = Math.max(1, gap.length - (value.length - (span.to - span.from)));
  return { from: span.from, to: next.span.from, insert: value + ' '.repeat(keep) };
}

/**
 * A data point dragged to a canvas point: the data drawn there (the inverse of the run's map),
 * only along the plot's drag axes (a bar: its length). Null when the plot's points may not be dragged.
 */
export function movePoint(text: string, m: AxisMatch, pm: PlotMatch, index: number, canvas: Pt): Replacement[] | null {
  if (!m.cap || pm.drag === 'none') return null;
  const d = canvasToData(m.cap, canvas);
  if (!d || !d.every(Number.isFinite)) return null;
  for (let a = 0; a < 2; a++) if (m.cap.scales[a]!.mode === 'log' && d[a]! <= 0) return null;
  const values: Array<number | null> = [pm.drag === 'y' ? null : d[0], pm.drag === 'x' ? null : d[1]];
  return setPoint(text, pm.plot, index, values, m.cap);
}

/** Replace one cell of an inline table (the data table view): its text as given. */
export function setTableCell(text: string, plot: PlotText, row: number, col: number, value: string): Replacement[] | null {
  const t = plot.source.kind === 'table' ? plot.source.inline : null;
  const c = t?.rows[row]?.cells[col];
  if (!t || !c || (t.colSep === 'space' && /[\s%#]/.test(value))) return null;
  if (value === '') return null;
  const sep = colSepText(t.colSep);
  if (t.colSep !== 'space' && value.includes(sep)) return null;
  return changed(text, [{ from: c.span.from, to: c.span.to, insert: value }]);
}

/** A row's text like `like`'s with its cells' texts replaced, the columns kept aligned where blanks allow. */
function rowLike(text: string, t: InlineTable, like: InlineTable['rows'][number], cells: readonly string[]): string {
  let out = '';
  let at = like.span.from;
  let debt = 0;
  like.cells.forEach((c, i) => {
    let gap = text.slice(at, c.span.from);
    if (t.colSep === 'space' && debt !== 0 && i > 0) {
      // keep the next column where it was: take the difference from the blanks before it
      const keep = Math.max(1, gap.length - debt);
      gap = /^[ ]+$/.test(gap) ? ' '.repeat(keep) : gap;
    }
    const v = cells[i] ?? c.text;
    debt = v.length - c.text.length;
    out += gap + v;
    at = c.span.to;
  });
  return out;
}

/**
 * Insert a data point before point `at` (at = the count: after the last), written as its
 * neighbour is (a table row: other columns `nan`; coordinates: the same blanks between points).
 */
export function insertPoint(text: string, plot: PlotText, at: number, values: readonly number[], cap: AxisCapture | null = null): Replacement[] | null {
  const src = plot.source;
  const texts = values.map((v, i) => valueText(cap, i as 0 | 1 | 2, v) ?? String(v));
  if (src.kind === 'coordinates') {
    if (src.unread) return null;
    const pts = src.points;
    const like = pts[Math.min(at, pts.length - 1)] ?? pts[at - 1];
    let inner = texts.join(',');
    if (like) {
      // the template's own manner: its spaces after commas, its error and meta left out
      const t = text.slice(like.paren.from + 1, like.paren.to - 1);
      if (/,\s/.test(t)) inner = texts.join(', ');
    }
    const point = `(${inner})`;
    if (pts.length === 0) return [{ from: src.body.from, to: src.body.to, insert: point }];
    if (at >= pts.length) {
      const last = pts[pts.length - 1]!;
      const prev = pts[pts.length - 2];
      const gap = prev ? text.slice(prev.span.to, last.span.from) : ' ';
      return [{ from: last.span.to, to: last.span.to, insert: `${gap}${point}` }];
    }
    const next = pts[at]!;
    const before = pts[at - 1];
    const gap = before ? text.slice(before.span.to, next.span.from) : pts[1] ? text.slice(next.span.to, pts[1].span.from) : ' ';
    return [{ from: next.span.from, to: next.span.from, insert: `${point}${gap}` }];
  }
  if (src.kind === 'table' && src.inline && !src.inline.unread) {
    const t = src.inline;
    const width = t.header?.length ?? t.rows[0]?.cells.length ?? 0;
    const cells = Array.from({ length: width }, () => 'nan');
    t.cols.forEach((c, i) => {
      if (c !== null && i < texts.length) cells[c] = texts[i]!;
    });
    if (t.cols.slice(0, values.length).some((c) => c === null)) return null;
    const like = t.rows[Math.min(at, t.rows.length - 1)];
    if (!like) return null;
    const row = rowLike(text, t, like, cells);
    const end = t.rowSep === '\\\\' ? '\\\\' : '';
    if (at >= t.rows.length) {
      const last = t.rows[t.rows.length - 1]!;
      // after the last row's own separator; the new row's line as the last one's
      const indent = text.slice(last.line.from, last.span.from);
      const lineEnd = last.line.to;
      const tail = text.slice(last.span.to, lineEnd);
      if (tail.endsWith('\n')) return [{ from: lineEnd, to: lineEnd, insert: `${indent}${row}${tail}` }];
      // the last row ends the body (no newline after it): a line after its separator
      if (tail) return [{ from: lineEnd, to: lineEnd, insert: `\n${indent}${row}${end}` }];
      return [{ from: last.span.to, to: last.span.to, insert: `${t.rowSep === '\\\\' ? '\\\\' : ''}\n${indent}${row}` }];
    }
    const next = t.rows[at]!;
    const indent = text.slice(next.line.from, next.span.from);
    const sep = text.slice(next.span.to, next.line.to);
    return [{ from: next.line.from, to: next.line.from, insert: `${indent}${row}${sep.endsWith('\n') ? sep : `${sep}\n`}` }];
  }
  return null;
}

/** Delete data point `index` with the blanks before it (the first: after it); a table's whole row line. */
export function deletePoint(text: string, plot: PlotText, index: number): Replacement[] | null {
  const src = plot.source;
  if (src.kind === 'coordinates') {
    if (src.unread) return null;
    const p = src.points[index];
    if (!p) return null;
    const prev = src.points[index - 1];
    const next = src.points[index + 1];
    if (prev) return [{ from: prev.span.to, to: p.span.to, insert: '' }];
    if (next) return [{ from: p.span.from, to: next.span.from, insert: '' }];
    return [{ from: p.span.from, to: p.span.to, insert: '' }];
  }
  if (src.kind === 'table' && src.inline && !src.inline.unread) {
    const r = src.inline.rows[index];
    if (!r) return null;
    const last = index === src.inline.rows.length - 1;
    // the last row without a newline after it: the newline before it goes with it
    if (last && !text.slice(r.span.to, r.line.to).endsWith('\n')) {
      const prev = src.inline.rows[index - 1] ?? null;
      const from = prev ? prev.line.to - (text[prev.line.to - 1] === '\n' ? 1 : 0) : r.line.from;
      return [{ from, to: r.line.to, insert: '' }];
    }
    return [{ from: r.line.from, to: r.line.to, insert: '' }];
  }
  return null;
}

// --- expressions ---

/** Replace a plot's expression (between its braces or parentheses). */
export function setExpression(text: string, plot: PlotText, expr: string): Replacement[] | null {
  if (plot.source.kind !== 'expression') return null;
  return changed(text, [{ from: plot.source.inner.from, to: plot.source.inner.to, insert: expr }]);
}

/** Write a plot setting where it is written (the plot's options, then the axis's), else into the plot's. */
function setPlotSetting(text: string, axis: AxisText, plot: PlotText, key: string, value: string | null): Replacement[] {
  if (findOption(plot.options, key)) return setKey(text, plot.options, plot.optionsAt, key, value);
  if (findOption(axis.options, key)) return setAxisOption(text, axis, key, value);
  if (value === null) return [];
  return addPlotEntry(text, plot, `${key}=${optionValue(value)}`);
}

/** Set a plot's domain (`domain=a:b`), where it is written. */
export function setDomain(text: string, axis: AxisText, plot: PlotText, min: number, max: number): Replacement[] | null {
  if (!(min < max)) return null;
  const f = (v: number): string => String(Number(v.toPrecision(6)));
  return setPlotSetting(text, axis, plot, 'domain', `${f(min)}:${f(max)}`);
}

/** Set how many samples an expression takes, where it is written. */
export function setSamples(text: string, axis: AxisText, plot: PlotText, n: number): Replacement[] | null {
  if (!Number.isInteger(n) || n < 2 || n > 100000) return null;
  return setPlotSetting(text, axis, plot, 'samples', String(n));
}

// --- plots and the legend ---

/** The span a part takes with its line: from the line's start when only blanks are before it, through the newline after it when only blanks (or a comment) follow. */
function lineSpan(text: string, span: Span): Span {
  let from = span.from;
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  if (/^[ \t]*$/.test(text.slice(lineStart, from))) from = lineStart;
  let to = span.to;
  const nl = text.indexOf('\n', to);
  const rest = text.slice(to, nl < 0 ? text.length : nl);
  if (/^[ \t]*$/.test(rest) && from === lineStart) to = nl < 0 ? text.length : nl + 1;
  return { from, to };
}

/** The `\addlegendentry` right after a plot (nothing but blanks and comments between), if any. */
function entryAfter(text: string, axis: AxisText, plot: PlotText): Extract<AxisPart, { kind: 'legendentry' }> | null {
  const i = axis.parts.indexOf(plot);
  const next = axis.parts[i + 1];
  return next?.kind === 'legendentry' ? next : null;
}

/** What a new plot is: its source, as text the editor writes. */
export type NewPlot =
  | { kind: 'coordinates'; points: ReadonlyArray<readonly number[]> }
  | { kind: 'table'; header: readonly string[]; rows: ReadonlyArray<readonly string[]>; x?: string; y?: string }
  | { kind: 'expression'; expr: string; domain?: [number, number]; samples?: number };

/** A new plot's statement, indented by `indent` (an inline table's rows one more step in). */
export function plotStatement(p: NewPlot, o: { options?: readonly string[]; indent?: string } = {}): string {
  const indent = o.indent ?? '    ';
  const opts = [...(o.options ?? [])];
  if (p.kind === 'expression') {
    if (p.domain) opts.push(`domain=${p.domain[0]}:${p.domain[1]}`);
    if (p.samples) opts.push(`samples=${p.samples}`);
  }
  // the cycle list's style kept: `+` before options
  const cmd = opts.length ? `\\addplot+[${opts.join(', ')}]` : '\\addplot';
  switch (p.kind) {
    case 'coordinates':
      return `${cmd} coordinates {${p.points.map((q) => `(${q.join(',')})`).join(' ')}};`;
    case 'expression':
      return `${cmd} {${p.expr}};`;
    case 'table': {
      const topts = [p.x ? `x=${p.x}` : '', p.y ? `y=${p.y}` : ''].filter(Boolean);
      const widths = p.header.map((h, i) => Math.max(h.length, ...p.rows.map((r) => (r[i] ?? '').length)));
      const line = (cells: readonly string[]): string =>
        cells
          .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!)))
          .join(' ')
          .trimEnd();
      const rows = [p.header, ...p.rows].map((r) => `${indent}  ${line(r)}`).join('\n');
      return `${cmd} table${topts.length ? `[${topts.join(', ')}]` : ''} {\n${rows}\n${indent}};`;
    }
  }
}

/**
 * Add a plot after the axis's last plot (or at the body's start), at the plots' indentation; with
 * `legend`, its entry as the axis's legend is written (an `\addlegendentry` after it, an entry of
 * `\legend{…}`), when the entries so far match the plots.
 */
export function addPlot(text: string, axis: AxisText, p: NewPlot, o: { options?: readonly string[]; legend?: string } = {}): Replacement[] {
  const last = axis.plots[axis.plots.length - 1];
  const anchor = last ? (entryAfter(text, axis, last) ?? last) : null;
  const indent = anchor ? indentAt(text, anchor.span.from) : `${indentAt(text, axis.begin.from)}  `;
  let insert = plotStatement(p, { options: o.options, indent });
  const reps: Replacement[] = [];
  if (o.legend !== undefined) {
    const lg = legendOf(text, axis);
    const n = legendPlots(text, axis).length;
    if (lg.entries.length === n) {
      if (lg.manner === 'addlegendentry' || lg.manner === 'none') insert += `\n${indent}\\addlegendentry{${o.legend}}`;
      else if (lg.manner === 'legend' && lg.list && 'arg' in lg.list) {
        const l = lg.list;
        const sep = l.sep === ',' ? (/,\s/.test(text.slice(l.arg.from, l.arg.to)) ? ', ' : ',') : '\\\\';
        const value = l.sep === ',' && /[,]/.test(o.legend) ? `{${o.legend}}` : o.legend;
        reps.push(l.sep === ',' ? { from: l.arg.to - 1, to: l.arg.to - 1, insert: `${l.entries.length ? sep : ''}${value}` } : { from: l.arg.to - 1, to: l.arg.to - 1, insert: `${value}\\\\` });
      } else if (lg.manner === 'entries' && lg.list && 'keySpan' in lg.list && lg.list.value) {
        const v = lg.list.value;
        const braced = text[v.from] === '{';
        const at = braced ? v.to - 1 : v.to;
        reps.push({ from: at, to: at, insert: `${lg.entries.length ? ',' : ''}${/,/.test(o.legend) ? `{${o.legend}}` : o.legend}` });
      }
    }
  }
  if (anchor) reps.push({ from: anchor.span.to, to: anchor.span.to, insert: `\n${indent}${insert}` });
  else {
    const at = axis.body.from;
    reps.push({ from: at, to: at, insert: `\n${indent}${insert}` });
  }
  return reps;
}

/** Remove a plot with its line, and its legend entry (the `\addlegendentry` after it, or its entry in `\legend{…}`). */
export function removePlot(text: string, axis: AxisText, index: number): Replacement[] | null {
  const plot = axis.plots[index];
  if (!plot) return null;
  const reps: Replacement[] = [lineSpanRep(text, plot.span)];
  const entry = entryAfter(text, axis, plot);
  const lg = legendOf(text, axis);
  const slot = legendPlots(text, axis).indexOf(plot);
  if (entry && lg.manner === 'addlegendentry') reps.push(lineSpanRep(text, entry.span));
  else if (slot >= 0 && lg.manner === 'legend' && lg.list && 'arg' in lg.list) {
    const r = removeListEntry(text, lg.list.entries, slot, lg.list.sep);
    if (r) reps.push(r);
  }
  return mergeRemovals(reps);
}

function lineSpanRep(text: string, span: Span): Replacement {
  const s = lineSpan(text, span);
  return { from: s.from, to: s.to, insert: '' };
}

/** An entry of a `\legend{…}` list removed with its separator. */
function removeListEntry(text: string, entries: ReadonlyArray<{ span: Span; braced?: boolean }>, i: number, sep: ',' | '\\\\'): Replacement | null {
  const e = entries[i];
  if (!e) return null;
  // the entry's braces when it had them
  const from = e.braced ? e.span.from - 1 : e.span.from;
  const to = e.braced ? e.span.to + 1 : e.span.to;
  if (sep === '\\\\') {
    const after = text.slice(to).match(/^\s*\\\\/)?.[0] ?? '';
    return { from, to: to + after.length, insert: '' };
  }
  const next = entries[i + 1];
  if (next) return { from, to: next.braced ? next.span.from - 1 : next.span.from, insert: '' };
  const prev = entries[i - 1];
  if (prev) return { from: prev.braced ? prev.span.to + 1 : prev.span.to, to, insert: '' };
  return { from, to, insert: '' };
}

/**
 * Set the legend entry of plot `index` (its slot among the plots not forgotten): its text replaced
 * where it is, else written as the legend is (an `\addlegendentry` after the plot, an entry
 * appended to `\legend{…}` or `legend entries`). Null when earlier plots have no entries (an entry
 * added now would label one of them).
 */
export function setLegendEntry(text: string, axis: AxisText, index: number, value: string): Replacement[] | null {
  const plot = axis.plots[index];
  if (!plot || forgotten(text, plot)) return null;
  const slot = legendPlots(text, axis).indexOf(plot);
  const lg = legendOf(text, axis);
  const e = lg.entries[slot];
  if (e) {
    const needsBraces = lg.manner !== 'addlegendentry' && /,/.test(value) && !e.braced;
    return changed(text, [{ from: e.span.from, to: e.span.to, insert: needsBraces ? `{${value}}` : value }]);
  }
  if (slot !== lg.entries.length) return null;
  if (lg.manner === 'legend' && lg.list && 'arg' in lg.list) {
    const l = lg.list;
    if (l.sep === '\\\\') return [{ from: l.arg.to - 1, to: l.arg.to - 1, insert: `${value}\\\\` }];
    const sep = /,\s/.test(text.slice(l.arg.from, l.arg.to)) ? ', ' : ',';
    return [{ from: l.arg.to - 1, to: l.arg.to - 1, insert: `${l.entries.length ? sep : ''}${/,/.test(value) ? `{${value}}` : value}` }];
  }
  if (lg.manner === 'entries' && lg.list && 'keySpan' in lg.list && lg.list.value) {
    const v = lg.list.value;
    const at = text[v.from] === '{' ? v.to - 1 : v.to;
    return [{ from: at, to: at, insert: `${lg.entries.length ? ',' : ''}${/,/.test(value) ? `{${value}}` : value}` }];
  }
  const indent = indentAt(text, plot.span.from);
  return [{ from: plot.span.to, to: plot.span.to, insert: `\n${indent}\\addlegendentry{${value}}` }];
}

/** Remove plot `index`'s legend entry: its `\addlegendentry`, or (a list) only when it is the last entry, which leaves the others' places. */
export function removeLegendEntry(text: string, axis: AxisText, index: number): Replacement[] | null {
  const plot = axis.plots[index];
  if (!plot) return null;
  const slot = legendPlots(text, axis).indexOf(plot);
  const lg = legendOf(text, axis);
  const e = lg.entries[slot];
  if (!e) return [];
  if (slot !== lg.entries.length - 1) return null;
  if (lg.manner === 'addlegendentry' && e.part) return [lineSpanRep(text, e.part.span)];
  if (lg.manner === 'legend' && lg.list && 'arg' in lg.list) {
    const r = removeListEntry(text, lg.list.entries, slot, lg.list.sep);
    return r ? [r] : null;
  }
  if (lg.manner === 'entries' && lg.list && 'keySpan' in lg.list) {
    const r = removeListEntry(text, lg.entries, slot, ',');
    return r ? [r] : null;
  }
  return null;
}

/**
 * Move plot `from` to be at index `to` among the plots (the legend's order is the plots' order):
 * the plot's text with its `\addlegendentry` moves before the plot now at `to` (after the last,
 * when `to` is the count − 1 and the move is down); a `\legend{…}` list is reordered the same way.
 * `restyled`: the plots that draw from the cycle list and whose place in it changes (their colours
 * and marks will change).
 */
export function movePlot(text: string, axis: AxisText, from: number, to: number): { reps: Replacement[]; restyled: number[] } | null {
  const plots = axis.plots;
  if (from === to || !plots[from] || !plots[to]) return null;
  if (axis.loops) return null;
  const block = (p: PlotText): Span => {
    const e = entryAfter(text, axis, p);
    return lineSpan(text, { from: p.span.from, to: (e ?? p).span.to });
  };
  const moving = block(plots[from]!);
  const target = block(plots[to]!);
  const body = text.slice(moving.from, moving.to);
  const piece = body.endsWith('\n') ? body : `${body}\n`;
  const reps: Replacement[] = [{ from: moving.from, to: moving.to, insert: '' }];
  if (to < from) reps.push({ from: target.from, to: target.from, insert: piece });
  else {
    // after the target's block: a block without a newline at its end (the last line of the body) needs one before
    const tEnd = target.to;
    reps.push(text[tEnd - 1] === '\n' ? { from: tEnd, to: tEnd, insert: piece } : { from: tEnd, to: tEnd, insert: `\n${piece.replace(/\n$/, '')}` });
  }
  const lg = legendOf(text, axis);
  if (lg.manner === 'legend' && lg.list && 'arg' in lg.list) {
    const lp = legendPlots(text, axis);
    const a = lp.indexOf(plots[from]!);
    const b = lp.indexOf(plots[to]!);
    const entries = lg.list.entries;
    if (a >= 0 && b >= 0 && entries.length === lp.length) {
      const texts = entries.map((e) => text.slice(e.span.from, e.span.to));
      const [moved] = texts.splice(a, 1);
      texts.splice(b, 0, moved!);
      entries.forEach((e, i) => {
        if (texts[i] !== text.slice(e.span.from, e.span.to)) reps.push({ from: e.span.from, to: e.span.to, insert: texts[i]! });
      });
    }
  }
  // the plots whose cycle list place changes: those without their own full style, between from and to
  const order = plots.map((_, i) => i);
  const [m] = order.splice(from, 1);
  order.splice(to, 0, m!);
  const cyclePlace = (seq: number[]): Map<number, number> => {
    const out = new Map<number, number>();
    let k = 0;
    for (const i of seq) if (!forgotten(text, plots[i]!)) out.set(i, k++);
    return out;
  };
  const before = cyclePlace(plots.map((_, i) => i));
  const after = cyclePlace(order);
  const restyled = plots.map((_, i) => i).filter((i) => (plots[i]!.plus || !plots[i]!.options) && before.get(i) !== after.get(i));
  return { reps: mergeRemovals(reps), restyled };
}
