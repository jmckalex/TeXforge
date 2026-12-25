/**
 * Wrap to Window Width, the one width of the fill column, and the size that fits it (docs/09 §7).
 */

import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { columnEm, fittingSize, LetterWidths, SAMPLE } from '../src/column-width.ts';
import { editorExtensions, wrapToWindowCompartment } from '../src/setup.ts';
import { headerChoices, headerTitle, wrapLabel } from '../src/wrap-choice.ts';
import { rulerShown, wrapSettings, wrapToWindow } from '../src/wrap.ts';

const state = (mode: 'soft' | 'fill', toWindow = false): EditorState =>
  EditorState.create({ extensions: editorExtensions({ wrap: { mode, column: 72 }, keymap: 'default', fontSize: 13, completion: { labels: [], citations: [], files: [] } as never, wrapToWindow: toWindow }) });
const bounded = (s: EditorState): boolean => s.facet(EditorView.editorAttributes).some((a) => typeof a === 'object' && (a['class'] ?? '').includes('cm-tf-bounded'));

describe('wrap to window width', () => {
  it('takes the bound and the ruler from soft wrap, and from nothing else', () => {
    expect([bounded(state('soft')), rulerShown(state('soft'))]).toEqual([true, true]);
    expect([bounded(state('soft', true)), rulerShown(state('soft', true))]).toEqual([false, false]);
    expect([bounded(state('fill')), rulerShown(state('fill'))]).toEqual([false, true]);
    expect([bounded(state('fill', true)), rulerShown(state('fill', true))]).toEqual([false, true]);
  });

  it('is switched in a state that is there already, and off again', () => {
    const on = state('soft').update({ effects: wrapToWindowCompartment.reconfigure(wrapToWindow.of(true)) }).state;
    expect([on.facet(wrapToWindow), bounded(on), on.facet(wrapSettings).column]).toEqual([true, false, 72]);
    const off = on.update({ effects: wrapToWindowCompartment.reconfigure(wrapToWindow.of(false)) }).state;
    expect(bounded(off)).toBe(true);
  });

  it('is what the header says instead of the column', () => {
    expect(wrapLabel('soft', 80, true)).toBe('Soft wrap at window width');
    expect(wrapLabel('soft', 80)).toBe('Soft wrap at 80');
    expect(wrapLabel('fill', 80, true)).toBe('Hard wrap at 80');
    expect(headerChoices('soft', 80, false, true).map((c) => c.label)).toContain('Soft wrap at window width (this session)');
    expect(headerTitle('soft', 80, 'user', true)).toMatch(/^Soft wrap at window width: /);
    expect(headerTitle('soft', 80, 'user', true)).not.toContain('80');
    expect(headerTitle('fill', 80, 'user', true)).toContain('column 80');
  });
});

describe('the one width of the fill column', () => {
  /** A measure of text in em: every character `width`, or what `table` says for it. */
  const measure = (width: number, table: Record<string, number> = {}) => (text: string): number => [...text].reduce((w, c) => w + (table[c] ?? width), 0);

  it('is the column in characters where every character is as wide as every other', () => {
    const widths = new LetterWidths();
    const mono = widths.of('Menlo', measure(0.6));
    expect(mono).toEqual({ mono: true, em: 0.6, digit: 0.6 });
    expect(columnEm(80, mono)).toBeCloseTo(48, 10);
  });

  it('is the column in average letters of ordinary English and 8% more in a proportional font', () => {
    const font = measure(0.44, { '0': 0.648, i: 0.25, m: 0.7, W: 0.9, ' ': 0.3 });
    const letter = new LetterWidths().of('Atkinson', font);
    expect(letter.mono).toBe(false);
    expect(letter.em).toBeCloseTo(font(SAMPLE) / [...SAMPLE].length, 10);
    expect(columnEm(80, letter)).toBeCloseTo(80 * letter.em * 1.08, 10);
    // what ch gave: a long way past the text
    expect(columnEm(80, letter)).toBeLessThan(80 * 0.648 * 0.85);
  });

  it('is measured once for a font, and again after fonts have loaded', () => {
    const widths = new LetterWidths();
    expect(widths.of('Late', measure(0.6)).em).toBe(0.6);
    expect(widths.of('Late', measure(0.5)).em).toBe(0.6);
    widths.forget();
    expect(widths.of('Late', measure(0.5)).em).toBe(0.5);
  });
});

describe('the size at which the fill column stands at the editor’s edge', () => {
  const room = { width: 700, fixed: 10, columnEm: 38, digits: 3, digitEm: 0.55, otherEm: 2 };

  it('fills the room with the gutters and the column, rounded down to a tenth', () => {
    const size = fittingSize(room);
    expect(size).toBe(Math.floor(((700 - 10 - 8) / (38 + 2 + 3 * 0.55)) * 10) / 10);
    expect(3 * 0.55 * size + 8 + 10 + (38 + 2) * size).toBeLessThanOrEqual(700);
    expect(3 * 0.55 * (size + 0.1) + 8 + 10 + (38 + 2) * (size + 0.1)).toBeGreaterThan(700);
  });

  it('keeps the line numbers’ own least width', () => {
    const size = fittingSize({ ...room, width: 400, digits: 1 });
    expect(1 * 0.55 * size + 8).toBeLessThan(20);
    expect(size).toBe(Math.floor(((400 - 10 - 20) / (38 + 2)) * 10) / 10);
  });

  it('stays between 8 and 32 px', () => {
    expect(fittingSize({ ...room, width: 100 })).toBe(8);
    expect(fittingSize({ ...room, width: 4000 })).toBe(32);
  });

  it('cannot swing: worked out again from what the new size shows, it goes one way and stays', () => {
    // gutters that keep 3 px and grow by 2.2 em with the text, measured at the size shown
    const next = (width: number, shown: number): number => fittingSize({ ...room, width, otherEm: (3 + 2.2 * shown) / shown });
    for (let width = 300; width <= 1600; width++) {
      for (const start of [8, 13, 32]) {
        const sizes = [start];
        for (let i = 0; i < 6; i++) sizes.push(next(width, sizes.at(-1)!));
        const steps = sizes.slice(2).map((s, i) => Math.sign(s - sizes[i + 1]!)).filter((d) => d !== 0);
        expect(new Set(steps).size, `${width} from ${start}: ${sizes.join(' ')}`).toBeLessThanOrEqual(1);
        expect(sizes.at(-1)).toBe(sizes.at(-2));
      }
    }
  });
});
