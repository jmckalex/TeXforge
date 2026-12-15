// Shared by the mid-document benchmarks (handover/perf-mid-document.md): open a project in a real
// session (pdfLaTeX or LuaLaTeX, real clock) and wait for it to settle.
//
// TF_CORE=<dir>/packages/core/src runs another copy of the core (a `git archive` of an earlier
// commit, with a node_modules link beside it) for before-and-after comparisons.
import os from 'node:os';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import type { Session as SessionType } from '../../src/session/session.ts';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function args(argv = process.argv.slice(2)): { opt: (k: string, d: string) => string; flag: (k: string) => boolean } {
  return {
    opt: (k, d) => {
      const i = argv.indexOf(`--${k}`);
      return i >= 0 ? argv[i + 1]! : d;
    },
    flag: (k) => argv.includes(`--${k}`),
  };
}

export async function loadSession(): Promise<typeof SessionType> {
  const here = path.dirname(new URL(import.meta.url).pathname);
  if (process.env.TF_CORE) {
    // The copy has no engines, texdist data or mp-tikz-wasm beside it: this repository's.
    const repo = path.resolve(here, '../../../..');
    process.env.TEXFORGE_ENGINE_DIR ??= path.join(repo, 'engines', 'dist');
    process.env.TEXFORGE_TEXDIST_DIR ??= path.join(repo, 'packages', 'texdist');
    process.env.MPTIKZ_DIR ??= path.resolve(repo, '..', 'mp-tikz-wasm');
  }
  const core = process.env.TF_CORE ?? path.join(here, '../../src');
  const mod = (await import(path.join(core, 'session/session.ts'))) as { Session: typeof SessionType };
  return mod.Session;
}

export interface Opened {
  session: SessionType;
  /** The last status phase and its epoch. */
  phase: () => { phase: string; epoch: number; detail: string };
  /** Until settled or failed in an epoch after `after`, with nothing left to run. */
  settled: (after: number, limitMs?: number) => Promise<boolean>;
  openMs: number;
}

export async function openProject(o: { root: string; main: string; engine: 'pdflatex' | 'lualatex'; emit: (m: SessionMessage) => void; conductor?: { speculate?: boolean; auxInject?: boolean; auxCite?: boolean } }): Promise<Opened> {
  const Session = await loadSession();
  let phase = '';
  let epoch = 0;
  let detail = '';
  const t0 = performance.now();
  const session = new Session(
    {
      emit: (m: SessionMessage) => {
        if (m.type === 'status') {
          phase = m.phase;
          epoch = m.epoch;
          detail = m.detail ?? '';
        }
        o.emit(m);
      },
      cacheDir: process.env.TF_BENCH_CACHE ?? path.join(os.tmpdir(), 'texforge-bench-cache'),
    },
    o.conductor ? { conductor: o.conductor } : {},
  );
  session.receive({ type: 'open', root: o.root, main: o.main, engine: o.engine, settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 }, outside: 'any' } });
  const settled = async (after: number, limitMs = 600_000): Promise<boolean> => {
    const start = performance.now();
    for (;;) {
      if ((phase === 'settled' || phase === 'failed') && epoch > after && session.conductor?.quiet) return true;
      if (performance.now() - start > limitMs) return false;
      await sleep(5);
    }
  };
  await settled(-1);
  if (phase === 'failed') throw new Error(`the project did not open: ${detail}`);
  return { session, phase: () => ({ phase, epoch, detail }), settled, openMs: performance.now() - t0 };
}

/** A byte offset in the middle of a prose line near `fraction` of the file. */
export function proseOffset(text: string, fraction: number): number {
  const lines = text.split('\n');
  const starts: number[] = [];
  let off = 0;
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

/** The start of a paragraph (a prose line after a blank line) near `fraction` of the file. */
export function paragraphStart(text: string, fraction: number): number {
  const lines = text.split('\n');
  const starts: number[] = [];
  let off = 0;
  for (const l of lines) {
    starts.push(off);
    off += Buffer.byteLength(l, 'utf8') + 1;
  }
  const want = Math.floor(lines.length * fraction);
  for (let d = 0; d < lines.length; d++) {
    for (const i of [want + d, want - d]) {
      if (i <= 0 || i >= lines.length || lines[i - 1]!.trim() !== '' || lines[i]!.length < 40 || /^\s*[\\%{}]/.test(lines[i]!)) continue;
      return starts[i]!;
    }
  }
  throw new Error('no paragraph start found');
}

export const median = (xs: ReadonlyArray<number | null | undefined>): number => quantile(xs, 0.5);

export function quantile(xs: ReadonlyArray<number | null | undefined>, p: number): number {
  const s = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))]! : NaN;
}
