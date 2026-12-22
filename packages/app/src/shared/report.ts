/**
 * Help → Report a Problem… (main/report.ts, src/report/): the facts a problem report carries, the
 * text made of them, and the link to a new GitHub issue with that text filled in. TeXforge sends
 * nothing: the user reads the text, changes it as they like, and copies it or opens the link.
 *
 * What a report holds: TeXforge's version, the system and architecture, the TeX installation
 * found, the window's engine (and where it came from), shell escape, and the message text of the
 * session's errors. Never the document's text or the log (a log quotes source lines), never a
 * diagnostic's file or line. The home folder is written `~`; the project folder's name and the
 * names of its files are left out unless the user asks for them (`names`).
 *
 * Pure: no Electron, no DOM, so that main, the report's page and the tests share it.
 */

import type { BuildSettings, Diagnostic, DocumentEngine as EngineName, Status } from '@texforge/protocol';

import type { EngineSource } from './api.ts';

/** Where a new issue is opened. */
export const ISSUE_URL = 'https://github.com/jmckalex/TeXforge/issues/new';
/** GitHub refuses a link to a new issue longer than about 8 KB: kept under it, with room. */
export const ISSUE_URL_MAX = 8000;

/** The most error messages a report lists (each distinct message once, with its count). */
export const REPORT_ERRORS_MAX = 30;
/** The longest error message kept, in characters. */
export const REPORT_MESSAGE_MAX = 300;

/** What a project window says of its session (renderer/shell.ts), as main asks for it. */
export interface SessionFacts {
  /** The document the window typesets, a project file. */
  document: string | null;
  engine: EngineName;
  engineSource: EngineSource;
  /** The session's last phase ('settled', 'failed', …), and what it said with a failure. */
  phase: string | null;
  failure: string | null;
  /** The message text of the errors shown now, in order (no file, no line, no log). */
  errors: string[];
  /** How many warnings are shown (counted, not listed). */
  warnings: number;
}

/** The project of the window the command was chosen in (main/report.ts). */
export interface ProjectFacts {
  /** The project folder's absolute path. */
  root: string;
  name: string;
  /** The project's files: only to take their names out of the report; never listed in it. */
  files: string[];
  /** The document and engine main chose, for a window that does not answer. */
  document: string | null;
  engine: EngineName;
  engineSource: EngineSource;
  shellEscape: BuildSettings['shellEscape'];
  /** The user has allowed this project to run programs. */
  programs: boolean;
  /** Files outside the project: read freely, or only those allowed. */
  outside: 'any' | 'listed';
}

export type TexFacts =
  | { kind: 'texlive'; year: number | null; root: string; foundBy: 'settings' | 'kpsewhich' | 'search' }
  | { kind: 'tree'; path: string }
  | { kind: 'miktex'; version: string | null; root: string; shared: boolean; foundBy: 'settings' | 'environment' | 'path' | 'search' }
  | { kind: 'none'; searched: string[] };

export interface ReportFacts {
  version: string;
  /** The commit the build was made from, if the build knows it. */
  commit: string | null;
  electron: string;
  /** `macOS 15.6.1`. */
  system: string;
  /** `arm64`, `x64`, `x64 under Rosetta`. */
  arch: string;
  tex: TexFacts;
  /** The typesetter process: `up`, `starting`, `down`; and how often it was started again. */
  core: { state: string; restarts: number } | null;
  project: ProjectFacts | null;
  /** The window's own account; null without a window, or when the window did not answer. */
  session: SessionFacts | null;
  /** The window was asked and did not answer in time. */
  sessionSilent?: boolean;
  /** The user's home folder, written `~`. */
  home: string;
}

