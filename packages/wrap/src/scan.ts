// The scanner (docs/09-editor.md §3): from the lexemes, classify each line, find the
// protected regions and the nesting depth, and group lines into blocks that are re-broken
// as a unit. The region rules R1–R9 are written out at the top of oracle.ts; this file
// implements them independently of the oracle.

import { lex, sameLexState, INITIAL_LEX_STATE, type Lex, type LexRun, type LexState } from './lexer.ts';
import type { ItemIndent, WrapSettings } from './settings.ts';
import {
  VERBATIM_ENVS, VERBATIM_NAME_PATTERN, LAYOUT_ENVS, STATEMENT_COMMANDS, ALONE_COMMANDS, SHORTVERB_ON, SHORTVERB_OFF,
  ITEM_COMMANDS, TEXT_IN_MATH_COMMANDS, CAPTION_COMMANDS,
} from './tables.ts';

export type LineKind =
  | 'blank'
  | 'text'
  | 'item' // begins with \item or \bibitem
  | 'comment' // begins with %
  | 'structural' // never broken or joined, only re-indented
  | 'protected' // never changed (perhaps re-indented, see `reindent`)
  | 'frozen'; // never changed

export interface LineInfo {
  /** Offsets: line start, first non-blank character (= end for a blank line), end (the '\n' or text end). */
  start: number;
  content: number;
  end: number;
  kind: LineKind;
  /** Indentation level the line should have. */
  level: number;
  /** For protected and frozen lines: may the indentation be set? */
  reindent: boolean;
  /** Comment lines: the `%` run and the blanks after it, and whether the line takes part in filling. */
  commentKey?: string;
  prose?: boolean;
  /** A prose comment line that begins a new comment block (`Note: …`). */
  tag?: boolean;
  /** Block index, or -1. */
  block: number;
  /** Index of the first lexeme that starts on this line, and one past the last. */
  lexStart: number;
  lexEnd: number;
}

export interface Block {
  kind: 'text' | 'item' | 'comment';
  first: number;
  last: number;
  /**
   * A caption's block (docs/09 §3.2), a text block of its own: `end`, the offset just after the
   * caption's last argument, after which no line is broken (the block ends on that line);
   * `between`, the offsets of the blank runs between the command and its arguments, where none is.
   */
  caption?: { end: number; between: readonly number[] };
}

export interface Scan {
  text: string;
  accepted: boolean;
  reason?: string;
  lines: LineInfo[];
  blocks: Block[];
  lexemes: Lex[];
  isVerbatimEnv: (name: string) => boolean;
  isLayoutEnv: (name: string) => boolean;
}

export const OFF_RE = /^[ \t]*%+[ \t]*texforge:[ \t]*off[ \t]*$/i;
export const ON_RE = /^[ \t]*%+[ \t]*texforge:[ \t]*on[ \t]*$/i;
const TAG_RE = /^[\p{L}\p{N}_-]+:(?:\s|$)/u;
const PROSE_START_RE = /^[\p{L}\p{N}]/u;

// ---------------------------------------------------------------------------------------
// Which environments are protected

/**
 * The declarations that name environments: each rule is `\` + one of the keywords in
 * `key` + the rest of the pattern, and says whether the name it captures is verbatim-like
 * or a normal environment. Applied over the whole text in order, as global regular
 * expressions (so a match can swallow the start of another, as `[\s\S]{0,300}` does).
 */
const HARVEST_RULES: ReadonlyArray<{ key: string; rest: string; apply: (m: RegExpExecArray) => Array<['verbatim' | 'normal', string]> }> = [
  { key: 'lstnewenvironment', rest: String.raw`\s*\{([^}]+)\}`, apply: (m) => [['verbatim', m[1]!]] },
  { key: '(?:Define|Custom|Recustom)VerbatimEnvironment', rest: String.raw`\s*\{([^}]+)\}`, apply: (m) => [['verbatim', m[1]!]] },
  { key: 'newminted', rest: String.raw`\s*(?:\[([^\]]+)\])?\s*\{([^}]+)\}`, apply: (m) => [['verbatim', m[1] ?? m[2]! + 'code']] },
  { key: '(?:new|renew)tcblisting', rest: String.raw`\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}`, apply: (m) => [['verbatim', m[1]!]] },
  { key: '(?:New|Renew|Declare|Provide)TCBListing', rest: String.raw`\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}`, apply: (m) => [['verbatim', m[1]!]] },
  { key: '(?:exclude|include|special|process)comment', rest: String.raw`\s*\{([^}]+)\}`, apply: (m) => [['verbatim', m[1]!]] },
  {
    key: '(?:newtheorem|declaretheorem|newtcbtheorem|newmdtheoremenv|spnewtheorem|newtcolorbox|NewTColorBox|newmdenv|newframedtheorem)',
    rest: String.raw`\s*\*?\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}`,
    apply: (m) => [['normal', m[1]!]],
  },
  {
    key: '(?:re)?newenvironment', rest: String.raw`\s*\*?\s*\{([^}]+)\}([\s\S]{0,300})`,
    apply: (m) => [[/\\(?:verbatim|Verbatim|BVerbatim|lstlisting|comment|VerbatimEnvironment|obeylines|obeyspaces|@verbatim|minted|tcblisting|alltt)\b/.test(m[2]!) ? 'verbatim' : 'normal', m[1]!]],
  },
  { key: '(?:New|Renew|Declare|Provide)DocumentEnvironment', rest: String.raw`\s*\{([^}]+)\}`, apply: (m) => [['normal', m[1]!]] },
];

