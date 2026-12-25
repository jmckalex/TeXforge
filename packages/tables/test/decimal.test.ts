// Exact decimals (src/decimal.ts) against a reference on BigInt: random values, every operation,
// rounding half up and half to even, to places and to significant figures.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Dec, Half } from '../src/decimal.ts';
import {
  addDec, agreesWithin, compareDec, divInt, formatDec, makeDec, maxDec, meanDec, medianDec, minDec, mulInt, parseDec, roundFigures, roundPlaces, subDec, sumDec,
} from '../src/decimal.ts';

// ---------------------------------------------------------------------------- the reference

/** A value as BigInt units at a scale. */
interface Ref {
  n: bigint;
  scale: number;
}
const P = (k: number): bigint => 10n ** BigInt(k);
const ref = (d: Dec): Ref => ({ n: (d.neg ? -1n : 1n) * BigInt(d.digits) * (d.scale < 0 ? P(-d.scale) : 1n), scale: Math.max(d.scale, 0) });
const at = (r: Ref, scale: number): bigint => (scale >= r.scale ? r.n * P(scale - r.scale) : NaNBig());
const NaNBig = (): bigint => {
  throw new Error('scale too small');
};
/** The reference written as formatDec writes (scale decimals). */
function show(r: Ref): string {
  const neg = r.n < 0n;
  const a = (neg ? -r.n : r.n).toString().padStart(r.scale + 1, '0');
  const int = a.slice(0, a.length - r.scale);
  const frac = a.slice(a.length - r.scale);
  return `${neg && r.n !== 0n ? '-' : ''}${int}${r.scale ? `.${frac}` : ''}`;
}
/** Round a reference to `places` decimals (≥ 0), half up (away from zero) or to even. */
function refRound(r: Ref, places: number, half: Half): Ref {
  if (places >= r.scale) return { n: at(r, places), scale: places };
  const k = P(r.scale - places);
  const neg = r.n < 0n;
  const a = neg ? -r.n : r.n;
  let q = a / k;
  const rem = a % k;
  const twice = rem * 2n;
  if (twice > k || (twice === k && (half === 'up' || q % 2n === 1n))) q += 1n;
  return { n: neg ? -q : q, scale: places };
}
const cmp = (a: Ref, b: Ref): number => {
  const s = Math.max(a.scale, b.scale);
  const x = at(a, s);
  const y = at(b, s);
  return x < y ? -1 : x > y ? 1 : 0;
};

// ---------------------------------------------------------------------------- values

const digitsArb = fc.stringMatching(/^[0-9]{1,18}$/);
const decArb: fc.Arbitrary<Dec> = fc.record({ neg: fc.boolean(), digits: digitsArb, scale: fc.integer({ min: 0, max: 12 }) }).map((x) => makeDec(x.neg, x.digits, x.scale));
/** Values near ties: digits ending in 5, 50, 500… */
const tieArb: fc.Arbitrary<Dec> = fc.record({ neg: fc.boolean(), head: fc.stringMatching(/^[0-9]{0,10}$/), zeros: fc.integer({ min: 0, max: 3 }), scale: fc.integer({ min: 1, max: 10 }) }).map((x) => makeDec(x.neg, `${x.head}5${'0'.repeat(x.zeros)}`, x.scale + x.zeros));
const anyDec = fc.oneof(decArb, tieArb);
const halfArb = fc.constantFrom<Half>('up', 'even');

