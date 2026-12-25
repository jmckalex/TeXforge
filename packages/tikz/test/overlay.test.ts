// beamer's overlay specifications, without TeX (overlay.ts): what a specification says with `+` and
// `.` counted as beamer counts them, the slides of each item of a picture, and the edit that sets or
// clears one in the manner it is written. The round trip: a specification set reads back as set,
// the text stays a picture the parser prints byte for byte, and clearing what was set gives the text
// it started from. Whether TeX puts each item on the slides said is the core's integration test
// (picture-routes.test.ts), with beamer.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyReplacements, flatItems, itemSlides, OVERLAY_MAX_SLIDES, overlayOf, overlaySignature, parsePicture, print, readSpec, setOverlay, slidesIn } from '../src/index.ts';
import { meetRanges, normalRanges } from '../src/overlay.ts';
import type { SlideRange } from '../src/overlay.ts';
import type { Item, Picture } from '../src/index.ts';

const pictureOf = (body: string): Picture => parsePicture(`\\begin{tikzpicture}\n${body}\n\\end{tikzpicture}`);
const items = (p: Picture): Item[] => flatItems(p.items).map((x) => x.item);
const head = (p: Picture, i: Item): string => p.text.slice(i.span.from, i.span.to);
const slides = (spec: string, pauses = 1, count = 5): number[] | null => {
  const r = readSpec(spec, pauses);
  return r.ranges ? slidesIn(r.ranges, count) : null;
};

describe('a specification', () => {
  it('reads numbers, ranges, open ranges and lists', () => {
    expect(slides('2-')).toEqual([2, 3, 4, 5]);
    expect(slides('1,3')).toEqual([1, 3]);
    expect(slides('-2')).toEqual([1, 2]);
    expect(slides('2-3,5')).toEqual([2, 3, 5]);
    expect(slides(' 2 - 3 ')).toEqual([2, 3]);
    expect(slides('*')).toEqual([1, 2, 3, 4, 5]);
  });
  it('counts + and . from the pause counter; a + adds one to it once', () => {
    expect(readSpec('+-', 3)).toEqual({ ranges: [[3, null]], plus: true });
    expect(readSpec('+(1)-', 3)).toEqual({ ranges: [[4, null]], plus: true });
    expect(readSpec('.-', 3)).toEqual({ ranges: [[2, null]], plus: false });
    expect(readSpec('.(1)', 3)).toEqual({ ranges: [[3, 3]], plus: false });
    expect(readSpec('+-+(2)', 1).plus).toBe(true);
  });
  it('keeps the presentation modes, leaves out the others, and an action hides nothing', () => {
    expect(slides('beamer:2')).toEqual([2]);
    expect(slides('presentation:3-|handout:1')).toEqual([3, 4, 5]);
    expect(slides('handout:1')).toEqual([1, 2, 3, 4, 5]);
    expect(slides('alert@2')).toEqual([1, 2, 3, 4, 5]);
  });
  it('says what is not beamer’s syntax', () => {
    const r = readSpec('two', 1);
    expect(r.ranges).toBeNull();
    expect(r.why).toMatch(/not an overlay specification/);
  });
});

