// One document through TeXforge's session on the dvips route, as the application opens it, timed.
// Run by bench.ts in a fresh process per document (so "cold" is cold); prints one line
// `RESULT {json}`.
//
//   node --no-warnings scripts/dvips-bench/session.ts <folder with main.tex> [--dvi <dir>] [--no-warm] [--no-export]
//     [--shell-escape restricted|off|full]
//
// Cold: the first open in this process (workers started, modules compiled, nothing converted),
// the project's cache folder empty. Then an edit on page 1 and one on the last page (each from
// the keystroke to that page updated, then settled), then the export. Warm: the document opened
// again in a new session of the same process, the converter's workers kept running (as when the
// application has converted pages before). `--dvi`: each page's DVI, as the converter was given
// it, is written there (split.ts converts them again, step by step).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { Session, developmentResources } from '@texforge/core';
import { defaultDvips } from '../../packages/core/src/session/dvips-route.ts';
import type { DvipsFactory, SessionConverter } from '../../packages/core/src/session/dvips-route.ts';

const argv = process.argv.slice(2);
const flag = (k: string) => argv.includes(`--${k}`);
const opt = (k: string): string | null => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1]! : null;
};
const root = path.resolve(argv[0]!);
const main = 'main.tex';
const dviDir = opt('dvi');
/** The application's default is 'restricted'. */
const shellEscape = (opt('shell-escape') ?? 'restricted') as 'off' | 'restricted' | 'full';
const data = process.env.TEXFORGE_DATA_DIR;
if (!data) {
  console.error('session.ts: set TEXFORGE_DATA_DIR to a scratch folder');
  process.exit(2);
}

/** Each conversion the session asked for: page (1-based, 0 for the export), its times. */
interface Conversion {
  page: number;
  at: number;
  ms: { queued: number; dvips: number; pdf: number; total: number } | null;
  status: string;
  bytes: number;
}
let conversions: Conversion[] = [];
const t0 = performance.now();
const now = () => performance.now() - t0;

// The session's converter, wrapped: each result's times are kept. One extra handle on the shared
// converter is held to the end, so the warm session finds its workers running.
let held: SessionConverter | null = null;
const timed: DvipsFactory = (o) => {
  const c = defaultDvips(o);
  if (typeof c === 'string') return c;
  if (!held) {
    const h = defaultDvips(o);
    if (typeof h !== 'string') held = h;
  }
  return {
    ...c,
    page: async (r) => {
      const res = await c.page(r);
      conversions.push({ page: r.page, at: now(), ms: res.ms ?? null, status: res.status, bytes: res.pdf?.length ?? 0 });
      if (dviDir && res.status !== 'cancelled') fs.writeFileSync(path.join(dviDir, `p${String(r.page).padStart(3, '0')}.dvi`), r.dvi);
      return res;
    },
    document: async (r) => {
      const res = await c.document(r);
      conversions.push({ page: 0, at: now(), ms: res.ms ?? null, status: res.status, bytes: res.pdf?.length ?? 0 });
      return res;
    },
  };
};
if (dviDir) fs.mkdirSync(dviDir, { recursive: true });

type Waiter = { test: (m: SessionMessage) => boolean; resolve: (m: SessionMessage) => void };
const waiters: Waiter[] = [];
const until = (test: (m: SessionMessage) => boolean, limitMs = 300_000): Promise<SessionMessage | null> =>
  new Promise((resolve) => {
    const w: Waiter = { test, resolve };
    waiters.push(w);
    setTimeout(() => {
      const i = waiters.indexOf(w);
      if (i >= 0) {
        waiters.splice(i, 1);
        resolve(null);
      }
    }, limitMs).unref();
  });
const settled = (m: SessionMessage) => m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed');

interface OpenTimes {
  firstPageMs: number | null;
  settleMs: number | null;
  lastPageMs: number | null;
  pages: number;
  phase: string;
  errors: string[];
}

function makeSession(): { session: Session; pagesSeen: Map<number, number>; errors: string[] } {
  const pagesSeen = new Map<number, number>();
  const errors: string[] = [];
  const session = new Session(
    {
      emit: (m: SessionMessage) => {
        if (m.type === 'page') pagesSeen.set(m.index, now());
        if (m.type === 'diagnostics') for (const d of m.items) if (d.severity === 'error' && errors.length < 5) errors.push(d.message.slice(0, 160));
        for (const w of [...waiters]) {
          if (w.test(m)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.resolve(m);
          }
        }
      },
      cacheDir: path.join(root, '.texforge'),
    },
    { resources: developmentResources(), dvips: timed },
  );
  return { session, pagesSeen, errors };
}