/** Where a harvest rule can match: `\` and one of the keywords. Never spans a line end. */
export const HARVEST_KEY_RE = new RegExp(String.raw`\\(?:` + HARVEST_RULES.map((r) => r.key).join('|') + ')', 'g');

export interface Harvest {
  verbatim: Set<string>;
  normal: Set<string>;
  /** The two sets as one string, to compare harvests. */
  key: string;
}

/**
 * The environments a text declares. With `at`, the sorted offsets of every match of
 * `HARVEST_KEY_RE` in the text, the rules are tried only there, which gives the same result
 * as running them over the whole text: a rule can match only at such an offset.
 */
export function harvestEnvironments(text: string, protect: readonly string[], at?: readonly number[]): Harvest {
  const verbatim = new Set<string>();
  const normal = new Set<string>();
  const add = (set: Set<string>, name: string): void => {
    const n = name.trim();
    if (n === '') return;
    set.add(n);
    set.add(n + '*');
  };
  for (const p of protect) add(verbatim, p);
  for (const rule of HARVEST_RULES) {
    const take = (m: RegExpExecArray): void => {
      for (const [kind, name] of rule.apply(m)) add(kind === 'verbatim' ? verbatim : normal, name);
    };
    if (at === undefined) {
      const re = new RegExp(String.raw`\\(?:` + rule.key + ')' + rule.rest, 'g');
      for (let m = re.exec(text); m !== null; m = re.exec(text)) take(m);
    } else {
      const re = new RegExp(String.raw`\\(?:` + rule.key + ')' + rule.rest, 'y');
      let last = 0;
      for (const p of at) {
        if (p < last) continue;
        re.lastIndex = p;
        const m = re.exec(text);
        if (m === null) continue;
        take(m);
        last = p + m[0].length;
      }
    }
  }
  const key = [...verbatim].sort().join('\u0001') + '\u0000' + [...normal].sort().join('\u0001');
  return { verbatim, normal, key };
}

/** The predicates for a harvest: built-in lists, declared names, the name heuristic. */
export function predicatesFor(h: Harvest): {
  isVerbatimEnv: (name: string) => boolean;
  isLayoutEnv: (name: string) => boolean;
} {
  const { verbatim, normal } = h;
  const isVerbatimEnv = (name: string): boolean => {
    if (verbatim.has(name) || VERBATIM_ENVS.has(name)) return true;
    if (name === 'document' || LAYOUT_ENVS.has(name) || normal.has(name)) return false;
    return VERBATIM_NAME_PATTERN.test(name);
  };
  const isLayoutEnv = (name: string): boolean => LAYOUT_ENVS.has(name) && !isVerbatimEnv(name);
  return { isVerbatimEnv, isLayoutEnv };
}

/**
 * The environment predicates for a text: the built-in lists, the project's `protect`
 * list, environments the file defines as verbatim, and names that look verbatim unless
 * the file defines them as something else (a theorem, a box, a plain environment).
 */
export function environmentPredicates(text: string, settings: Pick<WrapSettings, 'protect'>): {
  isVerbatimEnv: (name: string) => boolean;
  isLayoutEnv: (name: string) => boolean;
} {
  return predicatesFor(harvestEnvironments(text, settings.protect));
}

// ---------------------------------------------------------------------------------------
// Files the scanner refuses

const DANGEROUS_CATCODE_CHARS = new Set([' ', '\t', '\r', '\n', '%', '\\', '{', '}', '$', '^', '\0', '|']);
const DEFAULT_CATCODE: Record<string, number> = {
  '\\': 0, '{': 1, '}': 2, '$': 3, '&': 4, '\r': 5, '#': 6, '^': 7, '_': 8, '\0': 9, ' ': 10,
  '\t': 10, '~': 13, '%': 14,
};
const CATCODE_NAMES: Record<string, number> = {
  active: 13, other: 12, letter: 11, '@ne': 1, 'tw@': 2, 'thr@@': 3, 'z@': 0, 'sixt@@n': 16,
};

