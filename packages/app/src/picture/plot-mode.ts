/**
 * Plot mode (docs/26 §5), pure: no DOM. A pgfplots axis selected in the picture window is edited
 * as an axis: its limits by its frame's edges, its inline data points dragged in data coordinates,
 * its fields and its plots in the Inspector. This module says what the canvas shows (the edge and
 * point handles, from the run's map), what a drag writes (packages/tikz axisedit.ts), and what the
 * panels read; plot-view.ts draws them and main.ts hosts it.
 *
 * Spans: the axes are read again from the source pane's text (`readAxis`), so a panel's edit is
 * made on the text as it is; the run's match (`AxisMatch`, from the typeset text) gives the map and
 * which points are confirmed, and its spans hold only while the canvas shows the source pane's text.
 */

import {
  applyReplacements,
  axisEdges,
  axisOption,
  axisPtPerUnit,
  canvasToData,
  dataToCanvas,
  envMode,
  fileTable,
  flatItems,
  forgotten,
  legendOf,
  legendPlots,
  limitWritten,
  optionText,
  readAxis,
  setLimit,
  setPoint,
  type AxisCapture,
  type AxisMatch,
  type AxisText,
  type DragAxes,
  type Item,
  type Picture,
  type ItemMatch,
  type PlotText,
  type Pt,
  type Replacement,
} from '@texforge/tikz';

import type { Typeset } from './model.ts';

// ---------------------------------------------------------------- the axis selected

/** The axis an item is, read from the source pane's text, with the run's match for each panel. */
export interface AxisSel {
  item: Item;
  /** The axes read from the source pane's text: one, or one per groupplot panel. */
  texts: AxisText[];
  /** The run's, by panel (null: the run has not matched this axis, or the item count changed). */
  runs: Array<AxisMatch | null>;
  /** The canvas shows the source pane's text: the runs' spans and points hold, handles may be drawn. */
  current: boolean;
}

/** The files a picture's plots read tables from (`\addplot table {data.csv}`), as written. */
export function tableFiles(pic: Picture): string[] {
  const out = new Set<string>();
  for (const { item } of flatItems(pic.items)) {
    if (item.kind !== 'opaque' || item.what !== 'environment') continue;
    for (const axis of readAxis(pic.text, item.span) ?? []) for (const p of axis.plots) if (p.source.kind === 'table' && p.source.file) out.add(p.source.file);
  }
  return [...out];
}

/** Whether an item is a pgfplots axis environment the reader reads. */
export function isAxisItem(text: string, item: Item | undefined): boolean {
  return !!item && item.kind === 'opaque' && item.what === 'environment' && readAxis(text, item.span) !== null;
}

/**
 * The axis selection for an item of the source pane's parse: its axes read from `text`, and the
 * run's matches through the typeset item `matches` gives for it. Null when it is not an axis.
 */
export function axisSelection(text: string, item: Item | undefined, typeset: Typeset | null, matches: ReadonlyMap<unknown, ItemMatch>, data?: unknown): AxisSel | null {
  if (!item || item.kind !== 'opaque' || item.what !== 'environment') return null;
  const texts = readAxis(text, item.span);
  if (!texts || texts.length === 0) return null;
  const then = matches.get(item)?.item;
  const runs = texts.map((_, i) => {
    if (!typeset || !then) return null;
    const list = typeset.axes.filter((a) => a.item === then);
    return list.length === texts.length ? (list[i] ?? null) : null;
  });
  return { item, texts, runs, current: !!typeset && typeset.text === text && (typeset.data ?? null) === (data ?? null) };
}

// ---------------------------------------------------------------- edits made one after another

/**
 * Edits of one axis made one after another, each on the text the last one left (two keys added to
 * one option list must not both be inserted at its end): the axis is read again each time, at its
 * span moved by what the edits before inserted. The whole as one replacement of the text that
 * changed; null when a step cannot be made.
 */
export function chain(text: string, span: { from: number; to: number }, panel: number, steps: ReadonlyArray<(t: string, axis: AxisText) => Replacement[] | null>): { text: string; reps: Replacement[] } | null {
  let t = text;
  let to = span.to;
  for (const step of steps) {
    const axis = readAxis(t, { from: span.from, to })?.[panel];
    if (!axis) return null;
    const reps = step(t, axis);
    if (reps === null) return null;
    for (const r of reps) to += r.insert.length - (r.to - r.from);
    t = applyReplacements(t, reps);
  }
  return { text: t, reps: diffReplacement(text, t) };
}

