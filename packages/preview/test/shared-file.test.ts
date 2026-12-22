/**
 * The raster worker's core with `pdf-file` pages that share one PDF (worker/messages.ts `file`):
 * one MuPDF document for all of them, drawn as the whole file draws them, kept while a page names
 * it and closed when the viewer says no page does.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import type { Page } from '@texforge/protocol';
import { drawTile, pageTile } from '../src/raster/draw.ts';
import type { RenderRequest } from '../src/worker/messages.ts';
import { RasterCore } from '../src/worker/core.ts';
import { buildFixtureDocs, fixturePath } from './fixture/build.ts';
import { samePixels } from './helpers.ts';

const SCALE = 1.25;
let pdf: Uint8Array;

beforeAll(() => {
  buildFixtureDocs();
  pdf = new Uint8Array(readFileSync(fixturePath('long', 'pdf')));
}, 300_000);

const filePage = (index: number): Page => ({ type: 'page', index, epoch: 1, label: String(index + 1), box: [0, 0, 595, 842], output: { kind: 'pdf-file', bytes: new Uint8Array(0), pageInFile: index }, versions: {} });

let job = 1;
function draw(core: RasterCore, index: number, version: number): Uint8ClampedArray {
  const req: RenderRequest = { job: job++, index, version, scale: SCALE, rect: { x: 0, y: 0, width: 1, height: 1 }, list: false, priority: 1 };
  core.receive({ type: 'render', requests: [req] });
  const probe = core.next();
  if (!probe || probe.kind !== 'render') throw new Error('no job');
  const rect = core.render(probe, () => null).bounds;
  core.receive({ type: 'render', requests: [{ ...req, job: job++, rect }] });
  const j = core.next();
  if (!j || j.kind !== 'render') throw new Error('no job');
  return core.render(j, (pixels) => pixels.slice()).value;
}

function reference(index: number): Uint8ClampedArray {
  const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
  try {
    const p = doc.loadPage(index);
    const out = drawTile(p, pageTile(p, SCALE), SCALE).pixels;
    p.destroy();
    return out;
  } finally {
    doc.destroy();
  }
}

describe('pdf-file pages sharing one PDF', () => {
  it('one document for every page; drawn as the file draws them; kept while a page names it', () => {
    const core = new RasterCore();
    core.receive({ type: 'file', id: 7, bytes: pdf });
    expect(core.sharedFiles()).toEqual({ held: 1, open: 0 });
    for (const i of [0, 2, 3]) core.receive({ type: 'page', index: i, version: 1, page: filePage(i), sentAt: 0, file: 7 });
    expect(core.sharedFiles()).toEqual({ held: 1, open: 1 });
    for (const i of [0, 3]) expect(samePixels(draw(core, i, 1), reference(i))).toBe(true);
    expect(core.receive({ type: 'text', job: job++, index: 2, version: 1 })).toBeUndefined();
    // a forget while pages still name it (out of order) keeps it
    core.receive({ type: 'forget-file', id: 7 });
    expect(core.sharedFiles().held).toBe(1);
    // replacing and dropping pages leaves the document to the forget
    core.receive({ type: 'drop', index: 0 });
    core.receive({ type: 'drop', index: 2 });
    expect(samePixels(draw(core, 3, 1), reference(3))).toBe(true);
    core.receive({ type: 'drop', index: 3 });
    expect(core.sharedFiles().held).toBe(1);
    core.receive({ type: 'forget-file', id: 7 });
    expect(core.sharedFiles()).toEqual({ held: 0, open: 0 });
    core.dispose();
  });

  it('a page naming a PDF never sent is refused', () => {
    const core = new RasterCore();
    expect(() => core.receive({ type: 'page', index: 0, version: 1, page: filePage(0), sentAt: 0, file: 99 })).toThrow(/not sent/);
    core.dispose();
  });
});
