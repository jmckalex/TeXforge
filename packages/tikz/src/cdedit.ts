/**
 * A tikz-cd diagram edited as a grid (docs/24 §3, stage C3's model): every edit a pure function of the
 * diagram as read (cd.ts) returning replacements in its text, in the manner the diagram is written in.
 * Nothing has coordinates: a cell is at a place, an arrow joins two cells, and an edit of the grid is a
 * map of places (§3.1) under which every arrow keeps joining the same two cells, its ends rewritten
 * by rule R (§3.2): a place's numbers renumbered, letters kept when they still make the step, a name
 * left alone. The older syntax and the short commands are edited in their own syntax, never
 * converted (§10, 10). Null: the edit is not offered (or not possible in that form).
 */
import type { CdArrow, CdCell, CdEnd, Diagram } from './cd.ts';
import { diagramCell, diagramCells, directionStep, readDiagram, SHORT_ARROWS } from './cd.ts';
import type { DiagramMatch } from './cdmatch.ts';
import { softPath } from './capture.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements } from './edit.ts';
import type { Option, Options, Span } from './parse.ts';
import { UNIT } from './geometry.ts';
import { groupEnd, lengthPt, shortNumber } from './texts.ts';

/** A place of the grid (1-based). */
export interface Place {
  row: number;
  column: number;
}

export const samePlace = (a: Place | null | undefined, b: Place | null | undefined): boolean => !!a && !!b && a.row === b.row && a.column === b.column;
export const placeOf = (e: CdEnd): Place | null => (e.kind === 'place' ? { row: e.row, column: e.column } : null);
export const order = (p: Place): number => p.row * 1_000_000 + p.column;
const isPlaceText = (v: string): boolean => /^\d+-\d+$/.test(v);

/**
 * Letters for a step of (rows down, columns right): |Δrow| times `d` or `u` and |Δcolumn| times `r`
 * or `l`, horizontal first when `like` (the letters they replace) began with a horizontal one.
 */
export function directionLetters(dRow: number, dColumn: number, like: string | null = null): string {
  const v = (dRow > 0 ? 'd' : 'u').repeat(Math.abs(dRow));
  const h = (dColumn > 0 ? 'r' : 'l').repeat(Math.abs(dColumn));
  return like && /^[lr]/.test(like) ? h + v : v + h;
}

/** A value's text without its braces and blanks, and where that text is. */
export function inner(s: string, sp: Span): Span {
  let { from, to } = sp;
  while (from < to && /\s/.test(s[from]!)) from++;
  while (to > from && /\s/.test(s[to - 1]!)) to--;
  if (s[from] === '{' && s[to - 1] === '}' && groupEnd(s, from, to) === to) {
    from++;
    to--;
    while (from < to && /\s/.test(s[from]!)) from++;
    while (to > from && /\s/.test(s[to - 1]!)) to--;
  }
  return { from, to };
}

/** An entry of an arrow's bracket removed with its comma; never the brackets (`\arrow` alone would read its next token as a direction). */
export function dropEntry(list: Options, op: Option): Replacement {
  const i = list.list.indexOf(op);
  const next = list.list[i + 1];
  const prev = list.list[i - 1];
  if (next) return { from: op.span.from, to: next.span.from, insert: '' };
  if (prev) return { from: prev.span.to, to: op.span.to, insert: '' };
  return { from: list.span.from + 1, to: list.span.to - 1, insert: '' };
}

/** An entry added to an arrow's bracket, first or last; a bracket made after the command when it has none. */
export function addEntry(s: string, a: CdArrow, entry: string, first: boolean): Replacement {
  const list = a.options;
  if (!list) return { from: a.commandSpan.to, to: a.commandSpan.to, insert: `[${entry}]` };
  if (list.list.length === 0) return { from: list.span.from + 1, to: list.span.to - 1, insert: entry };
  const sep = /,\s/.test(s.slice(list.span.from, list.span.to)) || list.list.length === 1 ? ', ' : ',';
  return first ? { from: list.list[0]!.span.from, to: list.list[0]!.span.from, insert: `${entry}${sep}` } : { from: list.list[list.list.length - 1]!.span.to, to: list.list[list.list.length - 1]!.span.to, insert: `${sep}${entry}` };
}

/** A replacement narrowed to the characters it changes (the text it shares at either end with what it replaces left alone). */
function narrow(text: string, r: Replacement): Replacement {
  let { from, to } = r;
  let ins = r.insert;
  let a = 0;
  while (from + a < to && a < ins.length && text[from + a] === ins[a]) a++;
  from += a;
  ins = ins.slice(a);
  let b = 0;
  while (to - b > from && b < ins.length && text[to - b - 1] === ins[ins.length - b - 1]) b++;
  return { from, to: to - b, insert: ins.slice(0, ins.length - b) };
}

/**
 * Replacements made safe to apply together: each narrowed to what it changes, sorted, an insertion
 * and a replacement at one offset merged (the insertion first), anything else that overlaps refused
 * (null).
 */
export function combine(text: string, reps: readonly Replacement[]): Replacement[] | null {
  const sorted = reps
    .filter((r) => text.slice(r.from, r.to) !== r.insert)
    .map((r) => narrow(text, r))
    .sort((a, b) => a.from - b.from || a.to - a.from - (b.to - b.from));
  const out: Replacement[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from < last.to) return null;
    if (last && last.from === last.to && last.to === r.from) {
      out[out.length - 1] = { from: r.from, to: r.to, insert: last.insert + r.insert };
      continue;
    }
    out.push({ ...r });
  }
  return out;
}

/** Which entry writes an arrow's target: the later of its letters and its `to=`, else the older syntax's group, else its short command's name. */
function targetWriter(a: CdArrow): 'to' | 'direction' | 'group' | 'short' | 'home' {
  if (a.to && (!a.direction || a.to.span.from > a.direction.span.from)) return 'to';
  if (a.direction) return 'direction';
  if (a.group) return 'group';
  if (a.syntax === 'short') return 'short';
  return 'home';
}

/** The short command for a step, the same letters in any order (`\drar` for `rd`); null when tikz-cd has none. */
function shortFor(letters: string): string | null {
  const key = [...letters].sort().join('');
  return Object.entries(SHORT_ARROWS).find(([, v]) => [...v].sort().join('') === key)?.[0] ?? null;
}

/** Which ends written as names become places (a retarget or restart of a 2-cell's arrow; rule R leaves names alone). */
export interface Rename {
  start?: boolean;
  target?: boolean;
}

/**
 * Rule R (§3.2): an arrow's text when it is written in `home` and joins `start` and `target` (places
 * of the new grid; null: the end is a name, which goes where its node goes). Null when its form cannot
 * say it (the older syntax or a short command whose target would be its home).
 */
