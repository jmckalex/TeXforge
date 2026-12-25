// The history of a conversation with an endpoint (docs/27 §5, main/ai/endpoint.ts): over its limit
// it loses whole turns from the front, and enough of them that what stays in front does not move
// again at once: a server keeps what it has read only while the front of a request is the same.
import { describe, expect, it } from 'vitest';

import { MAX_HISTORY, trim } from '../src/main/ai/endpoint.ts';

const chars = (message: string): number => message.length;
/** A turn of `n` characters: the user's message and the reply. */
const turn = (n: number, c = 'x'): string[] => [c.repeat(n - 10), 'r'.repeat(10)];
const size = (turns: string[][]): number => turns.flat().reduce((sum, m) => sum + chars(m), 0);
const turns = (count: number, n: number): string[][] => Array.from({ length: count }, (_, i) => turn(n, String(i % 10)));

describe('a history over its limit', () => {
  it('drops nothing at 399,000 characters, nor at the limit itself', () => {
    for (const history of [[...turns(9, 40_000), turn(39_000, 'n')], turns(10, 40_000), [turn(MAX_HISTORY)]]) {
      const before = [...history];
      expect(trim(history, chars)).toBe(false);
      expect(history).toEqual(before);
    }
  });

  it('at 401,000 drops whole turns down to three quarters of the limit, so that the next messages move nothing', () => {
    const history = [...turns(10, 40_000), turn(1_000, 'n')];
    expect(trim(history, chars)).toBe(true);
    // three turns: two would leave 321,000
    expect([history.length, size(history)]).toEqual([8, 281_000]);
    expect(size(history)).toBeLessThanOrEqual((MAX_HISTORY * 3) / 4);
    const front = history[0];
    for (const c of ['a', 'b']) {
      history.push(turn(40_000, c));
      expect(trim(history, chars)).toBe(false);
      expect(history[0]).toBe(front);
    }
  });

  it('keeps the exchange before the current turn while the two fit, however long it is', () => {
    const history = [turn(100_000, 'a'), turn(310_000, 'b'), turn(1_000, 'n')];
    expect(trim(history, chars)).toBe(true);
    expect([history.length, size(history)]).toEqual([2, 311_000]);
    // it goes when they do not
    history.push(turn(95_000, 'm'));
    expect(trim(history, chars)).toBe(true);
    expect([history.length, size(history)]).toEqual([2, 96_000]);
  });

  it('never drops the current turn, however long it is', () => {
    const history = [...turns(3, 100_000), turn(500_000, 'n')];
    expect(trim(history, chars)).toBe(true);
    expect([history.length, size(history)]).toEqual([1, 500_000]);
    expect(trim(history, chars)).toBe(false);
  });
});
