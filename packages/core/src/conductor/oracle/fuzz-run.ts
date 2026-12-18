/**
 * The fuzz driver: scripts of `per` changes with seeds seed, seed+1, ... until `edits` changes have
 * been replayed and checked or one fails. A failure is minimised and written out as a regression
 * script (docs/12 §2). Used by `tf fuzz` and packages/core/bench/fuzz.ts.
 */
import path from 'node:path';
import { fuzzScript } from './fuzz.ts';
import { minimize } from './minimize.ts';
import { replay } from './replay.ts';
import type { ReplayFailure, ReplayOptions } from './replay.ts';
import { isChange, projectFiles, projectVariants, saveScript } from './script.ts';
import type { EditScript } from './script.ts';

export interface FuzzRunOptions {
  dir: string;
  main: string;
  edits: number;
  per?: number;
  seed?: number;
  check?: ReplayOptions['check'];
  convergent?: boolean;
  minimize?: boolean;
  /** Where failing and minimised scripts go. */
  out?: string;
  log?: (line: string) => void;
  verbose?: boolean;
  settleEvery?: number;
  /** Watchdog limits for the fuzz (small, so an endless loop costs little; the reference uses the same). */
  pollLimit?: number;
  loopLimit?: number;
  /** A cap on checkpoint memory (bytes), to exercise eviction with the real engine. */
  capBytes?: number;
  /** BuildSettings.nativePrograms for the session and its tools (default false). */
  nativePrograms?: boolean;
  /** The engine the project names (default pdflatex). */
  engine?: EditScript['engine'];
  /** ConductorOptions for the session (as ReplayOptions.conductor). */
  conductor?: ReplayOptions['conductor'];
  /** The latex route's converter (replay.ts); default the session's own. */
  dvips?: ReplayOptions['dvips'];
  /** BuildSettings.shellEscape (EditScript.shellEscape): with it, TikZ's figures. Default 'off'. */
  shellEscape?: EditScript['shellEscape'];
  /** How the session makes TikZ's figures (EditScript.figureMode). Default 'wait'. */
  figureMode?: EditScript['figureMode'];
}

export interface FuzzRunResult {
  changes: number;
  scripts: number;
  checks: { step: number; settled: number; convergent: number; destinations: number; follows: number; figures: number; anew: number };
  referenceBoots: number;
  failure: (ReplayFailure & { seed: number; script: string; minimised?: string }) | null;
  wallMs: number;
}

export async function runFuzz(o: FuzzRunOptions): Promise<FuzzRunResult> {
  const t0 = performance.now();
  const log = o.log ?? ((l: string) => console.log(l));
  const per = o.per ?? 50;
  let seed = o.seed ?? 1;
  const files = projectFiles({ project: path.resolve(o.dir), main: o.main, events: [] });
  // Figures regenerated, from the project's fuzz-variants folder (script.ts projectVariants).
  const variants = projectVariants(path.resolve(o.dir));
  const opts: ReplayOptions = {
    check: o.check ?? 'both',
    convergent: o.convergent,
    pollLimit: o.pollLimit ?? 5000,
    loopLimit: o.loopLimit ?? 2_000_000,
    log: o.verbose ? log : undefined,
    ...(o.capBytes !== undefined ? { capBytes: o.capBytes } : {}),
    ...(o.nativePrograms ? { nativePrograms: true } : {}),
    ...(o.conductor ? { conductor: o.conductor } : {}),
    ...(o.dvips ? { dvips: o.dvips } : {}),
  };
  const out = o.out ?? 'packages/core/test/oracle';
  const res: FuzzRunResult = { changes: 0, scripts: 0, checks: { step: 0, settled: 0, convergent: 0, destinations: 0, follows: 0, figures: 0, anew: 0 }, referenceBoots: 0, failure: null, wallMs: 0 };
  while (res.changes < o.edits) {
    const script = fuzzScript({ seed, files, main: o.main, edits: Math.min(per, o.edits - res.changes), settleEvery: o.settleEvery, ...(variants.size > 0 ? { variants } : {}) });
    script.name = `${path.basename(path.resolve(o.dir))}-${seed}`;
    script.convergent = o.convergent;
    if (o.engine && o.engine !== 'pdflatex') script.engine = o.engine;
    if (o.shellEscape && o.shellEscape !== 'off') script.shellEscape = o.shellEscape;
    if (o.figureMode && o.figureMode !== 'wait') script.figureMode = o.figureMode;
    const r = await replay(script, '.', opts);
    res.scripts++;
    res.checks.step += r.checks.step;
    res.checks.settled += r.checks.settled;
    res.checks.convergent += r.checks.convergent;
    res.checks.destinations += r.checks.destinations;
    res.checks.follows += r.checks.follows;
    res.checks.figures += r.checks.figures;
    res.checks.anew += r.checks.anew;
    res.referenceBoots += r.referenceBoots;
    const changes = script.events.filter(isChange).length;
    log(`seed ${seed}: ${changes} changes, ${script.events.length} events, checks ${JSON.stringify(r.checks)}, ${(r.wallMs / 1000).toFixed(1)} s, ${r.failures.length ? 'FAIL' : 'ok'}  ${JSON.stringify(r.counts)}`);
    if (r.failures.length > 0) {
      const f = r.failures[0]!;
      log(`FAIL at event ${f.event} (${f.form}): ${f.diff.what}\n  ${f.diff.detail}\n  ${f.journal ?? ''}`);
      const file = path.join(out, 'failing', `${script.name}.json`);
      saveScript(file, script);
      res.failure = { ...f, seed, script: file };
      if (o.minimize ?? true) {
        const kind = (x: ReplayFailure) => `${x.form}:${x.diff.what.replace(/\d+/g, 'N')}`;
        const same = (x: EditScript) => replay(x, '.', { ...opts, log: undefined }).then((rr) => rr.failures.some((g) => kind(g) === kind(f)));
        const m = await minimize(script, { fails: same, log });
        // oracle.test.ts replays regressions/ and must not start LuaTeX (one LuaTeX test file at a
        // time): LuaLaTeX scripts go beside it, replayed by integration/luatex.test.ts; XeLaTeX's
        // in regressions-xetex, replayed by integration/xetex.test.ts; the `latex` route's (DVI and
        // dvips) in regressions-dvips, replayed by integration/dvips.test.ts.
        const mf = path.join(out, script.engine === 'lualatex' ? 'regressions-luatex' : script.engine === 'xelatex' ? 'regressions-xetex' : script.engine === 'latex' ? 'regressions-dvips' : 'regressions', `${script.name}.json`);
        saveScript(mf, m.script);
        res.failure.minimised = mf;
        log(`minimised to ${m.script.events.length} events in ${m.trials} trials: ${mf}`);
      }
      break;
    }
    res.changes += changes;
    seed++;
  }
  res.wallMs = performance.now() - t0;
  log(`${res.changes} changes in ${res.scripts} scripts, ${res.failure ? 'FAILED' : 'no failure'}; checks ${JSON.stringify(res.checks)}, ${res.referenceBoots} reference runs; ${(res.wallMs / 1000).toFixed(0)} s`);
  return res;
}
