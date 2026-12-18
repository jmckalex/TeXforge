/**
 * The export run's PDF for XeTeX (docs/04 §7.9): tfxetex runs the job with -no-pdf in an ordinary
 * (not preview) mode, then `Engine.convertXdv` runs the xdvipdfmx linked into the same instance on
 * the XDV file it wrote. The PDF must be byte-identical to what mp-tikz-wasm's stock
 * xdvipdfmx.wasm makes of that XDV (`xdvipdfmx -q -E`, SOURCE_DATE_EPOCH and FORCE_SOURCE_DATE as
 * helpers' ENV, tf.now the same second).
 *
 * Needs a tfxetex with the library linked (its record names libtfxdv.a; the stub and probe builds
 * of the other tests do not count), mp-tikz-wasm's stock xdvipdfmx and its tree with dvipdfmx.cfg.
 */
import { describe, expect, it } from 'vitest';
import { TF_MODE_DEFAULT, TfMode } from '../src/index.ts';
import {
  goldenDocs,
  haveXdvipdfmxReference,
  haveXeBackEnd,
  haveXeReference,
  runOursXeSliced,
  runOursXeWhole,
  runStockXdvipdfmx,
  xeArgs,
} from './xetex-helpers.ts';

const ready = haveXeBackEnd && haveXeReference && haveXdvipdfmxReference;
const DOCS = ready ? goldenDocs() : [];

function same(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean {
  return !!a && !!b && Buffer.from(a).equals(Buffer.from(b));
}

describe.skipIf(!ready)('XeTeX: convertXdv, the export run', () => {
  it.each(DOCS.map((d) => [d.name, d] as const))('%s: the PDF is stock xdvipdfmx\'s, byte for byte', async (_name, doc) => {
    const r = await runOursXeSliced(doc.files, 1 << 20, { fmt: doc.fmt, args: xeArgs('doc', doc.fmt) });
    expect(r.status).toBeLessThanOrEqual(1);
    const xdv = r.dfs.written('/p/doc.xdv')!;
    expect(xdv.length).toBeGreaterThan(0);
    const before = r.e.memory.buffer.byteLength;
    expect(r.e.convertXdv('doc.xdv', 'doc.pdf')).toBe(0);
    const pdf = r.dfs.written('/p/doc.pdf');
    const ref = await runStockXdvipdfmx(xdv, doc.files);
    expect(ref.status).toBe(0);
    expect(same(pdf, ref.pdf), `${pdf?.length} bytes, stock ${ref.pdf?.length}`).toBe(true);
    const grew = (r.e.memory.buffer.byteLength - before) / 2 ** 20;
    expect(grew, 'MiB the conversion added to linear memory').toBeLessThan(64);
  }, 120_000);

  it('mode 0 (no clock): the dates come from SOURCE_DATE_EPOCH, and the PDF is still stock\'s', async () => {
    const doc = DOCS.find((d) => d.fmt === 'xelatex')!;
    const r = await runOursXeWhole(doc.files, 0, xeArgs('doc', doc.fmt), { fmt: doc.fmt });
    expect(r.status).toBe(0);
    expect(r.e.convertXdv('doc.xdv', 'doc.pdf')).toBe(0);
    const ref = await runStockXdvipdfmx(r.dfs.written('/p/doc.xdv')!, doc.files);
    expect(same(r.dfs.written('/p/doc.pdf'), ref.pdf)).toBe(true);
  }, 120_000);

  it('once per memory image; a missing XDV is a fatal error (1, no PDF); not after a preview run', async () => {
    const doc = DOCS.find((d) => d.fmt === 'xelatex')!;
    const r = await runOursXeSliced(doc.files, 1 << 20, { fmt: doc.fmt });
    expect(r.e.convertXdv('doc.xdv', 'doc.pdf')).toBe(0);
    expect(r.e.convertXdv('doc.xdv', 'again.pdf')).toBe(1);
    expect(r.dfs.written('/p/again.pdf')).toBeUndefined();

    const m = await runOursXeSliced(doc.files, 1 << 20, { fmt: doc.fmt });
    expect(m.e.convertXdv('nothing.xdv', 'nothing.pdf')).toBe(1);
    expect(m.dfs.written('/p/nothing.pdf')).toBeUndefined();

    const p = await runOursXeSliced(doc.files, 1 << 20, { fmt: doc.fmt, mode: TF_MODE_DEFAULT | TfMode.PREVIEW });
    expect(() => p.e.convertXdv('doc.xdv', 'doc.pdf')).toThrow(/preview/);
  }, 120_000);
});
