/**
 * The part of a page a hover preview shows (viewer/crop.ts). The numbers are a made-up document's
 * as pdfLaTeX and hyperref typeset it (a US letter page): its text lines as MuPDF finds them, its
 * destinations, and the sync boxes of its environments' source lines.
 */

import { describe, expect, it } from 'vitest';
import { chooseCrop, CROP_PAD, fitZoom, inkBounds, kindOfName, rowsOf, rowTarget, ruleFor, type Rect } from '../src/viewer/crop.ts';

const PAGE = { width: 612, height: 792 };
const LINES: Rect[] = [
  [133.8, 124.8, 141.8, 137.5], // 1
  [158, 124.8, 246.8, 137.5], // Introduction
  [133.8, 149.7, 477.5, 158.5],
  [133.8, 161.6, 477.5, 170.5],
  [133.8, 173.6, 477.5, 182.4],
  [133.8, 185.5, 236.8, 194.4],
  [148.7, 197.5, 309.1, 206.3], // The energy of the system is given by
  [267.3, 212.2, 324.4, 227.7], // E = mc² + ½
  [319.4, 216.9, 343.5, 234.6], //   2mv²
  [464.7, 218.9, 477.5, 227.7], // (1)
  [133.8, 239, 477.6, 247.8],
  [133.8, 250.9, 385.4, 259.8],
  [148.7, 262.9, 247.9, 271.7], // A system of equations:
  [272.4, 280.1, 311.8, 289], // a = b + c
  [464.8, 280.1, 477.5, 289], // (2)
  [272.5, 295.1, 312.7, 303.9], // d = e + f
  [464.8, 295.1, 477.5, 303.9], // (3)
  [272.6, 318.3, 288.2, 327.1], // g =
  [291, 309.2, 304.9, 317.6], //   ∫ upper limit
  [296.5, 329.4, 300.5, 335.6], //   lower limit
  [307.1, 318.3, 338.8, 327.1], // h(x) dx
  [464.8, 318.3, 477.5, 327.1], // (4)
  [133.8, 340.6, 477.5, 349.4],
  [133.8, 356.8, 477.5, 365.6], // Theorem 1. …
  [133.8, 368.7, 477.5, 377.6],
  [133.8, 380.7, 213.6, 389.5],
  [210.3, 503.9, 401, 512.8], // Figure 1: …
  [255.2, 542.9, 356, 551.8], // Table 1: …
  [274.3, 552.3, 299.5, 561.1],
  [312.6, 552.3, 336.9, 561.1],
  [274.3, 564.3, 300.6, 573.1],
  [331.9, 564.3, 336.9, 573.1],
  [274.3, 576.2, 294.7, 585.1],
  [331.9, 576.2, 336.9, 585.1],
  [133.8, 617.1, 141.8, 629.8], // 2
  [158, 617.1, 231.6, 629.8], // Discussion
  [133.8, 641.9, 477.5, 650.8],
  [303.1, 695.7, 308.1, 704.6], // page number
];
const BIB_LINES: Rect[] = [
  [133.8, 124.8, 209.3, 137.5], // References
  [133.8, 149.7, 477.5, 160.7], // [1] Knuth …
  [149.3, 161.6, 450.6, 170.5],
  [133.8, 181.5, 477.5, 192.5], // [2] Lamport …
  [149.3, 193.5, 172, 202.4],
  [133.8, 213.4, 351.2, 222.3], // [3] Someone Else …
  [303.1, 695.7, 308.1, 704.6],
];
/** The part chosen, with white around it: less above or below where another line is close (half the gap). */
const padded = (r: Rect, top = CROP_PAD, bottom = CROP_PAD): Rect => [r[0] - CROP_PAD, r[1] - top, r[2] + CROP_PAD, r[3] + bottom];
const EQUATION = padded([267.3, 212.2, 477.5, 234.6], (212.2 - 206.3) / 2, (239 - 234.6) / 2);
const HEADING = padded([133.8, 124.8, 477.5, 182.4], CROP_PAD, (185.5 - 182.4) / 2);
const near = (got: Rect | null, want: Rect): void => {
  expect(got).not.toBeNull();
  got!.forEach((v, i) => expect(v, `[${i}] of ${JSON.stringify(got)}`).toBeCloseTo(want[i]!, 1));
};

