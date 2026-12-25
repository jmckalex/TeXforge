/**
 * pgfplots axes in the capture (docs/26-pgfplots.md §3): the AX records tfcapture.tex writes,
 * read into each axis's limits and the map from data to the picture's canvas, and matched to the
 * axes read from the text (pgfplots.ts): which drawn path and marks are each `\addplot`'s, and
 * where each inline data point is drawn. The map is affine in the data (in their logarithm on a
 * log axis): three probes of pgfplots' rel axis cs give it on the axis's own canvas; an axis
 * drawn in a picture of its own (pgfplots' cell picture) is placed on the picture's canvas by
 * that picture's bounding box and its node's matrix.
 */
import type { Pt } from './capture.ts';
import { CAPTURE_LIMITS, softPath } from './capture.ts';
import type { MarkedPicture } from './job.ts';
import type { Opaque, Picture } from './parse.ts';
import { flatItems } from './parse.ts';
import type { AxisText, CoordPoint, PlotText, TableCell } from './pgfplots.ts';
import { AFFINE_AXES, axisOptionText, findOption, optionText, readAxis, readInlineTable } from './pgfplots.ts';

/** a b c d e f: (x, y) → (a x + c y + e, b x + d y + f), pgf's order. */
export type Affine6 = [number, number, number, number, number, number];

export interface AxisScale {
  mode: 'lin' | 'log';
  /** pgfplots' `x dir`: n (normal) or r (reverse). */
  dir: 'n' | 'r';
  /** The limits pgfplots computed, in the axis's own terms (a log axis: logarithms to its basis). Null when not written (a 2d axis's z). */
  min: number | null;
  max: number | null;
  /** A log axis's `log basis` (e when not set). */
  basis: number;
}

/** A plot's visualization in the run: its paths and the marks drawn for it, on the picture's canvas. */
export interface CapPass {
  plotnum: number;
  /** Each path drawn (its soft path), the points on the picture's canvas. */
  paths: Array<Array<[string, number, number]>>;
  marks: Pt[];
}

export interface AxisCapture {
  /** The line pgfplots began the axis on (the job's, informational). */
  line: number;
  dim: 2 | 3;
  scales: [AxisScale, AxisScale, AxisScale];
  /** (xmin,ymin), (xmax,ymin), (xmin,ymax) [, (xmin,ymin,zmax)] on the picture's canvas. */
  probes: Pt[];
  /** The axis's own canvas → the picture's (the identity unless pgfplots drew it in a picture of its own). */
  place: Affine6;
  /** The plots' passes in the order they were drawn: the plot loop, then the marks after the axis. */
  passes: CapPass[];
  marksAfter: CapPass[];
  /** Axes pgfplots drew inside this one (a colorbar). */
  inner: number;
}

/** The capture's axes by mark: those that begin in mark k's segment, in order (a groupplot: one per panel). */
export interface AxisCaptures {
  byMark: Map<number, AxisCapture[]>;
  /** AXUNSUPPORTED: why the run wrote no axis records (an unknown pgfplots version, a macro changed). */
  unsupported: string[];
}

const ID: Affine6 = [1, 0, 0, 1, 0, 0];

