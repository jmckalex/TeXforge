/**
 * New statements written as a person would write them (docs/22 §2.3), for the drawing tools: in
 * the picture's own manner (bare numbers or a unit, its indentation, its spacing after commas),
 * options in one bracket after the command (colour first, then the line, arrow tips, the rest),
 * a statement per path on a line of its own after the item it was drawn after, or at the end.
 * Coordinates come from canvas points through the frame in force where the statement goes, rounded
 * as a dragged point's are (§2.2): to the grid when snapping, else to the fewest decimals whose step
 * moves less than 0.3 pt. A node gets a name when something refers to it.
 */
import type { Frame, Pt } from './capture.ts';
import type { Replacement } from './edit.ts';
import { insertStatement } from './edit.ts';
import { formatNumber, fromCanvas, numbersFor, ptPerUnit, UNIT } from './geometry.ts';
import type { Coord, Item, NodeSpec, Picture, Scope } from './parse.ts';
import { children, flatItems, nodeSpecs } from './parse.ts';
import type { Shading } from './style.ts';
import { shadingEntries } from './style.ts';
import type { Node } from './parse.ts';

/** How a picture writes its statements. */
export interface Manner {
  /** '' for bare numbers (TikZ's x and y vectors), else the unit its coordinates carry. */
  unit: '' | 'cm' | 'mm' | 'pt' | 'in';
  /** One level of indentation inside the picture. */
  indent: string;
  /** What follows a comma in an option list. */
  comma: ', ' | ',';
}

function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))![0];
}

/** The manner of a picture's items (an empty picture: bare numbers, two spaces, `, `). */
export function mannerOf(pic: Picture): Manner {
  const units = new Map<string, number>();
  let spaced = 0;
  let tight = 0;
  const visit = (n: Node): void => {
    if (n.kind === 'coord' && n.form === 'xy' && n.nums) for (const x of n.nums) units.set(x.unit, (units.get(x.unit) ?? 0) + 1);
    if (n.kind === 'options' && n.list.length > 1) {
      const t = pic.text.slice(n.span.from, n.span.to);
      if (/,\s/.test(t)) spaced++;
      else tight++;
    }
    for (const c of children(n)) visit(c);
  };
  visit(pic);
  let unit: Manner['unit'] = '';
  let most = 0;
  for (const [u, n] of units) {
    if (n > most && (u === '' || u === 'cm' || u === 'mm' || u === 'pt' || u === 'in')) {
      unit = u;
      most = n;
    }
  }
  const first = pic.items[0];
  const base = pic.begin ? lineIndent(pic.text, pic.begin.from) : '';
  const inner = first ? lineIndent(pic.text, first.span.from) : `${base}  `;
  const indent = inner.startsWith(base) && inner.length > base.length ? inner.slice(base.length) : '  ';
  return { unit, indent, comma: tight > spaced ? ',' : ', ' };
}

// ---------------------------------------------------------------- the frame where a statement goes

const TRANSFORMS = new Set(['shift', 'xshift', 'yshift', 'scale', 'xscale', 'yscale', 'rotate', 'rotate around', 'x', 'y', 'z', 'cm', 'xslant', 'yslant', 'transform canvas', 'reset cm', 'shift only']);

/** Whether an item's own options change its frame (its points are then no guide to the frame around it). */
export function transforms(item: Item): boolean {
  const lists = item.kind === 'statement' ? [item.ops.find((o) => o.kind === 'options'), ...nodeSpecs(item).flatMap((n) => [n.options, n.options2])] : item.kind === 'scope' ? [item.options] : [];
  return lists.some((l) => l && l.kind === 'options' && l.list.some((o) => TRANSFORMS.has(o.key)));
}

const LENGTH = /^(-?[\d.]+)\s*(pt|cm|mm|in|bp|pc|dd|cc)$/;

/**
 * A container's frame from its options alone (an empty picture: no point to learn it from): TikZ's
 * defaults (1 cm vectors, no shift), with `scale`, `x` and `y` of the picture's options. Null for
 * other transformations, which only a typeset point can tell.
 */
export function frameOfOptions(text: string, owner: Picture | Scope): Frame | null {
  let scale = 1;
  let x = UNIT.cm!;
  let y = UNIT.cm!;
  for (const o of owner.options?.list ?? []) {
    if (!TRANSFORMS.has(o.key)) continue;
    const v = o.value ? text.slice(o.value.from, o.value.to).trim() : '';
    if (o.key === 'scale' && /^-?[\d.]+$/.test(v)) scale = Number(v);
    else if ((o.key === 'x' || o.key === 'y') && LENGTH.test(v)) {
      const m = LENGTH.exec(v)!;
      const len = Number(m[1]) * UNIT[m[2]!]!;
      if (o.key === 'x') x = len;
      else y = len;
    } else return null;
  }
  return [scale, 0, 0, scale, 0, 0, x, 0, 0, y];
}

// ---------------------------------------------------------------- numbers

