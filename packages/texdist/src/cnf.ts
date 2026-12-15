/**
 * texmf.cnf as kpathsea reads it (texk/kpathsea/cnf.c, variable.c, expand.c): assignments,
 * program qualifiers, first definition wins, `$VAR` and `${VAR}`, `~`, brace expansion and path
 * elements with `!!`. Enough to find a TeX Live's trees and search paths without running
 * kpathsea, and to read `shell_escape_commands` (docs/10 §1, §6).
 */

export interface CnfAssignment {
  name: string;
  /** The program qualifier of `NAME.prog = value`. */
  prog?: string;
  value: string;
  /** Where it came from, for diagnostics. */
  file?: string;
  line?: number;
}

/**
 * Parse one texmf.cnf. Continuation lines end in a backslash; a comment starts at `%` or `#`
 * preceded by white space (or at the start of the line). On Unix kpathsea turns `;` into `:` in
 * values; we keep values as written and let `splitPath` accept both separators.
 */
export function parseCnf(text: string, file?: string): CnfAssignment[] {
  const out: CnfAssignment[] = [];
  const raw = text.split(/\r?\n/);
  for (let i = 0; i < raw.length; i++) {
    const startLine = i + 1;
    let line = raw[i]!;
    while (line.endsWith('\\') && i + 1 < raw.length) {
      line = line.slice(0, -1) + raw[++i]!;
    }
    const a = parseCnfLine(line);
    if (a) out.push({ ...a, ...(file !== undefined ? { file } : {}), line: startLine });
  }
  return out;
}

function isSpace(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v';
}

function parseCnfLine(input: string): { name: string; prog?: string; value: string } | null {
  let line = input.replace(/^\s+/, '');
  if (line === '' || line[0] === '%' || line[0] === '#') return null;
  // Trailing comment: a % or # preceded by white space (cnf.c's backwards scan).
  for (let k = 1; k < line.length; k++) {
    if ((line[k] === '%' || line[k] === '#') && isSpace(line[k - 1])) {
      line = line.slice(0, k);
      break;
    }
  }
  let p = 0;
  while (p < line.length && !isSpace(line[p]) && line[p] !== '=' && line[p] !== '.') p++;
  const name = line.slice(0, p);
  if (!name) return null;
  while (isSpace(line[p])) p++;
  let prog: string | undefined;
  if (line[p] === '.') {
    p++;
    while (isSpace(line[p])) p++;
    const s = p;
    while (p < line.length && !isSpace(line[p]) && line[p] !== '=') p++;
    prog = line.slice(s, p);
    if (!prog || /[${}:;]/.test(prog)) return null;
  }
  while (isSpace(line[p])) p++;
  if (line[p] === '=') {
    p++;
    while (isSpace(line[p])) p++;
  }
  const value = line.slice(p).replace(/\s+$/, '');
  if (!value) return null;
  return prog !== undefined ? { name, prog, value } : { name, value };
}

export interface CnfOptions {
  /** The program name for `NAME.prog` lookups and `$progname`. Default 'kpsewhich'. */
  progname?: string;
  /** `$engine`. Default ''. */
  engine?: string;
  /** Values that take precedence over every file (SELFAUTOLOC and friends, as kpathsea sets them). */
  overrides?: Record<string, string>;
  /** For `~`. */
  home?: string;
  /** Path separator for splitting values: ':' (Unix, also accepts ';') or ';' (Windows). */
  separator?: ':' | ';';
}

/** Several texmf.cnf files in TEXMFCNF order: the first definition of a name wins. */
export class Cnf {
  readonly #byKey = new Map<string, CnfAssignment>();
  readonly files: string[] = [];
  readonly options: Required<Omit<CnfOptions, 'overrides'>> & { overrides: Record<string, string> };

  constructor(options: CnfOptions = {}) {
    this.options = {
      progname: options.progname ?? 'kpsewhich',
      engine: options.engine ?? '',
      overrides: { ...(options.overrides ?? {}) },
      home: options.home ?? '',
      separator: options.separator ?? ':',
    };
  }

