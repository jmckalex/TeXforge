// measure:picture (docs/22 §4.3, §6.2): what an edit of a picture costs in the picture session,
// with its checkpoints, and what a session holds.
//
//   edit → capture   the candidate received to the `picture` result (the capture and the box)
//   edit → page      the same to the page drawn: the page message, assembled and rasterised at 2×
//                    by MuPDF as the preview does (the trip to the window and the swap, about 9 ms
//                    in the application, docs/15, are not in it)
//
// For the four pictures of the spikes' made-up paper (spikes/tikz-editor/pictures/paper.tex) and a
// long made-up paper (about 100 pages, the picture near its end): the open, from the paper's
// checkpoint (stage 7, picture/fork.ts) and booted (boot to the picture's page, `fork: false`), each
// the median of three; edits of the picture (median and 95th percentile); a change in the main
// window before the picture; then, per engine, the open both ways and memory: one session opened
// each way, and three at once.
//
//   MPTIKZ_DIR=<built mp-tikz-wasm> TEXFORGE_DATA_DIR=<scratch> npm run measure:picture -w @texforge/core [-- --edits 21 --engines pdflatex,lualatex,xelatex]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import type { EngineName, Page, PdfObject, PictureResult, SessionMessage } from '@texforge/protocol';
import { Session } from '../src/session/session.ts';
import { PictureSession } from '../src/picture/session.ts';
import type { PictureSessionOptions } from '../src/picture/session.ts';
import { assemblePage } from '../../preview/src/assemble/assemble.ts';
import type { PdfObjectsOutput } from '../src/objects/index.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });
const args = process.argv.slice(2);
const arg = (name: string, d: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1]! : d;
};
const EDITS = Number(arg('edits', '21'));
const ENGINES = arg('engines', 'pdflatex,lualatex,xelatex').split(',') as EngineName[];
const here = path.dirname(new URL(import.meta.url).pathname);
const SPIKE = fs.readFileSync(path.join(here, '../../../spikes/tikz-editor/pictures/paper.tex'), 'utf8');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-measure-picture-'));
const MiB = 2 ** 20;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)]!;
const f = (x: number) => x.toFixed(1);

/** A long made-up paper: sections of filler text, a picture every ten pages or so, the measured one near the end. */
function longPaper(): string {
  const words = 'the walk takes unit steps on the lattice and returns to the line after an even number of them while the count grows'.split(' ');
  let seed = 7;
  const para = () => {
    const out: string[] = [];
    for (let i = 0; i < 110; i++) out.push(words[(seed = (seed * 1103515245 + 12345) % 2 ** 31) % words.length]!);
    return out.join(' ') + '.\n\n';
  };
  let body = '';
  for (let s = 1; s <= 80; s++) {
    body += `\\section{Part ${s}}\\label{sec:${s}}\n`;
    for (let k = 0; k < 6; k++) body += para();
    if (s % 8 === 0) body += `\\begin{center}\\begin{tikzpicture}\\draw (0,0) rectangle (${s / 10},1); \\node at (1,0.5) {${s}};\\end{tikzpicture}\\end{center}\n\n`;
  }
  const measured = SPIKE.slice(SPIKE.indexOf('\\begin{tikzpicture}'), SPIKE.indexOf('\\end{tikzpicture}') + 17);
  const preamble = SPIKE.slice(0, SPIKE.indexOf('\\begin{document}'));
  return `${preamble}\\begin{document}\n${body}\\section{The picture}\n${para()}\\begin{figure}[ht]\\centering\n${measured}\n\\end{figure}\n${para()}${para()}\\end{document}\n`;
}

const drive = async (x: { step(): Promise<{ busy: boolean; wakeAt?: number }> }, clock: { now(): number }) => {
  for (let i = 0; i < 10_000_000; i++) {
    if (i % 50 === 49) await new Promise((r) => setImmediate(r));
    const s = await x.step();
    if (s.busy) continue;
    if (s.wakeAt !== undefined) {
      await new Promise((r) => setTimeout(r, Math.max(0, s.wakeAt! - clock.now())));
      continue;
    }
    return;
  }
};

