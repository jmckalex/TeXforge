/**
 * The shell-escape policy (docs/10 §6): `off`, `restricted` (TeX Live's own list of commands,
 * read from the tree's texmf.cnf, with arguments checked as TeX Live checks them), `full`.
 *
 * TeX Live's check (texk/web2c/lib/texmfmp.c, `shell_cmd_is_allowed` and `runsystem`):
 * - the first word must equal an entry of `shell_escape_commands` exactly;
 * - a `'` anywhere is a quotation error; `"` quotes, must be closed, and must be followed by
 *   white space or the end; each argument is then single-quoted for the shell, so that
 *   metacharacters are inert;
 * - a `|` anywhere refuses the command.
 * TeX Live then relies on the listed programs honouring `openout_any = p` (no absolute paths,
 * no `..`, no dot files: kpathsea's tex-file.c, `kpathsea_name_ok`). TeXforge checks that rule on
 * every argument itself, and refuses the few options that would leave the program's own
 * restrictions (TeX Live's notes in texmf.cnf and the programs' restricted modes).
 *
 * Nothing here runs anything: `decide` is a pure function of the command and the policy.
 */

export type ShellEscapeLevel = 'off' | 'restricted' | 'full';

export interface ShellEscapePolicy {
  /** What applies: a `full` request that has not been granted is `restricted`. */
  level: ShellEscapeLevel;
  /** What the project asked for (BuildSettings.shellEscape). */
  requested: ShellEscapeLevel;
  /** TeX Live's restricted list (TreeSet.shellEscapeCommands). */
  commands: readonly string[];
}

export type Runner = 'wasm' | 'tree' | 'builtin' | 'native';

export type Verdict =
  | { allow: true; mode: 'restricted'; name: string; args: string[] }
  | { allow: true; mode: 'full'; name: string; args: string[]; command: string }
  | {
      allow: false;
      reason: 'off' | 'not-listed' | 'needs-grant' | 'quotation' | 'pipe' | 'unsafe-argument' | 'denied-option' | 'empty';
      message: string;
      name?: string;
    };

/** C's isspace. */
function isSpace(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
}

export type Tokens = { ok: true; name: string; args: string[] } | { ok: false; reason: 'quotation' | 'empty'; message: string };

/**
 * The words of a command as TeX Live's restricted mode makes them: the first word as written,
 * then the arguments with `"` quoting (`--format="other text files"` is one argument). Returns
 * a quotation error where TeX Live does.
 *
 * What reaches `tf_system` is not what the document wrote: in restricted mode the engine checks
 * the command itself (texmfmp.c `shell_cmd_is_allowed`, which refuses any `'`) and hands system()
 * its safe form, each argument in single quotes for /bin/sh (`latexminted 'config' '--timestamp'
 * …`; `--format="a b"` as `'--format=''a b'`). So `'…'` is read as sh reads it: literal, and
 * joined to what touches it. A `'` that is never closed is a quotation error.
 */
export function tokenize(cmd: string): Tokens {
  let i = 0;
  while (isSpace(cmd[i])) i++;
  let name = '';
  while (i < cmd.length && !isSpace(cmd[i])) name += cmd[i++];
  if (!name) return { ok: false, reason: 'empty', message: 'empty command' };
  const args: string[] = [];
  let cur: string | null = null;
  while (i < cmd.length) {
    const c = cmd[i]!;
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end < 0) return { ok: false, reason: 'quotation', message: "quotation error: missing closing '" };
      cur = (cur ?? '') + cmd.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      i++;
      let q = '';
      while (cmd[i] !== '"') {
        if (cmd[i] === undefined) return { ok: false, reason: 'quotation', message: 'quotation error: missing closing "' };
        if (cmd[i] === "'") return { ok: false, reason: 'quotation', message: `quotation error: ' inside "…"` };
        q += cmd[i++];
      }
      i++;
      if (i < cmd.length && !isSpace(cmd[i])) return { ok: false, reason: 'quotation', message: 'quotation error: a closing " must be followed by a space' };
      cur = (cur ?? '') + q;
      continue;
    }
    if (isSpace(c)) {
      if (cur !== null) args.push(cur);
      cur = null;
      i++;
      continue;
    }
    cur = (cur ?? '') + c;
    i++;
  }
  if (cur !== null) args.push(cur);
  return { ok: true, name, args };
}

/**
 * kpathsea's paranoid rule (openout_any = p) for a name a program may open: no absolute path,
 * no `..` component, no dot file (`.tex` excepted), and TeXforge adds: no `~`, no control
 * characters, no drive letters or UNC paths. Null if fine, else why not.
 */
export function unsafePath(value: string): string | null {
  if (value === '') return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'control characters';
  if (value.startsWith('/') || value.startsWith('\\')) return 'an absolute path';
  if (/^[A-Za-z]:/.test(value)) return 'an absolute path (drive letter)';
  if (value.startsWith('~')) return 'a path in a home directory';
  const parts = value.split(/[/\\]/);
  if (parts.some((p) => p === '..')) return 'a parent directory (..)';
  const base = parts[parts.length - 1] ?? '';
  if (base.startsWith('.') && base !== '.' && base !== '.tex') return 'a dot file';
  return null;
}

