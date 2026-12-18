/**
 * Go to Line's field (src/goto-line.ts `parseGoTo`): what each form means, in a document of 200
 * lines with the cursor on line 50. The window itself is tested in the app
 * (packages/app/test/smoke/insert.e2e.ts).
 */

import { describe, expect, it } from 'vitest';

import { parseGoTo } from '../src/goto-line.ts';

const at = (s: string): { line: number; column: number | null } | null => parseGoTo(s, 200, 50);

describe('Go to Line: the field', () => {
  it('a line, and a line with its column (1-based)', () => {
    expect(at('120')).toEqual({ line: 120, column: null });
    expect(at(' 120 ')).toEqual({ line: 120, column: null });
    expect(at('120:8')).toEqual({ line: 120, column: 8 });
    expect(at('120:0')).toEqual({ line: 120, column: 1 });
    expect(at(':8')).toEqual({ line: 50, column: 8 });
  });

  it('+ and − count from the cursor’s line (a typed minus or the typographic one)', () => {
    expect(at('+10')).toEqual({ line: 60, column: null });
    expect(at('-10')).toEqual({ line: 40, column: null });
    expect(at('−10')).toEqual({ line: 40, column: null });
    expect(at('+3:4')).toEqual({ line: 53, column: 4 });
  });

  it('a percentage of the way down', () => {
    expect(at('50%')).toEqual({ line: 100, column: null });
    expect(at('0%')).toEqual({ line: 1, column: null });
    expect(at('100%')).toEqual({ line: 200, column: null });
    expect(at('250%')).toEqual({ line: 200, column: null });
  });

  it('past either end is the first or the last line', () => {
    expect(at('0')).toEqual({ line: 1, column: null });
    expect(at('9999')).toEqual({ line: 200, column: null });
    expect(at('-500')).toEqual({ line: 1, column: null });
    expect(parseGoTo('7', 1, 1)).toEqual({ line: 1, column: null });
  });

  it('anything else is not a place', () => {
    for (const s of ['', ' ', 'abc', '12a', '1.5', '+', ':', '12:', '+10%', '12::3', '1e3', '0x10']) expect(at(s), s).toBeNull();
  });
});
