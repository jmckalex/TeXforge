/**
 * Lengths in the paper's units (docs/25 stage 7): read from TeX (`3cm`, `.3\linewidth`, `2em`),
 * written back in a unit the author would use, and a unit recommended from what the paper already
 * writes. Everything is in TeX points (72.27 to the inch); `\linewidth` and `em` come from the paper
 * (`metricsOf` reads the class's size, or the window passes what it measured).
 */

export type Unit = 'cm' | 'mm' | 'in' | 'pt' | 'em' | 'linewidth' | 'textwidth';

/** The paper's lengths a width is written against, in points. */
export interface PaperMetrics {
  linewidth: number;
  textwidth: number;
  /** The text font's em (its quad). */
  em: number;
  ex: number;
}

/** TeX's units in points. */
const PER: Readonly<Record<string, number>> = { pt: 1, in: 72.27, cm: 72.27 / 2.54, mm: 72.27 / 25.4, bp: 72.27 / 72, pc: 12, dd: 1238 / 1157, cc: (12 * 1238) / 1157, sp: 1 / 65536, px: 72.27 / 72 };

/** article's text widths and em by class size (size10.clo, size11.clo, size12.clo with Computer Modern). */
const SIZES: Readonly<Record<string, { textwidth: number; em: number; ex: number }>> = {
  '10pt': { textwidth: 345, em: 10, ex: 4.30554 },
  '11pt': { textwidth: 360, em: 10.95, ex: 4.71457 },
  '12pt': { textwidth: 390, em: 11.74988, ex: 5.16667 },
};

/** The paper's metrics from its `\documentclass` options (10pt, 11pt, 12pt; twocolumn halves the line), article's defaults otherwise. */
export function metricsOf(doc: string): PaperMetrics {
  const opts = /\\documentclass\s*\[([^\]]*)\]/.exec(doc)?.[1] ?? '';
  const size = /\b1[012]pt\b/.exec(opts)?.[0] ?? '10pt';
  const m = SIZES[size]!;
  const two = /\btwocolumn\b/.test(opts);
  // twocolumn: article's \textwidth is about the paper's less 2in (letter paper: 469pt); a column is (textwidth − \columnsep)/2.
  // The window passes the measured \linewidth when it has it.
  const textwidth = two ? 469 : m.textwidth;
  return { linewidth: two ? (textwidth - 10) / 2 : textwidth, textwidth, em: m.em, ex: m.ex };
}

export const DEFAULT_METRICS: PaperMetrics = { linewidth: 345, textwidth: 345, em: 10, ex: 4.30554 };

/** A TeX length read into points (`3cm`, `3.5 cm`, `.3\linewidth`, `\linewidth`, `2em`, `-1ex`); null when it is not one (a `\dimexpr`, a macro). */
export function parseLength(text: string, m: PaperMetrics = DEFAULT_METRICS): number | null {
  const t = text.trim();
  const re = /^([+-]?(?:\d+\.?\d*|\.\d+)?)\s*(?:(pt|in|cm|mm|bp|pc|dd|cc|sp|px|em|ex)|\\(linewidth|textwidth|columnwidth|hsize|textheight))$/;
  const x = re.exec(t);
  if (!x) return null;
  const f = x[1] === '' || x[1] === '+' ? 1 : x[1] === '-' ? -1 : Number(x[1]);
  if (!Number.isFinite(f)) return null;
  if (x[2]) {
    if (x[1] === '' || x[1] === '+' || x[1] === '-') return null; // `cm` alone is no length
    if (x[2] === 'em') return f * m.em;
    if (x[2] === 'ex') return f * m.ex;
    return f * PER[x[2]]!;
  }
  const word = x[3]!;
  return f * (word === 'textwidth' ? m.textwidth : word === 'textheight' ? NaN : m.linewidth);
}

/** The unit a written length uses (`cm`, `linewidth` for `.3\linewidth` or `\columnwidth`…), or null. */
export function unitOf(text: string): Unit | null {
  const t = text.trim();
  const w = /\\(linewidth|textwidth|columnwidth|hsize)$/.exec(t);
  if (w) return w[1] === 'textwidth' ? 'textwidth' : 'linewidth';
  const u = /(cm|mm|in|pt|em)$/.exec(t);
  return u ? (u[1] as Unit) : null;
}

/** A number written short: at most `places` decimals, trailing zeros and a leading `0` of a fraction kept as TeX authors write them (`0.25`). */
function num(x: number, places: number): string {
  const r = Number(x.toFixed(places));
  return String(Object.is(r, -0) ? 0 : r);
}

/** Points written in a unit (`3.25cm`, `0.3\linewidth`, `12em`), rounded to that unit's usual step. */
export function formatLength(pt: number, unit: Unit, m: PaperMetrics = DEFAULT_METRICS): string {
  switch (unit) {
    case 'cm':
      return `${num(pt / PER.cm!, 2)}cm`;
    case 'mm':
      return `${num(pt / PER.mm!, 1)}mm`;
    case 'in':
      return `${num(pt / PER.in!, 2)}in`;
    case 'pt':
      return `${num(pt, 1)}pt`;
    case 'em':
      return `${num(pt / m.em, 1)}em`;
    case 'linewidth':
      return `${num(pt / m.linewidth, 2)}\\linewidth`;
    case 'textwidth':
      return `${num(pt / m.textwidth, 2)}\\textwidth`;
  }
}

/** What `formatLength` writes, read back: the width TeX will be asked for. */
export const writtenWidth = (pt: number, unit: Unit, m: PaperMetrics = DEFAULT_METRICS): number => parseLength(formatLength(pt, unit, m), m)!;

/**
 * The unit to write widths in: the one the table's own spec uses, else the one the paper's tables
 * use most, else `\linewidth` fractions in a table set to the line (tabularx, tabular*, tabulary,
 * xltabular), else centimetres. With why.
 */
export function recommendUnit(doc: string, table?: { spec: string; env: string }): { unit: Unit; why: string } {
  const count = (s: string): Map<Unit, number> => {
    const n = new Map<Unit, number>();
    const re = /(?:[pmbXQ]|wd=)\{?\s*([+-]?(?:\d+\.?\d*|\.\d+)?\s*(?:cm|mm|in|pt|em|\\linewidth|\\textwidth|\\columnwidth))\s*\}?/g;
    for (let x = re.exec(s); x; x = re.exec(s)) {
      const u = unitOf(x[1]!);
      if (u) n.set(u, (n.get(u) ?? 0) + 1);
    }
    return n;
  };
  const best = (n: Map<Unit, number>): Unit | null => {
    let b: Unit | null = null;
    let k = 0;
    for (const [u, c] of n) if (c > k) [b, k] = [u, c];
    return b;
  };
  const words = (u: Unit): string => (u === 'linewidth' ? 'fractions of \\linewidth' : u === 'textwidth' ? 'fractions of \\textwidth' : u);
  const own = table ? best(count(table.spec)) : null;
  if (own) return { unit: own, why: `the table's own widths are written in ${words(own)}` };
  const papers = best(count(doc));
  if (papers) return { unit: papers, why: `the paper's tables write their widths in ${words(papers)}` };
  if (table && /^(?:tabularx|tabular\*|tabulary|xltabular)$/.test(table.env)) return { unit: 'linewidth', why: 'the table is set to the line: fractions of \\linewidth keep its columns in proportion when the line changes' };
  return { unit: 'cm', why: 'centimetres: nothing in the paper says otherwise' };
}

/** Points from scaled points (SyncTeX's unit). */
export const ptOf = (sp: number): number => sp / 65536;
