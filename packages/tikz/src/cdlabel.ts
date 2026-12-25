/**
 * A tikz-cd diagram's labels and styles edited (docs/24 §3.6, §3.8, §3.7's cell options; stage C5's
 * model): labels added, retyped, put on the other side, on the arrow, along it, removed; the three
 * pickers (head, tail, line); crossing over, which also puts the arrow after those it crosses; colour;
 * 2-cells; the diagram's own options. Pure functions of the diagram as read, returning replacements in
 * its text, in the forms the corpus writes. Null: not offered.
 */
import type { CdArrow, CdLabel, Diagram } from './cd.ts';
import { diagramCell } from './cd.ts';
import { ownArrow, replaceEntries, toggleLabelSide } from './cdarrow.ts';
import type { Place } from './cdedit.ts';
import { addEntry, arrowReps, combine, dropEntries, finish, gapBefore, labelNames, order, placeOf, setDiagramCellOption } from './cdedit.ts';
import type { DiagramMatch } from './cdmatch.ts';
import { softPath } from './capture.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements } from './edit.ts';
import type { Option, Options } from './parse.ts';
import { COLOURS, isColour } from './style.ts';
import { shortNumber } from './texts.ts';
import { proposeName } from './write.ts';

// ---------------------------------------------------------------- texts and option lists

/** A label's text as it goes between quotes: braced when it has a comma, a quote, an equals sign or a bracket (§1.3). */
export function quotedText(text: string): string {
  return /[",=[\]]/.test(text) && !(text.startsWith('{') && text.endsWith('}')) ? `{${text}}` : text;
}

/** Text that may stand in a label: braces balanced, no `%`. */
const balanced = (t: string): boolean => {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === '\\') i++;
    else if (c === '%') return false;
    else if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
  }
  return depth === 0;
};

interface Item {
  text: string;
  from: number;
  to: number;
}

/** The items of a comma list in the text between from and to, outside braces, trimmed. */
function items(s: string, from: number, to: number): Item[] {
  const out: Item[] = [];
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
      if (a < b) out.push({ text: s.slice(a, b), from: a, to: b });
      start = i + 1;
    }
  }
  return out;
}

const keyOf = (item: string): string => item.split('=')[0]!.trim();

/** A label's options as items: a lone option after its quote, a braced list, or the older syntax's `[…]`. */
function labelItems(d: Diagram, l: CdLabel): Item[] {
  const s = d.text;
  if (!l.options) return [];
  const { from, to } = l.options;
  if (l.form === 'group' || (s[from] === '{' && s[to - 1] === '}')) return items(s, from + 1, to - 1);
  return [{ text: s.slice(from, to), from, to }];
}

/** Where a quoted label's options begin: after its closing quote and its `'`. */
const afterQuote = (l: CdLabel): number => (l.quote ? l.quote.to : l.text.to + 1);

/** A label's options written again as a list of item texts (none: removed), in the corpus's forms. */
function writeLabelItems(d: Diagram, l: CdLabel, list: string[]): Replacement[] {
  if (l.form === 'group') {
    if (list.length === 0) return l.options ? [{ from: l.options.from, to: l.options.to, insert: '' }] : [];
    const text = `[${list.join(', ')}]`;
    return [l.options ? { from: l.options.from, to: l.options.to, insert: text } : { from: l.span.from, to: l.span.from, insert: text }];
  }
  const from = afterQuote(l);
  const to = l.options ? l.options.to : from;
  if (list.length === 0) return to > from ? [{ from, to, insert: '' }] : [];
  // one option after a blank, several (or one with = or a comma) in braces
  const text = list.length === 1 && !/[=,]/.test(list[0]!) ? ` ${list[0]}` : ` {${list.join(', ')}}`;
  return [{ from, to, insert: text }];
}

/**
 * A label's options changed: the items `match` picks replaced by `item` (where the first was, the others
 * removed), or `item` added last; `item` null removes them.
 */
function changeLabelItems(d: Diagram, l: CdLabel, match: (item: string) => boolean, item: string | null): Replacement[] {
  const now = labelItems(d, l).map((x) => x.text);
  const at = now.findIndex(match);
  const kept = now.filter((x) => !match(x));
  if (item !== null) kept.splice(at < 0 ? kept.length : at, 0, item);
  if (kept.length === now.length && kept.every((x, i) => x === now[i])) return [];
  return writeLabelItems(d, l, kept);
}