/** The one replacement from `a` to `b` (their common start and end kept), none when equal. */
export function diffReplacement(a: string, b: string): Replacement[] {
  if (a === b) return [];
  const n = Math.min(a.length, b.length);
  let p = 0;
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return [{ from: p, to: a.length - s, insert: b.slice(p, b.length - s) }];
}

// ---------------------------------------------------------------- values in an axis's terms

/** A drawn limit as a value (a log axis keeps its limits as logarithms). */
export function drawnLimit(cap: AxisCapture, a: 0 | 1 | 2, end: 'min' | 'max'): number | null {
  const s = cap.scales[a];
  const t = end === 'min' ? s.min : s.max;
  if (t === null || !Number.isFinite(t)) return null;
  return s.mode === 'log' ? Math.pow(s.basis, t) : t;
}

const tOf = (cap: AxisCapture, a: 0 | 1, v: number): number | null => {
  const s = cap.scales[a];
  if (s.mode === 'log') return v > 0 ? Math.log(v) / Math.log(s.basis) : null;
  return v;
};
const fromT = (cap: AxisCapture, a: 0 | 1, t: number): number => (cap.scales[a].mode === 'log' ? Math.pow(cap.scales[a].basis, t) : t);

/**
 * The tick step pgfplots takes for a raw step `x` (pgfplotsticks.code.tex, `normalizetickdist`):
 * the mantissa below 1.5 → 1, below 3.5 → 2, below 7.5 → 5, else 10.
 */
export function niceStep(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const e = Math.floor(Math.log10(x));
  const f = x / Math.pow(10, e);
  const m = f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10;
  return m * Math.pow(10, e);
}

/** The length of an axis on the canvas, pt. */
function axisLength(cap: AxisCapture, a: 0 | 1): number {
  const p = cap.probes;
  if (p.length < 3) return 0;
  const e = p[a + 1]!;
  return Math.hypot(e[0] - p[0]![0], e[1] - p[0]![1]);
}

/**
 * Where an axis's ticks are, as nearly as the text and the run say (for snapping, by value): an
 * explicit `xtick={…}` list; every `xtick distance`; on a log axis the powers of its basis and their
 * multiples; else a step of 1, 2 or 5 about every 35 pt (pgfplots' `max space between ticks`).
 */
export function tickGrid(text: string, axis: AxisText, cap: AxisCapture, a: 0 | 1): { list: number[] } | { step: number } | { log: number } {
  const n = ['x', 'y'][a]!;
  const list = axisOption(text, axis, `${n}tick`);
  if (list !== null && list.trim() !== '' && !/^\\/.test(list.trim())) {
    const values = list
      .split(',')
      .map((v) => Number(v.trim()))
      .filter(Number.isFinite);
    if (values.length > 0) return { list: values };
  }
  const dist = Number(axisOption(text, axis, `${n}tick distance`) ?? NaN);
  if (Number.isFinite(dist) && dist > 0) return { step: dist };
  const s = cap.scales[a];
  if (s.mode === 'log') return { log: s.basis };
  const range = (s.max ?? 1) - (s.min ?? 0);
  const len = axisLength(cap, a);
  // pgfplots: trunc(length / max space between ticks (35pt)) + 1 ticks, at least `try min ticks` (4)
  const ticks = Math.max(4, Math.floor(len / 35) + 1);
  return { step: niceStep(Math.abs(range) / (ticks - 1)) };
}

/**
 * A value snapped to the axis's ticks when within `tolPt` of one on the canvas (magnetic, as the
 * smart guides are); else as it was. On a log axis: the powers of the basis and, for base 10, their
 * multiples 2 to 9.
 */
export function snapToTicks(text: string, axis: AxisText, cap: AxisCapture, a: 0 | 1, v: number, tolPt: number): number {
  const g = tickGrid(text, axis, cap, a);
  const per = axisPtPerUnit(cap, a, v);
  if (!(per > 0)) return v;
  const tol = tolPt / per;
  let best: number | null = null;
  const consider = (c: number): void => {
    if (Math.abs(c - v) <= tol && (best === null || Math.abs(c - v) < Math.abs(best - v))) best = c;
  };
  if ('list' in g) for (const c of g.list) consider(c);
  else if ('step' in g) consider(Math.round(v / g.step) * g.step);
  else if (v > 0) {
    const e = Math.floor(Math.log(v) / Math.log(g.log));
    for (const k of [e, e + 1]) {
      const p = Math.pow(g.log, k);
      consider(p);
      if (Math.abs(g.log - 10) < 1e-9) for (let m = 2; m <= 9; m++) consider(m * p);
    }
  }
  // the float the rounding made: as the step's decimals give it
  return best === null ? v : Number((best as number).toPrecision(12));
}

