/**
 * SyncTeX by page (docs/08-preview.md §6). Unit tests on a hand-written sheet, then M5's gate 6
 * on the engine: the records split at each page hook of the preview run agree with the ordinary
 * run's .synctex, and forward search followed by inverse search returns the line it started from.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { forwardSearch, inverseSearch, RECORD, splitWholeSynctex, SyncSplitter } from '../../src/sync/index.ts';
import { columnOf } from '../../src/session/session.ts';
import { docFiles, latin1, ORDINARY, PREVIEW, runDoc, secondPass, type RunResult } from '../preview-fidelity/harness.ts';

const enc = new TextEncoder();
const BP = 65536 * (72.27 / 72); // scaled points per big point
const sp = (bp: number) => Math.round(bp * BP);

describe('SyncSplitter', () => {
  const head = 'SyncTeX Version:1\nInput:1:/p/./doc.tex\nOutput:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n';
  // One line of text from source line 5: "ab" ends at 30bp, a kern to 40bp, "cd" (line 6) to 60bp.
  const sheet = (n: number) =>
    `!100\n{${n}\n[1,9:0,0:${sp(612)},${sp(792)},0\n(1,5:${sp(10)},${sp(100)}:${sp(50)},${sp(8)},${sp(2)}\n` +
    `x1,5:${sp(30)},${sp(100)}\nk1,5:${sp(40)},${sp(100)}:${sp(10)}\nx1,6:${sp(60)},${sp(100)}\n)\n]\n!50\n}${n}\n`;

  it('turns a sheet into cells that tile each line, in points from the top left', () => {
    let text = head + sheet(1);
    const s = new SyncSplitter({ read: () => enc.encode(text) });
    const p = s.page(0);
    expect(p.files).toEqual(['/p/doc.tex']);
    const rec = Array.from(p.records, (v) => Math.round(v * 1000) / 1000);
    expect(rec).toEqual([
      10, 100, 20, 8, 2, 0, 5, -1, // "ab": from the hbox's left edge to the x record
      30, 100, 10, 8, 2, 0, 5, -1, // the kern
      40, 100, 20, 8, 2, 0, 6, -1, // "cd"
    ]);
    // An incomplete sheet is not taken; once complete it is.
    text += 'Input:2:/p/./b.tex\n' + sheet(2).slice(0, 30);
    expect(() => s.page(1)).toThrow(/no complete sheet/);
    const m = s.mark();
    text = head + sheet(1) + 'Input:2:/p/./b.tex\n' + sheet(2);
    expect(s.page(1).records.length).toBe(3 * RECORD);
    s.rollback(m);
    expect(s.pageCount).toBe(1);
    expect(s.page(1).index).toBe(1);
  });

  it('skips the sheets LuaTeX writes for form XObjects, between pages and inside a page\'s sheet', () => {
    // As LuaTeX numbers them, {k+1 … }k with k pages shipped so far: a form shipped before page 1
    // ({1 … }0), page 1 with a form shipped inside its sheet ({2 … }1, as pdf_end_page ships the
    // forms a page is the first to use), then a form between pages 1 and 2 ({2 … }1), then page 2.
    const form = (open: number, close: number) =>
      `{${open}\n(1,9:0,${sp(700)}:${sp(100)},${sp(100)},0\n[1,9:0,${sp(600)}:0,${sp(100)},0\n]\ng1,9:${sp(100)},${sp(700)}\n)\n}${close}\n`;
    const page1 = sheet(1).replace(/\]\n!50\n\}1\n$/, `]\n${form(2, 1)}!50\n}1\n`);
    const text = head + form(1, 0) + page1 + form(2, 1) + sheet(2);
    const s = new SyncSplitter({ read: () => enc.encode(text) });
    const plain = new SyncSplitter({ read: () => enc.encode(head + sheet(1)) }).page(0);
    expect(s.page(0).records).toEqual(plain.records);
    expect(s.page(1).records).toEqual(plain.records);
    expect(splitWholeSynctex(enc.encode(text)).length).toBe(2);
  });

  it('searches forward to merged rectangles and back to the line', () => {
    const p = splitWholeSynctex(enc.encode(head + sheet(1)))[0]!;
    const hits = forwardSearch([p], '/p/doc.tex', 5);
    expect(hits.map((h) => h.rect.map((v) => Math.round(v)))).toEqual([[10, 92, 40, 102]]);
    expect(inverseSearch(p, 25, 99)).toEqual({ file: '/p/doc.tex', line: 5 });
    expect(inverseSearch(p, 45, 99)).toEqual({ file: '/p/doc.tex', line: 6 });
    expect(inverseSearch(p, 300, 400)).toEqual({ file: '/p/doc.tex', line: 6 }); // nearest
    expect(forwardSearch([p], '/p/doc.tex', 7)[0]!.rect.map((v) => Math.round(v))).toEqual([40, 92, 60, 102]); // nearest line
  });

  it("with the cursor's column, the place it is typeset in comes first (a line broken across a page)", () => {
    // Line 9 ends page 0 (300 points wide) and begins page 1 (100 points wide); line 8 before it.
    const rec = (x: number, y: number, w: number, line: number) => [x, y, w, 8, 2, 0, line, -1];
    const p0 = { index: 0, files: ['/p/doc.tex'], records: Float32Array.from([...rec(72, 600, 300, 8), ...rec(72, 614, 300, 9)]) };
    const p1 = { index: 1, files: ['/p/doc.tex'], records: Float32Array.from([...rec(72, 100, 100, 9), ...rec(172, 100, 200, 10)]) };
    const pagesOf = (hs: { page: number }[]) => hs.map((h) => h.page);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9))).toEqual([0, 1]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9, 0.5))).toEqual([0, 1]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9, 0.8))).toEqual([1, 0]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9, 1))).toEqual([1, 0]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 8, 0.9))).toEqual([0]);
    // The column of an offset: blanks at either end of the line left out.
    const t = enc.encode('first\n  abcdefghij  \nlast');
    expect(columnOf(t, 8)).toBe(0);
    expect(columnOf(t, 13)).toBe(0.5);
    expect(columnOf(t, 18)).toBe(1);
    expect(columnOf(t, 2)).toBe(0.4);
    expect(columnOf(null, 2)).toBeUndefined();
  });
});

// ---------------------------------------------------------------- gate 6

const DOCS = ['text', 'math', 'figures'] as const;
const runs = new Map<string, { a: RunResult; b: RunResult; source: string[] }>();

beforeAll(async () => {
  for (const d of DOCS) {
    const files = await secondPass(docFiles(d));
    const a = await runDoc(files, { mode: ORDINARY, sync: true });
    const b = await runDoc(files, { mode: PREVIEW, store: true, sync: true });
    runs.set(d, { a, b, source: (files['doc.tex'] as string).split('\n') });
  }
}, 300_000);

describe('6. sync', () => {
  it.each(DOCS)('%s: the records split at each page hook are those of the ordinary run\'s .synctex', (d) => {
    const { a, b } = runs.get(d)!;
    const whole = splitWholeSynctex(a.out('doc.synctex')!);
    expect(b.syncAtPage.length).toBe(whole.length);
    expect(b.syncAtPage).toEqual(whole);
    // The files themselves differ only in form references (`f` records name a form by object
    // number, and preview mode numbers objects differently once fonts are written early).
    const la = latin1(a.out('doc.synctex')!).split('\n'), lb = latin1(b.out('doc.synctex')!).split('\n');
    expect(lb.length).toBe(la.length);
    const differ = la.flatMap((l, i) => (l === lb[i] ? [] : [[l, lb[i]!]]));
    for (const [x, y] of differ) {
      expect(x).toMatch(/^f\d+:/);
      expect(y!.replace(/^f\d+/, '')).toBe(x!.replace(/^f\d+/, ''));
    }
  });

  it.each(DOCS)('%s: forward search then inverse search returns the line, for every line typeset as text', (d) => {
    const { b, source } = runs.get(d)!;
    const pages = b.syncAtPage;
    const file = '/p/doc.tex';
    let tried = 0, back = 0;
    const failures: string[] = [], skipped: number[] = [];
    for (let line = 1; line <= source.length; line++) {
      // The set: lines with at least one record that has an area (something one can click on).
      const clickable = pages.some((p) => {
        const ref = p.files.indexOf(file);
        for (let i = 0; i < p.records.length; i += RECORD) {
          if (p.records[i + 5] === ref && p.records[i + 6] === line && p.records[i + 2]! > 0 && p.records[i + 3]! + p.records[i + 4]! > 0) return true;
        }
        return false;
      });
      if (!clickable) continue;
      tried++;
      const hit = forwardSearch(pages, file, line)[0]!;
      const inv = inverseSearch(pages[hit.page]!, (hit.rect[0] + hit.rect[2]) / 2, (hit.rect[1] + hit.rect[3]) / 2);
      if (inv?.file === file && inv.line === line) back++;
      else if (d === 'figures') skipped.push(line);
      else failures.push(`${line} -> ${inv?.line}`);
    }
    console.log(`[gate 6] ${d}: ${back} of ${tried} lines come back${skipped.length ? `; not: ${skipped.join(', ')}` : ''}`);
    expect(failures).toEqual([]);
    expect(tried).toBeGreaterThan(d === 'figures' ? 10 : 15);
    if (d === 'figures') {
      // A TikZ picture is one box: its drawing commands' records coincide, so a click inside the
      // picture cannot tell \shade from \shade. Every line of the text around it comes back.
      for (const l of skipped) expect(source[l - 1]).toMatch(/^\s*\\(shade|fill|draw|node)\b/);
    }
  });
});
