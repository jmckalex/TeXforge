/**
 * Edit functions (docs/22 §2, §6.1): pure, from the tree, the match and an intent to a list of
 * replacements of spans of the picture's text. Untouched bytes are never produced again, so
 * formatting, comments and macros stay by construction; an intent that changes nothing gives no
 * replacement. These are the edits the round trip needs (the spikes' nine, `roundtrip.test.ts`).
 */
import type { Pt } from './capture.ts';
import { toCanvas } from './capture.ts';
import { decimalsFor, formatNumber, fromCanvas, localOf, numbersFor, ptPerUnit, UNIT } from './geometry.ts';
import type { ItemMatch, Vertex } from './match.ts';
import type { Coord, Item, NodeSpec, Option, Options, Picture, Scope, Statement } from './parse.ts';

export interface Replacement {
  from: number;
  to: number;
  insert: string;
}

/** The text with replacements made (they must not overlap; their offsets are the text's). */
export function applyReplacements(text: string, reps: readonly Replacement[]): string {
  let out = text;
  for (const r of [...reps].sort((a, b) => b.from - a.from)) out = out.slice(0, r.from) + r.insert + out.slice(r.to);
  return out;
}

const changed = (text: string, reps: Replacement[]): Replacement[] => reps.filter((r) => text.slice(r.from, r.to) !== r.insert);

/** A coordinate's numbers written to mean `offset` (pt before pgf's matrix), with what TeX will make of them. */
function rewrite(v: Pick<Vertex, 'coord' | 'frame'>, offset: Pt): { reps: Replacement[]; local: Pt } | null {
  const c = v.coord;
  const nums = numbersFor(v.frame, c, offset);
  if (!nums || !c.nums) return null;
  const strings = [0, 1].map((i) => {
    const per = c.form === 'polar' && i === 0 ? (Math.max(1e-6, Math.hypot(offset[0], offset[1])) * Math.PI) / 180 : ptPerUnit(v.frame, c, i as 0 | 1);
    // an angle: decimals so that a step moves less than 0.3 pt at its radius
    // a number that would only be written again at its own value, within its rounding, stays as it is
    const step = Math.pow(10, -decimalsFor(per));
    return Math.abs(nums[i]! - c.nums![i]!.value) <= step / 2 + 1e-9 ? null : formatNumber(nums[i]!, per);
  });
  const reps = [0, 1].flatMap((i) => (strings[i] === null ? [] : [{ from: c.nums![i]!.span.from, to: c.nums![i]!.span.to, insert: strings[i]! + c.nums![i]!.unit }]));
  const value = (i: 0 | 1): number => (strings[i] === null ? c.nums![i].value : Number(strings[i]));
  const written: Coord = { ...c, nums: [{ ...c.nums[0], value: value(0) }, { ...c.nums[1], value: value(1) }] };
  const local = localOf(v.frame, written);
  return local ? { reps, local } : null;
}

/**
 * Move a point, a control or a node's `at` to a canvas position: its own numbers, in its own form
 * and units, through the frame the run reported. With `alone`, a point the path goes on from (an
 * absolute one or `++`) is moved by itself: the relative points counted from it are rewritten so
 * that they stay. Null when the coordinate's form cannot say the place.
 */
export function moveVertex(text: string, m: ItemMatch, v: Vertex, canvas: Pt, o: { alone?: boolean } = {}): Replacement[] | null {
  if (!v.coord.nums) return null;
  const local = fromCanvas(v.frame, canvas);
  const base = v.base ? fromCanvas(v.frame, v.base) : ([0, 0] as Pt);
  if (!local || !base) return null;
  const r = rewrite(v, [local[0] - base[0], local[1] - base[1]]);
  if (!r) return null;
  const reps = [...r.reps];
  if (o.alone && v.role === 'point' && v.coord.rel !== '+') {
    // where TeX will put it, from the numbers as written: the relative points after it count from
    // there (a `+` does not move the path's point, so every `+` up to the next `++` does)
    const at = toCanvas(v.frame, [base[0] + r.local[0], base[1] + r.local[1]]);
    for (const w of m.vertices) {
      if (w.role !== 'point' || w.op <= v.op) continue;
      if (w.coord.rel === '') break;
      const wl = fromCanvas(w.frame, w.canvas);
      const wb = fromCanvas(w.frame, at);
      if (!wl || !wb) return null;
      const k = rewrite(w, [wl[0] - wb[0], wl[1] - wb[1]]);
      if (!k) return null;
      reps.push(...k.reps);
      if (w.coord.rel === '++') break;
    }
  }
  return changed(text, reps);
}

