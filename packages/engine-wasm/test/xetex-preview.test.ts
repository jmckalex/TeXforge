/**
 * Patch 0009 in tfxetex (docs/04-engine-abi.md, "XeTeX"): in TF_MODE_PREVIEW each shipped page's
 * XDV is handed to the back end of engines/src/tf_xdv.h -- tf_xdv_open and tf_xdv_pre before the
 * first page, tf_xdv_page for every page before the engine yields with TF_EV_PAGE, tf_xdv_close
 * at the end -- and the bytes are exactly the XDV file's, cut at its bops, whether or not dvi_buf
 * was flushed in the middle of a page. The XDV file is the stock program's.
 *
 * Needs a tfxetex built with the probe back end (engines/src/tf_xdv_probe.c), which hands every
 * call to globalThis.tfXdvProbe:
 *
 *   TF_OUT=$PWD/engines/build/xdv-probe TF_XDV_LIB=$PWD/engines/src/tf_xdv_probe.c \
 *     bash engines/scripts/build-xetex.sh
 *
 * (TEXFORGE_XDV_PROBE_DIR names another directory.)
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { TF_MODE_DEFAULT, TfEvent, TfMode } from '../src/index.ts';
import { ROOT, digest, spikeDoc } from './helpers.ts';
import { checkXdvPage, haveXeReference, newXeEngine, newXeFs, runStockXe, splitXdv, xeArgs } from './xetex-helpers.ts';

const PROBE = process.env.TEXFORGE_XDV_PROBE_DIR ?? path.join(ROOT, 'engines/build/xdv-probe');
const haveProbe = fs.existsSync(path.join(PROBE, 'tfxetex.wasm'));
const dec = new TextDecoder();

type Call = { what: number; bytes: Uint8Array; pages: number };
declare global {
  // eslint-disable-next-line no-var
  var tfXdvProbe: ((what: number, bytes: Uint8Array) => void) | undefined;
}

/** A page of small type that fills more than dvi_buf (16384 bytes) by itself, then ordinary pages. */
function bigPageDoc(): string {
  const words = Array.from({ length: 2600 }, (_, i) => `w${i.toString(36)}`).join(' ');
  return (
    spikeDoc(6).replace(
      '\\begin{document}',
      '\\usepackage{fontspec}\\setmainfont{Latin Modern Roman}\\newfontfamily\\gar{EB Garamond}\n\\begin{document}\n' +
        `{\\tiny ${words}\\par}\\newpage\n{\\gar Garamond only from page two: Größe.}\\newpage\n`,
    )
  );
}

async function runProbed(files: Record<string, string>, mode: number) {
  const calls: Call[] = [];
  const dfs = newXeFs(files);
  const e = await newXeEngine(dfs, { mode, engineDir: PROBE });
  globalThis.tfXdvProbe = (what, bytes) => calls.push({ what, bytes, pages: e.ctl.pages });
  e.boot(xeArgs());
  const pageYields: { pages: number; handed: number }[] = [];
  for (;;) {
    const r = e.run(4096);
    if (e.ctl.event & TfEvent.PAGE) pageYields.push({ pages: e.ctl.pages, handed: calls.filter((c) => c.what === 2).length });
    e.ctl.event = 0;
    if (r === 'end') break;
  }
  const status = e.finish();
  return { calls, pageYields, status, outputs: dfs.contents('/p') };
}

afterEach(() => {
  globalThis.tfXdvProbe = undefined;
});

describe.skipIf(!haveProbe || !haveXeReference)('0009: the XDV of each page, for the preview back end', () => {
  test('open, the preamble, every page before its TF_EV_PAGE yield, close: the XDV file cut at its bops', async () => {
    const files = { 'doc.tex': bigPageDoc() };
    const ref = await runStockXe(files);
    expect(ref.status).toBe(0);
    const { calls, pageYields, status, outputs } = await runProbed(files, TF_MODE_DEFAULT | TfMode.PREVIEW);
    expect(status).toBe(0);
    expect(digest(outputs)).toEqual(digest(ref.outputs));

    const xdv = outputs.get('doc.xdv')!;
    const { pre, pages } = splitXdv(xdv);
    expect(pages.length).toBeGreaterThan(3);
    expect(pages[0]!.length).toBeGreaterThan(16384);   // the first page alone overflows dvi_buf

    expect(calls.map((c) => c.what)).toEqual([0, 1, ...pages.map(() => 2), 3]);
    expect(dec.decode(calls[0]!.bytes)).toBe('doc.pdf');
    expect(Buffer.compare(calls[1]!.bytes, pre)).toBe(0);
    const handed = calls.filter((c) => c.what === 2);
    handed.forEach((c, k) => {
      expect(Buffer.compare(c.bytes, pages[k]!), `page ${k + 1}`).toBe(0);
      expect(c.pages, `page ${k + 1} is handed over before total_pages reaches the control block`).toBe(k);
    });
    // Each TF_EV_PAGE yield comes after its pages were handed over.
    expect(pageYields.length).toBe(pages.length);
    for (const y of pageYields) expect(y.handed).toBe(y.pages);

    // Fonts are defined in the page that first uses them, before the use.
    const known = new Set<number>();
    handed.forEach((c, k) => expect(checkXdvPage(c.bytes, known), `page ${k + 1}`).toBeNull());
  }, 120_000);

  test('without TF_MODE_PREVIEW the back end is never called', async () => {
    const files = { 'doc.tex': spikeDoc(3) };
    const { calls, outputs } = await runProbed(files, TF_MODE_DEFAULT);
    expect(calls).toEqual([]);
    const ref = await runStockXe(files);
    expect(digest(outputs)).toEqual(digest(ref.outputs));
  }, 120_000);
});
