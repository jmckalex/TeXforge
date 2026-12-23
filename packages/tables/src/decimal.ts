/**
 * Exact decimal arithmetic on digit strings (docs/25 §4, stage 6): what rounding, sums, means and
 * medians of table cells need, with no binary floating point anywhere, so that 0.125 rounds to
 * 0.13 and 1.005 to 1.01, as written. A value is a sign, a string of digits and how many of them
 * stand after the decimal point; trailing zeros are kept (1.50 has two decimals), since a table's
 * precision is what its author wrote.
 *
 * Every operation works digit by digit on strings, as one does by hand; the tests compare each
 * with a reference on BigInt over random values (test/decimal.test.ts).
 */

export interface Dec {
  neg: boolean;
  /** The digits without leading zeros ("0" for zero). */
  digits: string;
  /** How many of the digits stand after the decimal point; it may exceed their count (0.005 is "5" with 3). */
  scale: number;
}

export type Half = 'up' | 'even';

const ZERO = (scale = 0): Dec => ({ neg: false, digits: '0', scale });

const stripLeading = (d: string): string => {
  let k = 0;
  while (k < d.length - 1 && d[k] === '0') k++;
  return d.slice(k);
};

/** A value made of its parts (a zero is never negative). */
export function makeDec(neg: boolean, digits: string, scale: number): Dec {
  const ds = stripLeading(digits === '' ? '0' : digits);
  return { neg: neg && ds !== '0', digits: ds, scale };
}

export const isZero = (d: Dec): boolean => d.digits === '0';

/** Read a plain decimal: an optional sign, digits with at most one point (`.5`, `5.` too), an optional exponent `e±n`. Null when it is not one. */
export function parseDec(text: string): Dec | null {
  const m = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(text.trim());
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) return null;
  const d = makeDec(m[1] === '-', (m[2] ?? '') + (m[3] ?? ''), (m[3] ?? '').length);
  return m[4] ? shift(d, Number(m[4])) : d;
}

