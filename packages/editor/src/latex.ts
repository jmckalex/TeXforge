/**
 * LaTeX language support (docs/09 §7): a stream tokeniser (CodeMirror's `StreamLanguage`), not
 * yet a Lezer grammar, for highlighting; bracket matching on its tokens; environment
 * matching; folding of environments, sections and comment blocks.
 *
 * Where the tokeniser decides that a region is verbatim (its contents are not TeX), it uses
 * the wrap engine's own names (`@texforge/wrap` `tables`: the verbatim environments, the name
 * pattern, inline verbatim commands) and the engine's harvest of environments a file declares
 * (`harvestEnvironments`, applied line by line), so that the editor and the wrapper agree on
 * what is protected. The scanner remains the authority for wrapping; the tokeniser only
 * colours.
 */

import {
  bracketMatching, ensureSyntaxTree, foldGutter, foldKeymap, foldService, HighlightStyle, LanguageSupport, ParseContext, StreamLanguage, StringStream,
  syntaxHighlighting, syntaxTree, type StreamParser,
} from '@codemirror/language';
import { Tree, type NodeProp } from '@lezer/common';
import { EditorSelection, Facet, RangeSetBuilder, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { Tag, tags as t } from '@lezer/highlight';
import { harvestEnvironments, HARVEST_KEY_RE, predicatesFor, tables } from '@texforge/wrap';
import { syn } from './theme-colors.ts';

// ---------------------------------------------------------------- the tokeniser

/** Highlighting only: display mathematics environments (the wrapper's list is LAYOUT_ENVS, which mixes them with tables). */
const MATH_ENV = /^(?:equation|align|alignat|flalign|gather|multline|eqnarray|displaymath|math|dmath|dgroup|IEEEeqnarray|empheq|CD|mathpar|split|aligned|gathered|cases|[pbBvV]?matrix|smallmatrix)\*?$/;
const KEYWORDS = new Set([
  'begin', 'end', 'documentclass', 'usepackage', 'RequirePackage', 'newcommand', 'renewcommand', 'providecommand',
  'newenvironment', 'renewenvironment', 'def', 'gdef', 'edef', 'xdef', 'let', 'input', 'include', 'item', 'bibitem',
  'label', 'ref', 'cite', 'maketitle', 'title', 'author', 'date', 'caption',
]);

interface TexState {
  /** The line being read, from 1 (for `dollarFields`, which name a field by its line). */
  line: number;
  /** Mathematics in force: '' none, '$', '$$', '\\(', '\\[', or 'env:name'. */
  math: string;
  /** Inside a verbatim environment: the text that ends it. */
  verb: string | null;
  /** After \begin or \end: 1 expecting '{', 2 the name, 3 expecting '}'. */
  envArg: 0 | 1 | 2 | 3;
  envKind: 'begin' | 'end';
  envName: string;
  /** Brace depth inside a sectioning title (0: not in one); a sectioning command was just read. */
  heading: number;
  pendingHeading: boolean;
  /** Inline verbatim: the delimiter that closes it (on this line), and whether its command is still being read. */
  inlineVerb: string | null;
  inlineSetup: number;
  /** Environments the file declares, by the wrap engine's harvest. */
  verbatimNames: readonly string[];
  normalNames: readonly string[];
}

function isVerbatimEnv(state: TexState, name: string): boolean {
  if (state.verbatimNames.length === 0 && state.normalNames.length === 0) {
    if (tables.VERBATIM_ENVS.has(name)) return true;
    if (name === 'document' || tables.LAYOUT_ENVS.has(name)) return false;
    return tables.VERBATIM_NAME_PATTERN.test(name);
  }
  return predicatesFor({ verbatim: new Set(state.verbatimNames), normal: new Set(state.normalNames), key: '' }).isVerbatimEnv(name);
}

/**
 * Empty inline formulas being written, each by the position between its two `$`: its line (number
 * and text) and its column. While one is live the two dollars are read as an empty inline formula
 * about to be filled, not as `$$`, which opens display mathematics. They come from a live empty
 * field between two `$` (insert.ts; the shipped `mk` leaves `$|$` with its field between them)
 * and from a `$|$` the pairing has just typed (pairs.ts `typedDollars`). The tokeniser sees only a line, so the editor
 * state comes from CodeMirror's parse (`ParseContext`) or from `texStateAt`; the line's text
 * guards against a count that is off (a parse started afresh at the viewport).
 */
export interface DollarField {
  line: number;
  text: string;
  column: number;
}

const NO_FIELDS: readonly DollarField[] = [];

export const dollarFields = Facet.define<readonly DollarField[], readonly DollarField[]>({
  combine: (values) => (values.length === 0 ? NO_FIELDS : values.length === 1 ? values[0]! : values.flat()),
});

/** The state `texStateAt` reads, while it tokenises (outside CodeMirror's parse). */
let statedBy: EditorState | null = null;

/**
 * `texStateAt` is reading the line that holds its position: a line of spaces there is not a blank
 * line, since it is being typed on (the empty field of `dm`, between `\[` and `\]`), and what is
 * typed next makes it one that is not blank.
 */
let typingLine = false;

/** Is the position between the `$` just read and the next a live empty field? */
function dollarField(stream: StringStream, state: TexState): boolean {
  const editor = statedBy ?? ParseContext.get()?.state;
  if (!editor) return false;
  const fields = editor.facet(dollarFields);
  return fields.length > 0 && fields.some((f) => f.line === state.line && f.column === stream.pos && f.text === stream.string);
}

/**
 * A blank line (or one of spaces only, which TeX reads the same) ends a paragraph: `$`, `$$`,
 * `\(` and `\[` mathematics end there, since TeX allows no `\par` in them (it inserts the
 * missing `$` and goes on), so a stray dollar colours one paragraph at most; so does a heading's
 * title. The wrap engine also ends inline mathematics there; it keeps a display protected.
 */
function endParagraph(state: TexState): void {
  if (state.math === '$' || state.math === '$$' || state.math === '\\(' || state.math === '\\[') state.math = '';
  state.heading = 0;
  state.pendingHeading = false;
}

const HARVEST_COMMAND = new RegExp('^' + HARVEST_KEY_RE.source + '$');

/** After a command that declares environments: add what the rest of the line declares. */
function harvestLine(stream: StringStream, state: TexState): void {
  if (!HARVEST_COMMAND.test(stream.current())) return;
  const h = harvestEnvironments(stream.string.slice(stream.start), []);
  const v = [...new Set([...state.verbatimNames, ...h.verbatim])];
  const n = [...new Set([...state.normalNames, ...h.normal])];
  if (v.length !== state.verbatimNames.length) state.verbatimNames = v;
  if (n.length !== state.normalNames.length) state.normalNames = n;
}

/** Read the start of an inline verbatim argument; returns its closing delimiter, or null. */
function inlineVerbatim(stream: StringStream, name: string): string | null {
  const iv = tables.INLINE_VERBATIM.get(name)!;
  if (iv.star) stream.eat('*');
  if (name !== 'verb') stream.eatWhile(/[ \t]/);
  if (iv.opt && stream.peek() === '[') stream.match(/^\[[^\]]*\]\s*/);
  for (let k = 0; k < iv.pre; k++) if (!stream.match(/^\{[^{}]*\}\s*/)) return null;
  const c = stream.peek();
  if (c === undefined) return null;
  if (c === '{' && iv.arg !== 'delim') {
    stream.next();
    return '}';
  }
  stream.next();
  return c;
}