/** The label of an arrow by number, from the diagram's own arrow. */
function labelOf(d: Diagram, arrow: CdArrow, k: number): { a: CdArrow; l: CdLabel } | null {
  const a = ownArrow(d, arrow);
  const l = a?.labels[k];
  return a && l && a.whole ? { a, l } : null;
}

// ---------------------------------------------------------------- labels (§3.6)

/**
 * A label added: `"f"` after the bracket's last label, else after the ends (`'` with `swap`, its
 * options after it); in the older syntax and the short commands, a group `{f}` (`[swap]{f}`) after the
 * last.
 */
export function addLabel(d: Diagram, arrow: CdArrow, text: string, o: { swap?: boolean; options?: readonly string[] } = {}): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a || !a.whole || !balanced(text)) return null;
  const s = d.text;
  const opts = o.options ?? [];
  if (a.syntax !== 'current') {
    const groupOpts = [...(o.swap ? ['swap'] : []), ...opts];
    const group = `${groupOpts.length ? `[${groupOpts.join(', ')}]` : ''}{${text}}`;
    const lastGroup = [...a.labels].reverse().find((l) => l.form === 'group');
    const at = lastGroup ? lastGroup.span.to : a.syntax === 'older' ? a.group!.to : a.options ? a.options.span.to : a.commandSpan.to;
    return finish(d, [{ from: at, to: at, insert: group }]);
  }
  const optText = opts.length === 0 ? '' : opts.length === 1 && !/[=,]/.test(opts[0]!) ? ` ${opts[0]}` : ` {${opts.join(', ')}}`;
  return addLabelEntry(d, a, `"${quotedText(text)}"${o.swap ? "'" : ''}${optText}`);
}

/** A label's entry put in an arrow's bracket: after its last label, else after its ends, else first. */
function addLabelEntry(d: Diagram, a: CdArrow, entry: string): Replacement[] | null {
  const s = d.text;
  const list = a.options;
  if (!list) return finish(d, [addEntry(s, a, entry, false)]);
  const lastLabel = [...list.list].reverse().find((e) => e.key.startsWith('"'));
  const ends = [a.direction, a.to, a.from].filter((e): e is Option => !!e && list.list.includes(e));
  const after = lastLabel ?? ends.sort((x, y) => y.span.to - x.span.to)[0];
  if (!after) {
    if (list.list.length === 0) return finish(d, [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry }]);
    return finish(d, [{ from: list.list[0]!.span.from, to: list.list[0]!.span.from, insert: `${entry}, ` }]);
  }
  return finish(d, [{ from: after.span.to, to: after.span.to, insert: `, ${entry}` }]);
}

/** A label's text set; a text that needs braces between quotes gets them. */
export function setLabelText(d: Diagram, arrow: CdArrow, k: number, text: string): Replacement[] | null {
  const x = labelOf(d, arrow, k);
  if (!x || !balanced(text)) return null;
  const t = x.l.form === 'quotes' ? quotedText(text) : text;
  return combine(d.text, [{ from: x.l.text.from, to: x.l.text.to, insert: t }]);
}

/** Whether a label is on the arrow's right (seen along it): its own swap and the arrow's. */
export const labelSwapped = (a: CdArrow, l: CdLabel): boolean => a.swap !== l.swap;

/** A label put on the arrow's left (false) or right (true): its `'` added or removed, a `swap` word removed instead. */
export function setLabelSide(d: Diagram, arrow: CdArrow, k: number, right: boolean): Replacement[] | null {
  const x = labelOf(d, arrow, k);
  if (!x) return null;
  if (labelSwapped(x.a, x.l) === right) return [];
  return combine(d.text, toggleLabelSide(d, x.l));
}

/** One option of a label set (`true`: the key alone; null: removed), every item of that key replaced by one. */
export function setLabelOption(d: Diagram, arrow: CdArrow, k: number, key: string, value: string | true | null): Replacement[] | null {
  const x = labelOf(d, arrow, k);
  if (!x) return null;
  const item = value === null ? null : value === true ? key : `${key}=${/[,=]/.test(value) ? `{${value}}` : value}`;
  return combine(d.text, changeLabelItems(d, x.l, (i) => keyOf(i) === key, item));
}

