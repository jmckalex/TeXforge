// tf watch <main.tex>: typeset, follow changes on disk, print status and diagnostics.
import fs from 'node:fs';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { Session } from '@texforge/core';
import { OUTSIDE_USAGE, outsideOf, parseArgs, projectEngine, resourcesOf } from './args.ts';
import { Printer } from './print.ts';

export async function watch(argv: string[]): Promise<number> {
  const a = parseArgs(argv, ['once', 'quiet', 'allow-native-programs', 'confine', 'write-figures']);
  const target = a.positional[0];
  if (!target) {
    console.error(
      'usage: tf watch <main.tex> [--root dir] [--once] [--quiet] [--engine pdflatex|pdftex|lualatex] [--bibliography auto|bibtex|biber|none] [--shell-escape off|restricted|full] [--allow-native-programs] [--write-figures] [--confine] [--allow-outside path]… [--resources dir]\n' +
        '  --engine: default the project\'s (.texforge.toml [engines] for this file, else [project] engine, else % !TeX program = …), else pdflatex\n' +
        '  --shell-escape: default off (the application\'s default is restricted, TeX Live\'s list: latexminted, makeindex, …)\n' +
        '  --allow-native-programs: let this run start programs installed on the computer (biber, shell escape\'s)\n' +
        '  --write-figures: save TikZ\'s figures (\\tikzexternalize) into the project folder, as pdflatex would; needs --shell-escape restricted or full\n' +
        OUTSIDE_USAGE +
        '  --resources dir: a packaged resources directory (engine/, tools/, texdist/, texmf/); default the development layout\n' +
        '  TEXFORGE_TREE=builtin: the built-in tree even when TeX Live is installed',
    );
    return 2;
  }
  const file = path.resolve(target);
  const root = path.resolve(a.str('root', path.dirname(file)));
  const main = path.relative(root, file).split(path.sep).join('/');
  const printer = new Printer(a.has('quiet'));
  let done: ((code: number) => void) | null = null;
  const finished = new Promise<number>((r) => (done = r));
  const once = a.has('once');
  const session = new Session(
    {
      emit: (m: SessionMessage) => {
        printer.receive(m);
        if (once && m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed')) done!(m.phase === 'settled' ? 0 : 1);
      },
      cacheDir: path.join(root, '.texforge'),
    },
    // TikZ's figures are made before the run goes on (docs/19 §4.4): no page is told with a picture in place of its figure.
    { resources: resourcesOf(a), figureMode: 'wait' },
  );
  const engine = projectEngine(a, root, file);
  const bibliography = a.str('bibliography', 'auto') as 'auto' | 'bibtex' | 'biber' | 'none';
  const nativePrograms = a.has('allow-native-programs');
  const shellEscape = a.str('shell-escape', 'off') as 'off' | 'restricted' | 'full';
  const figures = a.has('write-figures') ? ('write' as const) : ('memory' as const);
  session.receive({ type: 'open', root, main, engine, settings: { shellEscape, bibliography, date: 'today', nativePrograms, outside: outsideOf(a), figures } });
  if (once) {
    const code = await finished;
    session.dispose();
    return code;
  }
  // Follow the project on disk: whole new texts, one version per change seen.
  const versions = new Map<string, number>();
  const known = new Map<string, string>();
  const ignored = /(^|\/)\.|\.(aux|log|toc|out|pdf|synctex(\.gz)?|fls|fdb_latexmk|lof|lot)$/;
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const changes = [];
    for (const rel of pending) {
      const p = path.join(root, rel);
      const version = (versions.get(rel) ?? 0) + 1;
      if (!fs.existsSync(p)) {
        if (!known.has(rel) && !versions.has(rel)) continue;
        versions.set(rel, version);
        known.delete(rel);
        changes.push({ file: rel, version, deleted: true as const });
        continue;
      }
      const bytes = fs.readFileSync(p);
      const key = bytes.toString('latin1');
      if (known.get(rel) === key) continue;
      known.set(rel, key);
      versions.set(rel, version);
      changes.push({ file: rel, version, text: new Uint8Array(bytes) });
    }
    pending.clear();
    if (changes.length > 0) session.receive({ type: 'files', changes });
  };
  fs.watch(root, { recursive: true }, (_ev, name) => {
    if (!name) return;
    const rel = name.toString().split(path.sep).join('/');
    if (ignored.test(rel)) return;
    pending.add(rel);
    timer ??= setTimeout(flush, 20);
  });
  console.log(`watching ${root} (main ${main}); Ctrl-C to stop`);
  return new Promise<number>(() => {});
}
