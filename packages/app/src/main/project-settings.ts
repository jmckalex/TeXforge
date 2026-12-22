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

import path from 'node:path';

import { parse, TomlError } from 'smol-toml';

import type { BuildSettings } from '@texforge/protocol';
import { indexStyleProblem, nativeProgramsUnavailable } from '@texforge/texdist';
import type { AskedEngines, WrapSummary } from '../shared/api.ts';
import { noteNames } from '../shared/notes.ts';
import { ASKED_ENGINES, ENGINE_LABELS, engineKey, pathKey, type AskedEngine } from '../shared/standalone.ts';
import { renameTomlKey, setTomlValue, TomlEditRefused } from './toml-edit.ts';

export const PROJECT_FILE = '.texforge.toml';

/** The engines a project may name (standalone.ts `engineFor`). */
export const ENGINES: readonly AskedEngine[] = ASKED_ENGINES;
const SHELL_ESCAPE = ['off', 'restricted', 'full'] as const;
const BIBLIOGRAPHY = ['auto', 'bibtex', 'biber', 'none'] as const;
/** `[build] biber`: TeXforge's own biber, or the one installed with TeX Live (which also needs the grant). */
const BIBER = ['builtin', 'native'] as const;
/** `[wrap] mode`: hard wrap (`fill`, `sentence`) or soft wrap; `"off"`, its earlier name for soft, is read as `soft`. */
const WRAP_MODES = ['fill', 'sentence', 'soft'] as const;
/** `[wrap] overflow`, which the wrap package reads (`settingsFromWrapTable`). */
const WRAP_OVERFLOW = ['break', 'keep'] as const;
/** `[wrap] item-indent`, likewise. */
const WRAP_ITEM_INDENT = ['hanging', 'nested'] as const;

/**
 * Every key of `.texforge.toml` that TeXforge reads, for Project Settings… (main/project-form.ts),
 * which is made from this list and checks a value with the readers themselves (`parseProjectToml`,
 * and the wrap package's `settingsFromWrapTable` for `[wrap]`). test/project-form.test.ts holds the
 * list to the keys the help documents and the readers accept.
 *
 * `build.shell-escape` is one of them: the window writes what the project asks for, as a hand edit
 * would. `full` still needs the user's permission for this project to run programs, which is not a
 * key of the file (effectiveBuild below).
 */
export interface ProjectKey {
  table: 'project' | 'wrap' | 'build' | 'notes';
  key: string;
  label: string;
  /** The help's inline Markdown. */
  help: string;
  /** `text`: a name typed in, checked by the reader (an index style). */
  kind: 'file' | 'choice' | 'integer' | 'list' | 'boolean' | 'text';
  /** A choice's values: the readers' own lists. */
  values?: readonly string[];
  /** The window's words for them (default: the value); for a boolean, for `true` and `false`. */
  labels?: Readonly<Record<string, string>>;
  min?: number;
}

