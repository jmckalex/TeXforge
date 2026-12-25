/**
 * Edits of whole items (docs/22 §5: delete, duplicate, order, group and ungroup), pure, as the
 * other edit functions: replacements of the picture's text. An item's own text is never changed
 * but for the indentation of its lines when it moves into or out of a scope, and the names of the
 * nodes a duplicate declares (a name is the picture's only once).
 */
import type { Replacement } from './edit.ts';
import { applyReplacements } from './edit.ts';
import type { Item, Picture, Scope } from './parse.ts';
import { flatItems, nodeSpecs, parsePicture } from './parse.ts';
import { unwrapScope, wrapItems } from './scope.ts';
import { namesIn, proposeName } from './write.ts';

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;
function lineEnd(text: string, at: number): number {
  const n = text.indexOf('\n', at);
  return n < 0 ? text.length : n;
}
const indentAt = (text: string, at: number): string => /^[ \t]*/.exec(text.slice(lineStart(text, at)))![0];

/** The container an item is directly in (null: the picture), and its siblings. */
export function containerOf(pic: Picture, item: Item): { scope: Scope | null; items: readonly Item[] } {
  for (const { item: it, scopes } of flatItems(pic.items)) if (it === item) return { scope: scopes[scopes.length - 1] ?? null, items: scopes.length ? scopes[scopes.length - 1]!.items : pic.items };
  return { scope: null, items: pic.items };
}

/** Items without those inside another of them (a scope's items go with it). */
function outermost(items: readonly Item[]): Item[] {
  const sorted = [...new Set(items)].sort((a, b) => a.span.from - b.span.from);
  return sorted.filter((it) => !sorted.some((o) => o !== it && o.span.from <= it.span.from && it.span.to <= o.span.to));
}

/** Where an item's text ends with the comment after it on its line (the comment is about it). */
function withComment(text: string, item: Item): number {
  const le = lineEnd(text, item.span.to);
  return /^[ \t]*%/.test(text.slice(item.span.to, le)) ? le : item.span.to;
}

/** The text an item's removal takes: its line too when nothing else is on it (but a comment), else the item and the blanks before it. */
function removal(text: string, item: Item): Replacement {
  const ls = lineStart(text, item.span.from);
  const le = lineEnd(text, item.span.to);
  if (text.slice(ls, item.span.from).trim() === '' && (text.slice(item.span.to, le).trim() === '' || withComment(text, item) === le)) {
    // the whole line, with its line break (the one before it at the end of the text)
    if (le < text.length) return { from: ls, to: le + 1, insert: '' };
    return { from: Math.max(0, ls - 1), to: le, insert: '' };
  }
  let from = item.span.from;
  while (from > ls && (text[from - 1] === ' ' || text[from - 1] === '\t')) from--;
  return { from, to: item.span.to, insert: '' };
}

/** Delete items (with their lines when they are alone on them). */
export function deleteItems(pic: Picture, items: readonly Item[]): Replacement[] {
  return outermost(items).map((it) => removal(pic.text, it));
}

/**
 * Duplicate items: each copy on a line of its own after its original, moved by `shift` (the
 * replacements that would move the original, from translateItem; those outside the item are
 * ignored), the names its nodes declare made new. Returns the replacements and, for each copy, the
 * offset in the new text where it starts.
 */
export function duplicateItems(pic: Picture, items: readonly Item[], shift: (item: Item) => Replacement[] | null = () => null): { reps: Replacement[]; starts: number[] } {
  const text = pic.text;
  const taken = new Set(namesIn(pic));
  const reps: Replacement[] = [];
  const out = outermost(items);
  const copies: Array<{ at: number; insert: string; lead: number }> = [];
  for (const it of out) {
    const own = (shift(it) ?? []).filter((r) => r.from >= it.span.from && r.to <= it.span.to);
    // the names the copy declares, made new
    const names: Replacement[] = [];
    const sts = it.kind === 'statement' ? [it] : it.kind === 'scope' ? flatItems(it.items).map((x) => x.item).filter((x) => x.kind === 'statement') : [];
    for (const st of sts) {
      if (st.kind !== 'statement') continue;
      for (const n of nodeSpecs(st)) {
        if (!n.name) continue;
        const fresh = proposeName(n.name.text.replace(/\d+$/, ''), taken);
        taken.add(fresh);
        names.push({ from: n.name.span.from + 1, to: n.name.span.to - 1, insert: fresh });
      }
    }
    const body = applyReplacements(text.slice(it.span.from, it.span.to), [...own, ...names].map((r) => ({ from: r.from - it.span.from, to: r.to - it.span.from, insert: r.insert })));
    const indent = indentAt(text, it.span.from);
    copies.push({ at: it.span.to, insert: `\n${indent}${body}`, lead: 1 + indent.length });
  }
  let delta = 0;
  const starts: number[] = [];
  for (const c of copies) {
    reps.push({ from: c.at, to: c.at, insert: c.insert });
    starts.push(c.at + delta + c.lead);
    delta += c.insert.length;
  }
  return { reps, starts };
}

export type Order = 'forward' | 'backward' | 'front' | 'back';

/**
 * An item moved among its siblings (the order of the statements is the order of drawing): one
 * place later or earlier, or to the end or the start. Each sibling keeps its text; the blanks and
 * lines between siblings stay where they are. Null when it cannot move that way.
 */
