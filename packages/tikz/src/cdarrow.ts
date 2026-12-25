/**
 * A tikz-cd diagram's arrows edited (docs/24 §3.5, §3.6's shift and bend; stage C4's model): drawn,
 * retargeted, restarted, reversed, removed; their keys set. Pure functions of the diagram as read,
 * returning replacements in its text, in the diagram's own manner (§10, 1): a new arrow is relative
 * in a relative diagram, absolute in an absolute one, with the diagram's own command. Null: the edit
 * is not offered.
 */
import type { CdArrow, CdLabel, Diagram } from './cd.ts';
import { diagramCell, diagramCells } from './cd.ts';
import type { Bound, Place, Removal } from './cdedit.ts';
import { addEntry, arrowReps, arrowText, boundPairs, cascade, chooseHomes, combine, directionLetters, dropEntries, finish, gapBefore, labelNames, layOut, order, placeOf, samePlace } from './cdedit.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements } from './edit.ts';
import type { Option, Options } from './parse.ts';
import { shortNumber } from './texts.ts';

export type LoopSide = 'left' | 'right' | 'above' | 'below';

/** The diagram's own arrow for one read from the same text before (the same span): edits find arrows by identity. */
export function ownArrow(d: Diagram, a: CdArrow): CdArrow | null {
  return d.arrows.includes(a) ? a : (d.arrows.find((x) => x.span.from === a.span.from && x.span.to === a.span.to) ?? null);
}

const filled = (d: Diagram, p: Place): boolean => {
  const c = diagramCell(d, p.row, p.column);
  return !!c && !c.empty;
};

/** The indentation of the line an offset is on. */
function indentOf(s: string, at: number): string {
  const start = s.lastIndexOf('\n', at - 1) + 1;
  return /^[ \t]*/.exec(s.slice(start))![0];
}

/**
 * The entries of an arrow's bracket that `match` picks replaced by `entry` (written where the first
 * was, the others removed), or `entry` added as the bracket's last; `entry` null removes them.
 */
export function replaceEntries(d: Diagram, a: CdArrow, match: (o: Option) => boolean, entry: string | null): Replacement[] {
  const found = (a.options?.list ?? []).filter((o) => !o.key.startsWith('"') && match(o));
  if (found.length === 0) return entry === null ? [] : [addEntry(d.text, a, entry, false)];
  if (entry === null) return dropEntries(a.options!, found, a.syntax !== 'current');
  return [{ from: found[0]!.span.from, to: found[0]!.span.to, insert: entry }, ...dropEntries(a.options!, found.slice(1), false)];
}

/** An option's value written in braces when it has a comma, an equals sign or a bracket. */
const valueText = (v: string): string => (/[,=\]]/.test(v) && !/^\{.*\}$/.test(v) ? `{${v}}` : v);

/** One key of an arrow set (`true`: the key alone; null: removed), every entry of that key replaced by one. */
export function setArrowKey(d: Diagram, arrow: CdArrow, key: string, value: string | true | null): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  if (!a.whole) return null;
  return combine(d.text, replaceEntries(d, a, (o) => o.key === key, value === null ? null : value === true ? key : `${key}=${valueText(value)}`));
}

// ---------------------------------------------------------------- the side of a label

/** The entries of a brace list `{a, b}` or a lone word, with their spans (in the diagram's text). */
function listItems(s: string, from: number, to: number): Array<{ text: string; from: number; to: number }> {
  const out: Array<{ text: string; from: number; to: number }> = [];
  let depth = 0;
  let start = from;
  for (let i = from; i <= to; i++) {
    const c = i < to ? s[i] : ',';
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) {
      let a = start;
      let b = i;
      while (a < b && /\s/.test(s[a]!)) a++;
      while (b > a && /\s/.test(s[b - 1]!)) b--;
      out.push({ text: s.slice(a, b), from: a, to: b });
      start = i + 1;
    }
  }
  return out;
}

