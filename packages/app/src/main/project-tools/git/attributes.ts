/**
 * Just enough of gitattributes(5) for the change marks: whether the working-tree file is the
 * repository's bytes (perhaps with other line endings), or something git converts on checkout.
 *
 * - `filter` set to anything (Git LFS, git-crypt, …), `ident`, `working-tree-encoding`: the file
 *   on disk is not the blob, and only the filter's program could say how. Nothing is shown.
 * - `-diff`, `binary`: git itself shows no line changes. Nothing is shown.
 * - `text`, `eol`, `crlf`, `core.autocrlf`: line endings only. Both sides are compared with '\n'
 *   line ends, so these never show as changes.
 *
 * Attribute files read: `.gitattributes` in the work tree from its top down to the file's
 * folder, then `info/attributes` in the git folder (highest priority), as git does. The user's
 * global attributes file is not read (it lives outside the project and the repository).
 */

import { tooLarge } from './objects.ts';

export type AttrValue = true | false | string;

export interface AttrRule {
  /** The folder of the attributes file, relative to the work tree ('' for the top). */
  base: string;
  match: (relToBase: string, basename: string, budget: GlobBudget) => boolean;
  attrs: Array<[string, AttrValue | null]>;
}

const BUILTIN_MACROS: Record<string, Array<[string, AttrValue | null]>> = {
  binary: [
    ['diff', false],
    ['merge', false],
    ['text', false],
  ],
};

/** The most rules taken from all the attributes files that apply to one file (a few dozen in life). */
export const MAX_ATTRIBUTE_RULES = 4096;
/** Longer patterns are skipped (real ones are a few dozen characters). */
const MAX_PATTERN = 1024;
/** Attributes a macro may set, and a rule with its macros expanded (a handful in life). */
const MAX_MACRO_ATTRS = 64;
const MAX_RULE_ATTRS = 256;

/**
 * Steps the glob matcher may take for one file over all its rules: far more than real patterns
 * need (a few per character), and a few milliseconds at most. Past it the file is `too large`.
 */
export class GlobBudget {
  left: number;
  constructor(steps = 4_000_000) {
    this.left = steps;
  }
  step(n = 1): void {
    this.left -= n;
    if (this.left < 0) throw tooLarge('attribute patterns take too long to match');
  }
}

type Tok = { k: 'star' } | { k: 'one' } | { k: 'lit'; c: string } | { k: 'set'; negate: boolean; test: (c: string) => boolean };