// ---------------------------------------------------------------- the frame's edges

export interface EdgeHandle {
  axis: 0 | 1;
  end: 'min' | 'max';
  /** The edge on the canvas. */
  from: Pt;
  to: Pt;
  /** Its handle: the edge's middle. */
  at: Pt;
  /** Why the limit cannot be dragged (null: it can). */
  why: string | null;
}

/** Why an axis's limits are not dragged (symbolic or date coordinates: a limit is not a number there); null when they are. */
export function limitsWhy(text: string, axis: AxisText, a: 0 | 1): string | null {
  const n = ['x', 'y'][a]!;
  for (const k of [`symbolic ${n} coords`, 'date coordinates in'])
    if (axisOption(text, axis, k) !== null && (k !== 'date coordinates in' || axisOption(text, axis, k) === n)) return `${k}: its limits are not numbers`;
  return null;
}

/** The edges of a 2d axis's frame: xmin on the left (as drawn), xmax, ymin, ymax; none without a map. */
export function edgeHandles(text: string, axis: AxisText, run: AxisMatch): EdgeHandle[] {
  const cap = run.cap;
  if (!cap || !run.mapped) return [];
  const e = axisEdges(cap);
  if (!e) return [];
  const [a, b, d, c] = e.box as [Pt, Pt, Pt, Pt];
  const mid = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const make = (axis2: 0 | 1, end: 'min' | 'max', p: Pt, q: Pt): EdgeHandle => ({ axis: axis2, end, from: p, to: q, at: mid(p, q), why: limitsWhy(text, axis, axis2) });
  return [make(0, 'min', a, c), make(0, 'max', b, d), make(1, 'min', a, b), make(1, 'max', c, d)];
}

export interface LimitDrag {
  reps: Replacement[] | null;
  /** The limits written (a pan writes both). */
  values: Array<{ end: 'min' | 'max'; value: number }>;
  /** The edge where the pointer has it, for the overlay. */
  edge: [Pt, Pt];
  words: string;
}

const AX = ['x', 'y'] as const;

/**
 * An edge dragged to a canvas point: the value under the point becomes the limit (snapped to the
 * ticks when `snap`); with `pan`, the other limit moves by as much (both written). A drag past the
 * other limit, or to a value a log axis has no place for, writes nothing.
 */
export function dragEdge(text: string, sel: { span: { from: number; to: number }; panel: number }, run: AxisMatch, h: EdgeHandle, canvas: Pt, o: { pan: boolean; snap: boolean; tolPt: number }): LimitDrag {
  const cap = run.cap!;
  const axis = readAxis(text, sel.span)?.[sel.panel];
  const raw = canvasToData(cap, canvas);
  // the edge follows the pointer across its own direction
  const shift = edgeShift(h, canvas);
  const edge: [Pt, Pt] = [
    [h.from[0] + shift[0], h.from[1] + shift[1]],
    [h.to[0] + shift[0], h.to[1] + shift[1]],
  ];
  const none = (words: string): LimitDrag => ({ reps: null, values: [], edge, words });
  if (!axis || !raw || h.why) return none(h.why ?? 'The limit cannot be set here');
  let v = raw[h.axis];
  if (o.snap) v = snapToTicks(text, axis, cap, h.axis, v, o.tolPt);
  const tv = tOf(cap, h.axis, v);
  const s = cap.scales[h.axis];
  if (tv === null || s.min === null || s.max === null) return none('A log axis has no place for a value at or below 0');
  const name = `${AX[h.axis]}${h.end}`;
  if (!o.pan) {
    const other = h.end === 'min' ? s.max : s.min;
    if (h.end === 'min' ? tv >= other : tv <= other) return none(`Not past the other limit (${AX[h.axis]}${h.end === 'min' ? 'max' : 'min'})`);
    const r = chain(text, sel.span, sel.panel, [(t, ax) => setLimit(t, { text: ax, cap }, h.axis, h.end, v)]);
    return { reps: r?.reps ?? null, values: [{ end: h.end, value: v }], edge, words: `${name} = ${short(v)}` };
  }
  // a pan: both limits by the same amount (in the axis's own terms: a log axis by a factor)
  const delta = tv - (h.end === 'min' ? s.min : s.max);
  const lo = fromT(cap, h.axis, s.min + delta);
  const hi = fromT(cap, h.axis, s.max + delta);
  const r = chain(text, sel.span, sel.panel, [(t, ax) => setLimit(t, { text: ax, cap }, h.axis, 'min', lo), (t, ax) => setLimit(t, { text: ax, cap }, h.axis, 'max', hi)]);
  return { reps: r?.reps ?? null, values: [{ end: 'min', value: lo }, { end: 'max', value: hi }], edge, words: `${AX[h.axis]} from ${short(lo)} to ${short(hi)}` };
}

