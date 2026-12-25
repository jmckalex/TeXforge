/** The picture window's dividers (src/picture/dividers.ts): the sizes they allow and what they read back. */
import { describe, expect, test } from 'vitest';
import { clampSide, clampSource, SIDE, SOURCE, storedSize } from '../src/picture/dividers.ts';

describe('the picture window’s dividers', () => {
  test('the side panel: between its least and most, and never taking the canvas’s room', () => {
    expect(clampSide(400, 1300)).toBe(400);
    expect(clampSide(100, 1300)).toBe(SIDE.least);
    expect(clampSide(2000, 1300)).toBe(SIDE.most);
    // a narrow window: the canvas keeps its least width
    expect(clampSide(600, 900)).toBe(900 - SIDE.canvasLeast);
    // narrower still: the side's least wins
    expect(clampSide(600, 400)).toBe(SIDE.least);
    expect(clampSide(300.6, 1300)).toBe(301);
  });

  test('the source pane: at least a few lines, and the canvas keeps its least height', () => {
    expect(clampSource(300, 800)).toBe(300);
    expect(clampSource(10, 800)).toBe(SOURCE.least);
    expect(clampSource(790, 800)).toBe(800 - SOURCE.canvasLeast);
    expect(clampSource(500, 150)).toBe(SOURCE.least);
  });

  test('a stored size is a whole number of pixels, or nothing', () => {
    expect(storedSize('360')).toBe(360);
    expect(storedSize(null)).toBeNull();
    expect(storedSize('')).toBeNull();
    expect(storedSize('12.5')).toBeNull();
    expect(storedSize('-4')).toBeNull();
    expect(storedSize('1e9')).toBeNull();
  });
});

describe('the Inspector’s divider', () => {
  test('the Inspector at least its least height, and the structure list keeps a few rows', async () => {
    const { clampInspector, INSPECTOR } = await import('../src/picture/dividers.ts');
    expect(clampInspector(300, 700)).toBe(300);
    expect(clampInspector(20, 700)).toBe(INSPECTOR.least);
    expect(clampInspector(690, 700)).toBe(700 - INSPECTOR.listLeast);
    expect(clampInspector(300, 100)).toBe(INSPECTOR.least);
  });
});
