/**
 * The documentation windows' page reader (a Node worker thread of main; bundled to
 * out/docs-worker.cjs; package-docs.ts `DocPages`): the box of each page of a manual main has read,
 * which a window needs before it can lay the manual out. Reading the page tree of a large manual
 * takes a while in JavaScript (pgfmanual's 1,300 pages about 0.4 s), and main's own thread is every
 * window's: here it holds up nothing. The bytes come and go back without a copy (transferred).
 */

import { parentPort } from 'node:worker_threads';

import { pdfPages } from '@texforge/core/pdf-pages';

export interface DocPagesJob {
  id: number;
  bytes: Uint8Array;
}

export interface DocPagesDone {
  id: number;
  /** The manual's bytes, given back. */
  bytes: Uint8Array;
  /** Each page's box, or null when the file is not a PDF the reader knows. */
  boxes: Array<[number, number, number, number]> | null;
}

/** The boxes of a PDF's pages, or null (where the work is done: here, or on main's thread in the unit tests). */
export function pageBoxes(bytes: Uint8Array): DocPagesDone['boxes'] {
  try {
    return pdfPages(bytes, { digests: false })?.map((p) => p.box) ?? null;
  } catch {
    return null;
  }
}

parentPort?.on('message', (job: DocPagesJob) => {
  const done: DocPagesDone = { id: job.id, bytes: job.bytes, boxes: pageBoxes(job.bytes) };
  parentPort!.postMessage(done, [job.bytes.buffer as ArrayBuffer]);
});