export function arrowText(d: Diagram, a: CdArrow, home: Place, start: Place | null, target: Place | null, rename: Rename = {}): string | null {
  const all = arrowReps(d, a, home, start, target, rename);
  if (!all) return null;
  return applyReplacements(d.text.slice(a.span.from, a.span.to), all.map((r) => ({ from: r.from - a.span.from, to: r.to - a.span.from, insert: r.insert })));
}

/** Rule R as replacements in the diagram's text (inside the arrow's span), combined; null as `arrowText`. */
export function arrowReps(d: Diagram, a: CdArrow, home: Place, start: Place | null, target: Place | null, rename: Rename = {}): Replacement[] | null {
  const s = d.text;
  const reps: Replacement[] = [];
  // entries removed and entries added, written together at the end (an added entry takes a removed one's place)
  const drops: Option[] = [];
  const adds: Array<{ text: string; first: boolean }> = [];
  const entries = a.options?.list ?? [];
  const targetEntries = entries.filter((o) => o.key === 'to' || (!o.value && /^[lrud]+$/.test(o.key)));
  const startEntries = entries.filter((o) => o.key === 'from');
  const placeFormed = a.startForm === 'place' || a.targetForm === 'place' || d.manner === 'absolute';
  const say = (p: Place, like: string | null): string =>
    (like !== null && isPlaceText(like)) || (like === null && placeFormed) ? `${p.row}-${p.column}` : directionLetters(p.row - home.row, p.column - home.column, like);
  const makes = (letters: string, p: Place): boolean => {
    const [dr, dc] = directionStep(letters);
    return dr === p.row - home.row && dc === p.column - home.column;
  };
  /** A value written as a place or letters (or a name, when it is renamed), for its new place. */
  const value = (sp: Span, p: Place, entry: Option | null, force = false): boolean => {
    const v = inner(s, sp);
    const t = s.slice(v.from, v.to);
    const all = entry?.key === 'from' ? startEntries : targetEntries;
    if (isPlaceText(t)) {
      if (t !== `${p.row}-${p.column}`) reps.push({ from: v.from, to: v.to, insert: `${p.row}-${p.column}` });
    } else if (/^[lrud]+$/.test(t)) {
      if (samePlace(p, home)) {
        if (!entry || !a.options) return false;
        drops.push(...all);
      } else if (!makes(t, p)) reps.push({ from: v.from, to: v.to, insert: say(p, t) });
    } else if (force) {
      if (samePlace(p, home)) {
        if (!entry || !a.options) return false;
        drops.push(...all);
      } else reps.push({ from: v.from, to: v.to, insert: say(p, null) });
    }
    return true;
  };
  if (target) {
    const zero = samePlace(target, home);
    switch (targetWriter(a)) {
      case 'to':
        if (!value(a.to!.value!, target, a.to, rename.target)) return null;
        break;
      case 'direction': {
        const e = a.direction!;
        if (zero) drops.push(...targetEntries);
        else if (!makes(e.key, target)) reps.push({ from: e.keySpan.from, to: e.keySpan.to, insert: say(target, e.key) });
        break;
      }
      case 'group':
        if (zero) return null;
        if (!value({ from: a.group!.from + 1, to: a.group!.to - 1 }, target, null)) return null;
        break;
      case 'short': {
        if (zero) return null;
        const old = SHORT_ARROWS[a.command]!;
        if (!makes(old, target)) {
          const n = directionLetters(target.row - home.row, target.column - home.column, old);
          const other = shortFor(n);
          if (other) reps.push({ from: a.commandSpan.from + 1, to: a.commandSpan.to, insert: other });
          else {
            // the same syntax in its general form: `\arrow[…]{letters}`, its label groups as they were
            reps.push({ from: a.commandSpan.from + 1, to: a.commandSpan.to, insert: 'arrow' });
            const at = a.options ? a.options.span.to : a.commandSpan.to;
            reps.push({ from: at, to: at, insert: `{${n}}` });
          }
        }
        break;
      }
      case 'home':
        if (!zero) adds.push({ text: `to=${say(target, null)}`, first: false });
        break;
    }
  }
  if (start) {
    if (a.from) {
      if (!value(a.from.value!, start, a.from, rename.start)) return null;
    } else if (!samePlace(start, home)) adds.push({ text: `from=${say(start, null)}`, first: true });
  }
  const gone = [...new Set(drops)];
  const list = a.options;
  // a value change inside a removed entry goes with it
  const kept = reps.filter((r) => !gone.some((o) => o.span.from <= r.from && r.to <= o.span.to));
  adds.sort((x, y) => Number(y.first) - Number(x.first));
  while (gone.length && adds.length) {
    const o = gone.shift()!;
    kept.push({ from: o.span.from, to: o.span.to, insert: adds.shift()!.text });
  }
  if (gone.length) kept.push(...dropEntries(list!, gone, false));
  if (adds.length) {
    if (!list || list.list.length === 0) {
      const text = adds.map((x) => x.text).join(', ');
      kept.push(list ? { from: list.span.from + 1, to: list.span.to - 1, insert: text } : { from: a.commandSpan.to, to: a.commandSpan.to, insert: `[${text}]` });
    } else for (const x of adds) kept.push(addEntry(s, a, x.text, x.first));
  }
  return combine(s, kept);
}

