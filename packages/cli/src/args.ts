// A small argument parser: positionals, `--flag value`, and boolean `--flag`.
import fs from 'node:fs';
import path from 'node:path';
import { developmentResources, resourcesIn } from '@texforge/core';
import type { SessionResources } from '@texforge/core';
export interface Args {
  positional: string[];
  has(name: string): boolean;
  str(name: string, def: string): string;
  num(name: string, def: number): number;
  /** Every value of a repeatable flag, in order. */
  all(name: string): string[];
}

export function parseArgs(argv: string[], booleans: readonly string[] = []): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  const lists = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (booleans.includes(name) || i + 1 >= argv.length || argv[i + 1]!.startsWith('--')) flags.set(name, true);
      else {
        const v = argv[++i]!;
        flags.set(name, v);
        lists.set(name, [...(lists.get(name) ?? []), v]);
      }
    } else positional.push(a);
  }
  return {
    positional,
    has: (n) => flags.has(n),
    str: (n, d) => {
      const v = flags.get(n);
      return typeof v === 'string' ? v : d;
    },
    num: (n, d) => {
      const v = flags.get(n);
      return typeof v === 'string' ? Number(v) : d;
    },
    all: (n) => lists.get(n) ?? [],
  };
}

/**
 * BuildSettings.outside for `tf` (docs/03 "Files outside the project"): 'any' by default, as the
 * application sends; `--confine` reads nothing outside the project but the paths given with
 * `--allow-outside <path>` (repeatable; relative to the working directory). `--allow-outside`
 * alone confines too.
 */
export function outsideOf(a: Args): string[] | 'any' {
  const allowed = a.all('allow-outside').map((p) => path.resolve(p));
  return a.has('confine') || allowed.length > 0 ? allowed : 'any';
}

export const OUTSIDE_USAGE =
  '  --confine: read nothing outside the project folder (default: any file you can read, by full path or through links)\n' +
  '  --allow-outside <path>: with --confine, a file or folder outside the project it may read (repeatable)\n';

/** The session's resources for `tf`: `--resources <dir>` (a packaged layout), else the development layout. */
export function resourcesOf(a: Args): SessionResources {
  const dir = a.str('resources', '');
  return dir ? resourcesIn(dir) : developmentResources();
}

const ENGINES = ['pdflatex', 'pdftex', 'lualatex', 'luatex'] as const;
export type ProjectEngine = (typeof ENGINES)[number];

/**
 * The engine a project asks for, as the application finds it (packages/app main-file.ts):
 * `--engine`, else `.texforge.toml`'s `[project] engine`, else `% !TeX program = …` in the main
 * file's first lines, else pdfLaTeX.
 */
export function projectEngine(a: Args, root: string, mainFile: string): ProjectEngine {
  const known = (s: string | undefined): ProjectEngine | null => {
    const v = s?.trim().toLowerCase();
    return (ENGINES as readonly string[]).includes(v ?? '') ? (v as ProjectEngine) : null;
  };
  const given = a.str('engine', '');
  if (given) {
    const e = known(given);
    if (!e) throw new Error(`--engine ${given}: one of ${ENGINES.join(', ')}`);
    return e;
  }
  try {
    const toml = fs.readFileSync(path.join(root, '.texforge.toml'), 'utf8');
    const project = /^\s*\[project\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(toml)?.[1] ?? '';
    const e = known(/^\s*engine\s*=\s*"([^"]*)"/m.exec(project)?.[1]);
    if (e) return e;
  } catch {
    // no settings file
  }
  try {
    const head = fs.readFileSync(mainFile, 'latin1').split('\n').slice(0, 20).join('\n');
    const e = known(/^%\s*!\s*TeX\s+(?:TS-)?program\s*=\s*(\S+)/im.exec(head)?.[1]);
    if (e) return e;
  } catch {
    // read later, with an error the session reports
  }
  return 'pdflatex';
}
