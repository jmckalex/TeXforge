/**
 * Numbers and dates in cell text, for the readers' column kinds and header guess and the writer's
 * `S` columns (docs/25 §4, stages 6 and 9). Simple recognisers of the io code's own: stage 6's
 * number reading (siunitx's forms, uncertainties) may replace them when it is on main.
 */
import type { ColumnKind } from './data.ts';

/**
 * A number as a spreadsheet or a CSV writes one: a sign or accounting's parentheses, a currency
 * sign before or after, digits with thousands separators (`,` `'`, a thin or no-break space),
 * a decimal part, an exponent, a percent sign. The value, or null. A comma alone before exactly
 * three digits (`1,234`) is a thousands separator; before other counts (`1,5`) a decimal comma.
 */
export function readNumber(text: string): number | null {
  let t = text.trim();
  if (t === '' || t.length > 64 || !/\d/.test(t)) return null;
  let negative = false;
  if (t.startsWith('(') && t.endsWith(')')) {
    negative = true;
    t = t.slice(1, -1).trim();
  }
  t = t.replace(/^[$€£¥]\s*|\s*[$€£¥]$/g, '');
  let percent = false;
  if (t.endsWith('%')) {
    percent = true;
    t = t.slice(0, -1).trim();
  }
  t = t.replace(/^[$€£¥]\s*|\s*[$€£¥]$/g, '');
  const m = /^([-+\u2212]?)\s*(\d{1,3}(?:([,'\u00a0\u202f\u2009 ])\d{3})+|\d+)?(?:([.,])(\d+))?(?:[eE]([-+\u2212]?\d+))?$/.exec(t);
  if (!m || (m[2] === undefined && m[5] === undefined)) return null;
  const [, sign, whole = '', group, mark, frac, exp] = m;
  // `1,234` with a group but no decimal part: the comma groups; `1.234,5`-style is not taken
  if (group === ',' && mark === ',') return null;
  if (group === '.' || (group && mark === group)) return null;
  const digits = whole.replace(/[,'\u00a0\u202f\u2009 ]/g, '');
  let v = Number(`${digits || '0'}${frac !== undefined ? `.${frac}` : ''}${exp !== undefined ? `e${exp.replace('\u2212', '-')}` : ''}`);
  if (!Number.isFinite(v)) return null;
  if (sign === '-' || sign === '\u2212') v = -v;
  if (negative) v = -Math.abs(v);
  return percent ? v / 100 : v;
}

/** A number siunitx's `S` column reads as it stands: a sign, digits, one decimal point, an exponent, an uncertainty in parentheses. */
export function isPlainNumber(text: string): boolean {
  return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:\(\d+\))?(?:[eE][-+]?\d+)?$/.test(text.trim());
}

export interface DateValue {
  year: number;
  month: number;
  day: number;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const validDate = (year: number, month: number, day: number): DateValue | null => {
  if (month < 1 || month > 12 || day < 1 || year < 1000 || year > 9999) return null;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= days ? { year, month, day } : null;
};

/**
 * A date as tables write them: ISO (`2024-03-15`, with a time after `T` or a space), `2024/03/15`,
 * day-first or month-first with `/`, `.` or `-` and a four-digit year (`15/03/2024`, `3/15/2024`;
 * the reading that makes a valid date, day first when both do), or with a month's name
 * (`15 Mar 2024`, `March 15, 2024`). The date, or null.
 */
export function readDate(text: string): DateValue | null {
  const t = text.trim();
  if (t.length < 6 || t.length > 40) return null;
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(t);
  if (m) return validDate(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t);
  if (m) return validDate(+m[4]!, +m[3]!, +m[1]!) ?? validDate(+m[4]!, +m[1]!, +m[3]!);
  m = /^(\d{1,2})[ -]([A-Za-z]{3,9})\.?[ -](\d{4})$/.exec(t);
  if (m) {
    const k = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase());
    return k < 0 ? null : validDate(+m[3]!, k + 1, +m[1]!);
  }
  m = /^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/.exec(t);
  if (m) {
    const k = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase());
    return k < 0 ? null : validDate(+m[3]!, k + 1, +m[2]!);
  }
  return null;
}

/** The kind of a column's cells: number when every non-empty one is a number, date when every one is a date. */
export function columnKind(texts: readonly string[]): ColumnKind {
  const filled = texts.map((t) => t.trim()).filter((t) => t !== '');
  if (filled.length === 0) return 'empty';
  if (filled.every((t) => readNumber(t) !== null)) return 'number';
  if (filled.every((t) => readDate(t) !== null)) return 'date';
  return 'text';
}

/** Each column's kind, below the header rows. */
export function columnKinds(rows: readonly string[][], columns: number, header: number): ColumnKind[] {
  return Array.from({ length: columns }, (_, c) => columnKind(rows.slice(header).map((r) => r[c] ?? '')));
}

/**
 * Whether the first row is a header (1) or data (0), by Python's csv.Sniffer's reasoning: a column
 * of numbers or dates whose first cell is neither votes for a header, one whose first cell is a
 * number or date votes against; a column of text whose first cell is much longer or shorter than
 * the rest votes for. A first row with an empty or repeated cell is data. A single row is data.
 */
export function guessHeader(rows: readonly string[][], columns: number): number {
  if (rows.length < 2 || columns === 0) return 0;
  const first = rows[0]!.map((t) => t.trim());
  const filled = first.filter((t) => t !== '');
  if (filled.length === 0) return 0;
  if (new Set(filled).size < filled.length) return 0;
  let votes = 0;
  const sample = rows.slice(1, 201);
  for (let c = 0; c < columns; c++) {
    const head = first[c] ?? '';
    if (head === '') continue;
    const kind = columnKind(sample.map((r) => r[c] ?? ''));
    const headKind = readNumber(head) !== null ? 'number' : readDate(head) !== null ? 'date' : 'text';
    if (kind === 'number' || kind === 'date') votes += headKind === kind ? -1 : 1;
    else if (kind === 'text') {
      if (headKind !== 'text') {
        votes -= 1;
        continue;
      }
      const lengths = sample.map((r) => (r[c] ?? '').trim().length).filter((n) => n > 0);
      if (lengths.length === 0) continue;
      const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
      const spread = Math.max(...lengths) - Math.min(...lengths);
      if (spread <= 2 && Math.abs(head.length - mean) > 2) votes += 1;
    }
  }
  return votes > 0 ? 1 : 0;
}