async function open(): Promise<{ s: ReturnType<typeof makeSession>; times: OpenTimes }> {
  const s = makeSession();
  const start = now();
  const first = until((m) => m.type === 'page');
  const done = until(settled);
  s.session.receive({ type: 'open', root, main, engine: 'latex', settings: { shellEscape, bibliography: 'auto', date: 'today', nativePrograms: false, outside: 'any' } });
  // As the application's preview does: page 1 in view.
  s.session.receive({ type: 'view', pages: { first: 0, last: 0 }, cursor: null, follow: false });
  const f = await first;
  const d = (await done) as Extract<SessionMessage, { type: 'status' }> | null;
  const last = Math.max(...s.pagesSeen.values());
  return {
    s,
    times: {
      firstPageMs: f ? s.pagesSeen.get(0)! - start : null,
      settleMs: d ? now() - start : null,
      lastPageMs: s.pagesSeen.size ? last - start : null,
      pages: d?.current ?? 0,
      phase: d?.phase ?? 'timeout',
      errors: s.errors,
    },
  };
}

const text = fs.readFileSync(path.join(root, main), 'utf8');
let version = 1;
let current = text;

/** Change the marker word (FIRSTMARK or LASTMARK) and time the keystroke to that page updated. */
async function edit(s: ReturnType<typeof makeSession>, marker: string, page: number): Promise<{ pageMs: number | null; settleMs: number | null }> {
  const i = current.indexOf(marker);
  if (i < 0) throw new Error(`no ${marker} in the document`);
  // a letter changed, alternately: the line breaks stay as they were
  const next = current[i + marker.length - 1] === 'K' ? 'X' : 'K';
  current = current.slice(0, i + marker.length - 1) + next + current.slice(i + marker.length);
  const v = ++version;
  const start = now();
  const shown = until((m) => m.type === 'page' && m.index === page && m.versions[main] === v);
  const done = until((m) => settled(m) && (m as { epoch: number }).epoch >= 0);
  s.session.receive({ type: 'files', changes: [{ file: main, version: v, text: new TextEncoder().encode(current) }] });
  const p = await shown;
  const pageMs = p ? now() - start : null;
  await done;
  // the settle that follows this edit, not one already on its way
  const settleMs = now() - start;
  return { pageMs, settleMs };
}

const result: Record<string, unknown> = { doc: path.basename(root), shellEscape, load: os.loadavg().map((x) => Math.round(x * 10) / 10), cpus: os.cpus().length };
const cold = await open();
result.cold = cold.times;
const coldConversions = conversions;
conversions = [];
const pages = cold.times.pages;
if (cold.times.phase === 'settled' && pages > 0) {
  result.editFirst = await edit(cold.s, 'FIRSTMARK', 0);
  result.editLast = await edit(cold.s, 'LASTMARK', pages - 1);
  if (!flag('no-export')) {
    await new Promise((r) => setTimeout(r, 500));
    const out = path.join(os.tmpdir(), `dvips-bench-${process.pid}.pdf`);
    const e0 = now();
    const exported = until((m) => m.type === 'export', 600_000);
    cold.s.session.receive({ type: 'export', to: out, engine: 'wasm', id: 1 });
    const e = (await exported) as Extract<SessionMessage, { type: 'export' }> | null;
    result.export = { ms: now() - e0, ok: e?.ok ?? false, bytes: fs.existsSync(out) ? fs.statSync(out).size : 0 };
    fs.rmSync(out, { force: true });
  }
}
const editConversions = conversions;
conversions = [];
cold.s.session.dispose();
if (!flag('no-warm')) {
  const warm = await open();
  result.warm = warm.times;
  warm.s.session.dispose();
}
const warmConversions = conversions;

/** Per page conversion times (the cold open's), and the handover: what is not dvips, Ghostscript or waiting. */
const summary = (cs: Conversion[]) =>
  cs.filter((c) => c.ms && c.status !== 'cancelled').map((c) => ({
    page: c.page,
    queued: round(c.ms!.queued),
    dvips: round(c.ms!.dvips),
    pdf: round(c.ms!.pdf),
    handover: round(c.ms!.total - c.ms!.queued - c.ms!.dvips - c.ms!.pdf),
    total: round(c.ms!.total),
    bytes: c.bytes,
  }));
result.conversions = { cold: summary(coldConversions), edits: summary(editConversions), warm: summary(warmConversions) };
result.rssMiB = Math.round(process.memoryUsage.rss() / 1048576);
result.maxRssMiB = Math.round(process.resourceUsage().maxRSS / 1024);
await (held as SessionConverter | null)?.close();
console.log('RESULT ' + JSON.stringify(result));
process.exit(0);

function round(x: number): number {
  return Math.round(x * 10) / 10;
}
