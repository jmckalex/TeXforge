// The picture session on the routes of stage 8b (docs/22 §8 "Stage 8b, as built"), each on a
// made-up paper of corpus/tikz-pictures/routes whose golden report is checked on the way:
//
// - beamer: a picture in a frame and one in a fragile frame. The frame's slide count comes after
//   the first result (`picture-slides`, the run read on to the frame's end) and with every later
//   one; the items' slides (packages/tikz `itemSlides`) are what TeX typesets on each slide (the
//   oracle: an item with a specification of its own has a captured statement on its slides and on
//   no other); slide 2's page differs from slide 1's only where the items of one and not the other
//   are; a slide past the count is missing, with the count; opened from the paper as booted.
// - plain TeX: `\tikzpicture … \endtikzpicture` with pdfTeX and with plain LuaTeX (the same report).
// - the latex route: the picture's page is a one-page PDF made by dvips and Ghostscript, its
//   MediaBox the capture's box to Ghostscript's hundredth of a point, and the picture placed on it as
//   pdfLaTeX places it (measured: the red disc's pixels).
//
// LuaTeX holds the LuaTeX test lock. The latex route is skipped without a pdfTeX that hands its DVI
// pages over or without a converter (the session's own, else TeX Live's dvips and gs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName, Page, PdfObject, PictureLink, PictureResult, PictureSlidesMessage, SessionMessage } from '@texforge/protocol';
import { flatItems, formatReport, foundBlock, itemSlides, markPicture, matchPicture, parsePicture, picturesIn, readCapture, reportPicture } from '@texforge/tikz';
import type { PictureReport } from '@texforge/tikz';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { engineHandsDvi } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { dvipsUnavailable } from '../../src/dvips/index.ts';
import type { DvipsFactory } from '../../src/session/dvips-route.ts';
import { PictureSession } from '../../src/picture/session.ts';
import type { PictureSessionOptions } from '../../src/picture/session.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import { nativeDvips, nativeDvipsAvailable } from './native-dvips.ts';
import { bundleDoc, openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-routes-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const ROUTES = path.resolve(__dirname, '../../../../corpus/tikz-pictures/routes');
const base = defaultResources();
const handsDvi = fs.existsSync(path.join(base.engineDir, 'tfpdftex.wasm')) && engineHandsDvi(base.engineDir);
const wasmDvips = process.env.TEXFORGE_DVIPS_TEST !== 'native' && dvipsUnavailable(base) === null;
const haveConverter = wasmDvips || nativeDvipsAvailable();
const CM = 28.45274;
const BP = 72 / 72.27;

type Message = SessionMessage | PictureResult | PictureLink | PictureSlidesMessage;
interface Pic {
  session: PictureSession;
  messages: Message[];
  shared: Map<number, PdfObject>;
  log: string[];
  drive(): Promise<void>;
  results(): PictureResult[];
  pages(): Page[];
  slides(): PictureSlidesMessage[];
}

function project(name: string, paper: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROUTES, paper), path.join(dir, 'main.tex'));
  return dir;
}

function openPicture(parent: Opened, at: number, o: PictureSessionOptions & { slide?: number } = {}): Pic {
  const messages: Message[] = [];
  const shared = new Map<number, PdfObject>();
  const log: string[] = [];
  const session = new PictureSession(
    {
      emit: (m) => {
        messages.push(m as Message);
        if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
      },
      cacheDir: scratch,
    },
    parent.session,
    { autoRun: false, log: (l) => log.push(l), ...o },
  );
  session.receive({ type: 'picture-open', file: 'main.tex', version: 1, at, ...(o.slide ? { slide: o.slide } : {}) });
  const drive = async () => {
    for (let i = 0; i < 1_000_000; i++) {
      if (i % 50 === 49) await new Promise((r) => setImmediate(r));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((r) => setTimeout(r, Math.max(0, s.wakeAt! - parent.session.clock.now())));
        continue;
      }
      return;
    }
  };
  return {
    session,
    messages,
    shared,
    log,
    drive,
    results: () => messages.filter((m): m is PictureResult => m.type === 'picture'),
    pages: () => messages.filter((m): m is Page => m.type === 'page'),
    slides: () => messages.filter((m): m is PictureSlidesMessage => m.type === 'picture-slides'),
  };
}

