/**
 * Transformations (docs/22 §5, "Rotate, scale, slant, with handles"; §8 stage 6): an item's,
 * a scope's or the picture's `rotate=`, `scale=`, `xscale`/`yscale`, `shift`/`xshift`/`yshift`,
 * `rotate around`, `scale around`, the slants and `cm` read into matrices, and edits that set them
 * as a handle would: rotate by an angle about a point, scale about a point, shift by a distance.
 *
 * TikZ applies an option list's transformations in order, each before the ones already in force
 * (pgf concatenates on the coordinates' side): `[shift={(1,0)}, rotate=30]` rotates the
 * coordinates, then shifts them. A handle acts on the canvas after everything the owner already
 * does, so its transformation goes before the owner's first transformation key, or is merged into
 * that key when it is of the same kind about the same point (`rotate=30` dragged on by 15° about
 * the origin becomes `rotate=45`), as a person would write it.
 *
 * The edits work in the frame in force before the owner's options (`outer`: pgf's matrix there,
 * with TikZ's x and y vectors), which the capture gives (`frameBefore`): a handle's canvas
 * rotation about c is the rotation about outer⁻¹(c) inside, when that frame keeps angles.
 */
import type { CapToken, Frame, Pt } from './capture.ts';
import type { Replacement } from './edit.ts';
import { moveVertex, optionsOf } from './edit.ts';
import { formatNumber, UNIT } from './geometry.ts';
import { insertBefore, insertLast, removeEntries, removeEntry, separatorOf, tidy } from './layout.ts';
import type { ItemMatch, PictureMatch } from './match.ts';
import { expectedTokens } from './match.ts';
import type { Item, NodeSpec, Num, Option, Options, Picture, Scope, Span, Statement } from './parse.ts';
import { flatItems } from './parse.ts';

/** pgf's order: x' = a x + c y + e, y' = b x + d y + f (a Frame's first six numbers). */
export type Affine = readonly [number, number, number, number, number, number];
export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];
/** TikZ's x and y vectors when nothing sets them: 1 cm along each axis. */
export const DEFAULT_VECTORS: readonly [number, number, number, number] = [UNIT.cm!, 0, 0, UNIT.cm!];

