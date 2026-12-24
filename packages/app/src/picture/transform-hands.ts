/**
 * Transform handles (docs/22 §5, "Transformations"; §8 stage 6, packages/tikz transform.ts): a
 * selected item's rotation handle above its outline and scale handles at its corners, what a drag
 * of one makes of the text, and the Inspector's Rotate and Scale fields. Pure: the page draws the
 * handles and sends the text.
 *
 * - A path statement or a scope turns and scales about its outline's centre, in its own options
 *   (`rotate around={θ:(c)}`, `scale around={s:(c)}`, or `shift`, `xscale`, `yscale` for unequal
 *   factors), written against the frame before its options (`frameBefore`).
 * - A node or a matrix turns and scales in its own options about the point it is placed at
 *   (`rotate=`, `scale=`), which is what TikZ does with a node's own transformations; its scale is
 *   one factor.
 * - The edit is made on the text as it was when the drag began.
 */
import {
  affineOf,
  applyAffine,
  frameBefore,
  isNodeStatement,
  normalAngle,
  rotateAbout,
  rotateNode,
  rotationOnCanvas,
  scaleAbout,
  scaleNode,
  scalingOnCanvas,
  softPath,
  transformsOf,
  type Affine,
  type Frame,
  type Item,
  type ItemMatch,
  type NodeSpec,
  type Picture,
  type PictureMatch,
  type Pt,
  type Replacement,
  type Scope,
  type Statement,
} from '@texforge/tikz';

import { matrixNodeOf, nodeBox, type Box } from './model.ts';

export interface TransformTarget {
  kind: 'path' | 'node' | 'scope';
  owner: Statement | Scope;
  /** A node's or a matrix's node (its options are the ones written). */
  spec: NodeSpec | null;
  /** The node's match (rotateNode reads where it is placed). */
  m: ItemMatch | null;
  /** Its outline's box on the canvas. */
  box: Box;
  /** What it turns and scales about (canvas pt). */
  centre: Pt;
  /** The frame before its options (a path's or a scope's). */
  outer: Frame | null;
  /** Half its box's diagonal (pt): how many decimals an angle or a factor needs. */
  radius: number;
}

export type TransformRole = 'rotate' | 'nw' | 'ne' | 'se' | 'sw';

export interface TransformHandle {
  role: TransformRole;
  /** Where it is drawn (canvas pt). */
  canvas: Pt;
}

/** The box of soft paths' points and nodes' boxes; null when there is none. */
function boxOf(soft: readonly string[], nodes: ReadonlyArray<Box | null>): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number): void => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const s of soft) for (const [, x, y] of softPath(s)) add(x, y);
  for (const b of nodes) if (b) (add(b[0], b[1]), add(b[2], b[3]));
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

/** An item's outline's box on the canvas: its paths as built (their points and controls) and its nodes. */
export function outlineBox(m: ItemMatch): Box | null {
  // a matrix: its own node (its cells' records are in their own coordinates)
  const mx = matrixNodeOf(m);
  if (mx) return nodeBox(mx);
  const soft: string[] = [];
  const nodes: Array<Box | null> = [];
  const walk = (s: ItemMatch['statements'][number]): void => {
    const p = s.path ?? s.drawn[0];
    if (p) soft.push(p);
    for (const n of s.nodes) nodes.push(nodeBox(n));
    for (const c of s.children) walk(c);
  };
  for (const s of m.statements) walk(s);
  if (soft.length === 0 && m.drawn[0]) soft.push(m.drawn[0]);
  for (const n of m.nodes) nodes.push(nodeBox(n));
  return boxOf(soft, nodes);
}

const union = (bs: ReadonlyArray<Box | null>): Box | null => {
  const ok = bs.filter((b): b is Box => b !== null);
  if (ok.length === 0) return null;
  return [Math.min(...ok.map((b) => b[0])), Math.min(...ok.map((b) => b[1])), Math.max(...ok.map((b) => b[2])), Math.max(...ok.map((b) => b[3]))];
};

/**
 * What a selected item turns and scales as: a path statement, a node or a matrix (by its node), or
 * a scope (`ms` its items' matches); with why not otherwise. `m` is the item's match (an editable
 * one for a statement).
 */
