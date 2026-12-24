/**
 * The picture's range in the paper (the link, docs/22 §2.5), mapped through the main window's
 * changes, and found from an offset inside it. Offsets are UTF-8 bytes, as in `FileChange`.
 */

export interface Range {
  from: number;
  to: number;
}

/** One edit, in the old text's offsets (FileChange's, ascending and not overlapping). */
export interface Edit {
  from: number;
  to: number;
  insert: { length: number };
}

/**
 * The range after the edits: `same` (nothing before it or in it changed), `moved` (only text
 * before it), `changed` (its text: an edit in it, across one of its ends, or replacing exactly
 * it), `gone` (an edit took it with text around it, or left it empty). An insertion at either end
 * is outside the range.
 */
export type Mapped = { state: 'same' | 'moved' | 'changed'; from: number; to: number } | { state: 'gone' };

export function mapRange(r: Range, edits: readonly Edit[]): Mapped {
  let shift = 0;
  let from: number | null = null;
  let to: number | null = null;
  let moved = false;
  let changed = false;
  for (const e of edits) {
    const len = e.insert.length;
    const d = len - (e.to - e.from);
    if (e.from <= r.from && e.to >= r.to && e.to > e.from) {
      // The whole range: replaced exactly (an Apply from the picture window), or taken with text around it.
      if (e.from !== r.from || e.to !== r.to || len === 0) return { state: 'gone' };
      return { state: 'changed', from: e.from + shift, to: e.from + shift + len };
    }
    if (from === null) {
      if (e.to <= r.from) moved = true;
      else if (e.from < r.from) {
        from = e.from + shift;
        changed = true;
      } else from = r.from + shift;
    }
    if (to === null) {
      if (e.to <= r.to && e.from < r.to) {
        if (e.to > r.from || e.from > r.from) changed = true;
      } else if (e.from < r.to && e.to > r.to) {
        to = e.from + shift + len;
        changed = true;
      } else to = r.to + shift;
    }
    shift += d;
  }
  from ??= r.from + shift;
  to ??= r.to + shift;
  if (to <= from) return { state: 'gone' };
  return { state: changed ? 'changed' : moved ? 'moved' : 'same', from, to };
}

/**
 * A new picture's place (an empty range, Insert → Picture…) after the edits: `filled` when an
 * insertion was made exactly there (the picture's Apply, which the caller looks for in the inserted
 * text), else where the place went (an insertion there by something else leaves it before), or
 * `gone` when an edit took text from both sides of it.
 */
export type MappedPoint = { state: 'same' | 'moved'; at: number } | { state: 'filled'; from: number; to: number } | { state: 'gone' };

export function mapPoint(at: number, edits: readonly Edit[]): MappedPoint {
  let shift = 0;
  let moved = false;
  for (const e of edits) {
    const len = e.insert.length;
    if (e.from === at && e.to === at && len > 0) return { state: 'filled', from: at + shift, to: at + shift + len };
    if (e.from < at && e.to > at) return { state: 'gone' };
    if (e.to <= at && (e.to > e.from || len > 0)) moved = true;
    if (e.to <= at) shift += len - (e.to - e.from);
  }
  return { state: moved && shift !== 0 ? 'moved' : 'same', at: at + shift };
}

/**
 * The first `tikzpicture` or `tikzcd` (docs/24 §5) that begins inside `from`..`to` of `bytes` (the
 * one a new picture's Apply inserted, in a figure or a display), or null.
 */
export function pictureIn(bytes: Uint8Array, from: number, to: number): Range | null {
  const text = new TextDecoder('latin1').decode(bytes.subarray(from, to));
  const ks = BEGINS.map((b) => text.indexOf(b)).filter((k) => k >= 0);
  return ks.length === 0 ? null : pictureAround(bytes, from + Math.min(...ks));
}

/** A whole new text as one edit: the old text's common start and end kept. Null when they are the same. */
export function textEdit(old: Uint8Array, next: Uint8Array): { from: number; to: number; insert: Uint8Array } | null {
  const n = Math.min(old.length, next.length);
  let a = 0;
  while (a < n && old[a] === next[a]) a++;
  if (a === old.length && a === next.length) return null;
  let b = 0;
  while (b < n - a && old[old.length - 1 - b] === next[next.length - 1 - b]) b++;
  return { from: a, to: old.length - b, insert: next.subarray(a, next.length - b) };
}

/** The environments a picture window edits: TikZ's pictures and tikz-cd's diagrams. */
const BEGINS = ['\\begin{tikzpicture}', '\\begin{tikzcd}'];

/**
 * The innermost `tikzpicture` or `tikzcd` environment around byte offset `at` of `bytes` (from its
 * `\begin` to the end of its `\end`; plain TeX's `\tikzpicture` to `\endtikzpicture`, `\tikzcd` to
 * `\endtikzcd`), comments skipped; null if `at` is in none. Each end closes only its own kind.
 */
export function pictureAround(bytes: Uint8Array, at: number): Range | null {
  const text = new TextDecoder('latin1').decode(bytes);
  const re = /\\\\|\\%|%[^\n]*|\\(begin|end)\{(tikzpicture|tikzcd)\}|\\(end)?(tikzpicture|tikzcd)(?![A-Za-z@])/g;
  const open: Array<{ at: number; kind: string }> = [];
  let best: Range | null = null;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // the kind: the environment's name, plain TeX's form apart (`\tikzcd` is closed by `\endtikzcd` alone)
    const kind = m[2] ?? (m[4] ? `plain ${m[4]}` : null);
    if (!kind) continue;
    const ending = m[1] === 'end' || m[3] === 'end';
    if (!ending) open.push({ at: m.index, kind });
    else {
      if (open.at(-1)?.kind !== kind) continue;
      const from = open.pop()!.at;
      const to = m.index + m[0].length;
      if (from <= at && at <= to && (!best || to - from < best.to - best.from)) best = { from, to };
    }
  }
  return best;
}

/** The 1-based line of byte offset `at`. */
export function lineAt(bytes: Uint8Array, at: number): number {
  let n = 1;
  for (let i = 0; i < at && i < bytes.length; i++) if (bytes[i] === 10) n++;
  return n;
}
