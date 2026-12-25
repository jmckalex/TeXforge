/**
 * For tests only: typeset one picture of a paper with TeXforge's own pdfTeX (tfpdftex, in an
 * EngineHost over an in-memory project and the built-in tree), as the picture session will: the
 * job's first line defines `\tfthis` (prelude()), the picture is marked (markPicture()), and the
 * run stops when the picture's page is out (or goes on to the end, for the page oracles).
 * Needs MPTIKZ_DIR (the built-in tree); `available()` says whether there is one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { EngineHost } from '../../core/src/host/engine-host.ts';
import { findTree } from '../../core/src/host/tree.ts';
import { MemoryDisk } from '../../core/src/vfs/disk.ts';
import { CAPTURE_MACROS, captureClosed, markPicture, parsePicture, prelude } from '../src/index.ts';
import type { MarkedPicture, Picture } from '../src/index.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
export const MACROS = fs.readFileSync(path.join(here, '..', 'tex', 'tfcapture.tex'));
export const NOW = 1735732800;
/** The corpus of made-up pictures. */
export const CORPUS = path.resolve(here, '../../../corpus/tikz-pictures');

export function available(): boolean {
  return findTree() !== null;
}

export interface PictureRun {
  /** The picture as parsed and as marked for the job. */
  pic: Picture;
  marked: MarkedPicture;
  /** The capture file's text ('' when there is none). */
  capture: string;
  /** The picture's page: the bytes pdfTeX wrote for it (an ordinary run), or null. */
  page: Uint8Array | null;
  /** The whole PDF, when the run went to the end. */
  pdf: Uint8Array | null;
  log: string;
  errors: string[];
  /** Pages shipped before the picture's. */
  pagesBefore: number;
}

export interface RunOptions {
  /** The picture's text in place of the paper's (an edited working copy). */
  replace?: string;
  /** Other project files (a pgfplots table's data file), by path. */
  files?: Record<string, string>;
  /** Marks before items (default true). False: `\tfthis` only, the picture as written. */
  marks?: boolean;
  /** No capture macros at all: the paper as it is (for the page oracles). */
  plain?: boolean;
  /** Run to the end of the document instead of stopping at the picture's page. */
  toEnd?: boolean;
  /** PDF without compression, so that page contents compare as text. */
  uncompressed?: boolean;
}

const decode = (b: Uint8Array | null): string => (b ? new TextDecoder().decode(b) : '');

export async function typesetPicture(paper: string, at: { from: number; to: number }, o: RunOptions = {}): Promise<PictureRun> {
  const tree = findTree();
  if (!tree) throw new Error('no TeX tree: set MPTIKZ_DIR to a built mp-tikz-wasm checkout');
  const pic = parsePicture(o.replace ?? paper.slice(at.from, at.to));
  const marked = markPicture(pic, { marks: o.marks !== false });
  const body = o.plain ? pic.text : marked.text;
  const flat = o.uncompressed ? '\\pdfcompresslevel=0 \\pdfobjcompresslevel=0 ' : '';
  const main = flat + (o.plain ? '' : prelude()) + paper.slice(0, at.from) + body + paper.slice(at.to);
  const h = new EngineHost({
    project: new MemoryDisk({ 'main.tex': main, [CAPTURE_MACROS]: MACROS, ...(o.files ?? {}) }),
    main: 'main.tex',
    now: NOW,
    tree,
    preview: false,
  });
  try {
    await h.boot();
    let page: Uint8Array | null = null;
    let pagesBefore = 0;
    for (let k = 0; h.status === 'ready'; k++) {
      // let the test runner's worker answer its main thread now and then (a busy machine makes a long run)
      if (k % 64 === 63) await new Promise((res) => setImmediate(res));
      const r = h.slice(4096);
      // the picture's page is the one shipped right after the capture file is closed (PAGE its last record)
      if (r.page && !page && !o.plain && captureClosed(h.vfs.overlayFile('/p/main.tfcap') ?? '') === 'page') {
        page = r.page.bytes.slice();
        pagesBefore = h.pages.length - 1;
        if (!o.toEnd) break;
      }
    }
    const log = decode(h.vfs.overlayFile('/p/main.log'));
    return {
      pic,
      marked,
      capture: decode(h.vfs.overlayFile('/p/main.tfcap')),
      page,
      pdf: h.status === 'finished' ? (h.vfs.overlayFile('/p/main.pdf')?.slice() ?? null) : null,
      log,
      errors: log.split('\n').filter((l) => l.startsWith('!')),
      pagesBefore,
    };
  } finally {
    h.dispose();
  }
}

/** The content streams of an uncompressed PDF of pdfTeX's, in page order. */
export function pageContents(pdf: Uint8Array): string[] {
  const s = Buffer.from(pdf).toString('latin1');
  const out: string[] = [];
  const re = /obj\n<<\n\/Length (\d+)\s*\n>>\nstream\n/g;
  for (let m = re.exec(s); m; m = re.exec(s)) out.push(s.slice(re.lastIndex, re.lastIndex + Number(m[1])));
  return out;
}
