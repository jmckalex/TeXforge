/**
 * Scroll anchoring under page-count changes (docs/08 §4): by source position through the sync
 * records when they are there, by page and fraction otherwise.
 */
import { describe, expect, it } from 'vitest';
import type { FileId, Version } from '@texforge/protocol';
import { captureAnchor, restoreAnchor } from '../src/viewer/anchor.ts';
import { computeLayout, type Layout } from '../src/viewer/layout.ts';
import { DocumentModel } from '../src/viewer/model.ts';
import { fakePage, fakeSync, invalidated } from './viewer-helpers.ts';

const LINES_PER_PAGE = 40;
const LINE_HEIGHT = 17;
const TOP = 72;

/** Lines `first` … on a page, one per record. */
const linesFrom = (first: number): Array<[number, number, number]> => Array.from({ length: LINES_PER_PAGE }, (_, k) => [first + k, TOP + k * LINE_HEIGHT, LINE_HEIGHT * 0.9]);

/** A document of `count` pages; page i shows source lines firstLine(i)…; epoch `epoch`. */
function load(model: DocumentModel, count: number, epoch: number, firstLine: (i: number) => number, from = 0, sync = true): void {
  model.apply(invalidated(epoch, from, count));
  for (let i = from; i < count; i++) {
    const p = fakePage(i, epoch, { content: `lines from ${firstLine(i)}` });
    p.versions = { 'main.tex': epoch };
    model.apply(p);
    if (sync) model.apply(fakeSync(i, epoch, linesFrom(firstLine(i))));
  }
}

const layoutOf = (model: DocumentModel, zoom = 1): Layout =>
  computeLayout({ count: model.count, size: (i) => model.page(i)?.geometry ?? { width: 595, height: 842 }, zoom, dpr: 2, viewportWidth: 900 });

