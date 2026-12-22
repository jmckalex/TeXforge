/**
 * The part of a page a hover preview shows (the editor's previews of references, docs/09 §7;
 * the preview's own over its links): which part, from what locates the target, and the ink in a
 * drawing of it.
 *
 * What locates a target, best first:
 *
 *  - the sync records of the label's source lines (the environment around the `\label`, or the
 *    heading): their boxes are the equation's lines, the float with its caption, the theorem;
 *  - a named destination's point (hyperref's anchor: a little above an equation's first line, or
 *    a heading's; at a float's caption; at a bibliography entry's first line) or a forward-search
 *    hit, with the page's text lines around it.
 *
 * The rectangle chosen here is drawn, and the drawing's ink (what is not white) is the crop: so
 * the glue at the left of a centred figure, or the depth of a box below its last line, is not
 * shown. No DOM, no MuPDF.
 */

/** [x0, y0, x1, y1] in display points (from the page's top left, y downwards). */
export type Rect = [number, number, number, number];

/**
 * How a target extends: an equation's display, a float, a heading and a few lines after it, an
 * environment (a theorem) or an item, a bibliography entry, or a line or two.
 */
export type CropRule = 'display' | 'float' | 'heading' | 'block' | 'item' | 'bib' | 'line';

const DISPLAYS = /^(equation|align|alignat|gather|multline|flalign|eqnarray|subequations|AMS|dmath|dgroup|dseries)$/;
const FLOATS = /^(figure|table|wrapfigure|wraptable|subfigure|subtable|sidewaysfigure|sidewaystable|listing|lstlisting|algorithm|subfloat|sub@figure|sub@table)$/;
const HEADINGS = /^(part|chapter|section|subsection|subsubsection|paragraph|subparagraph|appendix)$/;
const ITEMS = /^(item|Item|enumerate|enumi|enumii|enumiii|enumiv|description|itemize)$/;
const LINES = /^(page|Hfootnote|footnote|mpfootnote|Doc-Start|)$/;

/**
 * The rule for a kind of target: an environment's or heading's name (the editor's scan of the
 * source), or the first part of a hyperref anchor (`equation` of `equation.2.3`, `cite`).
 */
export function ruleFor(kind: string): CropRule {
  const k = kind.replace(/\*+$/, '');
  if (k === 'cite') return 'bib';
  if (DISPLAYS.test(k)) return 'display';
  if (FLOATS.test(k)) return 'float';
  if (HEADINGS.test(k)) return 'heading';
  if (ITEMS.test(k)) return 'item';
  if (LINES.test(k)) return 'line';
  // theorems, definitions, proofs and the rest: the environment
  return 'block';
}

/** Displays whose rows are numbered one by one: a destination's row is the target, not the whole display. */
const NUMBERED_ROWS = /^(align|alignat|gather|flalign|eqnarray|xalignat|xxalignat|AMS)$/;

/** Whether a destination of this kind marks one row of a display (an `align`'s), which is shown alone. */
export function rowTarget(kind: string): boolean {
  return NUMBERED_ROWS.test(kind.replace(/\*+$/, ''));
}

/** The kind a destination's name stands for: `equation.2.3` → `equation`, `cite.0@knuth` and `cite0.knuth` → `cite`. */
export function kindOfName(name: string): string {
  if (isEntryName(name)) return 'cite';
  const m = /^([A-Za-z@-]+?)[.*]/.exec(name);
  return m ? m[1]! : '';
}

/**
 * Whether a destination is a bibliography entry's, as hyperref names them: `cite.<key>` (natbib,
 * the standard `thebibliography`), biblatex's `cite.<refsection>@<key>`, and the
 * citation-style-language package's `cite<refsection>.<key>` (`cite0.<key>` outside any
 * `\refsection`; its .sty files: `cite \int_use:N \g__csl_ref_section_index_int . <key>`).
 */
export function isEntryName(name: string): boolean {
  return /^cite\d*\./.test(name);
}

/** Whether destination `name` is the bibliography entry of `key`, in any of the forms isEntryName knows. */
export function namesEntry(name: string, key: string): boolean {
  if (name === `cite.${key}`) return true;
  // biblatex: `cite.0@key`
  if (/^cite\.\d+@/.test(name)) return name.slice(name.indexOf('@') + 1) === key;
  // citation-style-language: `cite0.key`
  if (/^cite\d+\./.test(name)) return name.slice(name.indexOf('.') + 1) === key;
  return false;
}