/** A label on the arrow (`description`: the background behind it) or beside it. */
export const setLabelDescription = (d: Diagram, arrow: CdArrow, k: number, on: boolean): Replacement[] | null => setLabelOption(d, arrow, k, 'description', on ? true : null);

/** TikZ's words for places along an arrow, and where they are (0 at the start, 1 at the end). */
export const LABEL_POSITIONS: Readonly<Record<string, number>> = {
  'at start': 0,
  'very near start': 0.125,
  'near start': 0.25,
  midway: 0.5,
  'near end': 0.75,
  'very near end': 0.875,
  'at end': 1,
};
const POSITION = (item: string): boolean => keyOf(item) === 'pos' || item in LABEL_POSITIONS;

/** Where a label is along its arrow: the word or `pos=` it has (the last), and the place in 0…1 when it can be said; none: midway, not written. */
export function labelPosition(d: Diagram, arrow: CdArrow, k: number): { text: string | null; pos: number | null } | null {
  const x = labelOf(d, arrow, k);
  if (!x) return null;
  const found = labelItems(d, x.l)
    .map((i) => i.text)
    .filter(POSITION);
  const last = found[found.length - 1];
  if (!last) return { text: null, pos: 0.5 };
  if (last in LABEL_POSITIONS) return { text: last, pos: LABEL_POSITIONS[last]! };
  const v = Number(last.split('=')[1]?.trim().replace(/^\{(.*)\}$/, '$1'));
  return { text: last, pos: Number.isFinite(v) ? v : null };
}

/**
 * Where a label goes along its arrow: a word (`near end`), or a number written `pos=0.3`, or null
 * (midway, nothing written). With `snap`, a number within 0.04 of a word's place is written as the word.
 */
export function setLabelPosition(d: Diagram, arrow: CdArrow, k: number, pos: string | number | null, o: { snap?: boolean } = {}): Replacement[] | null {
  const x = labelOf(d, arrow, k);
  if (!x) return null;
  let item: string | null;
  if (pos === null) item = null;
  else if (typeof pos === 'string') {
    if (!(pos in LABEL_POSITIONS)) return null;
    item = pos === 'midway' ? null : pos;
  } else {
    if (!Number.isFinite(pos)) return null;
    const word = o.snap ? Object.entries(LABEL_POSITIONS).find(([, v]) => Math.abs(v - pos) <= 0.04)?.[0] : undefined;
    item = word ? (word === 'midway' ? null : word) : `pos=${shortNumber(Math.round(pos * 100) / 100)}`;
  }
  return combine(d.text, changeLabelItems(d, x.l, POSITION, item));
}

/** A label removed (an entry with its comma, or the older syntax's group with its `[…]`). An arrow that ends at a name the label gives is not removed: use `labelUsers` first. */
export function removeLabel(d: Diagram, arrow: CdArrow, k: number): Replacement[] | null {
  const x = labelOf(d, arrow, k);
  if (!x) return null;
  const { a, l } = x;
  if (l.form === 'group') return finish(d, [{ from: l.span.from, to: l.span.to, insert: '' }]);
  const entry = a.options?.list.find((e) => e.span.from === l.span.from);
  if (!entry || !a.options) return null;
  return finish(d, dropEntries(a.options, [entry], a.syntax !== 'current'));
}

/** The arrows that end at a name a label gives (a 2-cell's ends): removing the label breaks them. */
export function labelUsers(d: Diagram, arrow: CdArrow, k: number): CdArrow[] {
  const x = labelOf(d, arrow, k);
  if (!x?.l.options) return [];
  const names = [...d.text.slice(x.l.options.from, x.l.options.to).matchAll(/\b(?:name|alias)\s*=\s*([^,}\]\s]+)/g)].map((m) => m[1]!);
  return d.arrows.filter((b) => [b.start, b.target].some((e) => e.kind === 'name' && names.includes(e.name)));
}

// ---------------------------------------------------------------- heads, tails and lines (§1.4)

export const HEADS: readonly string[] = ['two heads', 'harpoon', "harpoon'", 'no head'];
export const TAILS: readonly string[] = ['hook', "hook'", 'tail', 'maps to'];
export const LINES: readonly string[] = ['dashed', 'dotted', 'squiggly', 'Rightarrow', 'equal', 'dash', 'phantom'];
/** The library a key needs (Apply adds it as stage 5 adds libraries). */
export const PART_LIBRARIES: Readonly<Record<string, string>> = { squiggly: 'decorations.pathmorphing' };

