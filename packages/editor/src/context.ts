/**
 * ConTeXt's language in the editor (docs/20-context.md §6): TeX's tokens as the LaTeX mode colours
 * them, `\start…`/`\stop…` as environments (coloured, matched and folded), and the code ConTeXt
 * reads in other languages coloured as that language: MetaPost in `\startMPcode` and its siblings
 * (`\startuseMPgraphic`, `\startMPpage`, …), Lua in `\startluacode`. `\starttyping` and
 * `\starthiding` are verbatim. Chosen for a document typeset with ConTeXt (pane.ts).
 */
import { foldGutter, foldKeymap, foldService, LanguageSupport, StreamLanguage, syntaxHighlighting, HighlightStyle, bracketMatching } from '@codemirror/language';
import type { StreamParser, StringStream } from '@codemirror/language';
import type { EditorState, Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { texHighlightStyle, texHighlightStyleDark, texTags } from './latex.ts';
// MetaPost inside \startMPcode and its siblings: the one place this mode depends on MetaPost.
import { metapostToken } from './context-mp.ts';
import { syn } from './theme-colors.ts';

type Code = 'mp' | 'lua' | 'verbatim';

interface ContextState {
  /** Code in another language, until `\stop<stop>`. */
  code: Code | null;
  stop: string;
  /** Mathematics: '' none, '$', '$$', or 'formula' (`\startformula`). */
  math: string;
  /** Lua's long string or comment being read: its closing `]==]`, else ''. */
  long: string;
  /** The name after `\start`/`\stop` comes next. */
  envName: boolean;
}

/** `\start<name>` whose content is MetaPost, Lua, or verbatim text. */
export function codeOf(name: string): Code | null {
  if (/MP/.test(name) && !/^MP(text|ruler)$/.test(name)) return 'mp';
  if (/^lua(code|setups|parameterset)$/.test(name)) return 'lua';
  if (/^(typing|hiding|TEX|XML|LUA|MP|PARSEDXML|JSON|CSS|SQL)$/.test(name)) return 'verbatim';
  return null;
}

const LUA_KEYWORDS = new Set('and break do else elseif end false for function goto if in local nil not or repeat return then true until while'.split(' '));

function lua(stream: StringStream, state: ContextState): string | null {
  if (state.long) {
    const at = stream.string.indexOf(state.long, stream.pos);
    if (at < 0) {
      stream.skipToEnd();
      return 'string';
    }
    stream.pos = at + state.long.length;
    state.long = '';
    return 'string';
  }
  if (stream.eatSpace()) return null;
  const long = stream.match(/^(--)?\[(=*)\[/) as RegExpMatchArray | null;
  if (long) {
    state.long = `]${long[2]}]`;
    return long[1] ? 'comment' : 'string';
  }
  if (stream.match('--')) {
    stream.skipToEnd();
    return 'comment';
  }
  if (stream.match(/^"(?:[^"\\]|\\.)*"?/) || stream.match(/^'(?:[^'\\]|\\.)*'?/)) return 'string';
  if (stream.match(/^0[xX][0-9a-fA-F]+|^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/)) return 'number';
  const w = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/) as RegExpMatchArray | null;
  if (w) return LUA_KEYWORDS.has(w[0]) ? 'keyword' : null;
  stream.next();
  return null;
}

export const contextParser: StreamParser<ContextState> = {
  name: 'context',
  startState: () => ({ code: null, stop: '', math: '', long: '', envName: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (state.code !== null) {
      // the code ends at its \stop…, which is ConTeXt's again
      const end = `\\stop${state.stop}`;
      if (stream.match(end, false)) {
        state.code = null;
        state.long = '';
        stream.match('\\stop');
        state.envName = true;
        return 'keyword';
      }
      const at = stream.string.indexOf(end, stream.pos);
      if (state.code === 'verbatim') {
        if (at < 0) stream.skipToEnd();
        else stream.pos = at;
        return 'verbatim';
      }
      const before = stream.string;
      // a token never runs over the \stop…
      if (at >= 0) (stream as { string: string }).string = before.slice(0, at);
      let style: string | null;
      try {
        style = state.code === 'mp' ? metapostToken(stream) : lua(stream, state);
      } finally {
        (stream as { string: string }).string = before;
      }
      if (stream.pos === stream.start) stream.next();
      return style;
    }
    if (state.envName) {
      state.envName = false;
      if (stream.match(/^[A-Za-z]+/)) return 'envName';
    }
    const c = stream.peek();
    if (c === '%') {
      stream.skipToEnd();
      return 'comment';
    }
    if (c === '\\') {
      const env = stream.match(/^\\(start|stop)(?=[A-Za-z])/) as RegExpMatchArray | null;
      if (env) {
        const name = (stream.match(/^[A-Za-z]+/, false) as RegExpMatchArray | null)?.[0] ?? '';
        state.envName = true;
        if (env[1] === 'start') {
          const code = codeOf(name);
          if (code) {
            state.code = code;
            state.stop = name;
          }
          if (name === 'formula' || name === 'formulas') state.math = 'formula';
        } else if (name === 'formula' || name === 'formulas') state.math = '';
        return 'keyword';
      }
      if (stream.match(/^\\[A-Za-z]+/) || stream.match(/^\\./)) return state.math ? 'mathCommand' : 'command';
      stream.next();
      return 'escape';
    }
    if (c === '$') {
      if (stream.match('$$')) state.math = state.math === '$$' ? '' : state.math === '' ? '$$' : state.math;
      else {
        stream.next();
        state.math = state.math === '$' ? '' : state.math === '' ? '$' : state.math;
      }
      return 'mathDelim';
    }
    if (c === '{' || c === '}') {
      stream.next();
      return 'brace';
    }
    if (c === '[' || c === ']') {
      stream.next();
      return 'squareBracket';
    }
    if (state.math) {
      stream.match(/^[^\\${}%[\]]+/) || stream.next();
      return 'math';
    }
    stream.match(/^[^\\${}%[\]]+/) || stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '%' } },
  tokenTable: {
    comment: t.lineComment,
    command: t.macroName,
    keyword: t.keyword,
    envName: texTags.envName,
    brace: t.brace,
    squareBracket: t.squareBracket,
    math: texTags.math,
    mathDelim: texTags.mathDelim,
    mathCommand: texTags.mathCommand,
    verbatim: texTags.verbatim,
    escape: t.escape,
    special: t.operator,
    string: t.string,
    number: t.number,
  },
};

export const contextLanguage = StreamLanguage.define(contextParser);

const codeStyle = HighlightStyle.define([
  { tag: t.string, ...syn('string', '#0a7d32') },
  { tag: t.number, ...syn('number', '#9a4d00') },
], { themeType: 'light' });
const codeStyleDark = HighlightStyle.define([
  { tag: t.string, ...syn('string', '#7ee787') },
  { tag: t.number, ...syn('number', '#ffab70') },
], { themeType: 'dark' });

const START = /\\start([A-Za-z]+)/g;
const COMMENT_LINE = /^\s*%/;
/** How far a fold's `\stop…` is looked for. */
const FOLD_LINES = 20_000;

/** Where `%` begins a comment on a line, or the line's length. */
function uncommentedLength(text: string): number {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '%') return i;
  }
  return text.length;
}

