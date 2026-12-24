/**
 * Scopes round items (docs/22 §5, "Moving a shown item as a block", "Group, ungroup"; §9 decision 9,
 * now built): consecutive items of one container, shown ones included, wrapped in a `scope` (or a
 * `pgfonlayer`) and unwrapped; a whole scope moved by its `shift`, so that what TeX draws by itself
 * (`\foreach`, `plot`, a command of the author's) moves as a block, its text untouched.
 *
 * The author's layout stays: the opening and closing lines go at the first item's indentation, the
 * lines between are indented by the picture's own step (and lose it again on unwrapping), comments
 * between the items stay where they are, and nothing else is written.
 */
import type { Frame, Pt } from './capture.ts';
import type { Replacement } from './edit.ts';
import { containerOf, endsLine, indentAt, indentUnit, lineEnd, lineStart, startsLine, tidy } from './layout.ts';
import type { PictureMatch } from './match.ts';
import type { Item, Picture, Scope } from './parse.ts';
import { frameBefore, isNodeStatement, shiftBy, shiftEntry, transformsOf } from './transform.ts';

export interface WrapOptions {
  /** `scope` (the default) or `pgfonlayer`. */
  env?: 'scope' | 'pgfonlayer';
  /** The scope's options, without the brackets (`shift={(1,0)}`). */
  options?: string;
  /** A pgfonlayer's layer. */
  layer?: string;
  /** A statement put first inside, on a line of its own (a `\clip`). */
  first?: string;
}

/** The items, in order, when they are consecutive items of one container; else null. */
function run(pic: Picture, items: readonly Item[]): { scope: Scope | null; items: Item[] } | null {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => a.span.from - b.span.from);
  const where = sorted.map((it) => containerOf(pic, it));
  if (where.some((w) => !w)) return null;
  const scope = where[0]!.scope;
  for (let i = 0; i < where.length; i++) {
    if (where[i]!.scope !== scope) return null;
    if (i > 0 && where[i]!.index !== where[i - 1]!.index + 1) return null;
  }
  const container = scope ? scope.items : pic.items;
  return { scope, items: where.map((w) => container[w!.index]!) };
}

/** The opening of a wrapper: `\begin{scope}[…]` or `\begin{pgfonlayer}{…}`. */
function opening(o: WrapOptions): string {
  const env = o.env ?? 'scope';
  return `\\begin{${env}}${env === 'pgfonlayer' ? `{${o.layer ?? 'background'}}` : ''}${o.options ? `[${o.options}]` : ''}`;
}

/**
 * Wrap consecutive items of one container (statements, scopes, shown items) in a scope: its
 * opening on a line of its own before the first at that item's indentation, its end after the
 * last, the lines between indented by one step. Null when the items are not consecutive in one
 * container.
 */
export function wrapItems(pic: Picture, items: readonly Item[], o: WrapOptions = {}): Replacement[] | null {
  const r = run(pic, items);
  if (!r) return null;
  const text = pic.text;
  const first = r.items[0]!;
  const last = r.items[r.items.length - 1]!;
  const ind = indentAt(text, first.span.from);
  const step = indentUnit(pic);
  const head = opening(o) + (o.first ? `\n${ind}${step}${o.first}` : '');
  const reps: Replacement[] = [];
  let from: number;
  if (startsLine(text, first.span.from)) {
    // the opening line, and the first line's step, in one insertion at the line's start
    const s = lineStart(text, first.span.from);
    reps.push({ from: s, to: s, insert: `${ind}${head}\n${step}` });
    from = lineEnd(text, first.span.from) + 1;
  } else {
    // the blanks before it on the line go (no trailing blanks left there)
    let b = first.span.from;
    while (b > 0 && (text[b - 1] === ' ' || text[b - 1] === '\t')) b--;
    reps.push({ from: b, to: first.span.from, insert: `\n${ind}${head}\n${ind}${step}` });
    from = lineEnd(text, first.span.from) + 1;
  }
  for (let s = from; s < last.span.to && s <= text.length; ) {
    const e = lineEnd(text, s);
    if (text.slice(s, e).trim() !== '') reps.push({ from: s, to: s, insert: step });
    s = e + 1;
  }
  const end = `\\end{${o.env ?? 'scope'}}`;
  if (endsLine(text, last.span.to)) {
    const e = lineEnd(text, last.span.to);
    reps.push({ from: e, to: e, insert: `\n${ind}${end}` });
  } else {
    // the blanks after it go: what follows starts its own line at the scope's indentation
    let a = last.span.to;
    while (a < text.length && (text[a] === ' ' || text[a] === '\t')) a++;
    reps.push({ from: last.span.to, to: a, insert: `\n${ind}${end}\n${ind}` });
  }
  return tidy(text, reps);
}

