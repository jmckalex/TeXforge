// Saved typesetting (persist/, docs/06 §7), measured: for each document, a cold open (the format
// built and the engine's code compiled, as in the app after its warm-up) against an open that reads
// the saved session back. Time to the first live page and to settled; then one keystroke on the
// first page, sent as soon as the open is settled, and the time to its page (the status's
// keystrokeToPage). The size on disk, and what the save took.
//
//   TEXFORGE_DATA_DIR=<scratch> MPTIKZ_DIR=… node packages/core/bench/saved-typesetting.ts <scratch dir> [documents…]
//
// With NEXT_DAY=1 the opens that read the saved session back are on the next day (docs/05 §5, the
// clock): the cold column is then what reopening on a new day cost before patch 0060 (a run from
// the beginning), and the read-back column says where the run went on from.
//
// Documents: corpus names (default article, fontspec, article-xelatex, book-300).
import fs from 'node:fs';
import path from 'node:path';
import type { EngineName, SessionMessage } from '@texforge/protocol';
import { documentFiles, getDocument, writeFiles } from '../../../corpus/lib/corpus.ts';
import { Session } from '../src/session/session.ts';
import type { SaveReport } from '../src/persist/saved-session.ts';

const [out, ...names] = process.argv.slice(2);
if (!out || !process.env.TEXFORGE_DATA_DIR) throw new Error('usage: TEXFORGE_DATA_DIR=<scratch> saved-typesetting.ts <scratch dir> [documents]');
const docs = names.length > 0 ? names : ['article', 'fontspec', 'article-xelatex', 'book-300'];
const enc = new TextEncoder();
const DATE = { fixed: 1735732800 };
const LATER = process.env.NEXT_DAY ? { fixed: DATE.fixed + 86400 } : DATE;

interface Run {
  firstPage: number;
  settled: number;
  keystroke: number;
  pages: number;
  adoption: string;
  report: SaveReport | null;
  store?: string;
  thawed?: number;
}

async function drive(session: Session, until: () => boolean, limitMs = 900_000): Promise<void> {
  const t0 = performance.now();
  for (let i = 0; !until(); i++) {
    if (performance.now() - t0 > limitMs) throw new Error('timed out');
    const s = await session.step();
    if (i % 50 === 49) await new Promise((r) => setImmediate(r));
    if (!s.busy && !until()) await new Promise((r) => setTimeout(r, s.wakeAt !== undefined ? Math.max(0, Math.min(20, s.wakeAt - session.clock.now())) : 2));
  }
}

/** One open; saved when settled if `save`; then one keystroke at `edit`. */
async function once(dir: string, main: string, engine: EngineName, cache: string | null, edit: { file: string; at: number }, save = false, pause = 0, date = DATE): Promise<Run> {
  const messages: SessionMessage[] = [];
  const times: number[] = [];
  const session = new Session(
    {
      emit: (m) => {
        messages.push(m);
        times.push(performance.now());
      },
      cacheDir: path.join(out!, 'c'),
    },
    { autoRun: false, ...(cache ? { saved: { dir: cache, idleMs: 3_600_000 } } : {}) },
  );
  try {
    const t0 = performance.now();
    session.receive({ type: 'open', root: dir, main, engine, settings: { shellEscape: 'off', bibliography: 'auto', date } });
    const settledAt = () => messages.findIndex((m) => m.type === 'status' && m.phase === 'settled');
    await drive(session, () => settledAt() >= 0);
    const first = messages.findIndex((m) => m.type === 'page');
    const a = session.adoption;
    const run: Run = { firstPage: times[first]! - t0, settled: times[settledAt()]! - t0, keystroke: NaN, pages: messages.filter((m) => m.type === 'page').length, adoption: a ? `${a.outcome}${a.from ? ` from ${a.from.kind} at ${a.from.clock}` : a.outcome === 'partly' ? ' from boot' : ''}, ${a.ms.toFixed(0)} ms` : '-', report: null };
    if (save) {
      session.saveNow();
      run.report = session.saver?.last ?? null;
      // kept as saved (the keystroke below would be saved on close)
      fs.cpSync(cache!, `${cache}.saved`, { recursive: true });
    }
    if (pause > 0) {
      const p0 = performance.now();
      const until = p0 + pause;
      await drive(session, () => session.thawPending === 0 || performance.now() >= until);
      run.thawed = session.thawPending === 0 ? performance.now() - p0 : NaN;
      await drive(session, () => performance.now() >= until);
    }
    run.store = `${session.host?.store.ids().filter((id) => session.host!.store.isCold(id)).length} cold of ${session.host?.store.ids().length}`;
    const from = messages.length;
    const k0 = performance.now();
    session.receive({ type: 'files', changes: [{ file: edit.file, version: 1, edits: [{ from: edit.at, to: edit.at, insert: enc.encode('X') }] }] });
    const keyed = () => messages.slice(from).find((m) => m.type === 'status' && m.ms?.keystrokeToPage !== undefined);
    await drive(session, () => keyed() !== undefined);
    const k = keyed();
    run.keystroke = k?.type === 'status' && k.ms?.keystrokeToPage !== undefined ? k.ms.keystrokeToPage : performance.now() - k0;
    return run;
  } finally {
    session.dispose();
  }
}