export function applyAffine6(m: Affine6, p: Pt): Pt {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

function composeAffine6(outer: Affine6, inner: Affine6): Affine6 {
  const [a, b, c, d, e, f] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}

const pt = (t: string | undefined): number => (t === undefined ? NaN : Number(t.replace(/pt$/, '')));

function scaleOf(t: string | undefined): AxisScale {
  const [mode, dir, min, max, basis] = (t ?? '').split(',');
  const num = (v: string | undefined): number | null => (v === undefined || v.trim() === '' ? null : Number(v));
  const b = num(basis);
  return { mode: mode === 'log' ? 'log' : 'lin', dir: dir === 'r' ? 'r' : 'n', min: num(min), max: num(max), basis: b !== null && Number.isFinite(b) && b > 0 && b !== 1 ? b : Math.E };
}

/**
 * The axes in a capture. Records inside a nested picture are on that picture's canvas: a nested
 * picture's end (`>`, with its bounding box) and the node pgfplots puts it in (its N record, at the
 * outer depth) place them on the outer canvas; an axis's points are placed when its picture ends.
 */
export function readAxisCaptures(input: Uint8Array | string): AxisCaptures {
  const text = typeof input === 'string' ? input : new TextDecoder('utf-8', { fatal: false }).decode(input.subarray(0, CAPTURE_LIMITS.bytes));
  const out: AxisCaptures = { byMark: new Map(), unsupported: [] };
  let mark: number | null = null;
  // the pictures open: 0 is the marked picture
  let depth = 0;
  interface Open {
    cap: AxisCapture;
    /** The picture depth its records are at. */
    depth: number;
    mark: number | null;
    /** The axis depth (an axis inside an axis is a colorbar). */
    level: number;
    pass: CapPass | null;
    after: boolean;
    /** Waiting to be placed: the nested picture ended with this lower left corner; the node's N record comes next. */
    pending: { minx: number; miny: number } | null;
  }
  const open: Open[] = [];
  const done: Array<{ cap: AxisCapture; mark: number | null; level: number; depth: number }> = [];
  // axes whose picture ended, waiting for the N record of pgfplots@low@level@shape
  const waiting: Array<{ o: Open; minx: number; miny: number }> = [];
  let start = 0;
  let records = 0;
  while (start < text.length) {
    let nl = text.indexOf('\n', start);
    if (nl < 0) nl = text.length;
    const raw = text.slice(start, nl);
    start = nl + 1;
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (l.length === 0 || l.length > CAPTURE_LIMITS.line) continue;
    if (++records > CAPTURE_LIMITS.records) break;
    const sp = l.indexOf(' ');
    const tag = sp < 0 ? l : l.slice(0, sp);
    const rest = sp < 0 ? '' : l.slice(sp + 1);
    const top = open[open.length - 1];
    switch (tag) {
      case 'M':
        mark = Number(rest);
        break;
      case '<':
        depth++;
        break;
      case '>': {
        const f = rest.split(' ');
        // the axes begun in the picture that ends here wait for its node
        for (const o of open)
          if (o.depth === depth && !o.pending) {
            o.pending = { minx: pt(f[0]), miny: pt(f[1]) };
            waiting.push({ o, minx: pt(f[0]), miny: pt(f[1]) });
          }
        depth = Math.max(0, depth - 1);
        break;
      }
      case 'N': {
        const f = l.slice(2).split('|');
        if (f[1] === 'pgfplots@low@level@shape' || f[1] === 'pgfplots@low@level@shape@deprecated') {
          const w = waiting.shift();
          const m = /^\{(.*?)\}\{(.*?)\}\{(.*?)\}\{(.*?)\}\{(.*?)\}\{(.*?)\}$/.exec(f[5] ?? '');
          if (w && m) {
            const node: Affine6 = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), pt(m[5]), pt(m[6])];
            // the nested canvas → the node's box (its lower left corner at the origin) → the outer canvas
            const place = composeAffine6(node, [1, 0, 0, 1, -w.minx, -w.miny]);
            w.o.cap.place = composeAffine6(place, w.o.cap.place);
            w.o.depth = depth;
          }
        }
        break;
      }
      case 'AXUNSUPPORTED':
        out.unsupported.push(rest);
        break;
      case 'AXIS': {
        const cap: AxisCapture = { line: Number(rest), dim: 2, scales: [scaleOf(''), scaleOf(''), scaleOf('')], probes: [], place: [...ID], passes: [], marksAfter: [], inner: 0 };
        if (top) top.cap.inner++;
        open.push({ cap, depth, mark, level: open.length, pass: null, after: false, pending: null });
        break;
      }
      case 'AXL':
        if (top) {
          const f = rest.split(' ');
          top.cap.dim = f[0] === '3' ? 3 : 2;
          top.cap.scales = [scaleOf(f[1]), scaleOf(f[2]), scaleOf(f[3])];
          // records after the axis is begun are in the axis's picture (pgfplots opened it before)
          top.depth = depth;
        }
        break;
      case 'AXC':
        if (top) {
          const f = rest.split(' ').map(pt);
          for (let i = 0; i + 1 < f.length; i += 2) top.cap.probes.push([f[i]!, f[i + 1]!]);
        }
        break;
      case 'AXP':
        if (top) {
          const [n, kind] = rest.split(' ');
          top.pass = { plotnum: Number(n), paths: [], marks: [] };
          top.after = kind === 'm';
        }
        break;
      case 'AXQ':
        if (top?.pass) {
          (top.after ? top.cap.marksAfter : top.cap.passes).push(top.pass);
          top.pass = null;
        }
        break;
      case 'AXK':
        if (top?.pass) {
          const f = rest.split(' ').map(pt);
          top.pass.marks.push([f[0]!, f[1]!]);
        }
        break;
      case 'P':
        if (top?.pass && rest) top.pass.paths.push(softPath(rest));
        break;
      case 'AXE': {
        const o = open.pop();
        if (o) done.push({ cap: o.cap, mark: o.mark, level: o.level, depth: o.depth });
        break;
      }
    }
  }
  // place every axis's points on the picture's canvas
  for (const d of done) {
    // a colorbar (an axis in an axis), or an axis still in a nested picture once placed (inside a node's own picture): not on the picture's canvas
    if (d.level > 0 || d.depth !== 0) continue;
    const m = d.cap.place;
    d.cap.probes = d.cap.probes.map((p) => applyAffine6(m, p));
    for (const pass of [...d.cap.passes, ...d.cap.marksAfter]) {
      pass.marks = pass.marks.map((p) => applyAffine6(m, p));
      pass.paths = pass.paths.map((path) =>
        path.map(([k, x, y]) => {
          if (k === 'rectsize') {
            const q = applyAffine6([m[0], m[1], m[2], m[3], 0, 0], [x, y]);
            return [k, q[0], q[1]] as [string, number, number];
          }
          const q = applyAffine6(m, [x, y]);
          return [k, q[0], q[1]] as [string, number, number];
        }),
      );
    }
    if (d.mark === null) continue;
    const list = out.byMark.get(d.mark) ?? [];
    list.push(d.cap);
    out.byMark.set(d.mark, list);
  }
  return out;
}

