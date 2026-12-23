// Numbers in cells (src/numbers.ts): every form the reader knows, with its parts; the decimal comma
// per column; the numeric sort's keys.
import { describe, expect, it } from 'vitest';
import { formatDec } from '../src/decimal.ts';
import type { NumberReading, ReadOptions } from '../src/numbers.ts';
import { compareNumeric, decimalOf, readCell, valueOf } from '../src/numbers.ts';

const num = (t: string, o: ReadOptions = {}): NumberReading => {
  const r = readCell(t, o);
  if (r.kind !== 'number') throw new Error(`${JSON.stringify(t)} read as ${r.kind}`);
  return r;
};
const part = (n: NumberReading, p: { from: number; to: number } | null | undefined): string | null => (p ? n.text.slice(p.from, p.to) : null);

describe('plain numbers and signs', () => {
  const cases: Array<[string, string, string | null, string | null]> = [
    // text, value, sign style, decimals
    ['12', '12', null, null],
    ['1.25', '1.25', null, '25'],
    ['.5', '0.5', null, '5'],
    ['-1.5', '-1.5', 'ascii', '5'],
    ['+1.5', '1.5', 'ascii', '5'],
    ['$-$1.5', '-1.5', 'math', '5'],
    ['$-1.5$', '-1.5', 'inmath', '5'],
    ['\\(-1.5\\)', '-1.5', 'inmath', '5'],
    ['\\textminus 1.5', '-1.5', 'textminus', '5'],
    ['\\textminus{}1.5', '-1.5', 'textminus', '5'],
    ['−1.5', '-1.5', 'unicode', '5'],
    ['--1.5', '-1.5', 'endash', '5'],
    ['(1.5)', '-1.5', 'paren', '5'],
    ['1.50', '1.50', null, '50'],
  ];
  for (const [t, v, sign, dec] of cases)
    it(t, () => {
      const n = num(t);
      expect(formatDec(n.mantissa)).toBe(v);
      expect(n.sign?.style ?? null).toBe(sign);
      expect(n.decimals).toBe(dec);
    });
  it('keeps the parts in the text', () => {
    const n = num('  $-$12.50 ');
    expect(part(n, n.sign?.part)).toBe('$-$');
    expect(part(n, n.digits)).toBe('12.50');
  });
  it('reads parentheses as plain when asked (standard errors)', () => {
    const n = num('(0.045)', { parens: 'plain' });
    expect(n.sign).toBeNull();
    expect(n.enclosed).not.toBeNull();
    expect(formatDec(n.mantissa)).toBe('0.045');
  });
});

describe('separators and the decimal comma', () => {
  it('reads thousands separators', () => {
    for (const [t, v, g] of [
      ['1,234.5', '1234.5', ','],
      ['1\\,234.5', '1234.5', '\\,'],
      ['1{,}234.5', '1234.5', '{,}'],
      ['12 345', '12345', ' '],
      ["1'234'567", '1234567', "'"],
      ['1~234', '1234', '~'],
    ] as const) {
      const n = num(t);
      expect(formatDec(n.mantissa), t).toBe(v);
      expect(n.group, t).toBe(g);
    }
  });
  it('reads a decimal comma in a column that has one', () => {
    const n = num('3,14', { decimal: ',' });
    expect(formatDec(n.mantissa)).toBe('3.14');
    expect(n.marker).toBe(',');
    const m = num('1.234,5', { decimal: ',' });
    expect(formatDec(m.mantissa)).toBe('1234.5');
    expect(m.group).toBe('.');
    expect(formatDec(num('3{,}14', { decimal: ',' }).mantissa)).toBe('3.14');
  });
  it('tells a column\'s decimal marker from its cells', () => {
    expect(decimalOf(['1,25', '3,5', '12'])).toBe(',');
    expect(decimalOf(['1,234.5', '1,25'])).toBe('.');
    expect(decimalOf(['1,234', '1.234'])).toBe('.');
    expect(decimalOf(['1.234,56', '7,5'])).toBe(',');
  });
});

