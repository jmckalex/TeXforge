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
  bracketMatching, foldGutter, foldKeymap, foldService, HighlightStyle, LanguageSupport, StreamLanguage, syntaxHighlighting,
  type StreamParser, type StringStream,
} from '@codemirror/language';
import { EditorSelection, RangeSetBuilder, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { Tag, tags as t } from '@lezer/highlight';
import { harvestEnvironments, HARVEST_KEY_RE, predicatesFor, tables } from '@texforge/wrap';

// ---------------------------------------------------------------- the tokeniser

/** Highlighting only: display mathematics environments (the wrapper's list is LAYOUT_ENVS, which mixes them with tables). */
const MATH_ENV = /^(?:equation|align|alignat|flalign|gather|multline|eqnarray|displaymath|math|dmath|dgroup|IEEEeqnarray|empheq|CD|mathpar|split|aligned|gathered|cases|[pbBvV]?matrix|smallmatrix)\*?$/;
const KEYWORDS = new Set([
  'begin', 'end', 'documentclass', 'usepackage', 'RequirePackage', 'newcommand', 'renewcommand', 'providecommand',
  'newenvironment', 'renewenvironment', 'def', 'gdef', 'edef', 'xdef', 'let', 'input', 'include', 'item', 'bibitem',
  'label', 'ref', 'cite', 'maketitle', 'title', 'author', 'date', 'caption',
]);

interface TexState {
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
    math: '', verb: null, envArg: 0, envKind: 'begin', envName: '', heading: 0, pendingHeading: false,
    inlineVerb: null, inlineSetup: 0, verbatimNames: [], normalNames: [],
  }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (stream.sol()) {
      state.inlineVerb = null; // inline verbatim ends with its line (as the scanner reads it)
      state.envArg = state.envArg === 1 ? 1 : 0;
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
      if (stream.eat('$')) {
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
    // a blank line ends inline mathematics (TeX's recovery), as the wrap engine reads it
    if (state.math === '$' || state.math === '\\(') state.math = '';
    state.heading = 0;
    state.pendingHeading = false;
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

export const texHighlightStyle = HighlightStyle.define([
  { tag: t.lineComment, color: '#6a737d', fontStyle: 'italic' },
  { tag: t.keyword, color: '#7b30d0', fontWeight: '600' },
  { tag: t.macroName, color: '#1f5fbf' },
  { tag: texTags.envName, color: '#0b7a75' },
  { tag: texTags.math, color: '#9a4d00' },
  { tag: texTags.mathDelim, color: '#9a4d00', fontWeight: '600' },
  { tag: texTags.mathCommand, color: '#b35c00' },
  { tag: texTags.verbatim, color: '#4b5563', backgroundColor: 'rgba(127,127,127,0.07)' },
  { tag: t.heading, fontWeight: '600' },
  { tag: t.escape, color: '#a8329f' },
  { tag: t.operator, color: '#a8329f' },
  { tag: [t.brace, t.squareBracket], color: '#57606a' },
], { themeType: 'light' });

export const texHighlightStyleDark = HighlightStyle.define([
  { tag: t.lineComment, color: '#8b949e', fontStyle: 'italic' },
  { tag: t.keyword, color: '#c49bff', fontWeight: '600' },
  { tag: t.macroName, color: '#79b8ff' },
  { tag: texTags.envName, color: '#56d4bc' },
  { tag: texTags.math, color: '#ffab70' },
  { tag: texTags.mathDelim, color: '#ffab70', fontWeight: '600' },
  { tag: texTags.mathCommand, color: '#ffc58f' },
  { tag: texTags.verbatim, color: '#c9d1d9', backgroundColor: 'rgba(127,127,127,0.12)' },
  { tag: t.heading, fontWeight: '600' },
  { tag: t.escape, color: '#f692ce' },
  { tag: t.operator, color: '#f692ce' },
  { tag: [t.brace, t.squareBracket], color: '#8b949e' },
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
  '.cm-tf-envMatch': { backgroundColor: 'rgba(80, 160, 255, 0.18)', borderRadius: '2px' },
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
