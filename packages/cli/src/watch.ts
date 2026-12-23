// tf watch <main.tex>: typeset, follow changes on disk, print status and diagnostics.
import fs from 'node:fs';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { PaperSession, Session } from '@texforge/core';
import { OUTSIDE_USAGE, outsideOf, parseArgs, projectEngine, projectIndexStyle, resourcesOf } from './args.ts';
import { Printer } from './print.ts';

export async function watch(argv: string[]): Promise<number> {
  const a = parseArgs(argv, ['once', 'quiet', 'allow-native-programs', 'confine', 'write-figures']);
  const target = a.positional[0];
  if (!target) {
    console.error(
      'usage: tf watch <main.tex> [--root dir] [--once] [--quiet] [--engine pdflatex|pdftex|lualatex] [--bibliography auto|bibtex|biber|none] [--shell-escape off|restricted|full] [--index-style file] [--allow-native-programs] [--write-figures] [--confine] [--allow-outside path]… [--resources dir]\n' +
        '  --engine: default the project\'s (.texforge.toml [engines] for this file, else [project] engine, else % !TeX program = …), else pdflatex\n' +
        '  --shell-escape: default off (the application\'s default is restricted, TeX Live\'s list: latexminted, makeindex, …)\n' +
        '  --index-style: the main index\'s makeindex style, in place of the document\'s; default the project\'s (.texforge.toml [build] index-style)\n' +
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
  // (a main file in a subfolder of --root is typeset from its folder, as in the application)
  const session = new PaperSession<Session>(
    {
      emit: (m: SessionMessage) => {
        printer.receive(m);
        if (once && m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed')) done!(m.phase === 'settled' ? 0 : 1);
      },
      cacheDir: path.join(root, '.texforge'),
    },
    // TikZ's figures are made before the run goes on (docs/19 §4.4): no page is told with a picture in place of its figure.
    (context, paper) => new Session(context, { resources: resourcesOf(a), figureMode: 'wait', ...(paper ? { paper } : {}) }),
  );
  const engine = projectEngine(a, root, file);
  const bibliography = a.str('bibliography', 'auto') as 'auto' | 'bibtex' | 'biber' | 'none';
  const nativePrograms = a.has('allow-native-programs');
  const shellEscape = a.str('shell-escape', 'off') as 'off' | 'restricted' | 'full';
  const figures = a.has('write-figures') ? ('write' as const) : ('memory' as const);
  const indexStyle = projectIndexStyle(a, root);
  session.receive({ type: 'open', root, main, engine, settings: { shellEscape, bibliography, date: 'today', nativePrograms, outside: outsideOf(a), figures, ...(indexStyle ? { indexStyle } : {}) } });
  if (once) {
    const code = await finished;
    session.dispose();
    return code;
  }
  // Follow the project on disk as the application does: the session is told which files changed
  // (protocol `disk`), reads again those the document read, and gathers a burst into one change.
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const files = [...pending];
    pending.clear();
    if (files.length > 0) session.receive({ type: 'disk', files });
  };
  fs.watch(root, { recursive: true }, (_ev, name) => {
    if (!name) return;
    const rel = name.toString().split(path.sep).join('/');
    // dot folders and files (.git, the cache folder .texforge, editors' temporary files)
    if (/(^|\/)\./.test(rel)) return;
    pending.add(rel);
    timer ??= setTimeout(flush, 20);
  });
  console.log(`watching ${root} (main ${main}); Ctrl-C to stop`);
  return new Promise<number>(() => {});
}