/** Several entries of an option list removed with their commas; the brackets with the last only when `brackets` (an arrow in the current syntax keeps `[]`). */
export function dropEntries(list: Options, ops: readonly Option[], brackets: boolean): Replacement[] {
  const gone = new Set(ops);
  const all = list.list;
  if (all.every((o) => gone.has(o))) return [brackets ? { from: list.span.from, to: list.span.to, insert: '' } : { from: list.span.from + 1, to: list.span.to - 1, insert: '' }];
  const out: Replacement[] = [];
  for (let i = 0; i < all.length; i++) {
    if (!gone.has(all[i]!)) continue;
    let j = i;
    while (j + 1 < all.length && gone.has(all[j + 1]!)) j++;
    out.push(j + 1 < all.length ? { from: all[i]!.span.from, to: all[j + 1]!.span.from, insert: '' } : { from: all[i - 1]!.span.to, to: all[j]!.span.to, insert: '' });
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------- the layout of cells and arrows

/** Pairs of arrows (by index in reading order) whose drawing order has to stay (§3.4, step 2). */
export type Bound = (earlier: number, later: number) => boolean;

/** Keys that put no ink over another arrow: the ends, labels, heads, tails and lines, shifts, bends, anchors, `shorten`. */
const NEUTRAL =
  /^(to|from|[lrud]+|swap|'|phantom|description|marking|near start|near end|very near start|very near end|pos|shift left|shift right|shift|xshift|yshift|bend left|bend right|in|out|looseness|loop|loop left|loop right|loop above|loop below|hook'?|two heads|tail|maps to|harpoon'?|no head|no tail|dashed|dotted|squiggly|equal|dash|Rightarrow|Leftarrow|Leftrightarrow|rightarrow|leftarrow|leftrightarrow|dashrightarrow|dashleftarrow|hookrightarrow|hookleftarrow|twoheadrightarrow|twoheadleftarrow|rightarrowtail|leftarrowtail|mapsto|mapsfrom|rightharpoonup|rightharpoondown|leftharpoonup|leftharpoondown|rightsquigarrow|leftsquigarrow|leftrightsquigarrow|shorten|shorten <|shorten >|start anchor|end anchor)$/;

/** The names a label of an arrow makes (`name=`, `alias=` among its options). */
export function labelNames(d: Diagram, a: CdArrow): string[] {
  return a.labels.flatMap((l) => (l.options ? [...d.text.slice(l.options.from, l.options.to).matchAll(/\b(?:name|alias)\s*=\s*([^,}\]\s]+)/g)].map((m) => m[1]!) : []));
}

/**
 * The bound pairs of §3.4, step 2: the later arrow ends at a name a label of the earlier makes; or one
 * of the two has a key outside the neutral ones (a colour, `crossing over`, a style of the author's)
 * and their paths in the capture, each grown by 8 pt, meet. Without a run, any two such arrows are bound.
 */
export function boundPairs(d: Diagram, match: DiagramMatch | null = null): Bound {
  const made = d.arrows.map((a) => labelNames(d, a));
  const used = d.arrows.map((a) => [a.start, a.target].flatMap((e) => (e.kind === 'name' ? [e.name] : [])));
  const inks = d.arrows.map((a) => (a.options?.list ?? []).some((o) => !o.key.startsWith('"') && !NEUTRAL.test(o.key)));
  const boxes = d.arrows.map((a) => {
    // the match may be of another reading of the same text: the arrow by its span
    const st = match?.arrows.find((m) => m.arrow === a || (m.arrow.span.from === a.span.from && m.arrow.span.to === a.span.to))?.statement;
    const pts = st?.path ? softPath(st.path) : [];
    if (pts.length === 0) return null;
    const xs = pts.map((p) => p[1]);
    const ys = pts.map((p) => p[2]);
    return [Math.min(...xs) - 8, Math.min(...ys) - 8, Math.max(...xs) + 8, Math.max(...ys) + 8] as const;
  });
  const meet = (i: number, j: number): boolean => {
    const a = boxes[i];
    const b = boxes[j];
    return !a || !b || (a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]);
  };
  return (i, j) => used[j]!.some((n) => made[i]!.includes(n)) || ((inks[i]! || inks[j]!) && meet(i, j));
}

/**
 * §3.4, step 3: each arrow's home in the new grid, in reading order. `natural[i]` (null: removed),
 * `target[i]` its target's new place when that may be its home, `hasText` whether a new place holds
 * text, `last` the last such place.
 */
export function chooseHomes(d: Diagram, natural: Array<Place | null>, target: Array<Place | null>, hasText: (p: Place) => boolean, last: Place, bound: Bound): Array<Place | null> {
  const homes: Array<Place | null> = [];
  d.arrows.forEach((a, i) => {
    const n = natural[i];
    if (n === null) {
      homes.push(null);
      return;
    }
    let floor = -1;
    for (let j = 0; j < i; j++) if (homes[j] && bound(j, i)) floor = Math.max(floor, order(homes[j]!));
    const t = target[i];
    const cands = [...(n && hasText(n) ? [n] : []), ...(t && a.syntax === 'current' ? [t] : []), last];
    homes.push(cands.find((p) => order(p) >= floor) ?? last);
  });
  return homes;
}

/** Where text goes in an empty cell: after one blank following the separator before it. */
function emptyAt(s: string, c: CdCell): number {
  if (c.span.from < c.span.to && s[c.span.from] === ' ') return c.span.from + 1;
  // a place after a separator that ends its line (a row's last, before `\end{tikzcd}` or `\\` on the next line): on the separator's line, not after the line's end
  if (c.column > 1 && s.slice(c.span.from, c.content.from).includes('\n')) return c.span.from;
  return c.content.from;
}

export interface Layout {
  /** A cell's place in the new grid; null: the cell goes with the structure. */
  place: (c: CdCell) => Place | null;
  /** The cell whose content comes to this cell's place in the text (default: its own). */
  source?: (c: CdCell) => CdCell | null;
  /** Each arrow's home in the new grid (null: removed) and its text there. */
  homes: Array<Place | null>;
  texts: Array<string | null>;
  /** The places arrows start or end at after the edit: a cell there keeps a node (`{}` when nothing else is left in it). */
  ends?: readonly Place[];
}

/**
 * Steps 5 and 6 of §3.4: each place's content. A cell whose arrows all stay gets each changed arrow
 * replaced in place; one that loses or gains arrows (or gets another cell's content) is written again:
 * its arrows that leave cut out with the blanks before them, those that arrive put after the last
 * arrow before them in reading order (before the first, or at the end), with one blank.
 */
export function layOut(d: Diagram, l: Layout): Replacement[] {
  const s = d.text;
  const index = new Map(d.arrows.map((a, i) => [a, i]));
  const out: Replacement[] = [];
  for (const dest of diagramCells(d)) {
    const here = l.place(dest);
    if (!here) continue;
    const src = l.source ? l.source(dest) : dest;
    const own = src?.arrows ?? [];
    const stays = (a: CdArrow): boolean => samePlace(l.homes[index.get(a)!], here);
    const arrivals = d.arrows.filter((a, i) => samePlace(l.homes[i], here) && !own.includes(a));
    const leaves = own.filter((a) => !stays(a));
    if (src === dest && arrivals.length === 0 && leaves.length === 0) {
      for (const a of own) {
        const t = l.texts[index.get(a)!]!;
        if (t !== s.slice(a.span.from, a.span.to)) out.push({ from: a.span.from, to: a.span.to, insert: t });
      }
      continue;
    }
    const parts: Array<{ text: string; index: number }> = [];
    if (src && !src.empty) {
      let at = src.content.from;
      for (const a of own) {
        const i = index.get(a)!;
        const before = s.slice(at, a.span.from);
        if (stays(a)) parts.push({ text: before, index: -1 }, { text: l.texts[i]!, index: i });
        else parts.push({ text: before.replace(/\s+$/, ''), index: -1 });
        at = a.span.to;
      }
      parts.push({ text: s.slice(at, src.content.to), index: -1 });
    }
    const lastInRow = d.rows[dest.row - 1]?.cells.length === dest.column;
    for (const a of arrivals) {
      const i = index.get(a)!;
      // the blanks it had: kept when it stays where it was in the text, or ends a row's last cell on a line of its own (programs' manner)
      const was = /\s*$/.exec(s.slice(0, a.span.from))![0];
      const keep = was && (dest.arrows.includes(a) || (lastInRow && was.includes('\n')));
      let k = -1;
      parts.forEach((p, n) => {
        if (p.index >= 0 && p.index < i) k = n;
      });
      if (k >= 0) parts.splice(k + 1, 0, { text: `${keep && k === parts.length - 1 ? was : ' '}${l.texts[i]!}`, index: i });
      else {
        const f = parts.findIndex((p) => p.index >= 0);
        if (f >= 0) parts.splice(f, 0, { text: `${l.texts[i]!} `, index: i });
        else parts.push({ text: (parts.some((p) => p.text.trim()) ? (keep ? was : ' ') : '') + l.texts[i]!, index: i });
      }
    }
    let content = parts
      .map((p) => p.text)
      .join('')
      .trim();
    // a cell of arrows alone whose arrows all left: an arrow still ends there, so its node stays
    if (content === '' && l.ends?.some((e) => samePlace(e, here))) content = '{}';
    if (dest.empty) {
      if (content === '') continue;
      const p = emptyAt(s, dest);
      out.push({ from: p, to: p, insert: `${/\s/.test(s[p - 1] ?? ' ') ? '' : ' '}${content}${/\s/.test(s[p] ?? '') ? '' : ' '}` });
    } else if (content === '') out.push(emptied(s, dest.content));
    else if (content !== s.slice(dest.content.from, dest.content.to)) out.push({ from: dest.content.from, to: dest.content.to, insert: content });
  }
  return out;
}