export function reorder(pic: Picture, item: Item, how: Order): Replacement[] | null {
  const { items } = containerOf(pic, item);
  const i = items.indexOf(item);
  if (i < 0) return null;
  const j = how === 'forward' ? i + 1 : how === 'backward' ? i - 1 : how === 'front' ? items.length - 1 : 0;
  if (j < 0 || j >= items.length || j === i) return null;
  const lo = Math.min(i, j);
  const hi = Math.max(i, j);
  const order = items.slice(lo, hi + 1);
  const moved = order.splice(i - lo, 1)[0]!;
  order.splice(j - lo, 0, moved);
  const text = pic.text;
  let out = '';
  for (let k = lo; k <= hi; k++) {
    out += text.slice(order[k - lo]!.span.from, order[k - lo]!.span.to);
    if (k < hi) out += text.slice(items[k]!.span.to, items[k + 1]!.span.from);
  }
  return [{ from: items[lo]!.span.from, to: items[hi]!.span.to, insert: out }];
}

/**
 * Group items in a scope (docs/22 §5, "Group, ungroup"): siblings of one container wrapped in
 * `\begin{scope} … \end{scope}` by scope.ts's `wrapItems`, the one scope edit of the package
 * (minimal: an opening line, a step of indentation on each line between, a closing line; the
 * items' text and the comments between them untouched). Siblings that are not side by side are
 * first gathered where the last of them is (the in-between siblings keep their places before it),
 * then wrapped. Returns the replacements and the scope's start in the new text; null when the
 * items are not siblings.
 */
export function groupItems(pic: Picture, items: readonly Item[]): { reps: Replacement[]; at: number } | null {
  const sel = outermost(items);
  if (sel.length === 0) return null;
  const { items: siblings } = containerOf(pic, sel[0]!);
  if (!sel.every((it) => siblings.includes(it))) return null;
  const idx = sel.map((it) => siblings.indexOf(it));
  if (idx.every((k, i) => i === 0 || k === idx[i - 1]! + 1)) {
    const reps = wrapItems(pic, sel);
    return reps ? { reps, at: scopeStart(pic.text, sel[0]!.span.from) } : null;
  }
  // gathered: the earlier ones moved before the last, on lines of their own at its indentation
  const text = pic.text;
  const last = sel[sel.length - 1]!;
  const indent = indentAt(text, last.span.from);
  const gather: Replacement[] = sel.slice(0, -1).map((it) => removal(text, it));
  // each with its comment when its removal takes the comment's line
  const moved = sel.slice(0, -1).map((it, k) => text.slice(it.span.from, Math.min(withComment(text, it), gather[k]!.to)));
  gather.push({ from: last.span.from, to: last.span.from, insert: moved.map((t) => `${t}\n${indent}`).join('') });
  const text1 = applyReplacements(text, gather);
  const pic1 = parsePicture(text1);
  const removed = gather.slice(0, -1).reduce((n, r) => n + (r.to - r.from), 0);
  const firstAt = last.span.from - removed;
  const lastAt = firstAt + moved.reduce((n, t) => n + t.length + 1 + indent.length, 0);
  const all = flatItems(pic1.items).map((x) => x.item);
  const head = all.find((it) => it.span.from === firstAt);
  const tail = all.find((it) => it.span.from === lastAt);
  if (!head || !tail) return null;
  const { items: sibs1 } = containerOf(pic1, head);
  const run = sibs1.slice(sibs1.indexOf(head), sibs1.indexOf(tail) + 1);
  const wrap = run.length > 0 ? wrapItems(pic1, run) : null;
  if (!wrap) return null;
  const text2 = applyReplacements(text1, wrap);
  // one replacement from the text to the result: their common start and end kept
  let a = 0;
  while (a < text.length && a < text2.length && text[a] === text2[a]) a++;
  let b = 0;
  while (b < text.length - a && b < text2.length - a && text[text.length - 1 - b] === text2[text2.length - 1 - b]) b++;
  return { reps: [{ from: a, to: text.length - b, insert: text2.slice(a, text2.length - b) }], at: scopeStart(text1, firstAt) };
}

/** Where wrapItems's scope begins in the new text, for items starting at `from` (nothing it inserts comes before). */
function scopeStart(text: string, from: number): number {
  const ind = indentAt(text, from);
  if (/^[ \t]*$/.test(text.slice(lineStart(text, from), from))) return lineStart(text, from) + ind.length;
  let b = from;
  while (b > 0 && (text[b - 1] === ' ' || text[b - 1] === '\t')) b--;
  return b + 1 + ind.length;
}

/**
 * Ungroup: a scope without options taken away by scope.ts's `unwrapScope`, its items kept where
 * they are, their lines one step shallower. Null (with why) when it has options (they apply to its
 * items: removing it would change them), is a layer, or has no end.
 */
export function ungroup(pic: Picture, scope: Scope): Replacement[] | { why: string } {
  if (scope.env !== 'scope') return { why: 'a layer (pgfonlayer) is not a group' };
  if (scope.options && scope.options.list.length > 0) return { why: 'its options apply to its items: take them out of the source first' };
  if (!scope.end) return { why: 'the scope has no \\end{scope}' };
  if (scope.items.length === 0) return [removal(pic.text, scope)];
  return unwrapScope(pic, scope) ?? { why: 'the scope cannot be taken apart here: edit it in the source' };
}
