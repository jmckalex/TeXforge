/**
 * Insert → Plot…'s pictures (docs/26 §6): the gallery's axes, and data pasted from a spreadsheet
 * made into plots (packages/tables `readDelimited` reads them). Pure: no DOM.
 *
 * - Pasted rows up to `INLINE_ROWS` go inline, one `\addplot table` per numeric column after the
 *   first (the first column is x), each table holding its two columns, so that each plot's data
 *   table panel edits them; more rows go into a CSV file beside the paper, `data/<name>.csv`, read
 *   by `table[x=…, y=…, col sep=comma]`.
 * - Column names become plain names pgfplots reads (letters and digits); the labels keep the
 *   pasted words, with TeX's special characters escaped.
 */

import { readDelimited, writeDelimited } from '@texforge/tables';

/** The gallery's kinds. */
export type PlotKind = 'line' | 'scatter' | 'bar' | 'function' | 'loglog' | 'groupplot';

export const PLOT_KINDS: ReadonlyArray<{ kind: PlotKind; label: string; title: string }> = [
  { kind: 'line', label: 'Line', title: 'Points joined by lines' },
  { kind: 'scatter', label: 'Scatter', title: 'Points only (only marks)' },
  { kind: 'bar', label: 'Bars', title: 'Vertical bars (ybar)' },
  { kind: 'function', label: 'Function', title: 'An expression in x over a domain' },
  { kind: 'loglog', label: 'Log–log', title: 'Both axes logarithmic (loglogaxis)' },
  { kind: 'groupplot', label: 'Group', title: 'Two axes side by side (groupplot; the groupplots library)' },
];

/** Rows that go inline; more go into a CSV file (docs/26 §9, decision 3). */
export const INLINE_ROWS = 200;

/** Pasted data, read. */
export interface PastedData {
  /** Plain column names (unique; letters and digits). */
  names: string[];
  /** The pasted header's words (or the plain names when there was no header). */
  words: string[];
  /** The rows below the header: cells as pgfplots reads them (numbers; `nan` for a cell that is not). */
  rows: string[][];
  /** The first column's values when they are not numbers (symbolic x), else null. */
  symbolic: string[] | null;
  /** Columns after the first that hold numbers: the plots. */
  ys: number[];
}

/** Text pasted from a spreadsheet, read: null with a reason when it holds no plot. */
export function readPasted(text: string): { ok: true; data: PastedData } | { ok: false; why: string } {
  if (text.trim() === '') return { ok: false, why: 'Nothing pasted.' };
  const r = readDelimited(text.replace(/\r\n?/g, '\n').trim(), { limits: { maxRows: 100_000, maxColumns: 64 } });
  if (!r.ok) return { ok: false, why: `The data could not be read: ${r.why}.` };
  const t = r.value;
  if (t.columns < 2) return { ok: false, why: 'One column: a plot needs x and y (paste two columns or more).' };
  const head = t.header > 0 ? t.rows[t.header - 1]! : null;
  const body = t.rows.slice(t.header).filter((row) => row.some((c) => c.trim() !== ''));
  if (body.length === 0) return { ok: false, why: 'A header and no rows.' };
  const words = Array.from({ length: t.columns }, (_, i) => head?.[i]?.trim() || (i === 0 ? 'x' : t.columns === 2 ? 'y' : `y${i}`));
  const names = plainNames(words);
  const num = (c: string): string | null => {
    const v = Number(c.trim().replace(/^\+/, ''));
    return c.trim() !== '' && Number.isFinite(v) ? String(v) : null;
  };
  const xsNumeric = body.every((row) => num(row[0] ?? '') !== null);
  const ys: number[] = [];
  for (let i = 1; i < t.columns; i++) if (body.some((row) => num(row[i] ?? '') !== null)) ys.push(i);
  if (ys.length === 0) return { ok: false, why: 'No column after the first holds numbers.' };
  const symbolic = xsNumeric ? null : body.map((row, k) => symbol(row[0] ?? '') || `r${k + 1}`);
  const rows = body.map((row, k) => Array.from({ length: t.columns }, (_, i) => (i === 0 && symbolic ? symbolic[k]! : (num(row[i] ?? '') ?? 'nan'))));
  return { ok: true, data: { names, words, rows, symbolic, ys } };
}

/** Column names pgfplots reads in a table's header: letters and digits, unique, never empty. */
function plainNames(words: readonly string[]): string[] {
  const out: string[] = [];
  words.forEach((w, i) => {
    let n = w.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '');
    if (!/^[A-Za-z]/.test(n)) n = `c${n || i + 1}`;
    let m = n;
    for (let k = 2; out.includes(m); k++) m = `${n}${k}`;
    out.push(m);
  });
  return out;
}

