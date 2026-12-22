// Typeset one picture of a paper with TeXforge's own pdfTeX (tfpdftex, in an EngineHost over an
// in-memory project) and return what the capture macros wrote, the picture's page and the times.
//
// The job is the paper itself, read through a first line that defines one macro, \tfthis: the
// picture wanted is marked by that token, put before its \begin on the same line (no line number
// moves), and the capture macros are read there, where the picture is, not in the preamble. The run is stopped as soon as the picture's page has
// been shipped: nothing after the picture is read (beyond the slice in progress).
import fs from 'node:fs';
import path from 'node:path';
import { EngineHost } from '../../packages/core/src/host/engine-host.ts';
import { findTree } from '../../packages/core/src/host/tree.ts';
import { MemoryDisk } from '../../packages/core/src/vfs/disk.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
export const CAPTURE = fs.readFileSync(path.join(here, 'tex/tfcapture.tex'), 'utf8');
const NOW = 1735732800;

export interface Run {
  capture: string[];
  /** The picture's page as the bytes pdfTeX wrote for it (an ordinary run), or null. */
  page: Uint8Array | null;
  pdf: Uint8Array | null;
  log: string;
  errors: string[];
  /**
   * ms: the instance made and booted; from boot to the picture's page; the picture alone (from
   * the slice in which its capture file was opened to its page: what a run from a checkpoint
   * just before the picture would cost, the restore apart); the whole job.
   */
  ms: { boot: number; toPicture: number; picture: number; total: number };
  pagesBefore: number;
}

/** Offsets of each `\begin{tikzpicture}` … `\end{tikzpicture}` in a paper (comments not looked at: a spike). */
export function picturesOf(paper: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  const re = /\\begin\{tikzpicture\}/g;
  for (let m = re.exec(paper); m; m = re.exec(paper)) {
    const end = paper.indexOf('\\end{tikzpicture}', m.index);
    if (end < 0) break;
    out.push({ from: m.index, to: end + '\\end{tikzpicture}'.length });
  }
  return out;
}

export interface RunOptions {
  /** Replace the picture's text (from..to of the paper) with this before typesetting. */
  replace?: string;
  /** Run to the end of the document instead of stopping at the picture (for timing). */
  toEnd?: boolean;
  /** Leave the capture macros out (the paper as it is): for comparing output. */
  plain?: boolean;
  /** Quiescent points per slice. Default 4096; small to time the picture alone. */
  slice?: number;
  /** Write the PDF without compression, so that page contents can be compared as text. */
  uncompressed?: boolean;
}

export async function typeset(paper: string, pic: { from: number; to: number }, o: RunOptions = {}): Promise<Run> {
  const tree = findTree();
  if (!tree) throw new Error('no TeX tree: set MPTIKZ_DIR to a built mp-tikz-wasm checkout');
  const body = o.replace ?? paper.slice(pic.from, pic.to);
  const marked = paper.slice(0, pic.from) + (o.plain ? '' : '\\tfthis ') + body + paper.slice(pic.to);
  const flat = o.uncompressed ? '\\pdfcompresslevel=0 \\pdfobjcompresslevel=0 ' : '';
  // \tfthis reads the capture macros at the marked picture itself, then marks it (tex/tfcapture.tex)
  const lazy =
    '\\def\\tfthis{\\begingroup\\endlinechar=-1 \\catcode`\\@=11 \\catcode`\\:=12 \\catcode`\\;=12 \\catcode`\\|=12 \\catcode`\\<=12 \\catcode`\\>=12 \\catcode`\\==12 ' +
    '\\input{tfcapture.tex}\\endgroup\\tfthis}';
  const job = flat + (o.plain ? '' : lazy) + '\\input{paper.tex}\n';
  const t0 = performance.now();
  const h = new EngineHost({
    project: new MemoryDisk({ 'tfjob.tex': job, 'paper.tex': marked, 'tfcapture.tex': CAPTURE }),
    main: 'tfjob.tex',
    now: NOW,
    tree,
    preview: false,
  });
  await h.boot();
  const t1 = performance.now();
  let tPic = 0;
  let tBegin = 0;
  let pagesBefore = 0;
  let page: Uint8Array | null = null;
  const text = (p: string): string => {
    const b = h.vfs.overlayFile(p);
    return b ? new TextDecoder().decode(b) : '';
  };
  while (h.status === 'ready') {
    const r = h.slice(o.slice ?? 4096);
    if (!tBegin && !o.plain && h.vfs.overlayFile('/p/tfjob.tfcap')) tBegin = performance.now();
    if (r.page && !page && !o.plain) {
      // the picture's page is the one shipped right after the capture file is closed, PAGE its last record
      if (text('/p/tfjob.tfcap').trimEnd().endsWith('PAGE')) {
        page = r.page.bytes.slice();
        tPic = performance.now();
        pagesBefore = h.pages.length - 1;
        if (!o.toEnd) break;
      }
    }
  }
  const t2 = performance.now();
  const log = text('/p/tfjob.log');
  const run: Run = {
    capture: text('/p/tfjob.tfcap').split('\n').filter((l) => l.length > 0),
    page,
    pdf: h.status === 'finished' ? (h.vfs.overlayFile('/p/tfjob.pdf')?.slice() ?? null) : null,
    log,
    errors: log.split('\n').filter((l) => l.startsWith('!')),
    ms: { boot: t1 - t0, toPicture: (tPic || t2) - t1, picture: tPic && tBegin ? tPic - tBegin : 0, total: t2 - t0 },
    pagesBefore,
  };
  h.dispose();
  return run;
}

/** The content streams of a PDF's pages, in page order (an uncompressed PDF of pdfTeX's: a dictionary of `/Length n` and nothing else). */
export function pageContents(pdf: Uint8Array): string[] {
  const s = Buffer.from(pdf).toString('latin1');
  const out: string[] = [];
  const re = /obj\n<<\n\/Length (\d+)\s*\n>>\nstream\n/g;
  for (let m = re.exec(s); m; m = re.exec(s)) out.push(s.slice(re.lastIndex, re.lastIndex + Number(m[1])));
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const paper = fs.readFileSync(path.join(here, 'pictures/paper.tex'), 'utf8');
  const pics = picturesOf(paper);
  const n = Number(process.argv[2] ?? '1');
  const out = process.argv[3];
  const r = await typeset(paper, pics[n - 1]!, { toEnd: process.argv.includes('--to-end') });
  console.log(`picture ${n}: ${r.capture.length} records, page ${r.page ? r.page.length + ' bytes' : 'none'}, pages before it ${r.pagesBefore}`);
  console.log(`ms: boot ${r.ms.boot.toFixed(0)}, boot to picture ${r.ms.toPicture.toFixed(0)}, total ${r.ms.total.toFixed(0)}`);
  if (r.errors.length) console.log('errors:\n' + r.errors.join('\n'));
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `p${n}.tfcap`), r.capture.join('\n') + '\n');
    fs.writeFileSync(path.join(out, `p${n}.log`), r.log);
    if (r.pdf) fs.writeFileSync(path.join(out, `p${n}.pdf`), r.pdf);
  }
}