export interface ArrowParts {
  head: string | null;
  tail: string | null;
  line: string | null;
}

/** Whole arrows by name that point at the target, as parts. */
const WHOLE: Readonly<Record<string, Partial<ArrowParts>>> = {
  rightarrow: {},
  hookrightarrow: { tail: 'hook' },
  rightarrowtail: { tail: 'tail' },
  mapsto: { tail: 'maps to' },
  twoheadrightarrow: { head: 'two heads' },
  rightharpoonup: { head: 'harpoon' },
  rightharpoondown: { head: "harpoon'" },
  dashrightarrow: { line: 'dashed' },
  rightsquigarrow: { line: 'squiggly' },
  equals: { line: 'equal' },
};
/** Whole arrows by name the pickers cannot show (they point back, or both ways). */
const OTHER_WHOLE = new Set(['leftarrow', 'Leftarrow', 'leftrightarrow', 'Leftrightarrow', 'mapsfrom', 'Mapsto', 'Mapsfrom', 'hookleftarrow', 'leftharpoonup', 'leftharpoondown', 'leftarrowtail', 'twoheadleftarrow', 'dashleftarrow', 'leftsquigarrow', 'leftrightsquigarrow']);
const PART = (k: string): boolean => HEADS.includes(k) || TAILS.includes(k) || LINES.includes(k) || k in WHOLE;

/** The arrow's head, tail and line as the pickers show them (a whole name as its parts); null when it is written by a name the pickers cannot show (`leftarrow`). */
export function arrowParts(d: Diagram, arrow: CdArrow): ArrowParts | null {
  const a = ownArrow(d, arrow);
  if (!a) return null;
  const parts: ArrowParts = { head: null, tail: null, line: null };
  for (const o of a.options?.list ?? []) {
    if (o.value) continue;
    if (OTHER_WHOLE.has(o.key)) return null;
    if (o.key in WHOLE) Object.assign(parts, { head: null, tail: null, line: null }, WHOLE[o.key]);
    else if (HEADS.includes(o.key)) parts.head = o.key;
    else if (TAILS.includes(o.key)) parts.tail = o.key;
    else if (LINES.includes(o.key)) parts.line = o.key;
  }
  return parts;
}

/**
 * One picker's choice written (null: none, tikz-cd's default): the arrow's part keys and whole names
 * replaced by the keys of the new arrow, line first, then tail, then head (§3.6).
 */
export function setArrowPart(d: Diagram, arrow: CdArrow, group: keyof ArrowParts, key: string | null): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a || !a.whole) return null;
  const allowed = group === 'head' ? HEADS : group === 'tail' ? TAILS : LINES;
  if (key !== null && !allowed.includes(key)) return null;
  const parts = arrowParts(d, a);
  if (!parts) return null;
  parts[group] = key;
  const keys = [parts.line, parts.tail, parts.head].filter((k): k is string => !!k);
  return combine(d.text, replaceEntries(d, a, (o) => !o.value && PART(o.key), keys.length ? keys.join(', ') : null));
}

// ---------------------------------------------------------------- colour

/** Whether an entry is a colour: a bare colour (one of TikZ's, a mix, or one of the document's) or `color=`. */
const colourEntry = (o: Option, names: readonly string[]): boolean => o.key === 'color' || (!o.value && isColour(o.key) && (COLOURS.includes(o.key) || o.key.includes('!') || names.includes(o.key)));

/** The arrow's colour (the last colour entry), or null. */
export function arrowColour(d: Diagram, arrow: CdArrow, names: readonly string[] = []): string | null {
  const a = ownArrow(d, arrow);
  const o = (a?.options?.list ?? []).filter((e) => colourEntry(e, names)).pop();
  return o ? (o.value ? d.text.slice(o.value.from, o.value.to).trim() : o.key) : null;
}

/** The arrow's colour set (a bare colour key, which its labels take too) or removed; every colour entry replaced. `names`: the document's colours. */
export function setArrowColour(d: Diagram, arrow: CdArrow, colour: string | null, names: readonly string[] = []): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a || !a.whole || (colour !== null && !isColour(colour))) return null;
  return combine(d.text, replaceEntries(d, a, (o) => colourEntry(o, names), colour));
}

