/**
 * The corpus manifest: what a test document is, how it is built, and what a correct build looks
 * like. One `manifest.json` per document directory. Specification: docs/12-testing.md §6 and
 * corpus/README.md.
 */
import { readFileSync } from 'node:fs';
import type { EngineName } from '../../packages/protocol/src/session.ts';

export type { EngineName };

export const ENGINES: readonly EngineName[] = ['pdflatex', 'lualatex', 'xelatex', 'latex', 'pdftex', 'luatex', 'xetex'];

/** When the test suites run a document (docs/12 §9). */
export type Schedule = 'commit' | 'nightly' | 'weekly';
export const SCHEDULES: readonly Schedule[] = ['commit', 'nightly', 'weekly'];

export type BibliographyTool = 'none' | 'bibtex' | 'biber';
export type ShellEscape = 'off' | 'restricted' | 'full';

/** One makeindex run between passes (docs/05 §7). */
export interface IndexRun {
  /** Input file, e.g. `main.idx`, `names.idx`, `main.glo`. */
  input: string;
  /** Output file, e.g. `main.ind`, `main.gls`. */
  output: string;
  /** Style file given to `-s`, when not makeindex's default. */
  style?: string;
  /** Transcript given to `-t`, when not makeindex's default. */
  log?: string;
}

export interface Tools {
  bibliography: BibliographyTool;
  index: IndexRun[];
}

/**
 * An error as TeX reports it with `-file-line-error`: `./main.tex:23: Undefined control
 * sequence.` gives `{ file: 'main.tex', line: 23, message: 'Undefined control sequence.' }`.
 */
export interface ExpectedError {
  /** Project-relative path, without a leading `./`. */
  file: string;
  line: number;
  /** The rest of the first line of the message. */
  message: string;
}

export interface Expectations {
  /** Exactly these errors, in this order, in the final pass. Absent or empty: none. */
  errors?: ExpectedError[];
  /** The run stops at this error, after the errors above. */
  fatal?: ExpectedError & {
    /** Further lines that must appear in the log (e.g. `*** (job aborted, …)`). */
    alsoInLog?: string[];
  };
  /** Each of these appears in the final pass's log (substring match). */
  warnings?: string[];
  /** The rerun loop does not settle within five passes. */
  nonconvergent?: boolean;
  /** Each of these appears in the text of the final PDF (checked with `pdftotext` when it is installed). */
  text?: string[];
}

/** One main file of a project, and what a correct build of it gives. */
export interface Job {
  /** Path of the main file, relative to the project root. */
  main: string;
  engine: EngineName;
  /** Pages of the final output of a native build run to convergence. */
  pages: number;
  /**
   * docs/12 §2: a clean build from no generated files, looped until stable, gives the same pages
   * as the session's settled state. False for documents that never settle or that stop with a
   * fatal error.
   */
  convergent: boolean;
  expect?: Expectations;
  /** What this job is for, when the manifest has several. */
  description?: string;
  /** Overrides the manifest's `shellEscape` for this job. */
  shellEscape?: ShellEscape;
}

export type Source =
  /** The files in the manifest's own directory (except `manifest.json`). */
  | { kind: 'files' }
  /** Produced by a generator in `corpus/lib/` from a fixed seed into `corpus/.cache/<name>/`. */
  | { kind: 'generated'; generator: 'book-300'; seed: number; sha256?: string }
  /** A directory of the local TeX Live, used in place and never copied into the repository. */
  | { kind: 'texlive'; root: string }
  /** A project outside the repository (the owner's own documents). `~` is the home directory. */
  | { kind: 'external'; root: string; exclude?: string[] };

/**
 * A known meaningful substitution: if `file` contains one of `options` exactly, the fuzzer may
 * replace it with another (`\includeonly{ch2}` with `\includeonly{ch1,ch3}`, say).
 */
export interface Alternative {
  file: string;
  options: string[];
}

export interface Build {
  /** Extra lines for the latexmkrc that `verify.ts` writes (custom dependencies, makeindex style). */
  latexmkrc?: string[];
  /** Extra environment for the native build. `{root}` is replaced by the project root. */
  env?: Record<string, string>;
  /** Wall-clock limit for one native build; default 120. */
  timeoutSeconds?: number;
}

export interface Manifest extends Job {
  /** The directory name. */
  name: string;
  /** One line: what the document is. */
  title: string;
  /** Short tags for what it exercises: `pageref`, `floats`, `biber`, `overlays`, … */
  features: string[];
  tools: Tools;
  shellEscape: ShellEscape;
  schedule: Schedule;
  source: Source;
  /** Further main files in the same project (e.g. a separate file with a fatal error). */
  jobs?: Job[];
  alternatives?: Alternative[];
  build?: Build;
  notes?: string;
}

// ---------------------------------------------------------------- validation

class ManifestError extends Error {
  constructor(where: string, message: string) {
    super(`${where}: ${message}`);
    this.name = 'ManifestError';
  }
}

type Json = unknown;

