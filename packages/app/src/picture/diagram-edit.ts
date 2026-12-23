/**
 * The diagram mode's edits (docs/24 §3, stages C3 to C5's window halves): each gesture, key and
 * Inspector control of the mode asks for one of these, which calls packages/tikz's model on the
 * source pane's text and says what happens, in words for the status line, or why not. Pure: the
 * mode makes the replacements one transaction (one Undo step), selects what the edit leaves
 * selected, and for an edit of the grid holds it to the next run (`check`: tikz `checkEdit`),
 * taking it back when the run draws another graph.
 *
 * The text is the diagram's own (the source pane holds nothing else), so the model's replacements,
 * which are offsets in `d.text`, are offsets in the pane.
 */

import {
  addLabel,
  applyReplacements,
  arrowsCrossed,
  boundPairs,
  cellTextProblem,
  clearDiagramCell,
  deleteDiagramColumn,
  deleteDiagramRow,
  diagramCell,
  drawArrow,
  drawTwoCell,
  fixedPlaces,
  insertDiagramColumn,
  insertDiagramRow,
  labelSwapped,
  labelUsers,
  moveDiagramCell,
  readDiagram,
  removeArrow,
  removeLabel,
  restartArrow,
  retargetArrow,
  reverseArrow,
  setArrowBend,
  setArrowColour,
  setArrowKey,
  setArrowPart,
  setArrowShift,
  setCellColour,
  setCrossingOver,
  setDiagramCellText,
  setDiagramGap,
  setDiagramOption,
  setDiagramSeparation,
  setLabelDescription,
  setLabelPosition,
  setLabelSide,
  setLabelText,
  toggleLabelSide,
  type Bound,
  type CdArrow,
  type Diagram,
  type DiagramMatch,
  type LoopSide,
  type Place,
  type Removal,
  type Replacement,
} from '@texforge/tikz';
import { labelWords, type CdSelection } from './diagram-model.ts';

/** What the next run must show of an edit of the grid (tikz `checkEdit`'s options). */
export interface GridCheck {
  bound?: Bound;
  removed?: number[];
  changed?: number[];
  added?: number;
  joins?: Array<[Place, Place]>;
}

/** What an edit leaves selected: a place, a row or column, nothing (null), or the arrow its replacements wrote (`WRITTEN`, found by `writtenArrow`). */
export const WRITTEN = 'written' as const;
export type EditOutcome = { reps: Replacement[]; words: string; check?: GridCheck; select?: CdSelection | null | typeof WRITTEN } | { refused: string };

/** The arrow of the edited diagram `after` that the replacements wrote most of (a new arrow, one rewritten or moved). */
export function writtenArrow(after: Diagram, reps: readonly Replacement[]): number | null {
  // each replacement's text in the new offsets
  const ranges: Array<[number, number]> = [];
  let delta = 0;
  for (const r of [...reps].sort((x, y) => x.from - y.from)) {
    const from = r.from + delta;
    ranges.push([from, from + r.insert.length]);
    delta += r.insert.length - (r.to - r.from);
  }
  let best: number | null = null;
  let most = 0;
  after.arrows.forEach((a, i) => {
    const n = ranges.reduce((t, [x, y]) => t + Math.max(0, Math.min(y, a.span.to) - Math.max(x, a.span.from)), 0);
    if (n > most) {
      most = n;
      best = i;
    }
  });
  return best;
}

/** The run's reading of the diagram the edit is made on, when it is of this very text (else null: the edit does without). */
export interface EditContext {
  match: DiagramMatch | null;
}

const place = (p: Place): string => `${p.row}-${p.column}`;
const refused = (words: string): EditOutcome => ({ refused: words });
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The arrows of a removal, by their index in `d`'s reading. */
const indexes = (d: Diagram, gone: readonly CdArrow[]): number[] => gone.map((a) => d.arrows.findIndex((b) => b === a || (b.span.from === a.span.from && b.span.to === a.span.to))).filter((i) => i >= 0);