export function transformTarget(pic: Picture, pm: PictureMatch, item: Item, m: ItemMatch | null, ms: readonly ItemMatch[] = []): TransformTarget | { why: string } {
  if (item.kind === 'scope') {
    if (item.env !== 'scope') return { why: 'a layer is not turned: turn the items on it' };
    const box = union(ms.map(outlineBox));
    const outer = frameBefore(pm, pic, item);
    if (!box || !outer) return { why: 'TeX drew nothing of the scope that the editor can place' };
    return target('scope', item, null, null, box, outer);
  }
  if (item.kind !== 'statement' || !m || m.status !== 'editable') return { why: 'only an editable item turns and scales by its handles' };
  const box = outlineBox(m);
  if (!box) return { why: 'TeX drew nothing of it that the editor can place' };
  if (isNodeStatement(item)) {
    if (item.command === 'coordinate') return { why: 'a coordinate has no size to turn or scale' };
    const spec = item.ops[0]?.kind === 'nodespec' ? item.ops[0] : null;
    // the match may be of another parse of the same text (the canvas's): the node by its place
    const same = (x: NodeSpec | undefined | null): boolean => !!x && !!spec && (x === spec || x.span.from === spec.span.from);
    const nm = spec ? m.nodeMatches.find((x) => same(x.spec)) : undefined;
    const v = spec ? m.vertices.find((x) => x.role === 'at' && same(x.node)) : undefined;
    const placed = v?.canvas ?? nm?.cap.anchors[nm.cap.anchor] ?? null;
    if (!spec || !placed) return { why: 'the editor cannot find where TeX placed the node' };
    // the match's own node (rotateNode finds its vertex by it); the same text, so the same places
    const t = target('node', item, nm?.spec ?? v?.node ?? spec, m, box, null);
    t.centre = placed;
    return t;
  }
  const outer = frameBefore(pm, pic, item);
  if (!outer) return { why: 'the frame the statement is drawn in is not known' };
  return target('path', item, null, null, box, outer);
}

function target(kind: TransformTarget['kind'], owner: Statement | Scope, spec: NodeSpec | null, m: ItemMatch | null, box: Box, outer: Frame | null): TransformTarget {
  return { kind, owner, spec, m, box, centre: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], outer, radius: Math.max(1, Math.hypot(box[2] - box[0], box[3] - box[1]) / 2) };
}

/** The handles, `gap` canvas pt out from the box (the rotation handle `lift` pt above its top). */
export function transformHandles(t: TransformTarget, gap: number, lift: number): TransformHandle[] {
  const [x0, y0, x1, y1] = t.box;
  return [
    { role: 'rotate', canvas: [(x0 + x1) / 2, y1 + gap + lift] },
    { role: 'nw', canvas: [x0 - gap, y1 + gap] },
    { role: 'ne', canvas: [x1 + gap, y1 + gap] },
    { role: 'se', canvas: [x1 + gap, y0 - gap] },
    { role: 'sw', canvas: [x0 - gap, y0 - gap] },
  ];
}

/** The angle (degrees anticlockwise) a rotation handle dragged from `start` to `now` turns by; `snap` to 15°. */
export function dragAngle(t: TransformTarget, start: Pt, now: Pt, snap: boolean): number {
  const a0 = Math.atan2(start[1] - t.centre[1], start[0] - t.centre[0]);
  const a1 = Math.atan2(now[1] - t.centre[1], now[0] - t.centre[0]);
  const deg = normalAngle(((a1 - a0) * 180) / Math.PI);
  return snap ? normalAngle(Math.round(deg / 15) * 15) : Math.round(deg * 10) / 10;
}

/**
 * The factors a corner handle dragged from `start` to `now` scales by, about the centre: along x
 * and y by how far the pointer is from the centre on each axis (`uniform`, and always for a node:
 * by the distance), rounded to 0.01 and kept from 0.05.
 */
export function dragScale(t: TransformTarget, start: Pt, now: Pt, uniform: boolean): [number, number] {
  const c = t.centre;
  const r = (v: number): number => Math.max(0.05, Math.round(v * 100) / 100);
  if (uniform || t.kind === 'node') {
    const d0 = Math.hypot(start[0] - c[0], start[1] - c[1]);
    const s = d0 > 1e-6 ? r(Math.hypot(now[0] - c[0], now[1] - c[1]) / d0) : 1;
    return [s, s];
  }
  const along = (i: 0 | 1): number => {
    const d0 = start[i] - c[i];
    return Math.abs(d0) > 1e-6 ? r((now[i] - c[i]) / d0) : 1;
  };
  return [along(0), along(1)];
}

/** The edit that turns the target by `angle` degrees about its centre; null when it cannot be written. */
export function rotateTarget(text: string, t: TransformTarget, angle: number): Replacement[] | null {
  if (t.kind === 'node') return rotateNode(text, t.m!, t.spec!, angle, null, { radius: t.radius });
  return rotateAbout(text, t.owner, angle, t.centre, t.outer!, { radius: t.radius });
}

/** The edit that scales the target by `sx`, `sy` about its centre (a node by `sx`). */
export function scaleTarget(text: string, t: TransformTarget, sx: number, sy: number): Replacement[] | null {
  if (t.kind === 'node') return scaleNode(text, t.spec!, sx, { radius: t.radius });
  return scaleAbout(text, t.owner, sx, sy, t.centre, t.outer!, { radius: t.radius });
}