/** A coordinate's text for a canvas point: `(1.5,2)` (or `(1.5cm,2cm)`), rounded to `step` in its unit when given. */
export function coordText(frame: Frame, canvas: Pt, unit: Manner['unit'], step: number | null = null): string | null {
  const local = fromCanvas(frame, canvas);
  if (!local) return null;
  const probe: Coord = { kind: 'coord', span: { from: 0, to: 0 }, inner: { from: 0, to: 0 }, rel: '', form: 'xy', nums: [{ span: { from: 0, to: 0 }, value: 0, unit }, { span: { from: 0, to: 0 }, value: 0, unit }] };
  const nums = numbersFor(frame, probe, local);
  if (!nums) return null;
  const s = nums.map((v, i) => {
    const per = ptPerUnit(frame, probe, i as 0 | 1);
    const r = step && step > 0 ? Math.round(v / step) * step : v;
    return formatNumber(r, per) + unit;
  });
  return `(${s[0]},${s[1]})`;
}

/** A length (a radius) for `pt` canvas points, in the frame's x unit (bare) or `unit`, rounded as coordinates are. */
export function lengthText(frame: Frame, pt: number, unit: Manner['unit'], step: number | null = null, axis: 0 | 1 = 0): string {
  const scale = Math.sqrt(Math.abs(frame[0] * frame[3] - frame[1] * frame[2])) || 1;
  const per = (unit === '' ? (axis === 0 ? Math.hypot(frame[6], frame[7]) : Math.hypot(frame[8], frame[9])) : UNIT[unit]!) * scale;
  const v = Math.abs(pt) / per;
  const r = step && step > 0 ? Math.max(step, Math.round(v / step) * step) : v;
  return formatNumber(r, per) + unit;
}

// ---------------------------------------------------------------- styles

/** A new shape's style, as the style panel holds it: TikZ's own words, null for TikZ's default. */
export interface DrawStyle {
  color?: string | null;
  width?: string | null;
  dash?: string | null;
  arrows?: string | null;
  fill?: string | null;
  pattern?: string | null;
  patternColor?: string | null;
  shading?: Shading | null;
  opacity?: string | null;
  corners?: string | null;
  /** A node's shape (rectangle, the default, is left out), with a polygon's sides or a star's points. */
  shape?: string | null;
  sides?: string | null;
  innerSep?: string | null;
  minSize?: string | null;
  /** A node's `text width` and `align` (a new node typed with a line break gets `align=center`). */
  textWidth?: string | null;
  align?: string | null;
}

/** A style's options for a path (`kind: 'path'`) or a node: colour first, then the line, arrow tips, the rest. */
export function styleOptions(style: DrawStyle, kind: 'path' | 'node'): string[] {
  const out: string[] = [];
  if (kind === 'node') {
    if (style.shape && style.shape !== 'rectangle') {
      out.push(style.shape);
      if (style.sides && (style.shape === 'regular polygon' || style.shape === 'star')) out.push(`${style.shape === 'star' ? 'star points' : 'regular polygon sides'}=${style.sides}`);
    }
    out.push(style.color ? `draw=${style.color}` : 'draw');
  } else if (style.color) out.push(style.color);
  if (style.width) out.push(style.width);
  if (style.dash && style.dash !== 'solid') out.push(style.dash);
  if (kind === 'path' && style.arrows) out.push(style.arrows);
  if (style.fill) out.push(`fill=${style.fill}`);
  if (style.pattern) {
    out.push(`pattern=${style.pattern}`);
    if (style.patternColor) out.push(`pattern color=${style.patternColor}`);
  }
  if (style.shading) out.push(...(shadingEntries(style.shading) ?? []));
  if (style.opacity && Number(style.opacity) < 1) out.push(`opacity=${style.opacity}`);
  if (style.corners && style.corners !== 'sharp corners') out.push(style.corners);
  if (kind === 'node' && style.innerSep) out.push(`inner sep=${style.innerSep}`);
  if (kind === 'node' && style.minSize) out.push(`minimum size=${style.minSize}`);
  if (kind === 'node' && style.textWidth) out.push(`text width=${style.textWidth}`);
  if (kind === 'node' && style.align) out.push(`align=${style.align}`);
  return out;
}

const bracket = (opts: readonly string[], m: Manner): string => (opts.length ? `[${opts.join(m.comma)}]` : '');

// ---------------------------------------------------------------- the statements

/** A line or an arrow: `\draw[->] (a) -- (b);` (each end a coordinate's text: `(1,2)`, `(A)`, `(A.east)`). */
export function lineStatement(a: string, b: string, style: DrawStyle, m: Manner): string {
  return `\\draw${bracket(styleOptions(style, 'path'), m)} ${a} -- ${b};`;
}

/** A rectangle from corner to corner. */
export function rectangleStatement(a: string, b: string, style: DrawStyle, m: Manner): string {
  return `\\draw${bracket(styleOptions(style, 'path'), m)} ${a} rectangle ${b};`;
}

