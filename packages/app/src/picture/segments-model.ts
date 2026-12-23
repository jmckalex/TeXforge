/**
 * The Inspector's Segments section (docs/22 §8, "Segments, as built"), pure: the selected path's
 * segments as rows (each one's ends as the structure list writes them, and its kind), the actions
 * each row offers (Curve, Straighten, Split; Remove Point at a point between two segments; Add
 * Segment at the path's end), each enabled or with its reason, and the edit an action makes on the
 * text as it is now (packages/tikz segments.ts). No DOM: segments-section.ts draws it.
 */
import {
  addSegment, curveSegment, EDGE_WHY, joins, removePoint, segmentContext, splitSegment, straightenSegment, toCurved,
  type Coord, type ItemMatch, type Manner, type PathSegment, type SegmentContext, type SegmentEdit, type Statement,
} from '@texforge/tikz';

export type SegmentAction = 'curve' | 'straighten' | 'split' | 'remove' | 'add';

/** An action as the section offers it: absent (null), or a button, enabled or not with its reason. */
export interface ActionState {
  ok: boolean;
  /** What it does (enabled), or why it cannot (disabled): the button's tooltip. */
  title: string;
}

export interface SegmentRow {
  index: number;
  /** Its ends, as the structure list writes them: `a → b`, `(0,0) → (2,1)`. */
  ends: string;
  /** Its kind in words: straight, curve, corner (-|), to-path with its bend. */
  kind: string;
  curve: ActionState | null;
  straighten: ActionState | null;
  split: ActionState | null;
  /** Why it takes no action at all (an edge). */
  why: string | null;
  /** The point at its end when the path goes on from it to the next segment: its words, and Remove Point. */
  point: { words: string; remove: ActionState } | null;
}

export interface SegmentsView {
  rows: SegmentRow[];
  /** Segments not listed (a long path). */
  more: number;
  add: ActionState;
  /** Why the actions that need the drawing wait: the canvas does not show this text yet. */
  waiting: boolean;
}

/** At most this many segments are listed; the rest are the source pane's. */
export const SEGMENT_ROWS_MAX = 24;

/** What the section needs of the window. */
export interface SegmentsTarget {
  text: string;
  st: Statement;
  /** The statement's match when the canvas shows this text (null: not yet). */
  m: ItemMatch | null;
  /** The picture's unit for new numbers, and the grid's step in its units (0: no snapping). */
  unit: Manner['unit'];
  grid: number;
}

/** What each action does, for its enabled button. */
export const ACTION_TITLES: Record<SegmentAction, string> = {
  curve: 'Make it a curve, with control points to drag (.. controls ..)',
  straighten: 'Make it a straight line (--)',
  split: 'Put a point in its middle, making two segments',
  remove: 'Take the point out, joining the segments on either side',
  add: 'Go on from the end of the path by one segment, the way it was going',
};

/** The status line's words after each action. */
export const ACTION_DONE: Record<SegmentAction, string> = {
  curve: 'Curved: drag its control points to shape it',
  straighten: 'Straightened',
  split: 'Split in two: drag the new point',
  remove: 'Point removed: the two segments are one',
  add: 'Segment added: drag its end',
};

const squash = (s: string, max: number): string => {
  const t = s.replace(/%[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** A segment's end in words: a node by its name (an anchor `a.north`), a point as written. */
function endWords(text: string, c: Coord | null, none: string): string {
  if (!c) return none;
  if (c.form === 'node' && c.node) return c.node;
  if (c.form === 'anchor' && c.node) return `${c.node}.${c.anchor ?? ''}`;
  return `${c.rel}(${squash(text.slice(c.inner.from, c.inner.to), 18)})`;
}

const num = (v: number): string => String(Math.round(v * 10) / 10);

/** A segment's kind in words. */
export function kindWords(st: Statement, seg: PathSegment): string {
  const op = st.ops[seg.op];
  switch (seg.kind) {
    case 'line':
      return 'straight';
    case 'cycle':
      return 'straight, closing';
    case 'corner':
      return `corner (${op?.kind === 'line' ? op.via : '-|'})`;
    case 'curve':
      return 'curve';
    case 'edge':
    case 'to': {
      const what = seg.kind === 'edge' ? 'edge' : 'to-path';
      const a = seg.angles;
      if (!a || !toCurved(seg)) return seg.kind === 'edge' ? what : `${what}, straight`;
      if (a.mode === 'bend' && a.bend !== null) return `${what}, bend ${a.bend >= 0 ? 'left' : 'right'} ${num(Math.abs(a.bend))}°`;
      if (a.mode === 'angles') return `${what}, out ${num(a.out ?? 45)}° in ${num(a.in ?? 135)}°${a.relative ? ' (relative)' : ''}`;
      return `${what}, curved`;
    }
  }
}

const state = (e: SegmentEdit, action: SegmentAction): ActionState => ('why' in e ? { ok: false, title: e.why } : { ok: true, title: ACTION_TITLES[action] });

/** The section for a selected path statement; null when it has no segments (a node, a circle, a statement not read whole). */
export function segmentsView(t: SegmentsTarget): SegmentsView | null {
  const ctx = segmentContext(t.text, t.st, t.m, { unit: t.unit, grid: t.grid });
  if (ctx.segments.length === 0) return null;
  const listed = ctx.segments.slice(0, SEGMENT_ROWS_MAX);
  const rows = listed.map((seg, i): SegmentRow => {
    const prev = i > 0 ? ctx.segments[i - 1] : undefined;
    const startWords = seg.start ? endWords(t.text, seg.start, '?') : seg.from < 0 ? '?' : prev?.kind === 'cycle' ? 'start' : '…';
    const row: SegmentRow = { index: i, ends: `${startWords} → ${seg.kind === 'cycle' ? 'start' : endWords(t.text, seg.target, '?')}`, kind: kindWords(t.st, seg), curve: null, straighten: null, split: null, why: null, point: null };
    if (seg.kind === 'edge') {
      row.why = EDGE_WHY;
      return row;
    }
    if (seg.kind !== 'curve') row.curve = state(curveSegment(ctx, i), 'curve');
    if (seg.kind === 'curve' || seg.kind === 'corner' || (seg.kind === 'to' && toCurved(seg))) row.straighten = state(straightenSegment(ctx, i), 'straighten');
    row.split = state(splitSegment(ctx, i), 'split');
    if (i < listed.length - 1 && joins(ctx, i)) row.point = { words: endWords(t.text, seg.target, '?'), remove: state(removePoint(ctx, i), 'remove') };
    return row;
  });
  return { rows, more: ctx.segments.length - listed.length, add: state(addSegment(ctx), 'add'), waiting: t.m === null };
}

/** What the Inspector's key takes of the section: everything it shows. */
export const segmentsKey = (v: SegmentsView | null): string => (v ? JSON.stringify(v) : '');

/** An action's edit on the text as it is now (segment `index`; Add Segment takes none). */
export function segmentEdit(t: SegmentsTarget, action: SegmentAction, index: number): SegmentEdit {
  const ctx: SegmentContext = segmentContext(t.text, t.st, t.m, { unit: t.unit, grid: t.grid });
  switch (action) {
    case 'curve':
      return curveSegment(ctx, index);
    case 'straighten':
      return straightenSegment(ctx, index);
    case 'split':
      return splitSegment(ctx, index);
    case 'remove':
      return removePoint(ctx, index);
    case 'add':
      return addSegment(ctx);
  }
}
