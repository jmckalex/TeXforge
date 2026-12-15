/**
 * M1 gate 1: parity (docs/12-testing.md §1). With tf.mode = 0, tfpdftex.wasm, running on TFFS,
 * produces the same bytes as mp-tikz-wasm's tex.wasm for the same inputs, format and arguments:
 * every file written, the log included. The documents: hello, article and the spike's generated
 * document, each on a first pass (no generated files) and a second pass (reading the first's).
 *
 * The same comparison is made with every M1 hook on (sliced, line input, clock, diagnostics),
 * driven in slices of 2048, since the core runs that configuration. With tf.now equal to the
 * reference's SOURCE_DATE_EPOCH the clock patch computes the same dates.
 */
import { describe, expect, test } from 'vitest';
import {
  type Files,
  digest,
  fixture,
  haveEngine,
  haveReference,
  runOursSliced,
  runOursWhole,
  runStock,
  spikeDoc,
  withGeneration,
} from './helpers.ts';

const docs: [string, () => Promise<Files>][] = [
  ['hello', async () => ({ 'doc.tex': fixture('hello.tex') })],
  ['article, first pass', async () => ({ 'doc.tex': fixture('article.tex') })],
  ['article, second pass', async () => withGeneration({ 'doc.tex': fixture('article.tex') })],
  ['spike document, first pass', async () => ({ 'doc.tex': spikeDoc(40) })],
  ['spike document, second pass', async () => withGeneration({ 'doc.tex': spikeDoc(40) })],
];

describe.skipIf(!haveEngine || !haveReference)('parity with mp-tikz-wasm tex.wasm', () => {
  for (const [name, files] of docs) {
    test(name, async () => {
      const f = await files();
      const ref = await runStock(f);
      expect(ref.status).toBe(0);
      expect([...ref.outputs.keys()]).toContain('doc.pdf');

      const stock = await runOursWhole(f, 0);
      expect(stock.status).toBe(0);
      expect(digest(stock.outputs)).toEqual(digest(ref.outputs));
      for (const [n, d] of ref.outputs) expect(Buffer.compare(stock.outputs.get(n)!, d), n).toBe(0);

      const sliced = await runOursSliced(f, 2048);
      expect(sliced.status).toBe(0);
      expect(digest(sliced.outputs)).toEqual(digest(ref.outputs));
    });
  }
});
