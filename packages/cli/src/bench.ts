// tf bench <main.tex>: measured on this machine, real clock, one engine instance (docs/12 §5):
//   time to first page on open, time to settled, time for one whole pass from scratch, and
//   for mid-paragraph typing at a chosen depth of a chosen file, keystroke to the target page
//   shipped and keystroke to the first page whose bytes differ (`Status.ms.keystrokeToPage`).
import fs from 'node:fs';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { conductor, Session, warmUp } from '@texforge/core';
import { OUTSIDE_USAGE, outsideOf, parseArgs, resourcesOf } from './args.ts';
import { statsLines } from './stats.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A byte offset in the middle of a prose line near `fraction` of the file. */
export function proseOffset(text: string, fraction: number): number {
  const lines = text.split('\n');
  let off = 0;
  const starts: number[] = [];
  for (const l of lines) {
    starts.push(off);
    off += Buffer.byteLength(l, 'utf8') + 1;
  }
  const want = Math.floor(lines.length * fraction);
  for (let d = 0; d < lines.length; d++) {
    for (const i of [want + d, want - d]) {
      const l = lines[i];
      if (l === undefined || l.length < 40 || /^\s*[\\%{}]/.test(l) || /[\\{}$%]/.test(l)) continue;
      const mid = l.indexOf(' ', Math.floor(l.length / 2));
      if (mid < 0) continue;
      return starts[i]! + Buffer.byteLength(l.slice(0, mid + 1), 'utf8');
    }
  }
  throw new Error('no prose line found');
}