/** m after n: the point goes through n first (pgf's concatenation of a new transformation onto m). */
export function compose(m: Affine, n: Affine): Affine {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

export function invert(m: Affine): Affine | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export const applyAffine = (m: Affine, p: Pt): Pt => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
export const affineOf = (f: Frame | readonly number[]): Affine => [f[0]!, f[1]!, f[2]!, f[3]!, f[4]!, f[5]!];
/** A frame made of a matrix and TikZ's vectors. */
export const frameOf = (m: Affine, vectors: readonly number[] = DEFAULT_VECTORS): Frame => [m[0], m[1], m[2], m[3], m[4], m[5], vectors[0]!, vectors[1]!, vectors[2]!, vectors[3]!];
export const translation = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
export function rotation(deg: number): Affine {
  const t = (deg * Math.PI) / 180;
  // exact at the quarter turns, as pgf's table of sines is
  const r = (v: number): number => (Math.abs(v) < 1e-15 ? 0 : v);
  return [r(Math.cos(t)), r(Math.sin(t)), r(-Math.sin(t)), r(Math.cos(t)), 0, 0];
}
export const scaling = (sx: number, sy: number = sx): Affine => [sx, 0, 0, sy, 0, 0];
/** m about a point: shift to it, m, shift back. */
export const about = (m: Affine, c: Pt): Affine => compose(translation(c[0], c[1]), compose(m, translation(-c[0], -c[1])));

// ------------------------------------------------------------------ reading

export type TransformKind = 'shift' | 'xshift' | 'yshift' | 'rotate' | 'rotate around' | 'scale' | 'xscale' | 'yscale' | 'scale around' | 'xslant' | 'yslant' | 'cm' | 'reset cm' | 'shift only';

const KINDS: ReadonlySet<string> = new Set(['shift', 'xshift', 'yshift', 'rotate', 'rotate around', 'scale', 'xscale', 'yscale', 'scale around', 'xslant', 'yslant', 'cm', 'reset cm', 'shift only']);

/** A coordinate written in an option's value (`shift={(1,2)}`, `rotate around={30:(1,0.5)}`). */
export interface PointText {
  /** With the parentheses. */
  span: Span;
  form: 'xy' | 'polar' | 'other';
  /** x and y, or angle and radius, when both are plain numbers (bare or with a unit). */
  nums?: [Num, Num];
}

export interface TransformKey {
  option: Option;
  kind: TransformKind;
  /** What it concatenates, in pt; null when its value is not plain numbers (an expression, a macro, a node's name) or it resets the matrix. */
  matrix: Affine | null;
  /** The angle (rotate, rotate around), the factor (the scales, the slants), the distance in pt (xshift, yshift). */
  value?: number;
  /** Where that number is written (for the around keys, the part before the colon). */
  valueSpan?: Span;
  /** The coordinate of shift, cm and the around keys. */
  point?: PointText;
  /** That coordinate in pt (TikZ's vectors applied): shift's vector, the around keys' centre. */
  at?: Pt;
}

export interface Transforms {
  /** The owner's own option list (the one handles write in), and where a new one would go. */
  list: Options | undefined;
  at: number;
  keys: TransformKey[];
  /** The product of the keys in order; null when one of them cannot be computed. */
  matrix: Affine | null;
}

const NUMBER = /^([-+]?(?:\d+\.?\d*|\.\d+))\s*(pt|cm|mm|in|ex|em|bp|pc|sp|dd|cc)?$/;

/** A number in text[from, to), trimmed (parse.ts's own `numberIn`, which it does not export). */
function numberIn(text: string, from: number, to: number): Num | null {
  while (from < to && /\s/.test(text[from]!)) from++;
  while (to > from && /\s/.test(text[to - 1]!)) to--;
  const m = NUMBER.exec(text.slice(from, to));
  return m ? { span: { from, to }, value: Number(m[1]), unit: m[2] ?? '' } : null;
}

/** A plain number with no unit. */
function plain(text: string, sp: Span): number | null {
  const n = numberIn(text, sp.from, sp.to);
  return n && n.unit === '' ? n.value : null;
}

/** A dimension: a number with a unit TeX knows in pt, or a bare number (pgf's mathematics reads it in pt). */
function dimension(text: string, sp: Span): number | null {
  const n = numberIn(text, sp.from, sp.to);
  if (!n) return null;
  if (n.unit === '') return n.value;
  const u = UNIT[n.unit];
  return u === undefined ? null : n.value * u;
}

/** The first coordinate in text[from, to). */
export function pointIn(text: string, from: number, to: number): PointText | null {
  const open = text.indexOf('(', from);
  if (open < 0 || open >= to) return null;
  let depth = 0;
  let close = -1;
  for (let k = open; k < to; k++) {
    const c = text[k];
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) {
      close = k;
      break;
    }
  }
  if (close < 0) return null;
  const inner = text.slice(open + 1, close);
  const p: PointText = { span: { from: open, to: close + 1 }, form: 'other' };
  const comma = inner.indexOf(',');
  const colon = inner.indexOf(':');
  if (comma >= 0 && inner.indexOf(',', comma + 1) < 0 && colon < 0) {
    const a = numberIn(text, open + 1, open + 1 + comma);
    const b = numberIn(text, open + 2 + comma, close);
    if (a && b) Object.assign(p, { form: 'xy', nums: [a, b] });
  } else if (colon >= 0 && comma < 0) {
    const a = numberIn(text, open + 1, open + 1 + colon);
    const b = numberIn(text, open + 2 + colon, close);
    if (a && b && a.unit === '') Object.assign(p, { form: 'polar', nums: [a, b] });
  }
  return p;
}

/** What a coordinate's numbers mean in pt, through TikZ's x and y vectors (bare numbers) or their units. */
export function pointValue(p: PointText, vectors: readonly number[] = DEFAULT_VECTORS): Pt | null {
  if (!p.nums) return null;
  const [a, b] = p.nums;
  const [xx, xy, yx, yy] = vectors as [number, number, number, number];
  const u = (n: Num): number | null => (n.unit === '' ? 1 : (UNIT[n.unit] ?? null));
  if (p.form === 'xy') {
    const ua = u(a);
    const ub = u(b);
    if (ua === null || ub === null) return null;
    const x: Pt = a.unit === '' ? [a.value * xx, a.value * xy] : [a.value * ua, 0];
    const y: Pt = b.unit === '' ? [b.value * yx, b.value * yy] : [0, b.value * ub];
    return [x[0] + y[0], x[1] + y[1]];
  }
  const t = (a.value * Math.PI) / 180;
  const ub = u(b);
  if (ub === null) return null;
  if (b.unit !== '') return [Math.cos(t) * b.value * ub, Math.sin(t) * b.value * ub];
  return [Math.cos(t) * b.value * xx + Math.sin(t) * b.value * yx, Math.cos(t) * b.value * xy + Math.sin(t) * b.value * yy];
}

/** The value of an option without the braces round it. */
function unbraced(text: string, sp: Span): Span {
  if (text[sp.from] === '{' && text[sp.to - 1] === '}') return { from: sp.from + 1, to: sp.to - 1 };
  return sp;
}

