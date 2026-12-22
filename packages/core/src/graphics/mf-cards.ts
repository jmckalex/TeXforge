/**
 * A Metafont file's characters as the preview shows them (docs/21): each on a page of its own, large,
 * as a proof sheet shows it (its pixels, the box endchar draws and the rules of `proofrule`, the
 * points `labels` marks with their names), captioned with its code and the character; and before
 * them a page with a line of sample text set in the font. Pages are SVG, in points; the pixels are
 * one path of rectangles in a group scaled from pixels, so that the browser draws them without seams.
 */
import type { GfChar, GfFont } from './gf.ts';

export interface CharCard {
  svg: string;
  box: [number, number, number, number];
  /** Where the character's pixels and box are on the page: x0, y0, x1, y1 from the top left. */
  figure: [number, number, number, number];
}

/** Space around a character, above it for the caption, points; the label text's size. */
const CARD = { margin: 14, top: 24, minWidth: 96, captionSize: 9, labelSize: 8 };
/** How large a character is shown: its design size this many points, or the tallest this high. */
const SHOW = { designSize: 200, tallest: 160, most: 520 };
/** The sample text's size (its design size, points) and the widest its lines run. */
const SAMPLE = { size: 24, width: 540 };

const n3 = (v: number) => String(Math.round(v * 1000) / 1000);
const esc = (s: string) => s.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
const FONT = 'font-family="-apple-system, system-ui, sans-serif"';
/** A character's pixels on its page, and its labelled points. */
const PIXELS = '#a9a9ad';
const LABELS = '#b42318';

/** The character a code stands for, when it is a printable one (Latin-1). */
export function charOf(code: number): string | null {
  return (code > 32 && code < 127) || code > 160 ? String.fromCharCode(code) : null;
}

/** A character's caption: `“A”, code 65: The letter A`. */
export function charCaption(c: GfChar): string {
  const ch = charOf(c.code);
  const what = ch ? `“${ch}”, code ${c.code}` : `Code ${c.code}`;
  const title = c.titles.join('; ').trim();
  return title ? `${what}: ${title}` : what;
}

/** Points per pixel for a font's characters, the same for all of them. */
export function showScale(font: GfFont): number {
  const ds = font.designSize;
  let s = ds >= 1 && ds < 128 ? SHOW.designSize / (ds * font.hppp) : 0;
  const tallest = Math.max(1, ...font.chars.map((c) => c.maxN - c.minN + 1));
  if (!(s > 0)) s = SHOW.tallest / tallest;
  return Math.min(s, SHOW.most / tallest);
}

/** The pixels as one path of rectangles (rows of runs merged where they repeat), in pixel units, y up. */
export function pixelPath(c: GfChar): string {
  const rows = new Map<number, Array<[number, number]>>();
  for (const [n, m0, m1] of c.runs) {
    let r = rows.get(n);
    if (!r) rows.set(n, (r = []));
    r.push([m0, m1]);
  }
  // open rectangles by their columns: from the top row down
  const open = new Map<string, { m0: number; m1: number; top: number; bottom: number }>();
  const done: Array<{ m0: number; m1: number; top: number; bottom: number }> = [];
  const ns = [...rows.keys()].sort((a, b) => b - a);
  for (const n of ns) {
    const seen = new Set<string>();
    for (const [m0, m1] of rows.get(n)!) {
      const k = `${m0},${m1}`;
      seen.add(k);
      const o = open.get(k);
      if (o && o.bottom === n + 1) o.bottom = n;
      else {
        if (o) done.push(o);
        open.set(k, { m0, m1, top: n + 1, bottom: n });
      }
    }
    for (const [k, o] of open) {
      if (!seen.has(k) && o.bottom !== n) {
        done.push(o);
        open.delete(k);
      }
    }
  }
  done.push(...open.values());
  return done.map((r) => `M${r.m0} ${r.bottom}h${r.m1 - r.m0}v${r.top - r.bottom}h${r.m0 - r.m1}z`).join('');
}