/** Options whose value is not a file name (`kpsewhich -format=.sty`, `-progname=pdflatex`). */
const NOT_A_PATH = new Set(['format', 'progname', 'engine', 'var-value', 'var-brace-value', 'expand-var', 'expand-braces', 'expand-path', 'show-path', 'cnf-line', 'min-crossrefs', 'mode']);

/** The values to check in one argument: itself, what follows `=`, and an attached short-option value (`-o/x`). */
function valuesOf(arg: string): string[] {
  const opt = /^--?([A-Za-z][\w-]*)=/.exec(arg);
  if (opt && NOT_A_PATH.has(opt[1]!)) return /[\u0000-\u001f\u007f]/.test(arg) ? [arg] : [];
  const out = [arg];
  const eq = arg.indexOf('=');
  if (eq >= 0) out.push(arg.slice(eq + 1));
  if (/^-[A-Za-z]./.test(arg) && !arg.startsWith('--')) out.push(arg.slice(2));
  return out;
}

/**
 * Options that would take a listed program out of its own restrictions. Matched as
 * `-opt`, `--opt`, `-opt=…`, `--opt=…`.
 */
export const DENIED_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  // epstopdf's restricted mode forbids these itself (epstopdf.pl, "Option forbidden in restricted
  // mode"); a --gsopt is checked against its list of safe Ghostscript options (shell/epstopdf.ts).
  repstopdf: ['gscmd', 'nosafer', 'device'],
  // r-mpost is mpost --restricted: no -ini, no other TeX, no shell escape.
  'r-mpost': ['ini', 'tex', 'shell-escape', 'enable-write18', 'shell-restricted', 'debug'],
  // mktex would start programs and write into a tree; kpsewhich is answered by the tree service.
  kpsewhich: ['mktex', 'interactive', 'D', 'dpi'],
  bibtex8: [],
  bibtex: [],
  makeindex: [],
  extractbb: [],
  gregorio: [],
  'l3sys-query': [],
  latexminted: [],
  'memoize-extract.pl': [],
  'memoize-extract.py': [],
  'texosquery-jre8': [],
};

function deniedOption(name: string, arg: string): string | null {
  const denied = DENIED_OPTIONS[name];
  if (!denied || !arg.startsWith('-')) return null;
  const opt = arg.replace(/^--?/, '').split('=')[0]!;
  return denied.includes(opt) ? opt : null;
}

/** Decide one request (docs/10 §6). Pure. */
export function decide(command: string, policy: ShellEscapePolicy): Verdict {
  const t = tokenize(command);
  if (policy.level === 'off') return { allow: false, reason: 'off', message: 'shell escape is off for this project', ...(t.ok ? { name: t.name } : {}) };
  if (!t.ok && t.reason === 'empty') return { allow: false, reason: 'empty', message: t.message };
  if (policy.level === 'full') {
    const name = t.ok ? t.name : command.trim().split(/\s+/)[0]!;
    return { allow: true, mode: 'full', name, args: t.ok ? t.args : [], command };
  }
  // restricted
  const name = t.ok ? t.name : command.trim().split(/\s+/)[0]!;
  if (!policy.commands.includes(name)) {
    if (policy.requested === 'full')
      return { allow: false, reason: 'needs-grant', name, message: `${name} needs full shell escape, which has not been granted for this project` };
    return { allow: false, reason: 'not-listed', name, message: `${name} is not on TeX Live's list of commands allowed in restricted shell escape` };
  }
  if (!t.ok) return { allow: false, reason: 'quotation', name, message: t.message };
  if (command.includes('|')) return { allow: false, reason: 'pipe', name, message: 'a command containing | is not allowed in restricted shell escape' };
  for (const a of t.args) {
    const opt = deniedOption(name, a);
    if (opt) return { allow: false, reason: 'denied-option', name, message: `${name}: option -${opt} is not allowed in restricted shell escape` };
    if (name === 'repstopdf' && /^(?:--?outfile=)?%pipe/i.test(a)) return { allow: false, reason: 'denied-option', name, message: 'repstopdf: output to a pipe is not allowed' };
    for (const v of valuesOf(a)) {
      const why = unsafePath(v);
      if (why) return { allow: false, reason: 'unsafe-argument', name, message: `${name}: argument ${JSON.stringify(a)} is ${why}, which restricted shell escape does not allow` };
    }
  }
  return { allow: true, mode: 'restricted', name, args: t.args };
}

/**
 * How a permitted command runs (docs/10 §6): in wasm, by the tree service, built in (latexminted,
 * answered by codehl, docs/17 §2; extractbb; repstopdf and epstopdf with TeXforge's Ghostscript,
 * when `eps`: shell/epstopdf.ts), or natively.
 */
export function runnerFor(name: string, wasmHas: (n: 'bibtex' | 'makeindex') => boolean, eps = false): Runner {
  if ((name === 'bibtex' || name === 'makeindex') && wasmHas(name)) return 'wasm';
  if (name === 'kpsewhich') return 'tree';
  if (name === 'latexminted' || name === 'extractbb') return 'builtin';
  if ((name === 'repstopdf' || name === 'epstopdf') && eps) return 'builtin';
  return 'native';
}
