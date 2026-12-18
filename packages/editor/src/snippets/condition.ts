/**
 * A snippet's `context` (docs/18 §3.4): a condition of the document at the cursor, parsed here
 * and tested against facts the editor computes (snippets/tex-context.ts). Pure.
 *
 *   math | inline | display | text | comment | verbatim | preamble | body | begin | start
 *   env NAME … | env* NAME … | arg NAME …
 *   not C | C and C | C or C | ( C )
 *   js: EXPRESSION                     code (the script worker; a project's needs trust)
 *
 * UltiSnips' habits are read too: `math()`, `not math()`, `env('itemize')`, quotes around it all.
 */

export type Condition =
  | { k: 'fact'; name: FactName }
  | { k: 'env'; names: string[]; anyDepth: boolean }
  | { k: 'arg'; names: string[] }
  | { k: 'not'; c: Condition }
  | { k: 'and'; a: Condition; b: Condition }
  | { k: 'or'; a: Condition; b: Condition }
  | { k: 'js'; source: string };

export type FactName = 'math' | 'inline' | 'display' | 'text' | 'comment' | 'verbatim' | 'preamble' | 'body' | 'begin' | 'start';

const FACTS = new Set<string>(['math', 'inline', 'display', 'text', 'comment', 'verbatim', 'preamble', 'body', 'begin', 'start']);
/** UltiSnips helper names commonly defined in LaTeX setups, and what they mean here. */
const ALIASES: Record<string, string> = { in_mathzone: 'math', mathzone: 'math', in_math: 'math', in_comment: 'comment', in_text: 'text', in_env: 'env' };

/** What a condition is tested against: computed lazily, once per test. */
export interface ContextFacts {
  /** Mathematics at the cursor: inline, display, or none. */
  math: 'inline' | 'display' | null;
  comment: boolean;
  verbatim: boolean;
  /** Before `\begin{document}` (of a document; a file without one is all body). */
  preamble: boolean;
  /** Environments open at the cursor, innermost first. */
  envs: readonly string[];
  /** Inside the braces of `\begin{…}`. */
  begin: boolean;
  /** The command whose braced argument holds the cursor (`ref` in `\ref{|}`), or null. */
  arg: string | null;
  /** Only spaces before the trigger on its line. */
  start: boolean;
}

export class ConditionError extends Error {}

