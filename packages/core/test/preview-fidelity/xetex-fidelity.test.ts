/**
 * XeTeX's preview mode through the engine (docs/04-engine-abi.md §7.9): tfxetex with xdvipdfmx
 * linked (libtfxdv.a), run by Engine in preview mode with -synctex=-1, as the session runs it
 * (core/src/host/engine-host.ts), the object store and the SyncTeX splitter on the page hook.
 * For each document a first ordinary run writes the auxiliary files; from them an ordinary run (A)
 * and a preview run (B), both with SyncTeX:
 *  1. preview mode changes nothing XeTeX writes: B's XDV, SyncTeX file and .aux are A's;
 *  2. SyncTeX at the page hook: the splitter takes page i at hook i (its sheet is complete in the
 *     file system), and the pages taken equal those of the whole file at the end;
 *  3. pixels: each page's bundle, at its hook and at the end, draws bit-identical to the page of
 *     the PDF stock xdvipdfmx (mp-tikz-wasm's xdvipdfmx.wasm, `-q -E`) makes of B's XDV;
 *  4. objects: every object the hook announced starts at its offset in B's PDF.
 *
 * Documents: docs-xetex (made up for these tests; mix includes mp-tikz-wasm's 05-tikz output PDF,
 * test/golden/_out/xetex, and is skipped without it) and mp-tikz-wasm's golden 05-tikz, 06-images,
 * 07-hyperref. Skipped without a tfxetex that has the library linked (its record names
 * libtfxdv.a), the stock xdvipdfmx and mp-tikz-wasm's tree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import type { PdfObject } from '@texforge/protocol';
import { TF_MODE_DEFAULT, TfMode } from '@texforge/engine-wasm';
import { MPTIKZ } from '../../../engine-wasm/test/helpers.ts';
import {
  GOLDEN_XETEX,
  haveXdvipdfmxReference,
  haveXeBackEnd,
  haveXeReference,
  newXeEngine,
  newXeFs,
  runStockXdvipdfmx,
  xeArgs,
} from '../../../engine-wasm/test/xetex-helpers.ts';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import { ObjectStore, type PdfObjectsOutput } from '../../src/objects/index.ts';
import { SyncSplitter, splitWholeSynctex, type SyncPage } from '../../src/sync/index.ts';
import { latin1, pdfView, type Files } from './harness.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const ready = haveXeBackEnd && haveXeReference && haveXdvipdfmxReference;
const OWN = path.join(import.meta.dirname, 'docs-xetex');
const INC = path.join(MPTIKZ, 'test/golden/_out/xetex/05-tikz-wasm/doc.pdf');
const SCALE = 2;

const DOCS: Array<[string, string]> = ready
  ? [
      ...['mix', 'umath', 'later'].map((n) => [n, path.join(OWN, `${n}.tex`)] as [string, string]),
      ...['05-tikz', '06-images', '07-hyperref'].map((n) => [n, path.join(GOLDEN_XETEX, `${n}.tex`)] as [string, string]),
    ].filter(([, tex]) => fs.existsSync(INC) || !fs.readFileSync(tex, 'utf8').includes('inc.pdf'))
  : [];

/** XeLaTeX with -synctex=-1 before the file name, as the session runs it. */
const syncArgs = () => {
  const a = xeArgs();
  a.splice(a.length - 1, 0, '-synctex=-1');
  return a;
};

function files(tex: string): Files {
  const f: Files = { 'doc.tex': fs.readFileSync(tex, 'utf8') };
  for (const a of ['pic.png', 'pic.jpg']) f[a] = new Uint8Array(fs.readFileSync(path.join(GOLDEN_XETEX, a)));
  if (fs.existsSync(INC)) f['inc.pdf'] = new Uint8Array(fs.readFileSync(INC));
  return f;
}

/** One run to the end; returns the history and the engine's linear memory in MiB. */
async function run(dfs: ReturnType<typeof newXeFs>, mode: number, events = {}): Promise<{ history: number; mib: number }> {
  const e = await newXeEngine(dfs, { mode, events });
  e.boot(syncArgs());
  for (;;) {
    const r = e.run(1 << 20);
    e.ctl.event = 0;
    if (r === 'end') break;
  }
  const history = e.finish();
  return { history, mib: e.memory.buffer.byteLength / 2 ** 20 };
}

function pixels(doc: mupdf.Document, i: number): Buffer {
  const p = doc.loadPage(i);
  const pix = p.toPixmap(mupdf.Matrix.scale(SCALE, SCALE), mupdf.ColorSpace.DeviceRGB, false);
  const px = Buffer.from(pix.getPixels().slice());
  pix.destroy();
  p.destroy();
  return px;
}

function draw(bytes: Uint8Array): Buffer {
  const d = mupdf.Document.openDocument(bytes, 'application/pdf');
  const px = pixels(d, 0);
  d.destroy();
  return px;
}

