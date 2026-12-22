/**
 * The bibliography worker (a Node worker thread of main; bundled to out/bib-worker.cjs): reads a
 * `.bib` file main has found and allowed, parses it and packs it for the window
 * (@texforge/editor/bib). Main's own thread is the browser's interface thread, so a 10 MB parse
 * there would hold up every window's keystrokes; here it holds up nothing.
 */

import { readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';

import { packBib, parseBib } from '@texforge/editor/bib';
import { scanBib, stringMacros } from '@texforge/editor/bibfile';

export interface BibJob {
  id: number;
  path: string;
}

export interface BibDone {
  id: number;
  ok: boolean;
  packed?: ReturnType<typeof packBib>;
  count?: number;
  parseMs?: number;
  error?: string;
}

export async function parseFile(path: string): Promise<Omit<BibDone, 'id'>> {
  try {
    const t0 = performance.now();
    let text = await readFile(path, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const packed = packBib(parseBib(text));
    // the @string names, for the .bib checks of the document's other bibliographies (only when there are any)
    if (/@\s*string\s*[({]/i.test(text)) packed.macros = [...stringMacros(scanBib(text)).keys()];
    return { ok: true, packed, count: packed.count, parseMs: Math.round(performance.now() - t0) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

parentPort?.on('message', (job: BibJob) => {
  void parseFile(job.path).then((r) => {
    const done: BibDone = { id: job.id, ...r };
    // the offset tables move rather than being copied
    parentPort!.postMessage(done, r.packed ? [r.packed.dStarts.buffer as ArrayBuffer, r.packed.sStarts.buffer as ArrayBuffer] : []);
  });
});