/** How far the pointer has the edge moved: the pointer's offset from the edge's handle, across the edge. */
function edgeShift(h: EdgeHandle, canvas: Pt): Pt {
  const ex = h.to[0] - h.from[0];
  const ey = h.to[1] - h.from[1];
  const len = Math.hypot(ex, ey);
  const d: Pt = [canvas[0] - h.at[0], canvas[1] - h.at[1]];
  if (len < 1e-9) return d;
  // the normal to the edge
  const nx = -ey / len;
  const ny = ex / len;
  const k = d[0] * nx + d[1] * ny;
  return [k * nx, k * ny];
}

/** A number in a few digits, for the status line. */
export const short = (v: number): string => (Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(3) : String(Number(v.toPrecision(5))));

// ---------------------------------------------------------------- data points

export interface PointHandle {
  plot: number;
  index: number;
  at: Pt;
  drag: DragAxes;
  /** Why it is not dragged (null: it is). */
  why: string | null;
  data: Array<number | null>;
}

/** The data points the canvas shows for an axis's plots: each placed point, draggable or not (and why). */
export function pointHandles(run: AxisMatch): PointHandle[] {
  if (!run.mapped || !run.cap) return [];
  const out: PointHandle[] = [];
  for (const pm of run.plots)
    for (const p of pm.points) if (p.canvas) out.push({ plot: pm.index, index: p.index, at: p.canvas, drag: pm.drag, why: pm.drag === 'none' ? (pm.why ?? 'its points are not dragged') : null, data: p.data });
  return out;
}

export interface PointDrag {
  /** The edit of the point (what Apply keeps): on the source pane's text (none for a table in a file). */
  reps: Replacement[] | null;
  /** A point of a table in a file (docs/26 P5): the edit of the file's text, and the file's text with it. */
  file?: { name: string; reps: Replacement[]; text: string };
  /** The text to typeset while dragging: the edit, with the drawn limits held when the axis computes them. */
  candidate: string | null;
  /** Where the point is drawn now (the new data through the run's map). */
  at: Pt | null;
  data: [number, number] | null;
  words: string;
}

/**
 * A data point dragged to a canvas point: the data under it (the inverse of the run's map), only
 * along the plot's drag axes (a bar: its length), snapped to the ticks when `snap`. With `hold`, the
 * candidate also writes the limits pgfplots computed and drew (`holdLimits`): the frame stays still
 * under the hand while the run follows.
 */
