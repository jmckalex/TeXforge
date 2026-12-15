/**
 * Project settings: `.texforge.toml` in the project folder, meant to be committed
 * (docs/01 §4). Read here; the `[wrap]` table is passed through to the editor, whose wrap
 * package owns its meaning (docs/09 §2).
 *
 * A project may *ask* for `shell-escape = "full"`; it gets it only if the user has allowed the
 * project to run programs (docs/10 §6, docs/03 "Programs outside the sandbox"). That grant is
 * kept by main outside every project (programs.ts); nothing in the project can give it, and a
 * key in `.texforge.toml` that tries to (`native-programs`, `trusted`, …) is ignored with a
 * warning like any other unknown key. Likewise for files outside the project: the user allows
 * them path by path, main keeps the list (outside.ts), and a key like `outside` is ignored.
 */

import { parse, TomlError } from 'smol-toml';

import type { BuildSettings, EngineName } from '@texforge/protocol';
import type { WrapSummary } from '../shared/api.ts';

export const PROJECT_FILE = '.texforge.toml';

export const ENGINES: readonly EngineName[] = ['pdflatex', 'lualatex', 'pdftex', 'luatex'];
const SHELL_ESCAPE = ['off', 'restricted', 'full'] as const;
const BIBLIOGRAPHY = ['auto', 'bibtex', 'biber', 'none'] as const;
const WRAP_MODES = ['fill', 'sentence', 'off'] as const;

export interface ProjectFileSettings {
  main?: string;
  engine?: EngineName;
  wrap: WrapSummary;
  build: { shellEscape: BuildSettings['shellEscape']; bibliography: BuildSettings['bibliography'] };
}