describe("a picture's items", () => {
  const p = pictureOf(String.raw`  \draw (0,0) rectangle (2,1);
  \node<2-> at (1,0.5) {two};
  \draw<3>[red] (0,0) -- (2,1);
  \draw[blue]<1,3> (0,0) -- (1,1);
  \only<2>{\draw (0,0) -- (1,0);}
  \draw<+-> (0,0) -- (0,1);
  \draw<.-> (0,0) -- (0,2);
  \onslide<+->
  \uncover<3->{\node at (0,0) {x};}
  \draw (1,1) -- (2,2);
  \invisible<2>{\draw (3,3) circle (1);}
  \begin{scope}\pause \draw (4,4) -- (5,5); \end{scope}
  \draw (6,6) -- (7,7);
  \alt<2>{\draw (0,0) -- (1,2);}{\draw (0,0) -- (2,1);}`);
  it('are on the slides their specifications and those around them say', () => {
    const got = itemSlides(p, { count: 4, pauses: 1 }).map((x, i) => [head(p, items(p)[i]!).slice(0, 12), x.slides]);
    expect(got).toEqual([
      ['\\draw (0,0) ', [1, 2, 3, 4]],
      ['\\node<2-> at', [2, 3, 4]],
      ['\\draw<3>[red', [3]],
      ['\\draw[blue]<', [1, 3]],
      ['\\only<2>{\\dr', [2]],
      ['\\draw<+-> (0', [1, 2, 3, 4]],
      // . is the counter less one: the + before made it 2
      ['\\draw<.-> (0', [1, 2, 3, 4]],
      ['\\onslide<+->', [1, 2, 3, 4]],
      // from here on slides 2- (the \onslide<+-> with the counter at 2)
      ['\\uncover<3->', [3, 4]],
      ['\\draw (1,1) ', [2, 3, 4]],
      ['\\invisible<2', [3, 4]],
      ['\\begin{scope', [2, 3, 4]],
      ['\\pause', [2, 3, 4]],
      // the \pause in the scope: slides 4- to the scope's end
      ['\\draw (4,4) ', [4]],
      ['\\draw (6,6) ', [2, 3, 4]],
      // \alt is typeset on every slide (one argument or the other)
      ['\\alt<2>{\\dra', [2, 3, 4]],
    ]);
  });
  it('counts a \\pause of its own exactly, and a + after it', () => {
    const q = pictureOf('  \\pause\n  \\draw<+-> (0,0) -- (1,0);\n  \\draw<.-> (0,0) -- (0,1);');
    // the \pause itself on its group's slides, what follows from slide 2
    expect(itemSlides(q, { count: 3, pauses: 1 }).map((x) => x.slides)).toEqual([
      [1, 2, 3],
      [2, 3],
      [2, 3],
    ]);
  });
  it('starts the counter where the capture says', () => {
    const q = pictureOf('  \\draw<+-> (0,0) -- (1,0);\n  \\draw<+-> (0,0) -- (0,1);');
    expect(itemSlides(q, { count: 4, pauses: 2 }).map((x) => x.slides)).toEqual([
      [2, 3, 4],
      [3, 4],
    ]);
  });
  it('says why when it cannot tell', () => {
    const q = pictureOf('  \\only<2>{\\draw<+-> (0,0) -- (1,0);}\n  \\draw<+-> (0,0) -- (0,1);\n  \\draw[visible on=<2->] (0,0) -- (1,1);');
    const r = itemSlides(q, { count: 3, pauses: 1 });
    expect(r[0]!.slides).toEqual([2]);
    expect(r[1]!.slides).toBeNull();
    expect(r[1]!.why).toMatch(/\\only/);
    expect(r[2]!.slides).toBeNull();
    expect(r[2]!.why).toMatch(/option with an overlay specification/);
  });
  it('a frame of more slides than are listed: none told, at once; long specifications nested stay cheap', () => {
    const q = pictureOf('  \\draw<2-> (0,0) -- (1,0);\n  \\invisible<3>{\\draw (0,0) -- (0,1);}');
    const t0 = performance.now();
    const r = itemSlides(q, { count: 1e9, pauses: 0 });
    expect(r.map((x) => x.slides)).toEqual([null, null]);
    expect(r[0]!.why).toMatch(/more than 10000 slides/);
    expect(itemSlides(q, { count: OVERLAY_MAX_SLIDES, pauses: 0 })[0]!.slides).toHaveLength(OVERLAY_MAX_SLIDES - 1);
    // three \onslide covers nested, each listing 20000 single slides
    const spec = Array.from({ length: 20_000 }, (_, i) => String(i + 1)).join(',');
    const nested = pictureOf(`  \\onslide<${spec}>\n  \\begin{scope}\n  \\onslide<${spec}>\n  \\begin{scope}\n  \\onslide<${spec}>\n  \\draw<2,4> (0,0) -- (1,1);\n  \\end{scope}\n  \\end{scope}`);
    expect(itemSlides(nested, { count: 5, pauses: 0 }).at(-1)!.slides).toEqual([2, 4]);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
  it('ranges met in one pass: the same slides as each pair met', () => {
    const range = fc.tuple(fc.integer({ min: 0, max: 30 }), fc.option(fc.integer({ min: 0, max: 30 }), { nil: null })) as fc.Arbitrary<SlideRange>;
    fc.assert(
      fc.property(fc.array(range, { maxLength: 8 }), fc.array(range, { maxLength: 8 }), (a, b) => {
        const pairs: SlideRange[] = [];
        for (const [a0, a1] of a)
          for (const [b0, b1] of b) {
            const lo = Math.max(a0, b0);
            const hi = a1 === null ? b1 : b1 === null ? a1 : Math.min(a1, b1);
            if (hi === null || lo <= hi) pairs.push([lo, hi]);
          }
        const met = meetRanges(normalRanges(a), normalRanges(b));
        expect(slidesIn(met, 32)).toEqual(slidesIn(pairs, 32));
        expect(met.length).toBeLessThanOrEqual(a.length + b.length);
      }),
      { numRuns: 500 },
    );
  });
  it('reads the manner each is written in', () => {
    const q = pictureOf('  \\draw<2> (0,0);\n  \\draw[red]<2> (0,0);\n  \\only{\\draw (0,0);}<3>\n  \\onslide<2->\n  \\onslide<3>{\\draw (0,0);}\n  \\pause\n  \\foreach \\x in {1,2} \\draw (\\x,0) circle (1pt);');
    expect(items(q).map((i) => { const o = overlayOf(q.text, i); return [o.manner, o.command, o.text]; })).toEqual([
      ['statement', 'draw', '2'],
      ['statement', 'draw', '2'],
      ['command', 'only', '3'],
      ['cover', 'onslide', '2-'],
      ['command', 'onslide', '3'],
      ['cover', 'pause', null],
      ['none', 'foreach', null],
    ]);
  });
});

describe('setting and clearing a specification', () => {
  const p = pictureOf(String.raw`  \draw (0,0) rectangle (2,1);
  \node<2-> at (1,0.5) {two};
  \draw[red]<1,3> (0,0) -- (2,1);
  \only<2>{\draw (0,0) -- (1,0);}
  \only{\draw (0,0) -- (1,1);}<3>
  \uncover{\draw (0,0) -- (2,2);}
  \begin{scope}[blue] \draw (0,0); \end{scope}
  \pause`);
  const [plain, node, red, only, after, uncover, scope, , pause] = items(p);
  const edit = (i: Item, spec: string | null): string => {
    const r = setOverlay(p.text, i, spec);
    expect(r).not.toBeNull();
    const out = applyReplacements(p.text, r!);
    expect(print(parsePicture(out))).toBe(out);
    return out;
  };
  it('in the manner it is written', () => {
    expect(edit(plain!, '2-')).toContain('\\draw<2-> (0,0) rectangle (2,1);');
    expect(edit(node!, '3')).toContain('\\node<3> at (1,0.5) {two};');
    expect(edit(node!, null)).toContain('\\node at (1,0.5) {two};');
    expect(edit(red!, '2')).toContain('\\draw[red]<2> (0,0) -- (2,1);');
    expect(edit(red!, null)).toContain('\\draw[red] (0,0) -- (2,1);');
    expect(edit(only!, '1-2')).toContain('\\only<1-2>{\\draw (0,0) -- (1,0);}');
    expect(edit(after!, '4')).toContain('\\only{\\draw (0,0) -- (1,1);}<4>');
    expect(edit(after!, null)).toContain('\\only{\\draw (0,0) -- (1,1);}\n');
    expect(edit(uncover!, '2-')).toContain('\\uncover<2->{\\draw (0,0) -- (2,2);}');
  });
  it('nothing when nothing changes; null where no specification goes', () => {
    expect(setOverlay(p.text, node!, '2-')).toEqual([]);
    expect(setOverlay(p.text, plain!, null)).toEqual([]);
    expect(setOverlay(p.text, scope!, '2')).toBeNull();
    expect(setOverlay(p.text, pause!, '2')).toBeNull();
    for (const bad of ['2>', '<2', '2;', '{2}', '\\x', '', ' ', '2\n']) expect(setOverlay(p.text, node!, bad)).toBeNull();
  });
  it('round trip: what is set reads back, the text prints back, and clearing it gives the text it started from', () => {
    const spec = fc
      .array(fc.oneof(fc.integer({ min: 1, max: 9 }).map(String), fc.integer({ min: 1, max: 9 }).map((n) => `${n}-`), fc.integer({ min: 1, max: 9 }).map((n) => `-${n}`), fc.constantFrom('+-', '.-', '+(1)', 'alert@2', 'beamer:2')), { minLength: 1, maxLength: 3 })
      .map((a) => a.join(','));
    const settable = items(p).filter((i) => setOverlay(p.text, i, '1') !== null);
    expect(settable.length).toBe(7);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: settable.length - 1 }), spec, (k, s) => {
        const item = settable[k]!;
        const out = applyReplacements(p.text, setOverlay(p.text, item, s)!);
        const q = parsePicture(out);
        expect(print(q)).toBe(out);
        const again = items(q)[items(p).indexOf(item)]!;
        expect(overlayOf(out, again).text).toBe(s);
        // every other item as it was (the scope around it apart)
        const around = (x: Item): boolean => x.span.from <= item.span.from && item.span.to <= x.span.to;
        items(p).forEach((x, i) => !around(x) && expect(head(q, items(q)[i]!)).toBe(head(p, x)));
        // cleared: the text without one; for an item that had none, the text it started from
        const cleared = applyReplacements(out, setOverlay(out, again, null)!);
        if (overlayOf(p.text, item).text === null) expect(cleared).toBe(p.text);
        else expect(overlayOf(cleared, items(parsePicture(cleared))[items(p).indexOf(item)]!).text).toBeNull();
      }),
      { numRuns: 300 },
    );
  });
});

describe('the signature', () => {
  it('changes with a specification or a \\pause, not with coordinates or text', () => {
    const a = '\\begin{tikzpicture}\\draw<2> (0,0) -- (1,1); \\node {a};\\end{tikzpicture}';
    expect(overlaySignature(a.replace('(1,1)', '(2,2)').replace('{a}', '{b}'))).toBe(overlaySignature(a));
    expect(overlaySignature(a.replace('<2>', '<3>'))).not.toBe(overlaySignature(a));
    expect(overlaySignature(a.replace('\\node', '\\pause\\node'))).not.toBe(overlaySignature(a));
  });
});
