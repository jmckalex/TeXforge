/**
 * The author's layout, for the stage 6 edits (docs/22 §2.3): lines, indentation, the step the
 * picture indents by, and option entries added before or after others with the list's own
 * separator. Pure helpers over the picture's text; every edit built on them gives replacements.
 */
import type { Replacement } from './edit.ts';
import type { Item, Option, Options, Picture, Scope } from './parse.ts';

/** The start of the line an offset is on. */
export const lineStart = (text: string, offset: number): number => text.lastIndexOf('\n', offset - 1) + 1;

/** The end of the line an offset is on (the index of its newline, or the text's end). */
export function lineEnd(text: string, offset: number): number {
  const k = text.indexOf('\n', offset);
  return k < 0 ? text.length : k;
}

/** The indentation of the line an offset is on (a copy of edit.ts's own `indentAt`, which it does not export). */
export function indentAt(text: string, offset: number): string {
  return /^[ \t]*/.exec(text.slice(lineStart(text, offset)))![0];
}

/** Only blanks between the start of its line and the offset. */
export const startsLine = (text: string, offset: number): boolean => /^[ \t]*$/.test(text.slice(lineStart(text, offset), offset));

/** Only blanks, or a comment, between the offset and the end of its line. */
export const endsLine = (text: string, offset: number): boolean => /^[ \t]*(?:%.*)?$/.test(text.slice(offset, lineEnd(text, offset)));

/**
 * The step the picture indents by: the smallest increase of indentation from a container's line
 * to its first item's line, else two spaces (a tab when the picture indents with tabs).
 */
export function indentUnit(pic: Picture): string {
  let best: string | null = null;
  const look = (opener: number, items: readonly Item[]): void => {
    const first = items[0];
    if (first) {
      const outer = indentAt(pic.text, opener);
      const inner = indentAt(pic.text, first.span.from);
      if (startsLine(pic.text, first.span.from) && inner.startsWith(outer) && inner.length > outer.length) {
        const step = inner.slice(outer.length);
        if (best === null || step.length < best.length) best = step;
      }
    }
    for (const it of items) if (it.kind === 'scope') look(it.begin.from, it.items);
  };
  look(pic.begin?.from ?? 0, pic.items);
  return best ?? (/\n\t/.test(pic.text) ? '\t' : '  ');
}

/** The separator a list's entries are written with: `, ` or `,`. */
export function separatorOf(text: string, list: Options): string {
  return /,\s/.test(text.slice(list.span.from, list.span.to)) || list.list.length <= 1 ? ', ' : ',';
}

/** An entry put before an option of a list, with the list's separator. */
export function insertBefore(text: string, list: Options, op: Option, entry: string): Replacement {
  return { from: op.span.from, to: op.span.from, insert: `${entry}${separatorOf(text, list)}` };
}

/** An entry put at the end of a list (in its brackets when it is empty). */
export function insertLast(text: string, list: Options, entry: string): Replacement {
  const last = list.list[list.list.length - 1];
  if (!last) return { from: list.span.from + 1, to: list.span.to - 1, insert: entry };
  return { from: last.span.to, to: last.span.to, insert: `${separatorOf(text, list)}${entry}` };
}

/**
 * An option removed with its comma (a copy of edit.ts's own `removeOption`, which it does not
 * export): the brackets go too when it is the only one.
 */
export function removeEntry(list: Options, op: Option): Replacement {
  const i = list.list.indexOf(op);
  const next = list.list[i + 1];
  const prev = list.list[i - 1];
  if (next) return { from: op.span.from, to: next.span.from, insert: '' };
  if (prev) return { from: prev.span.to, to: op.span.to, insert: '' };
  return { from: list.span.from, to: list.span.to, insert: '' };
}

/** Several options of one list removed (each with its comma; all of them: the brackets). */
export function removeEntries(list: Options, ops: readonly Option[]): Replacement[] {
  if (ops.length === 0) return [];
  if (ops.length === list.list.length) return [{ from: list.span.from, to: list.span.to, insert: '' }];
  // runs of neighbours go as one span, so that the replacements never overlap
  const idx = ops.map((o) => list.list.indexOf(o)).sort((a, b) => a - b);
  const out: Replacement[] = [];
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1] === idx[j]! + 1) j++;
    const a = list.list[idx[i]!]!;
    const b = list.list[idx[j]!]!;
    const next = list.list[idx[j]! + 1];
    const prev = list.list[idx[i]! - 1];
    if (next) out.push({ from: a.span.from, to: next.span.from, insert: '' });
    else if (prev) out.push({ from: prev.span.to, to: b.span.to, insert: '' });
    i = j + 1;
  }
  return out;
}

/** Text added at the start of every line that begins inside [from, to) and is not blank. */
export function indentLines(text: string, from: number, to: number, step: string): Replacement[] {
  const out: Replacement[] = [];
  for (let s = lineStart(text, from); s < to; ) {
    const e = lineEnd(text, s);
    if (s >= lineStart(text, from) && text.slice(s, e).trim() !== '') out.push({ from: s, to: s, insert: step });
    s = e + 1;
  }
  return out;
}

/** One step of indentation taken from every line that begins inside [from, to) and has it. */
export function dedentLines(text: string, from: number, to: number, step: string): Replacement[] {
  const out: Replacement[] = [];
  for (let s = lineStart(text, from); s < to; ) {
    const e = lineEnd(text, s);
    if (text.startsWith(step, s)) out.push({ from: s, to: s + step.length, insert: '' });
    s = e + 1;
  }
  return out;
}

/**
 * An item's whole lines when it has its lines to itself (from its line's start to after its
 * newline), else its own span: what goes when the item is taken out.
 */
export function ownLines(text: string, span: { from: number; to: number }): { from: number; to: number } {
  if (startsLine(text, span.from) && /^[ \t]*$/.test(text.slice(span.to, lineEnd(text, span.to)))) {
    const e = lineEnd(text, span.to);
    return { from: lineStart(text, span.from), to: e < text.length ? e + 1 : e };
  }
  return span;
}

/** The items of a container: a scope's, or the picture's. */
export const itemsOfContainer = (pic: Picture, scope: Scope | null): readonly Item[] => (scope ? scope.items : pic.items);

/** Where a container's body begins: after its `\begin{…}`, its options or its argument. */
export const bodyStart = (pic: Picture, scope: Scope | null): number =>
  scope ? (scope.options?.span.to ?? scope.arg?.to ?? scope.begin.to) : (pic.options?.span.to ?? pic.begin?.to ?? 0);

/** The container an item is directly in (null: the picture), and its index there; null when it is not in the picture. */
export function containerOf(pic: Picture, item: Item): { scope: Scope | null; index: number } | null {
  const find = (items: readonly Item[], scope: Scope | null): { scope: Scope | null; index: number } | null => {
    for (const [i, it] of items.entries()) {
      if (it === item || (it.span.from === item.span.from && it.span.to === item.span.to && it.kind === item.kind)) return { scope, index: i };
      if (it.kind === 'scope' && it.span.from <= item.span.from && item.span.to <= it.span.to) {
        const r = find(it.items, it);
        if (r) return r;
      }
    }
    return null;
  };
  return find(pic.items, null);
}

/** Replacements sorted, with those that change nothing dropped; null when two overlap. */
export function tidy(text: string, reps: readonly Replacement[]): Replacement[] | null {
  const out = reps.filter((r) => text.slice(r.from, r.to) !== r.insert).sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < out.length; i++) if (out[i]!.from < out[i - 1]!.to) return null;
  return out;
}