/** One option read as a transformation; null when it is not one. */
export function transformKey(text: string, o: Option, vectors: readonly number[] = DEFAULT_VECTORS): TransformKey | null {
  if (!KINDS.has(o.key)) return null;
  const kind = o.key as TransformKind;
  const k: TransformKey = { option: o, kind, matrix: null };
  if (kind === 'reset cm' || kind === 'shift only') return k;
  if (!o.value) return k;
  const v = unbraced(text, o.value);
  switch (kind) {
    case 'rotate':
    case 'scale':
    case 'xscale':
    case 'yscale':
    case 'xslant':
    case 'yslant': {
      const n = plain(text, v);
      if (n === null) return k;
      k.value = n;
      k.valueSpan = numberIn(text, v.from, v.to)!.span;
      k.matrix = kind === 'rotate' ? rotation(n) : kind === 'scale' ? scaling(n) : kind === 'xscale' ? scaling(n, 1) : kind === 'yscale' ? scaling(1, n) : kind === 'xslant' ? [1, 0, n, 1, 0, 0] : [1, n, 0, 1, 0, 0];
      return k;
    }
    case 'xshift':
    case 'yshift': {
      const d = dimension(text, v);
      if (d === null) return k;
      k.value = d;
      k.valueSpan = numberIn(text, v.from, v.to)!.span;
      k.matrix = kind === 'xshift' ? translation(d, 0) : translation(0, d);
      return k;
    }
    case 'shift': {
      const p = pointIn(text, v.from, v.to);
      if (!p) return k;
      k.point = p;
      const at = pointValue(p, vectors);
      if (at && text.slice(v.from, p.span.from).trim() === '' && text.slice(p.span.to, v.to).trim() === '') {
        k.at = at;
        k.matrix = translation(at[0], at[1]);
      }
      return k;
    }
    case 'rotate around':
    case 'scale around': {
      const colon = text.indexOf(':', v.from);
      if (colon < 0 || colon >= v.to) return k;
      const n = numberIn(text, v.from, colon);
      const p = pointIn(text, colon + 1, v.to);
      if (!p) return k;
      k.point = p;
      if (!n || n.unit !== '') return k;
      k.value = n.value;
      k.valueSpan = n.span;
      const at = pointValue(p, vectors);
      if (!at) return k;
      k.at = at;
      k.matrix = about(kind === 'rotate around' ? rotation(n.value) : scaling(n.value), at);
      return k;
    }
    case 'cm': {
      const parts = text.slice(v.from, v.to).split(',');
      const p = pointIn(text, v.from, v.to);
      if (parts.length < 5 || !p) return k;
      k.point = p;
      const ns = parts.slice(0, 4).map((s) => (NUMBER.test(s.trim()) && !/[a-z]/.test(s) ? Number(s.trim()) : NaN));
      const at = pointValue(p, vectors);
      if (ns.some((x) => !Number.isFinite(x)) || !at) return k;
      k.at = at;
      k.matrix = [ns[0]!, ns[1]!, ns[2]!, ns[3]!, at[0], at[1]];
      return k;
    }
  }
  return k;
}

/**
 * An owner's own transformations: those of the option list a handle writes in (a statement's
 * bracket after its command, a node's, a scope's, the picture's), in order, with their product.
 */
export function transformsOf(text: string, owner: Statement | NodeSpec | Scope | Picture, vectors: readonly number[] = DEFAULT_VECTORS): Transforms {
  const { list, at } = optionsOf(owner);
  const keys = (list?.list ?? []).map((o) => transformKey(text, o, vectors)).filter((k): k is TransformKey => k !== null);
  let matrix: Affine | null = IDENTITY;
  for (const k of keys) matrix = matrix && k.matrix ? compose(matrix, k.matrix) : null;
  return { list, at, keys, matrix };
}

// ------------------------------------------------------------------ frames from the capture

/** The match of an item (by identity, or by kind and span: a tree parsed again from the same text). */
export function itemMatchOf(pm: PictureMatch, item: Item): ItemMatch | undefined {
  return pm.items.find((m) => m.item === item) ?? pm.items.find((m) => m.item.kind === item.kind && m.item.span.from === item.span.from && m.item.span.to === item.span.to);
}

/** The first token the run recorded for an item (its first statement's), with the item's match. */
function firstToken(pm: PictureMatch, item: Item): CapToken | null {
  return itemMatchOf(pm, item)?.statements[0]?.tokens[0] ?? null;
}

/** The scopes from `outer` (included) down to the one an item is directly in. */
function chainTo(pic: Picture, outer: Scope | Picture, item: Item): Array<Scope | Picture> | null {
  const flat = flatItems(pic.items);
  const entry = flat.find((x) => x.item === item || (x.item.kind === item.kind && x.item.span.from === item.span.from && x.item.span.to === item.span.to));
  if (!entry) return null;
  if (outer.kind === 'picture') return [outer, ...entry.scopes];
  const k = entry.scopes.findIndex((s) => s.span.from === outer.span.from && s.span.to === outer.span.to);
  return k < 0 ? null : entry.scopes.slice(k);
}

