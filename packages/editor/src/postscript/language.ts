/**
 * PostScript (`.ps`, `.eps`; docs/21): a stream tokeniser for colouring (comments, DSC comments
 * `%%…` and `%!…`, strings `(…)` nested and across lines, hex `<…>` and ASCII85 `<~…~>` strings,
 * procedures `{…}`, arrays, dictionaries `<<…>>`, literal names `/x`, numbers with radix and
 * exponent, the language's operators), indentation by brackets, and folding of `{…}` and of the
 * DSC sections `%%Begin…` to `%%End…`.
 */
import { closeBrackets, closeBracketsKeymap, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { bracketMatching, foldGutter, foldKeymap, foldService, LanguageSupport, StreamLanguage, StringStream, syntaxHighlighting, syntaxTree, type StreamParser } from '@codemirror/language';
import { Prec, type EditorState, type Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { codeProse } from '../assist/spelling.ts';
import { graphicsHighlightStyle, graphicsHighlightStyleDark, graphicsTags } from '../graphics-colors.ts';
import { wrapPaused, wrapSettings } from '../wrap.ts';

const CONTROL = `def bind if ifelse for forall repeat loop exit exec stopped stop save restore begin end gsave grestore
showpage dict load store known where currentdict userdict systemdict globaldict errordict statusdict countdictstack
cleardictstack undef run token quit`;

const OPERATORS = `moveto lineto rmoveto rlineto curveto rcurveto arc arcn arct arcto closepath newpath stroke fill eofill clip
eoclip setlinewidth setlinecap setlinejoin setmiterlimit setdash setflat setgray setrgbcolor setcmykcolor sethsbcolor
setcolor setcolorspace setpattern makepattern currentgray currentrgbcolor currentlinewidth translate scale rotate concat
matrix currentmatrix setmatrix initmatrix identmatrix defaultmatrix transform itransform dtransform idtransform
invertmatrix concatmatrix findfont scalefont makefont setfont selectfont definefont currentfont show ashow widthshow
awidthshow kshow xshow yshow xyshow glyphshow cshow stringwidth charpath pathbbox flattenpath reversepath strokepath
clippath initclip image imagemask colorimage rectfill rectstroke rectclip currentpoint setpagedevice currentpagedevice
shfill setscreen settransfer setstrokeadjust erasepage copypage initgraphics dup pop exch copy roll index clear count
mark cleartomark counttomark add sub mul div idiv mod neg abs sqrt sin cos atan exp ln log round truncate floor ceiling
rand srand rrand eq ne gt ge lt le and or not xor bitshift array string length get put getinterval putinterval aload
astore cvs cvi cvr cvn cvx cvlit cvrs xcheck rcheck wcheck readonly executeonly noaccess type print pstack stack flush
search anchorsearch packedarray setpacking currentpacking file closefile read write readstring readline readhexstring
writestring writehexstring bytesavailable flushfile resetfile status deletefile renamefile filenameforall
setfileposition fileposition vmstatus usertime realtime languagelevel product revision serialnumber bind
findresource defineresource undefineresource resourcestatus resourceforall image
`;

const CONSTANTS = `true false null`;

const WORDS = new Map<string, 'keyword' | 'command' | 'atom'>();
for (const w of OPERATORS.split(/\s+/)) if (w) WORDS.set(w, 'command');
for (const w of CONTROL.split(/\s+/)) if (w) WORDS.set(w, 'keyword');
for (const w of CONSTANTS.split(/\s+/)) if (w) WORDS.set(w, 'atom');

/** PostScript's operators, by kind: what completion offers. */
export const PS_WORDS: ReadonlyMap<string, 'keyword' | 'command' | 'atom'> = WORDS;

interface PsState {
  /** Inside a string `(…)`: how deep its parentheses are (0: not in one). */
  paren: number;
  /** Inside a hex `<…>` or ASCII85 `<~…~>` string. */
  hex: '' | '>' | '~>';
  /** Brackets open at the start of the line, for indentation. */
  depth: number;
}

/** Characters that end a name (PostScript's delimiters and white space). */
const NAME = /^[^\s()<>[\]{}/%]+/;

export const postscriptParser: StreamParser<PsState> = {
  name: 'postscript',
  startState: () => ({ paren: 0, hex: '', depth: 0 }),
  copyState: (s) => ({ ...s }),
  token(stream: StringStream, state: PsState): string | null {
    if (state.paren > 0) {
      while (!stream.eol()) {
        const c = stream.next();
        if (c === '\\') stream.next();
        else if (c === '(') state.paren++;
        else if (c === ')' && --state.paren === 0) break;
      }
      return 'string';
    }
    if (state.hex) {
      const end = stream.string.indexOf(state.hex, stream.pos);
      if (end < 0) stream.skipToEnd();
      else {
        stream.pos = end + state.hex.length;
        state.hex = '';
      }
      return 'hexString';
    }
    if (stream.eatSpace()) return null;
    const ch = stream.peek()!;
    if (ch === '%') {
      const dsc = stream.match(/^%[%!]/, false);
      stream.skipToEnd();
      return dsc ? 'meta' : 'comment';
    }
    if (ch === '(') {
      stream.next();
      state.paren = 1;
      return postscriptParser.token(stream, state);
    }
    if (stream.match('<<') || stream.match('>>')) {
      state.depth += stream.current() === '<<' ? 1 : -1;
      if (state.depth < 0) state.depth = 0;
      return 'bracket';
    }
    if (ch === '<') {
      stream.next();
      state.hex = stream.eat('~') ? '~>' : '>';
      return postscriptParser.token(stream, state);
    }
    if (ch === '{' || ch === '[') {
      stream.next();
      state.depth++;
      return ch === '{' ? 'brace' : 'squareBracket';
    }
    if (ch === '}' || ch === ']') {
      stream.next();
      state.depth = Math.max(0, state.depth - 1);
      return ch === '}' ? 'brace' : 'squareBracket';
    }
    if (ch === '/') {
      stream.next();
      stream.eat('/');
      stream.match(NAME);
      return 'labelName';
    }
    if (stream.match(/^[+-]?(?:\d+#[0-9A-Za-z]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?=[\s()<>[\]{}/%]|$)/)) return 'number';
    if (stream.match(NAME)) {
      const kind = WORDS.get(stream.current());
      return kind ?? 'variableName';
    }
    stream.next();
    return null;
  },
  indent(state: PsState, textAfter: string, cx): number | null {
    const closes = /^\s*(?:[}\]]|>>)/.test(textAfter) ? 1 : 0;
    return Math.max(0, state.depth - closes) * cx.unit;
  },
  languageData: {
    commentTokens: { line: '%' },
    closeBrackets: { brackets: ['(', '[', '{'] },
    indentOnInput: /^\s*(?:[}\]]|>>)$/,
  },
  tokenTable: {
    comment: t.lineComment,
    meta: t.meta,
    string: t.string,
    hexString: t.special(t.string),
    number: t.number,
    keyword: t.keyword,
    command: graphicsTags.command,
    atom: t.atom,
    labelName: t.labelName,
    variableName: t.variableName,
    brace: t.brace,
    squareBracket: t.squareBracket,
    bracket: t.bracket,
  },
};

export const postscriptLanguage = StreamLanguage.define(postscriptParser);

// ---------------------------------------------------------------- folding

/** How far a fold's end is looked for. */
const FOLD_LOOK = 500_000;

/**
 * A procedure `{` left open on the line, folded to its `}`; or a DSC section `%%BeginX` to its
 * `%%EndX`. Strings and comments are skipped (a string open at the line's start is not seen).
 */
export function psFoldRange(state: EditorState, lineFrom: number, lineTo: number): { from: number; to: number } | null {
  const doc = state.doc;
  const line = doc.lineAt(lineFrom);
  const dsc = /^%%Begin(\w+)/.exec(line.text);
  if (dsc) {
    const end = `%%End${dsc[1]}`;
    for (let n = line.number + 1; n <= doc.lines && doc.line(n).from - lineTo < FOLD_LOOK; n++) {
      const l = doc.line(n);
      if (l.text.startsWith(end)) return n > line.number + 1 ? { from: lineTo, to: doc.line(n - 1).to } : null;
    }
    return null;
  }
  // the outermost `{` the line leaves open
  const text = line.text;
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '%') break;
    if (c === '(') i = skipString(text, i);
    else if (c === '{') open.push(i);
    else if (c === '}') open.pop();
  }
  if (open.length === 0) return null;
  const s = doc.sliceString(lineTo, Math.min(doc.length, lineTo + FOLD_LOOK));
  let depth = open.length;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '%') {
      const nl = s.indexOf('\n', i);
      if (nl < 0) break;
      i = nl;
    } else if (c === '(') i = skipString(s, i);
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      // the closing brace's line stays in view
      const at = lineTo + i;
      const closer = doc.lineAt(at);
      const to = closer.from > lineTo ? closer.from - 1 : at;
      return to > lineTo ? { from: lineTo, to } : null;
    }
  }
  return null;
}