/** A label's colour set or removed. */
export function setLabelColour(d: Diagram, arrow: CdArrow, k: number, colour: string | null, names: readonly string[] = []): Replacement[] | null {
  const x = labelOf(d, arrow, k);
  if (!x || (colour !== null && !isColour(colour))) return null;
  const isC = (i: string): boolean => keyOf(i) === 'color' || (!i.includes('=') && isColour(i) && (COLOURS.includes(i) || i.includes('!') || names.includes(i)));
  return combine(d.text, changeLabelItems(d, x.l, isC, colour));
}

/** A cell's colour (its node's, in `|[…]|`) set or removed; every colour entry replaced by one. */
export function setCellColour(d: Diagram, p: Place, colour: string | null, names: readonly string[] = []): Replacement[] | null {
  const c = diagramCell(d, p.row, p.column);
  if (!c || c.empty || (colour !== null && !isColour(colour))) return null;
  const list = c.prefix?.options;
  const old = (list?.list ?? []).filter((o) => colourEntry(o, names));
  if (!list || old.length === 0) return colour === null ? [] : setDiagramCellOption(d, p, colour, true);
  const all = list.list;
  if (colour === null && old.length === all.length) {
    if (c.prefix!.name) return combine(d.text, [{ from: list.span.from, to: list.span.to, insert: '' }]);
    let to = c.prefix!.span.to;
    while (d.text[to] === ' ') to++;
    return combine(d.text, [{ from: c.prefix!.span.from, to, insert: '' }]);
  }
  const gone = new Set(colour === null ? old : old.slice(1));
  const reps: Replacement[] = colour === null ? [] : [{ from: old[0]!.span.from, to: old[0]!.span.to, insert: colour }];
  for (let i = 0; i < all.length; i++) {
    if (!gone.has(all[i]!)) continue;
    let k = i;
    while (k + 1 < all.length && gone.has(all[k + 1]!)) k++;
    reps.push(k + 1 < all.length ? { from: all[i]!.span.from, to: all[k + 1]!.span.from, insert: '' } : { from: all[i - 1]!.span.to, to: all[k]!.span.to, insert: '' });
    i = k;
  }
  return combine(d.text, reps);
}

// ---------------------------------------------------------------- crossing over (§3.6)

/** A drawn path as a polyline (curves sampled). */
function polyline(path: string): Array<[number, number]> {
  const pts = softPath(path);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    const [kind, x, y] = pts[i]!;
    if (kind === 'curvetosupporta' && i + 2 < pts.length && out.length) {
      const [x0, y0] = out[out.length - 1]!;
      const [, x1, y1] = pts[i]!;
      const [, x2, y2] = pts[i + 1]!;
      const [, x3, y3] = pts[i + 2]!;
      for (let k = 1; k <= 12; k++) {
        const t = k / 12;
        const u = 1 - t;
        out.push([u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3]);
      }
      i += 2;
    } else if (kind === 'moveto' || kind === 'lineto' || kind === 'curveto') out.push([x, y]);
  }
  return out;
}

function segmentsCross(p: [number, number], q: [number, number], r: [number, number], s: [number, number]): boolean {
  const d1x = q[0] - p[0];
  const d1y = q[1] - p[1];
  const d2x = s[0] - r[0];
  const d2y = s[1] - r[1];
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-9) return false;
  const t = ((r[0] - p[0]) * d2y - (r[1] - p[1]) * d2x) / den;
  const u = ((r[0] - p[0]) * d1y - (r[1] - p[1]) * d1x) / den;
  return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
}

/** The arrows (by index) whose drawn paths cross this arrow's in the run. */
export function arrowsCrossed(d: Diagram, arrow: CdArrow, match: DiagramMatch | null): number[] {
  const a = ownArrow(d, arrow);
  if (!a || !match) return [];
  const pathOf = (x: CdArrow): Array<[number, number]> => {
    // the match may be of another reading of the same text: the arrow by its span
    const st = match.arrows.find((m) => m.arrow === x || (m.arrow.span.from === x.span.from && m.arrow.span.to === x.span.to))?.statement;
    return st?.path ? polyline(st.path) : [];
  };
  const mine = pathOf(a);
  const out: number[] = [];
  d.arrows.forEach((b, j) => {
    if (b === a) return;
    const other = pathOf(b);
    for (let i = 1; i < mine.length; i++)
      for (let k = 1; k < other.length; k++)
        if (segmentsCross(mine[i - 1]!, mine[i]!, other[k - 1]!, other[k]!)) {
          out.push(j);
          return;
        }
  });
  return out;
}

