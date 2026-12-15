/**
 * The cost of patch 0019's record (docs/04 §2.6): a document typeset with no prefix set and with
 * the prefixes r@ and b@ set (records taken at every yield, as the session would), alternately,
 * `n` runs each after one warm-up pass that makes the .aux, .toc and the rest. Prints the times
 * and the medians.
 *
 *   TEXFORGE_ENGINE_DIR=<engines> node --expose-gc packages/engine-wasm/bench/aux-hooks.ts <dir> <main.tex> [pdftex|luatex] [n] [inputs]
 *
 * `inputs`: a directory of packages the test tree lacks (book300 needs pict2e), mounted read-only
 * and searched first (TEXINPUTS).
 *
 * For LuaTeX also set TEXFORGE_LUATEX_VAR to a cache tree made for that engine (the LuaTeX tests
 * make one).
 */
import fs from 'node:fs';
import path from 'node:path';
import { Engine, TF_MODE_DEFAULT } from '../src/index.ts';
import { DirFs } from '../src/dir-fs.ts';
import { CNF, ENV, SDE, TEXMF } from '../test/helpers.ts';
import { LUA_ENV, LUAVAR } from '../test/luatex-helpers.ts';

const [dir, main, kindArg, nArg, inputs] = process.argv.slice(2);
if (!dir || !main) throw new Error('usage: aux-hooks.ts <dir> <main.tex> [pdftex|luatex] [n]');
const kind = kindArg === 'luatex' ? 'luatex' : 'pdftex';
const n = Number(nArg ?? 3);
const job = main.replace(/\.tex$/, '');

function walk(root: string, rel = '', into = new Map<string, Uint8Array>()): Map<string, Uint8Array> {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, r, into);
    else into.set(r, fs.readFileSync(path.join(root, r)));
  }
  return into;
}
const source = walk(dir);

async function typeset(prefixes: string[], extra: Map<string, Uint8Array>): Promise<{ ms: number; uses: number; clock: bigint; pages: number; history: number; outputs: Map<string, Uint8Array> }> {
  const files: Record<string, string | Uint8Array> = { '/t/0/web2c/texmf.cnf': CNF };
  for (const [r, d] of source) files['/p/' + r] = d;
  for (const [r, d] of extra) files['/p/' + r] = d;
  const mounts: Record<string, string> = { '/t/0': TEXMF };
  if (kind === 'luatex') mounts['/v'] = LUAVAR;
  if (inputs) mounts['/t/1'] = inputs;
  const dfs = new DirFs({ mounts, files, dirs: ['/p', '/v', '/tmp', '/home'] });
  const env: Record<string, string> = kind === 'luatex' ? { ...LUA_ENV } : { ...ENV, TEXMFCNF: '/t/0/web2c' };
  if (inputs) env.TEXINPUTS = '/t/1:';
  const args =
    kind === 'pdftex'
      ? ['-fmt=latex', '-interaction=nonstopmode', '-no-parse-first-line', '-output-format=pdf', `-jobname=${job}`, main!]
      : ['-fmt=lualatex', '-progname=lualatex', '-interaction=nonstopmode', '--utc', '-output-format=pdf', `-jobname=${job}`, main!];
  (globalThis as { gc?: () => void }).gc?.();
  const t0 = performance.now();
  const e = await Engine.create({ kind, fs: dfs, env, now: SDE, mode: TF_MODE_DEFAULT });
  if (prefixes.length) e.setUsePrefixes(prefixes);
  e.boot(args);
  let uses = 0;
  for (;;) {
    const r = e.run(2048);
    e.ctl.event = 0;
    if (prefixes.length) uses += e.takeUses().uses.length;
    if (r === 'end') break;
  }
  const history = e.finish();
  const ms = performance.now() - t0;
  const outputs = new Map<string, Uint8Array>();
  for (const [p, d] of dfs.outputs()) if (p.startsWith('/p/')) outputs.set(p.slice(3), d);
  return { ms, uses, clock: e.ctl.clock, pages: e.ctl.pages, history, outputs };
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const warm = await typeset([], new Map());
console.log(`warm-up pass: ${warm.ms.toFixed(0)} ms, clock ${warm.clock}, ${warm.pages} pages, history ${warm.history}`);
const extra = new Map([...warm.outputs].filter(([r]) => !r.endsWith('.log') && !r.endsWith('.pdf')));
const times: Record<'unset' | 'set', number[]> = { unset: [], set: [] };
let records = 0;
for (let i = 0; i < n; i++) {
  for (const which of ['unset', 'set'] as const) {
    const r = await typeset(which === 'set' ? ['r@', 'b@'] : [], extra);
    times[which].push(r.ms);
    if (which === 'set') records = r.uses;
    console.log(`${which.padEnd(5)} ${r.ms.toFixed(0)} ms, clock ${r.clock}${which === 'set' ? `, ${r.uses} records` : ''}`);
  }
}
if (n > 0) console.log(`${kind} ${main}: median unset ${median(times.unset).toFixed(0)} ms, set ${median(times.set).toFixed(0)} ms (${records} records)`);