const POSIX: Record<string, RegExp> = {
  alnum: /[A-Za-z0-9]/,
  alpha: /[A-Za-z]/,
  blank: /[ \t]/,
  cntrl: /[\x00-\x1f\x7f]/,
  digit: /[0-9]/,
  graph: /[\x21-\x7e]/,
  lower: /[a-z]/,
  print: /[\x20-\x7e]/,
  punct: /[!-\/:-@[-`{-~]/,
  space: /\s/,
  upper: /[A-Z]/,
  xdigit: /[0-9A-Fa-f]/,
};

/** One '/'-free part of a glob as tokens: `*`, `?`, `[...]`, literal characters (`\x` escapes). */
function tokens(seg: string): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]!;
    if (c === '*') {
      if (out.at(-1)?.k !== 'star') out.push({ k: 'star' }); // `**` inside a part is `*`
    } else if (c === '?') out.push({ k: 'one' });
    else if (c === '\\' && i + 1 < seg.length) out.push({ k: 'lit', c: seg[++i]! });
    else if (c === '[') {
      let j = i + 1;
      const negate = seg[j] === '!' || seg[j] === '^';
      if (negate) j++;
      const items: Array<(ch: string) => boolean> = [];
      let first = true;
      let closed = false;
      for (; j < seg.length; j++) {
        let ch = seg[j]!;
        if (ch === ']' && !first) {
          closed = true;
          break;
        }
        first = false;
        if (ch === '[' && seg[j + 1] === ':') {
          const end = seg.indexOf(':]', j + 2);
          const re = end > 0 ? POSIX[seg.slice(j + 2, end)] : undefined;
          if (re) {
            items.push((x) => re.test(x));
            j = end + 1;
            continue;
          }
        }
        if (ch === '\\' && j + 1 < seg.length) ch = seg[++j]!;
        if (seg[j + 1] === '-' && j + 2 < seg.length && seg[j + 2] !== ']') {
          let hi = seg[j + 2]!;
          j += 2;
          if (hi === '\\' && j + 1 < seg.length) hi = seg[++j]!;
          const lo = ch;
          items.push((x) => x >= lo && x <= hi);
        } else {
          const one = ch;
          items.push((x) => x === one);
        }
      }
      if (!closed) out.push({ k: 'lit', c: '[' });
      else {
        out.push({ k: 'set', negate, test: (x) => items.some((f) => f(x)) });
        i = j;
      }
    } else out.push({ k: 'lit', c });
  }
  return out;
}

const tokMatches = (t: Tok, c: string): boolean => (t.k === 'one' ? true : t.k === 'lit' ? t.c === c : t.k === 'set' ? t.test(c) !== t.negate : false);

/**
 * The classic glob match with one backtracking point (the last star): a later star can do what
 * an earlier one could, so going back further is never needed. At most |pattern| × |text| steps,
 * and no regular expression to backtrack without end on `*a*a*a*a*b`.
 */
function matchPart(p: Tok[], s: string, budget: GlobBudget): boolean {
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < s.length) {
    budget.step();
    const t = p[i];
    if (t && t.k === 'star') {
      star = i++;
      mark = j;
    } else if (t && tokMatches(t, s[j]!)) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++mark;
    } else return false;
  }
  while (p[i]?.k === 'star') i++;
  return i === p.length;
}

/** A part of a path pattern: tokens, `**` (any number of folders), or one folder of any name. */
type Part = { k: 'parts' } | { k: 'one' } | { k: 'name'; toks: Tok[] };

/**
 * A gitattributes / gitignore glob over a '/'-separated path, matched without a regular
 * expression: by its '/'-separated parts (a `*` never crosses a '/'), where a whole part `**`
 * matches any number of folders (`**\/x`, `a/**\/b`) and a trailing `/**` everything inside;
 * then each part as above. The same last-star rule at both levels.
 */
export function compileGlob(glob: string): { test(path: string, budget?: GlobBudget): boolean } {
  const segs = glob.split('/');
  const parts: Part[] = [];
  segs.forEach((seg, k) => {
    if (seg === '**') {
      // trailing `/**` (or a lone `**`): at least one more part
      if (k === segs.length - 1) parts.push({ k: 'one' });
      if (parts.at(-1)?.k !== 'parts') parts.push({ k: 'parts' });
    } else parts.push({ k: 'name', toks: tokens(seg) });
  });
  return {
    test(path: string, budget = new GlobBudget()): boolean {
      const names = path.split('/');
      let i = 0;
      let j = 0;
      let star = -1;
      let mark = 0;
      while (j < names.length) {
        budget.step();
        const p = parts[i];
        if (p && p.k === 'parts') {
          star = i++;
          mark = j;
        } else if (p && (p.k === 'one' || matchPart(p.toks, names[j]!, budget))) {
          i++;
          j++;
        } else if (star >= 0) {
          i = star + 1;
          j = ++mark;
        } else return false;
      }
      while (parts[i]?.k === 'parts') i++;
      return i === parts.length;
    },
  };
}

function parseValue(token: string): [string, AttrValue | null] {
  if (token.startsWith('-')) return [token.slice(1), false];
  if (token.startsWith('!')) return [token.slice(1), null];
  const eq = token.indexOf('=');
  if (eq > 0) return [token.slice(0, eq), token.slice(eq + 1)];
  return [token, true];
}

/**
 * Parse one attributes file. `base` is its folder relative to the work tree; `macros` collects
 * `[attr]` definitions (allowed only in the top-level file and `info/attributes`).
 */
export function parseAttributes(text: string, base: string, macros: Record<string, Array<[string, AttrValue | null]>>, allowMacros: boolean): AttrRule[] {
  const rules: AttrRule[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;
    let pattern: string;
    let rest: string;
    if (line.startsWith('"')) {
      const close = line.indexOf('"', 1);
      if (close === -1) continue;
      pattern = line.slice(1, close).replace(/\\(.)/g, '$1');
      rest = line.slice(close + 1);
    } else {
      const m = /^(\S+)\s*(.*)$/.exec(line)!;
      pattern = m[1]!;
      rest = m[2]!;
    }
    if (pattern.length > MAX_PATTERN) continue;
    const tokens = rest.split(/\s+/).filter(Boolean);
    if (pattern.startsWith('[attr]')) {
      if (allowMacros) macros[pattern.slice(6)] = tokens.slice(0, MAX_MACRO_ATTRS).map(parseValue);
      continue;
    }
    if (pattern.startsWith('!')) continue; // negative patterns are forbidden in attributes
    if (pattern.endsWith('/')) continue; // folder patterns do not apply to the files in them
    const attrs: Array<[string, AttrValue | null]> = [];
    for (const t of tokens) {
      const [name, value] = parseValue(t);
      attrs.push([name, value]);
      const macro = Object.hasOwn(macros, name) ? macros[name] : Object.hasOwn(BUILTIN_MACROS, name) ? BUILTIN_MACROS[name] : undefined;
      if (macro && value === true) attrs.push(...macro);
      if (attrs.length > MAX_RULE_ATTRS) break;
    }
    let match: AttrRule['match'];
    if (!pattern.includes('/')) {
      const g = compileGlob(pattern);
      match = (_rel, basename, budget) => g.test(basename, budget);
    } else {
      const g = compileGlob(pattern.replace(/^\//, ''));
      match = (rel, _basename, budget) => g.test(rel, budget);
    }
    rules.push({ base, match, attrs });
  }
  return rules;
}

/** The attributes of `path` (relative to the work tree) under `rules`, in priority order. */
export function attributesOf(path: string, rules: readonly AttrRule[], budget: GlobBudget = new GlobBudget()): Map<string, AttrValue> {
  const out = new Map<string, AttrValue>();
  const basename = path.slice(path.lastIndexOf('/') + 1);
  for (const r of rules) {
    if (r.base !== '' && !path.startsWith(r.base + '/')) continue;
    const rel = r.base === '' ? path : path.slice(r.base.length + 1);
    if (!r.match(rel, basename, budget)) continue;
    for (const [name, value] of r.attrs) {
      if (value === null) out.delete(name);
      else out.set(name, value);
    }
  }
  return out;
}

/** Why the working-tree file cannot be compared with its blob, or null if it can. */
export function conversionOf(attrs: Map<string, AttrValue>): 'filtered' | 'binary' | null {
  const filter = attrs.get('filter');
  if (filter !== undefined && filter !== false) return 'filtered';
  if (attrs.get('ident') === true) return 'filtered';
  const wte = attrs.get('working-tree-encoding');
  if (typeof wte === 'string' && wte !== '') return 'filtered';
  if (attrs.get('diff') === false) return 'binary';
  return null;
}