/**
 * `crossing over` set or removed (§3.6). Set, it also puts the arrow after the arrows it crosses
 * (`crossed`, by index: `arrowsCrossed` from the run) in the drawing order: after the last of them, in
 * its cell when that is where the arrow is, else in the first of the target's cell (current syntax)
 * and the last cell with text that is not before it, by rule R. Null when an arrow between would end
 * at a name its labels give.
 */
export function setCrossingOver(d: Diagram, arrow: CdArrow, on: boolean, crossed: readonly number[] = []): Replacement[] | null {
  const a = ownArrow(d, arrow);
  if (!a || !a.whole) return null;
  const s = d.text;
  const key = replaceEntries(d, a, (o) => o.key === 'crossing over', on ? 'crossing over' : null);
  const i = d.arrows.indexOf(a);
  const j = Math.max(-1, ...crossed.filter((k) => k > i && k < d.arrows.length));
  if (!on || j < 0) return combine(s, key);
  const last = d.arrows[j]!;
  // already after it in the drawing order
  if (order(a.home) > order(last.home)) return combine(s, key);
  const made = labelNames(d, a);
  if (d.arrows.slice(i + 1, j + 1).some((b) => [b.start, b.target].some((e) => e.kind === 'name' && made.includes(e.name)))) return null;
  const cells = d.rows.flatMap((r) => r.cells).filter((c) => !c.empty);
  const lastCell = cells.reduce<Place>((x, c) => (order(c) > order(x) ? { row: c.row, column: c.column } : x), { row: 1, column: 1 });
  const t = placeOf(a.target);
  const floor = order(last.home);
  const home: Place = [...(order(a.home) >= floor ? [a.home] : []), ...(t && a.syntax === 'current' && order(t) >= floor && cells.some((c) => c.row === t.row && c.column === t.column) ? [t] : []), lastCell].find(
    (p) => order(p) >= floor,
  )!;
  const ends = arrowReps(d, a, home, placeOf(a.start), t);
  const inArrow = ends && combine(s, [...key, ...ends]);
  if (!inArrow) return null;
  const text = applyReplacements(s.slice(a.span.from, a.span.to), inArrow.map((r) => ({ from: r.from - a.span.from, to: r.to - a.span.from, insert: r.insert })));
  // in the home: after the last arrow there that is not after `last` in the order, else before the first, else at the end
  const dest = diagramCell(d, home.row, home.column)!;
  const others = dest.arrows.filter((b) => b !== a);
  const before = others.filter((b) => d.arrows.indexOf(b) <= j).pop();
  const ownLine = (b: CdArrow): boolean => s.slice(gapBefore(s, b.span.from), b.span.from).includes('\n');
  let ins: Replacement;
  if (before) ins = { from: before.span.to, to: before.span.to, insert: ownLine(before) ? `\n${indentOf(s, before.span.from)}${text}` : ` ${text}` };
  else if (others[0]) ins = { from: others[0].span.from, to: others[0].span.from, insert: `${text} ` };
  else ins = { from: dest.content.to, to: dest.content.to, insert: ` ${text}` };
  return finish(d, [{ from: gapBefore(s, a.span.from), to: a.span.to, insert: '' }, ins]);
}

function indentOf(s: string, at: number): string {
  const start = s.lastIndexOf('\n', at - 1) + 1;
  return /^[ \t]*/.exec(s.slice(start))![0];
}

// ---------------------------------------------------------------- 2-cells (§3.8)

/** Every name the diagram's text gives (labels', cells'), so that a new one is not among them. */
function namesTaken(d: Diagram): Set<string> {
  const out = new Set<string>();
  for (const a of d.arrows) for (const n of labelNames(d, a)) out.add(n);
  for (const r of d.rows) for (const c of r.cells) for (const n of c.names) out.add(n);
  for (const m of d.text.matchAll(/\b(?:name|alias)\s*=\s*([^,}\]\s]+)/g)) out.add(m[1]!);
  return out;
}

/**
 * A 2-cell from one arrow to another (§3.8): each gets `""{name=…, anchor=center, inner sep=0}` unless
 * it has a named label already (which lends its name), and `\arrow[Rightarrow, from=…, to=…, shorten
 * <=2pt, shorten >=2pt]` is written after the later of the two (in its cell; in an absolute diagram
 * after the last arrow), with `label` as its label when given.
 */