export const texParser: StreamParser<TexState> = {
  name: 'latex',
  startState: () => ({
    line: 0, math: '', verb: null, envArg: 0, envKind: 'begin', envName: '', heading: 0, pendingHeading: false,
    inlineVerb: null, inlineSetup: 0, verbatimNames: [], normalNames: [],
  }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (stream.sol()) {
      state.line++; // once a line: every call reads at least one character
      state.inlineVerb = null; // inline verbatim ends with its line (as the scanner reads it)
      state.envArg = state.envArg === 1 ? 1 : 0;
      if (state.verb === null && !typingLine && /^[ \t]+$/.test(stream.string)) {
        endParagraph(state);
        stream.skipToEnd();
        return null;
      }
    }
    if (state.verb !== null) {
      const at = stream.string.indexOf(state.verb, stream.pos);
      if (at !== stream.pos) {
        if (at < 0) stream.skipToEnd();
        else stream.pos = at;
        return 'verbatim';
      }
      state.verb = null;
    }
    if (state.inlineVerb !== null) {
      const at = stream.string.indexOf(state.inlineVerb, stream.pos);
      if (at < 0) stream.skipToEnd();
      else stream.pos = at + state.inlineVerb.length;
      state.inlineVerb = null;
      return 'verbatim';
    }
    if (state.envArg === 1) {
      if (stream.eatSpace()) return null;
      if (stream.eat('{')) {
        state.envArg = 2;
        state.envName = '';
        return 'brace';
      }
      state.envArg = 0;
    }
    if (state.envArg === 2) {
      if (stream.match(/^[^{}\\%]+/)) {
        state.envName = stream.current();
        state.envArg = 3;
        return 'envName';
      }
      state.envArg = 3;
    }
    if (state.envArg === 3) {
      state.envArg = 0;
      if (stream.eat('}')) {
        const name = state.envName.trim();
        if (state.envKind === 'begin') {
          if (isVerbatimEnv(state, name)) state.verb = '\\end{' + name + '}';
          else if (state.math === '' && MATH_ENV.test(name)) state.math = 'env:' + name;
        } else if (state.math === 'env:' + name) state.math = '';
        return 'brace';
      }
    }
    const ch = stream.next()!;
    if (ch === '%') {
      stream.skipToEnd();
      return 'comment';
    }
    if (ch === '\\') {
      if (stream.eatWhile(/[a-zA-Z@]/)) {
        const name = stream.current().slice(1);
        if (name === 'begin' || name === 'end') {
          state.envArg = 1;
          state.envKind = name;
          return 'keyword';
        }
        if (tables.SECTIONING.has(name)) {
          state.pendingHeading = true;
          stream.eat('*');
          return 'keyword';
        }
        if (tables.INLINE_VERBATIM.has(name)) {
          const close = inlineVerbatim(stream, name);
          if (close !== null) state.inlineVerb = close;
          return 'command';
        }
        harvestLine(stream, state);
        if (state.math !== '') return 'mathCommand';
        return KEYWORDS.has(name) ? 'keyword' : 'command';
      }
      const c = stream.next();
      if (c === undefined) return 'escape';
      if (c === '(' && state.math === '') { state.math = '\\('; return 'mathDelim'; }
      if (c === ')' && state.math === '\\(') { state.math = ''; return 'mathDelim'; }
      if (c === '[' && state.math === '') { state.math = '\\['; return 'mathDelim'; }
      if (c === ']' && state.math === '\\[') { state.math = ''; return 'mathDelim'; }
      return state.math !== '' ? 'mathCommand' : 'escape';
    }
    if (ch === '$') {
      if (stream.peek() === '$' && !dollarField(stream, state)) {
        stream.next();
        if (state.math === '$$') state.math = '';
        else if (state.math === '') state.math = '$$';
        return 'mathDelim';
      }
      if (state.math === '$') state.math = '';
      else if (state.math === '') state.math = '$';
      return 'mathDelim';
    }
    if (ch === '{') {
      if (state.pendingHeading) {
        state.pendingHeading = false;
        state.heading = 1;
      } else if (state.heading > 0) state.heading++;
      return 'brace';
    }
    if (ch === '}') {
      if (state.heading > 0) state.heading--;
      return 'brace';
    }
    if (ch === '[' || ch === ']') return 'squareBracket';
    state.pendingHeading = state.pendingHeading && /\s/.test(ch);
    if ('&~^_#'.includes(ch)) return state.math !== '' ? 'mathOp' : 'special';
    stream.eatWhile(/[^\\%${}[\]&~^_#]/);
    if (state.math !== '') return 'math';
    return state.heading > 0 ? 'heading' : null;
  },
  blankLine(state) {
    state.line++;
    endParagraph(state);
  },
  languageData: {
    commentTokens: { line: '%' },
    closeBrackets: { brackets: ['{', '[', '$'] },
  },
  tokenTable: {},
};

export const texTags = {
  math: Tag.define(t.string),
  mathDelim: Tag.define(t.processingInstruction),
  mathCommand: Tag.define(t.macroName),
  verbatim: Tag.define(t.monospace),
  envName: Tag.define(t.className),
};

texParser.tokenTable = {
  comment: t.lineComment,
  command: t.macroName,
  keyword: t.keyword,
  envName: texTags.envName,
  brace: t.brace,
  squareBracket: t.squareBracket,
  math: texTags.math,
  mathDelim: texTags.mathDelim,
  mathCommand: texTags.mathCommand,
  mathOp: texTags.math,
  verbatim: texTags.verbatim,
  heading: t.heading,
  escape: t.escape,
  special: t.operator,
};

export const latexLanguage = StreamLanguage.define(texParser);

// ---------------------------------------------------------------- the state at a position

/** What the tokeniser knows at a position: its state there, and the token that holds it. */
export interface TexPosition {
  /** Mathematics in force: '' none, '$', '$$', '\\(', '\\[', or 'env:name'. */
  math: string;
  /** Inside verbatim text or code (an environment, or inline verbatim). */
  verbatim: boolean;
  /** The token holding the position (the one just before it): 'comment', 'math', … or null. */
  token: string | null;
}

/**
 * The tokeniser's state at `pos`, as it coloured the text: from the state CodeMirror keeps at
 * the end of the parsed chunk before `pos` (StreamLanguage's `stateAfter`; at most a few lines
 * are tokenised again), else from 20,000 characters back. Used by snippets' contexts (docs/18
 * §3.4), so that a snippet sees mathematics where the editor colours it. One difference: the
 * position's own line is never a blank line for being of spaces only (an empty line already was
 * not), so the indented empty line of `\[ … \]` being typed on is mathematics, as it is once a
 * character is typed there. The colours keep TeX's rule, for that line too.
 */
export function texStateAt(state: EditorState, pos: number): TexPosition {
  const tree = ensureSyntaxTree(state, pos, 30) ?? syntaxTree(state);
  const lang = latexLanguage as unknown as { stateAfter?: NodeProp<TexState> };
  let start: { state: TexState; pos: number } | null = null;
  // a state kept at the end of an earlier line: the position's own line is tokenised (for its token)
  if (lang.stateAfter) start = stateBefore(tree, lang.stateAfter, 0, state.doc.lineAt(pos).from);
  let st: TexState;
  let from: number;
  if (start) {
    st = texParser.copyState!(start.state);
    from = start.pos + 1;
  } else {
    st = texParser.startState!(2);
    from = pos > 20000 ? state.doc.lineAt(pos - 20000).from : 0;
    st.line = state.doc.lineAt(from).number - 1;
  }
  let token: string | null = null;
  const tabSize = state.tabSize;
  // the tokeniser reads the fields of this state, not of a parse's
  const outer = statedBy;
  const outerTyping = typingLine;
  statedBy = state;
  try {
    while (from <= pos) {
      const line = state.doc.lineAt(from);
      const end = Math.min(pos, line.to);
      // the token holding `pos` is the last one read on its line (none at the line's start)
      token = null;
      if (line.length === 0) {
        if (line.to < pos) texParser.blankLine!(st, 2);
      } else {
        typingLine = line.to >= pos;
        const stream = new StringStream(line.text, tabSize, 2);
        while (stream.pos < end - line.from) {
          stream.start = stream.pos;
          const before = stream.pos;
          token = texParser.token(stream, st);
          if (stream.pos === before) stream.pos++;
        }
      }
      if (line.to >= pos) break;
      from = line.to + 1;
    }
  } finally {
    statedBy = outer;
    typingLine = outerTyping;
  }
  return { math: st.math, verbatim: st.verb !== null || st.inlineVerb !== null || token === 'verbatim', token };
}

function stateBefore(tree: Tree, prop: NodeProp<TexState>, off: number, before: number): { state: TexState; pos: number } | null {
  const own = off + tree.length <= before ? tree.prop(prop) : undefined;
  if (own) return { state: own, pos: off + tree.length };
  for (let i = tree.children.length - 1; i >= 0; i--) {
    const child = tree.children[i]!;
    const at = off + tree.positions[i]!;
    if (child instanceof Tree && at < before) {
      const found = stateBefore(child, prop, at, before);
      if (found) return found;
    }
  }
  return null;
}

export const texHighlightStyle = HighlightStyle.define([
  { tag: t.lineComment, ...syn('comment', '#6a737d', { style: 'italic' }) },
  { tag: t.keyword, ...syn('keyword', '#7b30d0', { weight: '600' }) },
  { tag: t.macroName, ...syn('command', '#1f5fbf') },
  { tag: texTags.envName, ...syn('env', '#0b7a75') },
  { tag: texTags.math, ...syn('math', '#9a4d00') },
  { tag: texTags.mathDelim, ...syn('math-delim', '#9a4d00', { weight: '600' }) },
  { tag: texTags.mathCommand, ...syn('math-command', '#b35c00') },
  { tag: texTags.verbatim, ...syn('verbatim', '#4b5563'), backgroundColor: 'var(--ed-verbatim-background, rgba(127,127,127,0.07))' },
  { tag: t.heading, ...syn('heading', undefined, { weight: '600' }) },
  { tag: t.escape, ...syn('escape', '#a8329f') },
  { tag: t.operator, ...syn('operator', '#a8329f') },
  { tag: [t.brace, t.squareBracket], ...syn('punctuation', '#57606a') },
], { themeType: 'light' });

export const texHighlightStyleDark = HighlightStyle.define([
  { tag: t.lineComment, ...syn('comment', '#8b949e', { style: 'italic' }) },
  { tag: t.keyword, ...syn('keyword', '#c49bff', { weight: '600' }) },
  { tag: t.macroName, ...syn('command', '#79b8ff') },
  { tag: texTags.envName, ...syn('env', '#56d4bc') },
  { tag: texTags.math, ...syn('math', '#ffab70') },
  { tag: texTags.mathDelim, ...syn('math-delim', '#ffab70', { weight: '600' }) },
  { tag: texTags.mathCommand, ...syn('math-command', '#ffc58f') },
  { tag: texTags.verbatim, ...syn('verbatim', '#c9d1d9'), backgroundColor: 'var(--ed-verbatim-background, rgba(127,127,127,0.12))' },
  { tag: t.heading, ...syn('heading', undefined, { weight: '600' }) },
  { tag: t.escape, ...syn('escape', '#f692ce') },
  { tag: t.operator, ...syn('operator', '#f692ce') },
  { tag: [t.brace, t.squareBracket], ...syn('punctuation', '#8b949e') },
], { themeType: 'dark' });

// ---------------------------------------------------------------- environments

export interface EnvTag {
  kind: 'begin' | 'end';
  name: string;
  /** The whole `\begin{name}`, and the name inside the braces. */
  from: number;
  to: number;
  nameFrom: number;
  nameTo: number;
}

const ENV_RE = /\\(begin|end)[ \t]*\{([^{}\\%]*)\}/g;

/** The text of a line with a comment removed (an unescaped `%` to the end). */
function uncommented(text: string): string {
  const m = /(^|[^\\])((?:\\\\)*)%/.exec(text);
  return m === null ? text : text.slice(0, m.index + m[1]!.length + m[2]!.length);
}

function tagsOnLine(state: EditorState, lineNo: number): EnvTag[] {
  const line = state.doc.line(lineNo);
  const text = uncommented(line.text);
  const out: EnvTag[] = [];
  ENV_RE.lastIndex = 0;
  for (let m = ENV_RE.exec(text); m !== null; m = ENV_RE.exec(text)) {
    const nameFrom = line.from + m.index + m[0].indexOf('{') + 1;
    out.push({ kind: m[1] as 'begin' | 'end', name: m[2]!, from: line.from + m.index, to: line.from + m.index + m[0].length, nameFrom, nameTo: nameFrom + m[2]!.length });
  }
  return out;
}

/** The `\begin{…}` or `\end{…}` holding `pos` (the command or its name), if any. */
export function envTagAt(state: EditorState, pos: number): EnvTag | null {
  for (const tg of tagsOnLine(state, state.doc.lineAt(pos).number)) if (pos >= tg.from && pos <= tg.to) return tg;
  return null;
}

/** The tag that matches `tag`: the `\end` of a `\begin` or the reverse, within `limit` lines. */
export function matchingEnvTag(state: EditorState, tag: EnvTag, limit = 5000): EnvTag | null {
  const forward = tag.kind === 'begin';
  const start = state.doc.lineAt(tag.from).number;
  let depth = 0;
  const last = forward ? Math.min(state.doc.lines, start + limit) : Math.max(1, start - limit);
  for (let n = start; forward ? n <= last : n >= last; n += forward ? 1 : -1) {
    const tags = tagsOnLine(state, n);
    if (!forward) tags.reverse();
    for (const tg of tags) {
      if (n === start && (forward ? tg.from <= tag.from : tg.from >= tag.from)) continue;
      if (tg.name.trim() !== tag.name.trim()) continue;
      if (tg.kind === tag.kind) depth++;
      else if (depth === 0) return tg;
      else depth--;
    }
  }
  return null;
}

const envMatchMark = Decoration.mark({ class: 'cm-tf-envMatch' });

/** Highlights the `\begin`/`\end` pair around the cursor. */
const environmentMatching = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) {
    this.decorations = this.build(view.state);
  }
  update(u: ViewUpdate): void {
    if (u.docChanged || u.selectionSet) this.decorations = this.build(u.state);
  }
  build(state: EditorState): DecorationSet {
    const sel = state.selection.main;
    if (!sel.empty) return Decoration.none;
    const tag = envTagAt(state, sel.head);
    if (tag === null) return Decoration.none;
    const other = matchingEnvTag(state, tag);
    if (other === null) return Decoration.none;
    const ranges: Array<Range<Decoration>> = [tag, other].sort((a, b) => a.from - b.from).map((x) => envMatchMark.range(x.from, x.to));
    const b = new RangeSetBuilder<Decoration>();
    for (const r of ranges) b.add(r.from, r.to, r.value);
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

/** Select the environment around the cursor (contents), or move to its other end. */
export const gotoMatchingEnvironment = (view: EditorView): boolean => {
  const tag = envTagAt(view.state, view.state.selection.main.head);
  if (tag === null) return false;
  const other = matchingEnvTag(view.state, tag);
  if (other === null) return false;
  view.dispatch({ selection: EditorSelection.cursor(other.from), scrollIntoView: true });
  return true;
};

// ---------------------------------------------------------------- folding

const SECTION_LEVEL: Record<string, number> = {
  part: 0, chapter: 1, addchap: 1, section: 2, addsec: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6,
};
const SECTION_RE = /^\s*\\(part|chapter|addchap|section|addsec|subsection|subsubsection|paragraph|subparagraph)\*?\s*[[{]/;
const COMMENT_LINE = /^\s*%/;

/** Fold ranges: environments, sections, comment blocks (docs/09 §7). */
export function texFoldRange(state: EditorState, lineStart: number, lineEnd: number): { from: number; to: number } | null {
  const line = state.doc.lineAt(lineStart);
  // an environment that begins on this line and ends on a later one
  for (const tg of tagsOnLine(state, line.number)) {
    if (tg.kind !== 'begin' || tg.name === 'document') continue;
    const end = matchingEnvTag(state, tg);
    if (end === null) continue;
    const endLine = state.doc.lineAt(end.from);
    if (endLine.number <= line.number) continue;
    return { from: lineEnd, to: end.from };
  }
  // a section: to the next section of the same or a higher level
  const sec = SECTION_RE.exec(line.text);
  if (sec !== null) {
    const level = SECTION_LEVEL[sec[1]!]!;
    let last = line.number;
    for (let n = line.number + 1; n <= state.doc.lines; n++) {
      const text = state.doc.line(n).text;
      const s = SECTION_RE.exec(text);
      if ((s !== null && SECTION_LEVEL[s[1]!]! <= level) || /^\s*\\(end\{document\}|appendix\b|backmatter\b|bibliography\b|printbibliography\b)/.test(text)) break;
      if (text.trim() !== '') last = n;
    }
    if (last > line.number) return { from: lineEnd, to: state.doc.line(last).to };
    return null;
  }
  // a block of comment lines, from its first line
  if (COMMENT_LINE.test(line.text) && (line.number === 1 || !COMMENT_LINE.test(state.doc.line(line.number - 1).text))) {
    let last = line.number;
    while (last < state.doc.lines && COMMENT_LINE.test(state.doc.line(last + 1).text)) last++;
    if (last > line.number) return { from: lineEnd, to: state.doc.line(last).to };
  }
  return null;
}

const environmentTheme = EditorView.baseTheme({
  '.cm-tf-envMatch': { backgroundColor: 'var(--ed-env-match, rgba(80, 160, 255, 0.18))', borderRadius: '2px' },
});

/** The language: tokeniser, highlighting, bracket and environment matching, folding. */
export function latex(): Extension {
  return [
    new LanguageSupport(latexLanguage),
    syntaxHighlighting(texHighlightStyle),
    syntaxHighlighting(texHighlightStyleDark),
    bracketMatching(),
    environmentMatching,
    environmentTheme,
    foldService.of(texFoldRange),
    foldGutter(),
    keymap.of([...foldKeymap, { key: 'Mod-Shift-m', run: gotoMatchingEnvironment }]),
  ];
}