/** The replacements that put a label on the other side of its arrow: its `'` added or removed (a `swap` written as a word removed instead), or the older syntax's `[swap]`. */
export function toggleLabelSide(d: Diagram, l: CdLabel): Replacement[] {
  const s = d.text;
  if (l.form === 'quotes') {
    if (l.quote) return [{ from: l.quote.from, to: l.quote.to, insert: '' }];
    const close = l.text.to + 1;
    if (l.swap && l.options) {
      let from = l.options.from;
      let to = l.options.to;
      while (from < to && /\s/.test(s[from]!)) from++;
      while (to > from && /\s/.test(s[to - 1]!)) to--;
      const braced = s[from] === '{' && s[to - 1] === '}';
      const items = braced ? listItems(s, from + 1, to - 1) : [{ text: s.slice(from, to), from, to }];
      const i = items.findIndex((x) => x.text === 'swap' || x.text === "'");
      if (i < 0) return [];
      if (items.length === 1) return [{ from: close, to: l.options.to, insert: '' }];
      const next = items[i + 1];
      const prev = items[i - 1]!;
      return [next ? { from: items[i]!.from, to: next.from, insert: '' } : { from: prev.to, to: items[i]!.to, insert: '' }];
    }
    return [{ from: close, to: close, insert: "'" }];
  }
  // the older syntax: `[swap]{f}`
  if (l.options) {
    const items = listItems(s, l.options.from + 1, l.options.to - 1);
    const i = items.findIndex((x) => x.text === 'swap' || x.text === "'");
    if (i >= 0) {
      if (items.length === 1) return [{ from: l.options.from, to: l.options.to, insert: '' }];
      const next = items[i + 1];
      const prev = items[i - 1]!;
      return [next ? { from: items[i]!.from, to: next.from, insert: '' } : { from: prev.to, to: items[i]!.to, insert: '' }];
    }
    return [{ from: l.options.from + 1, to: l.options.from + 1, insert: items.length ? 'swap, ' : 'swap' }];
  }
  return [{ from: l.span.from, to: l.span.from, insert: '[swap]' }];
}

/** Every label of an arrow to the other side: its own `swap` removed when it has one (which moves them all), else each label's side. */
function toggleAll(d: Diagram, a: CdArrow): Replacement[] {
  const own = (a.options?.list ?? []).filter((o) => o.key === 'swap' || o.key === "'");
  if (own.length && a.options) return dropEntries(a.options, own, a.syntax !== 'current');
  return a.labels.flatMap((l) => toggleLabelSide(d, l));
}

// ---------------------------------------------------------------- drawing, retargeting, restarting, reversing, removing

/**
 * An arrow drawn from the cell at `start` to the cell at `target` (both with text, or arrows): a loop
 * when they are one (`loop left`, or the side given). Relative: `\arrow[dr]` in the start's cell after
 * its last arrow (on a line of its own when they are one a line); absolute: `\arrow[from=1-1, to=2-2]`
 * after the diagram's last arrow on a line of its own.
 */
export function drawArrow(d: Diagram, start: Place, target: Place, o: { loop?: LoopSide } = {}): Replacement[] | null {
  const s = d.text;
  const cs = diagramCell(d, start.row, start.column);
  if (!cs || cs.empty || !filled(d, target)) return null;
  const cmd = `\\${d.command}`;
  const loop = samePlace(start, target) ? `loop ${o.loop ?? 'left'}` : null;
  const lastArrow = d.arrows[d.arrows.length - 1];
  if (d.manner === 'absolute' && lastArrow) {
    const ends = `from=${start.row}-${start.column}, to=${target.row}-${target.column}`;
    const text = `${cmd}[${loop ? `${ends}, ${loop}` : ends}]`;
    return finish(d, [{ from: lastArrow.span.to, to: lastArrow.span.to, insert: `\n${indentOf(s, lastArrow.span.from)}${text}` }]);
  }
  const text = `${cmd}[${loop ?? directionLetters(target.row - start.row, target.column - start.column)}]`;
  const last = cs.arrows[cs.arrows.length - 1];
  if (!last) return finish(d, [{ from: cs.content.to, to: cs.content.to, insert: ` ${text}` }]);
  const before = cs.arrows.length > 1 ? cs.arrows[cs.arrows.length - 2]!.span.to : cs.text.to;
  const ownLine = s.slice(before, last.span.from).includes('\n');
  return finish(d, [{ from: last.span.to, to: last.span.to, insert: ownLine ? `\n${indentOf(s, last.span.from)}${text}` : ` ${text}` }]);
}

/**
 * The arrow's target moved to the cell at `target` (§3.5): rule R with that end moved, the home kept.
 * A target that was a name becomes the cell's place or letters. Null for a target that is the start
 * (a loop is drawn, not dragged to), or that its form cannot say (the older syntax to its home).
 */
export function retargetArrow(d: Diagram, arrow: CdArrow, target: Place): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  if (!a.whole || !filled(d, target)) return null;
  const start = placeOf(a.start);
  if (samePlace(start, target)) return null;
  if (samePlace(placeOf(a.target), target)) return [];
  const reps = arrowReps(d, a, a.home, start, target, { target: a.target.kind === 'name' });
  return reps && finish(d, reps);
}