export function drawTwoCell(d: Diagram, fromArrow: CdArrow, toArrow: CdArrow, o: { label?: string } = {}): Replacement[] | null {
  const a = ownArrow(d, fromArrow);
  const b = ownArrow(d, toArrow);
  if (!a || !b || a === b || !a.whole || !b.whole || (o.label !== undefined && !balanced(o.label))) return null;
  const s = d.text;
  const taken = namesTaken(d);
  const reps: Replacement[] = [];
  const nameFor = (x: CdArrow, want: string): string => {
    const has = labelNames(d, x)[0];
    if (has) return has;
    const n = proposeName(want, taken);
    taken.add(n);
    // the form programs write: no size, on the arrow (§1.5)
    const add = addLabelEntry(d, x, `""{name=${n}, anchor=center, inner sep=0}`);
    if (!add) throw new Error('no label');
    reps.push(...add);
    return n;
  };
  let p: string;
  let q: string;
  try {
    p = nameFor(a, 'p');
    q = nameFor(b, 'q');
  } catch {
    return null;
  }
  const label = o.label !== undefined ? `, "${quotedText(o.label)}"` : '';
  const text = `\\${d.command}[Rightarrow, from=${p}, to=${q}, shorten <=2pt, shorten >=2pt${label}]`;
  const later = d.arrows.indexOf(a) > d.arrows.indexOf(b) ? a : b;
  const lastArrow = d.arrows[d.arrows.length - 1]!;
  const after = d.manner === 'absolute' ? lastArrow : later;
  const ownLine = d.manner === 'absolute' || s.slice(gapBefore(s, after.span.from), after.span.from).includes('\n');
  reps.push({ from: after.span.to, to: after.span.to, insert: ownLine ? `\n${indentOf(s, after.span.from)}${text}` : ` ${text}` });
  return finish(d, reps);
}

// ---------------------------------------------------------------- the diagram's options

/** The value of one of the diagram's options (the last entry of that key): `true` for a key alone, null when not written. */
export function diagramOption(d: Diagram, key: string): string | true | null {
  const o = (d.options?.list ?? []).filter((e) => e.key === key).pop();
  return o ? (o.value ? d.text.slice(o.value.from, o.value.to).trim() : true) : null;
}

/** One of the diagram's options set (`true`: the key alone) or removed (the brackets with the last); every entry of that key replaced by one. */
export function setDiagramOption(d: Diagram, key: string, value: string | true | null): Replacement[] | null {
  if (!key.trim() || /[[\],=]/.test(key) || (typeof value === 'string' && !balanced(value))) return null;
  const s = d.text;
  const entry = value === null ? null : value === true ? key : `${key}=${/[,=\]]/.test(value) && !/^\{.*\}$/.test(value) ? `{${value}}` : value}`;
  const list: Options | null = d.options;
  const found = (list?.list ?? []).filter((e) => e.key === key);
  if (!list || list.list.length === 0) {
    if (entry === null) return [];
    return list ? combine(s, [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry }]) : combine(s, [{ from: d.begin.to, to: d.begin.to, insert: `[${entry}]` }]);
  }
  if (found.length === 0) return entry === null ? [] : combine(s, [{ from: list.list[list.list.length - 1]!.span.to, to: list.list[list.list.length - 1]!.span.to, insert: `, ${entry}` }]);
  const drop = (ops: Option[]): Replacement[] => {
    const all = list.list;
    if (ops.length === all.length) return [{ from: list.span.from, to: list.span.to, insert: '' }];
    const gone = new Set(ops);
    const out: Replacement[] = [];
    for (let i = 0; i < all.length; i++) {
      if (!gone.has(all[i]!)) continue;
      let k = i;
      while (k + 1 < all.length && gone.has(all[k + 1]!)) k++;
      out.push(k + 1 < all.length ? { from: all[i]!.span.from, to: all[k + 1]!.span.from, insert: '' } : { from: all[i - 1]!.span.to, to: all[k]!.span.to, insert: '' });
      i = k;
    }
    return out;
  };
  if (entry === null) return combine(s, drop(found));
  return combine(s, [{ from: found[0]!.span.from, to: found[0]!.span.to, insert: entry }, ...drop(found.slice(1))]);
}
