/**
 * For tests only: typeset one picture of a paper with the capture macros, as typeset.ts does, with
 * files beside the paper (a CSV file an axis reads) on the in-memory project. typeset.ts's
 * `typesetPicture` serves only the main file and the macros; this one serves the folder's files too.
 * Needs MPTIKZ_DIR (the built-in tree).
 */
import fs from 'node:fs';
import path from 'node:path';
import { EngineHost } from '../../core/src/host/engine-host.ts';
import { findTree } from '../../core/src/host/tree.ts';
import { MemoryDisk } from '../../core/src/vfs/disk.ts';
import { CAPTURE_MACROS, captureClosed, markPicture, parsePicture, prelude } from '../src/index.ts';
import type { MarkedPicture, Picture } from '../src/index.ts';
import { MACROS, NOW } from './typeset.ts';

export interface AxisRun {
  pic: Picture;
  marked: MarkedPicture;
  capture: string;
  /** The picture's page (pdfTeX's bytes), or null. */
  page: Uint8Array | null;
  errors: string[];
  log: string;
  /** Milliseconds from boot to the capture closed. */
  ms: number;
}

/** The text files of a folder (not recursive), by name, but for the paper itself. */
export function folderFiles(dir: string, but: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(dir)) {
    if (f === but || !/\.(csv|dat|txt|tex)$/.test(f)) continue;
    out[f] = fs.readFileSync(path.join(dir, f), 'utf8');
  }
  return out;
}

/** Typeset the picture at `at` of `paper` (its text replaced by `replace` when given), with `files` beside it. */
export async function typesetAxisPicture(paper: string, at: { from: number; to: number }, o: { replace?: string; files?: Record<string, string>; macros?: string } = {}): Promise<AxisRun> {
  const tree = findTree();
  if (!tree) throw new Error('no TeX tree: set MPTIKZ_DIR to a built mp-tikz-wasm checkout');
  const pic = parsePicture(o.replace ?? paper.slice(at.from, at.to));
  const marked = markPicture(pic);
  const main = prelude() + paper.slice(0, at.from) + marked.text + paper.slice(at.to);
  const t0 = performance.now();
  const h = new EngineHost({ project: new MemoryDisk({ ...(o.files ?? {}), 'main.tex': main, [CAPTURE_MACROS]: o.macros ?? MACROS }), main: 'main.tex', now: NOW, tree, preview: false });
  try {
    await h.boot();
    let page: Uint8Array | null = null;
    let ms = 0;
    for (let k = 0; h.status === 'ready'; k++) {
      if (k % 64 === 63) await new Promise((res) => setImmediate(res));
      const r = h.slice(4096);
      if (r.page && captureClosed(h.vfs.overlayFile('/p/main.tfcap') ?? '') === 'page') {
        page = r.page.bytes.slice();
        ms = performance.now() - t0;
        break;
      }
    }
    const log = new TextDecoder().decode(h.vfs.overlayFile('/p/main.log') ?? new Uint8Array());
    return { pic, marked, capture: new TextDecoder().decode(h.vfs.overlayFile('/p/main.tfcap') ?? new Uint8Array()), page, errors: log.split('\n').filter((l) => l.startsWith('!')), log, ms };
  } finally {
    h.dispose();
  }
}