/** A character's page. `s`: points per pixel (`showScale`). */
export function charCard(c: GfChar, s: number, caption: string): CharCard {
  // what is drawn, in pixels: the pixels, the rules, the labels' points, the reference point and the escapement
  const xs = [0, ...(c.dx !== null ? [c.dx] : [])];
  const ys = [0];
  if (c.maxM >= c.minM && c.maxN >= c.minN) xs.push(c.minM, c.maxM + 1), ys.push(c.minN, c.maxN + 1);
  for (const [x1, y1, x2, y2] of c.rules) xs.push(x1, x2), ys.push(y1, y2);
  for (const l of c.labels) xs.push(l.x), ys.push(l.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const fw = (x1 - x0) * s;
  const fh = (y1 - y0) * s;
  // room for the labels' text around the drawing
  const pad = c.labels.length > 0 ? CARD.labelSize * 2.2 : 0;
  const width = Math.max(CARD.minWidth, fw + 2 * (CARD.margin + pad));
  const height = CARD.top + pad + fh + pad + CARD.margin;
  const ox = (width - fw) / 2;
  const oy = CARD.top + pad;
  // pixel (x, y) → page (X, Y)
  const X = (x: number) => ox + (x - x0) * s;
  const Y = (y: number) => oy + (y1 - y) * s;
  const parts: string[] = [];
  parts.push(`<text x="${CARD.margin / 2}" y="${CARD.captionSize + 4}" ${FONT} font-size="${CARD.captionSize}" fill="#8a8a8a">${esc(caption)}</text>`);
  // the box and rules first, the pixels over them, the labels on top
  const rule = (a: number, b: number, c2: number, d: number) => `<line x1="${n3(X(a))}" y1="${n3(Y(b))}" x2="${n3(X(c2))}" y2="${n3(Y(d))}"/>`;
  const rules = c.rules.map(([a, b, c2, d]) => rule(a, b, c2, d));
  if (rules.length === 0) rules.push(rule(x0, 0, x1, 0));
  parts.push(`<g stroke="#7fa7c9" stroke-width="0.6" fill="none">${rules.join('')}</g>`);
  const path = pixelPath(c);
  // grey, as a proof sheet's, so that the labels on them can be read
  if (path) parts.push(`<path transform="matrix(${n3(s)} 0 0 ${n3(-s)} ${n3(X(0))} ${n3(Y(0))})" fill="${PIXELS}" d="${path}"/>`);
  // the reference point
  parts.push(`<circle cx="${n3(X(0))}" cy="${n3(Y(0))}" r="1.4" fill="none" stroke="#7fa7c9" stroke-width="0.6"/>`);
  if (c.labels.length > 0) {
    const g: string[] = [];
    for (const l of c.labels) {
      const px = X(l.x);
      const py = Y(l.y);
      if (l.dot) g.push(`<circle cx="${n3(px)}" cy="${n3(py)}" r="1.3" fill="${LABELS}"/>`);
      const d = 2.5;
      const [tx, ty, anchor] =
        l.place === 1 ? [px, py - d - 1, 'middle']
        : l.place === 2 ? [px - d, py + CARD.labelSize / 3, 'end']
        : l.place === 3 ? [px + d, py + CARD.labelSize / 3, 'start']
        : l.place === 4 ? [px, py + d + CARD.labelSize * 0.8, 'middle']
        : [px + d, py - d, 'start'];
      g.push(`<text x="${n3(tx)}" y="${n3(ty)}" text-anchor="${anchor}">${esc(l.text)}</text>`);
    }
    parts.push(`<g ${FONT} font-size="${CARD.labelSize}" fill="${LABELS}" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke">${g.join('')}</g>`);
  }
  const svg =
    `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="${n3(width)}" height="${n3(height)}" viewBox="0 0 ${n3(width)} ${n3(height)}">` +
    parts.join('') +
    `</svg>`;
  return { svg, box: [0, 0, width, height], figure: [ox, oy, ox + Math.max(fw, 1), oy + Math.max(fh, 1)] };
}

/** Phrases a sample is taken from, the first whose every character the font has. */
const PHRASES = [
  'The quick brown fox jumps over the lazy dog',
  'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG',
  'Hamburgefonstiv',
  'HAMBURGEFONSTIV',
  'hamburgefonstiv',
  'METAFONT',
  '0123456789',
];

/** The sample's text: a phrase the font can set (its spaces word spaces), else its characters in order. */
export function sampleText(font: GfFont): { codes: number[]; phrase: boolean } {
  const have = new Set(font.chars.map((c) => c.code));
  for (const p of PHRASES) {
    const codes = [...p].map((ch) => ch.charCodeAt(0));
    if (codes.every((k) => k === 32 || have.has(k))) return { codes, phrase: true };
  }
  return { codes: [...have].sort((a, b) => a - b), phrase: false };
}

/** The sample page: a line (or a few) of text set in the font, from its pixels. */
export function sampleCard(font: GfFont): CharCard | null {
  if (font.chars.length === 0) return null;
  const byCode = new Map<number, GfChar>();
  for (const c of font.chars) byCode.set(c.code, c);
  const ds = font.designSize;
  const tallest = Math.max(1, ...font.chars.map((c) => c.maxN - c.minN + 1));
  const s = ds >= 1 && ds < 128 ? SAMPLE.size / (ds * font.hppp) : (SAMPLE.size * 0.7) / tallest;
  const advance = (c: GfChar) => (c.dx !== null && c.dx > 0 ? c.dx : Math.max(0, c.maxM + 1));
  const widths = font.chars.map(advance).filter((w) => w > 0);
  const space = widths.length > 0 ? (widths.reduce((a, b) => a + b, 0) / widths.length) * 0.5 : tallest / 3;
  const top = Math.max(1, ...font.chars.map((c) => c.maxN + 1));
  const bottom = Math.min(0, ...font.chars.map((c) => c.minN));
  const lineHeight = (top - bottom) * s * 1.25;
  // lines of placed characters, broken between words: pixel x along the line. A space is a word
  // space, never the font's character 32 (Computer Modern's is the suppress mark).
  const lines: Array<Array<{ c: GfChar; x: number }>> = [[]];
  const text = sampleText(font);
  const words: GfChar[][] = [];
  let word: GfChar[] = [];
  for (const k of text.codes) {
    if (k === 32 && text.phrase) {
      if (word.length > 0) words.push(word);
      word = [];
    } else {
      const c = byCode.get(k);
      if (c) word.push(c);
    }
  }
  if (word.length > 0) words.push(word);
  const spaced = text.phrase;
  let x = 0;
  for (const w of words) {
    const wide = w.reduce((a, c) => a + advance(c), 0);
    if (x > 0 && (x + (spaced ? space : 0) + wide) * s > SAMPLE.width) {
      lines.push([]);
      x = 0;
    } else if (x > 0 && spaced) x += space;
    for (const c of w) {
      // a word wider than a line is broken where it must be
      if (x > 0 && (x + advance(c)) * s > SAMPLE.width) {
        lines.push([]);
        x = 0;
      }
      lines.at(-1)!.push({ c, x });
      x += advance(c);
    }
  }
  const lineWidth = (l: Array<{ c: GfChar; x: number }>) => (l.length > 0 ? Math.max(...l.map((p) => p.x + Math.max(advance(p.c), p.c.maxM + 1))) : 0);
  const fw = Math.max(...lines.map(lineWidth)) * s;
  const width = Math.max(CARD.minWidth, fw + 2 * CARD.margin);
  const fh = lines.length * lineHeight;
  const height = CARD.top + fh + CARD.margin;
  const defs = new Map<number, string>();
  const uses: string[] = [];
  lines.forEach((l, i) => {
    const baseline = CARD.top + i * lineHeight + top * s * 1.1;
    for (const p of l) {
      if (!defs.has(p.c.code)) defs.set(p.c.code, `<path id="g${p.c.code}" d="${pixelPath(p.c)}"/>`);
      uses.push(`<use href="#g${p.c.code}" transform="matrix(${n3(s)} 0 0 ${n3(-s)} ${n3(CARD.margin + p.x * s)} ${n3(baseline)})"/>`);
    }
  });
  const svg =
    `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="${n3(width)}" height="${n3(height)}" viewBox="0 0 ${n3(width)} ${n3(height)}">` +
    `<text x="${CARD.margin / 2}" y="${CARD.captionSize + 4}" ${FONT} font-size="${CARD.captionSize}" fill="#8a8a8a">Sample</text>` +
    `<defs>${[...defs.values()].join('')}</defs><g fill="#1d1d1f">${uses.join('')}</g>` +
    `</svg>`;
  return { svg, box: [0, 0, width, height], figure: [CARD.margin, CARD.top, CARD.margin + Math.max(fw, 1), CARD.top + Math.max(fh, 1)] };
}
