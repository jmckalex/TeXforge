// tf fuzz <dir> <main>: the fuzzed master oracle (docs/12 §2).
import { conductor } from '@texforge/core';
import path from 'node:path';
import { parseArgs, projectEngine, projectShellEscape } from './args.ts';

export async function fuzz(argv: string[]): Promise<number> {
  const a = parseArgs(argv, ['convergent', 'no-minimize', 'verbose', 'allow-native-programs', 'no-aux-inject', 'no-aux-cite']);
  const [dir, main] = a.positional;
  if (!dir || !main) {
    console.error('usage: tf fuzz <dir> <main> [--edits 2000] [--per 50] [--seed 1] [--check both|step|settled] [--convergent] [--no-minimize] [--out dir] [--cap-mib n] [--allow-native-programs] [--engine pdflatex|lualatex|xelatex|latex] [--shell-escape off|restricted|full] [--figure-mode wait|background] [--no-aux-inject] [--no-aux-cite]');
    console.error('  --engine: default the project\'s (.texforge.toml [engines] for this file, else [project] engine, else % !TeX program = …), else pdflatex');
    console.error('  --shell-escape: default the project\'s (.texforge.toml [build] shell-escape), else off; restricted or full makes TikZ\'s figures');
    console.error('  --figure-mode: how the session makes TikZ\'s figures: before the run goes on (wait, the default) or in the background, as the application does');
    return 2;
  }
  const engine = projectEngine(a, path.resolve(dir), path.resolve(dir, main));
  const shellEscape = projectShellEscape(a, path.resolve(dir));
  const figureMode = a.str('figure-mode', 'wait');
  if (figureMode !== 'wait' && figureMode !== 'background') {
    console.error(`tf fuzz: --figure-mode ${figureMode}: wait or background`);
    return 2;
  }
  if (engine === 'luatex' || engine === 'xetex') {
    console.error(`tf fuzz: plain ${engine === 'luatex' ? 'LuaTeX' : 'XeTeX'} is not fuzzed`);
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
    shellEscape,
    figureMode,
    ...(a.has('no-aux-inject') || a.has('no-aux-cite') ? { conductor: { ...(a.has('no-aux-inject') ? { auxInject: false } : {}), ...(a.has('no-aux-cite') ? { auxCite: false } : {}) } } : {}),
    ...(a.has('cap-mib') ? { capBytes: a.num('cap-mib', 0) * 1024 * 1024 } : {}),
  });
  return r.failure ? 1 : 0;
}
