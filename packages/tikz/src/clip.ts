/**
 * Clipping (docs/22 §5, "Clipping: `\clip` as the first statement of a scope"; §8 stage 6): the
 * clips of a picture read (`\clip …;`, and a path with `clip` among its own options, `\draw[clip]`),
 * with their shapes; a rectangle or an ellipse clip set as the first statement of a scope or of the
 * picture (replacing a `\clip` already first there), items wrapped in a scope with one, and a clip
 * removed. Shapes come from the canvas and are written in TikZ's bare numbers of the frame inside
 * the container (`frameInside`), as §2.3 writes them: `(a,b) rectangle (c,d)`,
 * `(a,b) circle [radius=r]`, `(a,b) ellipse [x radius=r, y radius=s]`.
 */
import type { Frame, Pt } from './capture.ts';
import type { Replacement } from './edit.ts';
import { optionsOf } from './edit.ts';
import { formatNumber, fromCanvas } from './geometry.ts';
import { bodyStart, indentAt, indentUnit, itemsOfContainer, lineStart, ownLines, removeEntry, startsLine } from './layout.ts';
import type { Coord, Item, Option, Picture, Scope, Statement } from './parse.ts';
import { flatItems } from './parse.ts';
import { wrapItems } from './scope.ts';

export interface Clip {
  statement: Statement;
  /** The scope it is in (null: the picture). */
  scope: Scope | null;
  /** `\clip …;`, or a path with `clip` among its own options. */
  how: 'command' | 'option';
  /** For `how: 'option'`: the key. */
  option?: Option;
  shape: 'rectangle' | 'circle' | 'ellipse' | 'path';
  /** The first point (a rectangle's corner, a circle's or an ellipse's centre). */
  at?: Coord;
  /** The first statement of its scope: it clips everything there. */
  first: boolean;
}

/** The shape of a clipping path, from its operations. */
function shapeOf(st: Statement): Pick<Clip, 'shape' | 'at'> {
  const ops = st.ops.filter((o) => o.kind !== 'options');
  const [a, b] = ops;
  if (ops.length === 2 && a?.kind === 'coord' && b?.kind === 'shape') {
    if (b.shape === 'rectangle' || b.shape === 'circle' || b.shape === 'ellipse') return { shape: b.shape, at: a };
  }
  return { shape: 'path', ...(a?.kind === 'coord' ? { at: a } : {}) };
}

/** Every clip of a picture, in source order. */
export function clipsOf(pic: Picture): Clip[] {
  const out: Clip[] = [];
  for (const { item, scopes } of flatItems(pic.items)) {
    if (item.kind !== 'statement') continue;
    const scope = scopes[scopes.length - 1] ?? null;
    const siblings = itemsOfContainer(pic, scope).filter((it) => !(it.kind === 'opaque' && it.what === 'definition'));
    const first = siblings[0] === item;
    if (item.command === 'clip') out.push({ statement: item, scope, how: 'command', ...shapeOf(item), first });
    else {
      const key = optionsOf(item).list?.list.find((o) => o.key === 'clip' && !o.value);
      if (key) out.push({ statement: item, scope, how: 'option', option: key, ...shapeOf(item), first });
    }
  }
  return out;
}

/** A shape on the canvas: a rectangle by two corners, or an ellipse by its centre and radii (along the container's own axes). */
export type ClipShape = { kind: 'rectangle'; from: Pt; to: Pt } | { kind: 'ellipse'; centre: Pt; rx: number; ry: number };

/** A canvas point in TikZ's bare numbers of a frame (each to the decimals its unit needs, 0.3 pt). */
function numbers(frame: Frame, p: Pt): string | null {
  const local = fromCanvas(frame, p);
  if (!local) return null;
  const [, , , , , , xx, xy, yx, yy] = frame;
  const det = xx * yy - yx * xy;
  if (Math.abs(det) < 1e-12) return null;
  const u = (yy * local[0] - yx * local[1]) / det;
  const v = (-xy * local[0] + xx * local[1]) / det;
  const s = Math.sqrt(Math.abs(frame[0] * frame[3] - frame[1] * frame[2])) || 1;
  return `(${formatNumber(u, Math.hypot(xx, xy) * s)},${formatNumber(v, Math.hypot(yx, yy) * s)})`;
}

/** The path of a clip (without `\clip` and `;`), written in the frame inside its container. */
export function clipPath(shape: ClipShape, inside: Frame): string | null {
  if (shape.kind === 'rectangle') {
    const a = numbers(inside, shape.from);
    const b = numbers(inside, shape.to);
    return a && b ? `${a} rectangle ${b}` : null;
  }
  const c = numbers(inside, shape.centre);
  if (!c || !(shape.rx > 0) || !(shape.ry > 0)) return null;
  // a radius without a unit is in TikZ's x (or y) vector, scaled by pgf's matrix along that axis
  const [a, b, cc, d, , , xx, xy, yx, yy] = inside;
  const alongX = Math.hypot(a * xx + cc * xy, b * xx + d * xy);
  const alongY = Math.hypot(a * yx + cc * yy, b * yx + d * yy);
  if (alongX < 1e-9 || alongY < 1e-9) return null;
  const rx = formatNumber(shape.rx / alongX, alongX);
  const ry = formatNumber(shape.ry / alongY, alongY);
  return rx === ry ? `${c} circle [radius=${rx}]` : `${c} ellipse [x radius=${rx}, y radius=${ry}]`;
}

/**
 * Set a container's clip (null: the picture's): `\clip …;` as its first statement, on a line of
 * its own at its first item's indentation, or replacing the `\clip` already first there.
 */
export function setClip(pic: Picture, scope: Scope | null, shape: ClipShape, inside: Frame): Replacement[] | null {
  const path = clipPath(shape, inside);
  if (!path) return null;
  const text = pic.text;
  const existing = clipsOf(pic).find((c) => c.scope === scope && c.first && c.how === 'command');
  if (existing) {
    const st = existing.statement;
    const from = st.commandSpan.to;
    const to = st.semicolon ? st.semicolon.from : st.span.to;
    const now = text.slice(from, to);
    const want = ` ${path}`;
    return now === want ? [] : [{ from, to, insert: want }];
  }
  const items: readonly Item[] = itemsOfContainer(pic, scope);
  const first = items[0];
  const statement = `\\clip ${path};`;
  if (first && startsLine(text, first.span.from)) {
    const s = lineStart(text, first.span.from);
    return [{ from: s, to: s, insert: `${indentAt(text, first.span.from)}${statement}\n` }];
  }
  if (first) return [{ from: first.span.from, to: first.span.from, insert: `${statement} ` }];
  const at = bodyStart(pic, scope);
  const indent = indentAt(text, scope ? scope.begin.from : (pic.begin?.from ?? 0)) + indentUnit(pic);
  return [{ from: at, to: at, insert: `\n${indent}${statement}` }];
}

/** Consecutive items of one container wrapped in a scope whose first statement clips them. */
export function clipItems(pic: Picture, items: readonly Item[], shape: ClipShape, inside: Frame): Replacement[] | null {
  const path = clipPath(shape, inside);
  return path ? wrapItems(pic, items, { first: `\\clip ${path};` }) : null;
}

/** Remove a clip: a `\clip` statement with its line, or a path's `clip` key. */
export function removeClip(pic: Picture, clip: Clip): Replacement[] {
  if (clip.how === 'option') {
    const list = optionsOf(clip.statement).list;
    return list && clip.option ? [removeEntry(list, clip.option)] : [];
  }
  const sp = ownLines(pic.text, clip.statement.span);
  return [{ from: sp.from, to: sp.to, insert: '' }];
}
