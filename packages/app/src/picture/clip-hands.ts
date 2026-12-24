/**
 * Clipping in the window (docs/22 §5, "Clipping"; §8 stage 6, packages/tikz clip.ts): Arrange →
 * Clip to Rectangle or Ellipse puts the selected items in a scope whose first statement clips them
 * to their outline (an ellipse through its corners, so that nothing is cut at first), or sets a
 * selected scope's clip; a selected clip has handles on its shape (corners, or the ellipse's
 * radii) that write it again in the frame inside its container (`frameInside`); Remove Clip takes
 * it away. Pure: the page draws the handles and makes the edits.
 */
import { clipItems, clipsOf, containerOf, frameInside, removeClip, setClip, type Clip, type ClipShape, type Frame, type Item, type ItemMatch, type Picture, type PictureMatch, type Pt, type Replacement, type Scope } from '@texforge/tikz';
import type { Box } from './model.ts';
import { outlineBox } from './transform-hands.ts';

export type ClipRole = 'nw' | 'ne' | 'se' | 'sw' | 'e' | 'n';

export interface ClipTarget {
  clip: Clip;
  shape: 'rectangle' | 'ellipse';
  /** Its outline on the canvas. */
  box: Box;
  /** The frame its numbers are written in (inside its scope, or the picture's). */
  inside: Frame;
}

export interface ClipHandle {
  role: ClipRole;
  canvas: Pt;
}

/** The clip a selected item is, when it is one the handles can write again: a `\clip` of a rectangle, circle or ellipse first in its scope. */
export function clipTarget(pic: Picture, pm: PictureMatch, item: Item, m: ItemMatch | null): ClipTarget | null {
  if (item.kind !== 'statement' || !m) return null;
  const clip = clipsOf(pic).find((c) => c.statement === item || c.statement.span.from === item.span.from);
  if (!clip || clip.how !== 'command' || !clip.first || clip.shape === 'path') return null;
  const box = outlineBox(m);
  const inside = frameInside(pm, pic, clip.scope ?? pic);
  if (!box || !inside) return null;
  return { clip, shape: clip.shape === 'rectangle' ? 'rectangle' : 'ellipse', box, inside };
}

/** The handles of a clip: a rectangle's corners, an ellipse's right and top. */
export function clipHandles(t: ClipTarget): ClipHandle[] {
  const [x0, y0, x1, y1] = t.box;
  if (t.shape === 'rectangle')
    return [
      { role: 'nw', canvas: [x0, y1] },
      { role: 'ne', canvas: [x1, y1] },
      { role: 'se', canvas: [x1, y0] },
      { role: 'sw', canvas: [x0, y0] },
    ];
  const c: Pt = [(x0 + x1) / 2, (y0 + y1) / 2];
  return [
    { role: 'e', canvas: [x1, c[1]] },
    { role: 'n', canvas: [c[0], y1] },
  ];
}

/** The shape a handle dragged to `p` makes (⇧: an ellipse stays a circle). */
export function draggedShape(t: ClipTarget, role: ClipRole, p: Pt, uniform: boolean): ClipShape {
  const [x0, y0, x1, y1] = t.box;
  if (t.shape === 'rectangle') {
    // the corner opposite stays
    const fixed: Pt = role === 'nw' ? [x1, y0] : role === 'ne' ? [x0, y0] : role === 'se' ? [x0, y1] : [x1, y1];
    return { kind: 'rectangle', from: [Math.min(fixed[0], p[0]), Math.min(fixed[1], p[1])], to: [Math.max(fixed[0], p[0]), Math.max(fixed[1], p[1])] };
  }
  const c: Pt = [(x0 + x1) / 2, (y0 + y1) / 2];
  let rx = (x1 - x0) / 2;
  let ry = (y1 - y0) / 2;
  if (role === 'e') rx = Math.max(0.5, Math.abs(p[0] - c[0]));
  else ry = Math.max(0.5, Math.abs(p[1] - c[1]));
  if (uniform) {
    const r = role === 'e' ? rx : ry;
    rx = r;
    ry = r;
  }
  return { kind: 'ellipse', centre: c, rx, ry };
}

/** The clip written again with a dragged handle; null when it cannot be written in its frame. */
export function dragClip(pic: Picture, t: ClipTarget, role: ClipRole, p: Pt, uniform: boolean): Replacement[] | null {
  return setClip(pic, t.clip.scope, draggedShape(t, role, p, uniform), t.inside);
}

/** A shape round a box: the box, or the ellipse through its corners. */
export function shapeAround(box: Box, kind: 'rectangle' | 'ellipse'): ClipShape {
  const [x0, y0, x1, y1] = box;
  if (kind === 'rectangle') return { kind, from: [x0, y0], to: [x1, y1] };
  return { kind, centre: [(x0 + x1) / 2, (y0 + y1) / 2], rx: Math.max(0.5, ((x1 - x0) / 2) * Math.SQRT2), ry: Math.max(0.5, ((y1 - y0) / 2) * Math.SQRT2) };
}

/**
 * Clip to Rectangle or Ellipse: a selected scope gets the clip as its first statement (replacing
 * one there); other items (consecutive, of one container) go in a new scope that clips them. The
 * shape is round what TeX drew of them. Null, with why, when it cannot be.
 */
export function clipSelection(pic: Picture, pm: PictureMatch, items: readonly Item[], ms: readonly ItemMatch[], kind: 'rectangle' | 'ellipse'): Replacement[] | { why: string } {
  const boxes = ms.map(outlineBox).filter((b): b is Box => b !== null);
  if (items.length === 0 || boxes.length === 0) return { why: 'TeX drew nothing of them that the editor can place' };
  const box: Box = [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
  const shape = shapeAround(box, kind);
  const only = items.length === 1 ? items[0]! : null;
  if (only?.kind === 'scope') {
    if (only.env !== 'scope') return { why: 'a layer takes no clip: clip a scope' };
    const inside = frameInside(pm, pic, only);
    const r = inside ? setClip(pic, only, shape, inside) : null;
    return r ?? { why: 'the frame inside the scope is not known' };
  }
  const at = containerOf(pic, items[0]!);
  if (!at) return { why: 'they are not items of the picture' };
  const inside = frameInside(pm, pic, (at.scope as Scope | null) ?? pic);
  const r = inside ? clipItems(pic, items, shape, inside) : null;
  return r ?? { why: 'they are not next to one another in one scope' };
}

/** The clip Remove Clip takes away: a selected `\clip` or path with `clip`, or the first clip of a selected scope. */
export function clipToRemove(pic: Picture, item: Item): Clip | null {
  const clips = clipsOf(pic);
  if (item.kind === 'scope') return clips.find((c) => c.scope === item && c.first) ?? clips.find((c) => c.scope === item) ?? null;
  return clips.find((c) => c.statement === item || c.statement.span.from === item.span.from) ?? null;
}

export { removeClip };