/** Open, drive to the first result (and what follows it); ms from the open to the result. */
async function opened(parent: Opened, at: number, o: PictureSessionOptions & { slide?: number } = {}): Promise<{ p: Pic; r: PictureResult; ms: number }> {
  const t0 = performance.now();
  const p = openPicture(parent, at, o);
  let ms = 0;
  const seen = p.messages.push.bind(p.messages);
  p.messages.push = (...m: Message[]) => {
    if (!ms && m.some((x) => x.type === 'picture')) ms = performance.now() - t0;
    return seen(...m);
  };
  await p.drive();
  return { p, r: p.results().at(-1)!, ms };
}

/** Ask for `slide` with the same text (a new id); the result. */
async function onSlide(p: Pic, text: string, id: number, slide: number): Promise<PictureResult> {
  p.session.receive({ type: 'picture-text', id, text, slide });
  await p.drive();
  const r = p.results().at(-1)!;
  expect(r.id).toBe(id);
  return r;
}

interface Raster {
  w: number;
  h: number;
  px: Uint8ClampedArray;
}

function raster(doc: mupdf.Document): Raster {
  try {
    const pg = doc.loadPage(0);
    const pix = pg.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
    const r = { w: pix.getWidth(), h: pix.getHeight(), px: pix.getPixels().slice() };
    pix.destroy();
    pg.destroy();
    return r;
  } finally {
    doc.destroy();
  }
}

/** The picture's last page, rasterised at 144 dpi (objects pages assembled; a PDF file opened). */
function render(p: Pic): Raster {
  const m = p.pages().at(-1)!;
  if (m.output.kind === 'pdf-file') return raster(mupdf.Document.openDocument(m.output.bytes, 'application/pdf'));
  return raster(bundleDoc(m.output as PdfObjectsOutput, p.shared));
}

const sameRaster = (a: Raster, b: Raster): boolean => a.w === b.w && a.h === b.h && a.px.every((v, i) => v === b.px[i]);

/** The pixels where two rasters of one size differ: [x, y], top left. */
function differing(a: Raster, b: Raster): Array<[number, number]> {
  expect([a.w, a.h]).toEqual([b.w, b.h]);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < a.px.length; i += 3) if (a.px[i] !== b.px[i] || a.px[i + 1] !== b.px[i + 1] || a.px[i + 2] !== b.px[i + 2]) out.push([(i / 3) % a.w, Math.floor(i / 3 / a.w)]);
  return out;
}

/** A rectangle of a picture (pt, TikZ's coordinates) in pixels, the picture's lower left at `origin` (pt). */
function rect(r: Raster, origin: [number, number], heightPt: number, cx: number, cy: number, rx: number, ry: number): [number, number, number, number] {
  const s = 2 * BP;
  return [(cx - rx - origin[0]) * s, (heightPt - (cy + ry - origin[1])) * s, (cx + rx - origin[0]) * s, (heightPt - (cy - ry - origin[1])) * s];
}

const inRect = ([x, y]: [number, number], [x0, y0, x1, y1]: number[]): boolean => x >= x0! && x <= x1! && y >= y0! && y <= y1!;

/** The pixels' bounding box (px) of those `test` holds. */
function boxOf(r: Raster, test: (rgb: [number, number, number]) => boolean): [number, number, number, number] | null {
  let b: [number, number, number, number] | null = null;
  for (let i = 0; i < r.px.length; i += 3) {
    if (!test([r.px[i]!, r.px[i + 1]!, r.px[i + 2]!])) continue;
    const x = (i / 3) % r.w;
    const y = Math.floor(i / 3 / r.w);
    b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
  }
  return b;
}

/** Each picture's report from the session's capture (a block as the finder says); with slides for a frame's. */
function reportOf(paper: string, results: Array<PictureResult | null>): string {
  const reports: PictureReport[] = [];
  const extra: string[] = [];
  picturesIn(paper).forEach((f, i) => {
    const block = foundBlock(f);
    const r = results[i];
    if (block || !r) {
      reports.push(reportPicture(i + 1, f, paper.slice(f.from, f.to), null, block ?? { code: 'not-a-picture', text: 'no result' }));
      return;
    }
    const pic = parsePicture(paper.slice(f.from, f.to));
    reports.push(reportPicture(i + 1, f, pic.text, matchPicture(pic, markPicture(pic), readCapture(r.capture!))));
    if (r.slides) extra.push(`picture ${i + 1}: slide ${r.slides.slide} of ${r.slides.count}; items on slides: ${r.slides.items!.map((x) => (x.slides ? x.slides.join(',') : `? ${x.why}`)).join(' | ')}`);
  });
  return formatReport(reports, { items: true }) + extra.map((l) => `${l}\n`).join('');
}

