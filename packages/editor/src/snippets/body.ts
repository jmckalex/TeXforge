/**
 * A snippet's body (docs/18 §3.3): text with fields, parsed into nodes. Pure: no editor, no DOM.
 *
 * TeX is written as it is. A backslash is a backslash (`\\` is two, `\{` is TeX's brace); a `$`
 * starts a field only before a digit, before `{` and a digit, or before a variable's name.
 * Escapes: `\$` before a digit is a `$`; in a regular-expression snippet `\0`…`\9` are the
 * trigger's groups, and `\\1` is a backslash and group 1. Code starts only at `` `!js `` and ends at the first backtick outside the
 * code's strings, template literals, regular expressions and comments.
 */

export interface Transform {
  /** The regular expression's source and flags (JavaScript's syntax). */
  re: string;
  flags: string;
  format: string;
}

export type BodyNode =
  | { kind: 'text'; text: string }
  /** `$1`, `${1}`, `${1:default}`: `children` null for a bare `$1` (a stop or a mirror). */
  | { kind: 'stop'; n: number; children: BodyNode[] | null }
  | { kind: 'choice'; n: number; options: string[] }
  /** `${1/re/format/flags}`: a mirror of stop `n` transformed. */
  | { kind: 'transform'; n: number; transform: Transform }
  /** `$NAME`, `${NAME:default}`, `${NAME/re/format/flags}`. */
  | { kind: 'variable'; name: string; fallback: BodyNode[] | null; transform: Transform | null }
  /** `\1` in a regular-expression snippet. */
  | { kind: 'capture'; n: number }
  /** `` `!js …` ``: `line` is its line in the body (from 0); `live` when it reads the fields (`t`). */
  | { kind: 'code'; source: string; line: number; live: boolean };

export interface BodyProblem {
  message: string;
  /** Line within the body, from 0. */
  line: number;
}

export interface ParseOptions {
  /** `\0`…`\9` are captures (regular-expression snippets). */
  captures?: boolean;
  /** `` `!js `` starts code (false for text a script produced). */
  code?: boolean;
}

/** Names a body may use as variables (VS Code's, with and without `TM_`, and UltiSnips' VISUAL). */
export const VARIABLES: ReadonlySet<string> = new Set([
  'VISUAL', 'SELECTION', 'TM_SELECTED_TEXT', 'SELECTED_TEXT',
  'TM_CURRENT_LINE', 'CURRENT_LINE', 'TM_CURRENT_WORD', 'CURRENT_WORD', 'TM_LINE_INDEX', 'LINE_INDEX', 'TM_LINE_NUMBER', 'LINE_NUMBER',
  'TM_FILENAME', 'FILENAME', 'TM_FILENAME_BASE', 'FILENAME_BASE', 'TM_DIRECTORY', 'DIRECTORY', 'TM_FILEPATH', 'FILEPATH', 'RELATIVE_FILEPATH',
  'CURRENT_YEAR', 'CURRENT_YEAR_SHORT', 'CURRENT_MONTH', 'CURRENT_MONTH_NAME', 'CURRENT_MONTH_NAME_SHORT', 'CURRENT_DATE',
  'CURRENT_DAY_NAME', 'CURRENT_DAY_NAME_SHORT', 'CURRENT_HOUR', 'CURRENT_MINUTE', 'CURRENT_SECOND', 'CURRENT_SECONDS_UNIX', 'CURRENT_TIMEZONE_OFFSET',
  'UUID', 'RANDOM', 'RANDOM_HEX', 'LINE_COMMENT', 'BLOCK_COMMENT_START', 'BLOCK_COMMENT_END', 'CLIPBOARD',
]);

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';

/** The variable name starting at `i` (letters, digits, `_`, first a capital or `_`), if it is one we know. */
function variableAt(s: string, i: number): string | null {
  const m = /^[A-Z_][A-Z0-9_]*/.exec(s.slice(i, i + 40));
  return m && VARIABLES.has(m[0]) ? m[0] : null;
}