function obj(v: Json, where: string, key: string): Record<string, Json> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ManifestError(where, `${key} must be an object`);
  return v as Record<string, Json>;
}
function str(v: Json, where: string, key: string): string {
  if (typeof v !== 'string' || v === '') throw new ManifestError(where, `${key} must be a non-empty string`);
  return v;
}
function optStr(v: Json, where: string, key: string): string | undefined {
  return v === undefined ? undefined : str(v, where, key);
}
function bool(v: Json, where: string, key: string): boolean {
  if (typeof v !== 'boolean') throw new ManifestError(where, `${key} must be true or false`);
  return v;
}
function int(v: Json, where: string, key: string, min = 0): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new ManifestError(where, `${key} must be an integer ≥ ${min}`);
  return v;
}
function oneOf<T extends string>(v: Json, options: readonly T[], where: string, key: string): T {
  if (typeof v !== 'string' || !(options as readonly string[]).includes(v)) {
    throw new ManifestError(where, `${key} must be one of ${options.join(', ')}`);
  }
  return v as T;
}
function arr(v: Json, where: string, key: string): Json[] {
  if (!Array.isArray(v)) throw new ManifestError(where, `${key} must be a list`);
  return v;
}
function relPath(v: Json, where: string, key: string): string {
  const p = str(v, where, key);
  if (p.startsWith('/') || p.startsWith('./') || p.split('/').includes('..') || p.includes('\\')) {
    throw new ManifestError(where, `${key} must be a project-relative path with '/' separators: ${p}`);
  }
  return p;
}
function noExtra(o: Record<string, Json>, allowed: readonly string[], where: string, what: string): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) throw new ManifestError(where, `unknown field ${what}${k}`);
  }
}

function expectedError(v: Json, where: string, key: string): ExpectedError {
  const o = obj(v, where, key);
  return { file: relPath(o.file, where, `${key}.file`), line: int(o.line, where, `${key}.line`, 1), message: str(o.message, where, `${key}.message`) };
}

function expectations(v: Json, where: string): Expectations | undefined {
  if (v === undefined) return undefined;
  const o = obj(v, where, 'expect');
  noExtra(o, ['errors', 'fatal', 'warnings', 'nonconvergent', 'text'], where, 'expect.');
  const e: Expectations = {};
  if (o.errors !== undefined) e.errors = arr(o.errors, where, 'expect.errors').map((x, i) => expectedError(x, where, `expect.errors[${i}]`));
  if (o.fatal !== undefined) {
    const f = obj(o.fatal, where, 'expect.fatal');
    e.fatal = expectedError(f, where, 'expect.fatal');
    if (f.alsoInLog !== undefined) e.fatal.alsoInLog = arr(f.alsoInLog, where, 'expect.fatal.alsoInLog').map((x, i) => str(x, where, `expect.fatal.alsoInLog[${i}]`));
  }
  if (o.warnings !== undefined) e.warnings = arr(o.warnings, where, 'expect.warnings').map((x, i) => str(x, where, `expect.warnings[${i}]`));
  if (o.nonconvergent !== undefined) e.nonconvergent = bool(o.nonconvergent, where, 'expect.nonconvergent');
  if (o.text !== undefined) e.text = arr(o.text, where, 'expect.text').map((x, i) => str(x, where, `expect.text[${i}]`));
  return e;
}

const JOB_FIELDS = ['main', 'engine', 'pages', 'convergent', 'expect', 'description', 'shellEscape'] as const;

function job(o: Record<string, Json>, where: string): Job {
  const j: Job = {
    main: relPath(o.main, where, 'main'),
    engine: oneOf(o.engine, ENGINES, where, 'engine'),
    pages: int(o.pages, where, 'pages', 0),
    convergent: bool(o.convergent, where, 'convergent'),
  };
  const ex = expectations(o.expect, where);
  if (ex) j.expect = ex;
  const d = optStr(o.description, where, 'description');
  if (d) j.description = d;
  if (o.shellEscape !== undefined) j.shellEscape = oneOf(o.shellEscape, ['off', 'restricted', 'full'] as const, where, 'shellEscape');
  if (j.expect?.nonconvergent && j.convergent) throw new ManifestError(where, 'a nonconvergent job cannot be marked convergent');
  if (j.expect?.fatal && j.convergent) throw new ManifestError(where, 'a job with a fatal error cannot be marked convergent');
  return j;
}