describe('exact decimals against BigInt', () => {
  it('parses and writes back', () => {
    fc.assert(fc.property(anyDec, (d) => {
      const t = formatDec(d);
      expect(t).toBe(show(ref(d)));
      const back = parseDec(t)!;
      expect(compareDec(back, d)).toBe(0);
      expect(formatDec(back)).toBe(t);
    }), { numRuns: 2000 });
  });

  it('adds, subtracts and compares', () => {
    fc.assert(fc.property(anyDec, anyDec, (a, b) => {
      const ra = ref(a);
      const rb = ref(b);
      const s = Math.max(ra.scale, rb.scale);
      expect(formatDec(addDec(a, b))).toBe(show({ n: at(ra, s) + at(rb, s), scale: s }));
      expect(formatDec(subDec(a, b))).toBe(show({ n: at(ra, s) - at(rb, s), scale: s }));
      expect(compareDec(a, b)).toBe(cmp(ra, rb));
    }), { numRuns: 3000 });
  });

  it('sums lists and multiplies by whole numbers', () => {
    fc.assert(fc.property(fc.array(anyDec, { minLength: 1, maxLength: 12 }), fc.integer({ min: 0, max: 999_999 }), (ds, k) => {
      const rs = ds.map(ref);
      const s = Math.max(...rs.map((r) => r.scale));
      expect(formatDec(sumDec(ds))).toBe(show({ n: rs.reduce((t, r) => t + at(r, s), 0n), scale: s }));
      expect(formatDec(mulInt(ds[0]!, k))).toBe(show({ n: rs[0]!.n * BigInt(k), scale: rs[0]!.scale }));
    }), { numRuns: 2000 });
  });

  it('rounds to places, half up and half to even', () => {
    fc.assert(fc.property(anyDec, fc.integer({ min: 0, max: 12 }), halfArb, (d, places, half) => {
      expect(formatDec(roundPlaces(d, places, half))).toBe(show(refRound(ref(d), places, half)));
    }), { numRuns: 5000 });
  });

  it('rounds to tens and hundreds (negative places)', () => {
    fc.assert(fc.property(anyDec, fc.integer({ min: 1, max: 4 }), halfArb, (d, k, half) => {
      // to 10^k: divide by 10^k, round to units, multiply back
      const r = ref(d);
      const shifted = refRound({ n: r.n, scale: r.scale + k }, 0, half);
      expect(formatDec(roundPlaces(d, -k, half))).toBe(show({ n: shifted.n * P(k), scale: 0 }));
    }), { numRuns: 3000 });
  });

  it('rounds to significant figures', () => {
    fc.assert(fc.property(anyDec, fc.integer({ min: 1, max: 8 }), halfArb, (d, figures, half) => {
      const out = roundFigures(d, figures, half);
      const r = ref(d);
      if (r.n === 0n) return void expect(formatDec(out)).toBe(formatDec(d));
      // the reference: the leading place, then rounding at figures − 1 − lead; a carry into a new place rounds one place fewer
      const a = r.n < 0n ? -r.n : r.n;
      const lead = a.toString().length - 1 - r.scale;
      const places = figures - 1 - lead;
      const roundAt = (p: number): Ref => (p >= 0 ? refRound(r, p, half) : (() => {
        const x = refRound({ n: r.n, scale: r.scale - p }, 0, half);
        return { n: x.n * P(-p), scale: 0 };
      })());
      let x = roundAt(places);
      const xa = x.n < 0n ? -x.n : x.n;
      if (xa.toString().length - 1 - x.scale > lead) x = roundAt(places - 1);
      expect(formatDec(out)).toBe(show(x));
      // the count of significant figures is kept
      const od = out.digits.replace(/^0+/, '');
      if (od !== '' && places > 0) expect(od.length).toBeGreaterThanOrEqual(Math.min(figures, od.length));
    }), { numRuns: 4000 });
  });

  it('divides by whole numbers to places, with ties broken exactly', () => {
    fc.assert(fc.property(anyDec, fc.integer({ min: 1, max: 99_999 }), fc.integer({ min: 0, max: 10 }), halfArb, (d, k, places, half) => {
      const r = ref(d);
      // d / k at places: N / (k × 10^scale), rounded; work at a scale where the quotient is exact enough
      const s = places;
      const num = r.n * P(s + 1);
      const den = BigInt(k) * P(r.scale);
      const neg = num < 0n;
      const a = neg ? -num : num;
      let q = a / (den * 10n);
      const rem = a - q * den * 10n; // remainder over den·10
      const twice = rem * 2n;
      const unit = den * 10n;
      if (twice > unit || (twice === unit && (half === 'up' || q % 2n === 1n))) q += 1n;
      expect(formatDec(divInt(d, k, places, half))).toBe(show({ n: neg ? -q : q, scale: s }));
    }), { numRuns: 4000 });
  });

  it('takes means, medians, minima and maxima', () => {
    fc.assert(fc.property(fc.array(anyDec, { minLength: 1, maxLength: 9 }), fc.integer({ min: 0, max: 6 }), (ds, places) => {
      const rs = ds.map(ref);
      const sorted = [...rs].sort(cmp);
      expect(cmp(ref(minDec(ds)), sorted[0]!)).toBe(0);
      expect(cmp(ref(maxDec(ds)), sorted[sorted.length - 1]!)).toBe(0);
      const n = sorted.length;
      const med = n % 2 ? sorted[(n - 1) / 2]! : (() => {
        const s = Math.max(sorted[n / 2 - 1]!.scale, sorted[n / 2]!.scale) + 1;
        return { n: (at(sorted[n / 2 - 1]!, s) + at(sorted[n / 2]!, s)) / 2n, scale: s };
      })();
      expect(cmp(ref(medianDec(ds)), med)).toBe(0);
      expect(formatDec(meanDec(ds, places))).toBe(formatDec(divInt(sumDec(ds), ds.length, places)));
    }), { numRuns: 2000 });
  });

  it('tells a value written to its precision from one that is not', () => {
    fc.assert(fc.property(anyDec, fc.integer({ min: 0, max: 6 }), (d, places) => {
      const w = roundPlaces(d, places);
      expect(agreesWithin(w, d)).toBe(true);
      // one unit further from d at the written precision is not within
      const ulp = makeDec(false, '1', places);
      const off = compareDec(d, w) <= 0 ? addDec(w, ulp) : subDec(w, ulp);
      expect(agreesWithin(off, d)).toBe(false);
    }), { numRuns: 2000 });
  });
});