/** A circle (`ry` null) or an ellipse round a centre: `circle [radius=r]`, `ellipse [x radius=a, y radius=b]`. */
export function ellipseStatement(centre: string, rx: string, ry: string | null, style: DrawStyle, m: Manner): string {
  const shape = ry === null ? `circle [radius=${rx}]` : `ellipse [x radius=${rx}${m.comma}y radius=${ry}]`;
  return `\\draw${bracket(styleOptions(style, 'path'), m)} ${centre} ${shape};`;
}

/** A point of a pen's path, with the controls of the curves into and out of it (absent: a corner). */
export interface PenPoint {
  at: string;
  in?: string;
  out?: string;
}

/**
 * A pen's path: `--` between corners, `.. controls (c1) and (c2) ..` where either end has a control,
 * `-- cycle` to close (a closing curve ends on the first point, then `-- cycle`).
 */
export function penStatement(points: readonly PenPoint[], closed: boolean, style: DrawStyle, m: Manner): string {
  const seg = (a: PenPoint, b: PenPoint): string => (a.out || b.in ? ` .. controls ${a.out ?? a.at} and ${b.in ?? b.at} .. ${b.at}` : ` -- ${b.at}`);
  let body = points[0]!.at;
  for (let i = 1; i < points.length; i++) body += seg(points[i - 1]!, points[i]!);
  if (closed && points.length > 2) {
    const last = points[points.length - 1]!;
    const first = points[0]!;
    body += last.out || first.in ? `${seg(last, first)} -- cycle` : ' -- cycle';
  }
  return `\\draw${bracket(styleOptions(style, 'path'), m)} ${body};`;
}

/** A node: `\node[draw] (name) at (x,y) {text};`. */
export function nodeStatement(at: string, text: string, style: DrawStyle, m: Manner, name: string | null = null): string {
  return `\\node${bracket(styleOptions(style, 'node'), m)}${name ? ` (${name})` : ''} at ${at} {${text}};`;
}

/** How an edge goes from node to node. */
export type EdgeRoute = '--' | '-|' | '|-' | 'bend left' | 'bend right';
export const EDGE_ROUTES: readonly EdgeRoute[] = ['--', '-|', '|-', 'bend left', 'bend right'];

/** An edge between two nodes: `\draw[->] (a) -- (b);`, `-|`, `|-`, or `to[bend left]`. */
export function edgeStatement(a: string, b: string, route: EdgeRoute, style: DrawStyle, m: Manner): string {
  const how = route === 'bend left' || route === 'bend right' ? `to[${route}]` : route;
  return `\\draw${bracket(styleOptions(style, 'path'), m)} ${a} ${how} ${b};`;
}

/**
 * A new statement on a line of its own: after `after` (in its container, at its indentation), or
 * at the end of the picture.
 */
export function insertNew(pic: Picture, statement: string, after: Item | null): Replacement[] {
  if (!after) return insertStatement(pic, statement, null);
  return [{ from: after.span.to, to: after.span.to, insert: `\n${lineIndent(pic.text, after.span.from)}${statement}` }];
}

// ---------------------------------------------------------------- names

/** Every node name the picture gives (`(a)` of a node or coordinate). */
export function namesIn(pic: Picture): Set<string> {
  const out = new Set<string>();
  for (const { item } of flatItems(pic.items)) if (item.kind === 'statement') for (const n of nodeSpecs(item)) if (n.name) out.add(n.name.text);
  return out;
}

/** A name proposed from a node's text (`idle`, `x1`), else `n1`, `n2`, … not taken. */
export function proposeName(text: string, taken: ReadonlySet<string>): string {
  // the first word of the text itself, else a command's name (`$\\alpha$`)
  const words = [...text.matchAll(/(\\?)([A-Za-z][A-Za-z0-9]*)/g)];
  const pick = words.find((w) => w[1] === '') ?? words[0];
  const word = pick ? pick[2]!.slice(0, 12).toLowerCase() : '';
  if (word && !taken.has(word)) return word;
  for (let n = 1; ; n++) if (!taken.has(`${word || 'n'}${n}`)) return `${word || 'n'}${n}`;
}

/**
 * A name for a node that has none, so that an edge can refer to it: the name and the replacement
 * writing it (after the node's options, before its `at`). Null when it has one already.
 */
export function nameNode(pic: Picture, spec: NodeSpec, taken: ReadonlySet<string> = namesIn(pic)): { name: string; reps: Replacement[] } | null {
  if (spec.name) return null;
  const name = proposeName(spec.text ? pic.text.slice(spec.text.inner.from, spec.text.inner.to) : '', taken);
  if (spec.options) return { name, reps: [{ from: spec.options.span.to, to: spec.options.span.to, insert: ` (${name})` }] };
  if (spec.wordSpan) return { name, reps: [{ from: spec.wordSpan.to, to: spec.wordSpan.to, insert: ` (${name})` }] };
  return { name, reps: [{ from: spec.span.from, to: spec.span.from, insert: `(${name}) ` }] };
}
