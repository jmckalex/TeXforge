/**
 * Find in preview (docs/08 §5): a search of the structured text of the loaded pages. Case and
 * diacritics are ignored; runs of white space match any white space. A match does not cross a
 * line of the page's text, except that a word broken by a hyphen at a line end matches whole.
 *
 * No DOM.
 */
import type { TextLine } from '../raster/types.ts';

export interface FindHit {
  index: number;
  /** Display points, one rectangle per line the match touches. */
  rects: Array<[number, number, number, number]>;
}

const fold = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** One line's text folded for searching, with a map from folded positions back to code units. */
function foldLine(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const f = fold(text[i]!);
    const g = /\s/.test(f) ? ' ' : f;
    for (let k = 0; k < g.length; k++) {
      folded += g[k];
      map.push(i);
    }
  }
  map.push(text.length);
  return { folded, map };
}

function quadRect(line: TextLine, from: number, to: number): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = from; i < to; i++) {
    const q = line.quads.subarray(i * 8, i * 8 + 8);
    for (let k = 0; k < 8; k += 2) {
      x0 = Math.min(x0, q[k]!);
      x1 = Math.max(x1, q[k]!);
      y0 = Math.min(y0, q[k + 1]!);
      y1 = Math.max(y1, q[k + 1]!);
    }
  }
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : line.bbox;
}

export function findInPages(pages: ReadonlyMap<number, readonly TextLine[]>, query: string): FindHit[] {
  const q = fold(query).replace(/\s+/g, ' ').trim();
  if (q === '') return [];
  const hits: FindHit[] = [];
  for (const index of [...pages.keys()].sort((a, b) => a - b)) {
    const lines = pages.get(index)!;
    const folded = lines.map((l) => foldLine(l.text));
    for (let li = 0; li < lines.length; li++) {
      const { folded: s, map } = folded[li]!;
      for (let at = s.indexOf(q); at >= 0; at = s.indexOf(q, at + 1)) {
        hits.push({ index, rects: [quadRect(lines[li]!, map[at]!, map[at + q.length]!)] });
      }
      // A word hyphenated across the line end: "…pre-" + "fix…".
      const next = folded[li + 1];
      if (next && /-\s*$/.test(s)) {
        const tail = s.replace(/-\s*$/, '');
        const joined = tail + next.folded;
        const start = Math.max(0, tail.length - q.length + 1);
        for (let at = joined.indexOf(q, start); at >= 0 && at < tail.length; at = joined.indexOf(q, at + 1)) {
          if (at + q.length <= tail.length) continue;
          const endInNext = at + q.length - tail.length;
          hits.push({ index, rects: [quadRect(lines[li]!, map[at]!, lines[li]!.text.length), quadRect(lines[li + 1]!, 0, next.map[endInNext]!)] });
        }
      }
    }
  }
  return hits;
}
