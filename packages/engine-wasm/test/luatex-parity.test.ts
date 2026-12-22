/**
 * M9, Stage A gate 1: tfluatex against mp-tikz-wasm's stock luatex.wasm, with the hooks off (mode 0)
 * and on (line input, clock, diagnostics), on the three LuaLaTeX test documents: the same bytes for
 * every file in /p (.pdf, .log, .aux, .toc, the file \directlua writes) and for the luaotfload cache
 * in /v, both with the seeded cache (warm) and starting from none (cold: both engines build the
 * names database and the font caches).
 *
 * Both engines read the same lualatex.fmt (built by tfluatex, ensureLuaVar) and the same tree, and
 * both see the clock fixed at SDE in UTC: tfluatex through tf.now (TfMode.CLOCK) or, in mode 0,
 * through Engine's hostClock; the stock one through the same import replacements (runStockLua). The
 * stock program reads the host's clock for Lua's string-hash seed and for luaotfload's timestamps,
 * so without that two stock runs of the same job differ.
 *
 * One thing no fixed clock removes: Lua's string-hash seed also mixes in four addresses (the Lua
 * state, a stack variable, a static object, a function), so the iteration order of Lua tables
 * depends on the program's memory layout -- which differs between any two builds, and within one
 * build when only the size of the environment differs. A few statistics in the log follow it
 * ("58 fonts using 17476351 bytes"), and so does one cache file luaotfload writes cold
 * (garamond-math.lua and .luc: same length, tables serialised in another order). Such a line is
 * accepted where it differs only if the stock program itself prints it differently when its memory
 * layout is moved (the same run with one more environment variable), and such a file only if it is
 * byte for byte what the moved stock run wrote; every other byte must match.
 *
 * At most two LuaTeX instances are referenced at a time; run with node --expose-gc to free them
 * promptly (gcNow).
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TfMode } from '../src/index.ts';
import type { Files, Outputs } from './helpers.ts';
import {
  digestMap,
  directluaDoc,
  ensureLuaVar,
  garamondDoc,
  gcNow,
  haveLuaEngine,
  haveLuaReference,
  lmDoc,
  lockLuaTests,
  LUA_BUILD,
  LUA_LOCK_WAIT_MS,
  LUAVAR,
  MANIFEST,
  runLuaWhole,
  runStockLua,
  unlockLuaTests,
  walkDisk,
} from './luatex-helpers.ts';
import type { LuaFsOptions } from './luatex-helpers.ts';

const HOOKS = TfMode.LINES | TfMode.CLOCK | TfMode.DIAG;
const dec = new TextDecoder();
const DOCS: Record<string, () => string> = {
  'Latin Modern': () => lmDoc(6),
  'fontspec, EB Garamond, unicode-math': () => garamondDoc(6),
  '\\directlua writing and reading a file': () => directluaDoc(),
};

interface Result {
  status: number;
  outputs: Outputs;
  v: Map<string, Uint8Array>;
}

const logLines = (o: Outputs) => dec.decode(o.get('doc.log')).split('\n');

/** Lines of the stock log that move with the memory layout: they differ between `a` and `b`. */
function layoutLines(a: Outputs, b: Outputs): Set<number> {
  const x = logLines(a);
  const y = logLines(b);
  const s = new Set<number>();
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) s.add(i);
  return s;
}

/**
 * Compare everything; the log line by line, allowing only `allowed` lines to differ; a file in /v
 * either as stock wrote it or, if stock itself writes it differently when its memory layout moves
 * (`padded`: luaotfload serialises some tables in hash order, and Lua's string-hash seed mixes in
 * addresses; Garamond-Math's cache is one), as the padded stock run wrote it. Returns the log lines
 * that differed.
 */
function expectParity(ours: Result, stock: Result, allowed: Set<number>, padded: Result): number[] {
  const o = new Map(ours.outputs);
  const s = new Map(stock.outputs);
  const ol = logLines(o);
  const sl = logLines(s);
  o.delete('doc.log');
  s.delete('doc.log');
  expect(digestMap(o)).toEqual(digestMap(s));
  const ov = digestMap(ours.v), sv = digestMap(stock.v), pv = digestMap(padded.v);
  expect(Object.keys(ov)).toEqual(Object.keys(sv));
  for (const [p, d] of Object.entries(sv)) {
    if (ov[p] === d) continue;
    // LuaHBTeX's builds fix the time in Lua's seed, and the stock program then writes the same bytes
    // with its layout moved; the order still follows each build's own static layout (the seed's
    // other addresses), and luaotfload numbers the tables it shares in that order (a math kern's
    // `["topleft"]=17` against `=18`): the same file but for those numbers, and its bytecode
    // (.luc) the same length.
    if (LUA_BUILD === 'luahbtex' && renumbered(p, ours.v, stock.v)) continue;
    expect(pv[p] !== d && ov[p] === pv[p], `/v/${p}: ours ${ov[p]}, stock ${d}, stock with another layout ${pv[p]}`).toBe(true);
  }
  expect(ol.length).toBe(sl.length);
  const differing: number[] = [];
  for (let i = 0; i < sl.length; i++) {
    if (ol[i] === sl[i]) continue;
    differing.push(i);
    // LuaHBTeX: the font statistics follow the hash order as above, though the stock program's do not move.
    const stats = LUA_BUILD === 'luahbtex' && FONT_STATS.test(ol[i]!) && FONT_STATS.test(sl[i]!);
    expect(allowed.has(i) || stats, `log line ${i + 1}: ours ${JSON.stringify(ol[i])}, stock ${JSON.stringify(sl[i])}`).toBe(true);
  }
  return differing;
}