/**
 * Move a whole statement by `delta` on the canvas: each of its points, controls and `at`s that its
 * own numbers place (absolute ones; a `+` or `++` point and a relative control go with what they
 * count from). Null when one of those follows a node or is computed: it would have to be detached.
 */
export function translateItem(text: string, m: ItemMatch, delta: Pt): Replacement[] | null {
  if (m.status !== 'editable') return null;
  const moved = m.vertices.filter((v) => v.coord.rel === '' && !(v.role === 'control' && v.coord.rel));
  if (moved.length === 0 || moved.some((v) => !v.draggable)) return null;
  const reps: Replacement[] = [];
  for (const v of moved) {
    const r = moveVertex(text, m, v, [v.canvas[0] + delta[0], v.canvas[1] + delta[1]]);
    if (r === null) return null;
    reps.push(...r);
  }
  return reps;
}

/** Replace a node's text. */
export function setNodeText(text: string, spec: NodeSpec, value: string): Replacement[] {
  if (!spec.text) return [];
  return changed(text, [{ from: spec.text.inner.from, to: spec.text.inner.to, insert: value }]);
}

const PLACEMENT = new Set(['above', 'below', 'left', 'right', 'above left', 'above right', 'below left', 'below right']);

/** How a node is placed by the positioning library: the key, its distance as written (null: the node distance), and the node it is placed from. */
export interface Placement {
  key: string;
  distance: { value: number; unit: string } | null;
  of: string;
  /** `on grid`: the distance is between centres, not borders. */
  onGrid: boolean;
}

/** A node's placement by `right=of a` and the like; null when it is not placed so (or by `… and …`). */
export function placementOf(text: string, spec: NodeSpec): Placement | null {
  const all = [...(spec.options?.list ?? []), ...(spec.options2?.list ?? [])];
  const onGrid = all.some((o) => o.key === 'on grid');
  for (const op of all) {
    if (!PLACEMENT.has(op.key) || !op.value) continue;
    const v = text.slice(op.value.from, op.value.to);
    const m = /^(?:(\S+)\s+)?of\s+(\S[\s\S]*)$/.exec(v);
    if (!m) continue;
    if (m[1] && /\band\b/.test(v)) return null;
    let distance: Placement['distance'] = null;
    if (m[1]) {
      const d = /^(-?[\d.]+)(pt|cm|mm|in|bp|pc|dd|cc)$/.exec(m[1]);
      if (!d) return null;
      distance = { value: Number(d[1]), unit: d[2]! };
    }
    return { key: op.key, distance, of: m[2]!.trim(), onGrid };
  }
  return null;
}

/**
 * A node placed by the positioning library (`right=of idle`, `right=8mm of idle`) at another
 * distance: the distance is written, the key and its `of …` kept (`right=27.3mm of idle`). In the
 * unit already there, else millimetres. Null when the node is not placed so.
 */
export function setPlacementDistance(text: string, spec: NodeSpec, distancePt: number): Replacement[] | null {
  for (const opts of [spec.options, spec.options2]) {
    for (const op of opts?.list ?? []) {
      if (!PLACEMENT.has(op.key) || !op.value) continue;
      const v = text.slice(op.value.from, op.value.to);
      const m = /^(?:(\S+)\s+)?(of\s+\S[\s\S]*)$/.exec(v);
      if (!m) continue;
      if (m[1] && /\band\b/.test(v)) return null;
      const unit = (m[1] && /(pt|cm|mm|in|bp|pc|dd|cc)$/.exec(m[1])?.[1]) || 'mm';
      const per = UNIT[unit]!;
      return changed(text, [{ from: op.value.from, to: op.value.to, insert: `${formatNumber(distancePt / per, per)}${unit} ${m[2]}` }]);
    }
  }
  return null;
}

