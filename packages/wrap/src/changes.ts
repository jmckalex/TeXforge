// Changes to a text: replace [from, to) of the original by `insert`. Offsets are UTF-16 code
// units, as in CodeMirror. A list of changes is sorted and non-overlapping, and every
// offset refers to the text before any of them is applied.

export interface Change {
  from: number;
  to: number;
  insert: string;
}

export function applyChanges(text: string, changes: readonly Change[]): string {
  if (changes.length === 0) return text;
  let out = '';
  let at = 0;
  for (const c of changes) {
    if (c.from < at || c.to < c.from || c.to > text.length) {
      throw new Error(`overlapping or out-of-range change ${c.from}-${c.to} after ${at}`);
    }
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + text.slice(at);
}

/**
 * The smallest change turning `text.slice(from, to)` into `replacement`, or null when they
 * are equal. Trimming the common prefix and suffix keeps the cursor where the user left it
 * when the editor maps it through the change.
 */
export function minimalChange(text: string, from: number, to: number, replacement: string): Change | null {
  const old = text.slice(from, to);
  if (old === replacement) return null;
  let p = 0;
  const maxP = Math.min(old.length, replacement.length);
  while (p < maxP && old.charCodeAt(p) === replacement.charCodeAt(p)) p++;
  let s = 0;
  const maxS = Math.min(old.length, replacement.length) - p;
  while (s < maxS && old.charCodeAt(old.length - 1 - s) === replacement.charCodeAt(replacement.length - 1 - s)) s++;
  return { from: from + p, to: to - s, insert: replacement.slice(p, replacement.length - s) };
}

/** Sort and check a list of changes gathered out of order. */
export function sortChanges(changes: Change[]): Change[] {
  changes.sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < changes.length; i++) {
    if (changes[i]!.from < changes[i - 1]!.to) throw new Error('overlapping changes');
  }
  return changes;
}