// --- the map ---

/** T: a value in the axis's own terms (its logarithm on a log axis), or null when it has none there. */
function tOf(s: AxisScale, v: number): number | null {
  if (!Number.isFinite(v)) return null;
  if (s.mode === 'log') return v > 0 ? Math.log(v) / Math.log(s.basis) : null;
  return v;
}

const tInverse = (s: AxisScale, t: number): number => (s.mode === 'log' ? Math.pow(s.basis, t) : t);

/** The fraction of the axis (0 at the lower limit, 1 at the upper) a value is at. */
function fraction(s: AxisScale, v: number): number | null {
  const t = tOf(s, v);
  if (t === null || s.min === null || s.max === null || s.max === s.min) return null;
  return (t - s.min) / (s.max - s.min);
}

/** Whether the capture gives a map for data → canvas (an affine axis whose probes and limits were written). */
export function hasMap(cap: AxisCapture): boolean {
  const n = cap.dim === 3 ? 4 : 3;
  if (cap.probes.length < n || cap.probes.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return false;
  for (let i = 0; i < cap.dim; i++) if (cap.scales[i]!.min === null || cap.scales[i]!.max === null || cap.scales[i]!.min === cap.scales[i]!.max) return false;
  return true;
}

/** Where data (x, y[, z]) are drawn on the picture's canvas; null when a value has no place (≤ 0 on a log axis, nan). */
export function dataToCanvas(cap: AxisCapture, data: readonly number[]): Pt | null {
  if (!hasMap(cap)) return null;
  const [a, b, c, d] = cap.probes as [Pt, Pt, Pt, Pt?];
  const u = fraction(cap.scales[0], data[0]!);
  const v = fraction(cap.scales[1], data[1]!);
  if (u === null || v === null) return null;
  let x = a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]);
  let y = a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]);
  if (cap.dim === 3) {
    const w = data.length > 2 ? fraction(cap.scales[2], data[2]!) : 0;
    if (w === null || !d) return null;
    x += w * (d[0] - a[0]);
    y += w * (d[1] - a[1]);
  }
  return [x, y];
}

