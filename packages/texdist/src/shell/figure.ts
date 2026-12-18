/**
 * TikZ externalisation's requests (docs/19 §2). With `\tikzexternalize`, TikZ asks for each picture
 * whose figure is missing or out of date by a system call such as
 *
 *   pdflatex -halt-on-error -interaction=batchmode -jobname "figures/doc-figure0"
 *     "\def\tikzexternalrealjob{doc}\input{doc}"
 *
 * TeXforge answers it itself: the figure is made by a sub-job of the document's own engine (core's
 * `figures/`), never by a program installed on the computer. A command whose first word is one of
 * FIGURE_ENGINES is therefore never run natively, at any level and with any grant: it is a figure
 * request in the form below, or it is refused.
 *
 * Pure: nothing here runs anything.
 */
import { tokenize } from './policy.ts';

/** The programs a figure request names: the LaTeX and plain formats of the three engines. */
export const FIGURE_ENGINES: readonly string[] = ['pdflatex', 'lualatex', 'xelatex', 'pdftex', 'luatex', 'xetex'];

export function isFigureEngine(name: string): boolean {
  return FIGURE_ENGINES.includes(name);
}

/** A figure request, as accepted. */
export interface FigureRequest {
  /** The command as the engine handed it over. */
  command: string;
  /** The program it names: the document's own (`FigureContext.progname`). */
  engine: string;
  /** The figure's name, N: TikZ's prefix and the picture's name, project-relative, '/'-separated. */
  name: string;
  /** What the figure job reads first: `\def\tikzexternalrealjob{J}\input{J}`, or `J`. */
  source: string;
  /** `-halt-on-error`: an error anywhere ends the job, and it leaves no figure. */
  haltOnError: boolean;
  /** `-interaction=…` as asked, else null. */
  interaction: string | null;
  /** `-shell-escape` (true) or `-no-shell-escape` (false) as asked, else null. */
  shellEscape: boolean | null;
}

export interface FigureContext {
  /** The document's own program name (`pdflatex`, `lualatex`, `xelatex`, `pdftex`, …). */
  progname: string;
  /** The session's job name, J. */
  jobname: string;
}

export type FigureParse = { ok: true; request: FigureRequest } | { ok: false; message: string };

/** Options with no value that a figure request may carry, and what they set. */
const FLAGS: Readonly<Record<string, (r: FigureRequest) => void>> = {
  'halt-on-error': (r) => void (r.haltOnError = true),
  'shell-escape': (r) => void (r.shellEscape = true),
  'enable-write18': (r) => void (r.shellEscape = true),
  'no-shell-escape': (r) => void (r.shellEscape = false),
  'disable-write18': (r) => void (r.shellEscape = false),
  'shell-restricted': (r) => void (r.shellEscape = false),
  'file-line-error': () => undefined,
  'no-file-line-error': () => undefined,
  'file-line-error-style': () => undefined,
  recorder: () => undefined,
};

const INTERACTION = new Set(['batchmode', 'nonstopmode', 'scrollmode', 'errorstopmode']);

/**
 * Why `name` cannot be a figure's name (docs/19 §2.3, W4), or null: relative, '/'-separated, each
 * component non-empty, not `.` or `..`, not starting with `.`, with no `\`, NUL or control
 * character, not `~…`, at most 250 bytes a component (its files add an extension), and not the
 * job's own name.
 */
export function figureNameProblem(name: string, jobname: string): string | null {
  if (name === '') return 'it is empty';
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'it has control characters';
  if (name.includes('\\')) return 'it has a backslash';
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'it is an absolute path';
  if (name.startsWith('~')) return 'it names a home directory';
  const parts = name.split('/');
  for (const p of parts) {
    if (p === '' || p === '.') return 'it has an empty component';
    if (p === '..') return 'it climbs out with ..';
    if (p.startsWith('.')) return 'a component starts with a dot';
    if (new TextEncoder().encode(p).length > 250) return 'a component is too long';
  }
  if (name === jobname) return "it is the document's own job name";
  return null;
}

/** Whether `source` is what TikZ hands the figure job for job `J`. */
function sourceOk(source: string, jobname: string): boolean {
  const s = source.trim();
  if (s === jobname || s === `${jobname}.tex`) return true;
  const m = /^\\def\s*\\tikzexternalrealjob\s*\{([^{}]*)\}\s*\\input\s*\{([^{}]*)\}$/.exec(s);
  return m !== null && m[1] === jobname && (m[2] === jobname || m[2] === `${jobname}.tex`);
}

/**
 * Read a command whose first word is in FIGURE_ENGINES as a figure request (docs/19 §2.3):
 *
 *   ENGINE OPTION* -jobname[= ]N OPTION* SOURCE
 *
 * The command is read as `tokenize` reads any shell-escape command, so that restricted mode's form
 * (each argument in single quotes) and full mode's (double quotes) give the same words.
 */
export function parseFigureRequest(command: string, ctx: FigureContext): FigureParse {
  if (/[|&;<>`$\n\r]/.test(command.replace(/'[^']*'|"[^"]*"/g, ''))) return { ok: false, message: 'it is not a single command (a pipe, `&&`, `;` or a redirection)' };
  const t = tokenize(command);
  if (!t.ok) return { ok: false, message: t.message };
  if (!isFigureEngine(t.name)) return { ok: false, message: `${t.name} is not an engine` };
  if (t.name !== ctx.progname) {
    return { ok: false, message: `it asks for ${t.name}, and this document is typeset with ${ctx.progname}: a figure is made with the document's own engine` };
  }
  const r: FigureRequest = { command, engine: t.name, name: '', source: '', haltOnError: false, interaction: null, shellEscape: null };
  let name: string | null = null;
  let source: string | null = null;
  const args = t.args;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('-') && a.length > 1) {
      const body = a.replace(/^--?/, '');
      const eq = body.indexOf('=');
      const opt = eq < 0 ? body : body.slice(0, eq);
      const value = eq < 0 ? null : body.slice(eq + 1);
      if (opt === 'jobname') {
        const v = value ?? args[++i];
        if (v === undefined) return { ok: false, message: '-jobname has no value' };
        if (name !== null) return { ok: false, message: '-jobname is given twice' };
        name = v;
        continue;
      }
      if (opt === 'interaction') {
        const v = value ?? args[++i];
        if (v === undefined || !INTERACTION.has(v)) return { ok: false, message: `-interaction=${v ?? ''} is not an interaction mode` };
        r.interaction = v;
        continue;
      }
      if (opt === 'synctex') {
        if (value === null) i++;
        continue;
      }
      const flag = value === null ? FLAGS[opt] : undefined;
      if (!flag) return { ok: false, message: `the option ${a} is not one TeXforge accepts in a figure request` };
      flag(r);
      continue;
    }
    if (source !== null) return { ok: false, message: 'it names more than one input' };
    source = a;
  }
  if (name === null) return { ok: false, message: 'it has no -jobname' };
  const bad = figureNameProblem(name, ctx.jobname);
  if (bad) return { ok: false, message: `the figure's name ${JSON.stringify(name)} is not allowed: ${bad}` };
  if (source === null) return { ok: false, message: 'it names no input' };
  if (!sourceOk(source, ctx.jobname)) return { ok: false, message: `its input ${JSON.stringify(source)} is not this document (${ctx.jobname})` };
  r.name = name;
  r.source = source;
  return { ok: true, request: r };
}
