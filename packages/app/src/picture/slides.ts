/**
 * A picture in a beamer frame (docs/22 §8 "Stage 8b, as built"): which slides the window offers,
 * which items are on the slide shown, and the words for an item's slides. The session's
 * `PictureResult.slides` says them; nothing here reads the paper.
 */

import type { PictureSlides } from '@texforge/protocol';

/** The slides of the result shown, for the text typeset (its items are that text's, flatItems order). */
export interface SlideState {
  /** The result's id: a `picture-slides` for it completes `slides`. */
  id: number;
  text: string;
  slides: PictureSlides;
}

/** The slides the control offers: 1 to the count, or the slide shown alone while the count is not known. */
export function slideChoices(s: PictureSlides): number[] {
  const n = s.count ?? s.slide;
  return Array.from({ length: Math.max(1, Math.min(n, 500)) }, (_, i) => i + 1);
}

/** The slide to go to after a result: the last slide when the one asked for is past the count (null: stay). */
export function slideAfter(outcome: 'ok' | 'error' | 'missing', s: PictureSlides, asked: number | null): number | null {
  if (outcome !== 'missing' || s.count === null || asked === null || s.count < 1) return null;
  return asked > s.count ? s.count : null;
}

/** "slide 2", "slides 2–4", "slides 1, 3–4", "on no slide". */
export function slideWords(slides: readonly number[]): string {
  if (slides.length === 0) return 'on no slide';
  const parts: string[] = [];
  for (let i = 0; i < slides.length; ) {
    let j = i;
    while (j + 1 < slides.length && slides[j + 1] === slides[j]! + 1) j++;
    parts.push(j === i ? String(slides[i]) : `${slides[i]}–${slides[j]}`);
    i = j + 1;
  }
  return `${slides.length === 1 ? 'slide' : 'slides'} ${parts.join(', ')}`;
}

/**
 * An item's place on the slide shown, for the item at `index` of the text typeset: `off` when its
 * slides lack the slide (drawn faint, no handles), with the words for its slides or why they cannot
 * be told; null when it is on the slide, or nothing is known.
 */
export function itemOnSlide(state: SlideState | null, index: number, items: number): { off: boolean; words: string } | null {
  const list = state?.slides.items;
  // the items' slides are the typeset text's: of no use once the items differ
  if (!state || !list || list.length !== items) return null;
  const e = list[index];
  if (!e) return null;
  if (e.slides === null) return { off: false, words: e.why ? `slides not told: ${e.why}` : 'slides not told' };
  if (e.slides.includes(state.slides.slide)) return null;
  return { off: true, words: slideWords(e.slides) };
}

/** What the user typed for a specification: its angle brackets dropped; empty is none (every slide). */
export function specFrom(typed: string): string | null {
  const t = typed.trim().replace(/^<\s*/, '').replace(/\s*>$/, '').trim();
  return t === '' ? null : t;
}
