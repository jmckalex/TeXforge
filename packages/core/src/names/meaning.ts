/**
 * What TeX's `\meaning` says of a name, read for people and for completion (names/job.ts): how it
 * is defined, its arguments in xparse's letters, and the inner macro that does the work where
 * LaTeX's definitions hide it behind another (a robust command, an optional argument, a document
 * command of ltcmd). Pure functions over the strings the probe writes; nothing here runs TeX.
 *
 * The shapes LaTeX gives its definitions (latex.ltx, TeX Live 2025):
 *
 *   \newcommand\vect[1]{…}               \vect     macro:#1->…
 *   \newcommand\pair[2][x]{…}            \pair     macro:->\@protected@testopt \pair \\pair {x}
 *                                        \\pair    macro:[#1]#2->…
 *   \DeclareRobustCommand\robby[2][a]{…} \robby    macro:->\protect \robby  (the name `robby `)
 *                                        \robby    macro:->\@protected@testopt \robby  \\robby  {a}
 *   \NewDocumentCommand\xcmd{O{z}mm}{…}  \xcmd     \protected macro:->\__cmd_start:nNNnnn {O{z} m m}\xcmd  \xcmd code …
 *   \NewDocumentCommand\plainx{mm}{…}    \plainx   \protected macro:->\__cmd_start_optimized: \plainx code
 *                                        \plainx code  \protected\long macro:#1#2->…
 *   \NewDocumentEnvironment{xenv}{O{q}m} \xenv     \protected macro:->\__cmd_start_env:nnnnn {O{q} m}{xenv}…
 */

/** One argument, as xparse writes it: `m`, `o`, `O{default}`, `s`, `t+`, `r()`, `d<>`, `v`, `e{^_}`, `b`. */
export interface Arg {
  type: 'm' | 'r' | 'R' | 'v' | 'b' | 'o' | 'O' | 'd' | 'D' | 's' | 't' | 'e' | 'E';
  /** Delimiters of `r`, `R`, `d`, `D` (and `o`, `O`: brackets); the token of `t`; the tokens of `e`. */
  open?: string;
  close?: string;
  default?: string;
}

/** How a name is defined (the kinds completion and hover tell apart). */
export type DefinitionKind = 'macro' | 'robust' | 'document' | 'primitive' | 'register' | 'char' | 'font' | 'other';

export interface ParsedMeaning {
  /** `macro` for every macro (prefixes aside), else what the meaning says it is. */
  kind: 'macro' | 'primitive' | 'register' | 'char' | 'font' | 'other';
  /** `\long`, `\protected`, `\outer` (macros). */
  prefixes: string[];
  /** The parameter text (`#1#2`, `[#1]#2`) and the replacement text, for a macro. */
  params: string;
  body: string;
}

const REGISTER = /^\\(count|dimen|skip|muskip|toks|box|attribute)\d+$/;

/** Read a meaning: `\long macro:#1->…`, `\hbox`, `\count23`, `\char"41`, `select font cmr10`, `the letter a`. */
export function parseMeaning(text: string): ParsedMeaning {
  const m = /^((?:\\(?:long|protected|outer))*) ?macro:/.exec(text);
  if (m) {
    const rest = text.slice(m[0].length);
    const arrow = rest.indexOf('->');
    const params = arrow < 0 ? rest : rest.slice(0, arrow);
    const body = arrow < 0 ? '' : rest.slice(arrow + 2);
    return { kind: 'macro', prefixes: m[1]!.split('\\').filter(Boolean).map((p) => '\\' + p), params, body };
  }
  if (REGISTER.test(text)) return { kind: 'register', prefixes: [], params: '', body: text };
  if (/^\\(?:U?math)?char"/.test(text)) return { kind: 'char', prefixes: [], params: '', body: text };
  if (text.startsWith('select font ')) return { kind: 'font', prefixes: [], params: '', body: text };
  if (/^\\[^\s]+$/.test(text)) return { kind: 'primitive', prefixes: [], params: '', body: text };
  return { kind: 'other', prefixes: [], params: '', body: text };
}

/** A braced group at `i` of `s` (at `{`): its contents and the index after it; null if unbalanced. */
function group(s: string, i: number): { inner: string; end: number } | null {
  if (s[i] !== '{') return null;
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { inner: s.slice(i + 1, k), end: k + 1 };
  }
  return null;
}

/**
 * The arguments of a parameter text, when it is a plain one: `#1#2` is `m m`, and `[#1]#2` (the
 * inner macro of an optional argument) is `o m`. Null for a delimited one (`#1.#2\par`).
 */