function tokenize(src: string): string[] {
  const out: string[] = [];
  const re = /\s*(?:(\()|(\))|(,)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(!)|([^\s(),'"!]+))/y;
  let m: RegExpExecArray | null;
  re.lastIndex = 0;
  while (re.lastIndex < src.length && (m = re.exec(src)) !== null) out.push(m[0].trim());
  if (re.lastIndex < src.trimEnd().length) throw new ConditionError(`cannot read “${src.slice(re.lastIndex).trim()}”`);
  return out;
}

const unquote = (t: string): string => (/^['"]/.test(t) ? t.slice(1, -1).replace(/\\(.)/g, '$1') : t);

/** Parse a `context` line's condition. Throws ConditionError with a message for people. */
export function parseCondition(input: string): Condition {
  let src = input.trim();
  // UltiSnips writes the whole condition as a string: `context "math()"`
  if (/^"[^"]*"$/.test(src) || /^'[^']*'$/.test(src)) src = src.slice(1, -1).trim();
  const js = /^js\s*:\s*([\s\S]*)$/.exec(src);
  if (js) {
    if (!js[1]!.trim()) throw new ConditionError('js: needs an expression');
    return { k: 'js', source: js[1]!.trim() };
  }
  if (!src) throw new ConditionError('the condition is empty');
  const toks = tokenize(src);
  let i = 0;
  const peek = (): string | undefined => toks[i];
  const isWord = (t: string | undefined): boolean => t !== undefined && !['(', ')', ',', '!'].includes(t) && !/^['"]/.test(t);

  const orExpr = (): Condition => {
    let a = andExpr();
    while (peek() === 'or' || peek() === '||') {
      i++;
      a = { k: 'or', a, b: andExpr() };
    }
    return a;
  };
  const andExpr = (): Condition => {
    let a = notExpr();
    while (peek() === 'and' || peek() === '&&') {
      i++;
      a = { k: 'and', a, b: notExpr() };
    }
    return a;
  };
  const notExpr = (): Condition => {
    if (peek() === 'not' || peek() === '!') {
      i++;
      return { k: 'not', c: notExpr() };
    }
    return atom();
  };
  const args = (): string[] => {
    const names: string[] = [];
    if (peek() === '(') {
      i++;
      while (peek() !== undefined && peek() !== ')') {
        const t = toks[i++]!;
        if (t !== ',') names.push(unquote(t));
      }
      if (peek() !== ')') throw new ConditionError('a “(” is not closed');
      i++;
      return names;
    }
    while (peek() !== undefined && (isWord(peek()) || /^['"]/.test(peek()!)) && !['and', 'or', 'not', '&&', '||'].includes(peek()!)) names.push(unquote(toks[i++]!));
    return names;
  };
  const atom = (): Condition => {
    const t = peek();
    if (t === undefined) throw new ConditionError('the condition ends too soon');
    if (t === '(') {
      i++;
      const c = orExpr();
      if (peek() !== ')') throw new ConditionError('a “(” is not closed');
      i++;
      return c;
    }
    if (!isWord(t)) throw new ConditionError(`unexpected “${t}”`);
    i++;
    const name = ALIASES[t] ?? t;
    if (name === 'env' || name === 'env*') {
      const names = args();
      if (names.length === 0) throw new ConditionError(`${name} needs the name of an environment`);
      return { k: 'env', names, anyDepth: name === 'env*' };
    }
    if (name === 'arg') {
      const names = args();
      if (names.length === 0) throw new ConditionError('arg needs the name of a command');
      return { k: 'arg', names: names.map((n) => n.replace(/^\\/, '')) };
    }
    if (FACTS.has(name)) {
      // `math()` as UltiSnips files write it
      if (peek() === '(' && toks[i + 1] === ')') i += 2;
      return { k: 'fact', name: name as FactName };
    }
    throw new ConditionError(`“${t}” is not a context TeXforge knows (math, inline, display, text, comment, verbatim, preamble, body, begin, start, env, arg, or js: …)`);
  };

  const c = orExpr();
  if (i < toks.length) throw new ConditionError(`unexpected “${toks[i]}”`);
  return c;
}

/** Does the condition use code? */
export function conditionHasCode(c: Condition): boolean {
  switch (c.k) {
    case 'js':
      return true;
    case 'not':
      return conditionHasCode(c.c);
    case 'and':
    case 'or':
      return conditionHasCode(c.a) || conditionHasCode(c.b);
    default:
      return false;
  }
}

/**
 * Test a declarative condition. `js` parts are not evaluated here: they count as true, and the
 * caller asks the script worker (a snippet with code goes there anyway).
 */
export function testCondition(c: Condition, facts: () => ContextFacts): boolean {
  switch (c.k) {
    case 'js':
      return true;
    case 'not':
      return !testCondition(c.c, facts);
    case 'and':
      return testCondition(c.a, facts) && testCondition(c.b, facts);
    case 'or':
      return testCondition(c.a, facts) || testCondition(c.b, facts);
    case 'env': {
      const envs = facts().envs;
      return c.anyDepth ? envs.some((e) => c.names.includes(e)) : envs.length > 0 && c.names.includes(envs[0]!);
    }
    case 'arg': {
      const a = facts().arg;
      return a !== null && c.names.includes(a);
    }
    case 'fact': {
      const f = facts();
      switch (c.name) {
        case 'math':
          return f.math !== null;
        case 'inline':
          return f.math === 'inline';
        case 'display':
          return f.math === 'display';
        case 'text':
          return f.math === null && !f.comment && !f.verbatim;
        case 'comment':
          return f.comment;
        case 'verbatim':
          return f.verbatim;
        case 'preamble':
          return f.preamble;
        case 'body':
          return !f.preamble;
        case 'begin':
          return f.begin;
        case 'start':
          return f.start;
      }
    }
  }
  return false;
}