const ENGINE_NAMES: Record<EngineName, string> = { pdflatex: 'pdfLaTeX', lualatex: 'LuaLaTeX', xelatex: 'XeLaTeX', latex: 'LaTeX (dvips)', pdftex: 'pdfTeX', luatex: 'LuaTeX', xetex: 'XeTeX', context: 'ConTeXt' };
const ENGINE_FROM: Record<EngineSource, string> = {
  'toml-file': '.texforge.toml, for this file',
  toml: '.texforge.toml',
  magic: 'a % !TeX program line',
  plain: 'plain TeX (the file ends with \\bye; LuaTeX when it uses \\directlua or loads luaotfload, luamplib or ltluatex)',
  context: 'ConTeXt (the file has \\starttext, \\startcomponent or \\startproduct, and no \\documentclass)',
  package: 'a package or class in the preamble that needs a Unicode engine, itself or through what it loads (XeLaTeX for one written for XeTeX alone, else LuaLaTeX)',
  pstricks: 'a PSTricks package in the preamble, which needs DVI and dvips',
  run: 'the last run, which stopped under pdfTeX saying that LuaTeX or XeTeX is needed',
  default: 'the default',
};
const FOUND_BY: Record<'settings' | 'kpsewhich' | 'search', string> = {
  settings: 'named by TEXFORGE_TEXMF',
  kpsewhich: 'found through kpsewhich on the PATH',
  search: 'found in the usual places',
};

// ---------------------------------------------------------------- the window's account

/**
 * What a project window says of its session: its document and engine, the last status, and the
 * message text of the errors it shows. `diagnostics` are the ones shown (held-diagnostics.ts).
 */
export function sessionFactsOf(
  project: { main: string | null; engine: EngineName; engineSource: EngineSource } | null,
  diagnostics: readonly Diagnostic[],
  status: Status | null,
): SessionFacts | null {
  if (!project) return null;
  return {
    document: project.main,
    engine: project.engine,
    engineSource: project.engineSource,
    phase: status?.phase ?? null,
    failure: status?.phase === 'failed' ? (status.detail ?? '') : null,
    errors: diagnostics.filter((d) => d.severity === 'error').map((d) => d.message),
    warnings: diagnostics.filter((d) => d.severity === 'warning').length,
  };
}

const ENGINES = new Set<string>(Object.keys(ENGINE_NAMES));
const SOURCES = new Set<string>(Object.keys(ENGINE_FROM));
const line = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

/** A window's answer as main accepts it: known fields only, strings and lists cut to size. */
export function checkSessionFacts(raw: unknown): SessionFacts | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.engine !== 'string' || !ENGINES.has(r.engine) || typeof r.engineSource !== 'string' || !SOURCES.has(r.engineSource)) return null;
  const errors = Array.isArray(r.errors) ? r.errors.slice(0, 500).flatMap((e) => (typeof e === 'string' ? [e.slice(0, 2000)] : [])) : [];
  return {
    document: line(r.document, 500),
    engine: r.engine as EngineName,
    engineSource: r.engineSource as EngineSource,
    phase: line(r.phase, 40),
    failure: line(r.failure, 2000),
    errors,
    warnings: typeof r.warnings === 'number' && Number.isInteger(r.warnings) && r.warnings >= 0 ? r.warnings : 0,
  };
}

