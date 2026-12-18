/**
 * Patches 0018 and 0019 move nothing else: every document of corpus/, two passes (the second with
 * the first one's .aux and the rest), run by the engines in engines/dist, by these engines with no
 * prefix and no inject, and by these engines with the prefixes r@ and b@ set (records taken at
 * every yield, as the session would): the files written to /p, TeX's history and the final
 * tf.clock must be identical. One exception, LuaTeX's log: a line may differ from the dist engine's
 * where the dist engine's own log differs when its memory layout is moved (TEXFORGE_PAD, as in
 * luatex-parity.test.ts: Lua's string-hash seed mixes in addresses, and "N fonts using M bytes"
 * follows the order of Lua's tables; fontspec shows it). With and without prefixes, the same
 * engine's logs must be identical. Slow (minutes: l3doc-source2e and book-300 are large), so it runs
 * only with TEXFORGE_CORPUS_HOOKS=1:
 *
 *   TEXFORGE_CORPUS_HOOKS=1 TEXFORGE_ENGINE_DIR=<new engines> TEXFORGE_LUATEX_VAR=<dir>/luatex-var \
 *     NODE_OPTIONS=--expose-gc npx vitest run packages/engine-wasm/test/aux-hooks-corpus.test.ts
 *
 * The TeX tree is mp-tikz-wasm's, as in every engine test, so documents that need what it lacks
 * (beamer, biblatex, glossaries) stop early, in the same way for all three; book-300 gets pict2e,
 * which the tree lacks, from the local TeX Live (EXTRA_INPUTS). Generated documents are generated
 * in memory; a document in the TeX tree is read in place (read-only mounts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { listCorpus, documentFiles } from '../../../corpus/lib/corpus.ts';
import type { CorpusDocument } from '../../../corpus/lib/corpus.ts';
import { DirFs, Engine, TF_MODE_DEFAULT, defaultEngineDir } from '../src/index.ts';
import { CNF, ENV, ROOT, SDE, TEXMF, haveEngine, haveReference, sha } from './helpers.ts';
import { LUA_ENV, LUAVAR, ensureLuaVar, gcNow, haveLuaEngine, lockLuaTests, LUA_LOCK_WAIT_MS, unlockLuaTests } from './luatex-helpers.ts';

const RUN = process.env.TEXFORGE_CORPUS_HOOKS === '1';
const DIST = path.join(ROOT, 'engines/dist');
const DIST_LUAVAR = path.join(DIST, 'luatex-var');
/** Packages a document needs that mp-tikz-wasm's tree lacks, read-only from the local TeX Live, searched first. */
const EXTRA_INPUTS: Record<string, string> = { 'book-300': '/usr/local/texlive/2025/texmf-dist/tex/latex/pict2e' };

type Config = 'dist' | 'moved' | 'none' | 'prefixes';
interface Pass {
  files: Record<string, string>;
  outputs: Map<string, Uint8Array>;
  history: number;
  clock: bigint;
  status: string;
  uses: number;
}

function setup(doc: CorpusDocument): { kind: 'pdftex' | 'luatex'; fmt: string; job: string; main: string; files: Map<string, Uint8Array>; mounts: Record<string, string>; env: Record<string, string> } | null {
  const m = doc.manifest;
  if (m.engine === 'luatex' || m.engine === 'xelatex' || m.engine === 'xetex' || m.engine === 'latex') return null;   // no plain LuaTeX format in the test tree; XeTeX and DVI LaTeX are not run here
  const kind = m.engine === 'lualatex' ? 'luatex' : 'pdftex';
  const fmt = { pdflatex: 'latex', lualatex: 'lualatex', pdftex: 'plain' }[m.engine];
  const main = m.main;
  const job = path.basename(main).replace(/\.tex$/, '');
  const mounts: Record<string, string> = {};
  const env: Record<string, string> = {};
  let files = new Map<string, Uint8Array>();
  if (m.source.kind === 'texlive') {
    mounts['/p'] = m.source.root;
    const extra = m.build?.env?.TEXINPUTS;
    if (extra) {
      mounts['/t/1'] = extra.replace(/:$/, '');
      env.TEXINPUTS = '/t/1:';
    }
  } else {
    files = documentFiles(doc);
  }
  const extra = EXTRA_INPUTS[doc.name];
  if (extra && fs.existsSync(extra)) {
    mounts['/t/1'] = extra;
    env.TEXINPUTS = '/t/1:';
  }
  return { kind, fmt, job, main, files, mounts, env };
}