export const PROJECT_KEYS: readonly ProjectKey[] = [
  {
    table: 'project',
    key: 'main',
    label: 'Main document',
    kind: 'file',
    help: 'The document the project opens with ([The main file](#the-main-file)). Another document shown in a tab is typeset in its place.',
  },
  {
    table: 'project',
    key: 'engine',
    label: 'Engine',
    kind: 'choice',
    values: ENGINES,
    labels: ENGINE_LABELS,
    help: 'The engine for every document of the project without an engine of its own (below). Not set: a `% !TeX program` line, else what the document needs ([Engines](#which-engines)).',
  },
  {
    table: 'wrap',
    key: 'mode',
    label: 'Wrapping',
    kind: 'choice',
    values: WRAP_MODES,
    labels: { fill: 'Hard wrap: fill to the column', sentence: 'Hard wrap: one sentence per line', soft: 'Soft wrap' },
    help: 'Wrapping for everyone working on the project: hard wrap puts line breaks into the files, soft wrap only shows long lines on several rows ([Wrapping: hard or soft](#wrap-modes)). Not set: each person’s own setting.',
  },
  { table: 'wrap', key: 'column', label: 'Fill column', kind: 'integer', min: 1, help: 'The fill column, in characters (wide characters count as two), indentation included: where hard wrap breaks lines, and where soft wrap starts a new row on screen.' },
  { table: 'wrap', key: 'indent', label: 'Indentation', kind: 'integer', min: 0, help: 'Spaces for each level of nesting. `0` leaves existing indentation as it is.' },
  {
    table: 'wrap',
    key: 'brace-indent',
    label: 'Indent inside braces',
    kind: 'boolean',
    labels: { true: 'Yes', false: 'No' },
    help: 'A line that begins inside braces, such as a footnote’s second line, is indented one step for each brace still open ([Lists and indentation](#lists-and-indentation)). Not set: each person’s own setting.',
  },
  {
    table: 'wrap',
    key: 'item-indent',
    label: 'Items',
    kind: 'choice',
    values: WRAP_ITEM_INDENT,
    labels: { hanging: '\\item at its list’s level (as AUCTeX)', nested: '\\item one step inside its list' },
    help: 'Where an `\\item` line goes: at the list’s own level with its text one step inside, as AUCTeX does, or one step inside its list. Not set: each person’s own setting.',
  },
  {
    table: 'wrap',
    key: 'overflow',
    label: 'Long sentences',
    kind: 'choice',
    values: WRAP_OVERFLOW,
    labels: { break: 'Continue on indented lines', keep: 'Stay on one line' },
    help: 'One sentence per line: what happens to a sentence longer than the column.',
  },
  { table: 'wrap', key: 'protect', label: 'Never rewrap', kind: 'list', help: 'More environments never to rewrap, separated by commas ([What is never rewrapped](#never-rewrapped)).' },
  { table: 'wrap', key: 'abbreviations', label: 'Abbreviations', kind: 'list', help: 'More abbreviations whose full stop does not end a sentence, with their stops (`approx.`), separated by commas.' },
  {
    table: 'build',
    key: 'bibliography',
    label: 'Bibliography program',
    kind: 'choice',
    values: BIBLIOGRAPHY,
    labels: { auto: 'Chosen from the document', bibtex: 'BibTeX', biber: 'Biber', none: 'None' },
    help: 'The program that makes the bibliography ([biber](#biber)).',
  },
  {
    table: 'build',
    key: 'biber',
    label: 'Biber',
    kind: 'choice',
    values: BIBER,
    labels: { builtin: 'TeXforge’s own', native: 'Installed on this computer' },
    help: 'Which biber makes a biblatex bibliography ([biber](#biber)): TeXforge’s own, for biblatex 3.21, or the one installed with TeX Live, which also needs your permission for this project to run programs.',
  },
  {
    table: 'build',
    key: 'index-style',
    label: 'Index style',
    kind: 'text',
    help: 'The makeindex style for the main index, such as `house.ist`, used in place of one the document gives: a file in the project, else in the TeX trees ([The index’s style](#index-style)). Not set: the document’s, if it gives one.',
  },
  {
    table: 'build',
    key: 'shell-escape',
    label: 'Shell escape',
    kind: 'choice',
    values: SHELL_ESCAPE,
    labels: { off: 'Off', restricted: 'Restricted', full: 'Full' },
    help: 'Which programs a document may run through `\\write18` ([Shell escape](#shell-escape)). Full also needs your permission for this project to run programs.',
  },
  { table: 'notes', key: 'tags', label: 'Comment tags', kind: 'list', help: 'More comment tags for the Notes panel, added to each person’s own, separated by commas ([Notes](#notes)).' },
  { table: 'notes', key: 'commands', label: 'Note commands', kind: 'list', help: 'The commands the project defines for notes, such as `fix`, added to each person’s own, separated by commas ([Notes](#notes)).' },
];

export interface ProjectFileSettings {
  main?: string;
  /** As written: `xelatex` stays `xelatex` here (the window names it, and what runs in its place). */
  engine?: AskedEngine;
  /** `[engines]`: a document's own engine, by its path (`engineKey`), the entries taken. */
  engines: Record<string, AskedEngine>;
  wrap: WrapSummary;
  build: { shellEscape: BuildSettings['shellEscape']; bibliography: BuildSettings['bibliography']; biber: NonNullable<BuildSettings['biber']>; indexStyle?: string };
  /** `[notes]`: tags and note commands added to each person's own (the Notes panel). */
  notes: { tags: string[]; commands: string[] };
}