/** A cell's content removed, with one of the two blanks it leaves between its separators. */
export function emptied(s: string, sp: Span): Replacement {
  return { from: sp.from, to: sp.to + (/[ \t]/.test(s[sp.from - 1] ?? '') && s[sp.to] === ' ' ? 1 : 0), insert: '' };
}

/** The new places of every arrow's ends, its natural home, and its target when that may be its home, under a map of places. */
function mapped(d: Diagram, sigma: (p: Place) => Place | null) {
  return d.arrows.map((a) => {
    const s = placeOf(a.start);
    const t = placeOf(a.target);
    return {
      start: s ? sigma(s) : null,
      target: t ? sigma(t) : null,
      lost: (s !== null && sigma(s) === null) || (t !== null && sigma(t) === null),
      home: sigma(a.home),
    };
  });
}

/** Every arrow written again for a map of places that keeps each in its cell (an insertion): rule R throughout. */
function remapAll(d: Diagram, sigma: (p: Place) => Place): Replacement[] | null {
  const out: Replacement[] = [];
  for (const a of d.arrows) {
    const s = placeOf(a.start);
    const t = placeOf(a.target);
    const text = arrowText(d, a, sigma(a.home), s && sigma(s), t && sigma(t));
    if (text === null) return null;
    if (text !== d.text.slice(a.span.from, a.span.to)) out.push({ from: a.span.from, to: a.span.to, insert: text });
  }
  return out;
}

// ---------------------------------------------------------------- rows and columns (§3.3)

/** An empty column before column k (1 … the number of columns): a separator in each row that reaches it, every arrow across it lengthened. */
export function insertDiagramColumn(d: Diagram, k: number): Replacement[] | null {
  if (!Number.isInteger(k) || k < 1 || k > d.columns) return null;
  const reps = remapAll(d, (p) => (p.column >= k ? { row: p.row, column: p.column + 1 } : p));
  if (!reps) return null;
  for (const row of d.rows) {
    const c = row.cells[k - 1];
    if (!c) continue;
    const at = c.empty ? emptyAt(d.text, c) : c.content.from;
    reps.push({ from: at, to: at, insert: `${d.ampersand} ` });
  }
  return finish(d, reps);
}

/** An empty row before row k (1 … the number of rows): a line of separators and `\\` before it, every arrow across it lengthened. */
export function insertDiagramRow(d: Diagram, k: number): Replacement[] | null {
  if (!Number.isInteger(k) || k < 1 || k > d.rows.length) return null;
  const reps = remapAll(d, (p) => (p.row >= k ? { row: p.row + 1, column: p.column } : p));
  if (!reps) return null;
  const s = d.text;
  const row = d.rows[k - 1]!;
  const first = row.cells[0]!;
  const at = first.empty ? emptyAt(s, first) : first.content.from;
  const separators = Array.from({ length: Math.max(0, d.columns - 1) }, () => d.ampersand).join(' ');
  const lineStart = s.lastIndexOf('\n', at - 1) + 1;
  const indent = s.slice(lineStart, at);
  if (/^[ \t]*$/.test(indent) && lineStart > d.body.from) reps.push({ from: lineStart, to: lineStart, insert: `${indent}${separators ? `${separators} ` : ''}\\\\\n` });
  else reps.push({ from: at, to: at, insert: `${separators ? `${separators} ` : ''}\\\\ ` });
  return finish(d, reps);
}

/** What a removal did: its replacements, and the arrows that went with the cells (the status line says how many). */
export interface Removal {
  replacements: Replacement[];
  removed: CdArrow[];
}