// ---------------------------------------------------------------- scrubbing

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A name stands alone: no letter, digit, dot, dash or underscore touches it on either side. */
const alone = (s: string): RegExp => new RegExp(`(?<![\\w.-])${escapeRe(s)}(?![\\w-]|\\.\\w)`, 'g');
/** A file's stem, alone or with any extension after it (`chapter1` in `No file chapter1.aux`). */
const stemAlone = (s: string): RegExp => new RegExp(`(?<![\\w.-])${escapeRe(s)}(?![\\w-])`, 'g');
/** A folder path, followed by the end, a separator or something that cannot be in a name. */
const under = (dir: string): RegExp => new RegExp(`${escapeRe(dir.replace(/\/+$/, ''))}(?=/|$|[^\\w.-])`, 'g');
/** Paths in a user's folders or on another disk (whatever is not the home folder by now). */
const PRIVATE_PATH = /(?:~|\/(?:Users|Volumes|home))\/[^\s'"`()<>[\]{},;]*/g;

export interface ScrubContext {
  home: string;
  /** The project, whose folder's name and files' names are hidden unless `names`. */
  project: { root: string; name: string; files: readonly string[] } | null;
  /** Keep the project folder's name and the files' names. */
  names: boolean;
}

/**
 * Text from the session made fit for a report: the home folder written `~`, and unless the user
 * asked for names, the project folder replaced by `<project>`, each project file's path, name and
 * stem (at least three characters) by `<file N>` (one number per file, so that two messages about
 * the same file still say so), and any other path in a user's folders or on another disk by `~/…`
 * or `/…`.
 */
export function scrubber(ctx: ScrubContext): (text: string) => string {
  const home = ctx.home.replace(/\/+$/, '');
  const homeRe = home.length > 1 ? under(home) : null;
  const toHome = (s: string): string => (homeRe ? s.replace(homeRe, '~') : s);
  if (ctx.names || !ctx.project) return toHome;

  const p = ctx.project;
  const rules: Array<[RegExp, string]> = [];
  const root = p.root.replace(/\/+$/, '');
  if (root.length > 1) {
    rules.push([under(root), '<project>']);
    if (homeRe && root.startsWith(`${home}/`)) rules.push([under(`~${root.slice(home.length)}`), '<project>']);
  }
  // each file once, numbered in the order of the project's listing; longer names first, so that
  // `figures/plot.pdf` goes before `plot.pdf`, and a name before a stem inside it
  const names: Array<{ text: string; n: number; stem: boolean }> = [];
  p.files.forEach((f, i) => {
    const n = i + 1;
    const base = f.slice(f.lastIndexOf('/') + 1);
    names.push({ text: f, n, stem: false });
    if (base !== f) names.push({ text: base, n, stem: false });
    const dot = base.lastIndexOf('.');
    if (dot >= 3) names.push({ text: base.slice(0, dot), n, stem: true });
  });
  names.sort((a, b) => b.text.length - a.text.length || a.n - b.n);
  const seen = new Set<string>();
  for (const x of names) {
    if (seen.has(x.text)) continue;
    seen.add(x.text);
    rules.push([x.stem ? stemAlone(x.text) : alone(x.text), `<file ${x.n}>`]);
  }
  if (p.name.length >= 2) rules.push([alone(p.name), '<project>']);
  return (text) => {
    let s = toHome(text);
    for (const [re, to] of rules) s = s.replace(re, to);
    return s.replace(PRIVATE_PATH, (m) => (m.startsWith('~') ? '~/…' : '/…'));
  };
}

// ---------------------------------------------------------------- the text

const oneLine = (s: string, max = REPORT_MESSAGE_MAX): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

function texLine(t: TexFacts, home: (s: string) => string): string {
  switch (t.kind) {
    case 'texlive':
      return `TeX Live ${t.year ?? '(year unknown)'}, ${home(t.root)}, ${FOUND_BY[t.foundBy]}`;
    case 'tree':
      return `a TeX tree named by TEXFORGE_TEXMF, ${home(t.path)}`;
    case 'miktex':
      return `MiKTeX ${t.version ?? '(version unknown)'}, ${home(t.root)}, ${t.shared ? 'shared' : 'per-user'}, found by ${t.foundBy}`;
    case 'none':
      return `none found${t.searched.length ? ` (looked at: ${t.searched.map(home).join('; ')})` : ''}`;
  }
}

/**
 * The details of a report, as Markdown: one fact per line, then the session's errors (each
 * distinct message once, with its count, at most `REPORT_ERRORS_MAX`).
 */
export function reportDetails(f: ReportFacts, options: { names: boolean }): string {
  const home = scrubber({ home: f.home, project: null, names: true });
  const scrub = scrubber({ home: f.home, project: f.project, names: options.names });
  const out: string[] = [];
  out.push(`- TeXforge: ${f.version}${f.commit ? ` (${f.commit})` : ''}, Electron ${f.electron}`);
  out.push(`- System: ${f.system}, ${f.arch}`);
  out.push(`- TeX: ${texLine(f.tex, home)}`);
  if (f.core) out.push(`- Typesetter: ${f.core.state}${f.core.restarts > 0 ? `, started again ${f.core.restarts} time${f.core.restarts === 1 ? '' : 's'}` : ''}`);
  const p = f.project;
  if (!p) {
    out.push('- Project: none open');
    return out.join('\n');
  }
  if (options.names) out.push(`- Project: ${home(p.root)}`);
  const s = f.session;
  const document = s ? s.document : p.document;
  if (options.names && document) out.push(`- Document: ${document}`);
  const engine = s ?? p;
  out.push(`- Engine: ${ENGINE_NAMES[engine.engine]}, from ${ENGINE_FROM[engine.engineSource]}`);
  out.push(`- Shell escape: ${p.shellEscape}; programs ${p.programs ? 'allowed' : 'not allowed'} for this project`);
  out.push(`- Files outside the project: ${p.outside === 'any' ? 'read as TeX Live would' : 'only those allowed'}`);
  if (!s) {
    out.push(f.sessionSilent ? '- Window: did not answer when asked about its session' : '- Session: none');
    return out.join('\n');
  }
  if (s.phase) out.push(`- Last status: ${s.phase}${s.failure ? `: ${oneLine(scrub(s.failure))}` : ''}`);
  out.push(`- Shown now: ${s.errors.length} error${s.errors.length === 1 ? '' : 's'}, ${s.warnings} warning${s.warnings === 1 ? '' : 's'}`);
  if (s.errors.length > 0) {
    const counts = new Map<string, number>();
    for (const e of s.errors) {
      const m = oneLine(scrub(e));
      if (m) counts.set(m, (counts.get(m) ?? 0) + 1);
    }
    const listed = [...counts].slice(0, REPORT_ERRORS_MAX);
    out.push('', 'Errors (message text only):');
    for (const [m, n] of listed) out.push(`- ${m}${n > 1 ? ` (×${n})` : ''}`);
    if (counts.size > listed.length) out.push(`- … and ${counts.size - listed.length} other messages`);
  }
  return out.join('\n');
}

/** The body of the issue: the user's words, then the details. */
export function reportBody(words: string, details: string): string {
  return `## What happened\n\n${words.trim()}\n\n## Details from TeXforge\n\n${details.trim()}\n`;
}

/** The whole report as text (Copy): the title, then the body. */
export function reportText(title: string, words: string, details: string): string {
  const t = title.trim();
  return `${t ? `# ${t}\n\n` : ''}${reportBody(words, details)}`;
}

const linkOf = (title: string, body: string): string => `${ISSUE_URL}?${new URLSearchParams({ title, body }).toString()}`;

/**
 * The link to a new issue with the title and body filled in, at most `max` characters. When the
 * whole does not fit, the details are cut at a line, the last lines going first, and say so; the
 * title and the user's words are never cut. Null when they alone do not fit.
 */
export function issueLink(title: string, words: string, details: string, max = ISSUE_URL_MAX): { url: string; shortened: boolean } | null {
  const whole = linkOf(title, reportBody(words, details));
  if (whole.length <= max) return { url: whole, shortened: false };
  const lines = details.trim().split('\n');
  const cut = (k: string[]): string => linkOf(title, reportBody(words, [...k, '', `(Shortened by TeXforge to fit in a link: ${k.length} of ${lines.length} lines.)`].join('\n')));
  if (cut([]).length > max) return null;
  let lo = 0;
  let hi = lines.length - 1;
  // the longest start of the details that fits
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (cut(lines.slice(0, mid)).length <= max) lo = mid;
    else hi = mid - 1;
  }
  return { url: cut(lines.slice(0, lo)), shortened: true };
}