  /** Add a file's assignments after those already read (so they lose to earlier ones). */
  add(text: string, file?: string): this {
    if (file !== undefined) this.files.push(file);
    for (const a of parseCnf(text, file)) {
      const key = a.prog !== undefined ? `${a.name}.${a.prog}` : a.name;
      if (!this.#byKey.has(key)) this.#byKey.set(key, a);
    }
    return this;
  }

  /** A copy with another program name (for `TEXINPUTS.pdflatex` and the like). */
  withProgram(progname: string, engine = this.options.engine): Cnf {
    const c = new Cnf({ ...this.options, progname, engine });
    for (const [k, v] of this.#byKey) c.#byKey.set(k, v);
    c.files.push(...this.files);
    return c;
  }

  /** The raw value as written, `NAME.progname` before `NAME`; overrides first. */
  raw(name: string): string | undefined {
    const o = this.options.overrides[name];
    if (o !== undefined) return o;
    if (name === 'progname') return this.options.progname;
    if (name === 'engine') return this.options.engine;
    return (this.#byKey.get(`${name}.${this.options.progname}`) ?? this.#byKey.get(name))?.value;
  }

  /** The assignment that supplies `name`, if any (for diagnostics). */
  source(name: string): CnfAssignment | undefined {
    return this.#byKey.get(`${name}.${this.options.progname}`) ?? this.#byKey.get(name);
  }

  /** Every assignment, first-wins order (one per key). */
  assignments(): CnfAssignment[] {
    return [...this.#byKey.values()];
  }

  /** `$VAR` and `${VAR}` expanded recursively; an undefined variable expands to ''. */
  expandVars(s: string, seen: ReadonlySet<string> = new Set()): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i]!;
      if (c !== '$') {
        out += c;
        continue;
      }
      let name = '';
      let j = i + 1;
      if (s[j] === '{') {
        const close = s.indexOf('}', j);
        if (close < 0) {
          out += c;
          continue;
        }
        name = s.slice(j + 1, close);
        j = close + 1;
      } else {
        while (j < s.length && /[A-Za-z0-9_]/.test(s[j]!)) j++;
        name = s.slice(i + 1, j);
      }
      if (!name) {
        out += c;
        continue;
      }
      i = j - 1;
      if (seen.has(name)) continue; // kpathsea warns about recursion and expands to nothing
      const v = this.raw(name);
      if (v !== undefined) out += this.expandVars(v, new Set([...seen, name]));
    }
    return out;
  }

  /** `kpsewhich -var-value=NAME`: variables and a leading `~` expanded. Undefined → undefined. */
  value(name: string): string | undefined {
    const v = this.raw(name);
    if (v === undefined) return undefined;
    return this.expandTilde(this.expandVars(v, new Set([name])));
  }

  expandTilde(s: string): string {
    const bang = s.startsWith('!!') ? '!!' : '';
    const rest = s.slice(bang.length);
    if (rest === '~' || /^~[/\\]/.test(rest)) {
      const home = this.options.home.replace(/[/\\]+$/, '');
      return bang + home + rest.slice(1);
    }
    return s;
  }

  /**
   * A search path as kpathsea expands it: variables, then for each element (split on the
   * separator outside braces) brace expansion and `~`. `!!` is kept as `dbOnly`; a trailing `//`
   * as `recursive`, with the slashes removed from `dir`.
   */
  expandPath(value: string): PathElement[] {
    const xs = this.expandVars(value);
    const out: PathElement[] = [];
    for (const elt of splitPath(xs, this.options.separator)) {
      for (const e of braceExpand(elt)) {
        const t = this.expandTilde(e);
        out.push(pathElement(t));
      }
    }
    return out;
  }

  /** `expandPath(raw(name))`, or [] if undefined. */
  path(name: string): PathElement[] {
    const v = this.raw(name);
    return v === undefined ? [] : this.expandPath(v);
  }
}

export interface PathElement {
  /** The element as written after expansion (with `!!` and `//`). */
  spec: string;
  /** The directory part: no `!!`, no trailing `//`. May still contain `//` in the middle. */
  dir: string;
  /** `!!`: search only the ls-R database, never the disk. */
  dbOnly: boolean;
  /** Ends in `//`: subdirectories at any depth. */
  recursive: boolean;
}

export function pathElement(spec: string): PathElement {
  let dir = spec;
  const dbOnly = dir.startsWith('!!');
  if (dbOnly) dir = dir.slice(2);
  let recursive = false;
  if (dir.length > 2 && /[/\\]{2}$/.test(dir)) {
    recursive = true;
    dir = dir.replace(/[/\\]+$/, '');
  }
  return { spec, dir, dbOnly, recursive };
}

/**
 * Split a path on the separator outside braces. On Unix both ':' and ';' separate (cnf.c turns
 * ';' into ':'); on Windows only ';' (':' is the drive separator).
 */
export function splitPath(s: string, separator: ':' | ';'): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    if (depth === 0 && (c === ';' || (separator === ':' && c === ':'))) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.filter((e) => e !== '');
}

/** `a{b,c{d,e}}f` → abf, acdf, acef. `{}` is one empty alternative. Unbalanced braces are literal. */
export function braceExpand(s: string): string[] {
  const open = s.indexOf('{');
  if (open < 0) return [s];
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    } else if (c === ',' && depth === 1) commas.push(i);
  }
  if (close < 0) return [s];
  const prefix = s.slice(0, open);
  const suffixes = braceExpand(s.slice(close + 1));
  const alts: string[] = [];
  let start = open + 1;
  for (const k of [...commas, close]) {
    alts.push(s.slice(start, k));
    start = k + 1;
  }
  const out: string[] = [];
  for (const alt of alts) for (const a of braceExpand(alt)) for (const suf of suffixes) out.push(prefix + a + suf);
  return out;
}

/** kpathsea's compiled-in TEXMFCNF (paths.h): where texmf.cnf is looked for, from the binary's location. */
export const DEFAULT_TEXMFCNF =
  '{$SELFAUTOLOC,$SELFAUTOLOC/share/texmf-local/web2c,$SELFAUTOLOC/share/texmf-dist/web2c,$SELFAUTOLOC/share/texmf/web2c,' +
  '$SELFAUTOLOC/texmf-local/web2c,$SELFAUTOLOC/texmf-dist/web2c,$SELFAUTOLOC/texmf/web2c,' +
  '$SELFAUTODIR,$SELFAUTODIR/share/texmf-local/web2c,$SELFAUTODIR/share/texmf-dist/web2c,$SELFAUTODIR/share/texmf/web2c,' +
  '$SELFAUTODIR/texmf-local/web2c,$SELFAUTODIR/texmf-dist/web2c,$SELFAUTODIR/texmf/web2c,' +
  '$SELFAUTOGRANDPARENT/texmf-local/web2c,' +
  '$SELFAUTOPARENT,$SELFAUTOPARENT/share/texmf-local/web2c,$SELFAUTOPARENT/share/texmf-dist/web2c,$SELFAUTOPARENT/share/texmf/web2c,' +
  '$SELFAUTOPARENT/texmf-local/web2c,$SELFAUTOPARENT/texmf-dist/web2c,$SELFAUTOPARENT/texmf/web2c}';

/** `shell_escape_commands` as a list (docs/10 §6), from the cnf as the engine would read it. */
export function shellEscapeCommands(cnf: Cnf): string[] {
  const v = cnf.raw('shell_escape_commands');
  if (!v) return [];
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