describe('scroll anchoring', () => {
  it('pages inserted before the viewport: the same source line stays at the top', () => {
    const model = new DocumentModel();
    load(model, 60, 1, (i) => 1 + i * LINES_PER_PAGE);
    const before = layoutOf(model);
    const y = before.box(30).y + (TOP + 10 * LINE_HEIGHT + 4) * before.zoom;
    const anchor = captureAnchor(before, model, y)!;
    expect(anchor.page).toBe(30);
    expect(anchor.source?.line).toBe(1 + 30 * LINES_PER_PAGE + 10);

    // An edit on page 1 adds a page's worth of text: everything after moves one page down, and
    // the source lines after the insertion are 40 further on.
    const inserted = LINES_PER_PAGE;
    const moved = (i: number): number => (i <= 1 ? 1 + i * LINES_PER_PAGE : 1 + (i - 1) * LINES_PER_PAGE + inserted);
    load(model, 61, 2, (i) => (i === 2 ? 1 + LINES_PER_PAGE + inserted / 2 : moved(i)), 1);
    const after = layoutOf(model);
    const mapLine = (_f: FileId, line: number, from: Version | undefined, to: Version | undefined): number => (from === 1 && to === 2 && line > 2 * LINES_PER_PAGE ? line + inserted : line);
    const r = restoreAnchor(anchor, after, model, mapLine)!;
    expect(r.bySource).toBe(true);
    // The line is now on page 31, at the same place on the page.
    expect(r.y).toBeCloseTo(after.box(31).y + (TOP + 10 * LINE_HEIGHT + 4) * after.zoom, 5);
  });

  it('pages removed before the viewport: the line is found on an earlier page', () => {
    const model = new DocumentModel();
    load(model, 60, 1, (i) => 1 + i * LINES_PER_PAGE);
    const before = layoutOf(model);
    const anchor = captureAnchor(before, model, before.box(40).y + 200)!;
    // Two pages' worth of text deleted on page 3: page i ≥ 3 now shows what page i + 2 showed.
    load(model, 58, 2, (i) => (i < 3 ? 1 + i * LINES_PER_PAGE : 1 + (i + 2) * LINES_PER_PAGE), 3);
    const after = layoutOf(model);
    const r = restoreAnchor(anchor, after, model)!;
    expect(r.bySource).toBe(true);
    expect(r.y).toBeCloseTo(after.box(38).y + 200, 5);
  });

  it('without sync records the page and the fraction of it are kept', () => {
    const model = new DocumentModel();
    load(model, 60, 1, (i) => 1 + i * LINES_PER_PAGE, 0, false);
    const before = layoutOf(model);
    const y = before.box(30).y + before.box(30).height * 0.37;
    const anchor = captureAnchor(before, model, y)!;
    expect(anchor.source).toBeNull();
    load(model, 61, 2, (i) => 1 + i * LINES_PER_PAGE, 1, false);
    const after = layoutOf(model);
    const r = restoreAnchor(anchor, after, model)!;
    expect(r.bySource).toBe(false);
    expect(r.y).toBeCloseTo(after.box(30).y + after.box(30).height * 0.37, 5);
  });

  it('records that have not arrived yet: page and fraction now, the source line once they come', () => {
    const model = new DocumentModel();
    load(model, 60, 1, (i) => 1 + i * LINES_PER_PAGE);
    const before = layoutOf(model);
    const anchor = captureAnchor(before, model, before.box(20).y + 300)!;
    // New epoch from page 0: the pages come, their records trail.
    model.apply(invalidated(2, 0, 61));
    for (let i = 0; i < 61; i++) model.apply(fakePage(i, 2, { content: `v2 ${i}` }));
    const after = layoutOf(model);
    const first = restoreAnchor(anchor, after, model)!;
    expect(first.bySource).toBe(false);
    for (let i = 0; i < 61; i++) model.apply(fakeSync(i, 2, linesFrom(i === 0 ? 1 : 1 + (i - 1) * LINES_PER_PAGE)));
    const second = restoreAnchor(anchor, layoutOf(model), model)!;
    expect(second.bySource).toBe(true);
    expect(second.y).toBeCloseTo(after.box(21).y + 300, 5);
  });

  it('the document shrinks past the anchor: the last page', () => {
    const model = new DocumentModel();
    load(model, 60, 1, (i) => 1 + i * LINES_PER_PAGE, 0, false);
    const anchor = captureAnchor(layoutOf(model), model, layoutOf(model).box(50).y + 10)!;
    model.apply(invalidated(2, 10, 20));
    const after = layoutOf(model);
    const r = restoreAnchor(anchor, after, model)!;
    expect(r.y).toBeGreaterThanOrEqual(after.box(19).y);
    expect(r.y).toBeLessThanOrEqual(after.height);
  });

  it('a zoom change keeps the page and the place on it', () => {
    const model = new DocumentModel();
    load(model, 60, 1, (i) => 1 + i * LINES_PER_PAGE);
    const before = layoutOf(model, 1);
    const anchor = captureAnchor(before, model, before.box(12).y + 250)!;
    const after = layoutOf(model, 1.5);
    const r = restoreAnchor(anchor, after, model)!;
    expect(r.y).toBeCloseTo(after.box(12).y + 250 * 1.5, 0);
  });

  it('a source line with boxes at several heights: the box the anchor was taken from, so an unchanged page restores to the same place', () => {
    const model = new DocumentModel();
    load(model, 10, 1, (i) => 1 + i * LINES_PER_PAGE);
    // Page 4: line 500 as a line of text at 100 pt and again below a figure at 696 pt; lines 501-502 after it.
    model.apply(fakeSync(4, 1, [[499, 72, 15], [500, 100, 20], [500, 696, 20], [501, 720, 15], [502, 737, 15]]));
    const layout = layoutOf(model);
    for (const py of [130, 526, 700, 710]) {
      const y = layout.box(4).y + py * layout.zoom;
      const anchor = captureAnchor(layout, model, y)!;
      expect(restoreAnchor(anchor, layout, model)!.y, `top edge at ${py} pt`).toBeCloseTo(y, 6);
    }
    // Lines inserted above on the same page move the line's boxes down 17 pt: the lower box is still the one.
    const anchor = captureAnchor(layout, model, layout.box(4).y + 700 * layout.zoom)!;
    expect(anchor.source).toMatchObject({ line: 500, top: 696 });
    model.apply(fakeSync(4, 1, [[499, 72, 15], [500, 117, 20], [500, 713, 20], [501, 737, 15], [502, 754, 15]]));
    expect(restoreAnchor(anchor, layout, model)!.y).toBeCloseTo(layout.box(4).y + 717 * layout.zoom, 4);
  });

  it('records without a source line (a running head, line 0) are not an anchor: the text below is', () => {
    const model = new DocumentModel();
    load(model, 10, 1, (i) => 1 + i * LINES_PER_PAGE);
    model.apply(fakeSync(4, 1, [[0, 40, 12], ...linesFrom(161)]));
    const layout = layoutOf(model);
    const anchor = captureAnchor(layout, model, layout.box(4).y + 45 * layout.zoom)!;
    expect(anchor.source).toMatchObject({ line: 161 });
  });
});