/**
 * The frame in force just before an owner's own options: pgf's matrix there, with TikZ's vectors
 * as they are inside it (what its options' coordinates are read with). From the capture: a
 * statement's first token; for a scope or the picture, the first statement inside that the run
 * recorded, with the transformations of the scopes on the way taken off. Null when there is none
 * or a transformation on the way cannot be computed.
 */
export function frameBefore(pm: PictureMatch, pic: Picture, owner: Item | Picture): Frame | null {
  if (owner.kind === 'statement' || owner.kind === 'opaque') {
    const m = itemMatchOf(pm, owner);
    const cap = m?.statements[0];
    const t = cap?.tokens[0];
    if (!t) return owner.kind === 'opaque' ? frameAround(pm, pic, owner) : null;
    let vectors = t.frame.slice(6);
    if (owner.kind === 'statement' && owner.ops[0]?.kind === 'options' && owner.whole) {
      const j = expectedTokens(owner).findIndex((w) => w.op === 0);
      const after = cap.tokens[j + 1];
      if (after) vectors = after.frame.slice(6);
    }
    return frameOf(affineOf(t.frame), vectors);
  }
  const container = owner;
  const inside = flatItems(container.items).map((x) => x.item);
  // statements first: a shown item's first record may be inside a scope of its own (a \foreach's body)
  for (const item of [...inside.filter((it) => it.kind === 'statement'), ...inside.filter((it) => it.kind === 'opaque')]) {
    const t = firstToken(pm, item);
    if (!t) continue;
    const chain = chainTo(pic, container, item);
    if (!chain) return null;
    let within: Affine | null = IDENTITY;
    for (const s of chain) {
      const tr = transformsOf(pic.text, s, t.frame.slice(6));
      within = within && tr.matrix ? compose(within, tr.matrix) : null;
    }
    const inv = within ? invert(within) : null;
    if (!inv) return null;
    return frameOf(compose(affineOf(t.frame), inv), t.frame.slice(6));
  }
  return null;
}

/** The frame inside the container an item is in (for an item the run recorded nothing of). */
function frameAround(pm: PictureMatch, pic: Picture, item: Item): Frame | null {
  const scope = flatItems(pic.items).find((x) => x.item === item || (x.item.kind === item.kind && x.item.span.from === item.span.from))?.scopes.at(-1) ?? pic;
  return frameInside(pm, pic, scope);
}

/** The frame inside a scope or the picture: the frame before it with its own transformations. */
export function frameInside(pm: PictureMatch, pic: Picture, container: Scope | Picture): Frame | null {
  const f = frameBefore(pm, pic, container);
  if (!f) return null;
  const tr = transformsOf(pic.text, container, f.slice(6));
  return tr.matrix ? frameOf(compose(affineOf(f), tr.matrix), f.slice(6)) : null;
}

// ------------------------------------------------------------------ writing

/** Whether a 2×2 part is a rotation times a positive factor (keeps angles); its sign of orientation. */
function similarity(m: Affine): { scale: number; flip: boolean } | null {
  const [a, b, c, d] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return null;
  const flip = det < 0;
  // a rotation-scale: a = d, b = -c; with a reflection: a = -d, b = c
  const tol = 1e-6 * Math.max(1, Math.hypot(a, b, c, d));
  const ok = flip ? Math.abs(a + d) < tol && Math.abs(b - c) < tol : Math.abs(a - d) < tol && Math.abs(b + c) < tol;
  return ok ? { scale: Math.sqrt(Math.abs(det)), flip } : null;
}

/** An angle in (-180, 180]. */
export function normalAngle(deg: number): number {
  let a = deg % 360;
  if (a <= -180) a += 360;
  if (a > 180) a -= 360;
  return Math.abs(a) < 1e-9 ? 0 : a;
}