/**
 * Where JavaScript code that starts at `i` ends. Inline (`` `!js expr` ``): the first backtick
 * outside the code's strings, template literals, regular expressions, comments and brackets (so
 * a template literal at the top level must be in parentheses). Block (`` `!js `` then a line
 * break): the first line that holds only a backtick. -1 when there is no end.
 */
export function codeEnd(s: string, i: number): number {
  if (/^[ \t]*\n/.test(s.slice(i))) {
    const m = /\n[ \t]*`[ \t]*(?=\n|$)/.exec(s.slice(i));
    return m ? i + m.index + m[0].indexOf('`') : -1;
  }
  let k = i;
  // what the previous significant character allows: a `/` there starts a regular expression
  let regexOk = true;
  // '`' inside a template's text; '${' inside its substitution; '(' '[' '{' brackets
  const stack: string[] = [];
  const top = (): string | undefined => stack[stack.length - 1];
  while (k < s.length) {
    const c = s[k]!;
    if (top() === '`') {
      if (c === '\\') { k += 2; continue; }
      if (c === '`') { stack.pop(); k++; regexOk = false; continue; }
      if (c === '$' && s[k + 1] === '{') { stack.push('${'); k += 2; regexOk = true; continue; }
      k++;
      continue;
    }
    if (c === '`') {
      if (stack.length === 0) return k;
      stack.push('`');
      k++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') { stack.push(c); k++; regexOk = true; continue; }
    if (c === ')' || c === ']' || c === '}') { if (stack.length) stack.pop(); k++; regexOk = false; continue; }
    if (c === '"' || c === "'") {
      k++;
      while (k < s.length && s[k] !== c && s[k] !== '\n') k += s[k] === '\\' ? 2 : 1;
      k++;
      regexOk = false;
      continue;
    }
    if (c === '/' && s[k + 1] === '/') { while (k < s.length && s[k] !== '\n') k++; continue; }
    if (c === '/' && s[k + 1] === '*') { const e = s.indexOf('*/', k + 2); k = e < 0 ? s.length : e + 2; continue; }
    if (c === '/' && regexOk) {
      k++;
      let inClass = false;
      while (k < s.length && s[k] !== '\n') {
        const d = s[k]!;
        if (d === '\\') { k += 2; continue; }
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
        k++;
      }
      k++;
      while (k < s.length && /[a-z]/.test(s[k]!)) k++;
      regexOk = false;
      continue;
    }
    if (/\s/.test(c)) { k++; continue; }
    const m = /^[A-Za-z0-9_$]+/.exec(s.slice(k, k + 64));
    if (m) {
      // after `return`, `typeof` and the like a `/` is a regular expression
      regexOk = /^(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(m[0]);
      k += m[0].length;
      continue;
    }
    regexOk = true;
    k++;
  }
  return -1;
}

/** Does code read the fields (`t[1]`, `t.length`)? Then it is a live mirror. */
export function readsFields(source: string): boolean {
  return /(?<![\w$.])t\s*[[.]/.test(source);
}

/** Split a transform `re/format/flags` starting at `i` (after the `/`), or null. */
function transformAt(s: string, i: number): { transform: Transform; end: number } | null {
  const parts: string[] = [];
  let cur = '';
  let k = i;
  while (k < s.length && parts.length < 2) {
    const c = s[k]!;
    if (c === '\\' && k + 1 < s.length) {
      // `\/` is a slash; other escapes belong to the expression or the format and stay
      cur += s[k + 1] === '/' ? '/' : c + s[k + 1];
      k += 2;
      continue;
    }
    if (c === '/') {
      parts.push(cur);
      cur = '';
      k++;
      continue;
    }
    if (c === '\n' && parts.length === 0) return null;
    cur += c;
    k++;
  }
  if (parts.length < 2) return null;
  // the format may contain `${1:/upcase}` and the like: the end is the `}` closing the field
  const fm = /^([gimsuy]*)\}/.exec(s.slice(k));
  if (!fm) return null;
  return { transform: { re: parts[0]!, format: parts[1]!, flags: fm[1]! }, end: k + fm[0].length };
}

class Parser {
  readonly s: string;
  readonly o: ParseOptions;
  i = 0;
  readonly problems: BodyProblem[] = [];

  constructor(s: string, o: ParseOptions) {
    this.s = s;
    this.o = o;
  }

  line(at = this.i): number {
    let n = 0;
    for (let k = 0; k < at && k < this.s.length; k++) if (this.s[k] === '\n') n++;
    return n;
  }

  /** Nodes until the end, or (inside a field) until the `}` that closes it. */
  seq(inField: boolean): BodyNode[] {
    const out: BodyNode[] = [];
    let text = '';
    let depth = 0;
    const flush = (): void => {
      if (text) out.push({ kind: 'text', text });
      text = '';
    };
    const s = this.s;
    while (this.i < s.length) {
      const c = s[this.i]!;
      if (c === '\\') {
        const d = s[this.i + 1];
        if (d === '$' && isDigit(s[this.i + 2])) {
          text += '$';
          this.i += 2;
          continue;
        }
        if (d === '$') {
          // a backslash before a field (`\${1:name}`): the backslash is text, the field a field
          text += c;
          this.i++;
          continue;
        }
        if (this.o.captures && d === '\\' && isDigit(s[this.i + 2])) {
          // in a regular-expression snippet `\\1` is a backslash and the group (`\\2{\\1}` → `\\hat{x}`)
          text += c;
          flush();
          out.push({ kind: 'capture', n: Number(s[this.i + 2]) });
          this.i += 3;
          continue;
        }
        if (this.o.captures && isDigit(d)) {
          flush();
          out.push({ kind: 'capture', n: Number(d) });
          this.i += 2;
          continue;
        }
        // a backslash and the character after it are text (`\\`, `\{`, `\}`, `\alpha`)
        text += d === undefined ? c : c + d;
        this.i += d === undefined ? 1 : 2;
        continue;
      }
      if (c === '$') {
        const node = this.field();
        if (node) {
          flush();
          out.push(node);
          continue;
        }
        text += c;
        this.i++;
        continue;
      }
      if (c === '`' && this.o.code !== false && s.startsWith('`!js', this.i) && /\s/.test(s[this.i + 4] ?? '')) {
        const start = this.i + 4;
        const end = codeEnd(s, start);
        if (end < 0) {
          this.problems.push({ message: 'code `!js … has no closing backtick', line: this.line() });
          text += s.slice(this.i);
          this.i = s.length;
          continue;
        }
        flush();
        const source = s.slice(start, end).trim();
        out.push({ kind: 'code', source, line: this.line(), live: readsFields(source) });
        this.i = end + 1;
        continue;
      }
      if (inField) {
        if (c === '{') depth++;
        else if (c === '}') {
          if (depth === 0) break;
          depth--;
        }
      }
      text += c;
      this.i++;
    }
    flush();
    return out;
  }

  /** A field at `$`, or null (the `$` is text). Leaves `i` after it. */
  field(): BodyNode | null {
    const s = this.s;
    const at = this.i;
    const next = s[at + 1];
    if (isDigit(next)) {
      const m = /^\d+/.exec(s.slice(at + 1))!;
      this.i = at + 1 + m[0].length;
      return { kind: 'stop', n: Number(m[0]), children: null };
    }
    if (next !== '{') {
      const name = variableAt(s, at + 1);
      if (!name) return null;
      this.i = at + 1 + name.length;
      return { kind: 'variable', name, fallback: null, transform: null };
    }
    // `${`
    const digits = /^\d+/.exec(s.slice(at + 2));
    if (digits) {
      const n = Number(digits[0]);
      let k = at + 2 + digits[0].length;
      const c = s[k];
      if (c === '}') {
        this.i = k + 1;
        return { kind: 'stop', n, children: null };
      }
      if (c === ':') {
        this.i = k + 1;
        const children = this.seq(true);
        if (s[this.i] !== '}') {
          this.problems.push({ message: `field \${${n}: is not closed with }`, line: this.line(at) });
          return { kind: 'stop', n, children };
        }
        this.i++;
        return { kind: 'stop', n, children };
      }
      if (c === '|') {
        const end = s.indexOf('|}', k + 1);
        if (end < 0) {
          this.problems.push({ message: `choice \${${n}|… is not closed with |}`, line: this.line(at) });
          return null;
        }
        const options: string[] = [];
        let cur = '';
        for (let j = k + 1; j < end; j++) {
          const d = s[j]!;
          if (d === '\\' && (s[j + 1] === ',' || s[j + 1] === '|')) {
            cur += s[j + 1];
            j++;
          } else if (d === ',') {
            options.push(cur);
            cur = '';
          } else cur += d;
        }
        options.push(cur);
        this.i = end + 2;
        return { kind: 'choice', n, options };
      }
      if (c === '/') {
        const t = transformAt(s, k + 1);
        if (!t) {
          this.problems.push({ message: `transformation \${${n}/… should be \${${n}/regex/format/flags}`, line: this.line(at) });
          return null;
        }
        const bad = regexProblem(t.transform);
        if (bad) this.problems.push({ message: bad, line: this.line(at) });
        this.i = t.end;
        return { kind: 'transform', n, transform: t.transform };
      }
      k = at;
      return null;
    }
    const name = variableAt(s, at + 2);
    if (!name) return null;
    let k = at + 2 + name.length;
    const c = s[k];
    if (c === '}') {
      this.i = k + 1;
      return { kind: 'variable', name, fallback: null, transform: null };
    }
    if (c === ':') {
      this.i = k + 1;
      const fallback = this.seq(true);
      if (s[this.i] === '}') this.i++;
      else this.problems.push({ message: `variable \${${name}: is not closed with }`, line: this.line(at) });
      return { kind: 'variable', name, fallback, transform: null };
    }
    if (c === '/') {
      const t = transformAt(s, k + 1);
      if (!t) {
        this.problems.push({ message: `transformation \${${name}/… should be \${${name}/regex/format/flags}`, line: this.line(at) });
        return null;
      }
      const bad = regexProblem(t.transform);
      if (bad) this.problems.push({ message: bad, line: this.line(at) });
      this.i = t.end;
      return { kind: 'variable', name, fallback: null, transform: t.transform };
    }
    k = at;
    return null;
  }
}

function regexProblem(t: Transform): string | null {
  try {
    new RegExp(t.re, t.flags.replace(/[^gimsuy]/g, ''));
    return null;
  } catch (e) {
    return `regular expression /${t.re}/: ${(e as Error).message.replace(/^Invalid regular expression: /, '')}`;
  }
}

/** Parse a body. Problems do not stop it: what could not be read is kept as text. */
export function parseBody(body: string, o: ParseOptions = {}): { nodes: BodyNode[]; problems: BodyProblem[] } {
  const p = new Parser(body, o);
  const nodes: BodyNode[] = [];
  while (p.i < body.length) {
    nodes.push(...p.seq(false));
    if (p.i < body.length) {
      // an unmatched `}` at the top: text
      nodes.push({ kind: 'text', text: body[p.i]! });
      p.i++;
    }
  }
  return { nodes: mergeText(nodes), problems: p.problems };
}

function mergeText(nodes: BodyNode[]): BodyNode[] {
  const out: BodyNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.kind === 'text' && last?.kind === 'text') out[out.length - 1] = { kind: 'text', text: last.text + n.text };
    else out.push(n);
  }
  return out;
}

/** Every node, depth first (defaults' and fallbacks' children included). */
export function* walk(nodes: readonly BodyNode[]): Generator<BodyNode> {
  for (const n of nodes) {
    yield n;
    if (n.kind === 'stop' && n.children) yield* walk(n.children);
    if (n.kind === 'variable' && n.fallback) yield* walk(n.fallback);
  }
}

/** Does the body hold code (it then needs the script worker, and a project's needs trust)? */
export function hasCode(nodes: readonly BodyNode[]): boolean {
  for (const n of walk(nodes)) if (n.kind === 'code') return true;
  return false;
}