/** The arrows the run shows (not editable): a move leaves them where they are. */
const shownArrows = (d: Diagram, match: DiagramMatch | null): Set<CdArrow> => {
  const out = new Set<CdArrow>();
  for (const m of match?.arrows ?? []) {
    if (m.status === 'editable') continue;
    const a = d.arrows.find((b) => b.span.from === m.arrow.span.from && b.span.to === m.arrow.span.to);
    if (a) out.add(a);
  }
  return out;
};

function removal(d: Diagram, r: Removal | null, what: string, why: string, check: boolean, bound?: Bound): EditOutcome {
  if (!r) return refused(why);
  const n = r.removed.length;
  return { reps: r.replacements, words: `${what}${n ? `, with ${plural(n, 'arrow')}` : ''}`, ...(check ? { check: { removed: indexes(d, r.removed), ...(bound ? { bound } : {}) } } : {}), select: null };
}

// ---------------------------------------------------------------- C3: the grid

/** A cell's text, typed in place (a place past the grid gets the separators and rows it needs). */
export function cellText(d: Diagram, p: Place, text: string): EditOutcome {
  const problem = cellTextProblem(d, text);
  if (problem) return refused(`Not changed: ${problem}`);
  const c = diagramCell(d, p.row, p.column);
  if (c?.mixed) return refused(`Cell ${place(p)}’s text is in pieces with an arrow between them: edit it in the source pane`);
  const reps = setDiagramCellText(d, p, text);
  if (!reps) return refused(`Cell ${place(p)} cannot take this text here: edit it in the source pane`);
  return { reps, words: text.trim() ? `Cell ${place(p)}: ${text.trim()}` : `Cell ${place(p)} emptied`, select: { kind: 'cell', row: p.row, column: p.column } };
}

/** An empty row or column before `k` (1 … the count). After the last there is nothing to insert: the canvas's row and column beyond are there already, and typing in them makes them. */
export function insertLine(d: Diagram, axis: 'row' | 'column', k: number): EditOutcome {
  const reps = axis === 'row' ? insertDiagramRow(d, k) : insertDiagramColumn(d, k);
  if (!reps) return refused(`No ${axis} can be inserted before ${axis} ${k}`);
  return { reps, words: `A ${axis} inserted before ${axis} ${k}`, check: {}, select: (axis === 'row' ? { kind: 'row', row: k } : { kind: 'column', column: k }) as CdSelection };
}

/** A row or a column removed, with the arrows that start or end there. */
export function removeLine(d: Diagram, axis: 'row' | 'column', k: number, ctx: EditContext): EditOutcome {
  const bound = boundPairs(d, ctx.match);
  const r = axis === 'row' ? deleteDiagramRow(d, k, bound) : deleteDiagramColumn(d, k, bound);
  return removal(d, r, `${axis === 'row' ? 'Row' : 'Column'} ${k} removed`, `The only ${axis} cannot be removed`, true, bound);
}

/** A cell moved to another place (exchanged with the cell there). */
export function moveCell(d: Diagram, from: Place, to: Place, ctx: EditContext): EditOutcome {
  if (from.row === to.row && from.column === to.column) return { reps: [], words: '' };
  const fixed = fixedPlaces(d, ctx.match);
  if (fixed.some((p) => (p.row === from.row && p.column === from.column) || (p.row === to.row && p.column === to.column)))
    return refused(`Not moved: an arrow the editor only shows touches ${place(fixed.find((p) => (p.row === from.row && p.column === from.column) || (p.row === to.row && p.column === to.column))!)}`);
  const bound = boundPairs(d, ctx.match);
  const reps = moveDiagramCell(d, from, to, { bound, shown: shownArrows(d, ctx.match), fixed });
  if (!reps) return refused(`Cell ${place(from)} cannot move to ${place(to)}`);
  const other = diagramCell(d, to.row, to.column);
  return { reps, words: other && !other.empty ? `Cells ${place(from)} and ${place(to)} exchanged` : `Cell ${place(from)} moved to ${place(to)}`, check: { bound }, select: { kind: 'cell', row: to.row, column: to.column } };
}