/** The value written plainly: `-12.340`, `0.005`, `1200`. */
export function formatDec(d: Dec): string {
  const s = d.scale;
  let int: string;
  let frac: string;
  if (s <= 0) {
    int = d.digits === '0' ? '0' : d.digits + '0'.repeat(-s);
    frac = '';
  } else {
    const padded = d.digits.padStart(s + 1, '0');
    int = padded.slice(0, padded.length - s);
    frac = padded.slice(padded.length - s);
  }
  return `${d.neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

/** The integer digits and the decimals of |d| as strings (`12.340` → "12", "340"). */
export function partsOf(d: Dec): { integer: string; decimals: string } {
  const t = formatDec({ ...d, neg: false });
  const k = t.indexOf('.');
  return k < 0 ? { integer: t, decimals: '' } : { integer: t.slice(0, k), decimals: t.slice(k + 1) };
}

/** d × 10^k, exactly: only the scale moves, and it may go below zero (1.2 × 10^5 is "12" with scale −4). */
export function shift(d: Dec, k: number): Dec {
  return makeDec(d.neg, d.digits, d.scale - k);
}

/** The same value with at least `scale` decimals (zeros appended). */
export function withScale(d: Dec, scale: number): Dec {
  if (scale <= d.scale) return d;
  return makeDec(d.neg, d.digits + '0'.repeat(scale - d.scale), scale);
}

/** Both magnitudes as digit strings of equal length over a common scale. */
function aligned(a: Dec, b: Dec): { x: string; y: string; scale: number } {
  const scale = Math.max(a.scale, b.scale, 0);
  const x = a.digits + '0'.repeat(scale - a.scale);
  const y = b.digits + '0'.repeat(scale - b.scale);
  const n = Math.max(x.length, y.length);
  return { x: x.padStart(n, '0'), y: y.padStart(n, '0'), scale };
}

/** Compare |a| and |b|: −1, 0 or 1. */
export function compareAbs(a: Dec, b: Dec): number {
  const { x, y } = aligned(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Compare a and b by value: −1, 0 or 1. */
export function compareDec(a: Dec, b: Dec): number {
  if (a.neg !== b.neg) return a.neg ? -1 : 1;
  const c = compareAbs(a, b);
  return a.neg && c !== 0 ? -c : c;
}

function addDigits(x: string, y: string): string {
  let out = '';
  let carry = 0;
  for (let i = x.length - 1; i >= 0; i--) {
    const s = x.charCodeAt(i) - 48 + (y.charCodeAt(i) - 48) + carry;
    out = String(s % 10) + out;
    carry = s >= 10 ? 1 : 0;
  }
  return carry ? `1${out}` : out;
}

/** x − y for digit strings of equal length with x ≥ y. */
function subDigits(x: string, y: string): string {
  let out = '';
  let borrow = 0;
  for (let i = x.length - 1; i >= 0; i--) {
    let s = x.charCodeAt(i) - 48 - (y.charCodeAt(i) - 48) - borrow;
    borrow = s < 0 ? 1 : 0;
    if (s < 0) s += 10;
    out = String(s) + out;
  }
  return out;
}

export function negate(d: Dec): Dec {
  return makeDec(!d.neg, d.digits, d.scale);
}

export function absDec(d: Dec): Dec {
  return makeDec(false, d.digits, d.scale);
}

/** a + b, exactly; the scale is the larger of the two. */
export function addDec(a: Dec, b: Dec): Dec {
  const { x, y, scale } = aligned(a, b);
  if (a.neg === b.neg) return makeDec(a.neg, addDigits(x, y), scale);
  const c = x < y ? -1 : x > y ? 1 : 0;
  if (c === 0) return ZERO(scale);
  return c > 0 ? makeDec(a.neg, subDigits(x, y), scale) : makeDec(b.neg, subDigits(y, x), scale);
}

export function subDec(a: Dec, b: Dec): Dec {
  return addDec(a, negate(b));
}

/** The sum of the values (zero with scale 0 for none). */
export function sumDec(ds: readonly Dec[]): Dec {
  return ds.reduce((s, d) => addDec(s, d), ZERO());
}

/** d × k for a whole number 0 ≤ k < 10^12, exactly. */
export function mulInt(d: Dec, k: number): Dec {
  if (!Number.isInteger(k) || k < 0 || k >= 1e12) throw new RangeError(`mulInt: ${k}`);
  if (k === 0) return ZERO(d.scale);
  let out = '';
  let carry = 0;
  for (let i = d.digits.length - 1; i >= 0; i--) {
    const p = (d.digits.charCodeAt(i) - 48) * k + carry;
    out = String(p % 10) + out;
    carry = Math.floor(p / 10);
  }
  if (carry) out = String(carry) + out;
  return makeDec(d.neg, out, d.scale);
}

/** Whether the digit string's last digit is even. */
const evenLast = (digits: string): boolean => ((digits.charCodeAt(digits.length - 1) - 48) & 1) === 0;

/** Add one to a digit string (`199` → `200`, `99` → `100`). */
function increment(digits: string): string {
  const a = digits.split('');
  let i = a.length - 1;
  while (i >= 0 && a[i] === '9') a[i--] = '0';
  if (i < 0) return `1${a.join('')}`;
  a[i] = String(a[i]!.charCodeAt(0) - 47);
  return a.join('');
}

/**
 * d rounded to `places` decimals (negative: to tens, hundreds…), half away from zero (`up`, siunitx's
 * default) or to even. The result has exactly max(places, 0) decimals, padded with zeros when d had
 * fewer.
 */
export function roundPlaces(d: Dec, places: number, half: Half = 'up'): Dec {
  if (d.scale <= places) return withScale(d, Math.max(places, 0));
  // the digits as a string over d.scale; keep all but the last (d.scale − places)
  const drop = d.scale - places;
  const padded = d.digits.padStart(drop + 1, '0');
  let kept = padded.slice(0, padded.length - drop);
  const gone = padded.slice(padded.length - drop);
  const first = gone.charCodeAt(0) - 48;
  const rest = /[1-9]/.test(gone.slice(1));
  const up = first > 5 || (first === 5 && (rest || half === 'up' || !evenLast(kept)));
  if (up) kept = increment(kept);
  if (places >= 0) return makeDec(d.neg, kept, places);
  // to tens or more: the kept digits then zeros, scale 0
  return makeDec(d.neg, kept === '0' ? '0' : kept + '0'.repeat(-places), 0);
}

/** The place of d's first significant digit: 0 for units, 1 for tens, −1 for tenths; null for zero. */
export function leadingPlace(d: Dec): number | null {
  if (isZero(d)) return null;
  return d.digits.length - 1 - d.scale;
}

/**
 * d rounded to `figures` significant figures (≥ 1): 0.0012345 → 0.00123, 12345 → 12300, 9.996 →
 * 10.0 (a carry into a new place keeps the count of figures). Zero is left as it is.
 */
export function roundFigures(d: Dec, figures: number, half: Half = 'up'): Dec {
  const lead = leadingPlace(d);
  if (lead === null || figures < 1) return d;
  const places = figures - 1 - lead;
  const r = roundPlaces(d, places, half);
  const after = leadingPlace(r);
  if (after !== null && after > lead) return roundPlaces(d, places - 1, half);
  return r;
}

/**
 * d ÷ k for a whole number 1 ≤ k < 10^12, rounded to `places` decimals (≥ 0), by long division on
 * the digits.
 */
export function divInt(d: Dec, k: number, places: number, half: Half = 'up'): Dec {
  if (!Number.isInteger(k) || k < 1 || k >= 1e12) throw new RangeError(`divInt: ${k}`);
  // d / k = (digits / k) × 10^-scale; work to places + 1 decimals plus a remainder flag
  const target = Math.max(places, 0) + 1;
  const extra = Math.max(0, target - d.scale);
  const num = d.digits + '0'.repeat(extra);
  const scale = d.scale + extra;
  let q = '';
  let rem = 0;
  for (let i = 0; i < num.length; i++) {
    const cur = rem * 10 + (num.charCodeAt(i) - 48);
    const digit = Math.floor(cur / k);
    q += String(digit);
    rem = cur - digit * k;
  }
  // a nonzero remainder past the digits kept is a sticky digit: it breaks a tie
  const exact = makeDec(d.neg, q, scale);
  const sticky = rem !== 0 ? makeDec(d.neg, q + '1', scale + 1) : exact;
  return roundPlaces(sticky, places, half);
}

/** The mean of the values, rounded to `places` decimals. */
export function meanDec(ds: readonly Dec[], places: number, half: Half = 'up'): Dec {
  if (!ds.length) throw new RangeError('meanDec: no values');
  return divInt(sumDec(ds), ds.length, places, half);
}

/** The median of the values, exactly (the mean of the middle two, which needs at most one more decimal). */
export function medianDec(ds: readonly Dec[]): Dec {
  if (!ds.length) throw new RangeError('medianDec: no values');
  const s = [...ds].sort(compareDec);
  const n = s.length;
  if (n % 2 === 1) return s[(n - 1) / 2]!;
  const sum = addDec(s[n / 2 - 1]!, s[n / 2]!);
  return shift(mulInt(sum, 5), -1); // ÷ 2, exactly
}

export function minDec(ds: readonly Dec[]): Dec {
  if (!ds.length) throw new RangeError('minDec: no values');
  return ds.reduce((m, d) => (compareDec(d, m) < 0 ? d : m));
}

export function maxDec(ds: readonly Dec[]): Dec {
  if (!ds.length) throw new RangeError('maxDec: no values');
  return ds.reduce((m, d) => (compareDec(d, m) > 0 ? d : m));
}

/**
 * Whether `written` is `exact ÷ k` to its own precision: |written − exact/k| ≤ half a unit of
 * written's last decimal (k = 1 for a value compared as it is). Exact: |written·k − exact| ≤ ½·10^−s·k.
 */
export function agreesWithin(written: Dec, exact: Dec, k = 1): boolean {
  const diff = absDec(subDec(mulInt(written, k), exact));
  const s = Math.max(written.scale, 0);
  const halfUlp = mulInt(makeDec(false, '5', s + 1), k);
  return compareAbs(diff, halfUlp) <= 0;
}