/** The index of the `)` closing the string that opens at `i` (nested, escapes), or the text's end. */
function skipString(s: string, i: number): number {
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') k++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return k;
  }
  return s.length;
}

// ---------------------------------------------------------------- completion

const BUILT_IN: Completion[] = [...PS_WORDS].map(([label, kind]) => ({ label, type: kind === 'command' ? 'function' : kind === 'atom' ? 'constant' : 'keyword', detail: 'PostScript' }));

/** PostScript's operators and the names the file defines (`/name … def`), after two letters. */
export function postscriptCompletion(cx: CompletionContext): CompletionResult | null {
  const word = cx.matchBefore(/[A-Za-z_][\w.-]*/);
  if (!word || (word.to - word.from < 2 && !cx.explicit)) return null;
  const node = syntaxTree(cx.state).resolveInner(cx.pos, -1);
  if (/comment|meta|string/i.test(node.name)) return null;
  const literal = cx.state.sliceDoc(word.from - 1, word.from) === '/';
  const own = new Map<string, Completion>();
  const text = cx.state.doc.sliceString(0, Math.min(cx.state.doc.length, 400_000));
  const typed = cx.state.sliceDoc(word.from, word.to);
  for (const m of text.matchAll(/\/([A-Za-z_][\w.-]*)\s*(?:\{|[^\s/{}]+\s+def\b)/g)) {
    const name = m[1]!;
    if (name !== typed && !PS_WORDS.has(name)) own.set(name, { label: name, type: 'function', detail: 'defined here', boost: 1 });
  }
  return { from: word.from, options: literal ? [...own.values()] : [...own.values(), ...BUILT_IN], validFor: /^[\w.-]*$/ };
}

export const PS_WRAP_REASON = 'a PostScript file keeps its lines as they are';

/** A PostScript buffer's extensions (setup.ts, for a `.ps` or `.eps` file). */
export function postscript(): Extension {
  return [
    // completion: the editor's own asks the language's sources (assist/completion.ts `languageSource`)
    new LanguageSupport(postscriptLanguage, [postscriptLanguage.data.of({ autocomplete: postscriptCompletion })]),
    syntaxHighlighting(graphicsHighlightStyle),
    syntaxHighlighting(graphicsHighlightStyleDark),
    bracketMatching(),
    closeBrackets(),
    keymap.of(closeBracketsKeymap),
    foldService.of(psFoldRange),
    foldGutter(),
    keymap.of(foldKeymap),
    Prec.lowest(wrapSettings.of({ mode: 'soft' })),
    wrapPaused.of(PS_WRAP_REASON),
    // only comments are prose, for spelling
    codeProse.of(['comment']),
  ];
}
