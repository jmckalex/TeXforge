// Excel's number formats (src/io/numfmt.ts): numbers and dates shown as Excel shows them.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatCode, formatGeneral, formatNumber, formatText, isDateFormat, isoToSerial, serialToDate } from '../../src/io/numfmt.ts';

describe('formatGeneral', () => {
  it('shows 15 significant digits without binary noise, and Excel’s exponents', () => {
    expect(formatGeneral(0.1 + 0.2)).toBe('0.3');
    expect(formatGeneral(1 / 3)).toBe('0.333333333333333');
    expect(formatGeneral(-5)).toBe('-5');
    expect(formatGeneral(0)).toBe('0');
    expect(formatGeneral(1e-7)).toBe('1E-07');
    expect(formatGeneral(1.5e20)).toBe('1.5E+20');
    expect(formatGeneral(123456789012)).toBe('123456789012');
  });
});

describe('formatNumber', () => {
  const cases: Array<[number, string, string]> = [
    [3.6, '0', '4'],
    [3.14159, '0.00', '3.14'],
    [1234567, '#,##0', '1,234,567'],
    [-1234.5, '#,##0.00', '-1,234.50'],
    [0.5, '#,##0.00', '0.50'],
    [0.256, '0%', '26%'],
    [0.256, '0.00%', '25.60%'],
    [12345, '0.00E+00', '1.23E+04'],
    [0.00012, '0.00E+00', '1.20E-04'],
    [12345, '##0.0E+0', '12.3E+3'],
    [1.5, '# ?/?', '1 1/2'],
    [0.333, '# ??/??', '1/3'],
    [2.75, '# ?/4', '2 3/4'],
    [5, '"$"#,##0.00_);\\("$"#,##0.00\\)', '$5.00'],
    [-5, '"$"#,##0.00_);\\("$"#,##0.00\\)', '($5.00)'],
    [0, '0.00;[Red]-0.00;"zero"', 'zero'],
    [-2, '0.00;[Red]-0.00;"zero"', '-2.00'],
    [1234.5, '[$€-407] #,##0.00', '€ 1,234.50'],
    [123456789, '000-00-0000', '123-45-6789'],
    [0.5, '#.##', '.5'],
    [1, '0.0#', '1.0'],
    [1.25, '0.0#', '1.25'],
    [1234567, '#,##0,', '1,235'],
    [-1234.5, '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', '(1,234.50)'],
    [0, '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', '-'],
    [150, '[>=100]"big";[<0]"neg";0', 'big'],
    [7, '0 "units"', '7 units'],
    [0.1 + 0.2, 'General', '0.3'],
    [42, '@', '42'],
  ];
  for (const [v, code, want] of cases) it(`${v} as ${code}`, () => expect(formatNumber(v, code)).toBe(want));

  it('shows dates and times from the format’s tokens', () => {
    const d = 45366; // 2024-03-15, a Friday
    expect(formatNumber(d, 'yyyy-mm-dd')).toBe('2024-03-15');
    expect(formatNumber(d, 'd-mmm-yy')).toBe('15-Mar-24');
    expect(formatNumber(d, 'dddd, mmmm d, yyyy')).toBe('Friday, March 15, 2024');
    expect(formatNumber(d, 'mmmmm')).toBe('M');
    expect(formatNumber(d + 0.75, 'h:mm:ss AM/PM')).toBe('6:00:00 PM');
    expect(formatNumber(d + 0.75, 'h:mm a/p')).toBe('6:00 p');
    expect(formatNumber(0.5, 'hh:mm')).toBe('12:00');
    expect(formatNumber(d + 0.5 + 5 / 1440, 'm/d/yyyy h:mm')).toBe('3/15/2024 12:05');
    expect(formatNumber(1.5 / 86400, 'mm:ss.0')).toBe('00:01.5');
    expect(formatNumber(2.25, '[h]:mm')).toBe('54:00');
    expect(formatNumber(d + 0.999999999, 'yyyy-mm-dd hh:mm:ss')).toBe('2024-03-16 00:00:00');
    expect(formatNumber(-1, 'yyyy-mm-dd')).toBe('-1');
  });

  it('counts days in the 1900 system, with its 29 February, and in the 1904 one', () => {
    expect(formatNumber(1, 'yyyy-mm-dd')).toBe('1900-01-01');
    expect(formatNumber(59, 'yyyy-mm-dd')).toBe('1900-02-28');
    expect(formatNumber(60, 'yyyy-mm-dd')).toBe('1900-02-29');
    expect(formatNumber(61, 'yyyy-mm-dd')).toBe('1900-03-01');
    expect(formatNumber(0, 'yyyy-mm-dd')).toBe('1900-01-00');
    expect(formatNumber(0, 'yyyy-mm-dd', true)).toBe('1904-01-01');
    expect(formatNumber(43904, 'yyyy-mm-dd', true)).toBe('2024-03-15');
    expect(serialToDate(2958466, false)).toBeNull();
    expect(isoToSerial('2024-03-15', false)).toBe(45366);
    expect(isoToSerial('2024-03-15', true)).toBe(43904);
    expect(isoToSerial('1900-01-01', false)).toBe(1);
    expect(isoToSerial('1900-03-01', false)).toBe(61);
    expect(isoToSerial('12:00', false)).toBe(0.5);
  });

  it('never throws, whatever the code', () => {
    const piece = fc.constantFrom('0', '#', '?', '.', ',', '%', 'E+', 'e-', '/', '@', ';', '"', '\\', '_', '*', '[', ']', '[h]', '[Red]', '[$€-407]', '[>10]', 'y', 'm', 'd', 'h', 's', 'AM/PM', 'A/P', 'General', ' ', 'x');
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 30 }), fc.double({ noNaN: false }), fc.boolean(), (parts, v, d1904) => {
        expect(typeof formatNumber(v, parts.join(''), d1904)).toBe('string');
        expect(typeof formatText('abc', parts.join(''))).toBe('string');
      }),
      { numRuns: 3000 },
    );
  });
});

describe('format codes', () => {
  it('takes the workbook’s own, the built-in ones, ISO for the locale’s dates', () => {
    expect(formatCode(2, new Map())).toBe('0.00');
    expect(formatCode(14, new Map())).toBe('yyyy-mm-dd');
    expect(formatCode(31, new Map())).toBe('yyyy-mm-dd');
    expect(formatCode(164, new Map([[164, '0.000']]))).toBe('0.000');
    expect(formatCode(999, new Map())).toBe('General');
    expect(isDateFormat('d-mmm-yy')).toBe(true);
    expect(isDateFormat('[h]:mm:ss')).toBe(true);
    expect(isDateFormat('0.00E+00')).toBe(false);
    expect(isDateFormat('"day "0')).toBe(false);
    expect(isDateFormat('[Red]0.00')).toBe(false);
  });

  it('shows text through a text section', () => {
    expect(formatText('abc', '@')).toBe('abc');
    expect(formatText('x', '"Note: "@')).toBe('Note: x');
    expect(formatText('abc', '0;0;0;"[" @ "]"')).toBe('[ abc ]');
    expect(formatText('abc', '0.00')).toBe('abc');
  });
});
