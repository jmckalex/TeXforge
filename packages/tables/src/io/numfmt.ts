/**
 * Excel's number formats, for showing a cell's value as the spreadsheet shows it (docs/25 §4,
 * stage 9): the built-in formats (ids 0–49 and the locale's dates), custom `numFmt` codes with
 * their sections (`positive;negative;zero;text`), decimals, thousands, percent, scientific,
 * fractions, literals and escapes, `_x` and `*x`, colours and conditions in brackets, currency
 * (`[$€-407]`), and dates and times in the 1900 system (with its 29 February 1900, which never
 * was) or the 1904 one, rendered from the format's tokens. What cannot be rendered falls back to
 * General, or to ISO 8601 for a date. Nothing is evaluated: a format is only read.
 */

const BUILTIN: Readonly<Record<number, string>> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '"$"#,##0_);\\("$"#,##0\\)',
  6: '"$"#,##0_);[Red]\\("$"#,##0\\)',
  7: '"$"#,##0.00_);\\("$"#,##0.00\\)',
  8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'yyyy-mm-dd',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'yyyy-mm-dd h:mm',
  37: '#,##0 ;(#,##0)',
  38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)',
  42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)',
  44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
  48: '##0.0E+0',
  49: '@',
};

/** Built-in ids whose format depends on the locale and is a date (the East Asian ones): shown as ISO dates. */
const LOCALE_DATES = new Set([27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** The format code of a style's `numFmtId`: the workbook's own, a built-in one, or General. Ids 14 and 22 (the locale's short date) are given as ISO. */
export function formatCode(id: number, custom: ReadonlyMap<number, string>): string {
  const own = custom.get(id);
  if (own !== undefined) return own;
  if (LOCALE_DATES.has(id)) return 'yyyy-mm-dd';
  return BUILTIN[id] ?? 'General';
}

// ---------------------------------------------------------------- dates

export interface DateParts {
  year: number;
  month: number;
  /** 0 for the 1900 system's day 0 ("January 0, 1900"). */
  day: number;
  weekday: number;
  hours: number;
  minutes: number;
  seconds: number;
  /** The fraction of a second, rounded to the digits asked for. */
  fraction: number;
  /** Whole days, for elapsed times. */
  days: number;
}

/** The calendar date and time of a serial number, rounded to whole seconds or to `subsecond` digits; null outside 0 … 9999-12-31. */
export function serialToDate(serial: number, date1904: boolean, subsecond = 0): DateParts | null {
  if (!Number.isFinite(serial) || serial < 0 || serial >= (date1904 ? 2957004 : 2958466)) return null;
  const scale = 10 ** subsecond;
  // the time of day, rounded once, carried into the day
  let days = Math.floor(serial);
  let units = Math.round((serial - days) * 86400 * scale);
  if (units >= 86400 * scale) {
    days += 1;
    units -= 86400 * scale;
  }
  const secs = Math.floor(units / scale);
  const fraction = (units % scale) / scale;
  let year: number;
  let month: number;
  let day: number;
  let weekday: number;
  if (!date1904 && days <= 60) {
    // January 0, 1900 … the 29 February 1900 Lotus 1-2-3 believed in
    year = 1900;
    if (days === 60) [month, day] = [2, 29];
    else if (days > 31) [month, day] = [2, days - 31];
    else [month, day] = [1, days];
    weekday = (days + 6) % 7;
  } else {
    const t = date1904 ? Date.UTC(1904, 0, 1 + days) : Date.UTC(1899, 11, 30 + days);
    const d = new Date(t);
    year = d.getUTCFullYear();
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
    weekday = d.getUTCDay();
  }
  return { year, month, day, weekday, hours: Math.floor(secs / 3600), minutes: Math.floor(secs / 60) % 60, seconds: secs % 60, fraction, days };
}

/** A date's serial number from ISO 8601 text (`t="d"` cells), or null. */
export function isoToSerial(iso: string, date1904: boolean): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?/.exec(iso.trim());
  const t = m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) : NaN;
  if (!m || !Number.isFinite(t)) {
    const time = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(iso.trim());
    return time ? (+time[1]! * 3600 + +time[2]! * 60 + +(time[3] ?? 0)) / 86400 : null;
  }
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  let serial = (t - base) / 86400000;
  if (!date1904 && serial < 61) serial -= 1; // before the day that never was
  return serial >= 0 ? serial : null;
}

const pad = (n: number, w: number): string => String(n).padStart(w, '0');

/** A date in ISO 8601: the date, with the time when there is one; the time alone below one day. */
export function isoOf(p: DateParts, timeOnly = false): string {
  const time = `${pad(p.hours, 2)}:${pad(p.minutes, 2)}${p.seconds ? `:${pad(p.seconds, 2)}` : ''}`;
  if (timeOnly) return time;
  const date = `${pad(p.year, 4)}-${pad(p.month, 2)}-${pad(p.day, 2)}`;
  return p.hours || p.minutes || p.seconds ? `${date} ${time}` : date;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ---------------------------------------------------------------- tokens

type Token =
  | { t: 'lit'; s: string }
  | { t: 'date'; s: string }
  | { t: 'ampm'; s: string }
  | { t: 'elapsed'; unit: 'h' | 'm' | 's'; width: number }
  | { t: 'ph'; s: '0' | '#' | '?' }
  | { t: 'point' }
  | { t: 'comma' }
  | { t: 'pct' }
  | { t: 'exp'; sign: '+' | '-' }
  | { t: 'slash' }
  | { t: 'at' }
  | { t: 'general' };

interface Section {
  tokens: Token[];
  cond: { op: string; value: number } | null;
  /** For a date section, worked out once: which `m` tokens are minutes, and the digits of a second shown. */
  minutes?: boolean[];
  subsecond?: number;
}

/** The format's sections, split at `;` outside quotes, escapes and brackets. */
function splitSections(code: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === '"') {
      const close = code.indexOf('"', i + 1);
      const end = close < 0 ? code.length : close + 1;
      cur += code.slice(i, end);
      i = end - 1;
    } else if (c === '\\' || c === '_' || c === '*') {
      cur += code.slice(i, i + 2);
      i++;
    } else if (c === '[') {
      const close = code.indexOf(']', i + 1);
      const end = close < 0 ? code.length : close + 1;
      cur += code.slice(i, end);
      i = end - 1;
    } else if (c === ';') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function tokenize(sec: string): Section {
  const tokens: Token[] = [];
  let cond: Section['cond'] = null;
  const lit = (s: string): void => {
    const last = tokens[tokens.length - 1];
    if (last?.t === 'lit') last.s += s;
    else tokens.push({ t: 'lit', s });
  };
  for (let i = 0; i < sec.length; i++) {
    const c = sec[i]!;
    const lower = c.toLowerCase();
    if (c === '"') {
      const close = sec.indexOf('"', i + 1);
      const end = close < 0 ? sec.length : close;
      lit(sec.slice(i + 1, end));
      i = end;
    } else if (c === '\\') {
      if (i + 1 < sec.length) lit(sec[i + 1]!);
      i++;
    } else if (c === '_') {
      lit(' ');
      i++;
    } else if (c === '*') i++;
    else if (c === '[') {
      const close = sec.indexOf(']', i + 1);
      const inner = sec.slice(i + 1, close < 0 ? sec.length : close);
      i = close < 0 ? sec.length : close;
      const el = /^(h+|m+|s+)$/i.exec(inner);
      const cm = /^(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)$/.exec(inner);
      if (el) tokens.push({ t: 'elapsed', unit: el[1]![0]!.toLowerCase() as 'h' | 'm' | 's', width: el[1]!.length });
      else if (inner.startsWith('$')) {
        const dash = inner.indexOf('-');
        lit(inner.slice(1, dash < 0 ? inner.length : dash));
      } else if (cm) cond = { op: cm[1]!, value: Number(cm[2]) };
      // colours, locales and anything else in brackets show nothing
    } else if (/^general/i.test(sec.slice(i, i + 7))) {
      tokens.push({ t: 'general' });
      i += 6;
    } else if (/^am\/pm/i.test(sec.slice(i, i + 5))) {
      tokens.push({ t: 'ampm', s: sec.slice(i, i + 5) });
      i += 4;
    } else if (/^a\/p/i.test(sec.slice(i, i + 3))) {
      tokens.push({ t: 'ampm', s: sec.slice(i, i + 3) });
      i += 2;
    } else if ((lower === 'e') && (sec[i + 1] === '+' || sec[i + 1] === '-')) {
      tokens.push({ t: 'exp', sign: sec[i + 1] as '+' | '-' });
      i++;
    } else if ('ymdhse'.includes(lower)) {
      let j = i;
      while (j < sec.length && sec[j]!.toLowerCase() === lower) j++;
      tokens.push({ t: 'date', s: (lower === 'e' ? 'yyyy' : lower.repeat(j - i)) });
      i = j - 1;
    } else if (c === '0' || c === '#' || c === '?') tokens.push({ t: 'ph', s: c });
    else if (c === '.') tokens.push({ t: 'point' });
    else if (c === ',') tokens.push({ t: 'comma' });
    else if (c === '%') tokens.push({ t: 'pct' });
    else if (c === '/') tokens.push({ t: 'slash' });
    else if (c === '@') tokens.push({ t: 'at' });
    else lit(c);
  }
  return { tokens, cond };
}

const isDateSection = (s: Section): boolean => s.tokens.some((t) => t.t === 'date' || t.t === 'ampm' || t.t === 'elapsed');

/** Whether a format code shows a number as a date or a time. */
export function isDateFormat(code: string): boolean {
  if (code.length > MAX_FORMAT_LENGTH) return false;
  const first = splitSections(code)[0] ?? '';
  return isDateSection(tokenize(first));
}

// ---------------------------------------------------------------- rendering

/** A number as General shows it: up to 15 significant digits, without binary noise; Excel's exponent form when large or small. */
export function formatGeneral(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  const r = Number(v.toPrecision(15));
  const a = Math.abs(r);
  if (a >= 1e15 || String(r).includes('e')) {
    const [m, e] = r.toExponential(14).split('e');
    const mant = m!.replace(/\.?0+$/, '');
    const exp = Number(e);
    return `${mant}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  }
  return String(r);
}

/** Which `m` tokens of a date section are minutes (right after an hour, or right before a second), and the digits of a second it shows. */
function dateShape(sec: Section): { minutes: boolean[]; subsecond: number } {
  if (sec.minutes && sec.subsecond !== undefined) return { minutes: sec.minutes, subsecond: sec.subsecond };
  const toks = sec.tokens;
  const isH = (x: Token | undefined): boolean => !!x && ((x.t === 'date' && x.s[0] === 'h') || (x.t === 'elapsed' && x.unit === 'h'));
  const isS = (x: Token | undefined): boolean => !!x && ((x.t === 'date' && x.s[0] === 's') || (x.t === 'elapsed' && x.unit === 's'));
  const timeLike = (x: Token): boolean => x.t === 'date' || x.t === 'elapsed';
  // the nearest date token before and after each token, in two passes
  const prev: Array<Token | undefined> = [];
  let last: Token | undefined;
  for (const t of toks) {
    prev.push(last);
    if (timeLike(t)) last = t;
  }
  const next: Array<Token | undefined> = new Array(toks.length);
  last = undefined;
  for (let k = toks.length - 1; k >= 0; k--) {
    next[k] = last;
    if (timeLike(toks[k]!)) last = toks[k];
  }
  const minutes = toks.map((t, k) => t.t === 'date' && t.s[0] === 'm' && t.s.length <= 2 && (isH(prev[k]) || isS(next[k])));
  let subsecond = 0;
  for (let k = 1; k < toks.length; k++) {
    if (toks[k]!.t !== 'point') continue;
    let n = 0;
    while (toks[k + 1 + n]?.t === 'ph') n++;
    subsecond = Math.max(subsecond, Math.min(3, n));
  }
  sec.minutes = minutes;
  sec.subsecond = subsecond;
  return { minutes, subsecond };
}

function renderDate(sec: Section, v: number, date1904: boolean): string | null {
  const toks = sec.tokens;
  const { minutes, subsecond } = dateShape(sec);
  const p = serialToDate(v, date1904, subsecond);
  if (!p) return null;
  const ampm = toks.some((t) => t.t === 'ampm');
  const totalSeconds = p.days * 86400 + p.hours * 3600 + p.minutes * 60 + p.seconds;
  let out = '';
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!;
    switch (t.t) {
      case 'lit':
        out += t.s;
        break;
      case 'date': {
        const s = t.s;
        const n = s.length;
        if (s[0] === 'y') out += n <= 2 ? pad(p.year % 100, 2) : pad(p.year, 4);
        else if (s[0] === 'm' && minutes[k]) out += n === 1 ? String(p.minutes) : pad(p.minutes, 2);
        else if (s[0] === 'm') out += n === 1 ? String(p.month) : n === 2 ? pad(p.month, 2) : n === 3 ? MONTHS[p.month - 1]!.slice(0, 3) : n === 5 ? MONTHS[p.month - 1]![0]! : MONTHS[p.month - 1]!;
        else if (s[0] === 'd') out += n === 1 ? String(p.day) : n === 2 ? pad(p.day, 2) : n === 3 ? DAYS[p.weekday]!.slice(0, 3) : DAYS[p.weekday]!;
        else if (s[0] === 'h') {
          const h = ampm ? p.hours % 12 || 12 : p.hours;
          out += n === 1 ? String(h) : pad(h, 2);
        } else if (s[0] === 's') out += n === 1 ? String(p.seconds) : pad(p.seconds, 2);
        break;
      }
      case 'ampm': {
        const pm = p.hours >= 12;
        const s = t.s;
        if (s.length === 3) out += pm ? (s[2] === 'p' ? 'p' : 'P') : s[0] === 'a' ? 'a' : 'A';
        else out += s[0] === 'a' ? (pm ? 'pm' : 'am') : pm ? 'PM' : 'AM';
        break;
      }
      case 'elapsed': {
        const v2 = t.unit === 'h' ? Math.floor(totalSeconds / 3600) : t.unit === 'm' ? Math.floor(totalSeconds / 60) : totalSeconds;
        out += pad(v2, t.width);
        break;
      }
      case 'point': {
        let n = 0;
        while (toks[k + 1 + n]?.t === 'ph') n++;
        if (n > 0) {
          out += `.${String(Math.round(p.fraction * 10 ** Math.min(3, n))).padStart(Math.min(3, n), '0')}`;
          k += n;
        } else out += '.';
        break;
      }
      case 'ph':
        out += t.s === '0' ? '0' : '';
        break;
      case 'comma':
        out += ',';
        break;
      case 'slash':
        out += '/';
        break;
      case 'pct':
        out += '%';
        break;
      default:
        break;
    }
  }
  return out;
}

const groupDigits = (s: string): string => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** A number's digits in a section without date tokens. The value is not negative here. */
function renderNumber(sec: Section, a: number): string | null {
  const toks = sec.tokens;
  if (toks.some((t) => t.t === 'general')) return toks.map((t) => (t.t === 'lit' ? t.s : t.t === 'general' ? formatGeneral(a) : '')).join('');
  const phs = toks.filter((t) => t.t === 'ph').length;
  // no digits: the literals alone (a number in a text format shows as General)
  if (phs === 0) return toks.map((t) => (t.t === 'lit' ? t.s : t.t === 'at' ? formatGeneral(a) : t.t === 'pct' ? '%' : t.t === 'comma' ? ',' : t.t === 'point' ? '.' : '')).join('');
  let v = a * 100 ** toks.filter((t) => t.t === 'pct').length;
  const slash = toks.findIndex((t) => t.t === 'slash');
  if (slash >= 0) return renderFraction(toks, slash, v);
  const expAt = toks.findIndex((t) => t.t === 'exp');
  const pointAt = toks.findIndex((t) => t.t === 'point');
  const intEnd = pointAt >= 0 ? pointAt : expAt >= 0 ? expAt : toks.length;
  const intPh: number[] = [];
  for (let k = 0; k < intEnd; k++) if (toks[k]!.t === 'ph') intPh.push(k);
  const decPh: number[] = [];
  for (let k = intEnd; k < (expAt >= 0 ? expAt : toks.length); k++) if (toks[k]!.t === 'ph') decPh.push(k);
  // commas: between integer placeholders they group; right after the last they scale by 1000
  let grouping = false;
  let scale = 0;
  const lastInt = intPh[intPh.length - 1] ?? -1;
  const firstInt = intPh[0] ?? -1;
  for (let k = 0; k < intEnd; k++) {
    if (toks[k]!.t !== 'comma') continue;
    if (k > firstInt && k < lastInt) grouping = true;
    else if (k > lastInt && lastInt >= 0) scale++;
  }
  v /= 1000 ** scale;
  let exponent = '';
  if (expAt >= 0) {
    const expPh = toks.slice(expAt + 1).filter((t) => t.t === 'ph').length;
    const ints = Math.max(1, intPh.length);
    let e = v === 0 ? 0 : Math.floor(Math.log10(v));
    if (ints > 1 && toks.slice(0, intEnd).some((t) => t.t === 'ph' && t.s === '#')) e = Math.floor(e / ints) * ints;
    let m = v / 10 ** e;
    if (Number(m.toFixed(decPh.length)) >= 10 ** (ints > 1 ? ints : 1)) {
      e += ints > 1 ? ints : 1;
      m = v / 10 ** e;
    }
    v = m;
    const sign = (toks[expAt] as { sign: '+' | '-' }).sign;
    exponent = `E${e < 0 ? '-' : sign === '+' ? '+' : ''}${String(Math.abs(e)).padStart(Math.max(1, expPh), '0')}`;
  }
  if (v >= 1e21) return null;
  const fixed = v.toFixed(Math.min(decPh.length, 100));
  const [intDigits0, frac0 = ''] = fixed.split('.');
  let intDigits = intDigits0 === '0' ? '' : intDigits0!;
  // decimals: trailing zeros go for #, become spaces for ?
  const fracChars = frac0.split('');
  for (let k = decPh.length - 1; k >= 0; k--) {
    const ph = (toks[decPh[k]!] as { s: string }).s;
    if (fracChars[k] !== '0' || ph === '0') break;
    fracChars[k] = ph === '?' ? ' ' : '';
  }
  let out = '';
  if (grouping) {
    const zeros = intPh.filter((k) => (toks[k] as { s: string }).s === '0').length;
    intDigits = groupDigits(intDigits.padStart(zeros, '0'));
  }
  // integer digits right to left over the placeholders; the first takes what is left
  const intOut = new Map<number, string>();
  if (grouping) intOut.set(firstInt, intDigits);
  else {
    let rest = intDigits;
    for (let q = intPh.length - 1; q >= 0; q--) {
      const k = intPh[q]!;
      const ph = (toks[k] as { s: string }).s;
      if (q === 0) intOut.set(k, rest !== '' ? rest : ph === '0' ? '0' : ph === '?' ? ' ' : '');
      else if (rest !== '') {
        intOut.set(k, rest.slice(-1));
        rest = rest.slice(0, -1);
      } else intOut.set(k, ph === '0' ? '0' : ph === '?' ? ' ' : '');
    }
  }
  let d = 0;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!;
    if (k === expAt) {
      out += exponent;
      continue;
    }
    if (expAt >= 0 && k > expAt && t.t === 'ph') continue;
    switch (t.t) {
      case 'lit':
        out += t.s;
        break;
      case 'ph':
        if (k < intEnd) out += intOut.get(k) ?? '';
        else out += fracChars[d++] ?? '';
        break;
      case 'point':
        out += '.';
        break;
      case 'pct':
        out += '%';
        break;
      case 'at':
        break;
      default:
        break;
    }
  }
  return out;
}

/** The fraction nearest x (0 ≤ x < 1) with a denominator up to maxDen, by continued fractions. */
function bestFraction(x: number, maxDen: number): [number, number] {
  let [h0, h1, k0, k1] = [0, 1, 1, 0];
  let v = x;
  for (let i = 0; i < 64; i++) {
    const a = Math.floor(v);
    const h2 = a * h1 + h0;
    const k2 = a * k1 + k0;
    if (k2 > maxDen) {
      // the best semiconvergent, or the last convergent
      const t = Math.floor((maxDen - k0) / k1);
      const hs = t * h1 + h0;
      const ks = t * k1 + k0;
      return Math.abs(x - hs / ks) < Math.abs(x - h1 / k1) ? [hs, ks] : [h1, k1];
    }
    [h0, h1, k0, k1] = [h1, h2, k1, k2];
    const f = v - a;
    if (f < 1e-12) break;
    v = 1 / f;
  }
  return [h1, k1];
}

function renderFraction(toks: Token[], slash: number, v: number): string {
  // numerator: the placeholders just before the slash; integer: placeholders before those
  let k = slash - 1;
  while (k >= 0 && toks[k]!.t !== 'ph') k--;
  while (k >= 0 && toks[k]!.t === 'ph') k--;
  const numStart = k + 1;
  const hasInt = toks.slice(0, numStart).some((t) => t.t === 'ph');
  const after = toks.slice(slash + 1);
  const denPh = after.filter((t) => t.t === 'ph').length;
  const fixedDen = after.length > 0 && after[0]!.t === 'lit' ? Number(/^\d+/.exec((after[0] as { s: string }).s)?.[0] ?? NaN) : NaN;
  let whole = hasInt ? Math.floor(v) : 0;
  const frac = v - whole;
  let num: number;
  let den: number;
  if (Number.isFinite(fixedDen) && fixedDen > 0) {
    den = fixedDen;
    num = Math.round(frac * den);
  } else {
    [num, den] = bestFraction(frac, Math.min(9999, 10 ** Math.max(1, denPh) - 1));
  }
  if (num === den && hasInt) {
    whole += 1;
    num = 0;
  }
  const firstPh = toks.findIndex((x) => x.t === 'ph');
  const prefix = toks.slice(0, Math.max(0, firstPh)).map((t) => (t.t === 'lit' ? t.s : '')).join('');
  if (num === 0 && hasInt) return `${prefix}${whole}`;
  return `${prefix}${hasInt && whole > 0 ? `${whole} ` : ''}${num}/${den}`;
}

function conditionHolds(c: { op: string; value: number }, v: number): boolean {
  switch (c.op) {
    case '<':
      return v < c.value;
    case '<=':
      return v <= c.value;
    case '>':
      return v > c.value;
    case '>=':
      return v >= c.value;
    case '=':
      return v === c.value;
    default:
      return v !== c.value;
  }
}

const sectionCache = new Map<string, Section[]>();

/** A code's sections, read once per code (a sheet repeats a few codes over many cells). */
function sectionsOf(code: string): Section[] {
  let secs = sectionCache.get(code);
  if (!secs) {
    secs = splitSections(code).slice(0, 4).map(tokenize);
    if (sectionCache.size >= 256) sectionCache.clear();
    sectionCache.set(code, secs);
  }
  return secs;
}

/** Excel allows 255 characters in a format code; a longer one is shown as General. */
export const MAX_FORMAT_LENGTH = 1024;

/** A number as a format code shows it (dates and times included). */
export function formatNumber(v: number, code: string, date1904 = false): string {
  if (!Number.isFinite(v) || code.length > MAX_FORMAT_LENGTH) return formatGeneral(v);
  try {
    const secs = sectionsOf(code);
    let sec: Section;
    let a = v;
    let minus = false;
    if (secs.some((s) => s.cond)) {
      // conditions: the first section whose condition holds, else the next without one
      const hit = secs.slice(0, 2).find((s) => s.cond && conditionHolds(s.cond, v)) ?? secs.find((s) => !s.cond) ?? secs[0]!;
      sec = hit;
      minus = v < 0 && secs.indexOf(hit) === 0;
      a = Math.abs(v);
    } else if (secs.length === 1 || (secs.length >= 2 && v > 0) || (secs.length === 2 && v === 0)) {
      sec = secs[0]!;
      minus = v < 0;
      a = Math.abs(v);
    } else if (v < 0) {
      sec = secs[1]!;
      a = -v;
    } else sec = secs[2] ?? secs[0]!;
    if (isDateSection(sec)) {
      const d = renderDate(sec, v, date1904);
      return d === null ? formatGeneral(v) : d.trim();
    }
    const r = renderNumber(sec, a);
    if (r === null) return formatGeneral(v);
    const shown = r.trim();
    return minus && /[1-9]/.test(shown) ? `-${shown}` : shown;
  } catch {
    return formatGeneral(v);
  }
}

/** Text as a format's text section shows it (`@` stands for the text). */
export function formatText(s: string, code: string): string {
  if (code.length > MAX_FORMAT_LENGTH) return s;
  const raw = splitSections(code);
  const sec = raw.length >= 4 ? tokenize(raw[3]!) : raw.length === 1 ? tokenize(raw[0]!) : null;
  if (!sec || !sec.tokens.some((t) => t.t === 'at')) return s;
  return sec.tokens.map((t) => (t.t === 'lit' ? t.s : t.t === 'at' ? s : '')).join('').trim();
}

/** A date serial as ISO 8601 (the fallback for a date format that cannot be rendered), or General. */
export function isoDate(v: number, date1904: boolean): string {
  const p = serialToDate(v, date1904);
  return p ? isoOf(p, v < 1) : formatGeneral(v);
}