/** Why an assignment `\catcode…` starting at `at` cannot be modelled, or null if harmless. */
export function catcodeProblem(text: string, at: number): string | null {
  const m = /^\s*(?:`\\?(.)|(\d+))\s*=?\s*(?:(\d+)|\\(active|other|letter|@ne|tw@|thr@@|z@))/su.exec(text.slice(at, at + 60));
  if (!m) return 'unreadable \\catcode';
  const ch = m[1] ?? String.fromCodePoint(parseInt(m[2]!, 10));
  const value = m[3] !== undefined ? parseInt(m[3], 10) : CATCODE_NAMES[m[4]!]!;
  const def = DEFAULT_CATCODE[ch] ?? (/[a-zA-Z]/.test(ch) ? 11 : 12);
  if (value === def) return null;
  if (ch === '@' && (value === 11 || value === 12)) return null;
  if (DANGEROUS_CATCODE_CHARS.has(ch)) return `\\catcode of ${JSON.stringify(ch)}`;
  if (value === 0 || value === 5 || value === 9 || value === 10 || value === 14 || value === 15) {
    return `\\catcode ${value}`;
  }
  return null;
}

/**
 * What lexeme `k` says about whether the file can be read with default category codes: a
 * reason to refuse it, or one of the facts the plain-TeX test combines (a class, a
 * \begin{document}, a \bye), or nothing. A \catcode is judged by the 60 characters after it.
 */
export type LexemeVerdict = { refuse: string } | { fact: 'class' | 'document' | 'bye' } | null;

export function lexemeVerdict(text: string, lexemes: readonly Lex[], k: number): LexemeVerdict {
  const l = lexemes[k]!;
  if (l.k !== 'cw') {
    if (l.k === 'cs' && l.name === '@' && lexemes[k + 1]?.k === 'tx' && text.startsWith('makeother', lexemes[k + 1]!.s)) {
      return { refuse: 'changes category codes (\\@makeother)' };
    }
    return null;
  }
  switch (l.name) {
    case 'catcode': {
      const p = catcodeProblem(text, l.e);
      return p ? { refuse: `changes category codes (${p})` } : null;
    }
    case 'dospecials': case '@makeother': case 'obeycrs':
      return { refuse: `changes category codes (\\${l.name})` };
    default:
      if (l.bad && (SHORTVERB_ON.has(l.name!) || SHORTVERB_OFF.has(l.name!))) {
        return { refuse: `short verbatim declaration that cannot be read (\\${l.name})` };
      }
      return null;
    case 'starttext': case 'startcomponent': case 'startproduct': case 'startenvironment':
    case 'starttyping': case 'setuppapersize': case 'setupbodyfont': case 'usemodule':
      return { refuse: 'ConTeXt' };
    case 'documentclass': case 'documentstyle': return { fact: 'class' };
    case 'begin': return l.env === 'document' ? { fact: 'document' } : null;
    case 'bye': return { fact: 'bye' };
  }
}

function refusal(text: string, lexemes: readonly Lex[]): string | null {
  let hasClass = false;
  let hasDocument = false;
  let hasBye = false;
  for (let k = 0; k < lexemes.length; k++) {
    const v = lexemeVerdict(text, lexemes, k);
    if (v === null) continue;
    if ('refuse' in v) return v.refuse;
    if (v.fact === 'class') hasClass = true;
    else if (v.fact === 'document') hasDocument = true;
    else hasBye = true;
  }
  if (hasBye && !hasClass && !hasDocument) return 'plain TeX';
  return null;
}

/** Why the scanner refuses a text before lexing it (docs/09 §3.0), or null. */
export function textRefusal(text: string): string | null {
  if (text.includes('\r')) return 'carriage returns (convert line ends first)';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return 'control characters';
  return null;
}

// ---------------------------------------------------------------------------------------

interface Frame {
  name: string;
  item: boolean;
}

/**
 * The level of a line in the environments of `stack`. Nested items (the default): each frame that
 * has had an `\item` adds a level, except the top one for an `\item` line itself. Hanging items
 * (`itemIndent = "hanging"`, AUCTeX's layout): items add nothing, and an `\item` line is one level
 * out from its list's contents, at the list's own level.
 */
const levelOf = (stack: readonly Frame[], itemLine: boolean, items: ItemIndent): number => {
  let level = stack.length - 1;
  if (items === 'hanging') return itemLine ? Math.max(0, level - 1) : level;
  for (let k = 0; k < stack.length; k++) {
    if (stack[k]!.item && !(itemLine && k === stack.length - 1)) level++;
  }
  return level;
};

const NO_LINES: LineInfo[] = [];
const NO_CHANGES: LexRun['changes'] = [];

export function scan(text: string, settings: WrapSettings): Scan {
  const preds = environmentPredicates(text, settings);
  const result = (accepted: boolean, reason: string | undefined, lines: LineInfo[], blocks: Block[], lexemes: Lex[]): Scan => ({
    text, accepted, reason, lines, blocks, lexemes, ...preds,
  });
  const before = textRefusal(text);
  if (before) return result(false, before, NO_LINES, [], []);
  const lexemes = lex(text, preds);
  const why = refusal(text, lexemes);
  if (why) return result(false, why, NO_LINES, [], lexemes);
  const w = walkLines(text, preds, lexemes, NO_CHANGES, 0, text.length, null, false, settings.itemIndent);
  return result(true, undefined, w.lines, w.blocks, lexemes);
}

/**
 * The walk's state at the start of a *closed* blank line: one where no region is open (no
 * layout environment, display mathematics, verbatim, `\obeylines` group, `\ExplSyntaxOn`,
 * `% texforge: off`), so that mathematics has just been ended and nothing after the line
 * can reach back before it. From such a line the walk can be resumed, and the lines before
 * it do not depend on the text after it (see `index.ts`).
 */
export interface WalkState {
  readonly stack: ReadonlyArray<Readonly<Frame>>;
  readonly groups: ReadonlyArray<'brace' | 'semi' | 'env'>;
  readonly preambleMode: boolean;
  readonly sawClass: boolean;
  readonly inDocument: boolean;
}

/** The scanner's whole state at the start of a closed blank line, which begins at `pos`. */
export interface Snapshot {
  readonly pos: number;
  readonly walk: WalkState;
  readonly lex: LexState;
}

export function sameSnapshotState(a: Snapshot, b: Snapshot): boolean {
  const x = a.walk;
  const y = b.walk;
  if (x.preambleMode !== y.preambleMode || x.sawClass !== y.sawClass || x.inDocument !== y.inDocument) return false;
  if (x.stack.length !== y.stack.length || x.groups.length !== y.groups.length) return false;
  for (let i = 0; i < x.stack.length; i++) {
    if (x.stack[i]!.name !== y.stack[i]!.name || x.stack[i]!.item !== y.stack[i]!.item) return false;
  }
  for (let i = 0; i < x.groups.length; i++) if (x.groups[i] !== y.groups[i]) return false;
  return sameLexState(a.lex, b.lex);
}

export interface Walk {
  lines: LineInfo[];
  blocks: Block[];
  /** With `record`: every closed blank line the walk passed, in order. */
  snapshots: Snapshot[];
  /** The walk stopped at \end{document}. */
  stopped: boolean;
}

/**
 * The scanner's walk over the lines from `from` (0, or the start of a closed blank line
 * whose state is `init`) to the line ending at `coverEnd`, given the lexemes from `from`
 * and the lexer's state changes. With `from` 0, `init` null and `coverEnd` the end of the
 * text, this is the whole scan. `items` places `\item` lines (`WrapSettings.itemIndent`); it
 * changes only the lines' levels, never the state a snapshot keeps.
 */
export function walkLines(
  text: string, preds: Pick<Scan, 'isVerbatimEnv' | 'isLayoutEnv'>, lexemes: Lex[], lexChanges: LexRun['changes'],
  from: number, coverEnd: number, init: Snapshot | null, record: boolean, items: ItemIndent,
): Walk {
  // lines and their lexemes (a lexeme belongs to the line where it starts)
  const lines: LineInfo[] = [];
  for (let start = from; ; ) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    let content = start;
    while (content < end && (text.charCodeAt(content) === 32 || text.charCodeAt(content) === 9)) content++;
    lines.push({ start, content, end, kind: 'text', level: 0, reindent: false, block: -1, lexStart: 0, lexEnd: 0 });
    if (end >= coverEnd) break;
    start = end + 1;
  }
  for (let k = 0, x = 0; x < lines.length; x++) {
    const line = lines[x]!;
    line.lexStart = k;
    while (k < lexemes.length && lexemes[k]!.s <= line.end) k++;
    line.lexEnd = k;
  }
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid]!.start <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  /** The first lexeme of a line, if one starts at the line's first non-blank character. */
  const firstLex = (li: number): number => {
    const line = lines[li]!;
    for (let k = line.lexStart; k < line.lexEnd; k++) {
      const l = lexemes[k]!;
      if (l.k === 'ws') continue;
      return l.s === line.content && l.k !== 'nl' ? k : -1;
    }
    return -1;
  };

  // line-level protection, filled in by the walk
  const prot = new Uint8Array(lines.length); // 1 protected, 2 protected but re-indentable
  const protect = (a: number, b: number): void => {
    for (let x = a; x <= b; x++) if (prot[x] === 0 || prot[x] === 2) prot[x] = 1;
  };
  const allowReindent = (li: number, lexIndex: number): void => {
    if (firstLex(li) === lexIndex) prot[li] = 2;
  };
  const levels = new Int32Array(lines.length);
  let structuralEndLine = -1; // \end{document} line, treated as structural
  let docEndLine = lines.length; // lines after this are protected

  // the walk
  let stack: Frame[] = init ? init.walk.stack.map((f) => ({ name: f.name, item: f.item })) : [{ name: '', item: false }];
  let preambleMode = init?.walk.preambleMode ?? false;
  let sawClass = init?.walk.sawClass ?? false;
  let inDocument = init?.walk.inDocument ?? false;
  let math = 0; // 0 none, 1 $, 2 \(, 3 $$, 4 \[
  let layout: { name: string; depth: number; lex: number; line: number } | null = null;
  let display: { kind: '[' | '$'; lex: number; line: number } | null = null;
  // TeX's groups as the oracle keeps them: `}` and \endgroup pop whatever is on top, \end
  // pops down to its environment; a brace group opened right after a text command in
  // mathematics resumes the mathematics when it is the group popped (R7)
  const groups: Array<{ kind: 'brace' | 'semi' | 'env'; textMath: boolean; math: number }> =
    init ? init.walk.groups.map((kind) => ({ kind, textMath: false, math: 0 })) : [];
  const endMath = (): void => {
    math = 0;
    for (const g of groups) g.textMath = false;
  };
  // a group with \obeylines or \obeyspaces in force; `lines`: end of line is active (no \par)
  let obey = null as { groups: number; line: number; lines: boolean } | null;
  let explLine = -1;
  let offLine = -1;
  let lastCw = '';

  const closeRegion = (startLex: number, startLine: number, endLex: number, endLine: number, endReindent: boolean): void => {
    if (startLine === endLine) {
      for (let x = startLex; x <= endLex; x++) lexemes[x]!.glue = true;
      return;
    }
    // the first and last lines may be re-indented if the region's own command begins them
    // and no other region already holds them
    const startFree = prot[startLine] !== 1;
    const endFree = prot[endLine] !== 1;
    protect(startLine, endLine);
    if (startFree) allowReindent(startLine, startLex);
    if (endReindent && endFree) allowReindent(endLine, endLex);
  };
  const popGroups = (kind: 'brace' | 'semi' | 'env', atLine: number): void => {
    let g: (typeof groups)[number] | undefined;
    if (kind === 'env') {
      while (groups.length > 0) {
        g = groups.pop()!;
        if (g.kind === 'env') break;
      }
    } else g = groups.pop();
    if (g !== undefined && g.textMath) math = g.math;
    if (obey !== null && groups.length < obey.groups) {
      protect(obey.line, atLine);
      obey = null;
    }
  };

  let li = 0;
  let nextLineStart = lines.length > 1 ? lines[1]!.start : Infinity;
  levels[0] = 0;
  const lineStartHook = (x: number): void => {
    // level and region state at the start of line x
    const fl = firstLex(x);
    const l = fl >= 0 ? lexemes[fl]! : null;
    if (l && l.k === 'cw' && l.name === 'end' && l.env !== undefined && layout === null && display === null) {
      let j = stack.length - 1;
      while (j > 0 && stack[j]!.name !== l.env) j--;
      levels[x] = j > 0 ? levelOf(stack.slice(0, j), false, items) : levelOf(stack, false, items);
    } else if (l && l.k === 'cw' && ITEM_COMMANDS.has(l.name!) && layout === null && display === null) {
      levels[x] = levelOf(stack, true, items);
    } else levels[x] = levelOf(stack, false, items);
    // off / on markers
    const line = lines[x]!;
    if (l && l.k === 'cm') {
      const raw = text.slice(line.start, line.end);
      if (offLine < 0 && OFF_RE.test(raw)) offLine = x;
      else if (offLine >= 0 && ON_RE.test(raw)) {
        protect(offLine, x);
        offLine = -1;
      }
    }
    // a blank line ends mathematics (R8), unless \obeylines makes its end an active character
    if (line.content === line.end && layout === null && display === null && !(obey !== null && obey.lines)) {
      endMath();
    }
    if (record && line.content === line.end && layout === null && display === null && obey === null &&
        explLine < 0 && offLine < 0) {
      while (ci < lexChanges.length && lexChanges[ci]!.pos <= line.start) lexState = lexChanges[ci++]!.state;
      snapshots.push({
        pos: line.start,
        walk: { stack: stack.map((f) => ({ name: f.name, item: f.item })), groups: groups.map((g) => g.kind), preambleMode, sawClass, inDocument },
        lex: lexState,
      });
    }
  };
  const snapshots: Snapshot[] = [];
  let lexState = init?.lex ?? INITIAL_LEX_STATE;
  let ci = 0;
  lineStartHook(0);

  let stopped = false;
  for (let k = 0; k < lexemes.length && !stopped; k++) {
    const l = lexemes[k]!;
    while (l.s >= nextLineStart) {
      li++;
      nextLineStart = li + 1 < lines.length ? lines[li + 1]!.start : Infinity;
      lineStartHook(li);
    }
    const lexLine = li;
    switch (l.k) {
      case 'ws': case 'nl': case 'cm':
        break;
      case 'tx': case 'hat': case 'cbk': case 'obk':
        lastCw = '';
        break;
      case 'verb':
        lastCw = '';
        break;
      case 'raw': {
        // the contents of a verbatim-like environment: its \begin is the previous cw
        let b = k - 1;
        while (b >= 0 && !(lexemes[b]!.k === 'cw' && lexemes[b]!.name === 'begin')) b--;
        const bl = b >= 0 ? lineOf(lexemes[b]!.s) : lexLine;
        const endLine = lineOf(Math.max(l.s, l.e - 1));
        closeRegion(Math.max(b, 0), bl, k, endLine, false);
        // the walk resumes on the region's last line; the lines inside are not visited (as
        // TeX's reader does not visit them: no blank-line or marker handling there)
        while (li < endLine) {
          li++;
          levels[li] = levels[li - 1]!;
        }
        nextLineStart = li + 1 < lines.length ? lines[li + 1]!.start : Infinity;
        lastCw = '';
        break;
      }
      case 'ob': {
        const textMath = math !== 0 && !preambleMode && TEXT_IN_MATH_COMMANDS.has(lastCw);
        groups.push({ kind: 'brace', textMath, math });
        if (textMath) math = 0;
        lastCw = '';
        break;
      }
      case 'cb': {
        popGroups('brace', lexLine);
        lastCw = '';
        break;
      }
      case 'dol': {
        lastCw = '';
        if (preambleMode) break;
        const next = lexemes[k + 1];
        const doubled = next !== undefined && next.k === 'dol' && next.s === l.e;
        if (math === 0) {
          if (doubled) {
            math = 3;
            if (layout === null && display === null) display = { kind: '$', lex: k, line: lexLine };
            k++;
          } else math = 1;
        } else if (math === 1) math = 0;
        else if (math === 3 && doubled) {
          if (display !== null && display.kind === '$') {
            closeRegion(display.lex, display.line, k + 1, lexLine, true);
            display = null;
          }
          math = 0;
          k++;
        }
        break;
      }
      case 'cs': {
        lastCw = '';
        if (preambleMode) break;
        const sym = l.name;
        if (sym === '[' && layout === null && display === null && math === 0) {
          display = { kind: '[', lex: k, line: lexLine };
          math = 4;
        } else if (sym === ']' && display !== null && display.kind === '[') {
          closeRegion(display.lex, display.line, k, lexLine, true);
          display = null;
          math = 0;
        } else if (sym === '(' && math === 0) math = 2;
        else if (sym === ')' && math === 2) math = 0;
        break;
      }
      case 'cw': {
        const name = l.name!;
        lastCw = name;
        switch (name) {
          case 'documentclass': case 'documentstyle':
            if (!inDocument && !sawClass) { sawClass = true; preambleMode = true; }
            break;
          case 'obeylines': case 'obeycr': case 'obeyspaces': case 'obeywhitespace': {
            const lines = name !== 'obeyspaces';
            if (obey === null) obey = { groups: groups.length, line: lexLine, lines };
            else if (lines) obey.lines = true;
            break;
          }
          case 'restorecr': if (obey !== null) obey.lines = false; break;
          case 'begingroup': case 'bgroup': groups.push({ kind: 'semi', textMath: false, math }); break;
          case 'endgroup': case 'egroup': popGroups('semi', lexLine); break;
          case 'ExplSyntaxOn': if (explLine < 0) explLine = lexLine; break;
          case 'ExplSyntaxOff': if (explLine >= 0) { protect(explLine, lexLine); explLine = -1; } break;
          case 'item': case 'bibitem':
            // only an \item that begins a line indents what follows: one inside a line
            // (`\only<2>{\item …}`) stays inside it, the layout never moves it to a line start
            if (layout === null && display === null && lines[lexLine]!.content === l.s) {
              stack[stack.length - 1]!.item = true;
            }
            break;
          case 'begin': {
            const env = l.env;
            if (env === undefined) break;
            if (env === 'document' && !inDocument && layout === null && display === null) {
              inDocument = true;
              preambleMode = false;
              endMath();
              protect(0, lineOf(l.argEnd! - 1));
              stack = [{ name: '', item: false }];
              groups.push({ kind: 'env', textMath: false, math });
              break;
            }
            if (preds.isVerbatimEnv(env)) break; // the raw lexeme that follows makes the region
            if (layout !== null && layout.name === env) layout.depth++;
            else if (layout === null && display === null && !preambleMode && preds.isLayoutEnv(env)) {
              layout = { name: env, depth: 0, lex: k, line: lexLine };
            } else if (layout === null && display === null) {
              stack.push({ name: env, item: false });
            }
            groups.push({ kind: 'env', textMath: false, math });
            break;
          }
          case 'end': {
            const env = l.env;
            if (env === undefined) break;
            if (env === 'document' && inDocument && layout === null && display === null) {
              if (firstLex(lexLine) === k) structuralEndLine = lexLine;
              else protect(lexLine, lexLine);
              docEndLine = lexLine;
              stopped = true;
              break;
            }
            if (layout !== null && layout.name === env) {
              if (layout.depth === 0) {
                closeRegion(layout.lex, layout.line, k, lineOf(l.e - 1), true);
                layout = null;
              } else layout.depth--;
            } else if (layout === null && display === null) {
              let j = stack.length - 1;
              while (j > 0 && stack[j]!.name !== env) j--;
              if (j > 0) stack = stack.slice(0, j);
            }
            popGroups('env', lineOf(l.e - 1));
            break;
          }
        }
        break;
      }
    }
  }
  // regions still open at the end
  const last = Math.min(docEndLine, lines.length - 1);
  if (offLine >= 0) protect(offLine, lines.length - 1);
  if (layout !== null) protect(layout.line, last);
  if (display !== null) protect(display.line, last);
  const openObey = obey as { line: number } | null;
  if (openObey !== null) protect(openObey.line, last);
  if (explLine >= 0) protect(explLine, last);
  if (docEndLine < lines.length) protect(docEndLine + 1, lines.length - 1);
  // a file with a class but no \begin{document} is all preamble
  if (sawClass && !inDocument) protect(0, lines.length - 1);

  /**
   * The last line of the caption block that line `x`, whose first lexeme `fl` is a caption
   * command, begins, with the caption's arguments; or null if the line is not one (docs/09 §3.2):
   * its arguments do not close, a line before they do is not one a text block could hold (blank,
   * protected, frozen, a comment, an item, structural), or the lines' braces do not balance.
   */
  const captionBlock = (x: number, fl: number): { last: number; caption: NonNullable<Block['caption']> } | null => {
    const args = captionArguments(text, lexemes, fl);
    if (args === null) return null;
    const last = lineOf(lexemes[args.last]!.s);
    for (let y = x + 1; y <= last; y++) {
      const ln = lines[y]!;
      if (prot[y] !== 0 || y === structuralEndLine || ln.content === ln.end || text.slice(ln.start, ln.end).includes('^^')) return null;
      const g = firstLex(y);
      if (g < 0) return null;
      const h = lexemes[g]!;
      if (h.k === 'cm') return null;
      if (h.k === 'cw' && (ITEM_COMMANDS.has(h.name!) || STATEMENT_COMMANDS.has(h.name!) ||
          (ALONE_COMMANDS.has(h.name!) && aloneOnLine(text, lexemes, g, ln)))) return null;
      if (h.k === 'cs' && (h.name === '[' || h.name === ']')) return null;
      if (h.k === 'dol' && lexemes[g + 1]?.k === 'dol' && lexemes[g + 1]!.s === h.e) return null;
    }
    let depth = 0;
    for (let k = lines[x]!.lexStart; k < lines[last]!.lexEnd; k++) {
      const l = lexemes[k]!;
      if (l.glue) continue;
      if (l.k === 'ob') depth++;
      else if (l.k === 'cb' && --depth < 0) return null;
    }
    if (depth !== 0) return null;
    return { last, caption: { end: lexemes[args.last]!.e, between: args.between } };
  };
  /** Caption blocks by their first line, and the last line of each. */
  const captions = new Map<number, NonNullable<Block['caption']>>();
  const captionLast = new Set<number>();

  // kinds
  let continuation = 0; // brace depth carried by a structural line into the next ones
  for (let x = 0; x < lines.length; x++) {
    const line = lines[x]!;
    line.level = levels[x]!;
    const lineText = text.slice(line.start, line.end);
    if (prot[x] !== 0) {
      line.kind = 'protected';
      line.reindent = prot[x] === 2;
      continuation = 0;
      continue;
    }
    if (line.content === line.end) {
      line.kind = 'blank';
      continuation = 0;
      continue;
    }
    if (x === structuralEndLine) {
      line.kind = 'structural';
      continue;
    }
    if (continuation > 0 || lineText.includes('^^')) {
      line.kind = 'frozen';
      if (continuation > 0) continuation += netBraces(lexemes, line);
      continue;
    }
    const fl = firstLex(x);
    if (fl < 0) {
      line.kind = 'frozen';
      continue;
    }
    const f = lexemes[fl]!;
    if (f.k === 'cm') {
      line.kind = 'comment';
      // (`s`: a line may hold U+2028 or U+2029, which `.` would not match)
      const m = /^[ \t]*(%+[ \t]*)(.*)$/s.exec(lineText)!;
      line.commentKey = m[1]!;
      const body = m[2]!.replace(/[ \t]+$/, '');
      line.prose = body !== '' && PROSE_START_RE.test(body) && !/^texforge:/i.test(body);
      line.tag = line.prose && TAG_RE.test(body);
      continue;
    }
    if (f.k === 'cw') {
      const name = f.name!;
      if (ITEM_COMMANDS.has(name)) { line.kind = 'item'; continue; }
      const cap = CAPTION_COMMANDS.has(name) ? captionBlock(x, fl) : null;
      if (cap !== null) {
        // a caption: a text block of its own, from this line to the one its arguments end on
        captions.set(x, cap.caption);
        captionLast.add(cap.last);
        for (let y = x; y <= cap.last; y++) {
          lines[y]!.kind = 'text';
          lines[y]!.level = levels[y]!;
        }
        x = cap.last;
        continue;
      }
      if (STATEMENT_COMMANDS.has(name) || (ALONE_COMMANDS.has(name) && aloneOnLine(text, lexemes, fl, line))) {
        line.kind = 'structural';
        const net = netBraces(lexemes, line);
        if (net > 0) continuation = net;
        continue;
      }
    }
    if (f.k === 'cs' && (f.name === '[' || f.name === ']')) { line.kind = 'structural'; continue; }
    if (f.k === 'dol' && lexemes[fl + 1]?.k === 'dol' && lexemes[fl + 1]!.s === f.e) { line.kind = 'structural'; continue; }
    line.kind = 'text';
  }

  // blocks
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (let x = 0; x < lines.length; x++) {
    const line = lines[x]!;
    const prev = x > 0 ? lines[x - 1]! : null;
    const caption = captions.get(x);
    if (line.kind === 'text' && caption === undefined && cur !== null && (cur.kind === 'text' || cur.kind === 'item') &&
        cur.last === x - 1 && !captionLast.has(x - 1)) {
      cur.last = x;
    } else if (line.kind === 'text' || line.kind === 'item') {
      cur = caption === undefined ? { kind: line.kind, first: x, last: x } : { kind: 'text', first: x, last: x, caption };
      blocks.push(cur);
    } else if (line.kind === 'comment' && line.prose) {
      if (cur !== null && cur.kind === 'comment' && cur.last === x - 1 && !line.tag &&
          prev !== null && prev.commentKey === line.commentKey && prev.level === line.level) {
        cur.last = x;
      } else {
        cur = { kind: 'comment', first: x, last: x };
        blocks.push(cur);
      }
    } else {
      cur = null;
      continue;
    }
    line.block = blocks.length - 1;
  }
  return { lines, blocks, snapshots, stopped };
}

/**
 * The arguments of the caption command at lexeme `k` (docs/09 §3.2): a `*`, then `[…]` and `{…}`
 * groups, with only blanks between them on the command's line; a group may run over lines, and a
 * bracket group ends at the first `]` outside braces, as LaTeX reads an optional argument. Null
 * unless a `{…}` is read and every group read closes. `last` is the lexeme that closes the last
 * group; `between`, the offsets of the blank runs before the groups.
 */
export function captionArguments(text: string, lexemes: readonly Lex[], k: number): { last: number; between: number[] } | null {
  let last = -1;
  let braced = false;
  let star = false;
  const between: number[] = [];
  const blanks: number[] = [];
  for (let j = k + 1; j < lexemes.length; j++) {
    const l = lexemes[j]!;
    if (l.k === 'ws') { blanks.push(l.s); continue; }
    if (l.k === 'tx' && last < 0 && !star && text.slice(l.s, l.e) === '*') {
      star = true;
      between.push(...blanks);
      blanks.length = 0;
      continue;
    }
    if (l.k !== 'ob' && l.k !== 'obk') break;
    // a group: to its closing lexeme
    let depth = 0;
    let i = j;
    for (; i < lexemes.length; i++) {
      const x = lexemes[i]!;
      if (x.glue) continue;
      if (x.k === 'nl' && blankFrom(text, x.e)) return null; // a caption's group never runs over a blank line
      if (x.k === 'ob') depth++;
      else if (x.k === 'cb') {
        depth--;
        if (l.k === 'ob' && depth === 0) break;
        if (depth < 0) return null;
      } else if (x.k === 'cbk' && l.k === 'obk' && depth === 0) break;
    }
    if (i >= lexemes.length) return null;
    between.push(...blanks);
    blanks.length = 0;
    if (l.k === 'ob') braced = true;
    last = i;
    j = i;
  }
  return braced ? { last, between } : null;
}

/** Whether the line starting at `pos` is blank (or `pos` is the end of the text). */
function blankFrom(text: string, pos: number): boolean {
  let p = pos;
  while (p < text.length && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
  return p >= text.length || text.charCodeAt(p) === 10;
}

function netBraces(lexemes: readonly Lex[], line: LineInfo): number {
  let n = 0;
  for (let k = line.lexStart; k < line.lexEnd; k++) {
    const l = lexemes[k]!;
    if (l.k === 'ob') n++;
    else if (l.k === 'cb') n--;
  }
  return n;
}

/** Is the command at lexeme `k` followed only by its arguments (and perhaps a comment) on its line? */
function aloneOnLine(text: string, lexemes: readonly Lex[], k: number, line: LineInfo): boolean {
  let j = k + 1;
  const end = line.lexEnd;
  while (j < end) {
    const l = lexemes[j]!;
    if (l.k === 'ws') { j++; continue; }
    if (l.k === 'nl' || l.k === 'cm') return true;
    const t = text.slice(l.s, l.e);
    if (l.k === 'tx' && (t === '*' || /^<[^>]*>\*?$/.test(t))) { j++; continue; }
    if (l.k === 'ob' || l.k === 'obk') {
      const open = l.k;
      const close = open === 'ob' ? 'cb' : 'cbk';
      let depth = 0;
      for (; j < end; j++) {
        const x = lexemes[j]!;
        if (x.k === open) depth++;
        else if (x.k === close) { depth--; if (depth === 0) break; }
        else if (x.k === 'nl') return false;
      }
      if (j >= end) return false;
      j++;
      continue;
    }
    return false;
  }
  return true;
}