export function dragPoint(
  text: string,
  sel: { span: { from: number; to: number }; panel: number },
  run: AxisMatch,
  h: PointHandle,
  canvas: Pt,
  o: { snap: boolean; tolPt: number; hold: boolean; files?: (name: string) => string | null },
): PointDrag {
  const cap = run.cap;
  const pm = run.plots[h.plot];
  const axis = readAxis(text, sel.span)?.[sel.panel];
  const none = (words: string): PointDrag => ({ reps: null, candidate: null, at: null, data: null, words });
  if (!cap || !pm || !axis || h.drag === 'none') return none(h.why ?? 'Its points are not dragged');
  const raw = canvasToData(cap, canvas);
  if (!raw) return none('The axis has no map for a point dragged on the page');
  let [x, y] = raw;
  if (h.drag === 'y') x = h.data[0] ?? x;
  if (h.drag === 'x') y = h.data[1] ?? y;
  if (o.snap) {
    if (h.drag !== 'y') x = snapToTicks(text, axis, cap, 0, x, o.tolPt);
    if (h.drag !== 'x') y = snapToTicks(text, axis, cap, 1, y, o.tolPt);
  }
  for (const [a, v] of [[0, x], [1, y]] as const) if (cap.scales[a].mode === 'log' && !(v > 0)) return none('A log axis has no place for a value at or below 0');
  const plot = axis.plots[h.plot];
  if (!plot) return none('The plot is not in the text');
  const values: Array<number | null> = [h.drag === 'y' ? null : x, h.drag === 'x' ? null : y];
  // a table in a file: the point's cells are the file's (its text as the window has it)
  const src = plot.source;
  const name = src.kind === 'table' ? src.file : null;
  const fileText = name && o.files ? o.files(name) : null;
  const fp = name && fileText !== null ? fileTable(text, plot, fileText) : null;
  if (name && !fp) return none(`The table is in ${name}, which is not read`);
  const reps = fp ? setPoint(fileText!, fp, h.index, values, cap) : setPoint(text, plot, h.index, values, cap);
  if (!reps) return none('The point is not written as numbers');
  const moved = fp ? text : applyReplacements(text, reps);
  let candidate = moved;
  if (o.hold) {
    const delta = fp ? 0 : reps.reduce((n, r) => n + r.insert.length - (r.to - r.from), 0);
    const held = holdLimits(moved, { from: sel.span.from, to: sel.span.to + delta }, sel.panel, cap);
    if (held) candidate = held.text;
  }
  const at = dataToCanvas(cap, [x, y]);
  if (fp) return { reps: [], file: { name: name!, reps, text: applyReplacements(fileText!, reps) }, candidate, at, data: [x, y], words: `(${short(x)}, ${short(y)})` };
  return { reps, candidate, at, data: [x, y], words: `(${short(x)}, ${short(y)})` };
}

/** The limits pgfplots computed (the author wrote none), per 2d axis. */
export function computedLimits(text: string, axis: AxisText): Array<{ axis: 0 | 1; end: 'min' | 'max' }> {
  const out: Array<{ axis: 0 | 1; end: 'min' | 'max' }> = [];
  for (const a of [0, 1] as const) for (const end of ['min', 'max'] as const) if (axisOption(text, axis, `${AX[a]}${end}`) === null) out.push({ axis: a, end });
  return out;
}

/**
 * The limits the run drew written where the author wrote none (docs/26 §5.2, §9 decision 2): during
 * a drag the frame then stays where it is; after it they are taken away unless the user keeps them.
 * Null when every limit is written already (nothing to hold) or the axis cannot be read.
 */
export function holdLimits(text: string, span: { from: number; to: number }, panel: number, cap: AxisCapture): { text: string; reps: Replacement[] } | null {
  const axis = readAxis(text, span)?.[panel];
  if (!axis) return null;
  const free = computedLimits(text, axis);
  if (free.length === 0) return null;
  const steps = free.flatMap(({ axis: a, end }) => {
    const v = drawnLimit(cap, a, end);
    return v === null ? [] : [(t: string, ax: AxisText) => setLimit(t, { text: ax, cap }, a, end, v)];
  });
  return steps.length ? chain(text, span, panel, steps) : null;
}

// ---------------------------------------------------------------- what the panels read

export type TickChoice = { kind: 'auto' } | { kind: 'every'; value: string } | { kind: 'at'; value: string };

export interface AxisFields {
  env: string;
  /** Per 2d axis: the limits written (null: pgfplots computes them) and drawn (from the run). */
  limits: Array<{ min: number | null; max: number | null; drawnMin: number | null; drawnMax: number | null; why: string | null }>;
  labels: { xlabel: string; ylabel: string; title: string };
  /** log or linear per 2d axis, as the text says (the environment, or `xmode`). */
  modes: Array<'log' | 'linear'>;
  grid: 'major' | 'minor' | 'both' | 'none';
  ticks: TickChoice[];
  /** `legend pos` (null: pgfplots' default, north east), and whether a `legend style` places it instead. */
  legendPos: string | null;
  legendPlaced: boolean;
  /** Bars that may be stacked (`ybar`/`xbar` keys alone, or `stack plots`), and whether they are. */
  stackable: boolean;
  stacked: boolean;
  /** A 3d axis. */
  three: boolean;
  /** A 3d axis's z: its limits as written (the key's text) and drawn, and its label; null for a 2d axis. */
  z: { min: string | null; max: string | null; drawnMin: number | null; drawnMax: number | null; label: string } | null;
  /** A 3d axis's view (`view={az}{el}`; null: pgfplots' 25 and 30); `why` when it is written another way. */
  view: { az: string; el: string; why: string | null } | null;
}