async function runPass(doc: CorpusDocument, config: Config, inputs: Map<string, Uint8Array>): Promise<Pass> {
  const s = setup(doc)!;
  const stock = config === 'dist' || config === 'moved';
  const luavar = stock ? DIST_LUAVAR : LUAVAR;
  const all: Record<string, string | Uint8Array> = { '/t/0/web2c/texmf.cnf': CNF };
  for (const [n, d] of s.files) all['/p/' + n] = d;
  for (const [n, d] of inputs) all['/p/' + n] = d;
  const mounts: Record<string, string> = { '/t/0': TEXMF, ...s.mounts };
  if (s.kind === 'luatex') mounts['/v'] = luavar;
  const dfs = new DirFs({ mounts, files: all, dirs: ['/p', '/v', '/tmp', '/home'] });
  const env: Record<string, string> = { ...(s.kind === 'luatex' ? LUA_ENV : { ...ENV, TEXMFCNF: '/t/0/web2c' }), ...s.env };
  if (config === 'moved') env.TEXFORGE_PAD = 'x'.repeat(36);
  const e = await Engine.create({ kind: s.kind, fs: dfs, env, now: SDE, mode: TF_MODE_DEFAULT, engineDir: stock ? DIST : defaultEngineDir() });
  if (config === 'prefixes') e.setUsePrefixes(['r@', 'b@']);
  const args =
    s.kind === 'pdftex'
      ? [`-fmt=${s.fmt}`, '-interaction=nonstopmode', '-no-parse-first-line', '-output-format=pdf', `-jobname=${s.job}`, s.main]
      : [`-fmt=${s.fmt}`, `-progname=${s.fmt}`, '-interaction=nonstopmode', '--utc', '-output-format=pdf', `-jobname=${s.job}`, s.main];
  let uses = 0;
  let status = 'end';
  let history = -1;
  try {
    e.boot(args);
    for (let n = 1; ; n++) {
      if (n % 4096 === 0) await new Promise((ok) => setImmediate(ok));   // let vitest's RPC through
      const r = e.run(2048);
      e.ctl.event = 0;
      if (config === 'prefixes') {
        const t = e.takeUses();
        expect(t.overflowed).toBe(false);
        uses += t.uses.length;
      }
      if (r === 'end') break;
    }
    history = e.finish();
  } catch (err) {
    status = `exit ${(err as { status?: number }).status ?? String(err)}`;
  }
  const outputs = new Map<string, Uint8Array>();
  for (const [p, d] of dfs.outputs()) if (p.startsWith('/p/')) outputs.set(p.slice(3), d);
  const files: Record<string, string> = {};
  for (const [n, d] of outputs) files[n] = `${d.length}:${sha(d)}`;
  const clock = e.ctl.clock;
  e.dispose();
  return { files, outputs, history, clock, status, uses };
}

/** Indices of the lines that differ between two logs. */
function differingLines(a: Uint8Array | undefined, b: Uint8Array | undefined): Set<number> {
  const x = new TextDecoder().decode(a ?? new Uint8Array()).split('\n');
  const y = new TextDecoder().decode(b ?? new Uint8Array()).split('\n');
  const d = new Set<number>();
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) d.add(i);
  return d;
}

const docs = RUN ? listCorpus().filter((d) => setup(d) !== null) : [];

beforeAll(async () => {
  if (RUN && haveLuaEngine) await lockLuaTests();
}, LUA_LOCK_WAIT_MS);
afterAll(() => {
  if (RUN && haveLuaEngine) unlockLuaTests();
});

describe.skipIf(!RUN || !haveEngine || !haveReference)('0018/0019 move nothing: the corpus, dist engines against these', () => {
  beforeAll(async () => {
    if (!haveLuaEngine) return;
    await ensureLuaVar();
    const manifest = JSON.parse(fs.readFileSync(path.join(DIST_LUAVAR, 'texforge-luatex-var.json'), 'utf8')) as { engine: string };
    const dist = JSON.parse(fs.readFileSync(path.join(DIST, 'tfluatex.json'), 'utf8')) as { buildId: string };
    expect(manifest.engine, 'engines/dist/luatex-var was made by engines/dist/tfluatex').toBe(dist.buildId);
  }, LUA_LOCK_WAIT_MS);

  for (const doc of docs) {
    test(
      doc.name,
      async () => {
        const s = setup(doc)!;
        const report: string[] = [];
        let inputs = new Map<string, Uint8Array>();
        for (const pass of [1, 2]) {
          const runs = {} as Record<Config, Pass>;
          for (const c of ['dist', 'none', 'prefixes'] as Config[]) {
            runs[c] = await runPass(doc, c, inputs);
            gcNow();
          }
          // LuaTeX: a log line may differ only where the dist engine's own log differs when its
          // memory layout is moved (luatex-parity.test.ts: Lua's string-hash seed mixes in addresses,
          // and "N fonts using M bytes" follows the order of Lua's tables).
          let allowed = new Set<number>();
          const log = `${s.job}.log`;
          expect(runs.prefixes.files[log], `${doc.name} pass ${pass}: the log, prefixes against none`).toBe(runs.none.files[log]);
          const differs = (['none', 'prefixes'] as Config[]).some((c) => runs[c].files[log] !== runs.dist.files[log]);
          if (s.kind === 'luatex' && differs) {
            runs.moved = await runPass(doc, 'moved', inputs);
            allowed = differingLines(runs.dist.outputs.get(log), runs.moved.outputs.get(log));
            const moved: string[] = [];
            for (const c of ['none', 'prefixes'] as Config[]) {
              const lines = differingLines(runs.dist.outputs.get(log), runs[c].outputs.get(log));
              const bad = [...lines].filter((i) => !allowed.has(i));
              expect(bad.map((i) => `${c} line ${i + 1}`), `${doc.name} pass ${pass}: log lines that differ only with these engines`).toEqual([]);
              moved.push(...[...lines].map((i) => `${c}: line ${i + 1}`));
              runs[c].files[log] = runs.dist.files[log]!;
            }
            report.push(`pass ${pass}: layout-dependent log lines ${moved.join(', ')}`);
          }
          for (const c of ['none', 'prefixes'] as Config[]) {
            expect(runs[c].files, `${doc.name} pass ${pass}: files, ${c} against dist`).toEqual(runs.dist.files);
            expect(runs[c].clock, `${doc.name} pass ${pass}: clock, ${c}`).toBe(runs.dist.clock);
            expect(runs[c].history, `${doc.name} pass ${pass}: history, ${c}`).toBe(runs.dist.history);
            expect(runs[c].status).toBe(runs.dist.status);
          }
          report.push(`pass ${pass}: clock ${runs.dist.clock}, ${runs.dist.status}, history ${runs.dist.history}, ${Object.keys(runs.dist.files).length} files, ${runs.prefixes.uses} records`);
          inputs = runs.dist.outputs;
        }
        console.log(`${doc.name}: ${report.join('; ')}`);
      },
      3_600_000,
    );
  }
});