/** Arrows that end at a name a removed cell or a removed arrow's label gave: removed too, to a fixed point. */
export function cascade(d: Diagram, gone: Set<CdArrow>, goneNames: Set<string>): void {
  // a name used as an end, or as a node in the arrow's own options (`to path={… (mid) …}`)
  const mentions = (a: CdArrow, n: string): boolean => {
    if (!a.options) return false;
    const t = d.text.slice(a.options.span.from, a.options.span.to);
    const q = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\(\\s*(?:\\[[^\\]]*\\]\\s*)?${q}\\s*[.)]`).test(t);
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const a of d.arrows) {
      if (gone.has(a)) continue;
      if ([a.start, a.target].some((e) => e.kind === 'name' && goneNames.has(e.name)) || [...goneNames].some((n) => mentions(a, n))) {
        gone.add(a);
        for (const n of labelNames(d, a)) goneNames.add(n);
        changed = true;
      }
    }
  }
}

/** A removal of cells (a row or a column) under a map of places, with the structure's own replacements. */
function removeCells(d: Diagram, sigma: (p: Place) => Place | null, structure: Replacement[], bound: Bound): Removal | null {
  const m = mapped(d, sigma);
  const gone = new Set<CdArrow>();
  const goneNames = new Set<string>();
  for (const c of diagramCells(d)) if (!sigma(c)) for (const n of c.names) goneNames.add(n);
  d.arrows.forEach((a, i) => {
    if (m[i]!.lost) {
      gone.add(a);
      for (const n of labelNames(d, a)) goneNames.add(n);
    }
  });
  cascade(d, gone, goneNames);
  const cells = diagramCells(d);
  const filled = cells.filter((c) => sigma(c) && !c.empty).map((c) => sigma(c)!);
  if (filled.length === 0) return null;
  const last = filled.reduce((x, y) => (order(y) > order(x) ? y : x));
  const absolute = d.manner === 'absolute';
  const natural = d.arrows.map((a, i) => (gone.has(a) ? null : m[i]!.home === null ? (absolute ? last : undefined) : m[i]!.home)) as Array<Place | null | undefined>;
  const homes = chooseHomes(
    d,
    natural.map((n) => (n === undefined ? ({ row: 0, column: 0 } as Place) : n)),
    d.arrows.map((a, i) => (natural[i] === undefined ? m[i]!.target : null)),
    (p) => filled.some((f) => samePlace(f, p)),
    last,
    bound,
  );
  const texts = d.arrows.map((a, i) => (homes[i] ? arrowText(d, a, homes[i]!, m[i]!.start, m[i]!.target) : null));
  if (texts.some((t, i) => homes[i] && t === null)) return null;
  const ends = d.arrows.flatMap((a, i) => (gone.has(a) ? [] : [m[i]!.start, m[i]!.target].filter((p): p is Place => !!p)));
  const reps = finish(d, [...structure, ...layOut(d, { place: sigma, homes, texts, ends })]);
  return reps ? { replacements: reps, removed: d.arrows.filter((a) => gone.has(a)) } : null;
}

/** The blanks (spaces and tabs) before an offset. */
const blanksBefore = (s: string, at: number): number => {
  let k = at;
  while (k > 0 && (s[k - 1] === ' ' || s[k - 1] === '\t')) k--;
  return k;
};

/** Whether the line that ends at `at` (a newline) has a comment, which its newline ends. */
function commented(s: string, at: number): boolean {
  const line = s.slice(s.lastIndexOf('\n', at - 1) + 1, at);
  return /(^|[^\\])(\\\\)*%/.test(line);
}

/** The blanks and line ends before an offset, back to the text before them (a line end that ends a comment stays). */
export function gapBefore(s: string, at: number): number {
  let k = blanksBefore(s, at);
  while (k > 0 && s[k - 1] === '\n' && !commented(s, k - 1)) k = blanksBefore(s, k - 1);
  return k;
}

/**
 * The replacements of an edit, combined, with no blank line left in the diagram's body (a blank line
 * is a paragraph, which a matrix cannot hold): where the edit leaves one, a single replacement over
 * what changed, without it.
 */
export function finish(d: Diagram, reps: readonly Replacement[]): Replacement[] | null {
  const all = combine(d.text, reps);
  if (!all) return null;
  const out = applyReplacements(d.text, all);
  const bodyTo = out.length - (d.text.length - d.body.to);
  const body = out.slice(d.body.from, bodyTo);
  if (!/\n[ \t]*\n/.test(body)) return all;
  const fixed = out.slice(0, d.body.from) + body.replace(/\n[ \t]*(?=\n)/g, '') + out.slice(bodyTo);
  return combine(d.text, [{ from: 0, to: d.text.length, insert: fixed }]);
}

/** Row k removed with its cells and every arrow that starts or ends there; an arrow written there that joins other cells gets a new home (§3.4). */
export function deleteDiagramRow(d: Diagram, k: number, bound: Bound = boundPairs(d)): Removal | null {
  if (!Number.isInteger(k) || k < 1 || k > d.rows.length || d.rows.length < 2) return null;
  const s = d.text;
  const row = d.rows[k - 1]!;
  let structure: Replacement;
  if (row.end) structure = { from: row.span.from, to: row.end.to, insert: '' };
  else {
    const prev = d.rows[k - 2]!;
    const end = Math.max(...row.cells.map((c) => Math.max(c.content.to, c.next?.to ?? 0)));
    structure = { from: blanksBefore(s, prev.end!.from), to: end, insert: '' };
  }
  return removeCells(d, (p) => (p.row === k ? null : p.row > k ? { row: p.row - 1, column: p.column } : { row: p.row, column: p.column }), [structure], bound);
}

/** Column k removed with its cells and every arrow that starts or ends there; an arrow written there that joins other cells gets a new home (§3.4). */
export function deleteDiagramColumn(d: Diagram, k: number, bound: Bound = boundPairs(d)): Removal | null {
  if (!Number.isInteger(k) || k < 1 || k > d.columns || d.columns < 2) return null;
  const s = d.text;
  const structure: Replacement[] = [];
  // the last rows that hold nothing once the column goes are removed with the row end before them
  let t0 = d.rows.length;
  while (t0 > 1 && d.rows[t0 - 1]!.cells.every((c) => c.column === k || c.empty)) t0--;
  if (t0 < d.rows.length) {
    const lastRow = d.rows[d.rows.length - 1]!;
    const to = lastRow.end ? lastRow.end.to : Math.max(...lastRow.cells.map((c) => Math.max(c.content.to, c.next?.to ?? 0)));
    structure.push({ from: blanksBefore(s, d.rows[t0 - 1]!.end!.from), to, insert: '' });
  }
  for (const row of d.rows.slice(0, t0)) {
    const c = row.cells[k - 1];
    if (!c) continue;
    if (c.next) {
      if (k === 1) {
        let to = c.next.to;
        while (to < s.length && (s[to] === ' ' || s[to] === '\t')) to++;
        structure.push({ from: c.empty ? c.next.from : c.content.from, to, insert: '' });
      } else structure.push({ from: c.span.from, to: c.next.to, insert: '' });
    } else if (k > 1) {
      const prev = row.cells[k - 2]!;
      structure.push({ from: gapBefore(s, prev.next!.from), to: c.empty ? prev.next!.to : c.content.to, insert: '' });
    } else if (!c.empty) structure.push(emptied(s, c.content));
  }
  return removeCells(d, (p) => (p.column === k ? null : p.column > k ? { row: p.row, column: p.column - 1 } : { row: p.row, column: p.column }), structure, bound);
}

// ---------------------------------------------------------------- moving a cell (§3.4)

/**
 * The places that arrows the editor does not edit touch (§2.5): those shown (written there, starting
 * or ending there) and those drawn but not read (an author's macro's: where the run says they were
 * written, start and end). A move from or to one is not offered (§3.4).
 */
export function fixedPlaces(d: Diagram, match: DiagramMatch | null): Place[] {
  if (!match) return [];
  const out: Place[] = [];
  const add = (p: Place | null): void => {
    if (p && !out.some((q) => samePlace(p, q))) out.push({ row: p.row, column: p.column });
  };
  for (const m of match.arrows) {
    if (m.status === 'editable') continue;
    add(m.arrow.home);
    add(placeOf(m.arrow.start));
    add(placeOf(m.arrow.target));
  }
  const grid = match.grid;
  const cellAt = (name: string): Place | null => {
    const c = grid?.cells.find((x) => x.name === name);
    return c ? { row: c.row, column: c.column } : null;
  };
  for (const st of match.unread) {
    if (!st.arrow) continue;
    add({ row: st.arrow.row, column: st.arrow.column });
    add(cellAt(st.arrow.start));
    add(cellAt(st.arrow.target));
  }
  return out;
}

/**
 * The cell at `from` dragged to the place `to`: moved when `to` is empty, the two exchanged when it is
 * filled (§10, 4). A place up to one row below or one column right of the grid is made first (the
 * edit is then one replacement); text moved into a row's last place goes on the separator's line
 * (`& & D\n\end{tikzcd}`), and the empty places a move leaves at the end of a row go with their
 * separators (`trimRowEnd`), so that the move back gives the text again. Arrows go with their cells; one written away from its start stays
 * where it is; a bound pair keeps its drawing order (§3.4). Not offered (null) when an arrow listed in
 * `shown` starts, ends or is written at either place, or either is among the `fixed` (`fixedPlaces`).
 */
export function moveDiagramCell(d: Diagram, from: Place, to: Place, o: { bound?: Bound; shown?: ReadonlySet<CdArrow>; fixed?: readonly Place[] } = {}): Replacement[] | null {
  const ca = diagramCell(d, from.row, from.column);
  const cb = diagramCell(d, to.row, to.column);
  if (o.fixed?.some((p) => samePlace(p, from) || samePlace(p, to))) return null;
  if (ca && !cb && to.row >= 1 && to.column >= 1 && to.row <= d.rows.length + 1 && to.column <= d.columns + 1) {
    // the place made first; a row whose only place is its first cannot be written empty, so it is made with `{}`, exchanged, and the `{}` taken out
    let d2 = readDiagram(applyReplacements(d.text, extendDiagramTo(d, to) ?? []));
    const placeholder = !d2 || !diagramCell(d2, to.row, to.column);
    if (placeholder) d2 = readDiagram(applyReplacements(d.text, extendWith(d, to, '{}') ?? []));
    if (!d2 || !diagramCell(d2, to.row, to.column) || d2.arrows.length !== d.arrows.length) return null;
    const shown = o.shown && new Set([...o.shown].map((a) => d2!.arrows[d.arrows.indexOf(a)]!));
    const moved = moveDiagramCell(d2, from, to, { bound: o.bound ?? boundPairs(d), shown, fixed: o.fixed });
    if (!moved) return null;
    let out = applyReplacements(d2.text, moved);
    if (placeholder) {
      const d3 = readDiagram(out);
      const left = d3 && diagramCell(d3, from.row, from.column);
      if (!d3 || !left || out.slice(left.content.from, left.content.to) !== '{}') return null;
      out = applyReplacements(out, [emptied(out, left.content)]);
    }
    // the inner move took away the row end it left empty; with the placeholder, only now is it empty
    const whole = combine(d.text, [{ from: 0, to: d.text.length, insert: out }]);
    return whole && placeholder ? trimRowEnd(d, whole, from) : whole;
  }
  if (!ca || !cb || ca === cb || ca.empty) return null;
  const touches = (a: CdArrow, p: Place): boolean => samePlace(a.home, p) || samePlace(placeOf(a.start), p) || samePlace(placeOf(a.target), p);
  if (o.shown && [...o.shown].some((a) => touches(a, from) || touches(a, to))) return null;
  const bound = o.bound ?? boundPairs(d);
  const sigma = (p: Place): Place => (samePlace(p, from) ? { ...to } : samePlace(p, to) ? { ...from } : { row: p.row, column: p.column });
  const cells = diagramCells(d);
  const contentAt = (p: Place): CdCell | null => {
    const q = sigma(p);
    return diagramCell(d, q.row, q.column);
  };
  const hasText = (p: Place): boolean => !!contentAt(p) && !contentAt(p)!.empty;
  const filled = cells.filter((c) => hasText(c));
  const last: Place = filled.length ? { row: filled[filled.length - 1]!.row, column: filled[filled.length - 1]!.column } : { row: 1, column: 1 };
  const natural = d.arrows.map((a) => (a.startForm === 'home' || samePlace(placeOf(a.start), a.home) ? sigma(a.home) : { ...a.home }));
  const targets = d.arrows.map((a) => {
    const t = placeOf(a.target);
    return t && sigma(t);
  });
  const homes = chooseHomes(d, natural, targets, hasText, last, bound);
  const texts = d.arrows.map((a, i) => {
    const s = placeOf(a.start);
    return arrowText(d, a, homes[i]!, s && sigma(s), targets[i] ?? null);
  });
  if (texts.some((t) => t === null)) return null;
  const ends = d.arrows.flatMap((a, i) => [placeOf(a.start) && sigma(placeOf(a.start)!), targets[i]].filter((p): p is Place => !!p));
  const reps = finish(d, layOut(d, { place: (c) => ({ row: c.row, column: c.column }), source: (c) => contentAt(c), homes, texts, ends }));
  return reps && trimRowEnd(d, reps, from);
}

/**
 * The empty places a move leaves at the end of `from`'s row taken away with their separators, as a
 * move past the end made them, so that moving the cell back gives the text it had: only when nothing
 * but separators and blanks follows the row's last filled cell; the line's end kept (`D\n\end{tikzcd}`,
 * `D \\`).
 */
function trimRowEnd(d: Diagram, reps: Replacement[], from: Place): Replacement[] {
  if (from.column < 2) return reps;
  const out = applyReplacements(d.text, reps);
  const e = readDiagram(out);
  const row = e?.rows[from.row - 1];
  if (!e || !row || row.cells.length < from.column) return reps;
  let k = row.cells.length;
  while (k > 0 && row.cells[k - 1]!.empty) k--;
  if (k < 1 || k >= from.column) return reps;
  const a = row.cells[k - 1]!.content.to;
  const b = row.cells[row.cells.length - 1]!.span.to;
  const between = out.slice(a, b);
  const sep = e.ampersand.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  if (!new RegExp(`^(?:\\s*${sep})+\\s*$`).test(between)) return reps;
  const tail = between.slice(between.lastIndexOf(e.ampersand) + e.ampersand.length);
  const keep = tail.includes('\n') ? tail.slice(tail.indexOf('\n')) : tail;
  const trimmed = out.slice(0, a) + keep + out.slice(b);
  const t = readDiagram(trimmed);
  if (!t || t.arrows.length !== e.arrows.length) return reps;
  return combine(d.text, [{ from: 0, to: d.text.length, insert: trimmed }]) ?? reps;
}

// ---------------------------------------------------------------- cells (§3.7)

/** Text a cell may hold: braces balanced, no separator or row end outside braces. */
export function cellTextProblem(d: Diagram, text: string): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') {
      const rest = text.slice(i);
      if (depth === 0 && (rest.startsWith('\\\\') || rest.startsWith('\\pgfmatrixnextcell') || rest.startsWith('\\pgfmatrixendrow') || (d.ampersand !== '&' && rest.startsWith(d.ampersand))))
        return 'a separator or a row end outside braces';
      i++;
    } else if (c === '%') return 'a comment';
    else if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return 'a closing brace without its opening one';
    else if (c === '&' && depth === 0 && d.ampersand === '&') return 'a separator outside braces';
  }
  return depth === 0 ? null : 'an opening brace without its closing one';
}

/** Whether an arrow starts, ends or is written at a place, or ends at a name the cell there gives. */
function touchesCell(a: CdArrow, c: CdCell): boolean {
  const p = { row: c.row, column: c.column };
  return samePlace(a.home, p) || samePlace(placeOf(a.start), p) || samePlace(placeOf(a.target), p) || [a.start, a.target].some((e) => e.kind === 'name' && c.names.includes(e.name));
}

/**
 * Replacements that make a place exist (empty) past the end of its row or below the last row: the
 * separators the row lacks, the rows the diagram lacks (an ended last row gets none more). Empty when
 * the place exists.
 */
export function extendDiagramTo(d: Diagram, p: Place): Replacement[] | null {
  return extendWith(d, p, '');
}

function extendWith(d: Diagram, p: Place, text: string): Replacement[] | null {
  if (p.row < 1 || p.column < 1 || p.row > d.rows.length + 50 || p.column > d.columns + 50) return null;
  const s = d.text;
  const row = d.rows[p.row - 1];
  if (row) {
    const n = row.cells.length;
    if (p.column <= n) return [];
    const lastCell = row.cells[n - 1]!;
    const at = lastCell.empty ? (lastCell.next?.to ?? emptyAt(s, lastCell)) : lastCell.content.to;
    const seps = Array.from({ length: p.column - n }, () => d.ampersand).join(' ');
    return [{ from: at, to: at, insert: ` ${seps}${text ? ` ${text}` : ''}` }];
  }
  const lastRow = d.rows[d.rows.length - 1]!;
  const firstCell = lastRow.cells[0]!;
  const lineStart = s.lastIndexOf('\n', firstCell.content.from - 1) + 1;
  const indent = /^[ \t]*$/.test(s.slice(lineStart, firstCell.content.from)) && lineStart > d.body.from ? s.slice(lineStart, firstCell.content.from) : null;
  const newline = indent !== null ? `\n${indent}` : ' ';
  const more = p.row - d.rows.length;
  const seps = Array.from({ length: p.column - 1 }, () => d.ampersand).join(' ');
  // the rows between end at once; the last holds the text
  const rows = [...Array.from({ length: more - 1 }, () => '\\\\'), `${seps}${seps && text ? ' ' : ''}${text}`].join(newline);
  if (lastRow.end) return [{ from: lastRow.end.to, to: lastRow.end.to, insert: newline + rows }];
  const end = Math.max(...lastRow.cells.map((c) => Math.max(c.content.to, c.next?.to ?? 0)));
  return [{ from: end, to: end, insert: ` \\\\${newline}${rows}` }];
}

/**
 * A cell's text set (its TeX, after any `|[…]|`, before its arrows). Typing in an empty place adds
 * the separators and rows it lacks. Emptying a cell that arrows touch makes it `{}`, which keeps them
 * (`clearDiagramCell` takes them away). Null for text in two pieces around an arrow (the source pane edits
 * it) and for text a cell cannot hold (`cellTextProblem`).
 */
export function setDiagramCellText(d: Diagram, p: Place, text: string): Replacement[] | null {
  const t = text.trim();
  if (cellTextProblem(d, t) !== null) return null;
  const s = d.text;
  const c = diagramCell(d, p.row, p.column);
  if (!c) return t === '' ? [] : extendWith(d, p, t);
  if (c.mixed) return null;
  const kept = t === '' && d.arrows.some((a) => touchesCell(a, c)) ? '{}' : t;
  if (c.empty) {
    if (kept === '') return [];
    const at = emptyAt(s, c);
    return [{ from: at, to: at, insert: `${/\s/.test(s[at - 1] ?? ' ') ? '' : ' '}${kept}${/\s/.test(s[at] ?? '') ? '' : ' '}` }];
  }
  if (c.text.from < c.text.to) {
    if (kept === '' && !c.prefix && c.arrows.length === 0) return [{ from: c.content.from, to: c.content.to, insert: '' }];
    return combine(s, [{ from: c.text.from, to: c.text.to, insert: kept }]);
  }
  // only arrows (and a prefix): the text goes before the first arrow
  if (kept === '') return [];
  const first = c.arrows[0];
  const at = first ? first.span.from : c.text.from;
  return [{ from: at, to: at, insert: first ? `${kept} ` : kept }];
}

/** A cell emptied with every arrow that starts, ends or is written there (or ends at its names), and those that end at names their labels give. */
export function clearDiagramCell(d: Diagram, p: Place): Removal | null {
  const c = diagramCell(d, p.row, p.column);
  if (!c || c.empty) return null;
  const gone = new Set<CdArrow>(d.arrows.filter((a) => touchesCell(a, c) && !(samePlace(a.home, p) && !samePlace(placeOf(a.start), p) && !samePlace(placeOf(a.target), p) && a.start.kind === 'place' && a.target.kind === 'place')));
  const goneNames = new Set<string>(c.names);
  for (const a of gone) for (const n of labelNames(d, a)) goneNames.add(n);
  cascade(d, gone, goneNames);
  // an arrow written here that joins two other cells stays: it is moved to a home by §3.4
  const away = d.arrows.filter((a) => !gone.has(a) && samePlace(a.home, p));
  const cells = diagramCells(d);
  const filled = cells.filter((x) => !x.empty && x !== c).map((x) => ({ row: x.row, column: x.column }));
  if (filled.length === 0) return null;
  const last = filled.reduce((x, y) => (order(y) > order(x) ? y : x));
  const bound = boundPairs(d);
  const homes = chooseHomes(
    d,
    d.arrows.map((a) => (gone.has(a) ? null : away.includes(a) ? ({ row: 0, column: 0 } as Place) : a.home)),
    d.arrows.map((a) => (away.includes(a) ? placeOf(a.target) : null)),
    (q) => filled.some((f) => samePlace(f, q)),
    last,
    bound,
  );
  const texts = d.arrows.map((a, i) => (homes[i] ? arrowText(d, a, homes[i]!, placeOf(a.start), placeOf(a.target)) : null));
  if (texts.some((t, i) => homes[i] && t === null)) return null;
  const ends = d.arrows.flatMap((a) => (gone.has(a) ? [] : [placeOf(a.start), placeOf(a.target)].filter((q): q is Place => !!q)));
  const reps = layOut(d, { place: (x) => (x === c ? null : { row: x.row, column: x.column }), homes, texts, ends });
  reps.push(emptied(d.text, c.content));
  const all = finish(d, reps);
  return all ? { replacements: all, removed: d.arrows.filter((a) => gone.has(a)) } : null;
}

/**
 * A key of a cell's node (`|[…]|`: a colour, `alias=`, `draw`) set (`true`: the key alone), or removed
 * (`null`; the prefix with its last key). Null for an empty place.
 */
export function setDiagramCellOption(d: Diagram, p: Place, key: string, value: string | true | null): Replacement[] | null {
  const c = diagramCell(d, p.row, p.column);
  if (!c || c.empty) return null;
  const entry = value === true ? key : `${key}=${value}`;
  const list = c.prefix?.options;
  if (!c.prefix || !list) return value === null ? [] : [{ from: c.content.from, to: c.content.from, insert: `|[${entry}]| ` }];
  const found = list.list.find((o) => o.key === key);
  if (value === null) {
    if (!found) return [];
    if (list.list.length === 1 && !c.prefix.name) {
      let to = c.prefix.span.to;
      while (d.text[to] === ' ') to++;
      return [{ from: c.prefix.span.from, to, insert: '' }];
    }
    const i = list.list.indexOf(found);
    const next = list.list[i + 1];
    const prev = list.list[i - 1];
    return [next ? { from: found.span.from, to: next.span.from, insert: '' } : prev ? { from: prev.span.to, to: found.span.to, insert: '' } : { from: list.span.from + 1, to: list.span.to - 1, insert: '' }];
  }
  if (found) {
    if (value === true) return combine(d.text, [{ from: found.span.from, to: found.span.to, insert: key }]);
    return combine(d.text, [found.value ? { from: found.value.from, to: found.value.to, insert: value } : { from: found.keySpan.to, to: found.keySpan.to, insert: `=${value}` }]);
  }
  const lastEntry = list.list[list.list.length - 1];
  return [lastEntry ? { from: lastEntry.span.to, to: lastEntry.span.to, insert: `, ${entry}` } : { from: list.span.from + 1, to: list.span.to - 1, insert: entry }];
}

// ---------------------------------------------------------------- separations (§3.7)

/** tikz-cd's words for `row sep` and `column sep`, in em (tikzlibrarycd.code.tex). */
export const SEPARATIONS: Readonly<Record<'row' | 'column', Readonly<Record<string, number>>>> = {
  row: { tiny: 0.45, small: 0.9, scriptsize: 1.35, normal: 1.8, large: 2.7, huge: 3.6 },
  column: { tiny: 0.6, small: 1.2, scriptsize: 1.8, normal: 2.4, large: 3.6, huge: 4.8 },
};

/** The option that sets a separation, as tikz-cd reads the list (the later of `row sep`/`column sep` and `sep`). */
function sepOption(d: Diagram, axis: 'row' | 'column'): Option | null {
  const own = axis === 'row' ? d.rowSep : d.columnSep;
  if (own && (!d.sep || own.span.from > d.sep.span.from)) return own;
  return d.sep ?? own;
}

/**
 * A separation as the diagram writes it: the text (`large`, `3em`, `{3em, between origins}`) and its
 * size in em when that can be said (a word, em, or a length when `em` in pt is given: `G`'s em).
 * Without one written: tikz-cd's `normal`.
 */
export function diagramSeparation(d: Diagram, axis: 'row' | 'column', emPt: number | null = null): { text: string; em: number | null; written: boolean } {
  const o = sepOption(d, axis);
  const text = o?.value ? d.text.slice(inner(d.text, o.value).from, inner(d.text, o.value).to) : 'normal';
  const word = SEPARATIONS[axis][text];
  if (word !== undefined) return { text, em: word, written: !!o };
  const em = /^(-?\d*\.?\d+)\s*em$/.exec(text);
  if (em) return { text, em: Number(em[1]), written: !!o };
  const pt = lengthPt(text);
  return { text, em: pt !== null && emPt ? pt / emPt : null, written: !!o };
}

/**
 * What a drag of the line between two columns (or rows) to a separation of `em` writes (§3.7): the
 * nearest of the six words; free (with Option), em to one decimal, or the author's unit when the
 * separation is written as a length in another (`emPt` converts, the `G` record's em).
 */
export function separationText(d: Diagram, axis: 'row' | 'column', em: number, o: { free?: boolean; emPt?: number | null } = {}): string {
  const e = Math.max(0, em);
  if (!o.free) {
    const words = Object.entries(SEPARATIONS[axis]);
    return words.reduce((best, w) => (Math.abs(w[1] - e) < Math.abs(best[1] - e) ? w : best))[0];
  }
  const now = diagramSeparation(d, axis).text;
  const unit = /^-?\d*\.?\d+\s*(pt|cm|mm|in|bp|pc)$/.exec(now)?.[1];
  if (unit && o.emPt) return `${shortNumber(Math.round(((e * o.emPt) / UNIT[unit]!) * 10) / 10)}${unit}`;
  return `${shortNumber(Math.round(e * 10) / 10)}em`;
}

/**
 * `row sep` or `column sep` of the whole diagram set (a word or a length; null: removed). After a
 * `sep` that would override it, the key is written after it.
 */
export function setDiagramSeparation(d: Diagram, axis: 'row' | 'column', value: string | null): Replacement[] | null {
  if (value !== null && (!value.trim() || /[[\],]/.test(value) || cellTextProblem(d, value) !== null)) return null;
  const s = d.text;
  const key = `${axis} sep`;
  const own = axis === 'row' ? d.rowSep : d.columnSep;
  const list = d.options;
  if (value === null) {
    if (!own || !list) return [];
    return [dropOption(list, own)];
  }
  if (own && own.value && (!d.sep || own.span.from > d.sep.span.from)) return combine(s, [{ from: own.value.from, to: own.value.to, insert: value }]);
  const reps: Replacement[] = [];
  if (own && list) reps.push(dropOption(list, own));
  if (!list) reps.push({ from: d.begin.to, to: d.begin.to, insert: `[${key}=${value}]` });
  else {
    const last = list.list[list.list.length - 1];
    reps.push(last ? { from: last.span.to, to: last.span.to, insert: `, ${key}=${value}` } : { from: list.span.from + 1, to: list.span.to - 1, insert: `${key}=${value}` });
  }
  return combine(s, reps);
}

/** An option of the diagram's list removed with its comma, the brackets with the last one. */
function dropOption(list: Options, op: Option): Replacement {
  const i = list.list.indexOf(op);
  const next = list.list[i + 1];
  const prev = list.list[i - 1];
  if (next) return { from: op.span.from, to: next.span.from, insert: '' };
  if (prev) return { from: prev.span.to, to: op.span.to, insert: '' };
  return { from: list.span.from, to: list.span.to, insert: '' };
}

/**
 * One gap widened (§1.6): between columns k and k+1 by `&[value]` on that separator of the first row
 * (pgf reads it there only), or below row k by `\\[value]`. Null value: the extra removed. Null when the
 * first row has no such separator, or row k is not ended.
 */
export function setDiagramGap(d: Diagram, axis: 'row' | 'column', k: number, value: string | null): Replacement[] | null {
  if (value !== null && (!value.trim() || /[[\]]/.test(value))) return null;
  if (axis === 'column') {
    const sep = d.rows[0]?.cells[k - 1]?.next;
    if (!sep) return null;
    return combine(d.text, [{ from: sep.from, to: sep.to, insert: value === null ? d.ampersand : `${d.ampersand}[${value}]` }]);
  }
  const end = d.rows[k - 1]?.end;
  if (!end) return null;
  return combine(d.text, [{ from: end.from, to: end.to, insert: value === null ? '\\\\' : `\\\\[${value}]` }]);
}