/** The 2d axis's fractions (u, v) at a canvas point; null for a 3d axis or a degenerate one. */
function fractionsAt(cap: AxisCapture, p: Pt): [number, number] | null {
  if (cap.dim !== 2 || !hasMap(cap)) return null;
  const [a, b, c] = cap.probes as [Pt, Pt, Pt];
  const e1: Pt = [b[0] - a[0], b[1] - a[1]];
  const e2: Pt = [c[0] - a[0], c[1] - a[1]];
  const det = e1[0] * e2[1] - e2[0] * e1[1];
  if (Math.abs(det) < 1e-9) return null;
  const q: Pt = [p[0] - a[0], p[1] - a[1]];
  return [(q[0] * e2[1] - e2[0] * q[1]) / det, (e1[0] * q[1] - q[0] * e1[1]) / det];
}

/** The data (x, y) drawn at a canvas point of a 2d axis (the inverse of dataToCanvas); null for a 3d axis. */
export function canvasToData(cap: AxisCapture, p: Pt): [number, number] | null {
  const f = fractionsAt(cap, p);
  if (!f) return null;
  const sx = cap.scales[0];
  const sy = cap.scales[1];
  return [tInverse(sx, sx.min! + f[0] * (sx.max! - sx.min!)), tInverse(sy, sy.min! + f[1] * (sy.max! - sy.min!))];
}

/** The value of one axis under a canvas point (for an edge dragged: the limit it becomes). */
export function valueAt(cap: AxisCapture, axis: 0 | 1, p: Pt): number | null {
  const d = canvasToData(cap, p);
  return d ? d[axis] : null;
}

/** How many pt on the canvas one unit of the axis's data moves, at a value (a log axis: it depends on where). */
export function ptPerUnit(cap: AxisCapture, axis: 0 | 1 | 2, at: number): number {
  if (!hasMap(cap)) return 1;
  const s = cap.scales[axis]!;
  const a = cap.probes[0]!;
  const e = cap.probes[axis + 1]!;
  const len = Math.hypot(e[0] - a[0], e[1] - a[1]) / (s.max! - s.min!);
  return s.mode === 'log' ? len / (Math.max(Math.abs(at), 1e-300) * Math.log(s.basis)) : len;
}

/** The canvas segment of an axis's lower and upper limit edges, for handles: [from, to] at the other axis's lower limit. */
export function axisEdges(cap: AxisCapture): { box: Pt[]; x: [Pt, Pt]; y: [Pt, Pt] } | null {
  if (!hasMap(cap) || cap.dim !== 2) return null;
  const [a, b, c] = cap.probes as [Pt, Pt, Pt];
  const d: Pt = [b[0] + c[0] - a[0], b[1] + c[1] - a[1]];
  return { box: [a, b, d, c], x: [a, b], y: [a, c] };
}

// --- matching the text's axes to the capture's ---

/** One inline data point: its numbers' text and where it is drawn. */
export interface DataPoint {
  /** The point's index in its source (the coordinates' order, or the table's data rows). */
  index: number;
  /** x, y (z): the number spans (null when the value is not written as a number: symbolic, a macro, a computed column). */
  nums: Array<{ span: { from: number; to: number }; text: string; value: number | null } | null>;
  /** The data as numbers, where each is one. */
  data: Array<number | null>;
  /** Where the map puts it on the canvas (null: no map, or a value without a place). */
  canvas: Pt | null;
  /** The span to delete or copy: the point's parentheses with error and meta, or the table row's line. */
  span: { from: number; to: number };
}

export type DragAxes = 'xy' | 'x' | 'y' | 'none';

export interface PlotMatch {
  plot: PlotText;
  /** The plot's index among the axis's `\addplot`s. */
  index: number;
  pass: CapPass | null;
  marks: CapPass | null;
  points: DataPoint[];
  /** Which way its points may be dragged; why not, when they may not. */
  drag: DragAxes;
  why: string | null;
  /** Whether each point's canvas place was found drawn (a mark, a path's point, a bar's end) within 0.3 pt. */
  confirmed: boolean;
  /**
   * A table read from a file (stage P5, `matchAxes`' `files`): the file as the plot names it, and
   * the plot with its table read from the file's text (its points' spans are in that text).
   */
  data?: { file: string; plot: PlotText };
}