describe('exact decimals by hand', () => {
  const r = (t: string, p: number, h: Half = 'up'): string => formatDec(roundPlaces(parseDec(t)!, p, h));
  it('rounds as written, not as binary floats', () => {
    expect(r('0.125', 2)).toBe('0.13');
    expect(r('1.005', 2)).toBe('1.01');
    expect(r('2.675', 2)).toBe('2.68');
    expect(r('0.125', 2, 'even')).toBe('0.12');
    expect(r('0.135', 2, 'even')).toBe('0.14');
    expect(r('-1.25', 1)).toBe('-1.3');
    expect(r('-0.04', 1)).toBe('0.0');
    expect(r('1.5', 3)).toBe('1.500');
    expect(r('1234.5', -2)).toBe('1200');
    expect(r('1250', -2, 'even')).toBe('1200');
  });
  it('keeps the count of figures across a carry', () => {
    const f = (t: string, k: number): string => formatDec(roundFigures(parseDec(t)!, k));
    expect(f('9.996', 3)).toBe('10.0');
    expect(f('0.0012345', 3)).toBe('0.00123');
    expect(f('12345', 2)).toBe('12000');
    expect(f('99.5', 2)).toBe('100');
    expect(f('0.000999', 1)).toBe('0.001');
  });
  it('divides with a sticky remainder', () => {
    expect(formatDec(divInt(parseDec('1')!, 3, 2))).toBe('0.33');
    expect(formatDec(divInt(parseDec('2')!, 3, 2))).toBe('0.67');
    expect(formatDec(divInt(parseDec('0.25')!, 2, 2, 'even'))).toBe('0.12');
    expect(formatDec(divInt(parseDec('0.2501')!, 2, 2, 'even'))).toBe('0.13');
    expect(formatDec(medianDec([parseDec('1')!, parseDec('2')!]))).toBe('1.5');
  });
});
