// The slide control's logic (src/picture/slides.ts, docs/22 §8 "Stage 8b, as built").
import { describe, expect, it } from 'vitest';
import { itemOnSlide, slideAfter, slideChoices, slideWords, specFrom } from '../src/picture/slides.ts';

describe('slides', () => {
  it('offers 1 to the count, or the slide shown while the count is not known', () => {
    expect(slideChoices({ slide: 2, count: 3, pauses: 0 })).toEqual([1, 2, 3]);
    expect(slideChoices({ slide: 2, count: null, pauses: 0 })).toEqual([1, 2]);
  });
  it('goes to the last slide when the one asked for is past the count', () => {
    expect(slideAfter('missing', { slide: 4, count: 2, pauses: 0 }, 4)).toBe(2);
    expect(slideAfter('missing', { slide: 1, count: 2, pauses: 0 }, 1)).toBeNull();
    expect(slideAfter('ok', { slide: 2, count: 2, pauses: 0 }, 4)).toBeNull();
    expect(slideAfter('missing', { slide: 4, count: null, pauses: 0 }, 4)).toBeNull();
  });
  it('words an item’s slides', () => {
    expect(slideWords([2])).toBe('slide 2');
    expect(slideWords([2, 3, 4])).toBe('slides 2–4');
    expect(slideWords([1, 3, 4])).toBe('slides 1, 3–4');
    expect(slideWords([])).toBe('on no slide');
  });
  it('tells which items are off the slide shown, for the text typeset only', () => {
    const state = { id: 3, text: 't', slides: { slide: 1, count: 2, pauses: 0, items: [{ slides: [1, 2], spec: null }, { slides: [2], spec: '2-' }, { slides: null, spec: null, why: 'a + after a pause' }] } };
    expect(itemOnSlide(state, 0, 3)).toBeNull();
    expect(itemOnSlide(state, 1, 3)).toEqual({ off: true, words: 'slide 2' });
    expect(itemOnSlide(state, 2, 3)).toEqual({ off: false, words: 'slides not told: a + after a pause' });
    // the items changed since: nothing told
    expect(itemOnSlide(state, 1, 4)).toBeNull();
    expect(itemOnSlide({ ...state, slides: { slide: 1, count: null, pauses: 0 } }, 1, 3)).toBeNull();
  });
  it('reads what is typed for a specification', () => {
    expect(specFrom(' <2-> ')).toBe('2-');
    expect(specFrom('1,3')).toBe('1,3');
    expect(specFrom('  ')).toBeNull();
    expect(specFrom('<>')).toBeNull();
  });
});
