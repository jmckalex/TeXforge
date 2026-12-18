// Drives one session through one phase of LuaLaTeX's start, for the memory measurement
// (instrument.ts logs what happens). Refuses to run without a TEXFORGE_DATA_DIR.
//
//   node --no-warnings --import ./scripts/lua-memory/instrument.ts scripts/lua-memory/drive.ts \
//     <main.tex> --stop format|seed|xeseed|settled [--edits N] [--engine lualatex] [--export out.pdf]
//
// --stop format: exit once the format is built; seed: once LuaLaTeX's cache tree is seeded;
// xeseed: once XeTeX's font list is made (with --engine xelatex);
// settled: once the document has settled, then make N edits (each waits to settle), optionally
// an export, then exit. The edits replace the word EDITPOINT in the main file (in memory only).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { Session, developmentResources } from '@texforge/core';

const log = globalThis.__memlog ?? (() => undefined);
const argv = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1]! : d;
};
const data = process.env.TEXFORGE_DATA_DIR;
if (!data || !/scratchpad|\/tmp\//.test(data)) {
  console.error('drive.ts: TEXFORGE_DATA_DIR must be set to a scratch folder');
  process.exit(2);
}
const file = path.resolve(argv[0]!);
const root = path.dirname(file);
const main = path.basename(file);
const stop = opt('stop', 'settled');
const edits = Number(opt('edits', '0'));
const engine = opt('engine', 'lualatex') as 'lualatex';
const exportTo = opt('export', '');
const t0 = performance.now();
const ms = () => Math.round(performance.now() - t0);
const mem = () => {
  const r = process.resourceUsage();
  return { maxRssMiB: Math.round(r.maxRSS / 1024), rssMiB: Math.round(process.memoryUsage.rss() / 1048576), alive: globalThis.__memAlive?.(), reads: globalThis.__memReads?.() };
};

let waiter: ((m: SessionMessage) => boolean) | null = null;
let wake: (() => void) | null = null;
const resources = developmentResources();
if (resources.dataDir !== data) throw new Error(`data dir ${resources.dataDir} is not ${data}`);
const session = new Session(
  {
    emit: (m: SessionMessage) => {
      if (m.type === 'status') {
        log({ ev: 'mark', what: 'status', phase: m.phase, detail: (m as { detail?: string }).detail ?? '', current: (m as { current?: number }).current });
        console.log(`${(ms() / 1000).toFixed(1)}s ${m.phase} ${(m as { detail?: string }).detail ?? ''}`);
      } else if (m.type === 'diagnostics') {
        for (const d of m.items) if (d.severity === 'error') console.log(`  error: ${d.message.slice(0, 200)}`);
      } else if (m.type === 'export') {
        log({ ev: 'mark', what: 'export', ok: m.ok });
      }
      if (waiter && waiter(m)) {
        waiter = null;
        wake?.();
      }
    },
    cacheDir: path.join(root, '.texforge'),
  },
  { resources },
);
const until = (f: (m: SessionMessage) => boolean) => new Promise<void>((r) => ((waiter = f), (wake = r)));
const settled = (m: SessionMessage) => m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed');
const finish = (what: string) => {
  // TEXFORGE_MEMLOG_VMMAP=<prefix>: the process's footprint by kind and vmmap's summary, now.
  const vm = process.env.TEXFORGE_MEMLOG_VMMAP;
  if (vm) {
    fs.writeFileSync(`${vm}-footprint.txt`, execFileSync('/usr/bin/footprint', ['-p', String(process.pid)], { encoding: 'utf8' }));
    fs.writeFileSync(`${vm}-vmmap.txt`, execFileSync('/usr/bin/vmmap', ['--summary', String(process.pid)], { encoding: 'utf8', maxBuffer: 64 << 20 }));
  }
  const r = { what, ms: ms(), ...mem(), session: session.memory() };
  log({ ev: 'mark', ...r });
  console.log(JSON.stringify(r));
  // With --expose-gc: what is still referenced (not merely uncollected).
  const gc = (globalThis as { gc?: () => void }).gc;
  if (gc) {
    gc();
    gc();
    const after = { what: `${what}, after gc()`, ...mem(), arrayBuffersMiB: Math.round(process.memoryUsage().arrayBuffers / 1048576) };
    log({ ev: 'mark', ...after });
    console.log(JSON.stringify(after));
    if (process.env.TEXFORGE_MEMLOG_FOOTPRINT) {
      // macOS: the process's footprint now (what memory pressure counts), after the collection.
      const out = execFileSync('/usr/bin/footprint', [String(process.pid)], { encoding: 'utf8' });
      const line = out.split('\n').find((l) => /Footprint:/.test(l)) ?? out.split('\n').slice(0, 3).join(' | ');
      log({ ev: 'mark', what: 'footprint after gc', line });
      console.log(`footprint after gc: ${line.trim()}`);
    }
  }
  session.dispose();
  process.exit(0);
};

log({ ev: 'mark', what: 'open', file, stop, edits });
const done =
  stop === 'format'
    ? until((m) => m.type === 'status' && /^built .*\.fmt/.test((m as { detail?: string }).detail ?? ''))
    : stop === 'seed'
      ? until((m) => m.type === 'status' && /font cache ready|font name database up to date/.test((m as { detail?: string }).detail ?? ''))
      : stop === 'xeseed'
        ? until((m) => m.type === 'status' && /font list ready|font list up to date/.test((m as { detail?: string }).detail ?? ''))
        : until(settled);
session.receive({ type: 'open', root, main, engine, settings: { shellEscape: 'off', bibliography: 'auto', date: 'today', nativePrograms: false, outside: 'any' } });
await done;
if (stop !== 'settled') finish(stop);
log({ ev: 'mark', what: 'settled', ms: ms(), ...mem(), session: session.memory() });
const text = fs.readFileSync(file, 'utf8');
for (let i = 1; i <= edits; i++) {
  const t = text.replace('EDITPOINT', `EDITPOINT ${'edit '.repeat(i)}`);
  const p = until(settled);
  session.receive({ type: 'files', changes: [{ file: main, version: i + 1, text: new TextEncoder().encode(t) }] });
  await p;
  log({ ev: 'mark', what: `edit ${i} settled`, ms: ms(), ...mem(), session: session.memory() });
}
if (exportTo) {
  const p = until((m) => m.type === 'export');
  session.receive({ type: 'export', to: path.resolve(exportTo), engine: 'wasm', id: 1 } as never);
  await p;
}
finish('settled');