/** The indentation of the line an offset is on. */
function indentAt(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))![0];
}

/**
 * A new statement, on a line of its own after the last item of a scope (null: of the picture),
 * at that item's indentation (or the container's, two spaces in).
 */
export function insertStatement(pic: Picture, statement: string, scope: Scope | null = null): Replacement[] {
  const items: readonly Item[] = scope ? scope.items : pic.items;
  const last = items[items.length - 1];
  if (last) return [{ from: last.span.to, to: last.span.to, insert: `\n${indentAt(pic.text, last.span.from)}${statement}` }];
  const after = scope ? (scope.options?.span.to ?? scope.arg?.to ?? scope.begin.to) : (pic.options?.span.to ?? pic.begin?.to ?? 0);
  const indent = indentAt(pic.text, scope ? scope.begin.from : (pic.begin?.from ?? 0)) + '  ';
  return [{ from: after, to: after, insert: `\n${indent}${statement}` }];
}

/** The option list an owner's keys go in, and where a new list would go. */
export function optionsOf(owner: Statement | NodeSpec | Scope | Picture): { list: Options | undefined; at: number } {
  switch (owner.kind) {
    case 'statement': {
      const first = owner.ops[0];
      if (first?.kind === 'options') return { list: first, at: owner.commandSpan.to };
      if (first?.kind === 'nodespec' && first.wordSpan === null) {
        if (first.options) return optionsOf(first);
        // `\node (a) at …`: a new list right after the command (and its overlay specification), as
        // the picture's manner writes one (`\node[red] (a)`), not before the name (`\node [red](a)`)
        return { list: undefined, at: owner.overlay && owner.overlay.to <= first.span.from ? owner.overlay.to : owner.commandSpan.to };
      }
      return { list: undefined, at: owner.commandSpan.to };
    }
    case 'nodespec':
      return { list: owner.options, at: owner.wordSpan ? owner.wordSpan.to : owner.span.from };
    case 'scope':
      return { list: owner.options, at: owner.begin.to };
    case 'picture':
      return { list: owner.options, at: owner.begin?.to ?? 0 };
  }
}

/**
 * Set a key in an owner's options: its value replaced where the key is (`true`: the key alone),
 * the key added at the end of the list (or a list made, right after the command), or (`null`)
 * the key removed with its comma.
 */
export function setOption(text: string, owner: Statement | NodeSpec | Scope | Picture, key: string, value: string | true | null): Replacement[] {
  const { list, at } = optionsOf(owner);
  const entry = (): string => (value === true ? key : `${key}=${value}`);
  const found = list?.list.find((o) => o.key === key);
  if (found) {
    if (value === null) return removeOption(text, list!, found);
    if (value === true) return changed(text, [{ from: found.span.from, to: found.span.to, insert: key }]);
    if (found.value) return changed(text, [{ from: found.value.from, to: found.value.to, insert: value }]);
    return [{ from: found.keySpan.to, to: found.keySpan.to, insert: `=${value}` }];
  }
  if (value === null) return [];
  if (!list) return [{ from: at, to: at, insert: `[${entry()}]` }];
  const lastOpt = list.list[list.list.length - 1];
  if (!lastOpt) return [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry() }];
  const sep = /,\s/.test(text.slice(list.span.from, list.span.to)) || list.list.length === 1 ? ', ' : ',';
  return [{ from: lastOpt.span.to, to: lastOpt.span.to, insert: `${sep}${entry()}` }];
}

function removeOption(text: string, list: Options, op: Option): Replacement[] {
  const i = list.list.indexOf(op);
  const next = list.list[i + 1];
  const prev = list.list[i - 1];
  if (next) return [{ from: op.span.from, to: next.span.from, insert: '' }];
  if (prev) return [{ from: prev.span.to, to: op.span.to, insert: '' }];
  // the only key: the brackets go too
  return [{ from: list.span.from, to: list.span.to, insert: '' }];
}

/** Replace one option's whole text (a colour given as a bare key: `blue` → `ink!60`). */
export function replaceOption(text: string, op: Option, value: string): Replacement[] {
  return changed(text, [{ from: op.span.from, to: op.span.to, insert: value }]);
}