/** pgfplots' view of a 3d axis when none is written: azimuth 25, elevation 30. */
export const DEFAULT_VIEW = { az: '25', el: '30' } as const;

/** An option's text without the braces round it. */
const text0 = (v: string | null): string => (v === null ? '' : v);

/** The axis panel's fields, from the text and (for drawn limits) the run. */
export function axisFields(text: string, axis: AxisText, run: AxisMatch | null): AxisFields {
  const cap = run?.cap ?? null;
  const limits = ([0, 1] as const).map((a) => ({
    min: limitWritten(text, axis, a, 'min'),
    max: limitWritten(text, axis, a, 'max'),
    drawnMin: cap ? drawnLimit(cap, a, 'min') : null,
    drawnMax: cap ? drawnLimit(cap, a, 'max') : null,
    why: limitsWhy(text, axis, a),
  }));
  const modes = ([0, 1] as const).map((a) => {
    const m = axisOption(text, axis, `${AX[a]}mode`);
    return m === 'log' ? 'log' : m === 'linear' || m === 'normal' ? 'linear' : envMode(axis.env, a);
  });
  const g = axisOption(text, axis, 'grid');
  const grid: AxisFields['grid'] = g === 'major' || g === 'minor' || g === 'both' ? g : g === null && ['xmajorgrids', 'ymajorgrids'].some((k) => axisOption(text, axis, k) !== null) ? 'major' : 'none';
  const ticks = ([0, 1] as const).map((a): TickChoice => {
    const d = axisOption(text, axis, `${AX[a]}tick distance`);
    if (d !== null) return { kind: 'every', value: d };
    const l = axisOption(text, axis, `${AX[a]}tick`);
    if (l !== null) return { kind: 'at', value: l };
    return { kind: 'auto' };
  });
  const style = axisOption(text, axis, 'legend style');
  const own = axis.options;
  const stackKeys = own?.list.filter((o) => !o.value && ['ybar', 'xbar', 'ybar stacked', 'xbar stacked'].includes(o.key)) ?? [];
  const stackPlots = own?.list.find((o) => o.key === 'stack plots');
  const three = run?.cap?.dim === 3 || axis.plots.some((p) => p.three);
  return {
    env: axis.env,
    limits,
    labels: { xlabel: text0(axisOption(text, axis, 'xlabel')), ylabel: text0(axisOption(text, axis, 'ylabel')), title: text0(axisOption(text, axis, 'title')) },
    modes,
    grid,
    ticks,
    legendPos: axisOption(text, axis, 'legend pos'),
    legendPlaced: style !== null && /(^|[,\s{])at\s*=/.test(style),
    stackable: stackKeys.length > 0 || !!stackPlots,
    stacked: stackKeys.some((o) => o.key.endsWith('stacked')) || (!!stackPlots && optionText(text, own, 'stack plots') !== 'false'),
    three,
    z: three
      ? { min: axisOption(text, axis, 'zmin'), max: axisOption(text, axis, 'zmax'), drawnMin: cap?.dim === 3 ? drawnLimit(cap, 2, 'min') : null, drawnMax: cap?.dim === 3 ? drawnLimit(cap, 2, 'max') : null, label: text0(axisOption(text, axis, 'zlabel')) }
      : null,
    view: three ? viewOf(axisOption(text, axis, 'view'), ['view/az', 'view/el', 'view/h', 'view/v'].some((k) => axisOption(text, axis, k) !== null)) : null,
  };
}

/** `view={az}{el}` read: its two numbers, or why the fields cannot write it (another form). */
function viewOf(v: string | null, keys: boolean): { az: string; el: string; why: string | null } {
  if (keys) return { az: '', el: '', why: 'the view is written with view/… keys: edit it in the source pane' };
  if (v === null) return { az: '', el: '', why: null };
  const m = /^\s*\{\s*([^{}]*?)\s*\}\s*\{\s*([^{}]*?)\s*\}\s*$/.exec(v);
  return m ? { az: m[1]!, el: m[2]!, why: null } : { az: '', el: '', why: `view=${v}: edit it in the source pane` };
}

/** A plot in words for the plots' list: its legend entry, else its source. */
export function plotLabel(text: string, axis: AxisText, index: number): string {
  const plot = axis.plots[index];
  if (!plot) return '';
  const entry = legendEntryOf(text, axis, index);
  if (entry) return entry;
  return sourceWords(text, plot);
}

/** What a plot's data are, in words. */
export function sourceWords(text: string, plot: PlotText): string {
  const s = plot.source;
  const squash = (t: string, n = 28): string => {
    const v = t.replace(/\s+/g, ' ').trim();
    return v.length > n ? `${v.slice(0, n - 1)}…` : v;
  };
  switch (s.kind) {
    case 'coordinates':
      return s.unread ? 'coordinates' : `${s.points.length} point${s.points.length === 1 ? '' : 's'}`;
    case 'table':
      if (s.inline) return `a table of ${s.inline.rows.length} row${s.inline.rows.length === 1 ? '' : 's'}`;
      return s.file ? `the file ${squash(s.file, 24)}` : `the table ${s.macro ?? ''}`;
    case 'expression':
      return squash(text.slice(s.inner.from, s.inner.to));
    case 'fill between':
      return 'fill between';
    default:
      return s.what;
  }
}

/** A plot's legend entry as the text has it (null: none). */
export function legendEntryOf(text: string, axis: AxisText, index: number): string | null {
  const plot = axis.plots[index];
  if (!plot || forgotten(text, plot)) return null;
  const slot = legendPlots(text, axis).indexOf(plot);
  const e = legendOf(text, axis).entries[slot];
  return e ? e.text : null;
}

/** The data table panel's view of a plot's inline source: its columns' names, its rows' cells as text. */
export interface TableView {
  kind: 'coordinates' | 'table';
  header: string[];
  rows: string[][];
  /** Which columns are x and y (a table's; coordinates: 0 and 1). */
  cols: Array<number | null>;
  /** Why it cannot be edited (null: it can). */
  why: string | null;
}

/** The data table panel for a plot: null when its data are not inline (an expression, a file). */
export function tableView(text: string, plot: PlotText): TableView | null {
  const s = plot.source;
  const dim = plot.three ? 3 : 2;
  if (s.kind === 'coordinates') {
    const header = ['x', 'y', 'z'].slice(0, dim);
    return { kind: 'coordinates', header, rows: s.points.map((p) => header.map((_, i) => p.nums[i]?.text ?? '')), cols: [0, 1], why: s.unread ? `not read: ${s.unread}` : null };
  }
  if (s.kind === 'table' && s.inline) {
    const t = s.inline;
    const width = t.header?.length ?? t.rows[0]?.cells.length ?? 0;
    const header = t.header ? t.header.map((c) => c.text) : Array.from({ length: width }, (_, i) => `column ${i + 1}`);
    return { kind: 'table', header, rows: t.rows.map((r) => r.cells.map((c) => c.text)), cols: t.cols.slice(0, 2), why: t.unread ? `not read: ${t.unread}` : null };
  }
  return null;
}

/** Why a plot's data are not shown in the table (an expression, a file, a macro): words for the panel. */
export function tableWhy(plot: PlotText): string {
  const s = plot.source;
  if (s.kind === 'expression') return 'An expression: its domain and samples are in the plot’s section.';
  if (s.kind === 'table') return s.file ? `Its data are in the file ${s.file}: edit it there.` : `Its data are the table ${s.macro ?? ''}: edit it where it is read.`;
  if (s.kind === 'fill between') return 'Fill between draws between two named paths: no data of its own.';
  return 'Its data are made by a source the editor does not read.';
}

/** The data under a canvas point, rounded for a new point's text by the axis's scale. */
export function newPointAt(cap: AxisCapture | null, canvas: Pt | null): [number, number] | null {
  if (!cap || !canvas) return null;
  return canvasToData(cap, canvas);
}

/** The middle of the axis's x range and y range drawn (for a new plot's first points). */
export function rangeOf(cap: AxisCapture | null, a: 0 | 1): [number, number] {
  if (!cap) return [0, 1];
  const lo = drawnLimit(cap, a, 'min');
  const hi = drawnLimit(cap, a, 'max');
  return lo !== null && hi !== null && hi > lo ? [lo, hi] : [0, 1];
}