export function paramArgs(params: string): Arg[] | null {
  let p = params;
  const out: Arg[] = [];
  if (p.startsWith('[#1]')) {
    out.push({ type: 'o', open: '[', close: ']' });
    p = p.slice(4);
  }
  if (!/^(#[1-9])*$/.test(p)) return null;
  for (let i = 0; i < p.length; i += 2) out.push({ type: 'm' });
  return out;
}

/** The token at `i` of an argument specification: a control sequence (`\TrimSpaces `) or one character. */
function specToken(s: string, i: number): { tok: string; end: number } | null {
  if (i >= s.length) return null;
  if (s[i] === '\\') {
    let k = i + 1;
    if (/[A-Za-z@_:]/.test(s[k] ?? '')) while (k < s.length && /[A-Za-z@_:]/.test(s[k]!)) k++;
    else k++;
    const tok = s.slice(i, k);
    while (s[k] === ' ') k++;
    return { tok, end: k };
  }
  if (s[i] === '{') {
    const g = group(s, i);
    return g ? { tok: g.inner, end: g.end } : null;
  }
  return { tok: s[i]!, end: i + 1 };
}

/** Parse an ltcmd argument specification (`O{z} m m`, `s o >{\TrimSpaces } m`, `r() D<>{x}`). Null if it does not parse. */
export function parseSpec(spec: string): Arg[] | null {
  const out: Arg[] = [];
  let i = 0;
  const s = spec;
  const skip = (): void => {
    while (s[i] === ' ') i++;
  };
  for (skip(); i < s.length; skip()) {
    const c = s[i]!;
    i++;
    if (c === '+' || c === '!') continue;
    if (c === '>' || c === '=') {
      // a processor, applied to the next argument
      skip();
      const t = specToken(s, i);
      if (!t) return null;
      i = t.end;
      continue;
    }
    switch (c) {
      case 'm':
      case 'v':
      case 'b':
      case 'o':
      case 's':
        out.push(c === 'o' ? { type: 'o', open: '[', close: ']' } : { type: c });
        break;
      case 'O': {
        skip();
        const g = group(s, i);
        if (!g) return null;
        i = g.end;
        out.push({ type: 'O', open: '[', close: ']', default: g.inner });
        break;
      }
      case 't': {
        skip();
        const t = specToken(s, i);
        if (!t) return null;
        i = t.end;
        out.push({ type: 't', open: t.tok });
        break;
      }
      case 'r':
      case 'R':
      case 'd':
      case 'D': {
        skip();
        const a = specToken(s, i);
        if (!a) return null;
        i = a.end;
        skip();
        const b = specToken(s, i);
        if (!b) return null;
        i = b.end;
        const arg: Arg = { type: c, open: a.tok, close: b.tok };
        if (c === 'R' || c === 'D') {
          skip();
          const g = group(s, i);
          if (!g) return null;
          i = g.end;
          arg.default = g.inner;
        }
        out.push(arg);
        break;
      }
      case 'e':
      case 'E': {
        skip();
        const g = group(s, i);
        if (!g) return null;
        i = g.end;
        const arg: Arg = { type: c, open: g.inner };
        if (c === 'E') {
          skip();
          const d = group(s, i);
          if (!d) return null;
          i = d.end;
          arg.default = d.inner;
        }
        out.push(arg);
        break;
      }
      default:
        return null;
    }
  }
  return out;
}

/** An argument list in xparse's letters, as the protocol carries it: `O{x} m`, `s o m`, `r() m`. */
export function specOf(args: readonly Arg[]): string {
  return args
    .map((a) => {
      switch (a.type) {
        case 'O':
        case 'R':
        case 'D':
        case 'E':
          return a.type + (a.type === 'O' ? '' : (a.open ?? '') + (a.type === 'E' ? '' : a.close ?? '')) + `{${a.default ?? ''}}`;
        case 'r':
        case 'd':
          return a.type + (a.open ?? '') + (a.close ?? '');
        case 't':
          return 't' + (a.open ?? '');
        case 'e':
          return `e{${a.open ?? ''}}`;
        default:
          return a.type;
      }
    })
    .join(' ');
}

/** The names a definition leads to, for the next round of the probe (the macro doing the work). */
export function innerName(name: string, meaning: string): string | null {
  const p = parseMeaning(meaning);
  if (p.kind !== 'macro' || p.params !== '') return null;
  const b = p.body;
  // \protect \X␣␣ : the robust command's inner macro is `X␣`
  if (b === `\\protect \\${name}  `) return `${name} `;
  // \@protected@testopt \X \\X {default}   (and the older \@testopt \\X {default})
  let m = /^\\@protected@testopt \\(.+?) \\\\(.+?) \{/.exec(b);
  if (m && m[1] === name) return '\\' + name;
  m = /^\\@testopt \\\\(.+?) \{/.exec(b);
  if (m && m[1] === name) return '\\' + name;
  // ltcmd: the code is `X code`
  if (b.startsWith('\\__cmd_start_optimized: ')) return `${name} code`;
  if (/^\\__cmd_start(?:_expandable)?:nNN/.test(b)) return `${name} code`;
  if (b.startsWith('\\__cmd_start_env:nnnnn ')) return `environment ${name} code`;
  return null;
}

/** The default of an optional argument made with `\newcommand` (`\@protected@testopt \X \\X {x}`), or null. */
function optionalDefault(body: string): string | null {
  const m = /^\\@protected@testopt \\.+? \\\\.+? (?=\{)/.exec(body) ?? /^\\@testopt \\\\.+? (?=\{)/.exec(body);
  if (!m) return null;
  return group(body, m[0].length)?.inner ?? null;
}

export interface Shape {
  how: DefinitionKind;
  /** The arguments, when known. */
  args: Arg[] | null;
  /** ltcmd's argument specification, as written in the definition. */
  spec?: string;
  /** The macro doing the work: the name and its meaning. */
  inner?: { name: string; meaning: string };
}

/**
 * How `name` is defined and what arguments it takes, from its meaning and (through `lookup`) those
 * of the inner macros the probe asked about. A robust command with an optional argument is two
 * steps: `X` → `X␣` → `\X␣`.
 */
export function shapeOf(name: string, meaning: string, lookup: (name: string) => string | undefined): Shape {
  const p = parseMeaning(meaning);
  if (p.kind !== 'macro') return { how: p.kind === 'register' || p.kind === 'char' || p.kind === 'font' || p.kind === 'primitive' ? p.kind : 'other', args: null };
  const b = p.body;
  // ltcmd's document commands and environments: the specification is in the definition
  const doc = /^\\__cmd_start(?:_expandable:nNNNNn|:nNNnnn|_env:nnnnn) (?=\{)/.exec(b);
  if (doc && p.params === '') {
    const g = group(b, doc[0].length);
    const spec = g?.inner.trim() ?? '';
    const codeName = doc[0].startsWith('\\__cmd_start_env') ? `environment ${name} code` : `${name} code`;
    const code = lookup(codeName);
    return { how: 'document', args: g ? parseSpec(spec) : null, spec, ...(code !== undefined ? { inner: { name: codeName, meaning: code } } : {}) };
  }
  if (b.startsWith('\\__cmd_start_optimized: ') && p.params === '') {
    const code = lookup(`${name} code`);
    // no parameters: the command reads what it takes itself (`\\newtcolorbox`), unknown
    const params = code !== undefined ? parseMeaning(code).params : '';
    const args = params !== '' ? paramArgs(params) : null;
    return { how: 'document', args, ...(args ? { spec: specOf(args) } : {}), ...(code !== undefined ? { inner: { name: `${name} code`, meaning: code } } : {}) };
  }
  if (p.params === '' && b === `\\protect \\${name}  `) {
    const innerMeaning = lookup(`${name} `);
    if (innerMeaning === undefined) return { how: 'robust', args: null };
    const s = shapeOf(`${name} `, innerMeaning, lookup);
    return { how: 'robust', args: s.args, inner: s.inner ?? { name: `${name} `, meaning: innerMeaning } };
  }
  const dflt = p.params === '' ? optionalDefault(b) : null;
  if (dflt !== null) {
    const innerMeaning = lookup('\\' + name);
    const inner = innerMeaning !== undefined ? paramArgs(parseMeaning(innerMeaning).params) : null;
    const args = inner && inner[0]?.type === 'o' ? [{ type: 'O' as const, open: '[', close: ']', default: dflt }, ...inner.slice(1)] : null;
    return { how: 'macro', args, ...(innerMeaning !== undefined ? { inner: { name: '\\' + name, meaning: innerMeaning } } : {}) };
  }
  // A macro without parameters may still read arguments (through the macros it calls): unknown.
  return { how: 'macro', args: p.params === '' ? null : paramArgs(p.params) };
}

/** A meaning shortened for reading: at most `max` characters, cut at a space where one is near. */
export function trimmed(text: string, max = 600): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf(' ', max);
  return text.slice(0, cut > max - 80 ? cut : max).trimEnd() + ' …';
}
