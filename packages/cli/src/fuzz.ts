// tf fuzz <dir> <main>: the fuzzed master oracle (docs/12 §2).
import { conductor } from '@texforge/core';
import path from 'node:path';
import { parseArgs, projectEngine } from './args.ts';

export async function fuzz(argv: string[]): Promise<number> {
  const a = parseArgs(argv, ['convergent', 'no-minimize', 'verbose', 'allow-native-programs', 'no-aux-inject', 'no-aux-cite']);
  const [dir, main] = a.positional;
  if (!dir || !main) {
    console.error('usage: tf fuzz <dir> <main> [--edits 2000] [--per 50] [--seed 1] [--check both|step|settled] [--convergent] [--no-minimize] [--out dir] [--cap-mib n] [--allow-native-programs] [--engine pdflatex|lualatex] [--no-aux-inject] [--no-aux-cite]');
    console.error('  --engine: default the project\'s (.texforge.toml [project] engine, else % !TeX program = …), else pdflatex');
    return 2;
  }
  const engine = projectEngine(a, path.resolve(dir), path.resolve(dir, main));
  if (engine === 'luatex') {
    console.error('tf fuzz: plain LuaTeX is not connected');
    return 2;
  }
  const r = await conductor.oracle.runFuzz({
    dir,
    main,
    engine,
    edits: a.num('edits', 2000),
    per: a.num('per', 50),
    seed: a.num('seed', 1),
    check: a.str('check', 'both') as 'both',
    convergent: a.has('convergent'),
    minimize: !a.has('no-minimize'),
    out: a.str('out', 'packages/core/test/oracle'),
    verbose: a.has('verbose'),
    settleEvery: a.num('settle-every', 12),
    nativePrograms: a.has('allow-native-programs'),
    ...(a.has('no-aux-inject') || a.has('no-aux-cite') ? { conductor: { ...(a.has('no-aux-inject') ? { auxInject: false } : {}), ...(a.has('no-aux-cite') ? { auxCite: false } : {}) } } : {}),
    ...(a.has('cap-mib') ? { capBytes: a.num('cap-mib', 0) * 1024 * 1024 } : {}),
  });
  return r.failure ? 1 : 0;
}