export async function bench(argv: string[]): Promise<number> {
  const a = parseArgs(argv, ['quiet', 'no-preview', 'allow-native-programs', 'warm', 'confine']);
  const target = a.positional[0];
  if (!target) {
    console.error(
      'usage: tf bench <main.tex> [--file <file>] [--at 0.8] [--keys 60] [--interval 150] [--json out.json] [--no-preview] [--allow-native-programs] [--confine] [--allow-outside path]… [--resources dir] [--export out.pdf]\n' +
        '       tf bench <main.tex> --opens n [--warm]\n' +
        '  --export out.pdf: keep an export (engine wasm) running while typing, one after another\n' +
        OUTSIDE_USAGE +
        '  --opens n: open the project n times in this process, one after another, and print the time to the first page of each; --warm: warm the process up first (core\'s warmUp)',
    );
    return 2;
  }
  const mainPath = path.resolve(target);
  const root = path.resolve(a.str('root', path.dirname(mainPath)));
  const main = path.relative(root, mainPath).split(path.sep).join('/');
  const file = a.str('file', main);
  const at = a.num('at', 0.8);
  const keys = a.num('keys', 60);
  const interval = a.num('interval', 150);
  const now = 1735732800;
  if (a.has('opens')) return opens(root, main, a.num('opens', 3), a.has('warm'), resourcesOf(a));

  let phase = '';
  let phaseEpoch = 0;
  let lastEpoch = 0;
  let firstPage = -1;
  let formatDetail = '';
  const preview = !a.has('no-preview');
  const exportTo = a.str('export', '') ? path.resolve(a.str('export', '')) : '';
  let exporting = false;
  let typing = false;
  let exportsDone = 0;
  let exportId = 0;
  const exportMs: number[] = [];
  let exportStarted = 0;
  const startExport = () => {
    exporting = true;
    exportStarted = performance.now();
    session.receive({ type: 'export', to: exportTo, engine: 'wasm', id: ++exportId });
  };
  const t0 = performance.now();
  const session = new Session(
    {
      emit: (m: SessionMessage) => {
        if (m.type === 'status') {
          phase = m.phase;
          phaseEpoch = m.epoch;
          if (m.phase === 'booting' && m.detail) formatDetail = m.detail;
        }
        if (m.type === 'page' && firstPage < 0) firstPage = performance.now() - t0;
        if (m.type === 'export') {
          exporting = false;
          if (!m.ok) console.log(`export failed: ${m.diagnostics.map((d) => d.message).join('; ')}`);
          else {
            exportsDone++;
            exportMs.push(performance.now() - exportStarted);
          }
          if (typing) setImmediate(startExport);
        }
        if ('epoch' in m) lastEpoch = Math.max(lastEpoch, m.epoch);
      },
      cacheDir: '/tmp',
    },
    { preview, resources: resourcesOf(a) },
  );
  session.receive({ type: 'open', root, main, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: a.str('bibliography', 'auto') as 'auto', date: { fixed: now }, nativePrograms: a.has('allow-native-programs'), outside: outsideOf(a) } });
  const settled = async (after: number) => {
    for (;;) {
      if ((phase === 'settled' || phase === 'failed') && phaseEpoch > after && session.conductor?.quiet) return;
      await sleep(5);
    }
  };
  await settled(0);
  const c = session.conductor!;
  const open = { ...c.open };
  const pages = session.host!.pages.length;
  console.log(`${main}: ${pages} pages (${preview ? 'preview mode, pdf-objects' : 'ordinary run, pdf-file'}); trees ${session.host!.options.tree.label}; format ${session.format?.cached ? 'from the cache' : `built (${formatDetail})`}`);
  console.log(`open: first page ${firstPage.toFixed(1)} ms after the open message (distribution and format ${(open.started - t0).toFixed(1)} ms, boot ${(open.booted! - open.started).toFixed(1)} ms, first page ${(open.firstPage! - open.started).toFixed(1)} ms after the conductor started), settled ${(open.settled! - open.started).toFixed(1)} ms (${c.decisions.length} passes)`);

  // One whole pass from scratch, seeded with the settled generation.
  const ref = new conductor.oracle.Reference({ project: session.host!.options.project, main, now, tree: session.host!.options.tree, preview });
  const p0 = performance.now();
  const rh = await ref.use(session.host!.projectChanges(), session.host!.vfs.generation);
  const p1 = performance.now();
  ref.runToEnd();
  const p2 = performance.now();
  console.log(`whole pass: ${(p2 - p0).toFixed(1)} ms (boot ${(p1 - p0).toFixed(1)} ms, run ${(p2 - p1).toFixed(1)} ms, ${rh.clockNow} quiescent points, ${rh.pages.length} pages)`);
  ref.dispose();

  // Typing in the middle of a paragraph.
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  let offset = proseOffset(text, at);
  const line = text.slice(0, offset).split('\n').length;
  session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
  await sleep(400);
  await session.idle();
  const before = c.timings.length;
  const typed = 'the quick brown fox jumps over the lazy dog ';
  let version = 0;
  typing = true;
  if (exportTo) startExport();
  console.log(`typing ${keys} characters into ${file} line ${line} (at ${Math.round(at * 100)}% of the file), one every ${interval} ms`);
  for (let k = 0; k < keys; k++) {
    const ch = typed[k % typed.length]!;
    const ins = new TextEncoder().encode(ch);
    session.receive({ type: 'files', changes: [{ file, version: ++version, edits: [{ from: offset, to: offset, insert: ins }] }] });
    offset += ins.length;
    session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
    await sleep(interval);
  }
  typing = false;
  await settled(lastEpoch - 1);
  while (exporting) await sleep(10);
  if (exportTo) console.log(`exports while typing: ${exportsDone} finished (${exportMs.map((x) => x.toFixed(0)).join(', ')} ms each), to ${exportTo}`);
  const ts = c.timings.slice(before);
  for (const l of statsLines(ts)) console.log(l);
  const s = conductor.keystrokeStats(ts);
  const parts = { restore: s.restore.p50, replay: s.replay.p50, target: s.target.p50, wait: s.wait.p50 };
  const top = Object.entries(parts).sort((x, y) => y[1] - x[1])[0]!;
  console.log(`dominant stage at p50: ${top[0]} (${top[1].toFixed(1)} ms of ${s.total.p50.toFixed(1)} ms)`);
  console.log(`engine totals: ${JSON.stringify(session.host!.totals)}`);
  const out = a.str('json', '');
  if (out) fs.writeFileSync(out, JSON.stringify({ main, file, line, at, keys, interval, pages, preview, firstPageMs: firstPage, open, wholePassMs: p2 - p0, stats: s, timings: ts, totals: session.host!.totals, counts: c.counts }, null, 1));
  session.dispose();
  return 0;
}

/** `--opens n`: time from the open message to the first page, n opens in one process (gate 6). */
async function opens(root: string, main: string, n: number, warm: boolean, resources: ReturnType<typeof resourcesOf>): Promise<number> {
  if (warm) {
    const t = performance.now();
    const w = warmUp({ resources });
    console.log(`warm-up: ${await w.done} in ${(performance.now() - t).toFixed(0)} ms`);
  }
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    let first = -1;
    let done!: (phase: string) => void;
    const end = new Promise<string>((r) => (done = r));
    const s = new Session(
      {
        emit: (m: SessionMessage) => {
          if (m.type === 'page' && first < 0) first = performance.now() - t0;
          if (m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed')) done(m.phase);
        },
        cacheDir: '/tmp',
      },
      { resources },
    );
    s.receive({ type: 'open', root, main, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 } } });
    const phase = await end;
    const o = s.conductor?.open;
    const parts = o && o.booted !== undefined && o.firstPage !== undefined ? ` (distribution and format ${(o.started - t0).toFixed(0)}, boot ${(o.booted - o.started).toFixed(0)}, page 1 ${(o.firstPage - o.booted).toFixed(0)})` : '';
    console.log(`open ${i + 1}: first page ${first.toFixed(1)} ms${parts}; ${phase}; trees ${s.host?.options.tree.label ?? '?'}`);
    s.dispose();
  }
  return 0;
}