function assemblePageBytes(output: PdfObjectsOutput, lookup: (n: number) => PdfObject | undefined): Uint8Array {
  return assemblePage(output, lookup).bytes;
}

describe.skipIf(!ready)('XeTeX preview mode through the engine, with SyncTeX', () => {
  it.each(DOCS)('%s', async (name, tex) => {
    const f = files(tex);
    // The auxiliary files of a first ordinary run.
    const first = newXeFs(f);
    await run(first, TF_MODE_DEFAULT);
    const second: Files = { ...f };
    for (const n of ['doc.aux', 'doc.toc', 'doc.out']) {
      const d = first.written('/p/' + n);
      if (d) second[n] = d;
    }

    const a = newXeFs(second);
    await run(a, TF_MODE_DEFAULT);

    const b = newXeFs(second);
    const store = new ObjectStore({ read: pdfView(b) });
    // SyncTeX writes doc.synctex(busy) and renames it doc.synctex at the end of the job.
    const sync = new SyncSplitter({ read: pdfView(b, '/p/doc.synctex(busy)') });
    const atHook: Array<{ output: PdfObjectsOutput; resources: PdfObject[]; missing: number[] }> = [];
    const syncAtPage: SyncPage[] = [];
    const syncErrors: string[] = [];
    const objects: Array<{ num: number; offset: number }> = [];
    const rb = await run(b, TF_MODE_DEFAULT | TfMode.PREVIEW, {
      pdfObject: (num: number, kind: number, offset: number) => {
        objects.push({ num, offset });
        store.pdfObject(num, kind, offset);
      },
      page: (index: number, pageObject: number, parentObject: number, info: Parameters<ObjectStore['page']>[3]) => {
        try {
          syncAtPage.push(sync.page(index));
        } catch (err) {
          syncErrors.push(`page ${index}: ${(err as Error).message}`);
        }
        store.page(index, pageObject, parentObject, info);
        const ch = store.takeChanges();
        atHook.push({ output: store.pageOutput(index), resources: ch.resources?.objects ?? [], missing: store.storedPage(index)!.missing.slice() });
      },
      destination: (n: string, p: number, x: number, y: number) => store.destination(n, p, x, y),
    });
    store.finish();
    const fin = store.takeChanges();

    // 1. What XeTeX writes is the same in both modes.
    const xdv = b.written('/p/doc.xdv')!;
    expect(xdv.length).toBeGreaterThan(0);
    for (const n of ['doc.xdv', 'doc.synctex', 'doc.aux']) {
      expect(Buffer.from(b.written('/p/' + n)!).equals(Buffer.from(a.written('/p/' + n)!)), n).toBe(true);
    }

    // 2. SyncTeX at each page hook, and the same pages as the whole file's.
    expect(syncErrors).toEqual([]);
    const whole = splitWholeSynctex(b.written('/p/doc.synctex')!);
    expect(whole.length).toBe(store.pageCount);
    expect(syncAtPage).toEqual(whole);

    // 3. Pixels against stock xdvipdfmx's PDF of the same XDV.
    const ref = await runStockXdvipdfmx(xdv, f);
    expect(ref.status).toBe(0);
    const refDoc = mupdf.Document.openDocument(ref.pdf!, 'application/pdf');
    expect(store.pageCount).toBe(refDoc.countPages());
    const shared = new Map<number, PdfObject>();
    for (const h of atHook) for (const o of h.resources) shared.set(o.num, o);
    for (const o of fin.resources?.objects ?? []) shared.set(o.num, o);
    const given = new Map<number, PdfObject>();
    let sameAtEnd = 0;
    let sameAtHook = 0;
    for (let i = 0; i < store.pageCount; i++) {
      const want = pixels(refDoc, i);
      if (draw(assemblePageBytes(store.pageOutput(i), (n) => shared.get(n))).equals(want)) sameAtEnd++;
      // At the hook: what had been given out by then, and the objects the page still waited for
      // (pgf's, written at the end of the document) from the end.
      for (const o of atHook[i]!.resources) given.set(o.num, o);
      const res = new Map(given);
      for (const n of atHook[i]!.missing) res.set(n, shared.get(n)!);
      const out = atHook[i]!.output;
      if (draw(assemblePageBytes({ ...out, needs: [...out.needs, ...atHook[i]!.missing] }, (n) => res.get(n))).equals(want)) sameAtHook++;
    }
    refDoc.destroy();

    // 4. Every announced object starts at its offset.
    const pdf = latin1(b.written('/p/doc.pdf')!);
    const badOffsets = objects.filter((o) => !pdf.startsWith(`${o.num} 0 obj`, o.offset)).length;

    console.log(`[xetex preview] ${name}: ${store.pageCount} pages, identical at the end ${sameAtEnd}, at the hook ${sameAtHook}; ${objects.length} objects; ${rb.mib} MiB`);
    expect(sameAtEnd).toBe(store.pageCount);
    expect(sameAtHook).toBe(store.pageCount);
    expect(badOffsets).toBe(0);
  }, 300_000);
});