export function defaultProjectSettings(): ProjectFileSettings {
  return {
    engines: {},
    wrap: { mode: 'fill', column: 80, table: {} },
    build: { shellEscape: 'restricted', bibliography: 'auto', biber: 'builtin' },
    notes: { tags: [], commands: [] },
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
    if (!['project', 'engines', 'wrap', 'build', 'notes'].includes(key)) warnings.push(`${PROJECT_FILE}: unknown table [${key}] ignored`);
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

  const engines = doc.engines;
  if (engines !== undefined && !isObj(engines)) bad('engines', engines, 'a table of documents and their engines');
  if (isObj(engines)) {
    for (const e of engineEntries(engines)) {
      if (e.problem) warnings.push(`${PROJECT_FILE}: [engines] ${e.problem}; ignored`);
      else s.engines[e.file!] = e.engine!;
    }
  }

  const wrap = doc.wrap;
  if (wrap !== undefined && !isObj(wrap)) bad('wrap', wrap, 'a table');
  if (isObj(wrap)) {
    s.wrap.table = wrap;
    if (wrap.mode === 'off') s.wrap.mode = 'soft';
    else if (wrap.mode !== undefined) oneOf(wrap.mode, WRAP_MODES) ? (s.wrap.mode = wrap.mode) : bad('wrap.mode', wrap.mode, WRAP_MODES.join(' | '));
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
      else if (k === 'biber') oneOf(v, BIBER) ? (s.build.biber = v) : bad('build.biber', v, BIBER.join(' | '));
      else if (k === 'index-style') {
        // a file name, or a path inside the project (texdist indexStyleProblem: as makeindex is given one in restricted shell escape)
        const why = indexStyleProblem(v);
        if (why === null) s.build.indexStyle = v as string;
        else if (typeof v === 'string') warnings.push(`${PROJECT_FILE}: build.index-style = ${JSON.stringify(v)} ${why}; ignored`);
        else bad('build.index-style', v, 'a file name, such as "house.ist"');
      }
      else if (/native|program|trust|grant|allow/i.test(k)) warnings.push(`${PROJECT_FILE}: build.${k} ignored; a project cannot allow itself to run programs (TeXforge asks you instead)`);
      else if (/outside|path|read/i.test(k)) warnings.push(`${PROJECT_FILE}: build.${k} ignored; a project cannot allow itself to read files outside its folder (your own setting outsideFiles decides)`);
      else warnings.push(`${PROJECT_FILE}: unknown key build.${k} ignored`);
    }
  }

  const notes = doc.notes;
  if (notes !== undefined && !isObj(notes)) bad('notes', notes, 'a table');
  if (isObj(notes)) {
    for (const [k, v] of Object.entries(notes)) {
      if (k !== 'tags' && k !== 'commands') {
        warnings.push(`${PROJECT_FILE}: unknown key notes.${k} ignored`);
        continue;
      }
      // each entry one name: `"fix"` or `"\\fix"` for a command, a word for a tag
      const list: unknown[] | null = Array.isArray(v) ? v : null;
      if (list && list.every((x) => typeof x === 'string' && noteNames([x], k).length === 1)) s.notes[k] = noteNames(list as string[], k);
      else bad(`notes.${k}`, v, k === 'tags' ? 'a list of words, such as ["CHECK"]' : 'a list of command names, such as ["fix"]');
    }
  }
  return { settings: s, warnings };
}

/** An entry of `[engines]` as written: its key, and the document and engine it names, or why it is ignored. */
export interface EngineEntry {
  /** The key as the file has it (unquoted). */
  key: string;
  /** The document's path (`engineKey`), when the key is one. */
  file?: string;
  engine?: AskedEngine;
  /** Why the entry is ignored, for a warning. */
  problem?: string;
}

/**
 * The entries of an `[engines]` table (as smol-toml reads it), in order. A key that is not a
 * document's path, a value that is not an engine, and a second key for a document already named
 * (`./a.tex` after `a.tex`, `A.tex` on a disk that ignores case) are ignored, each with why.
 */