/** A number cut to `d` decimals at most, without trailing zeros. */
function fixed(v: number, d: number): string {
  const s = v.toFixed(d).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

/** A point in pt (inside the frame) as TikZ's bare numbers, each with the decimals its unit on the canvas needs (0.1 pt). */
function writePoint(local: Pt, outer: Frame, limit = 0.1): string | null {
  const [, , , , , , xx, xy, yx, yy] = outer;
  const det = xx * yy - yx * xy;
  if (Math.abs(det) < 1e-12) return null;
  const u = (yy * local[0] - yx * local[1]) / det;
  const v = (-xy * local[0] + xx * local[1]) / det;
  const scale = Math.sqrt(Math.abs(outer[0] * outer[3] - outer[1] * outer[2])) || 1;
  return `(${formatNumber(u, Math.hypot(xx, xy) * scale, limit)},${formatNumber(v, Math.hypot(yx, yy) * scale, limit)})`;
}

/** The decimals of an angle whose step moves less than 0.3 pt at `radius` pt. */
const angleText = (deg: number, radius: number): string => formatNumber(deg, Math.max(1, (radius * Math.PI) / 180));
const factorText = (s: number, radius: number): string => formatNumber(s, Math.max(1, radius));

/** Put a transformation's entry first among the owner's transformations (a list made when there is none). */
function prepend(text: string, tr: Transforms, entry: string): Replacement[] {
  const lead = tr.keys[0];
  if (lead && tr.list) return [insertBefore(text, tr.list, lead.option, entry)];
  if (tr.list) return [insertLast(text, tr.list, entry)];
  return [{ from: tr.at, to: tr.at, insert: `[${entry}]` }];
}

/**
 * A statement whose option list is a node's: `\node`, `\coordinate`, and `\matrix`, whose options
 * are its matrix node's. TikZ applies a node's own transformations after placing it, in the node's
 * frame (the translation to its place, without the transformations in force unless `transform
 * shape`), so `rotate around={θ:(c)}` written there turns about c counted from the node, not from the
 * picture's origin. Such an owner turns and scales by rotateNode and scaleNodeAbout.
 */
export const isNodeStatement = (st: Statement): boolean => st.command === 'node' || st.command === 'coordinate' || st.command === 'matrix';
const isNodeOwner = (owner: Statement | NodeSpec | Scope | Picture): boolean => owner.kind === 'nodespec' || (owner.kind === 'statement' && isNodeStatement(owner));

export interface HandleOptions {
  /** The owner's size in pt on the canvas (half its box's diagonal): how many decimals an angle or a factor needs to move less than 0.3 pt. Default 100. */
  radius?: number;
}

/**
 * Rotate an owner (a path statement, a scope, the picture) by `angle` degrees anticlockwise on
 * the canvas about the canvas point `centre`: `rotate=` about the origin of its frame, else
 * `rotate around={θ:(x,y)}`, merged into a leading key of the same kind about the same point.
 * `outer` is the frame before the owner's options (`frameBefore`). Null for a node or a matrix
 * (rotateNode: isNodeStatement), or when that frame does not keep angles (a scale of x other than y
 * on the way).
 */
export function rotateAbout(text: string, owner: Statement | Scope | Picture, angle: number, centre: Pt, outer: Frame, o: HandleOptions = {}): Replacement[] | null {
  if (isNodeOwner(owner)) return null;
  const P = affineOf(outer);
  const inv = invert(P);
  const sim = similarity(P);
  if (!inv || !sim) return null;
  const local = normalAngle(sim.flip ? -angle : angle);
  if (local === 0) return [];
  const c = applyAffine(inv, centre);
  const radius = (o.radius ?? 100) / sim.scale;
  const tr = transformsOf(text, owner, outer.slice(6));
  const lead = tr.keys[0];
  const atOrigin = Math.hypot(c[0], c[1]) < 0.01;
  const sameCentre = lead?.kind === 'rotate around' && lead.at && lead.valueSpan && Math.hypot(lead.at[0] - c[0], lead.at[1] - c[1]) < 0.05;
  if ((atOrigin && lead?.kind === 'rotate' && lead.valueSpan) || sameCentre) {
    const sum = normalAngle(lead!.value! + local);
    if (sum === 0) return [removeEntry(tr.list!, lead!.option)];
    return tidy(text, [{ ...lead!.valueSpan!, insert: angleText(sum, radius) }]);
  }
  if (atOrigin) return prepend(text, tr, `rotate=${angleText(local, radius)}`);
  const p = writePoint(c, outer);
  return p ? prepend(text, tr, `rotate around={${angleText(local, radius)}:${p}}`) : null;
}

/** The leading scale keys of an owner (scale, xscale, yscale about the origin): their product's factors. */
function leadingScales(tr: Transforms): { keys: TransformKey[]; x: number; y: number } {
  const keys: TransformKey[] = [];
  let x = 1;
  let y = 1;
  for (const k of tr.keys) {
    if (!k.matrix || (k.kind !== 'scale' && k.kind !== 'xscale' && k.kind !== 'yscale')) break;
    keys.push(k);
    x *= k.matrix[0];
    y *= k.matrix[3];
  }
  return { keys, x, y };
}

/**
 * Scale an owner (a path statement, a scope, the picture) about the canvas point `centre`, by `sx`
 * and `sy` along the axes of the frame before its options (the canvas's, unless a scope on the
 * way turns it). About the frame's origin: `scale=` (or `xscale=`, `yscale=`), merged with leading
 * scale keys; about another point: `scale around={s:(x,y)}`, merged with a leading one about the
 * same point; unequal factors about a point: `shift={(…)}, xscale=…, yscale=…`. Null for a node or
 * a matrix (scaleNodeAbout), a factor of 0, or a singular frame.
 */
export function scaleAbout(text: string, owner: Statement | Scope | Picture, sx: number, sy: number, centre: Pt, outer: Frame, o: HandleOptions = {}): Replacement[] | null {
  if (isNodeOwner(owner) || sx === 0 || sy === 0 || !Number.isFinite(sx) || !Number.isFinite(sy)) return null;
  const P = affineOf(outer);
  const inv = invert(P);
  if (!inv) return null;
  if (Math.abs(sx - 1) < 1e-9 && Math.abs(sy - 1) < 1e-9) return [];
  const c = applyAffine(inv, centre);
  const scale = Math.sqrt(Math.abs(P[0] * P[3] - P[1] * P[2])) || 1;
  const radius = (o.radius ?? 100) / scale;
  const tr = transformsOf(text, owner, outer.slice(6));
  const atOrigin = Math.hypot(c[0], c[1]) < 0.01;
  const uniform = Math.abs(sx - sy) < 1e-9;
  if (atOrigin) {
    const run = leadingScales(tr);
    const X = Number(factorText(run.x * sx, radius));
    const Y = Number(factorText(run.y * sy, radius));
    const one = (v: number): boolean => Math.abs(v - 1) < 1e-9;
    const entries = Math.abs(X - Y) < 1e-9 ? (one(X) ? [] : [`scale=${factorText(X, radius)}`]) : [...(one(X) ? [] : [`xscale=${factorText(X, radius)}`]), ...(one(Y) ? [] : [`yscale=${factorText(Y, radius)}`])];
    if (run.keys.length === 0) return entries.length ? prepend(text, tr, entries.join(tr.list ? separatorOf(text, tr.list) : ', ')) : [];
    const list = tr.list!;
    if (entries.length === 0) return removeEntries(list, run.keys.map((k) => k.option));
    const first = run.keys[0]!;
    // one key of the same kind: only its number changes
    if (run.keys.length === 1 && entries.length === 1 && entries[0]!.startsWith(`${first.kind}=`) && first.valueSpan) return tidy(text, [{ ...first.valueSpan, insert: entries[0]!.slice(first.kind.length + 1) }]);
    const rest = run.keys.slice(1).map((k) => k.option);
    return tidy(text, [{ from: first.option.span.from, to: first.option.span.to, insert: entries.join(separatorOf(text, list)) }, ...removeEntries(list, rest)]);
  }
  const lead = tr.keys[0];
  if (uniform) {
    if (lead?.kind === 'scale around' && lead.at && lead.valueSpan && Math.hypot(lead.at[0] - c[0], lead.at[1] - c[1]) < 0.05) {
      const s = Number(factorText(lead.value! * sx, radius));
      if (Math.abs(s - 1) < 1e-9) return [removeEntry(tr.list!, lead.option)];
      return tidy(text, [{ ...lead.valueSpan, insert: factorText(s, radius) }]);
    }
    const p = writePoint(c, outer);
    return p ? prepend(text, tr, `scale around={${factorText(sx, radius)}:${p}}`) : null;
  }
  // c + S (q - c) = (c - S c) + S q: the shift first, then the scales
  const t = writePoint([c[0] - sx * c[0], c[1] - sy * c[1]], outer);
  if (!t) return null;
  const sep = tr.list ? separatorOf(text, tr.list) : ', ';
  const parts = [`shift={${t}}`, ...(Math.abs(sx - 1) < 1e-9 ? [] : [`xscale=${factorText(sx, radius)}`]), ...(Math.abs(sy - 1) < 1e-9 ? [] : [`yscale=${factorText(sy, radius)}`])];
  return prepend(text, tr, parts.join(sep));
}

/** A length in pt written in a unit (bare: pt), with the decimals that unit needs on the canvas. */
function inUnit(pt: number, unit: string, scale: number): string {
  const per = (unit === '' ? 1 : UNIT[unit]!) * scale;
  return formatNumber(pt / (unit === '' ? 1 : UNIT[unit]!), per) + unit;
}

/**
 * Shift an owner (a path statement, a scope, the picture) by `delta` on the canvas: the leading
 * `shift={(x,y)}` gets new numbers (in their units), else leading `xshift`/`yshift` keys new
 * lengths, else `shift={(x,y)}` goes first, in TikZ's bare numbers. How a scope round a shown item
 * (a `\foreach`, a `plot`) moves it as a block. Null for a node or a matrix (its options are read in
 * the node's own frame), or a singular frame.
 */
export function shiftBy(text: string, owner: Statement | Scope | Picture, delta: Pt, outer: Frame): Replacement[] | null {
  if (isNodeOwner(owner)) return null;
  const P = affineOf(outer);
  const inv = invert([P[0], P[1], P[2], P[3], 0, 0]);
  if (!inv) return null;
  const D = applyAffine(inv, delta);
  if (Math.hypot(delta[0], delta[1]) < 1e-6) return [];
  const S = Math.sqrt(Math.abs(P[0] * P[3] - P[1] * P[2])) || 1;
  const tr = transformsOf(text, owner, outer.slice(6));
  // a shift after leading scale keys takes the move divided by them (T(d) S = S T(S⁻¹ d))
  let fx = 1;
  let fy = 1;
  let k0 = 0;
  for (; k0 < tr.keys.length; k0++) {
    const k = tr.keys[k0]!;
    if (!k.matrix || (k.kind !== 'scale' && k.kind !== 'xscale' && k.kind !== 'yscale')) break;
    fx *= k.matrix[0];
    fy *= k.matrix[3];
  }
  const run: TransformKey[] = [];
  for (const k of tr.keys.slice(k0)) {
    if (!k.matrix || (k.kind !== 'shift' && k.kind !== 'xshift' && k.kind !== 'yshift')) break;
    run.push(k);
  }
  const d: Pt = [D[0] / fx, D[1] / fy];
  const scale = S * Math.sqrt(Math.abs(fx * fy));
  const shift = run.find((k) => k.kind === 'shift' && k.point?.form === 'xy');
  if (shift && shift.point?.nums) {
    const [a, b] = shift.point.nums;
    const [xx, xy, yx, yy] = outer.slice(6) as [number, number, number, number];
    let nx: number;
    let ny: number;
    if (a.unit === '' && b.unit === '') {
      const det = xx * yy - yx * xy;
      if (Math.abs(det) < 1e-12) return null;
      nx = a.value + (yy * d[0] - yx * d[1]) / det;
      ny = b.value + (-xy * d[0] + xx * d[1]) / det;
      const reps = [
        { ...a.span, insert: formatNumber(nx, Math.hypot(xx, xy) * scale) },
        { ...b.span, insert: formatNumber(ny, Math.hypot(yx, yy) * scale) },
      ];
      return tidy(text, reps);
    }
    if (a.unit !== '' && b.unit !== '' && UNIT[a.unit] && UNIT[b.unit]) return tidy(text, [{ ...a.span, insert: inUnit(a.value * UNIT[a.unit]! + d[0], a.unit, scale) }, { ...b.span, insert: inUnit(b.value * UNIT[b.unit]! + d[1], b.unit, scale) }]);
    return null;
  }
  const xs = run.find((k) => k.kind === 'xshift');
  const ys = run.find((k) => k.kind === 'yshift');
  if (run.length > 0 && (xs || ys) && !run.some((k) => k.kind === 'shift')) {
    const unitOf = (k: TransformKey | undefined): string => (k ? numberIn(text, k.valueSpan!.from, k.valueSpan!.to)!.unit : '');
    const reps: Replacement[] = [];
    const set = (k: TransformKey | undefined, other: TransformKey | undefined, by: number, key: 'xshift' | 'yshift'): void => {
      if (Math.abs(by) < 1e-9) return;
      if (k) {
        const sum = k.value! + by;
        reps.push({ ...k.valueSpan!, insert: inUnit(sum, unitOf(k), scale) });
      } else {
        const unit = unitOf(other) || 'cm';
        const entry = `${key}=${inUnit(by, unit, scale)}`;
        // next to the other one: yshift after xshift, xshift before yshift
        reps.push(key === 'yshift' ? { from: other!.option.span.to, to: other!.option.span.to, insert: `${separatorOf(text, tr.list!)}${entry}` } : insertBefore(text, tr.list!, other!.option, entry));
      }
    };
    set(xs, ys, d[0], 'xshift');
    set(ys, xs, d[1], 'yshift');
    return tidy(text, reps);
  }
  const p = writePoint(D, outer, 0.3);
  return p ? prepend(text, tr, `shift={${p}}`) : null;
}

/** The `shift={(x,y)}` entry that moves by `delta` on the canvas, in TikZ's bare numbers of the frame `outer`; null for a singular frame. */
export function shiftEntry(delta: Pt, outer: Frame): string | null {
  const P = affineOf(outer);
  const inv = invert([P[0], P[1], P[2], P[3], 0, 0]);
  if (!inv) return null;
  const p = writePoint(applyAffine(inv, delta), outer, 0.3);
  return p ? `shift={${p}}` : null;
}

/**
 * Rotate a node by `angle` degrees anticlockwise on the canvas: `rotate=` in the node's own
 * options (TikZ turns a node about the point it is placed at), merged with a leading `rotate=`.
 * With a `centre` other than that point, the node's `at` moves round it too (moveVertex). Null
 * when the node cannot be moved so (placed relatively, or its `at` follows something).
 */
export function rotateNode(text: string, m: ItemMatch, spec: NodeSpec, angle: number, centre: Pt | null = null, o: HandleOptions = {}): Replacement[] | null {
  const v = m.vertices.find((x) => x.role === 'at' && x.node === spec);
  const nm = m.nodeMatches.find((x) => x.spec === spec);
  const placed = v?.canvas ?? nm?.cap.anchors[nm.cap.anchor] ?? null;
  const frame = v?.frame ?? m.statements[0]?.tokens[0]?.frame ?? null;
  if (!frame || !placed) return null;
  const sim = similarity(affineOf(frame));
  if (!sim) return null;
  const local = normalAngle(sim.flip ? -angle : angle);
  if (local === 0) return [];
  const radius = (o.radius ?? 20) / sim.scale;
  const tr = transformsOf(text, spec, frame.slice(6));
  const lead = tr.keys[0];
  const reps: Replacement[] = [];
  if (lead?.kind === 'rotate' && lead.valueSpan) {
    const sum = normalAngle(lead.value! + local);
    reps.push(sum === 0 ? removeEntry(tr.list!, lead.option) : { ...lead.valueSpan, insert: angleText(sum, radius) });
  } else reps.push(...prepend(text, tr, `rotate=${angleText(local, radius)}`));
  if (centre && Math.hypot(centre[0] - placed[0], centre[1] - placed[1]) > 0.01) {
    if (!v || !v.draggable) return null;
    const to = applyAffine(about(rotation(angle), centre), placed);
    const r = moveVertex(text, m, v, to);
    if (!r) return null;
    reps.push(...r);
  }
  return tidy(text, reps);
}

/** Scale a node by a factor: `scale=` in its own options (about the point it is placed at), merged with a leading one. */
export function scaleNode(text: string, spec: NodeSpec, factor: number, o: HandleOptions = {}): Replacement[] | null {
  if (!(factor > 0) || !Number.isFinite(factor)) return null;
  if (Math.abs(factor - 1) < 1e-9) return [];
  const tr = transformsOf(text, spec);
  const run = leadingScales(tr);
  const radius = o.radius ?? 20;
  if (run.keys.length === 1 && run.keys[0]!.kind === 'scale' && run.keys[0]!.valueSpan) {
    const s = Number(factorText(run.x * factor, radius));
    return Math.abs(s - 1) < 1e-9 ? [removeEntry(tr.list!, run.keys[0]!.option)] : tidy(text, [{ ...run.keys[0]!.valueSpan, insert: factorText(s, radius) }]);
  }
  return prepend(text, tr, `scale=${factorText(factor, radius)}`);
}

/**
 * Scale a node by a factor about the canvas point `centre`: scaleNode, and its `at` moved from the
 * centre by the same factor (moveVertex) when the centre is not the point it is placed at. Null when
 * the node cannot be moved so (placed relatively, or its `at` follows something).
 */
export function scaleNodeAbout(text: string, m: ItemMatch, spec: NodeSpec, factor: number, centre: Pt | null, o: HandleOptions = {}): Replacement[] | null {
  const own = scaleNode(text, spec, factor, o);
  if (!own || own.length === 0) return own;
  const v = m.vertices.find((x) => x.role === 'at' && x.node === spec);
  const nm = m.nodeMatches.find((x) => x.spec === spec);
  const placed = v?.canvas ?? nm?.cap.anchors[nm.cap.anchor] ?? null;
  if (!placed) return null;
  if (!centre || Math.hypot(centre[0] - placed[0], centre[1] - placed[1]) <= 0.01) return own;
  if (!v || !v.draggable) return null;
  const r = moveVertex(text, m, v, applyAffine(about(scaling(factor), centre), placed));
  return r ? tidy(text, [...own, ...r]) : null;
}

/** Where an owner's canvas points go after a handle's rotation or scaling (for the window's outline while dragging). */
export const rotationOnCanvas = (angle: number, centre: Pt): Affine => about(rotation(angle), centre);
export function scalingOnCanvas(sx: number, sy: number, centre: Pt, outer: Frame): Affine {
  const P = affineOf(outer);
  const inv = invert(P);
  if (!inv) return IDENTITY;
  return compose(P, compose(about(scaling(sx, sy), applyAffine(inv, centre)), inv));
}
