/**
 * Measure how often fuzzed states stop the run: build intermediate states of fuzz scripts
 * natively (one engine pass, one build at a time) and count fatal errors and timeouts.
 *
 *   node corpus/lib/fuzz-check.ts [--seeds 1,2,3] [--at 50,100,150] [--allow-fatal] [names...]
 *
 * Defaults: every commit-schedule document except `errors` and `shell-escape`, seeds 1–3,
 * states after 50, 100 and 150 steps. Prints each fatal state and a summary.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE_DIR, documentFiles, listCorpus, writeFiles } from './corpus.ts';
import { applyScript, fuzzScript, manifestFuzzOptions } from './edit-script.ts';
import { summariseLog } from './texlog.ts';
import { TEXBIN } from './verify.ts';

function list(argv: string[], flag: string, fallback: number[]): number[] {
  const i = argv.indexOf(flag);
  return i >= 0 ? (argv[i + 1] as string).split(',').map(Number) : fallback;
}

function main(argv: string[]): number {
  const seeds = list(argv, '--seeds', [1, 2, 3]);
  const at = list(argv, '--at', [50, 100, 150]);
  const allowFatal = argv.includes('--allow-fatal');
  const names = argv.filter((a, i) => !a.startsWith('--') && !['--seeds', '--at'].includes(argv[i - 1] ?? ''));
  const docs = listCorpus({ schedules: ['commit'] }).filter((d) =>
    names.length ? names.includes(d.name) : d.name !== 'errors' && d.name !== 'shell-escape',
  );
  const dir = join(CACHE_DIR, 'fuzz-check');
  let runs = 0;
  let bad = 0;
  for (const doc of docs) {
    if (doc.manifest.source.kind === 'texlive') continue;
    const base = documentFiles(doc);
    const m = doc.manifest;
    for (const seed of seeds) {
      const script = fuzzScript(base, { seed, steps: Math.max(...at), allowFatal, ...manifestFuzzOptions(m) });
      for (const n of at) {
        rmSync(dir, { recursive: true, force: true });
        writeFiles(dir, applyScript(base, script, n));
        if (!existsSync(join(dir, m.main))) continue;
        const r = spawnSync(join(TEXBIN, m.engine), ['-interaction=scrollmode', '-file-line-error', m.main], {
          cwd: dir,
          stdio: 'ignore',
          timeout: 60_000,
          env: { ...process.env, max_print_line: '10000', error_line: '254', half_error_line: '238' },
        });
        runs++;
        const where = `${doc.name} seed ${seed} after ${n} steps`;
        if (r.error) {
          bad++;
          process.stdout.write(`timeout: ${where}\n`);
          continue;
        }
        const log = join(dir, m.main.replace(/\.[^.]*$/, '.log'));
        const summary = existsSync(log) ? summariseLog(readFileSync(log, 'utf8'), dir) : null;
        if (!summary || summary.fatal) {
          bad++;
          process.stdout.write(`fatal: ${where}${summary?.fatal ? `: ${JSON.stringify(summary.fatal)}` : ''}\n`);
        }
      }
    }
  }
  process.stdout.write(`${bad} of ${runs} states stopped the run or timed out\n`);
  return allowFatal || bad === 0 ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