/** A cell emptied, with the arrows that touch it. */
export function clearCell(d: Diagram, p: Place, ctx: EditContext): EditOutcome {
  return removal(d, clearDiagramCell(d, p), `Cell ${place(p)} emptied`, `Cell ${place(p)} cannot be emptied here`, true, boundPairs(d, ctx.match));
}

/** The diagram's row or column separation (a word, a length; null: the default). */
export function separation(d: Diagram, axis: 'row' | 'column', value: string | null): EditOutcome {
  const reps = setDiagramSeparation(d, axis, value);
  if (!reps) return refused('Not changed: a word of tikz-cd’s table or a length');
  return { reps, words: `${axis === 'row' ? 'Row' : 'Column'} sep: ${value ?? 'normal (the default)'}` };
}

/** The extra space before row or column k (`\\[…]`, `&[…]`; null: none). */
export function gap(d: Diagram, axis: 'row' | 'column', k: number, value: string | null): EditOutcome {
  const reps = setDiagramGap(d, axis, k, value);
  if (!reps) return refused('Not changed: a length, like 1ex or 2em');
  return { reps, words: `${axis === 'row' ? 'Row' : 'Column'} ${k}: extra space ${value ?? 'none'}` };
}

/** One of the diagram's options (`cramped`: true or null). */
export function option(d: Diagram, key: string, value: string | true | null): EditOutcome {
  const reps = setDiagramOption(d, key, value);
  if (!reps) return refused(`Not changed: ${key}`);
  return { reps, words: value === null ? `${key}: off` : value === true ? `${key}: on` : `${key}=${value}` };
}

// ---------------------------------------------------------------- C4: arrows

const arrowOf = (d: Diagram, i: number): CdArrow | null => d.arrows[i] ?? null;

/** A place an end of an arrow is at (null: a name, a 2-cell's end). */
const endPlace = (e: CdArrow['start']): Place | null => (e.kind === 'place' ? { row: e.row, column: e.column } : null);
/** The joins an edit asks the next run to show: one arrow between two places (none for a name's end or a loop). */
const join = (p: Place | null, q: Place | null): Array<[Place, Place]> => (p && q && !(p.row === q.row && p.column === q.column) ? [[p, q]] : []);

/** A new arrow from one cell to another (the same: a loop, on the side the pointer left it by). */
export function draw(d: Diagram, start: Place, target: Place, loop: LoopSide = 'right'): EditOutcome {
  const a = diagramCell(d, start.row, start.column);
  const b = diagramCell(d, target.row, target.column);
  if (!a || a.empty) return refused(`An arrow starts at a cell: ${place(start)} is empty`);
  if (!b || b.empty) return refused(`An arrow ends at a cell: ${place(target)} is empty`);
  const isLoop = start.row === target.row && start.column === target.column;
  const reps = drawArrow(d, start, target, isLoop ? { loop } : {});
  if (!reps) return refused(`No arrow can be written from ${place(start)} to ${place(target)} here`);
  return { reps, words: isLoop ? `A loop at ${place(start)}` : `An arrow from ${place(start)} to ${place(target)}`, check: { added: 1, joins: join(start, target) }, select: WRITTEN };
}

/** An arrow's end dragged to another cell: its target (rule R, its home kept) or its start (its home moved). */
export function moveEnd(d: Diagram, i: number, end: 'start' | 'target', to: Place, ctx: EditContext): EditOutcome {
  const a = arrowOf(d, i);
  if (!a) return refused('The arrow is not in the text any more');
  const c = diagramCell(d, to.row, to.column);
  if (!c || c.empty) return refused(`An arrow’s end is a cell: ${place(to)} is empty`);
  const s0 = endPlace(a.start);
  const t0 = endPlace(a.target);
  if ((end === 'target' ? t0 : s0)?.row === to.row && (end === 'target' ? t0 : s0)?.column === to.column) return { reps: [], words: '' };
  const reps = end === 'target' ? retargetArrow(d, a, to) : restartArrow(d, a, to, boundPairs(d, ctx.match));
  if (!reps) return refused(end === 'target' ? `The arrow cannot end at ${place(to)} here` : `The arrow cannot start at ${place(to)} here`);
  return { reps, words: `The arrow’s ${end} is ${place(to)} now`, check: { changed: [i], joins: end === 'target' ? join(s0, to) : join(to, t0) }, select: WRITTEN };
}