export interface AxisMatch {
  item: Opaque;
  /** The item's mark. */
  mark: number;
  text: AxisText;
  cap: AxisCapture | null;
  /** Whether the run gives the axis's map (an affine axis with limits): edits that need the canvas. */
  mapped: boolean;
  /** Why plots are not matched one by one (loops, another number of plots drawn); null when they are. */
  plotsWhy: string | null;
  plots: PlotMatch[];
}

/** How close a point must be drawn to where the map puts it (docs/22's 0.3 pt). */
const NEAR = 0.3;

/** The data points of a plot's inline source. */
export function dataPoints(s: string, plot: PlotText): { points: DataPoint[]; unread: string | null } {
  const src = plot.source;
  const dim = plot.three ? 3 : 2;
  if (src.kind === 'coordinates') {
    const points = src.points.map((p: CoordPoint, index): DataPoint => {
      const nums = Array.from({ length: dim }, (_, i) => p.nums[i] ?? null);
      return { index, nums, data: nums.map((n) => (n && n.value !== null && Number.isFinite(n.value) ? n.value : null)), canvas: null, span: p.span };
    });
    return { points, unread: src.unread ?? (src.points.some((p) => p.nums.length !== dim) ? `points of another dimension than the plot's` : null) };
  }
  if (src.kind === 'table' && src.inline) {
    const t = src.inline;
    const points = t.rows.map((r, index): DataPoint => {
      const nums = Array.from({ length: dim }, (_, i) => {
        const col = t.cols[i];
        const c: TableCell | undefined = col === null || col === undefined ? undefined : r.cells[col];
        return c ? { span: c.span, text: c.text, value: c.value } : null;
      });
      return { index, nums, data: nums.map((n) => (n && n.value !== null && Number.isFinite(n.value) ? n.value : null)), canvas: null, span: r.line };
    });
    return { points, unread: t.unread ?? (t.cols[0] === null || t.cols[1] === null ? 'a column computed or not found' : null) };
  }
  return { points: [], unread: src.kind === 'table' ? (src.file ? `a table from a file (${src.file})` : `a table from a macro (${src.macro})`) : src.kind === 'expression' ? 'an expression' : src.kind === 'fill between' ? 'fill between' : `a source the editor does not read (${src.kind === 'other' ? src.what : ''})` };
}

/**
 * A plot whose table is read from a file (`\addplot table[…] {data.csv}`), with that table read
 * from the file's text (`readInlineTable` over the whole text, the options read in the paper's):
 * spans of its cells are offsets in `fileText`. Null for any other plot.
 */
export function fileTable(paper: string, plot: PlotText, fileText: string): PlotText | null {
  const src = plot.source;
  if (src.kind !== 'table' || !src.file) return null;
  const inline = readInlineTable(fileText, 0, fileText.length, src.options, paper);
  return { ...plot, source: { ...src, inline } };
}

/** A setting of a plot as written: its own options, then the axis's (pgfplots: the plot's win). */
function plotSetting(s: string, axis: AxisText, plot: PlotText, keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = optionText(s, plot.options, k);
    if (v !== null) return k;
  }
  for (const k of keys) if (axisOptionText(s, axis, k) !== null) return k;
  return null;
}

const BAR_KEYS = ['ybar', 'xbar', 'ybar stacked', 'xbar stacked', 'ybar interval', 'xbar interval', 'ycomb', 'xcomb', 'const plot', 'jump mark left', 'jump mark right', 'const plot mark left', 'const plot mark right', 'hist'];

