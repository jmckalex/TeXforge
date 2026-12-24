/**
 * Inline pictures (docs/22 §8, stage 8a): `\tikz{…}`, `\tikz[…]{…}` and `\tikz … ;` in running text.
 * The parser reads one as a picture (`begin` is the command, `inline` says the form: a group, or one
 * statement to its `;`), so marks, matching and every edit of edit.ts work on it as on an
 * environment: they change spans inside it, and it stays inline. What does not carry over is a new
 * statement (edit.ts puts it on a line of its own, and after a `;` form's statement it would fall
 * outside the picture): `insertInlineStatement` puts it in the group, making one from a `;` form.
 * An inline picture becomes an environment only when asked (`toEnvironment`).
 */
import type { Replacement } from './edit.ts';
import type { FoundPicture } from './find.ts';
import type { Item, Picture } from './parse.ts';
import { parsePicture } from './parse.ts';
import { isBlank } from './texts.ts';

export interface InlinePicture {
  /** The picture's text parsed (offsets are the picture's own). */
  pic: Picture;
  /** Its range in the paper. */
  range: { from: number; to: number };
  form: 'group' | 'single';
}

/** An inline picture found in a paper (`picturesIn`), read; null for another kind, or one not closed. */
export function readInline(paper: string, found: FoundPicture): InlinePicture | null {
  if (found.kind !== 'inline' || !found.closed) return null;
  const pic = parsePicture(paper.slice(found.from, found.to));
  if (!pic.inline) return null;
  return { pic, range: { from: found.from, to: found.to }, form: pic.inline.form };
}

/** Whether a parsed picture is an inline `\tikz`. */
export const isInline = (pic: Picture): boolean => !!pic.inline;

/** A `;` form put in braces (`\tikz \draw …;` → `\tikz{\draw …;}`), so that it can hold more; nothing for a group. */
export function toGroupForm(pic: Picture): Replacement[] {
  if (pic.inline?.form !== 'single' || pic.items.length === 0) return [];
  const first = pic.items[0]!;
  const last = pic.items[pic.items.length - 1]!;
  return [
    { from: first.span.from, to: first.span.from, insert: '{' },
    { from: last.span.to, to: last.span.to, insert: '}' },
  ];
}

/**
 * A new statement in an inline picture, after its last item on the same line (a blank between), so
 * that the paragraph around it is not broken: a `;` form gets its braces.
 */
export function insertInlineStatement(pic: Picture, statement: string): Replacement[] | null {
  const f = pic.inline;
  if (!f) return null;
  const last = pic.items[pic.items.length - 1];
  if (f.form === 'single') {
    if (!last) return null;
    const first = pic.items[0]!;
    return [
      { from: first.span.from, to: first.span.from, insert: '{' },
      { from: last.span.to, to: last.span.to, insert: ` ${statement}}` },
    ];
  }
  if (last) return [{ from: last.span.to, to: last.span.to, insert: ` ${statement}` }];
  const open = f.open!;
  return [{ from: open.to, to: open.to, insert: statement }];
}

/**
 * An item removed from an inline picture with the blank before it (after it, for the first). Null for
 * the only statement of a `;` form: the picture would be empty (remove the picture instead).
 */
export function removeInlineItem(pic: Picture, item: Item): Replacement[] | null {
  const f = pic.inline;
  const i = pic.items.indexOf(item);
  if (!f || i < 0) return null;
  if (f.form === 'single' && pic.items.length === 1) return null;
  const s = pic.text;
  let from = item.span.from;
  let to = item.span.to;
  if (i > 0) while (from > 0 && isBlank(s[from - 1]) && from > pic.items[i - 1]!.span.to) from--;
  else while (to < s.length && isBlank(s[to]) && (pic.items[1] ? to < pic.items[1].span.from : true) && (!pic.end || to < pic.end.from)) to++;
  return [{ from, to, insert: '' }];
}

/**
 * The inline picture as a `tikzpicture` environment, in place: `\tikz[o]{…}` → `\begin{tikzpicture}[o]…\end{tikzpicture}`,
 * `\tikz[o] …;` → `\begin{tikzpicture}[o] …;\end{tikzpicture}`. Its text is not moved onto lines of its
 * own (it may sit in a paragraph). Nothing for a picture that is not inline.
 */
export function toEnvironment(pic: Picture): Replacement[] {
  const f = pic.inline;
  if (!f || !pic.begin) return [];
  const out: Replacement[] = [{ from: pic.begin.from, to: pic.begin.to, insert: '\\begin{tikzpicture}' }];
  if (f.form === 'group' && f.open && pic.end) {
    out.push({ from: f.open.from, to: f.open.to, insert: '' });
    out.push({ from: pic.end.from, to: pic.end.to, insert: '\\end{tikzpicture}' });
  } else {
    const end = pic.items[pic.items.length - 1]?.span.to ?? pic.options?.span.to ?? pic.begin.to;
    out.push({ from: end, to: end, insert: '\\end{tikzpicture}' });
  }
  return out;
}