describe('ruleFor and kindOfName', () => {
  it('chooses how a target extends from its kind', () => {
    expect(ruleFor('equation')).toBe('display');
    expect(ruleFor('align*')).toBe('display');
    expect(ruleFor('AMS')).toBe('display');
    expect(ruleFor('figure')).toBe('float');
    expect(ruleFor('table')).toBe('float');
    expect(ruleFor('section')).toBe('heading');
    expect(ruleFor('subsection*')).toBe('heading');
    expect(ruleFor('item')).toBe('item');
    expect(ruleFor('cite')).toBe('bib');
    expect(ruleFor('page')).toBe('line');
    expect(ruleFor('')).toBe('line');
    expect(ruleFor('theorem')).toBe('block');
    expect(ruleFor('lemma')).toBe('block');
  });

  it('reads the kind out of a destination name', () => {
    expect(kindOfName('equation.2.3')).toBe('equation');
    expect(kindOfName('section*.1')).toBe('section');
    expect(kindOfName('cite.0@knuth')).toBe('cite');
    expect(kindOfName('cite.knuth84')).toBe('cite');
    expect(kindOfName('Doc-Start')).toBe('');
  });

  it('an align row is a target alone; an equation is whole', () => {
    expect(rowTarget('align')).toBe(true);
    expect(rowTarget('gather*')).toBe(true);
    expect(rowTarget('equation')).toBe(false);
    expect(rowTarget('multline')).toBe(false);
  });
});

describe('rowsOf', () => {
  it('makes one row of an equation, its fraction and its number', () => {
    const rows = rowsOf(LINES.slice(7, 10));
    expect(rows).toEqual([{ top: 212.2, bottom: 234.6, left: 267.3, right: 477.5 }]);
  });

  it('keeps an integral’s limits apart from its row (they hardly overlap it), and sorts top to bottom', () => {
    const rows = rowsOf([LINES[19]!, LINES[17]!, LINES[18]!, LINES[20]!, LINES[21]!]);
    expect(rows.map((r) => [r.top, r.bottom])).toEqual([
      [309.2, 317.6],
      [318.3, 327.1],
      [329.4, 335.6],
    ]);
  });

  it('leaves out empty boxes', () => {
    expect(rowsOf([[1, 1, 1, 5], [1, 1, 5, 1]])).toEqual([]);
  });
});

describe('chooseCrop from a destination', () => {
  const crop = (x: number, y: number, rule: Parameters<typeof chooseCrop>[0]['rule'], lines = LINES, next?: number[]): Rect | null =>
    chooseCrop({ page: PAGE, lines, block: [], anchor: { x, y }, rule, ...(next ? { next } : {}) });

  it('an equation: its line, fraction and number, not the text around it', () => {
    near(crop(267.278, 213.86, 'display'), EQUATION);
  });

  it('an align: the row of each number (hyperref puts its point about 8 pt above the row)', () => {
    near(crop(464.749, 272.117, 'display'), padded([272.4, 280.1, 477.5, 289]));
    near(crop(464.749, 287.061, 'display'), padded([272.5, 295.1, 477.5, 303.9], CROP_PAD, (309.2 - 303.9) / 2));
    // a row with an integral's limits above and below it
    near(crop(464.749, 310.225, 'display'), padded([272.6, 309.2, 477.5, 335.6], (309.2 - 303.9) / 2, (340.6 - 335.6) / 2));
  });

  it('a theorem: its lines, up to the white after it', () => {
    near(crop(133.768, 351.729, 'block'), padded([133.8, 356.8, 477.5, 389.5]));
  });

  it('a heading and the first lines of its section', () => {
    near(crop(133.768, 124.802, 'heading'), HEADING);
  });

  it('bibliography entries, each up to the next', () => {
    const next = [140.645, 174.463, 204.406];
    near(crop(133.768, 140.645, 'bib', BIB_LINES, next), padded([133.8, 149.7, 477.5, 170.5]));
    near(crop(133.768, 174.463, 'bib', BIB_LINES, next), padded([133.8, 181.5, 477.5, 202.4]));
    // the last: its lines, not the page number at the foot
    near(crop(133.768, 204.406, 'bib', BIB_LINES, next), padded([133.8, 213.4, 351.2, 222.3]));
  });

  it('nothing near the point: none', () => {
    expect(crop(133.8, 420, 'block')).toBeNull();
    expect(crop(133.8, 750, 'block')).toBeNull();
    expect(chooseCrop({ page: PAGE, lines: LINES, block: [], anchor: null, rule: 'block' })).toBeNull();
  });
});