/** Which way a plot's points may be dragged, from how it is drawn. */
function dragOf(s: string, axis: AxisText, plot: PlotText): { drag: DragAxes; why: string | null } {
  if (plot.three) return { drag: 'none', why: 'a 3d plot: a point dragged on the page has no depth' };
  const stacked = axisOptionText(s, axis, 'stack plots') ?? optionText(s, plot.options, 'stack plots');
  const bar = plotSetting(s, axis, plot, BAR_KEYS);
  if ((stacked !== null && stacked !== 'false') || bar?.endsWith('stacked')) return { drag: 'none', why: 'stacked plots: a point is drawn on the ones below it; edit it in the table' };
  for (const k of ['x filter', 'y filter', 'x coord trafo', 'y coord trafo', 'restrict x to domain', 'restrict y to domain', 'symbolic x coords', 'symbolic y coords', 'date coordinates in'])
    if (findOption(plot.options, k) || findOption(axis.options, k) || findOption(axis.shared, k)) return { drag: 'none', why: `${k}: the drawn place is not the written value` };
  if (bar === 'ybar' || bar === 'ycomb') return { drag: 'y', why: null };
  if (bar === 'xbar' || bar === 'xcomb') return { drag: 'x', why: null };
  if (bar) return { drag: 'none', why: `${bar}: edit its points in the table` };
  return { drag: 'xy', why: null };
}

/** The points a plot's drawing goes through, on the canvas: its marks, else its paths' points. */
function evidence(m: CapPass | null, v: CapPass | null): Pt[] {
  const out: Pt[] = [];
  if (m) out.push(...m.marks);
  if (v) {
    out.push(...v.marks);
    for (const path of v.paths)
      for (let i = 0; i < path.length; i++) {
        const [k, x, y] = path[i]!;
        if (k === 'moveto' || k === 'lineto' || k === 'curveto') out.push([x, y]);
        else if (k === 'rectcorner') {
          const size = path[i + 1];
          if (size && size[0] === 'rectsize') {
            // a bar: its four corners and its edges' middles
            const [w, h] = [size[1], size[2]];
            out.push([x, y], [x + w, y], [x, y + h], [x + w, y + h], [x + w / 2, y], [x + w / 2, y + h], [x, y + h / 2], [x + w, y + h / 2]);
          }
        }
      }
  }
  return out;
}

/** Whether every point with a place is drawn: near a mark or a path's point (bars: on a bar's end, any shift along the bars). */
function confirm(points: DataPoint[], ev: Pt[], drag: DragAxes): boolean {
  const placed = points.filter((p) => p.canvas);
  if (placed.length === 0 || ev.length === 0) return false;
  if (drag === 'y' || drag === 'x') {
    // a bar is shifted along its axis by the same amount for every point of the plot
    const along: 0 | 1 = drag === 'y' ? 0 : 1;
    const across: 0 | 1 = along === 0 ? 1 : 0;
    let shift: number | null = null;
    for (const p of placed) {
      const c = p.canvas!;
      const near = ev.filter((e) => Math.abs(e[across] - c[across]) <= NEAR);
      const fit = near.find((e) => shift === null || Math.abs(e[along] - c[along] - shift) <= NEAR);
      if (!fit) return false;
      shift ??= fit[along] - c[along];
    }
    return true;
  }
  return placed.every((p) => ev.some((e) => Math.abs(e[0] - p.canvas![0]) <= NEAR && Math.abs(e[1] - p.canvas![1]) <= NEAR));
}

/**
 * The plots drawn, matched to the text's `\addplot`s: the passes in the plot loop's order (reversed
 * for stacked plots, which pgfplots draws last first), one per plot that draws through the loop
 * (fill between draws by itself). Null when the counts differ or the order is not one of those.
 */
function passesFor(text: AxisText, cap: AxisCapture): { v: Array<CapPass | null>; m: Array<CapPass | null> } | null {
  const plots = text.plots;
  const drawing = plots.map((p) => p.source.kind !== 'fill between');
  const n = drawing.filter(Boolean).length;
  let passes = cap.passes;
  if (passes.length !== n) return null;
  const nums = passes.map((p) => p.plotnum);
  const up = nums.every((x, i) => i === 0 || x >= nums[i - 1]!);
  const down = nums.every((x, i) => i === 0 || x < nums[i - 1]!);
  if (!up && down) passes = [...passes].reverse();
  else if (!up) return null;
  const v: Array<CapPass | null> = [];
  let k = 0;
  for (const d of drawing) v.push(d ? passes[k++]! : null);
  // the marks after the axis: the pass of the same plotnum (forget plot repeats a number: only when one plot has it)
  const m: Array<CapPass | null> = v.map(() => null);
  for (const mk of cap.marksAfter) {
    const same = v.map((p, i) => (p && p.plotnum === mk.plotnum ? i : -1)).filter((i) => i >= 0);
    if (same.length === 1) m[same[0]!] = mk;
  }
  return { v, m };
}