export function defaultProjectSettings(): ProjectFileSettings {
  return {
    wrap: { mode: 'fill', column: 80, table: {} },
    build: { shellEscape: 'restricted', bibliography: 'auto' },
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(v: unknown, values: readonly T[]): v is T => typeof v === 'string' && (values as readonly string[]).includes(v);

/** Parse `.texforge.toml`. Never throws: problems become warnings and the default is used. */
export function parseProjectToml(text: string): { settings: ProjectFileSettings; warnings: string[] } {
  const s = defaultProjectSettings();
  const warnings: string[] = [];
  let doc: Obj;
  try {
    doc = parse(text) as Obj;
  } catch (err) {
    const where = err instanceof TomlError ? ` (line ${err.line})` : '';
    warnings.push(`${PROJECT_FILE} could not be read${where}: ${(err as Error).message.split('\n')[0]}`);
    return { settings: s, warnings };
  }
  const bad = (key: string, value: unknown, expected: string): void => {
    warnings.push(`${PROJECT_FILE}: ${key} = ${JSON.stringify(value)} is not valid (expected ${expected}); ignored`);
  };

  for (const key of Object.keys(doc)) {
    if (!['project', 'wrap', 'build'].includes(key)) warnings.push(`${PROJECT_FILE}: unknown table [${key}] ignored`);
  }

  const project = doc.project;
  if (project !== undefined && !isObj(project)) bad('project', project, 'a table');
  if (isObj(project)) {
    for (const [k, v] of Object.entries(project)) {
      if (k === 'main') {
        if (typeof v === 'string' && v.length > 0) s.main = v;
        else bad('project.main', v, 'a file name');
      } else if (k === 'engine') {
        if (oneOf(v, ENGINES)) s.engine = v;
        else bad('project.engine', v, ENGINES.join(' | '));
      } else warnings.push(`${PROJECT_FILE}: unknown key project.${k} ignored`);
    }
  }

  const wrap = doc.wrap;
  if (wrap !== undefined && !isObj(wrap)) bad('wrap', wrap, 'a table');
  if (isObj(wrap)) {
    s.wrap.table = wrap;
    if (wrap.mode !== undefined) oneOf(wrap.mode, WRAP_MODES) ? (s.wrap.mode = wrap.mode) : bad('wrap.mode', wrap.mode, WRAP_MODES.join(' | '));
    if (wrap.column !== undefined) {
      if (typeof wrap.column === 'number' && Number.isInteger(wrap.column) && wrap.column >= 1) s.wrap.column = wrap.column;
      else bad('wrap.column', wrap.column, 'a positive integer');
    }
  }

  const build = doc.build;
  if (build !== undefined && !isObj(build)) bad('build', build, 'a table');
  if (isObj(build)) {
    for (const [k, v] of Object.entries(build)) {
      if (k === 'shell-escape') oneOf(v, SHELL_ESCAPE) ? (s.build.shellEscape = v) : bad('build.shell-escape', v, SHELL_ESCAPE.join(' | '));
      else if (k === 'bibliography') oneOf(v, BIBLIOGRAPHY) ? (s.build.bibliography = v) : bad('build.bibliography', v, BIBLIOGRAPHY.join(' | '));
      else if (/native|program|trust|grant|allow/i.test(k)) warnings.push(`${PROJECT_FILE}: build.${k} ignored; a project cannot allow itself to run programs (TeXforge asks you instead)`);
      else if (/outside|path|read/i.test(k)) warnings.push(`${PROJECT_FILE}: build.${k} ignored; a project cannot allow itself to read files outside its folder (your own setting outsideFiles decides)`);
      else warnings.push(`${PROJECT_FILE}: unknown key build.${k} ignored`);
    }
  }
  return { settings: s, warnings };
}

/**
 * The build settings a session is opened with: what the project file asks for, with programs
 * outside the sandbox (biber, `full` shell escape) only when the user has allowed this project
 * to run them. `programs` comes from main's grant store, never from the project.
 */
export function effectiveBuild(file: ProjectFileSettings, programs: boolean, outside: readonly string[] | 'any' = []): { build: BuildSettings; warnings: string[] } {
  const warnings: string[] = [];
  let shellEscape = file.build.shellEscape;
  if (shellEscape === 'full' && !programs) {
    shellEscape = 'restricted';
    warnings.push(`${PROJECT_FILE} asks for full shell escape, which needs this project to be allowed to run programs (Project menu); using "restricted"`);
  }
  const build: BuildSettings = { shellEscape, bibliography: file.build.bibliography, date: 'today', nativePrograms: programs };
  // Files outside the project: anything (the user setting `outsideFiles: allow`, the default), or
  // what the user allowed (outside.ts); from main, never the project.
  if (outside === 'any') build.outside = 'any';
  else if (outside.length > 0) build.outside = [...outside];
  return { build, warnings };
}

/**
 * `.texforge.toml` with `[wrap] mode` set to `mode`, every other byte as it was: the value of an
 * existing `mode = …` line in the `[wrap]` table is replaced (its indentation and comment kept),
 * else the line is added under the table's header, else the table is added at the end. Line
 * endings follow the file's. Throws if the file keeps its wrap settings in a form this does not
 * edit (a dotted `wrap.mode` key or an inline `wrap = { … }` table), or if the result would not
 * read back with the new mode: the user is told rather than the file damaged.
 */
export function setWrapModeInToml(text: string, mode: (typeof WRAP_MODES)[number]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length === 0 ? [] : text.split(/\r?\n/);
  const value = JSON.stringify(mode);
  const header = /^\s*\[\s*([A-Za-z0-9_.-]+)\s*\]\s*(#.*)?$/;
  if (lines.some((l) => /^\s*wrap\s*(\.|=)/.test(l))) {
    throw new Error(`${PROJECT_FILE} sets its wrap settings with a dotted key or an inline table; change mode there by hand`);
  }
  const start = lines.findIndex((l) => header.exec(l)?.[1] === 'wrap');
  if (start < 0) {
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length > 0) lines.push('');
    lines.push('[wrap]', `mode = ${value}`, '');
  } else {
    let end = start + 1;
    while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end++;
    const at = lines.slice(start + 1, end).findIndex((l) => /^\s*mode\s*=/.test(l));
    if (at >= 0) {
      const i = start + 1 + at;
      const m = /^(\s*mode\s*=\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s#]+)(.*)$/.exec(lines[i]!);
      lines[i] = m ? `${m[1]}${value}${m[3]}` : `mode = ${value}`;
    } else lines.splice(start + 1, 0, `mode = ${value}`);
  }
  const out = lines.join(eol);
  const check = parseProjectToml(out);
  if (check.settings.wrap.mode !== mode || check.warnings.some((w) => w.includes('could not be read'))) {
    throw new Error(`${PROJECT_FILE} could not be updated safely; set [wrap] mode = ${value} by hand`);
  }
  return out;
}