function size(dir: string): number {
  let n = 0;
  for (const f of fs.readdirSync(dir, { recursive: true }) as string[]) {
    const st = fs.statSync(path.join(dir, f));
    if (st.isFile()) n += st.size;
  }
  return n;
}

const mib = (b: number) => `${(b / 2 ** 20).toFixed(1)} MiB`;
const rows: string[] = [];
for (const name of docs) {
  const doc = getDocument(name);
  const dir = path.join(out, 'docs', name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  writeFiles(dir, documentFiles(doc));
  const main = doc.manifest.main;
  const engine = doc.manifest.engine;
  const cache = path.join(out, 'cache', name);
  fs.rmSync(cache, { recursive: true, force: true });
  fs.rmSync(`${cache}.saved`, { recursive: true, force: true });
  // the keystroke: in the first paragraph after the first \section (of the main file, or of the first chapter)
  let file = main;
  let text = fs.readFileSync(path.join(dir, main), 'latin1');
  if (!/\\section/.test(text.slice(text.indexOf('\\begin{document}')))) {
    const inc = /\\(?:include|input)\{([^}]+)\}/.exec(text.slice(text.indexOf('\\begin{document}')));
    if (inc) {
      file = inc[1]!.endsWith('.tex') ? inc[1]! : `${inc[1]}.tex`;
      text = fs.readFileSync(path.join(dir, file), 'latin1');
    }
  }
  const sec = text.indexOf('\\section', Math.max(0, text.indexOf('\\begin{document}')));
  const at = text.indexOf('\n\n', sec) + 2;
  const edit = { file, at };

  // warm: the format built and the engine compiled
  await once(dir, main, engine, null, edit);
  const cold = await once(dir, main, engine, cache, edit, true);
  fs.rmSync(cache, { recursive: true, force: true });
  fs.renameSync(`${cache}.saved`, cache);
  const disk = size(cache);
  fs.cpSync(cache, `${cache}.saved`, { recursive: true });
  const restored = await once(dir, main, engine, cache, edit, false, 0, LATER);
  fs.rmSync(cache, { recursive: true, force: true });
  fs.renameSync(`${cache}.saved`, cache);
  const later = await once(dir, main, engine, cache, edit, false, 3000, LATER);
  console.log(`${name}: keystroke 3 s after a restored open ${later.keystroke.toFixed(0)} ms (${later.store}; all raw ${later.thawed?.toFixed(0)} ms after settled); at once ${restored.keystroke.toFixed(0)} ms (${restored.store})`);
  const r = cold.report;
  const row = `| ${name} | ${engine} | ${doc.manifest.pages} | ${cold.firstPage.toFixed(0)} | ${restored.firstPage.toFixed(0)} | ${cold.settled.toFixed(0)} | ${restored.settled.toFixed(0)} | ${cold.keystroke.toFixed(0)} | ${restored.keystroke.toFixed(0)} | ${mib(disk)} | ${r ? `${r.ms.toFixed(0)} ms (capture ${r.captureMs.toFixed(0)}), ${r.checkpoints} checkpoints, state ${mib(r.stateBytes)}` : 'not saved'} | ${restored.adoption} |`;
  rows.push(row);
  console.log(row);
}
console.log('\n| document | engine | pages | first page cold | first page restored | settled cold | settled restored | keystroke cold | keystroke restored | on disk | save | read back |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(r);