export function engineEntries(table: Record<string, unknown>): EngineEntry[] {
  const out: EngineEntry[] = [];
  const seen = new Map<string, string>();
  for (const [key, v] of Object.entries(table)) {
    const named = JSON.stringify(key);
    if (isObj(v)) {
      // `slides.tex = "lualatex"` unquoted is the dotted key slides → tex
      const [sub, value] = Object.entries(v)[0] ?? ['tex', ENGINES[0]];
      const example = `"${key}.${sub}" = ${JSON.stringify(typeof value === 'string' ? value : ENGINES[0])}`;
      out.push({ key, problem: `${key}.${sub}: a file name with a dot is written in quotes, as ${example}` });
      continue;
    }
    const k = engineKey(key);
    if (!k.ok) {
      out.push({ key, problem: `${named} ${k.why}` });
      continue;
    }
    if (!oneOf(v, ENGINES)) {
      out.push({ key, file: k.file, problem: `${named} = ${JSON.stringify(v)} is not valid (expected ${ENGINES.join(' | ')})` });
      continue;
    }
    const first = seen.get(pathKey(k.file));
    if (first !== undefined) {
      out.push({ key, file: k.file, engine: v, problem: `${named} names the same document as ${JSON.stringify(first)}` });
      continue;
    }
    seen.set(pathKey(k.file), key);
    out.push({ key, file: k.file, engine: v });
  }
  return out;
}

/** What the window needs to choose each document's engine (ProjectInfo `askedEngines`). */
export function askedEnginesOf(s: ProjectFileSettings): AskedEngines {
  return { ...(s.engine ? { project: s.engine } : {}), files: { ...s.engines } };
}

/**
 * Where the project path `file` (as `.texforge.toml` writes it, `./` and repeated slashes taken
 * out) is after the file or folder `from` became `to`: `to` itself, or the same place under `to`;
 * null if it is not `from` nor inside it. Compared as the disk compares names (`pathKey`).
 */
function movedUnder(file: string, from: string, to: string): string | null {
  const f = file.normalize('NFC');
  const head = f.slice(0, from.normalize('NFC').length);
  if (pathKey(head) !== pathKey(from)) return null;
  if (f.length === head.length) return to;
  return f[head.length] === '/' ? `${to}${f.slice(head.length)}` : null;
}

/**
 * `.texforge.toml` after the file or folder `from` became `to` (the file list's Rename): every
 * `[engines]` key naming `from`, or a document inside it, names the document where it is now. The
 * key is changed where it stands, its value and comment kept (toml-edit.ts). Null when no key
 * names it. Throws (`TomlEditRefused`) when the file holds the table in a form that does not edit.
 */
export function moveEngineKeys(text: string, from: string, to: string): string | null {
  let doc: Obj;
  try {
    doc = parse(text) as Obj;
  } catch {
    return null;
  }
  const table = doc.engines;
  if (!isObj(table)) return null;
  let out = text;
  let changed = false;
  for (const e of engineEntries(table)) {
    if (e.file === undefined) continue;
    const moved = movedUnder(e.file, from, to);
    if (moved === null || moved === e.key) continue;
    out = renameTomlKey(out, 'engines', e.key, moved);
    changed = true;
  }
  return changed ? out : null;
}

/**
 * `.texforge.toml` after the file or folder `from` became `to` (the file list's Rename):
 * `[project] main`, when it names `from` or a document inside it, names the document where it is
 * now, and so does every `[engines]` key (`moveEngineKeys`). Each is changed where it stands, its
 * comment and the rest of the file kept (toml-edit.ts). Null when nothing names it. All or
 * nothing: throws (`TomlEditRefused`) when the file holds one of them in a form that does not edit,
 * or is not TOML while naming it, and then nothing is to be written.
 */
export function moveProjectPaths(text: string, from: string, to: string): string | null {
  let doc: Obj;
  try {
    doc = parse(text) as Obj;
  } catch {
    // not TOML: does it name the entry? Then it is not changed, and the user is told
    const named = from.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`["'](?:\\./)?${named}(?:/[^"']*)?["']`, 'i').test(text.normalize('NFC'))) {
      throw new TomlEditRefused('it is not valid TOML; fix it by hand first');
    }
    return null;
  }
  let out = text;
  let changed = false;
  const project = doc.project;
  if (isObj(project) && typeof project.main === 'string') {
    const written = path.posix.normalize(project.main);
    const moved = written.startsWith('../') || path.posix.isAbsolute(written) ? null : movedUnder(written, from, to);
    if (moved !== null && moved !== project.main) {
      out = setTomlValue(out, 'project', 'main', moved);
      changed = true;
    }
  }
  const engines = moveEngineKeys(out, from, to);
  if (engines !== null) {
    out = engines;
    changed = true;
  }
  return changed ? out : null;
}

