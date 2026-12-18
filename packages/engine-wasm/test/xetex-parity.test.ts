/**
 * XeTeX gates 1 and 2 (docs/04-engine-abi.md, "XeTeX"): with tf.mode = 0 and -no-pdf, tfxetex,
 * running on TFFS, writes the same bytes as mp-tikz-wasm's xetex.wasm for the same inputs, format
 * and arguments -- every file, the XDV and the log included. The documents: mp-tikz-wasm's ten
 * XeTeX golden documents and TeXforge's own test documents under XeLaTeX (hello, article and the
 * spike's generated document, first and second pass).
 *
 * The same comparison with every interface feature on (sliced, line input, clock, diagnostics),
 * driven in slices of 2048 and of 1 << 20; and, for every XDV, the check the preview back end
 * relies on: each page defines the fonts it is the first to use before it uses them.
 */
import { describe, expect, test } from 'vitest';
import { type Files, digest, fixture, spikeDoc } from './helpers.ts';
import {
  checkXdvPage,
  goldenDocs,
  haveXeEngine,
  haveXeReference,
  runOursXeSliced,
  runOursXeWhole,
  runStockXe,
  splitXdv,
  xeArgs,
} from './xetex-helpers.ts';

type Fmt = 'xelatex' | 'xetex';

/** A second pass: the first pass's .aux (and .toc, .out) beside the source. */
async function withXeGeneration(files: Files, fmt: Fmt = 'xelatex'): Promise<Files> {
  const r = await runStockXe(files, xeArgs('doc', fmt), { fmt });
  const out: Files = { ...files };
  for (const n of ['doc.aux', 'doc.toc', 'doc.out']) {
    const d = r.outputs.get(n);
    if (d) out[n] = d;
  }
  return out;
}

const docs: [string, Fmt, () => Promise<Files>][] = [
  ...goldenDocs().map((g): [string, Fmt, () => Promise<Files>] => [`golden ${g.name}`, g.fmt, async () => g.files]),
  ['hello', 'xelatex', async () => ({ 'doc.tex': fixture('hello.tex') })],
  ['article, first pass', 'xelatex', async () => ({ 'doc.tex': fixture('article.tex') })],
  ['article, second pass', 'xelatex', async () => withXeGeneration({ 'doc.tex': fixture('article.tex') })],
  ['spike document, first pass', 'xelatex', async () => ({ 'doc.tex': spikeDoc(40) })],
  ['spike document, second pass', 'xelatex', async () => withXeGeneration({ 'doc.tex': spikeDoc(40) })],
];

/** Every page's fonts defined before use, and the pages as the preview hook splits them. */
export function checkXdv(xdv: Uint8Array): void {
  const { pre, pages } = splitXdv(xdv);
  expect(pre[0]).toBe(247);
  expect(pages.length).toBeGreaterThan(0);
  const known = new Set<number>();
  pages.forEach((p, k) => expect(checkXdvPage(p, known), `page ${k + 1}`).toBeNull());
}

describe.skipIf(!haveXeEngine || !haveXeReference)('XeTeX parity with mp-tikz-wasm xetex.wasm', () => {
  test('there are ten golden documents', () => {
    expect(goldenDocs().length).toBe(10);
  });
  for (const [name, fmt, files] of docs) {
    test(name, async () => {
      const f = await files();
      const args = xeArgs('doc', fmt);
      const ref = await runStockXe(f, args, { fmt });
      expect(ref.status, ref.terminal.join('\n')).toBe(0);
      expect([...ref.outputs.keys()]).toContain('doc.xdv');
      checkXdv(ref.outputs.get('doc.xdv')!);

      const stock = await runOursXeWhole(f, 0, args, { fmt });
      expect(stock.status).toBe(0);
      expect(digest(stock.outputs)).toEqual(digest(ref.outputs));
      for (const [n, d] of ref.outputs) expect(Buffer.compare(stock.outputs.get(n)!, d), n).toBe(0);

      for (const countdown of [2048, 1 << 20]) {
        const sliced = await runOursXeSliced(f, countdown, { args, fmt });
        expect(sliced.status).toBeLessThanOrEqual(1);   // finish() gives history: 1 is warning_issued, exit status 0
        expect(digest(sliced.outputs), `slices of ${countdown}`).toEqual(digest(ref.outputs));
      }
    }, 120_000);
  }
});