function source(v: Json, where: string): Source {
  if (v === undefined) return { kind: 'files' };
  const o = obj(v, where, 'source');
  const kind = oneOf(o.kind, ['files', 'generated', 'texlive', 'external'] as const, where, 'source.kind');
  switch (kind) {
    case 'files':
      noExtra(o, ['kind'], where, 'source.');
      return { kind };
    case 'generated': {
      noExtra(o, ['kind', 'generator', 'seed', 'sha256'], where, 'source.');
      const s: Source = { kind, generator: oneOf(o.generator, ['book-300'] as const, where, 'source.generator'), seed: int(o.seed, where, 'source.seed') };
      const h = optStr(o.sha256, where, 'source.sha256');
      if (h !== undefined) {
        if (!/^[0-9a-f]{64}$/.test(h)) throw new ManifestError(where, 'source.sha256 must be 64 hexadecimal digits');
        s.sha256 = h;
      }
      return s;
    }
    case 'texlive':
      noExtra(o, ['kind', 'root'], where, 'source.');
      return { kind, root: str(o.root, where, 'source.root') };
    case 'external': {
      noExtra(o, ['kind', 'root', 'exclude'], where, 'source.');
      const s: Source = { kind, root: str(o.root, where, 'source.root') };
      if (o.exclude !== undefined) s.exclude = arr(o.exclude, where, 'source.exclude').map((x, i) => str(x, where, `source.exclude[${i}]`));
      return s;
    }
  }
}

/** Check a parsed manifest and return it typed. `where` names it in error messages. */
export function parseManifest(json: Json, where: string): Manifest {
  const o = obj(json, where, 'the manifest');
  noExtra(
    o,
    [...JOB_FIELDS, 'name', 'title', 'features', 'tools', 'shellEscape', 'schedule', 'source', 'jobs', 'alternatives', 'build', 'notes', '$comment'],
    where,
    '',
  );
  const tools = obj(o.tools, where, 'tools');
  noExtra(tools, ['bibliography', 'index'], where, 'tools.');
  const index = arr(tools.index ?? [], where, 'tools.index').map((x, i) => {
    const r = obj(x, where, `tools.index[${i}]`);
    noExtra(r, ['input', 'output', 'style', 'log'], where, `tools.index[${i}].`);
    const run: IndexRun = { input: relPath(r.input, where, `tools.index[${i}].input`), output: relPath(r.output, where, `tools.index[${i}].output`) };
    const style = optStr(r.style, where, `tools.index[${i}].style`);
    if (style) run.style = style;
    const log = optStr(r.log, where, `tools.index[${i}].log`);
    if (log) run.log = log;
    return run;
  });
  const m: Manifest = {
    ...job(o, where),
    name: str(o.name, where, 'name'),
    title: str(o.title, where, 'title'),
    features: arr(o.features, where, 'features').map((x, i) => str(x, where, `features[${i}]`)),
    tools: { bibliography: oneOf(tools.bibliography, ['none', 'bibtex', 'biber'] as const, where, 'tools.bibliography'), index },
    shellEscape: oneOf(o.shellEscape, ['off', 'restricted', 'full'] as const, where, 'shellEscape'),
    schedule: oneOf(o.schedule, SCHEDULES, where, 'schedule'),
    source: source(o.source, where),
  };
  if (o.jobs !== undefined) {
    m.jobs = arr(o.jobs, where, 'jobs').map((x, i) => {
      const jo = obj(x, where, `jobs[${i}]`);
      noExtra(jo, JOB_FIELDS, where, `jobs[${i}].`);
      return job(jo, `${where} jobs[${i}]`);
    });
  }
  if (o.alternatives !== undefined) {
    m.alternatives = arr(o.alternatives, where, 'alternatives').map((x, i) => {
      const a = obj(x, where, `alternatives[${i}]`);
      noExtra(a, ['file', 'options'], where, `alternatives[${i}].`);
      const options = arr(a.options, where, `alternatives[${i}].options`).map((y, k) => str(y, where, `alternatives[${i}].options[${k}]`));
      if (options.length < 2) throw new ManifestError(where, `alternatives[${i}] needs at least two options`);
      return { file: relPath(a.file, where, `alternatives[${i}].file`), options };
    });
  }
  if (o.build !== undefined) {
    const b = obj(o.build, where, 'build');
    noExtra(b, ['latexmkrc', 'env', 'timeoutSeconds'], where, 'build.');
    const build: Build = {};
    if (b.latexmkrc !== undefined) build.latexmkrc = arr(b.latexmkrc, where, 'build.latexmkrc').map((x, i) => str(x, where, `build.latexmkrc[${i}]`));
    if (b.env !== undefined) {
      const env = obj(b.env, where, 'build.env');
      build.env = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, str(v, where, `build.env.${k}`)]));
    }
    if (b.timeoutSeconds !== undefined) build.timeoutSeconds = int(b.timeoutSeconds, where, 'build.timeoutSeconds', 1);
    m.build = build;
  }
  const notes = optStr(o.notes, where, 'notes');
  if (notes) m.notes = notes;
  return m;
}

/** Read and check `<dir>/manifest.json`. The `name` must match the directory's name. */
export function loadManifest(file: string): Manifest {
  let json: Json;
  try {
    json = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ManifestError(file, `cannot read: ${(e as Error).message}`);
  }
  return parseManifest(json, file);
}

/** Every job of a manifest, the primary one first. */
export function manifestJobs(m: Manifest): Job[] {
  const primary: Job = { main: m.main, engine: m.engine, pages: m.pages, convergent: m.convergent, shellEscape: m.shellEscape };
  if (m.expect) primary.expect = m.expect;
  if (m.description) primary.description = m.description;
  return [primary, ...(m.jobs ?? [])];
}