/** A symbolic x value as a coordinate name: letters, digits, `-` and `.` (blanks to `-`). */
const symbol = (s: string): string =>
  s
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9.-]/g, '')
    .slice(0, 40);

/** Words as TeX typesets them: its special characters escaped. */
export function texWords(s: string): string {
  return s.replace(/[\\{}$&#^_%~]/g, (c) => (c === '\\' ? '\\textbackslash{}' : c === '~' ? '\\textasciitilde{}' : c === '^' ? '\\textasciicircum{}' : `\\${c}`));
}

const SAMPLE = '(0,1) (1,3) (2,2) (3,4)';

/** The picture for a kind of the gallery and, when given, pasted data (`file`: the CSV's path when the rows go there). */
export function plotPicture(kind: PlotKind, data: PastedData | null, file: string | null = null): string {
  const env = kind === 'loglog' ? 'loglogaxis' : kind === 'groupplot' ? 'groupplot' : 'axis';
  const opts: string[] = [];
  if (kind === 'groupplot') opts.push('group style={group size=2 by 1, horizontal sep=1.5cm}', 'width=5.5cm', 'height=4.5cm');
  if (kind === 'bar') opts.push('ybar', 'ymin=0');
  if (data?.symbolic) opts.push(`symbolic x coords={${data.symbolic.filter((v, i, a) => a.indexOf(v) === i).join(',')}}`, 'xtick=data');
  const xlabel = data ? texWords(data.words[0]!) : '$x$';
  const ylabel = data ? (data.ys.length === 1 ? texWords(data.words[data.ys[0]!]!) : '') : '$y$';
  if (kind !== 'groupplot') {
    opts.push(`xlabel={${xlabel}}`);
    if (ylabel) opts.push(`ylabel={${ylabel}}`);
  }
  if (data && data.ys.length > 1) opts.push('legend pos=north west');
  const style = kind === 'scatter' ? 'only marks' : kind === 'function' ? 'domain=-2:2, samples=50' : null;
  const plus = (extra: string[] = []): string => {
    const o = [...(style && kind !== 'function' ? [style] : []), ...extra];
    return o.length ? `\\addplot+[${o.join(', ')}]` : '\\addplot';
  };
  const body: string[] = [];
  const next = kind === 'groupplot' ? ['  \\nextgroupplot'] : [];
  if (!data) {
    if (kind === 'function') body.push(`  \\addplot+[${style}] {x^2};`);
    else if (kind === 'loglog') body.push(`  ${plus()} coordinates {(1,2) (10,30) (100,700) (1000,9000)};`);
    else if (kind === 'groupplot') body.push(...next, `  \\addplot coordinates {${SAMPLE}};`, ...next, '  \\addplot+[domain=0:3] {x^2};');
    else body.push(`  ${plus()} coordinates {${SAMPLE}};`);
  } else {
    const plots = data.ys.map((y) => plotOf(data, y, file, kind === 'function' ? '\\addplot' : plus()));
    if (kind === 'groupplot') {
      // the first column against each of the next two (or the one), a panel each
      const first = plots[0]!;
      body.push(...next, first.statement);
      body.push(...next, (plots[1] ?? first).statement);
    } else
      for (const p of plots) {
        body.push(p.statement);
        if (data.ys.length > 1) body.push(`  \\addlegendentry{${texWords(data.words[p.y]!)}}`);
      }
  }
  return `\\begin{tikzpicture}\n\\begin{${env}}[${opts.join(', ')}]\n${body.join('\n')}\n\\end{${env}}\n\\end{tikzpicture}`;
}

function plotOf(data: PastedData, y: number, file: string | null, cmd: string): { y: number; statement: string } {
  const x = data.names[0]!;
  const yn = data.names[y]!;
  if (file) return { y, statement: `  ${cmd} table[x=${x}, y=${yn}, col sep=comma] {${file}};` };
  const cells = data.rows.map((r) => [r[0]!, r[y]!]);
  const w = Math.max(x.length, ...cells.map((c) => c[0]!.length));
  const lines = [[x, yn], ...cells].map(([a, b]) => `    ${a!.padEnd(w)} ${b}`);
  return { y, statement: `  ${cmd} table {\n${lines.join('\n')}\n  };` };
}

/** The CSV file's text for pasted data: the plain names, then the rows. */
export function dataCsv(data: PastedData): string {
  return writeDelimited([data.names, ...data.rows], { separator: ',' });
}