/** Fold ranges: `\start…` to its `\stop…` (nested ones of the same name counted), comment blocks. */
export function contextFoldRange(state: EditorState, lineStart: number, lineEnd: number): { from: number; to: number } | null {
  const doc = state.doc;
  const line = doc.lineAt(lineStart);
  const text = line.text.slice(0, uncommentedLength(line.text));
  START.lastIndex = 0;
  for (let m = START.exec(text); m; m = START.exec(text)) {
    const name = m[1]!;
    if (name === 'text') continue;
    // the rest of this line, then the lines after, until the \stop that closes it
    let depth = 1;
    const count = (s: string): number | null => {
      const re = new RegExp(`\\\\(start|stop)${name}(?![A-Za-z])`, 'g');
      for (let k = re.exec(s); k; k = re.exec(s)) {
        depth += k[1] === 'start' ? 1 : -1;
        if (depth === 0) return k.index;
      }
      return null;
    };
    if (count(text.slice(m.index + m[0].length)) !== null) continue;
    const code = codeOf(name) !== null;
    for (let n = line.number + 1; n <= Math.min(doc.lines, line.number + FOLD_LINES); n++) {
      const l = doc.line(n);
      const at = count(code ? l.text : l.text.slice(0, uncommentedLength(l.text)));
      if (at !== null) return l.from + at > lineEnd ? { from: lineEnd, to: l.from + at } : null;
    }
    return null;
  }
  if (COMMENT_LINE.test(line.text) && (line.number === 1 || !COMMENT_LINE.test(doc.line(line.number - 1).text))) {
    let last = line.number;
    while (last < doc.lines && COMMENT_LINE.test(doc.line(last + 1).text)) last++;
    if (last > line.number) return { from: lineEnd, to: doc.line(last).to };
  }
  return null;
}

/** The language: tokeniser, highlighting, bracket matching, folding. */
export function context(): Extension {
  return [
    new LanguageSupport(contextLanguage),
    syntaxHighlighting(texHighlightStyle),
    syntaxHighlighting(texHighlightStyleDark),
    syntaxHighlighting(codeStyle),
    syntaxHighlighting(codeStyleDark),
    bracketMatching(),
    foldService.of(contextFoldRange),
    foldGutter(),
    keymap.of(foldKeymap),
  ];
}