export interface Row {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Text lines that share their height make one row (a fraction's parts, an equation and its number); top to bottom. */
export function rowsOf(lines: readonly Rect[]): Row[] {
  const sorted = lines.filter((l) => l[2] > l[0] && l[3] > l[1]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const rows: Row[] = [];
  for (const l of sorted) {
    const last = rows.at(-1);
    const h = l[3] - l[1];
    if (last) {
      const overlap = Math.min(last.bottom, l[3]) - Math.max(last.top, l[1]);
      if (overlap > 0.5 * Math.min(h, last.bottom - last.top)) {
        last.top = Math.min(last.top, l[1]);
        last.bottom = Math.max(last.bottom, l[3]);
        last.left = Math.min(last.left, l[0]);
        last.right = Math.max(last.right, l[2]);
        continue;
      }
    }
    rows.push({ top: l[1], bottom: l[3], left: l[0], right: l[2] });
  }
  return rows;
}

const union = (a: Rect, b: Rect): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const hOverlap = (a: Rect, b: Rect): boolean => Math.min(a[2], b[2]) > Math.max(a[0], b[0]);

/** The column a horizontal range is in: the extent of the text lines that overlap it (all of them when none does). */
function columnOf(lines: readonly Rect[], x0: number, x1: number): [number, number] {
  let left = Infinity;
  let right = -Infinity;
  for (const l of lines) {
    if (l[2] <= x0 || l[0] >= x1) continue;
    left = Math.min(left, l[0]);
    right = Math.max(right, l[2]);
  }
  if (left === Infinity) for (const l of lines) (left = Math.min(left, l[0])), (right = Math.max(right, l[2]));
  return left === Infinity ? [x0, x1] : [Math.min(left, x0), Math.max(right, x1)];
}

/** How many rows after a heading show its section; how many a target found by its anchor alone may take. */
export const HEADING_ROWS = 3;
const ANCHOR_ROWS: Record<CropRule, number> = { display: 4, float: 3, heading: 1 + HEADING_ROWS, block: 4, item: 3, bib: 8, line: 2 };
/** Rows further apart than this (points between one's foot and the next one's top) are not one target, found by its anchor alone. */
const ROW_GAP = 3.6;
/** Points of white kept around the chosen part (the ink is cut out of it afterwards). */
export const CROP_PAD = 3;

export interface CropInput {
  /** The page as drawn, in points. */
  page: { width: number; height: number };
  /** The page's text lines (MuPDF's structured text), display points. */
  lines: readonly Rect[];
  /** The sync boxes of the label's source lines on this page, display points (may be empty). */
  block: readonly Rect[];
  /** A destination's point or a forward-search hit, display points; null when only the block locates it. */
  anchor: { x: number; y: number } | { rect: Rect } | null;
  rule: CropRule;
  /** The tops (display points) of the other targets of its family on the page (bibliography entries): an entry ends at the next. */
  next?: readonly number[];
}

/** The part of the page to draw for a target (display points), or null when nothing locates it. */
export function chooseCrop(i: CropInput): Rect | null {
  const boxes = i.block.filter((b) => b[2] > b[0] && b[3] > b[1]);
  let r: Rect | null = null;
  if (boxes.length > 0 && i.rule !== 'bib') {
    r = boxes.reduce(union);
    const [c0, c1] = columnOf(i.lines, r[0], r[2]);
    const column: Rect = [c0, r[1], c1, r[3]];
    // Text lines mostly within its height belong to it: a fraction's denominator, a big operator's
    // limits, an equation's number at the margin (in its column only).
    for (const l of i.lines) {
      const overlap = Math.min(r[3], l[3]) - Math.max(r[1], l[1]);
      if (overlap < 0.5 * (l[3] - l[1])) continue;
      if (hOverlap(l, i.rule === 'display' ? column : r)) r = union(r, l);
    }
    if (i.rule === 'heading') {
      // the heading, and the first lines of its section below it, in its column
      const after = rowsOf(i.lines.filter((l) => hOverlap(l, column) && l[1] >= r![3] - 1));
      let last = r[3];
      for (const row of after.slice(0, HEADING_ROWS)) {
        if (row.top - last > 30) break;
        r = union(r, [row.left, row.top, row.right, row.bottom]);
        last = row.bottom;
      }
    }
  } else if (i.anchor) {
    const a = i.anchor;
    const ax = 'rect' in a ? (a.rect[0] + a.rect[2]) / 2 : a.x;
    const [c0, c1] = columnOf(i.lines, ax - 0.5, ax + 0.5);
    const rows = rowsOf(i.lines.filter((l) => l[2] > c0 && l[0] < c1));
    const top = 'rect' in a ? a.rect[1] : a.y;
    // The first row: the hit's own; or the first the destination's point is above or in the top
    // half of (hyperref puts an equation's a little above its top; an align row's about 8 pt above
    // it, so in the foot of the row before)
    let k = 'rect' in a ? rows.findIndex((row) => Math.min(row.bottom, a.rect[3]) - Math.max(row.top, a.rect[1]) > 0) : rows.findIndex((row) => row.bottom > top + 1 && top - row.top < row.bottom - top);
    if (k < 0 && 'rect' in a) k = rows.findIndex((row) => row.top >= a.rect[1]);
    if (k < 0) return null;
    // a destination well above every row after it (more than two lines) is not near any text
    if (!('rect' in a) && rows[k]!.top - top > 40) return null;
    const limit = Math.min(...(i.next ?? []).filter((y) => y > top + 1), Infinity);
    const most = ANCHOR_ROWS[i.rule];
    let first = rows[k]!;
    r = [first.left, first.top, first.right, first.bottom];
    let count = 1;
    for (let j = k + 1; j < rows.length && count < most; j++) {
      const row = rows[j]!;
      if (row.top >= limit - 1) break;
      // a bibliography entry is all its lines before the next entry; anything else, its close lines
      const gap = row.top - first.bottom;
      if (i.rule === 'bib' && limit !== Infinity) {
        if (gap > 12) break;
      } else if (i.rule === 'heading' && count === 1) {
        // a heading's section starts a line or two below it
        if (gap > 30) break;
      } else if (gap > ROW_GAP) break;
      r = union(r, [row.left, row.top, row.right, row.bottom]);
      first = row;
      count++;
    }
  }
  if (!r) return null;
  // white around it, but not so much as to reach the lines above and below (their ink would show)
  let above = -Infinity;
  let below = Infinity;
  for (const l of i.lines) {
    if (!hOverlap(l, r)) continue;
    if (l[3] <= r[1] + 0.5) above = Math.max(above, l[3]);
    else if (l[1] >= r[3] - 0.5) below = Math.min(below, l[1]);
  }
  const padTop = Math.max(0, Math.min(CROP_PAD, (r[1] - above) / 2));
  const padBottom = Math.max(0, Math.min(CROP_PAD, (below - r[3]) / 2));
  return [Math.max(0, r[0] - CROP_PAD), Math.max(0, r[1] - padTop), Math.min(i.page.width, r[2] + CROP_PAD), Math.min(i.page.height, r[3] + padBottom)];
}

export interface Ink {
  x0: number;
  y0: number;
  /** Exclusive. */
  x1: number;
  y1: number;
}

/**
 * The bounding box of what is drawn in RGBA pixels: every pixel darker than `white` in some
 * channel. Null when all is white (nothing there).
 */
export function inkBounds(data: Uint8ClampedArray | Uint8Array, width: number, height: number, white = 245): Ink | null {
  let x0 = width;
  let y0 = -1;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    let first = -1;
    let last = -1;
    for (let x = 0; x < width; x++) {
      const o = row + x * 4;
      if (data[o]! < white || data[o + 1]! < white || data[o + 2]! < white) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first < 0) continue;
    if (y0 < 0) y0 = y;
    y1 = y;
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
  }
  return y0 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/**
 * The zoom (CSS pixels a point) a part of `width` × `height` points is shown at, wanted `zoom`,
 * within `maxWidth` × `maxHeight` CSS pixels: smaller to fit the width; for a float or a display,
 * smaller to fit the height too (down to `least`), since cutting them would hide what they are;
 * anything else taller is cut (`cut`: the points shown).
 */
export function fitZoom(width: number, height: number, o: { zoom: number; maxWidth: number; maxHeight: number; rule: CropRule; least?: number }): { zoom: number; cut: number | null } {
  const least = o.least ?? 0.55;
  let z = o.zoom;
  if (width * z > o.maxWidth) z = o.maxWidth / width;
  if ((o.rule === 'float' || o.rule === 'display') && height * z > o.maxHeight) z = o.maxHeight / height;
  z = Math.max(Math.min(z, o.zoom), Math.min(least, o.zoom));
  return { zoom: z, cut: height * z > o.maxHeight + 0.5 ? o.maxHeight / z : null };
}
