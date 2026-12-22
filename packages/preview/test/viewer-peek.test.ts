/**
 * A citation's hover preview (viewer/peek.ts) finds the bibliography entry by its destination and
 * shows it up to the next entry, whichever package named the entries: natbib's `cite.<key>`,
 * biblatex's `cite.<refsection>@<key>`, the citation-style-language package's
 * `cite<refsection>.<key>`. The controller is a stand-in: a page of references (the numbers of
 * viewer-crop.test.ts's made-up bibliography page) and a table of destinations; the part the
 * preview would draw is what it asks the controller to draw.
 */

import { describe, expect, it } from 'vitest';
import type { Page } from '@texforge/protocol';
import { CROP_PAD, isEntryName, kindOfName, namesEntry, type Rect } from '../src/viewer/crop.ts';
import type { ViewerController } from '../src/viewer/controller.ts';
import type { HeldPage } from '../src/viewer/model.ts';
import { Peek, type PeekRequest } from '../src/viewer/peek.ts';

describe('bibliography entries’ destination names', () => {
  it('natbib’s, biblatex’s and the citation-style-language package’s', () => {
    for (const n of ['cite.knuth', 'cite.0@knuth', 'cite0.knuth', 'cite12.Adams:2000', 'cite.a.b']) expect(isEntryName(n), n).toBe(true);
    for (const n of ['citeX.knuth', 'cite', 'page.2', 'section.1', 'Doc-Start', 'excite.knuth']) expect(isEntryName(n), n).toBe(false);
    expect(kindOfName('cite0.knuth')).toBe('cite');
    expect(kindOfName('cite.0@knuth')).toBe('cite');
  });

  it('the entry of a key', () => {
    expect(namesEntry('cite.knuth', 'knuth')).toBe(true);
    expect(namesEntry('cite.0@knuth', 'knuth')).toBe(true);
    expect(namesEntry('cite0.knuth', 'knuth')).toBe(true);
    expect(namesEntry('cite3.Adams:2000', 'Adams:2000')).toBe(true);
    // keys with dots and at signs
    expect(namesEntry('cite0.Gamma.2023', 'Gamma.2023')).toBe(true);
    expect(namesEntry('cite0.a+b@2021', 'a+b@2021')).toBe(true);
    expect(namesEntry('cite.2@a+b@2021', 'a+b@2021')).toBe(true);
    // another key, or not an entry
    expect(namesEntry('cite0.knuth84', 'knuth')).toBe(false);
    expect(namesEntry('cite0.knuth', 'knut')).toBe(false);
    expect(namesEntry('cite.0@knuth', '0@knut')).toBe(false);
    expect(namesEntry('page.knuth', 'knuth')).toBe(false);
  });
});

// A page of references (US letter) set as APA's CSL style sets them (`entry-spacing="0"`): no
// space between entries, so only the next entry's destination tells where one ends. Display
// points: its text lines as MuPDF finds them.
const PAGE = { width: 612, height: 792, box: [0, 0, 612, 792] as [number, number, number, number], rotate: 0 as const };
const BIB_LINES: Rect[] = [
  [133.8, 124.8, 209.3, 137.5], // References
  [133.8, 149.7, 477.5, 158.6], // Knuth …
  [148.2, 161.6, 450.6, 170.5],
  [133.8, 173.6, 477.5, 182.5], // Lamport …
  [148.2, 185.5, 300.1, 194.4],
  [133.8, 197.5, 351.2, 206.4], // Someone Else …
  [148.2, 209.4, 420, 218.3],
  [303.1, 695.7, 308.1, 704.6], // page number
];
// The entries' points: hyperref raises each anchor a line above its entry's first baseline.
const ENTRIES: Array<[string, number]> = [
  ['knuth', 140.6],
  ['lamport', 168],
  ['else', 192],
];
// Lamport's two lines, with white around them halfway to the lines above and below.
const LAMPORT: Rect = [133.8 - CROP_PAD, 173.6 - (173.6 - 170.5) / 2, 477.5 + CROP_PAD, 194.4 + (197.5 - 194.4) / 2];

/** A controller with one page of references (page 1; page 0 before it) and the destinations `names(key)` gives each entry. */
function stand(names: (key: string) => string): { controller: ViewerController; drawn: Rect[] } {
  const held = (index: number): HeldPage => ({ index, page: { index, label: String(index + 1), versions: {} } as unknown as Page, epoch: 1, version: 1, geometry: PAGE, sync: null, error: null });
  const pages = [held(0), held(1)];
  const destinations = new Map<string, { page: number; x: number; y: number }>([['page.1', { page: 0, x: 101.9, y: 90.9 }], ['page.2', { page: 1, x: 101.9, y: 90.9 }]]);
  for (const [key, y] of ENTRIES) destinations.set(names(key), { page: 1, x: 133.768, y });
  const drawn: Rect[] = [];
  const controller = {
    model: { pages: () => pages[Symbol.iterator](), page: (i: number) => pages[i] },
    destination: (n: string) => destinations.get(n),
    destinations: () => destinations,
    textOf: async (i: number) => (i === 1 ? BIB_LINES.map((bbox) => ({ bbox })) : []),
    // what would be drawn; no bitmap (no DOM here): the answer is then 'not-found'
    drawCrop: async (_page: number, rect: Rect) => {
      drawn.push(rect);
      return null;
    },
  } as unknown as ViewerController;
  return { controller, drawn };
}

/** The editor's request for a citation of `key` (pane.ts `#referencePreview`). */
const citation = (key: string): PeekRequest => ({ kind: 'cite', names: [`cite.${key}`], citeKey: key, zoom: 1, maxWidth: 1000, maxHeight: 1000 });

function near(got: Rect | undefined, want: Rect): void {
  expect(got).toBeDefined();
  got!.forEach((v, i) => expect(v, `[${i}] of ${JSON.stringify(got)}`).toBeCloseTo(want[i]!, 1));
}

describe('a citation’s hover preview: the entry, up to the next', () => {
  for (const [what, names] of [
    ['natbib (cite.<key>)', (k: string) => `cite.${k}`],
    ['biblatex (cite.0@<key>)', (k: string) => `cite.0@${k}`],
    ['the citation-style-language package (cite0.<key>)', (k: string) => `cite0.${k}`],
    ['the citation-style-language package in a \\refsection (cite2.<key>)', (k: string) => `cite2.${k}`],
  ] as const) {
    it(what, async () => {
      const { controller, drawn } = stand(names);
      await new Peek(controller, { dpr: () => 1 }).peek(citation('lamport'));
      expect(drawn.length, 'the entry found').toBe(1);
      // the second entry's lines, not the third's
      near(drawn[0], LAMPORT);
    });
  }

  it('the citation-style-language package’s entry asked for by its own name ends at the next entry too', async () => {
    const { controller, drawn } = stand((k) => `cite0.${k}`);
    await new Peek(controller, { dpr: () => 1 }).peek({ kind: 'cite', names: ['cite0.lamport'], zoom: 1, maxWidth: 1000, maxHeight: 1000 });
    near(drawn[0], LAMPORT);
  });

  it('a key with no entry: nothing drawn', async () => {
    const { controller, drawn } = stand((k) => `cite0.${k}`);
    const a = await new Peek(controller, { dpr: () => 1 }).peek(citation('lamp'));
    expect(a).toEqual({ ok: false, reason: 'not-found' });
    expect(drawn).toEqual([]);
  });
});