describe('exponents and uncertainties', () => {
  it('reads exponents', () => {
    for (const [t, v, style, e] of [
      ['1.2e5', '1.2', 'e', 5],
      ['1.2E-3', '1.2', 'e', -3],
      ['1.2 \\times 10^{5}', '1.2', 'times', 5],
      ['$1.2\\times10^{-3}$', '1.2', 'times', -3],
      ['1.2$\\times 10^{-3}$', '1.2', 'times', -3],
      ['$1.2 \\cdot 10^{4}$', '1.2', 'times', 4],
    ] as const) {
      const n = num(t);
      expect(formatDec(n.mantissa), t).toBe(v);
      expect(n.exponent?.style, t).toBe(style);
      expect(n.exponent?.value, t).toBe(e);
    }
    expect(formatDec(valueOf(num('1.2e-3')))).toBe('0.0012');
  });
  it('reads a power of ten alone', () => {
    const n = num('$10^{-3}$');
    expect(formatDec(valueOf(n))).toBe('0.001');
  });
  it('reads uncertainties', () => {
    const c = num('1.23(4)');
    expect(c.uncertainty?.style).toBe('compact');
    expect(formatDec(c.uncertainty!.value)).toBe('0.04');
    expect(formatDec(num('1.234(56)').uncertainty!.value)).toBe('0.056');
    for (const t of ['1.23 \\pm 0.04', '$1.23 \\pm 0.04$', '1.23 $\\pm$ 0.04', '1.23 ± 0.04', '1.23 \\textpm{} 0.04', '1.23 +- 0.04']) {
      const s = num(t);
      expect(s.uncertainty?.style, t).toBe('separate');
      expect(formatDec(s.uncertainty!.value), t).toBe('0.04');
      expect(formatDec(s.mantissa), t).toBe('1.23');
    }
  });
});

describe('percentages, currencies, units, marks', () => {
  it('reads percentages and currencies', () => {
    const p = num('12.5\\%');
    expect(p.suffix?.kind).toBe('percent');
    expect(formatDec(p.mantissa)).toBe('12.5');
    const d = num('\\$1,234.50');
    expect(part(d, d.prefix?.part)?.trim()).toBe('\\$');
    expect(formatDec(d.mantissa)).toBe('1234.50');
    expect(num('€12').prefix).not.toBeNull();
    expect(num('12~EUR').suffix?.kind).toBe('currency');
    expect(num('\\pounds 3.20').prefix).not.toBeNull();
  });
  it('reads units after a number', () => {
    expect(num('1.2\\,cm').suffix?.text).toBe('cm');
    expect(num('1.2 cm').suffix?.sep).toBe(' ');
    expect(num('3.5\\,\\si{\\metre}').suffix?.macro).toBe('si');
    const q = num('\\qty{3.5}{\\metre}');
    expect(q.suffix?.macro).toBe('qty');
    expect(q.suffix?.unit).toBe('\\metre');
    expect(formatDec(q.mantissa)).toBe('3.5');
  });
  it('reads marks and comparators', () => {
    const s = num('0.123***');
    expect(part(s, s.marks)).toBe('***');
    expect(num('0.12$^{a}$').marks).not.toBeNull();
    expect(num('<0.001').comparator?.text).toBe('<');
    expect(num('$<$0.001').comparator).not.toBeNull();
    expect(num('\\approx 3').comparator).not.toBeNull();
  });
  it('reads wrappers and decor', () => {
    expect(num('\\textbf{0.95}').wrappers.map((w) => w.name)).toContain('\\textbf');
    expect(num('\\num{1.5}').wrappers.map((w) => w.name)).toContain('\\num');
    expect(num('\\bfseries 0.95').decor).not.toBeNull();
  });
});

describe('missing values, text and empty cells', () => {
  for (const t of ['--', '---', 'n/a', 'N/A', '{--}', '\\textemdash', 'n.a.', '---\\,'])
    it(`${t} is missing`, () => expect(readCell(t).kind).toBe('missing'));
  for (const t of ['', '  ', '{}'])
    it(`${JSON.stringify(t)} is empty`, () => expect(readCell(t).kind).toBe('empty'));
  for (const t of ['Apples', 'Model (1)', '\\textbf{Total}', '1st', 'A1', '12 apples and pears today'])
    it(`${t} is text`, () => expect(readCell(t).kind).toBe('text'));
  it('knows a braced number is braced', () => {
    const r = readCell('{12}');
    expect(r.kind === 'number' ? r.braced : r.kind === 'text' ? r.braced : null).toBe(true);
  });
});

describe('the numeric sort', () => {
  it('sorts numbers by value, text after them, missing values and empty cells last', () => {
    const cells = ['10', '--', '-2', '', 'abc', '$-$3.5', '1e1', '2.5\\%', 'n/a', '(4)'];
    const up = [...cells].sort(compareNumeric());
    expect(up).toEqual(['(4)', '$-$3.5', '-2', '2.5\\%', '10', '1e1', 'abc', '--', 'n/a', '']);
    const down = [...cells].sort(compareNumeric({ descending: true }));
    expect(down.slice(0, 4)).toEqual(['10', '1e1', '2.5\\%', '-2']);
    expect(down.slice(-3)).toEqual(['--', 'n/a', '']);
  });
  it('sorts a decimal comma column', () => {
    expect(['1,5', '1,25', '10'].sort(compareNumeric({ decimal: ',' }))).toEqual(['1,25', '1,5', '10']);
  });
});