/** Homes, texts and the layout when one arrow (index i) gets a natural home and new ends; the rest stay. */
function rehome(d: Diagram, i: number, natural: Place, start: Place | null, target: Place | null, extra: Replacement[], bound: Bound): Replacement[] | null {
  const a = d.arrows[i]!;
  const cells = diagramCells(d).filter((c) => !c.empty);
  if (cells.length === 0) return null;
  const last = cells.reduce<Place>((x, c) => (order(c) > order(x) ? { row: c.row, column: c.column } : x), { row: cells[0]!.row, column: cells[0]!.column });
  const homes = chooseHomes(
    d,
    d.arrows.map((x, j) => (j === i ? natural : { ...x.home })),
    d.arrows.map((x, j) => (j === i ? target : null)),
    (p) => filled(d, p),
    last,
    bound,
  );
  const texts: Array<string | null> = [];
  for (const [j, x] of d.arrows.entries()) {
    if (j !== i) {
      texts.push(arrowText(d, x, homes[j]!, placeOf(x.start), placeOf(x.target)));
      continue;
    }
    const reps = arrowReps(d, a, homes[j]!, start, target, { start: a.start.kind === 'name' && !!start, target: a.target.kind === 'name' && !!target });
    const all = reps && combine(d.text, [...extra, ...reps]);
    texts.push(all ? applyReplacements(d.text.slice(a.span.from, a.span.to), all.map((r) => ({ from: r.from - a.span.from, to: r.to - a.span.from, insert: r.insert }))) : null);
  }
  if (texts.some((t) => t === null)) return null;
  const ends = d.arrows.flatMap((x, j) => (j === i ? [start, target] : [placeOf(x.start), placeOf(x.target)]).filter((p): p is Place => !!p));
  return finish(d, layOut(d, { place: (c) => ({ row: c.row, column: c.column }), homes, texts, ends }));
}

/**
 * The arrow's start moved to the cell at `start` (§3.5): the new start's cell is its natural home, and
 * it is written there by §3.4's steps 3 to 5. In an absolute diagram (or an arrow that writes its
 * start as a place) only `from=` changes.
 */
export function restartArrow(d: Diagram, arrow: CdArrow, start: Place, bound: Bound = boundPairs(d)): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  if (!a.whole || !filled(d, start)) return null;
  const target = placeOf(a.target);
  if (samePlace(target, start)) return null;
  if (samePlace(placeOf(a.start), start)) return [];
  if (d.manner === 'absolute' || a.startForm === 'place') {
    const reps = arrowReps(d, a, a.home, start, target, { start: a.start.kind === 'name' });
    return reps && finish(d, reps);
  }
  return rehome(d, d.arrows.indexOf(a), start, start, target, [], bound);
}

/**
 * The arrow reversed (§3.5): its ends exchanged, the old target's cell its natural home (in an
 * absolute diagram, or between two names, it stays where it is), every label put on the other side
 * so that it stays on the side of the line it was on.
 */
export function reverseArrow(d: Diagram, arrow: CdArrow, bound: Bound = boundPairs(d)): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  if (!a.whole) return null;
  const toggles = toggleAll(d, a);
  if (a.start.kind === 'name' && a.target.kind === 'name') {
    if (!a.from?.value || !a.to?.value) return null;
    const s = d.text;
    return finish(d, [
      ...toggles,
      { from: a.from.value.from, to: a.from.value.to, insert: s.slice(a.to.value.from, a.to.value.to) },
      { from: a.to.value.from, to: a.to.value.to, insert: s.slice(a.from.value.from, a.from.value.to) },
    ]);
  }
  const s0 = placeOf(a.start);
  const t0 = placeOf(a.target);
  if (!s0 || !t0 || samePlace(s0, t0)) return null;
  if (d.manner === 'absolute' || (a.startForm === 'place' && a.targetForm === 'place')) {
    const reps = arrowReps(d, a, a.home, t0, s0);
    return reps && finish(d, [...toggles, ...reps]);
  }
  return rehome(d, d.arrows.indexOf(a), t0, t0, s0, toggles, bound);
}

/**
 * The arrow removed with the blanks before it (§3.5), and with it every arrow that ends at a name one
 * of the removed arrows' labels gives. A cell of arrows alone that an arrow still ends at keeps `{}`.
 */