function golden(name: string, text: string): void {
  const file = path.join(ROUTES, name);
  if (process.env.TIKZ_GOLDEN === 'write') fs.writeFileSync(file, text);
  expect(text).toBe(fs.readFileSync(file, 'utf8'));
}

const at = (paper: string, n: number): number => picturesIn(paper)[n - 1]!.from + 3;
const textOf = (paper: string, n: number): string => {
  const f = picturesIn(paper)[n - 1]!;
  return paper.slice(f.from, f.to);
};

describe('the picture session in a beamer frame', () => {
  const paper = fs.readFileSync(path.join(ROUTES, 'beamer.tex'), 'utf8');

  it('slide count, items’ slides as TeX typesets them, a page per slide, opened from the paper', { timeout: 600_000 }, async () => {
    const parent = await openSession(project('beamer', 'beamer.tex'), { cacheDir: scratch, engine: 'pdflatex' });
    try {
      expect(parent.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const firsts: PictureResult[] = [];
      const times: string[] = [];
      for (const [n, count, name] of [[1, 3, 'frame'], [2, 2, 'fragile frame']] as const) {
        const text = textOf(paper, n);
        const pic = parsePicture(text);
        const all = flatItems(pic.items).map((x) => x.item);
        const fast = await opened(parent, at(paper, n));
        const slow = await opened(parent, at(paper, n), { fork: false });
        expect(fast.p.session.opening).toMatchObject({ from: 'paper' });
        times.push(`${name}: from the paper ${fast.ms.toFixed(0)} ms, booted ${slow.ms.toFixed(0)} ms`);
        for (const x of [fast, slow]) {
          expect(x.r.outcome).toBe('ok');
          // the count is learnt after the result: the run read on to the frame's end
          expect(x.r.slides).toMatchObject({ slide: 1, count: null, pauses: 1 });
          expect(x.p.slides()).toHaveLength(1);
          expect(x.p.slides()[0]).toMatchObject({ id: 0, slides: { slide: 1, count } });
        }
        expect(Buffer.from(fast.r.capture!).equals(Buffer.from(slow.r.capture!))).toBe(true);
        expect(sameRaster(render(fast.p), render(slow.p))).toBe(true);
        const items = fast.p.slides()[0]!.slides.items!;
        expect(items).toEqual(itemSlides(pic, { count, pauses: 1 }).map((x) => ({ slides: x.slides, spec: x.spec })));
        firsts.push({ ...fast.r, slides: fast.p.slides()[0]!.slides });

        // every slide: the count with the result, and what is captured is what the items' slides say
        const rasters: Raster[] = [];
        for (let k = 1; k <= count; k++) {
          const r = await onSlide(fast.p, text, k, k);
          expect(r.outcome).toBe('ok');
          expect(r.slides).toMatchObject({ slide: k, count, pauses: 1 });
          expect(r.slides!.items).toEqual(items);
          const cap = readCapture(r.capture!);
          expect(cap.slide).toEqual({ slide: k, pauses: 1 });
          const match = matchPicture(pic, markPicture(pic), cap);
          for (const [i, item] of all.entries()) {
            const own = item.kind === 'statement' ? !!item.overlay : item.kind === 'opaque' && item.name === 'only';
            if (!own) continue;
            const m = match.items.find((x) => x.item === item)!;
            const drew = m.statements.length + m.drawn.length + m.nodes.length > 0;
            expect(drew, `slide ${k}, ${text.slice(item.span.from, item.span.to)}`).toBe(items[i]!.slides!.includes(k));
          }
          rasters.push(render(fast.p));
          // the booted session gives the same
          const s = await onSlide(slow.p, text, k, k);
          expect(Buffer.from(s.capture!).equals(Buffer.from(r.capture!))).toBe(true);
          expect(sameRaster(render(slow.p), rasters.at(-1)!)).toBe(true);
        }
        // no picture-slides for results that carry the count
        expect(fast.p.slides()).toHaveLength(1);
        // slide 2 against slide 1: only where the items of one and not the other are
        const d = differing(rasters[0]!, rasters[1]!);
        const r1 = rasters[0]!;
        const heightPt = r1.h / (2 * BP);
        if (n === 1) {
          // the node "two" (2,1) comes, the disc at (0.4,0.4) goes; the rectangle's lower left at -0.2 pt
          const node = rect(r1, [-0.2, -0.2], heightPt, 2 * CM, 1 * CM, 16, 9);
          const disc = rect(r1, [-0.2, -0.2], heightPt, 0.4 * CM, 0.4 * CM, 0.2 * CM + 1.5, 0.2 * CM + 1.5);
          expect(d.filter((x) => inRect(x, node)).length).toBeGreaterThan(10);
          expect(d.filter((x) => inRect(x, disc)).length).toBeGreaterThan(10);
          expect(d.filter((x) => !inRect(x, node) && !inRect(x, disc))).toEqual([]);
        } else {
          // the orange diagonal from (0,1.5) to (3,0) and the node X at (1.5,0.75) come; the thick lines' corners at -0.4 pt
          const a = [-0.4, -0.4] as [number, number];
          const onLine = ([x, y]: [number, number]): boolean => {
            const px = x / (2 * BP) + a[0];
            const py = heightPt - y / (2 * BP) + a[1];
            // distance from the line x/3cm + y/1.5cm = 1
            const dist = Math.abs(px / (3 * CM) + py / (1.5 * CM) - 1) / Math.hypot(1 / (3 * CM), 1 / (1.5 * CM));
            return dist <= 2.5;
          };
          const node = rect(r1, a, heightPt, 1.5 * CM, 0.75 * CM, 10, 9);
          expect(d.filter((x) => inRect(x, node) && !onLine(x)).length).toBeGreaterThan(10);
          expect(d.filter((x) => !inRect(x, node) && !onLine(x))).toEqual([]);
        }
        // a slide past the count: missing, with the count
        const past = await onSlide(fast.p, text, count + 5, count + 1);
        expect(past.outcome).toBe('missing');
        expect(past.slides).toMatchObject({ slide: count + 1, count });
        // an edit that changes no specification keeps the count; one that does learns it again
        const moved = text.replace('(0,0) rectangle', '(0,0.1) rectangle');
        const e1 = await onSlide(fast.p, moved, count + 6, 2);
        expect(e1.slides).toMatchObject({ slide: 2, count });
        expect(fast.p.slides()).toHaveLength(1);
        const more = text.replace('\\end{tikzpicture}', '\\draw<4> (0,0) -- (1,1);\n  \\end{tikzpicture}');
        const e2 = await onSlide(fast.p, more, count + 7, 1);
        expect(e2.slides).toMatchObject({ slide: 1, count: null });
        expect(fast.p.slides().at(-1)).toMatchObject({ id: count + 7, slides: { count: 4 } });
        for (const x of [fast, slow]) x.p.session.dispose();
      }
      console.log(`beamer: ${times.join('; ')}`);
      golden('beamer.report', reportOf(paper, firsts));
    } finally {
      parent.session.dispose();
    }
  });
});

describe('the picture session in plain TeX', () => {
  const paper = fs.readFileSync(path.join(ROUTES, 'plain.tex'), 'utf8');
  const run = async (engine: EngineName): Promise<string> => {
    const parent = await openSession(project(`plain-${engine}`, 'plain.tex'), { cacheDir: scratch, engine });
    try {
      expect(parent.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const fast = await opened(parent, at(paper, 1));
      const slow = await opened(parent, at(paper, 1), { fork: false });
      expect(fast.p.session.opening).toMatchObject({ from: 'paper' });
      for (const x of [fast, slow]) {
        expect(x.r.outcome).toBe('ok');
        expect(x.r.slides).toBeUndefined();
      }
      expect(Buffer.from(fast.r.capture!).equals(Buffer.from(slow.r.capture!))).toBe(true);
      expect(sameRaster(render(fast.p), render(slow.p))).toBe(true);
      // an edit: from the picture's line checkpoint
      const edited = textOf(paper, 1).replace('{plain}', '{edited}');
      const e = await onSlide(fast.p, edited, 1, 1);
      expect(e.outcome).toBe('ok');
      expect(e.ms.from).toBe('line');
      console.log(`plain ${engine}: from the paper ${fast.ms.toFixed(0)} ms, booted ${slow.ms.toFixed(0)} ms`);
      for (const x of [fast, slow]) x.p.session.dispose();
      return reportOf(paper, [fast.r, null]);
    } finally {
      parent.session.dispose();
    }
  };
  let pdftex = '';
  it('pdfTeX: a \\tikzpicture … \\endtikzpicture opened from the paper as booted; the report', { timeout: 300_000 }, async () => {
    pdftex = await run('pdftex');
    golden('plain.report', pdftex);
  });
  it('plain LuaTeX: the same report', { timeout: 600_000 + LUA_LOCK_WAIT_MS }, async () => {
    await lockLuaTests();
    try {
      golden('plain.report', await run('luatex'));
    } finally {
      unlockLuaTests();
    }
  });
});

describe.skipIf(!handsDvi || !haveConverter)('the picture session on the latex route (dvips)', () => {
  const paper = fs.readFileSync(path.join(ROUTES, 'dvips.tex'), 'utf8');
  it('a one-page PDF by dvips and Ghostscript, the capture’s box, the picture where pdfLaTeX puts it', { timeout: 600_000 }, async () => {
    const dir = project('dvips', 'dvips.tex');
    const native = wasmDvips ? null : nativeDvips(dir);
    const dvips: DvipsFactory | undefined = native ? () => native : undefined;
    const parent = await openSession(dir, { cacheDir: scratch, engine: 'latex', options: dvips ? { dvips } : {} });
    const pdf = await openSession(project('dvips-pdf', 'dvips.tex'), { cacheDir: scratch, engine: 'pdflatex' });
    try {
      expect(parent.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(parent.session.host!.output).toBe('dvi');
      const fast = await opened(parent, at(paper, 1));
      const slow = await opened(parent, at(paper, 1), { fork: false });
      const ref = await opened(pdf, at(paper, 1));
      expect(fast.p.session.opening).toMatchObject({ from: 'paper' });
      for (const x of [fast, slow]) {
        expect(x.r.outcome, JSON.stringify(x.r.diagnostics)).toBe('ok');
        const page = x.p.pages().at(-1)!;
        expect(page.output.kind).toBe('pdf-file');
        expect(page.output.kind === 'pdf-file' && page.output.pageInFile).toBe(0);
      }
      expect(Buffer.from(fast.r.capture!).equals(Buffer.from(slow.r.capture!))).toBe(true);
      expect(sameRaster(render(fast.p), render(slow.p))).toBe(true);
      // the capture's paths, nodes and box are pdfLaTeX's (pgf's dvips driver places a node's text by
      // another transformation and scope: its T and U records differ)
      const body = (c: Uint8Array): string => Buffer.from(c).toString('latin1').split('\n').slice(1).filter((l) => !/^[TU] /.test(l)).join('\n');
      expect(body(fast.r.capture!)).toBe(body(ref.r.capture!));
      // the MediaBox: the capture's box, to Ghostscript's hundredth of a point
      const box = readCapture(fast.r.capture!).box!;
      const want = [box.wd * BP, (box.ht + box.dp) * BP];
      const got = fast.r.box!;
      expect(got[0]).toBe(0);
      expect(got[1]).toBe(0);
      expect(Math.abs(got[2] - want[0]!)).toBeLessThanOrEqual(0.005 + 1e-9);
      expect(Math.abs(got[3] - want[1]!)).toBeLessThanOrEqual(0.005 + 1e-9);
      // placement: the red disc's pixels on the dvips page and on pdfLaTeX's
      const a = render(fast.p);
      const b = render(ref.p);
      const red = ([r, g, bl]: [number, number, number]): boolean => r > 200 && g < 60 && bl < 60;
      const da = boxOf(a, red)!;
      const db = boxOf(b, red)!;
      const off = da.map((v, i) => (v - db[i]!) / 2);
      console.log(`dvips: page ${got.slice(2).join(' × ')} bp for the box ${want.map((v) => v.toFixed(4)).join(' × ')} bp; pdfLaTeX's ${ref.r.box!.slice(2).join(' × ')}; the red disc ${JSON.stringify(da)} px against pdfLaTeX's ${JSON.stringify(db)} (off by ${off.join(', ')} bp); opened from the paper ${fast.ms.toFixed(0)} ms, booted ${slow.ms.toFixed(0)} ms`);
      expect(off.every((v) => Math.abs(v) <= 1)).toBe(true);
      golden('dvips.report', reportOf(paper, [fast.r]));
      for (const x of [fast, slow, ref]) x.p.session.dispose();
    } finally {
      parent.session.dispose();
      pdf.session.dispose();
    }
  });
});
