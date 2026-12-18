/**
 * A language's stream mode run over text, line by line, as CodeMirror runs it, giving tokens with
 * Pygments' token types. The types are what minted's output names (`\PYG{k}{def}`) and what the
 * editor colours, so a listing is coloured alike in both.
 *
 * CodeMirror's token names (the legacy ones, `variable-2`, and the tag names, `variableName.special`)
 * are mapped to the nearest Pygments type; a language may map a name otherwise (`meta` is a
 * decorator in Python and the preprocessor in C). Text a mode leaves unstyled is `Text`.
 */

import { StringStream } from '@codemirror/streamparser';

import type { Language } from './languages.ts';
import type { Token } from './latex.ts';

/** CodeMirror token name (whole, or its first part before a `.`) → Pygments token type. */
const NAMES: Readonly<Record<string, string>> = {
  keyword: 'Keyword',
  controlKeyword: 'Keyword',
  definitionKeyword: 'Keyword.Declaration',
  moduleKeyword: 'Keyword.Namespace',
  operatorKeyword: 'Operator.Word',
  modifier: 'Keyword',
  atom: 'Keyword.Constant',
  bool: 'Keyword.Constant',
  null: 'Keyword.Constant',
  self: 'Name.Builtin.Pseudo',
  number: 'Literal.Number',
  integer: 'Literal.Number.Integer',
  float: 'Literal.Number.Float',
  unit: 'Literal.Number',
  string: 'Literal.String',
  'string-2': 'Literal.String.Other',
  'string.special': 'Literal.String.Other',
  docString: 'Literal.String.Doc',
  character: 'Literal.String.Char',
  escape: 'Literal.String.Escape',
  regexp: 'Literal.String.Regex',
  comment: 'Comment',
  lineComment: 'Comment.Single',
  blockComment: 'Comment.Multiline',
  docComment: 'Comment.Special',
  meta: 'Comment.Preproc',
  processingInstruction: 'Comment.Preproc',
  macroName: 'Comment.Preproc',
  annotation: 'Name.Decorator',
  def: 'Name.Function',
  'variableName.definition': 'Name.Function',
  'variableName.function': 'Name.Function',
  'variableName.special': 'Name.Variable',
  'variableName.standard': 'Name.Builtin',
  'variableName.constant': 'Name.Constant',
  variable: 'Name',
  'variable-2': 'Name.Variable',
  'variable-3': 'Keyword.Type',
  variableName: 'Name',
  name: 'Name',
  builtin: 'Name.Builtin',
  standard: 'Name.Builtin',
  type: 'Keyword.Type',
  typeName: 'Keyword.Type',
  className: 'Name.Class',
  namespace: 'Name.Namespace',
  labelName: 'Name.Label',
  constant: 'Name.Constant',
  function: 'Name.Function',
  property: 'Name',
  propertyName: 'Name',
  attribute: 'Name.Attribute',
  attributeName: 'Name.Attribute',
  attributeValue: 'Literal.String',
  qualifier: 'Name.Class',
  tag: 'Name.Tag',
  tagName: 'Name.Tag',
  operator: 'Operator',
  derefOperator: 'Operator',
  punctuation: 'Punctuation',
  bracket: 'Punctuation',
  paren: 'Punctuation',
  squareBracket: 'Punctuation',
  brace: 'Punctuation',
  separator: 'Punctuation',
  angleBracket: 'Punctuation',
  contentSeparator: 'Punctuation',
  header: 'Generic.Heading',
  heading: 'Generic.Heading',
  hr: 'Generic.Heading',
  strong: 'Generic.Strong',
  em: 'Generic.Emph',
  emphasis: 'Generic.Emph',
  quote: 'Generic.Output',
  link: 'Name.Attribute',
  url: 'Name.Attribute',
  inserted: 'Generic.Inserted',
  positive: 'Generic.Inserted',
  deleted: 'Generic.Deleted',
  negative: 'Generic.Deleted',
  changed: 'Generic.Subheading',
  // a mode's "error" is often only an unbalanced bracket while typing: not drawn as one
  error: 'Text',
  invalid: 'Text',
};

/** The Pygments type of a mode's token name (`"variable-2"`, `"string.special"`, `"keyword strong"`). */
export function pygmentsType(style: string | null, lang: Language | null): string {
  if (!style) return 'Text';
  for (const word of style.split(' ')) {
    if (!word) continue;
    const own = lang?.tokens;
    const base = word.split('.')[0]!;
    const t = own?.[word] ?? NAMES[word] ?? own?.[base] ?? NAMES[base];
    if (t) return t;
  }
  return 'Text';
}

/** At most this many characters of a line are tokenized; the rest is plain text (a minified file). */
const MAX_LINE = 10_000;

/**
 * The tokens of `code` in `lang`, adjacent tokens of one type merged; their values joined are
 * `code`. Line ends are `Text`. Never throws: a mode that fails gives the rest as plain text.
 */
export function tokenize(code: string, lang: Language): Token[] {
  const out: Token[] = [];
  const push = (type: string, value: string) => {
    if (!value) return;
    const last = out[out.length - 1];
    if (last && last.type === type) last.value += value;
    else out.push({ type, value });
  };
  const mode = lang.mode;
  const lines = code.split('\n');
  let state: unknown;
  try {
    state = mode.startState ? mode.startState(2) : {};
  } catch {
    return code ? [{ type: 'Text', value: code }] : [];
  }
  let failed = false;
  for (let n = 0; n < lines.length; n++) {
    const full = lines[n]!;
    const line = full.length > MAX_LINE ? full.slice(0, MAX_LINE) : full;
    if (failed) push('Text', full);
    else if (line === '') {
      try {
        mode.blankLine?.(state, 2);
      } catch {
        failed = true;
      }
    } else {
      const stream = new StringStream(line, 4, 2);
      (stream as unknown as { lookAhead: (k: number) => string }).lookAhead = (k: number) => lines[n + k] ?? '';
      let stuck = 0;
      while (!stream.eol()) {
        stream.start = stream.pos;
        let style: string | null;
        try {
          style = mode.token(stream, state);
        } catch {
          failed = true;
          break;
        }
        if (stream.pos <= stream.start) {
          // a zero-length token: allowed if the next one advances; else take a character as plain text
          if (++stuck < 10) continue;
          stream.pos = stream.start + 1;
          style = null;
        }
        stuck = 0;
        push(pygmentsType(style, lang), line.slice(stream.start, stream.pos));
      }
      if (failed) push('Text', line.slice(stream.start));
      if (full.length > line.length) push('Text', full.slice(line.length));
    }
    if (n < lines.length - 1) push('Text', '\n');
  }
  return out;
}
