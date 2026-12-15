// Display width in terminal-style cells (docs/09-editor.md §4.2): tabs advance to the next
// multiple of the tab width, East Asian wide and fullwidth characters take two cells,
// combining marks and zero-width characters none, everything else one.

import { WIDE, ZERO } from './width-table.ts';

function inTable(table: readonly number[], cp: number): boolean {
  let lo = 0;
  let hi = table.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const a = table[mid * 2]!;
    const b = table[mid * 2 + 1]!;
    if (cp < a) hi = mid - 1;
    else if (cp > b) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Cells taken by one code point (not a tab). */
export function codePointWidth(cp: number): number {
  if (cp < 0x300) return cp < 0x20 || (cp >= 0x7f && cp < 0xa0) ? 0 : 1;
  if (inTable(ZERO, cp)) return 0;
  if (inTable(WIDE, cp)) return 2;
  return 1;
}

/** The column reached after writing `s` starting at column `col`. */
export function advance(col: number, s: string, tabWidth: number, from = 0, to = s.length): number {
  for (let i = from; i < to; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      if (c === 9) col = (Math.floor(col / tabWidth) + 1) * tabWidth;
      else if (c >= 0x20 && c !== 0x7f) col++;
      continue;
    }
    let cp = c;
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < to) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d < 0xe000) {
        cp = (c - 0xd800) * 0x400 + (d - 0xdc00) + 0x10000;
        i++;
      }
    }
    col += codePointWidth(cp);
  }
  return col;
}

/** Display width of `s` written from column `startCol`. */
export function displayWidth(s: string, tabWidth = 8, startCol = 0): number {
  return advance(startCol, s, tabWidth) - startCol;
}