describe('chooseCrop from the sync boxes of the source lines', () => {
  const crop = (block: Rect[], rule: Parameters<typeof chooseCrop>[0]['rule']): Rect | null => chooseCrop({ page: PAGE, lines: LINES, block, anchor: null, rule });

  it('an equation (its records are on its \\end line)', () => {
    near(crop([[267.3, 212.6, 477.5, 232.6]], 'display'), EQUATION);
  });

  it('a whole align, numbers included', () => {
    near(crop([[133.8, 278.7, 477.5, 334.3]], 'display'), padded([133.8, 278.7, 477.5, 335.6], CROP_PAD, (340.6 - 335.6) / 2));
  });

  it('a figure: the picture and its caption (the ink is cut out of the rest when drawn)', () => {
    near(crop([[234.8, 403.9, 376.5, 488.9], [133.8, 501.7, 400.9, 512.7], [0, 0, 0, 0]], 'float'), padded([133.8, 403.9, 401, 512.8]));
  });

  it('a table: caption and rows', () => {
    near(crop([[133.8, 542.9, 356.1, 586.7]], 'float'), padded([133.8, 542.9, 356.1, 586.7]));
  });

  it('a heading, with three lines of its section', () => {
    near(crop([[133.8, 124.8, 246.7, 134.8]], 'heading'), HEADING);
  });

  it('the boxes win over a destination; a bibliography entry goes by its destination', () => {
    near(chooseCrop({ page: PAGE, lines: LINES, block: [[267.3, 212.6, 477.5, 232.6]], anchor: { x: 133.8, y: 124.8 }, rule: 'display' }), EQUATION);
    near(chooseCrop({ page: PAGE, lines: BIB_LINES, block: [[133.8, 124.8, 209.3, 137.5]], anchor: { x: 133.8, y: 140.645 }, rule: 'bib', next: [174.463] }), padded([133.8, 149.7, 477.5, 170.5]));
  });

  it('keeps clear of the lines above and below', () => {
    // a paragraph's line: half the gap to its neighbours, not the full white
    near(crop([[133.8, 161.6, 477.5, 170.5]], 'line'), padded([133.8, 161.6, 477.5, 170.5], (161.6 - 158.5) / 2, (173.6 - 170.5) / 2));
  });

  it('clips to the page', () => {
    expect(crop([[1, 1, 611, 20]], 'block')).toEqual([0, 0, 612, 23]);
  });
});

describe('chooseCrop from a forward-search hit', () => {
  it('the rows the hit is on, and those close below', () => {
    near(chooseCrop({ page: PAGE, lines: LINES, block: [], anchor: { rect: [267.3, 212.6, 477.5, 232.6] }, rule: 'display' }), EQUATION);
    near(chooseCrop({ page: PAGE, lines: LINES, block: [], anchor: { rect: [133.8, 357, 300, 365] }, rule: 'block' }), padded([133.8, 356.8, 477.5, 389.5]));
  });
});

describe('inkBounds', () => {
  it('finds the drawn part of a white picture', () => {
    const w = 10;
    const h = 6;
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    const dot = (x: number, y: number, v = 0): void => {
      data.fill(v, (y * w + x) * 4, (y * w + x) * 4 + 3);
    };
    expect(inkBounds(data, w, h)).toBeNull();
    dot(3, 1);
    dot(7, 4, 200);
    expect(inkBounds(data, w, h)).toEqual({ x0: 3, y0: 1, x1: 8, y1: 5 });
    // nearly white is white
    dot(9, 5, 250);
    expect(inkBounds(data, w, h)).toEqual({ x0: 3, y0: 1, x1: 8, y1: 5 });
  });
});

describe('fitZoom', () => {
  const o = { zoom: 1.3, maxWidth: 560, maxHeight: 320 };
  it('keeps the zoom wanted when it fits', () => {
    expect(fitZoom(210, 22, { ...o, rule: 'display' })).toEqual({ zoom: 1.3, cut: null });
  });
  it('shrinks to fit the width', () => {
    expect(fitZoom(500, 20, { ...o, rule: 'block' }).zoom).toBeCloseTo(560 / 500);
  });
  it('shrinks a float to fit its height, down to the least zoom; cuts below that', () => {
    expect(fitZoom(270, 300, { ...o, rule: 'float' })).toEqual({ zoom: 320 / 300, cut: null });
    const tall = fitZoom(270, 700, { ...o, rule: 'float' });
    expect(tall.zoom).toBe(0.55);
    expect(tall.cut).toBeCloseTo(320 / 0.55);
  });
  it('cuts a long theorem or section rather than shrink it', () => {
    const r = fitZoom(340, 400, { ...o, rule: 'block' });
    expect(r.zoom).toBe(1.3);
    expect(r.cut).toBeCloseTo(320 / 1.3);
  });
});