/** The log's font statistics (" 58 fonts using 17476351 bytes"). */
const FONT_STATS = /^ \d+ fonts using \d+ bytes$/;

/**
 * A luaotfload cache file `p` that differs between `a` and `b` only in its numbers (shared tables
 * numbered in another hash order): line for line the same with every run of digits taken out; a
 * .luc beside such a .lua the same length.
 */
function renumbered(p: string, a: Map<string, Uint8Array>, b: Map<string, Uint8Array>): boolean {
  const x = a.get(p);
  const y = b.get(p);
  if (!x || !y || x.length !== y.length) return false;
  if (p.endsWith('.luc')) return renumbered(p.replace(/\.luc$/, '.lua'), a, b);
  if (!p.endsWith('.lua')) return false;
  const xl = dec.decode(x).split('\n');
  const yl = dec.decode(y).split('\n');
  return xl.length === yl.length && xl.every((l, i) => l === yl[i] || l.replace(/\d+/g, '#') === yl[i]!.replace(/\d+/g, '#'));
}

/** One run of ours, keeping only what the comparison needs (the instance is dropped). */
async function ours(files: Files, mode: number, fsOpts: LuaFsOptions): Promise<Result> {
  const r = await runLuaWhole(files, mode, undefined, fsOpts);
  return { status: r.status, outputs: r.outputs, v: r.v };
}


// One LuaTeX test file at a time, whatever the runner's parallelism (luatex-helpers.ts).
beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
describe.skipIf(!haveLuaEngine || !haveLuaReference)('tfluatex against the stock luatex.wasm', () => {
  let warm: Map<string, Uint8Array>;
  let cold: Map<string, Uint8Array>;
  beforeAll(async () => {
    await ensureLuaVar();
    warm = walkDisk(LUAVAR);
    warm.delete(MANIFEST);
    cold = new Map([...warm].filter(([p]) => !p.startsWith('luatex-cache/')));
  }, 600_000);

  test('lualatex.fmt is built by tfluatex in PDF mode', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\\begin{document}PDF mode: \\the\\outputmode.\\end{document}\n' };
    // No -output-format: the format alone puts LuaTeX in PDF mode.
    const r = await runLuaWhole(files, 0, ['-fmt=lualatex', '-progname=lualatex', '-interaction=nonstopmode', '--utc', '-jobname=doc', 'doc.tex']);
    expect(r.status).toBe(0);
    expect(r.outputs.has('doc.pdf')).toBe(true);
    expect(r.outputs.has('doc.dvi')).toBe(false);
    expect(dec.decode(r.outputs.get('doc.log'))).toMatch(/format=lualatex 2025\.1\.1/);
  }, 120_000);

  for (const [name, doc] of Object.entries(DOCS)) {
    for (const cache of ['warm', 'cold'] as const) {
      test(`${name}, ${cache} cache: mode 0 and hooks on give the stock bytes`, async () => {
        const files = { 'doc.tex': doc() };
        const vin = cache === 'warm' ? warm : cold;
        // cold: /v holds only the format and luaotfload.conf, in both engines.
        const fsOpts: LuaFsOptions = cache === 'warm' ? {} : { luavar: null, vfiles: cold };

        const stock = await runStockLua(files, undefined, vin);
        expect(stock.status).toBe(0);
        const padded = await runStockLua(files, undefined, vin, { env: { TEXFORGE_PAD: 'x'.repeat(36) } });
        const allowed = layoutLines(stock.outputs, padded.outputs);
        gcNow();

        const off = await ours(files, 0, fsOpts);
        expect(off.status).toBe(0);
        const d0 = expectParity(off, stock, allowed, padded);
        gcNow();
        const on = await ours(files, HOOKS, fsOpts);
        expect(on.status).toBe(0);
        const d1 = expectParity(on, stock, allowed, padded);
        gcNow();

        const pages = /Output written on doc\.pdf \((\d+) pages?/.exec(dec.decode(stock.outputs.get('doc.log')))?.[1];
        const written = [...stock.v.keys()].filter((p) => !vin.has(p)).length;
        console.log(
          `${name}, ${cache}: ${pages} pages; ${stock.outputs.size} files in /p, ${stock.v.size} in /v (${written} written); ` +
            `log lines that move with the memory layout: stock ${allowed.size}, ours differs in ${d0.length} (mode 0), ${d1.length} (hooks on)`,
        );
      }, 300_000);
    }
  }
});