/** Where the target's canvas points go while a handle is dragged (its outline drawn so). */
export function previewOf(t: TransformTarget, op: { rotate: number } | { scale: [number, number] }): Affine {
  if ('rotate' in op) return rotationOnCanvas(op.rotate, t.centre);
  const [sx, sy] = op.scale;
  if (t.kind === 'node' || !t.outer) return scalingOnCanvas(sx, sx, t.centre, [1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  return scalingOnCanvas(sx, sy, t.centre, t.outer);
}

/** An SVG `matrix(…)` for an affine map of canvas points. */
export const svgMatrix = (a: Affine): string => `matrix(${a.map((v) => Number(v.toFixed(6))).join(' ')})`;

// ---------------------------------------------------------------- the Inspector's fields

export interface OwnTransform {
  /** Its own leading rotation (degrees, as written), 0 when none. */
  rotate: number;
  /** Its own leading scale (one factor), 1 when none; null when it is scaled by x and y apart. */
  scale: number | null;
  /** What a new rotation turns about, and a new scale scales about (canvas pt). */
  rotateCentre: Pt;
  scaleCentre: Pt;
}

/** The target's own rotation and scale as its options write them first (what the Inspector shows). */
export function ownTransform(text: string, t: TransformTarget): OwnTransform {
  if (t.kind === 'node') {
    const tr = transformsOf(text, t.spec!);
    const lead = tr.keys[0];
    const rotate = lead?.kind === 'rotate' && lead.value !== undefined ? lead.value : 0;
    // the product of its scale keys (one factor), null with xscale or yscale
    const scs = tr.keys.filter((k) => k.kind === 'scale' || k.kind === 'xscale' || k.kind === 'yscale');
    const scale = scs.every((k) => k.kind === 'scale' && k.value !== undefined) ? scs.reduce((p, k) => p * k.value!, 1) : null;
    return { rotate, scale, rotateCentre: t.centre, scaleCentre: t.centre };
  }
  const outer = t.outer!;
  const P = affineOf(outer);
  const tr = transformsOf(text, t.owner, outer.slice(6));
  const lead = tr.keys[0];
  let rotate = 0;
  let rotateCentre = t.centre;
  if (lead?.kind === 'rotate' && lead.value !== undefined) {
    rotate = lead.value;
    rotateCentre = applyAffine(P, [0, 0]);
  } else if (lead?.kind === 'rotate around' && lead.value !== undefined && lead.at) {
    rotate = lead.value;
    rotateCentre = applyAffine(P, lead.at);
  }
  let scale: number | null = 1;
  let scaleCentre = t.centre;
  if (lead?.kind === 'scale around' && lead.value !== undefined && lead.at) {
    scale = lead.value;
    scaleCentre = applyAffine(P, lead.at);
  } else if (lead?.kind === 'scale' && lead.value !== undefined) {
    scale = lead.value;
    scaleCentre = applyAffine(P, [0, 0]);
  } else if (lead?.kind === 'xscale' || lead?.kind === 'yscale') scale = null;
  return { rotate, scale, rotateCentre, scaleCentre };
}

/** The sign of a frame's orientation: a reflection on the way turns the other way. */
const orientation = (f: Frame | null): number => (f && f[0] * f[3] - f[1] * f[2] < 0 ? -1 : 1);

/** The edit that makes the target's own rotation `deg` (the difference turned about the same centre, merged into its key). */
export function setOwnRotation(text: string, t: TransformTarget, deg: number): Replacement[] | null {
  if (!Number.isFinite(deg)) return null;
  const own = ownTransform(text, t);
  const by = normalAngle(deg - own.rotate);
  if (by === 0) return [];
  if (t.kind === 'node') return rotateNode(text, t.m!, t.spec!, by * orientation(t.m!.statements[0]?.tokens[0]?.frame ?? null), null, { radius: t.radius });
  return rotateAbout(text, t.owner, by * orientation(t.outer), own.rotateCentre, t.outer!, { radius: t.radius });
}

/** The edit that makes the target's own scale `s` (the ratio scaled about the same centre, merged into its key). */
export function setOwnScale(text: string, t: TransformTarget, s: number): Replacement[] | null {
  if (!(s > 0) || !Number.isFinite(s)) return null;
  const own = ownTransform(text, t);
  if (own.scale === null || own.scale === 0) return null;
  const by = s / own.scale;
  if (Math.abs(by - 1) < 1e-9) return [];
  if (t.kind === 'node') return scaleNode(text, t.spec!, by, { radius: t.radius });
  return scaleAbout(text, t.owner, by, by, own.scaleCentre, t.outer!, { radius: t.radius });
}