async function paperSession(name: string, text: string, engine: EngineName): Promise<{ session: Session; edit: (from: number, to: number, insert: string) => void }> {
  const dir = path.join(scratch, `${name}-${engine}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), text);
  const session = new Session({ emit: () => {}, cacheDir: path.join(scratch, 'cache') }, { autoRun: false });
  session.receive({ type: 'open', root: dir, main: 'main.tex', engine, settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 } } });
  await drive(session, session.clock);
  let version = 1;
  const enc = new TextEncoder();
  return {
    session,
    edit: (from, to, insert) => session.receive({ type: 'files', changes: [{ file: 'main.tex', version: ++version, edits: [{ from, to, insert: enc.encode(insert) }] }] }),
  };
}

interface Opened {
  pic: PictureSession;
  /** Time of each message, by kind. */
  last: { page: Page | null; pageAt: number; result: PictureResult | null; resultAt: number };
  shared: Map<number, PdfObject>;
}

function openPicture(parent: Session, text: string, n: number, o: PictureSessionOptions = {}): Opened {
  const last: Opened['last'] = { page: null, pageAt: 0, result: null, resultAt: 0 };
  const shared = new Map<number, PdfObject>();
  const pic = new PictureSession(
    {
      emit: (m: SessionMessage) => {
        const t = performance.now();
        const x = m as SessionMessage | PictureResult;
        if (x.type === 'resources') for (const o of x.objects) shared.set(o.num, o);
        if (x.type === 'page') Object.assign(last, { page: x, pageAt: t });
        if (x.type === 'picture') Object.assign(last, { result: x, resultAt: t });
      },
      cacheDir: path.join(scratch, 'cache'),
    },
    parent,
    { autoRun: false, pauseMs: 0, ...o },
  );
  let at = -1;
  for (let k = 0; k < n; k++) at = text.indexOf('\\begin{tikzpicture}', at + 1);
  pic.receive({ type: 'picture-open', file: 'main.tex', version: 1, at: at + 3 });
  return { pic, last, shared };
}

/** Assemble and rasterise the page as the preview does; ms. */
function draw(o: Opened): number {
  const t0 = performance.now();
  const doc = mupdf.Document.openDocument(assemblePage(o.last.page!.output as PdfObjectsOutput, (n) => o.shared.get(n)).bytes, 'application/pdf');
  const p = doc.loadPage(0);
  const pix = p.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
  pix.destroy();
  p.destroy();
  doc.destroy();
  return performance.now() - t0;
}

/** EDITS edits of picture `n`'s candidate: each moves one made-up point, as a drag would. */
async function edits(parent: Session, o: Opened, text: string, n: number): Promise<{ capture: number[]; page: number[]; restore: number[]; from: string[] }> {
  let at = -1;
  for (let k = 0; k < n; k++) at = text.indexOf('\\begin{tikzpicture}', at + 1);
  const end = text.indexOf('\\end{tikzpicture}', at);
  const base = text.slice(at, end);
  const out = { capture: [] as number[], page: [] as number[], restore: [] as number[], from: [] as string[] };
  for (let i = 0; i <= EDITS; i++) {
    const candidate = `${base}\\path (0,${(i % 7) / 10}) coordinate (tfbench);\n\\end{tikzpicture}`;
    const t0 = performance.now();
    o.pic.receive({ type: 'picture-text', id: i + 1, text: candidate });
    await drive(o.pic, parent.clock);
    const r = o.last.result!;
    if (r.id !== i + 1 || r.outcome !== 'ok') throw new Error(`edit ${i}: ${r.outcome} ${JSON.stringify(r.diagnostics.slice(0, 2))}`);
    const drawn = draw(o);
    if (i === 0) continue; // the first carries the move from the open's text
    out.capture.push(o.last.resultAt - t0);
    out.page.push(o.last.pageAt - t0 + drawn);
    out.restore.push(r.ms.restore);
    out.from.push(r.ms.from);
  }
  return out;
}

const rss = () => process.memoryUsage().rss;

/** Picture `n` opened from the paper's checkpoint and booted, three times each: the medians (ms), and how the first opened. */
async function opens(parent: Session, text: string, n: number): Promise<{ paper: number; boot: number; copy: number; kind: string }> {
  const t = { paper: [] as number[], boot: [] as number[], copy: [] as number[] };
  let kind = '';
  for (let i = 0; i < 3; i++) {
    for (const fork of [true, false]) {
      const o = openPicture(parent, text, n, { fork });
      const t0 = performance.now();
      await drive(o.pic, parent.clock);
      const ms = performance.now() - t0;
      if (o.last.result?.outcome !== 'ok') throw new Error(`open ${n}: ${o.last.result?.outcome}`);
      const how = o.pic.opening!;
      if (fork && how.from !== 'paper') throw new Error(`open ${n}: booted (${how.why})`);
      if (fork) {
        t.paper.push(ms);
        t.copy.push(how.ms ?? 0);
        kind ||= how.kind ?? '';
      } else t.boot.push(ms);
      o.pic.dispose();
    }
  }
  return { paper: median(t.paper), boot: median(t.boot), copy: median(t.copy), kind };
}
console.log(`load average ${os.loadavg().map((x) => x.toFixed(1)).join(' ')}; ${os.cpus().length} CPUs (${os.cpus()[0]?.model}); ${EDITS} edits each; ms`);

// ---------------------------------------------------------------- latency, pdfLaTeX
{
  const engine: EngineName = 'pdflatex';
  const { session: parent } = await paperSession('spike', SPIKE, engine);
  console.log('\nThe spikes\' paper, pdfLaTeX');
  console.log('picture  open: from the paper (copying in; its checkpoint) / booted  edit→capture median / p95  edit→page median / p95  restore median  from');
  for (let n = 1; n <= 4; n++) {
    const t = await opens(parent, SPIKE, n);
    const o = openPicture(parent, SPIKE, n);
    await drive(o.pic, parent.clock);
    const e = await edits(parent, o, SPIKE, n);
    console.log(`${n}        ${`${f(t.paper)} (${f(t.copy)}; ${t.kind}) / ${f(t.boot)}`.padEnd(51)}${`${f(median(e.capture))} / ${f(p95(e.capture))}`.padEnd(28)}${`${f(median(e.page))} / ${f(p95(e.page))}`.padEnd(25)}${f(median(e.restore)).padEnd(16)}${[...new Set(e.from)].join(',')}`);
    o.pic.dispose();
  }
  parent.dispose();
}
{
  const engine: EngineName = 'pdflatex';
  const text = longPaper();
  const t0 = performance.now();
  const { session: parent, edit } = await paperSession('long', text, engine);
  const pages = parent.host?.pages.length ?? 0;
  console.log(`\nA long made-up paper, pdfLaTeX: ${pages} pages, the picture on page ${pages - 1}; the paper's own session settles in ${f(performance.now() - t0)}`);
  const n = text.split('\\begin{tikzpicture}').length - 1;
  const t = await opens(parent, text, n);
  const o = openPicture(parent, text, n);
  await drive(o.pic, parent.clock);
  const e = await edits(parent, o, text, n);
  console.log(`open from the paper ${f(t.paper)} (copying in ${f(t.copy)}; its ${t.kind} checkpoint), booted ${f(t.boot)}; edit→capture ${f(median(e.capture))} / ${f(p95(e.capture))}; edit→page ${f(median(e.page))} / ${f(p95(e.page))}; from ${[...new Set(e.from)].join(',')}; checkpoints ${o.pic.checkpoints.join(' ')}`);
  // a change in the main window before the picture (a word in the middle of the paper), typed after a pause
  const before: number[] = [];
  const froms: string[] = [];
  for (let i = 0; i < 5; i++) {
    const at = text.indexOf('\\section{Part 48}') + 9 + 0;
    edit(at, at, ' ');
    const t2 = performance.now();
    await drive(o.pic, parent.clock);
    before.push(performance.now() - t2);
    froms.push(o.last.result!.ms.from);
    edit(at, at + 1, '');
    await drive(o.pic, parent.clock);
    await drive(parent, parent.clock);
  }
  console.log(`a change before the picture (page ~${Math.round(pages * 0.6)} of ${pages}), the pause apart: ${f(median(before))} median, from ${[...new Set(froms)].join(',')}`);
  o.pic.dispose();
  parent.dispose();
}

// ---------------------------------------------------------------- memory
console.log('\nBy engine, the spikes\' paper: the open of picture 2 from the paper\'s checkpoint and booted; memory (engine memory + checkpoint store; and the process\'s resident size)');
for (const engine of ENGINES) {
  const { session: parent } = await paperSession('mem', SPIKE, engine);
  const t = await opens(parent, SPIKE, 2);
  console.log(`${engine.padEnd(9)} open: from the paper ${f(t.paper)} (copying in ${f(t.copy)}; its ${t.kind} checkpoint), booted ${f(t.boot)}`);
  (globalThis as { gc?: () => void }).gc?.();
  const booted = openPicture(parent, SPIKE, 2, { fork: false });
  await drive(booted.pic, parent.clock);
  await edits(parent, booted, SPIKE, 2);
  const mb = booted.pic.memory();
  booted.pic.dispose();
  (globalThis as { gc?: () => void }).gc?.();
  await new Promise((r) => setTimeout(r, 200));
  const base = rss();
  const one = openPicture(parent, SPIKE, 2);
  await drive(one.pic, parent.clock);
  await edits(parent, one, SPIKE, 2);
  const m1 = one.pic.memory();
  const r1 = rss() - base;
  const more = [openPicture(parent, SPIKE, 3), openPicture(parent, SPIKE, 4)];
  for (const o of more) await drive(o.pic, parent.clock);
  const all = [one, ...more].map((o) => o.pic.memory());
  const r3 = rss() - base;
  for (const o of [one, ...more]) o.pic.dispose();
  (globalThis as { gc?: () => void }).gc?.();
  await new Promise((r) => setTimeout(r, 200));
  const after = rss() - base;
  const sum = (ms: typeof all) => ms.reduce((s, m) => s + m.engine + m.checkpoints, 0) / MiB;
  console.log(
    `${engine.padEnd(9)} one, booted: engine ${f(mb.engine / MiB)} MiB + checkpoints ${f(mb.checkpoints / MiB)} MiB; from the paper: engine ${f(m1.engine / MiB)} MiB + checkpoints ${f(m1.checkpoints / MiB)} MiB (rss +${f(r1 / MiB)}); ` +
      `three: ${f(sum(all))} MiB (rss +${f(r3 / MiB)}); after closing them: rss +${f(after / MiB)}; the paper's session: ${f((parent.memory().engine + parent.memory().checkpoints) / MiB)} MiB`,
  );
  parent.dispose();
}
fs.rmSync(scratch, { recursive: true, force: true });