export function reverse(d: Diagram, i: number, ctx: EditContext): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? reverseArrow(d, a, boundPairs(d, ctx.match)) : null;
  if (!a || !reps) return refused('This arrow cannot be reversed here: edit it in the source pane');
  return { reps, words: 'The arrow reversed', check: { changed: [i], joins: join(endPlace(a.target), endPlace(a.start)) }, select: WRITTEN };
}

export function removeOne(d: Diagram, i: number): EditOutcome {
  const a = arrowOf(d, i);
  const r = a ? removeArrow(d, a) : null;
  if (!r) return refused('This arrow cannot be removed here: edit it in the source pane');
  const more = r.removed.length - 1;
  return { reps: r.replacements, words: `The arrow removed${more > 0 ? `, with ${plural(more, 'arrow')} that ended at its labels` : ''}`, check: { removed: indexes(d, r.removed) }, select: null };
}

/** Shift: steps of tikz-cd's (`shift left=2`: 2; right negative), or a length. */
export function shift(d: Diagram, i: number, v: number | string): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? setArrowShift(d, a, v) : null;
  if (!reps) return refused('Not changed: the shift is a number of steps');
  return { reps, words: v === 0 ? 'No shift' : `Shifted ${typeof v === 'number' ? `${Math.abs(v)} ${v > 0 ? 'left' : 'right'}` : v}` };
}

/** Bend in degrees, left positive. */
export function bend(d: Diagram, i: number, degrees: number): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? setArrowBend(d, a, degrees) : null;
  if (!reps) return refused('Not changed: the bend is in degrees');
  return { reps, words: degrees === 0 ? 'Straight' : `Bent ${Math.abs(degrees)}° ${degrees > 0 ? 'left' : 'right'}` };
}

// ---------------------------------------------------------------- C5: labels and styles

export function labelAdd(d: Diagram, i: number, text: string, swap = false): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? addLabel(d, a, text, { swap }) : null;
  if (!reps) return refused('No label can be added to this arrow here');
  return { reps, words: `A label: ${text}` };
}

export function labelText(d: Diagram, i: number, k: number, text: string): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? setLabelText(d, a, k, text) : null;
  if (!reps) return refused('Not changed: its braces must pair');
  return { reps, words: `The label: ${text}` };
}

/** A label's side as the Inspector offers it: on its left, on its right, or on the arrow (`description`). */
export function labelSide(d: Diagram, i: number, k: number, side: 'left' | 'right' | 'on'): EditOutcome {
  const a = arrowOf(d, i);
  const l = a?.labels[k];
  if (!a || !l) return refused('The label is not in the text any more');
  const on = labelWords(d.text, a, l).on;
  if (side === 'on') {
    const reps = on ? [] : setLabelDescription(d, a, k, true);
    return reps ? { reps, words: 'The label on the arrow' } : refused('Not changed');
  }
  // off the arrow first, then the side, on the text as the first edit leaves it: one replacement of both
  const off = on ? setLabelDescription(d, a, k, false) : [];
  if (!off) return refused('Not changed');
  const d2 = off.length ? readDiagram(applyReplacements(d.text, off)) : d;
  const a2 = d2?.arrows[i];
  const reps = d2 && a2 ? setLabelSide(d2, a2, k, side === 'right') : null;
  if (!d2 || !reps) return refused('Not changed');
  return { reps: composed(d.text, applyReplacements(d2.text, reps)), words: `The label on its ${side}` };
}

/** Two texts as one replacement: what lies between their common start and end. */
export function composed(before: string, after: string): Replacement[] {
  if (before === after) return [];
  let a = 0;
  while (a < before.length && a < after.length && before[a] === after[a]) a++;
  let b = 0;
  while (b < before.length - a && b < after.length - a && before[before.length - 1 - b] === after[after.length - 1 - b]) b++;
  return [{ from: a, to: before.length - b, insert: after.slice(a, after.length - b) }];
}