/**
 * Take a scope (or a pgfonlayer) away, its items kept where they are: its opening and closing go
 * (with their lines when they have them to themselves), the lines between lose one step. Null for
 * a scope with options unless `force` (they would no longer apply), or one not closed.
 */
export function unwrapScope(pic: Picture, scope: Scope, o: { force?: boolean } = {}): Replacement[] | null {
  if (!scope.end) return null;
  if (scope.options && scope.options.list.length > 0 && !o.force) return null;
  const text = pic.text;
  const headEnd = scope.options?.span.to ?? scope.arg?.to ?? scope.begin.to;
  const reps: Replacement[] = [];
  let innerFrom: number;
  if (startsLine(text, scope.begin.from) && /^[ \t]*$/.test(text.slice(headEnd, lineEnd(text, headEnd)))) {
    const e = lineEnd(text, headEnd);
    reps.push({ from: lineStart(text, scope.begin.from), to: Math.min(text.length, e + 1), insert: '' });
    innerFrom = e + 1;
  } else {
    let e = headEnd;
    while (text[e] === ' ' || text[e] === '\t') e++;
    reps.push({ from: scope.begin.from, to: e, insert: '' });
    innerFrom = lineEnd(text, headEnd) + 1;
  }
  const endLine = lineStart(text, scope.end.from);
  const own = startsLine(text, scope.end.from) && /^[ \t]*$/.test(text.slice(scope.end.to, lineEnd(text, scope.end.to)));
  if (own) reps.push({ from: endLine, to: Math.min(text.length, lineEnd(text, scope.end.to) + 1), insert: '' });
  else {
    let s = scope.end.from;
    while (s > 0 && (text[s - 1] === ' ' || text[s - 1] === '\t')) s--;
    reps.push({ from: s, to: scope.end.to, insert: '' });
  }
  const outer = indentAt(text, scope.begin.from);
  const step = indentUnit(pic);
  const stop = own ? endLine : scope.end.from;
  for (let s = innerFrom; s < stop; ) {
    const e = lineEnd(text, s);
    if (text.startsWith(outer + step, s)) reps.push({ from: s + outer.length, to: s + outer.length + step.length, insert: '' });
    s = e + 1;
  }
  return tidy(text, reps);
}

/** Only shifts among a scope's options. */
function onlyShifts(text: string, scope: Scope): boolean {
  const list = scope.options?.list ?? [];
  if (list.length === 0) return false;
  const tr = transformsOf(text, scope);
  return tr.keys.length === list.length && tr.keys.every((k) => (k.kind === 'shift' || k.kind === 'xshift' || k.kind === 'yshift') && k.matrix);
}

/**
 * Move an item as a block by `delta` on the canvas: a scope by its shift, a path statement by a
 * shift in its options, anything else (a `\foreach`, a command, a node TeX places) by a scope with
 * `shift={(x,y)}` round it, or by the shift of the scope already round it alone. The frame comes
 * from the capture (`frameBefore`); `frame` overrides it. Null when there is none.
 */
export function moveAsBlock(pic: Picture, pm: PictureMatch | null, item: Item, delta: Pt, frame: Frame | null = null): Replacement[] | null {
  const text = pic.text;
  if (Math.hypot(delta[0], delta[1]) < 1e-6) return [];
  const where = containerOf(pic, item);
  if (!where) return null;
  const real = (where.scope ? where.scope.items : pic.items)[where.index]!;
  const host = where.scope;
  if (real.kind !== 'scope' && host && host.env === 'scope' && host.items.length === 1 && onlyShifts(text, host)) {
    const f = frame ?? (pm ? frameBefore(pm, pic, host) : null);
    return f ? shiftBy(text, host, delta, f) : null;
  }
  const f = frame ?? (pm ? frameBefore(pm, pic, real) : null);
  if (!f) return null;
  if (real.kind === 'scope' && real.env === 'scope') return shiftBy(text, real, delta, f);
  if (real.kind === 'statement' && !isNodeStatement(real)) {
    const r = shiftBy(text, real, delta, f);
    if (r) return r;
  }
  const entry = shiftEntry(delta, f);
  return entry ? wrapItems(pic, [real], { options: entry }) : null;
}