/** The pgfplots axes of a picture matched to the run's capture (its text, as the job's capture file). */
export function matchAxes(pic: Picture, marked: MarkedPicture, capture: Uint8Array | string | null, files?: (file: string) => string | null): AxisMatch[] {
  const caps = capture === null ? null : readAxisCaptures(capture);
  const out: AxisMatch[] = [];
  for (const { item } of flatItems(pic.items)) {
    if (item.kind !== 'opaque' || item.what !== 'environment') continue;
    const axes = readAxis(pic.text, item.span);
    if (!axes) continue;
    const mark = marked.marks.findIndex((t) => t.kind === 'item' && t.item === item);
    const list = caps?.byMark.get(mark) ?? [];
    axes.forEach((text, i) => {
      const cap = list.length === axes.length ? list[i]! : null;
      const mapped = !!cap && AFFINE_AXES.has(text.env) && hasMap(cap);
      const m: AxisMatch = { item, mark, text, cap, mapped, plotsWhy: null, plots: [] };
      const passes = cap ? passesFor(text, cap) : null;
      if (text.loops) m.plotsWhy = 'plots made by a loop or a macro: each is shown';
      else if (!cap) m.plotsWhy = caps?.unsupported.length ? `the run did not report axes (${caps.unsupported.join('; ')})` : 'the run did not report this axis';
      else if (!passes) m.plotsWhy = `the run drew ${cap.passes.length} plot${cap.passes.length === 1 ? '' : 's'} where the text has ${text.plots.length}`;
      text.plots.forEach((plot, index) => {
        // a table from a file whose text is given: its rows are the points (stage P5)
        const src = plot.source;
        const fileText = src.kind === 'table' && src.file && files ? files(src.file) : null;
        const fromFile = fileText !== null ? fileTable(pic.text, plot, fileText) : null;
        const { points, unread } = fromFile ? dataPoints(fileText!, fromFile) : dataPoints(pic.text, plot);
        const pm: PlotMatch = { plot, index, pass: passes?.v[index] ?? null, marks: passes?.m[index] ?? null, points, drag: 'none', why: unread, confirmed: false, ...(fromFile && src.kind === 'table' ? { data: { file: src.file!, plot: fromFile } } : {}) };
        if (mapped && cap) for (const p of points) p.canvas = p.data.every((d, k) => d !== null || k >= cap.dim) ? dataToCanvas(cap, p.data.map((d) => d ?? 0)) : null;
        if (!unread && !m.plotsWhy && mapped) {
          const d = dragOf(pic.text, text, plot);
          pm.confirmed = confirm(points, evidence(pm.marks, pm.pass), d.drag);
          if (d.why) pm.why = d.why;
          else if (!pm.confirmed) pm.why = 'its points are not drawn where the axis puts them';
          else pm.drag = d.drag;
        } else if (!pm.why) pm.why = m.plotsWhy ?? (mapped ? null : `a ${text.env}: its map is not affine`);
        m.plots.push(pm);
      });
      out.push(m);
    });
  }
  return out;
}

/** How a report counts a picture's axes. */
export interface AxisCounts {
  axes: number;
  plots: number;
  /** Plots matched to what the run drew. */
  matched: number;
  /** Inline data points, and of those how many may be dragged. */
  points: number;
  draggable: number;
}

export function countAxes(axes: readonly AxisMatch[]): AxisCounts {
  const c: AxisCounts = { axes: axes.length, plots: 0, matched: 0, points: 0, draggable: 0 };
  for (const a of axes)
    for (const p of a.plots) {
      c.plots++;
      if (!a.plotsWhy && (p.pass || p.plot.source.kind === 'fill between')) c.matched++;
      c.points += p.points.length;
      if (p.drag !== 'none') c.draggable += p.points.filter((q) => q.canvas).length;
    }
  return c;
}
