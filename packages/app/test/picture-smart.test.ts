// The window's smart guides (src/picture/smart.ts): a guide beside the grid's own line loses to it,
// and a dragged point's item guides it only by its other points. The second on a picture typeset by
// TeXforge's pdfTeX (packages/tikz/test/typeset.ts; needs MPTIKZ_DIR, else skipped).
import { describe, expect, it } from 'vitest';
import { parsePicture, type GuideItem, type ItemMatch } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import { itemsOf, matchesFor, typesetOf } from '../src/picture/model.ts';
import { chooseMove, guideItemsOf } from '../src/picture/smart.ts';
import { outlineBox } from '../src/picture/transform-hands.ts';

const CM = 72.27 / 2.54;

describe('smart guides', () => {
  it('the grid wins where a guide would put the point less than a pixel from its line', () => {
    // another item's point at x = 5.01, the grid's line at 5: the pointer between them
    const items: GuideItem[] = [{ id: 1, points: [[5.01 * CM, 60]] }];
    const raw: [number, number] = [5.005 * CM, 0];
    const grid: [number, number] = [5 * CM, 0];
    const exact = chooseMove(items, { point: [0, 0] }, raw, grid, { ptPerPx: 1, on: true, exact: true });
    expect(exact.delta[0]).toBeCloseTo(5 * CM, 6);
    expect(exact.used).toEqual([]);
    // no grid snap: the guide still lines it up
    expect(chooseMove(items, { point: [0, 0] }, raw, raw, { ptPerPx: 1, on: true }).delta[0]).toBeCloseTo(5.01 * CM, 6);
    // a guide clearly off the grid's line (1.3 against 1.25, several pixels) goes before the grid
    const off = chooseMove([{ id: 1, points: [[1.3 * CM, 60]] }], { point: [0, 0] }, [1.28 * CM, 0], [1.25 * CM, 0], { ptPerPx: 0.5, on: true, exact: true });
    expect(off.delta[0]).toBeCloseTo(1.3 * CM, 6);
  });

  it('the grid wins where the drag itself is on its line, a guide a few pixels off notwithstanding', () => {
    // a block dragged exactly one unit right: a guide 0.11 above (3 pt, 3 px at 1 pt to the px) is near enough to catch it
    const items: GuideItem[] = [{ id: 1, points: [[40, 0.11 * CM]] }];
    const on = chooseMove(items, { point: [0, 0] }, [1 * CM, 0.2], [1 * CM, 0], { ptPerPx: 1, on: true, exact: true });
    expect(on.delta).toEqual([1 * CM, 0]);
    expect(on.used).toEqual([]);
    // the pointer two pixels off the line: the guide
    const near = chooseMove(items, { point: [0, 0] }, [1 * CM, 2], [1 * CM, 0], { ptPerPx: 1, on: true, exact: true });
    expect(near.delta[1]).toBeCloseTo(0.11 * CM, 6);
  });

  it.skipIf(!available())('a dragged node’s own box and centre before the drag guide nothing', async () => {
    const pic = '\\begin{tikzpicture}\n  \\node[draw] (a) at (4.6,0) {wide words};\n  \\draw (0,3) -- (1,3.5);\n\\end{tikzpicture}';
    const paper = `\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n${pic}\n\\end{document}\n`;
    const from = paper.indexOf(pic);
    const r = await typesetPicture(paper, { from, to: from + pic.length });
    const t = typesetOf(pic, new TextEncoder().encode(r.capture), [0, 0, 200, 200]);
    const parsed = parsePicture(pic);
    const matches = matchesFor(parsed, t);
    const entries = itemsOf(parsed).flatMap((x, i): Array<[number, ItemMatch]> => (matches.get(x.item) ? [[i, matches.get(x.item)!]] : []));
    const node = entries[0]![1];
    const at = node.vertices.find((v) => v.role === 'at')!.canvas;
    const box = outlineBox(node)!;
    // the node's centre dragged to just beside where its own right edge was
    const raw: [number, number] = [box[2] - at[0] + 0.5, 0];
    const items = guideItemsOf(entries, new Set(), { index: 0, point: at });
    expect(items[0]!.box).toBeUndefined();
    expect(items[0]!.points).toEqual([]);
    const choice = chooseMove(items, { point: at }, raw, raw, { ptPerPx: 1, on: true });
    expect(choice.used).toEqual([]);
    expect(choice.delta).toEqual(raw);
    // the other item still guides: its end's level
    expect(items[1]!.points!.length).toBe(2);
  });
});