/**
 * The build settings a session is opened with: what the project file asks for, with programs
 * outside the sandbox (the installed biber, `full` shell escape) only when the user has allowed
 * this project to run them. `programs` comes from main's grant store, never from the project.
 *
 * `wantsPrograms`, when the project asks for `full` without the grant: why it wants to run
 * programs, for the window to offer the grant at once. The session cannot ask for it later: in
 * restricted mode the engine itself refuses a command off TeX Live's list (`echo`, `gnuplot`)
 * before the command reaches TeXforge, so no refusal with `needs: 'native-programs'` comes.
 */
export function effectiveBuild(
  file: ProjectFileSettings,
  programs: boolean,
  outside: readonly string[] | 'any' = [],
  figures = true,
  platform: NodeJS.Platform = process.platform,
): { build: BuildSettings; warnings: string[]; wantsPrograms?: string } {
  const warnings: string[] = [];
  let shellEscape = file.build.shellEscape;
  let wantsPrograms: string | undefined;
  if (shellEscape === 'full' && nativeProgramsUnavailable(platform)) {
    // Windows: no program installed on the computer is started, grant or not (texdist
    // nativeProgramsUnavailable), so no grant is offered either.
    shellEscape = 'restricted';
    warnings.push(`${PROJECT_FILE} asks for full shell escape, which runs programs installed on the computer; TeXforge does not run such programs on Windows yet, so the project is typeset with "restricted"`);
  } else if (shellEscape === 'full' && !programs) {
    shellEscape = 'restricted';
    warnings.push(`${PROJECT_FILE} asks for full shell escape, which needs this project to be allowed to run programs (Project menu); using "restricted"`);
    wantsPrograms = `${PROJECT_FILE} asks for full shell escape. Until you allow it, the project is typeset with restricted shell escape, which refuses any command not on TeX Live’s list.`;
  }
  const nativePrograms = programs && !nativeProgramsUnavailable(platform);
  let biber = file.build.biber;
  if (biber === 'native' && nativeProgramsUnavailable(platform)) {
    // Windows: the installed biber is a program on the computer, which is not started there; the
    // project gets TeXforge's own, which runs everywhere.
    biber = 'builtin';
    warnings.push(`${PROJECT_FILE} asks for the biber installed on this computer, and TeXforge does not run such programs on Windows yet, so TeXforge’s own biber is used`);
  }
  const build: BuildSettings = { shellEscape, bibliography: file.build.bibliography, date: 'today', nativePrograms };
  // The installed biber still runs only with the grant (texdist biber.ts): asking for it allows nothing.
  if (biber === 'native') build.biber = 'native';
  if (file.build.indexStyle) build.indexStyle = file.build.indexStyle;
  // Files outside the project: anything (the user setting `outsideFiles: allow`, the default), or
  // what the user allowed (outside.ts); from main, never the project.
  if (outside === 'any') build.outside = 'any';
  else if (outside.length > 0) build.outside = [...outside];
  // TikZ's figures saved into the project folder: the user setting `tikzFigures`, never the project.
  build.figures = figures ? 'write' : 'memory';
  return { build, warnings, ...(wantsPrograms ? { wantsPrograms } : {}) };
}

/**
 * `.texforge.toml` with `[wrap] mode` set to `mode`, every other byte as it was (toml-edit.ts): the
 * value of an existing `mode = …` line in the `[wrap]` table is replaced (its indentation and
 * comment kept), else the line is added under the table's header, else the table is added at the
 * end. Throws if the file keeps its wrap settings in a form that does not edit (a dotted
 * `wrap.mode` key or an inline `wrap = { … }` table), or if the result would not read back with
 * the new mode: the user is told rather than the file damaged.
 */
export function setWrapModeInToml(text: string, mode: (typeof WRAP_MODES)[number]): string {
  const value = JSON.stringify(mode);
  let out: string;
  try {
    out = setTomlValue(text, 'wrap', 'mode', mode, { first: true });
  } catch (err) {
    throw new Error(`${PROJECT_FILE}: ${(err as Error).message}`);
  }
  const check = parseProjectToml(out);
  if (check.settings.wrap.mode !== mode || check.warnings.some((w) => w.includes('could not be read'))) {
    throw new Error(`${PROJECT_FILE} could not be updated safely; set [wrap] mode = ${value} by hand`);
  }
  return out;
}