export function removeArrow(d: Diagram, arrow: CdArrow): Removal | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  const gone = new Set<CdArrow>([a]);
  const names = new Set(labelNames(d, a));
  cascade(d, gone, names);
  const s = d.text;
  const rest = d.arrows.filter((x) => !gone.has(x));
  const ends = rest.flatMap((x) => [placeOf(x.start), placeOf(x.target)].filter((p): p is Place => !!p));
  const reps: Replacement[] = [];
  for (const c of diagramCells(d)) {
    const mine = c.arrows.filter((x) => gone.has(x));
    if (mine.length === 0) continue;
    const bare = c.text.from === c.text.to && !c.prefix && mine.length === c.arrows.length && ends.some((p) => samePlace(p, c));
    mine.forEach((x, k) => reps.push(bare && k === 0 ? { from: x.span.from, to: x.span.to, insert: '{}' } : { from: gapBefore(s, x.span.from), to: x.span.to, insert: '' }));
  }
  // arrows outside every cell (none are read so) would be left: the reader puts each in a cell
  const all = finish(d, reps);
  return all ? { replacements: all, removed: d.arrows.filter((x) => gone.has(x)) } : null;
}

// ---------------------------------------------------------------- shift and bend (§3.6)

const SHIFT = /^shift (left|right)$/;
const BEND = /^bend (left|right)$/;

/** The arrow's shift: in tikz-cd's steps (`shift left` 1, `shift right=2` −2; they add up) when every entry is a number of them, else the last entry's text. Null: none. */
export function arrowShift(d: Diagram, arrow: CdArrow): { steps: number } | { text: string } | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  const found = (a.options?.list ?? []).filter((o) => SHIFT.test(o.key));
  if (found.length === 0) return null;
  let steps = 0;
  for (const o of found) {
    const sign = o.key.endsWith('left') ? 1 : -1;
    const v = o.value ? d.text.slice(o.value.from, o.value.to).trim().replace(/^\{(.*)\}$/, '$1') : '1';
    if (!/^-?\d*\.?\d+$/.test(v)) return { text: d.text.slice(o.span.from, o.span.to) };
    steps += sign * Number(v);
  }
  return { steps };
}

/**
 * The arrow's shift set (§3.6): a number of tikz-cd's steps (`shift left`, `shift left=2`, `shift
 * right`; none at 0), or a length, free (`1.3ex` left, `-1.3ex` right). Every shift entry it had is
 * replaced by the one.
 */
export function setArrowShift(d: Diagram, arrow: CdArrow, v: number | string): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  if (!a.whole) return null;
  let entry: string | null;
  if (typeof v === 'number') {
    const n = Math.round(v * 100) / 100;
    entry = n === 0 ? null : `shift ${n > 0 ? 'left' : 'right'}${Math.abs(n) === 1 ? '' : `=${shortNumber(Math.abs(n))}`}`;
  } else {
    const m = /^\s*(-?)\s*(\d*\.?\d+\s*(?:ex|em|pt|mm|cm|bp|in|pc))\s*$/.exec(v);
    if (!m) return null;
    entry = Number.parseFloat(m[2]!) === 0 ? null : `shift ${m[1] ? 'right' : 'left'}=${m[2]!.replace(/\s+/g, '')}`;
  }
  return combine(d.text, replaceEntries(d, a, (o) => SHIFT.test(o.key), entry));
}

/** The arrow's bend in degrees, left positive (`bend left` alone is 30). Null: none. */
export function arrowBend(d: Diagram, arrow: CdArrow): number | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  const found = (a.options?.list ?? []).filter((o) => BEND.test(o.key));
  const o = found[found.length - 1];
  if (!o) return null;
  const v = o.value ? Number(d.text.slice(o.value.from, o.value.to).trim().replace(/^\{(.*)\}$/, '$1')) : 30;
  return Number.isFinite(v) ? (o.key.endsWith('left') ? v : -v) : null;
}

/** The step a bend handle snaps to (§3.6). */
export const BEND_STEP = 5;

/** The arrow's bend set in degrees, left positive (`bend left=40`; none at 0); every bend entry it had replaced by the one. */
export function setArrowBend(d: Diagram, arrow: CdArrow, degrees: number): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  if (!a.whole || !Number.isFinite(degrees)) return null;
  const n = Math.round(degrees * 10) / 10;
  const entry = n === 0 ? null : `bend ${n > 0 ? 'left' : 'right'}=${shortNumber(Math.abs(n))}`;
  return combine(d.text, replaceEntries(d, a, (o) => BEND.test(o.key), entry));
}