/** A label's side flipped (`'`: the first label's; the canvas's control by each label: its own). */
export function flipLabel(d: Diagram, i: number, k = 0): EditOutcome {
  const a = arrowOf(d, i);
  const l = a?.labels[k];
  if (!a || !l) return refused('The arrow has no label to flip');
  return { reps: toggleLabelSide(d, l), words: `The label on its ${labelSwapped(a, l) ? 'left' : 'right'}` };
}

/** Where a label is along its arrow: a word, a number (`snap`: a word's place within 0.04 written as the word), or null (midway). */
export function labelPos(d: Diagram, i: number, k: number, pos: string | number | null, snap = false): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? setLabelPosition(d, a, k, pos, { snap }) : null;
  if (!reps) return refused('Not changed');
  return { reps, words: `The label ${pos === null || pos === 'midway' ? 'in the middle' : typeof pos === 'number' ? `at ${Math.round(pos * 100) / 100} of the way` : pos}` };
}

export function labelRemove(d: Diagram, i: number, k: number): EditOutcome {
  const a = arrowOf(d, i);
  if (!a) return refused('The arrow is not in the text any more');
  const users = labelUsers(d, a, k);
  if (users.length) return refused(`Not removed: its name is an end of ${plural(users.length, 'arrow')} (a 2-cell’s): remove ${users.length === 1 ? 'it' : 'them'} first`);
  const reps = removeLabel(d, a, k);
  if (!reps) return refused('This label cannot be removed here');
  return { reps, words: 'The label removed' };
}

/** A picker: the head, tail or line (null: the default). */
export function part(d: Diagram, i: number, group: 'head' | 'tail' | 'line', key: string | null): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? setArrowPart(d, a, group, key) : null;
  if (!reps) return refused('Its arrow is written by a name the pickers cannot show: edit it in the source pane');
  return { reps, words: `${group === 'head' ? 'Head' : group === 'tail' ? 'Tail' : 'Line'}: ${key ?? 'the default'}` };
}

export function arrowColour(d: Diagram, i: number, colour: string | null, names: readonly string[]): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? setArrowColour(d, a, colour, names) : null;
  if (!reps) return refused('Not changed: a colour name or an xcolor mix (red!50)');
  return { reps, words: `Colour: ${colour ?? 'the text’s'}` };
}

export function cellColour(d: Diagram, p: Place, colour: string | null, names: readonly string[]): EditOutcome {
  const reps = setCellColour(d, p, colour, names);
  if (!reps) return refused('Not changed: a colour name or an xcolor mix (red!50)');
  return { reps, words: `Cell ${place(p)}’s colour: ${colour ?? 'the text’s'}` };
}

export function crossing(d: Diagram, i: number, on: boolean, ctx: EditContext): EditOutcome {
  const a = arrowOf(d, i);
  if (!a) return refused('The arrow is not in the text any more');
  const crossed = on ? arrowsCrossed(d, a, ctx.match) : [];
  const reps = setCrossingOver(d, a, on, crossed);
  if (!reps) return refused('Not changed: an arrow it would pass ends at one of its labels’ names');
  return { reps, words: on ? `Crossing over${crossed.length ? ` ${plural(crossed.length, 'arrow')}` : ''}` : 'Not crossing over', select: WRITTEN };
}

export function twoCell(d: Diagram, i: number, j: number): EditOutcome {
  const a = arrowOf(d, i);
  const b = arrowOf(d, j);
  const reps = a && b ? drawTwoCell(d, a, b) : null;
  if (!reps) return refused('No 2-cell between these arrows here');
  return { reps, words: 'A 2-cell between the two arrows', select: WRITTEN };
}

/** Any other key of an arrow (`line width`; null: removed). */
export function arrowKey(d: Diagram, i: number, key: string, value: string | true | null): EditOutcome {
  const a = arrowOf(d, i);
  const reps = a ? setArrowKey(d, a, key, value) : null;
  if (!reps) return refused(`Not changed: ${key}`);
  return { reps, words: value === null ? `${key}: removed` : `${key}${value === true ? '' : `=${value}`}` };
}
