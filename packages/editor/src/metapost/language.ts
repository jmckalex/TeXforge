/**
 * MetaPost (docs/21): a stream tokeniser (CodeMirror's `StreamLanguage`, as LaTeX's latex.ts) for
 * colouring, indentation by blocks, folding of `beginfig … endfig`, `def … enddef` (and `vardef`,
 * `primarydef` …), loops, conditions and groups, and completion of MetaPost's and plain.mp's words
 * and the file's own macros. TeX between `btex` (or `verbatimtex`) and `etex` is coloured as TeX
 * material, not read as MetaPost.
 *
 * MetaPost grew out of Metafont, whose syntax it keeps: the same machinery, made from a dialect (its
 * words, its blocks, whether it has btex), serves Metafont too (metafont/, `beginchar … endchar`).
 *
 * In its own module so that a .tex file's `mplibcode` (LuaLaTeX's luamplib) can use the tokeniser
 * too (`metapostParser`).
 */
import { closeBrackets, closeBracketsKeymap, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { bracketMatching, foldGutter, foldKeymap, foldService, LanguageSupport, StreamLanguage, StringStream, syntaxHighlighting, syntaxTree, type StreamParser } from '@codemirror/language';
import { Prec, type EditorState, type Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { graphicsHighlightStyle, graphicsHighlightStyleDark, graphicsTags } from '../graphics-colors.ts';
import { codeProse } from '../assist/spelling.ts';
import { wrapPaused, wrapSettings } from '../wrap.ts';
import { MP_BLOCKS, MP_WORDS, type MpWordKind } from './words.ts';

/** What tells MetaPost and Metafont apart, for the machinery here. */
export interface MpDialect {
  name: string;
  /** As completion's details name the language's own words. */
  label: string;
  words: ReadonlyMap<string, MpWordKind>;
  /** Words that open a block another word closes: opener → closer. */
  blocks: ReadonlyMap<string, string>;
  /** `btex` and `verbatimtex` … `etex` hold TeX (MetaPost). */
  btex: boolean;
  /** Why hard wrap is paused in a file of the language. */
  wrapReason: string;
}

export const MP_WRAP_REASON = 'a MetaPost file keeps its lines as they are';

export const METAPOST_DIALECT: MpDialect = { name: 'metapost', label: 'MetaPost', words: MP_WORDS, blocks: MP_BLOCKS, btex: true, wrapReason: MP_WRAP_REASON };

interface MpState {
  /** Inside `btex`/`verbatimtex` … `etex`. */
  tex: boolean;
  /** Blocks open (MP_BLOCKS) at the start of the line, for indentation. */
  depth: number;
}

const STYLE: Record<MpWordKind, string> = { keyword: 'keyword', type: 'typeName', command: 'command', constant: 'atom', unit: 'unit' };

/** The tokeniser for a dialect. */
export function mpParserOf(d: MpDialect): StreamParser<MpState> {
  const closers = new Set(d.blocks.values());
  const closing = new RegExp(`^\\s*(?:${[...closers, 'else', 'elseif'].join('|')})\\b`);
  return {
    name: d.name,
    startState: () => ({ tex: false, depth: 0 }),
    copyState: (s) => ({ ...s }),
    token(stream: StringStream, state: MpState): string | null {
      if (state.tex) {
        // TeX material: up to `etex`, a word of its own
        if (stream.match(/^etex\b/)) {
          state.tex = false;
          return 'keyword';
        }
        if (stream.match(/^[^e]+/) || stream.match(/^e/)) return 'tex';
        stream.next();
        return 'tex';
      }
      if (stream.eatSpace()) return null;
      const ch = stream.peek()!;
      if (ch === '%') {
        stream.skipToEnd();
        return 'comment';
      }
      if (ch === '"') {
        stream.next();
        while (!stream.eol()) if (stream.next() === '"') break;
        return 'string';
      }
      if (/\d/.test(ch) || (ch === '.' && /\d/.test(stream.string.charAt(stream.pos + 1)))) {
        stream.match(/^\d*\.?\d+/) || stream.match(/^\d+/);
        return 'number';
      }
      if (/[A-Za-z_]/.test(ch)) {
        const word = stream.match(/^[A-Za-z_]+/) as RegExpMatchArray;
        const w = word[0];
        if (d.btex && (w === 'btex' || w === 'verbatimtex')) {
          state.tex = true;
          return 'keyword';
        }
        if (d.blocks.has(w)) state.depth++;
        else if (closers.has(w)) state.depth = Math.max(0, state.depth - 1);
        const kind = d.words.get(w);
        if (kind) return STYLE[kind];
        // a variable with its subscripts and suffixes: z1, p[3]r
        stream.match(/^(?:\d+(?:\.\d+)?|[A-Za-z_]+)*/);
        return 'variableName';
      }
      if (/[;,]/.test(ch)) {
        stream.next();
        return 'punctuation';
      }
      if (/[()[\]{}]/.test(ch)) {
        stream.next();
        return 'bracket';
      }
      // MetaPost's symbolic tokens: runs of the same class (`:=`, `..`, `---`, `<>`)
      if (stream.match(/^(?:[<=>:|]+|[`']+|[+\-/*\\]+|[!?]+|[#&@$]+|[\^~]+|\.{2,})/)) return 'operator';
      stream.next();
      return null;
    },
    indent(state: MpState, textAfter: string, cx): number | null {
      const closes = closing.test(textAfter) ? 1 : 0;
      return Math.max(0, state.depth - closes) * cx.unit;
    },
    languageData: {
      commentTokens: { line: '%' },
      closeBrackets: { brackets: ['(', '[', '{', '"'] },
      indentOnInput: new RegExp(`^\\s*(?:${[...closers, 'else', 'elseif'].join('|')})$`),
    },
    tokenTable: {
      comment: t.lineComment,
      string: t.string,
      number: t.number,
      keyword: t.keyword,
      typeName: t.typeName,
      command: graphicsTags.command,
      atom: t.atom,
      unit: t.unit,
      variableName: t.variableName,
      operator: t.operator,
      punctuation: t.punctuation,
      bracket: t.bracket,
      tex: graphicsTags.embedded,
    },
  };
}

export const metapostParser: StreamParser<MpState> = mpParserOf(METAPOST_DIALECT);
export const metapostLanguage = StreamLanguage.define(metapostParser);

// ---------------------------------------------------------------- the words of the text

export interface MpWord {
  word: string;
  from: number;
  line: number;
}

/**
 * The words of `text` from `from`, comments, strings and TeX material left out: what folding,
 * the Outline and completion look at. Stops after `limit` characters. `btex`: whether btex …
 * etex holds TeX (MetaPost, not Metafont).
 */
export function* mpWords(text: string, from = 0, limit = 400_000, btex = true): Generator<MpWord> {
  const end = Math.min(text.length, from + limit);
  let line = 1;
  for (let k = 0; k < from; k++) if (text.charCodeAt(k) === 10) line++;
  let i = from;
  let tex = false;
  while (i < end) {
    const c = text[i]!;
    if (c === '\n') {
      line++;
      i++;
    } else if (tex) {
      if (text.startsWith('etex', i) && !/[A-Za-z_]/.test(text[i - 1] ?? '') && !/[A-Za-z_]/.test(text[i + 4] ?? '')) {
        tex = false;
        yield { word: 'etex', from: i, line };
        i += 4;
      } else i++;
    } else if (c === '%') {
      while (i < end && text[i] !== '\n') i++;
    } else if (c === '"') {
      i++;
      while (i < end && text[i] !== '"' && text[i] !== '\n') i++;
      if (text[i] === '"') i++;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < end && /[A-Za-z_]/.test(text[j]!)) j++;
      const word = text.slice(i, j);
      yield { word, from: i, line };
      if (btex && (word === 'btex' || word === 'verbatimtex')) tex = true;
      i = j;
    } else i++;
  }
}

/** The folding of a dialect's blocks: the block that starts on the line at `lineFrom`, folded to its closing word. */
export function mpFoldRangeOf(d: MpDialect): (state: EditorState, lineFrom: number, lineTo: number) => { from: number; to: number } | null {
  return (state, lineFrom, lineTo) => foldRange(d, state, lineFrom, lineTo);
}

/** The block `beginfig`, `def`, `for` … that starts on the line at `lineFrom`, folded to its closing word. */
export const mpFoldRange = mpFoldRangeOf(METAPOST_DIALECT);

function foldRange(d: MpDialect, state: EditorState, lineFrom: number, lineTo: number): { from: number; to: number } | null {
  const text = state.doc.sliceString(0);
  const it = mpWords(text, lineFrom, undefined, d.btex);
  let opener: string | null = null;
  let depth = 0;
  for (const w of it) {
    if (opener === null) {
      if (w.from >= lineTo) return null;
      if (d.blocks.has(w.word)) {
        opener = w.word;
        depth = 1;
      }
      continue;
    }
    if (d.blocks.get(w.word) === d.blocks.get(opener)) depth++;
    else if (w.word === d.blocks.get(opener)) {
      depth--;
      if (depth === 0) {
        if (w.from <= lineTo) return null;
        // the closing word's line stays in view
        const closer = state.doc.lineAt(w.from);
        const to = closer.from > lineTo ? closer.from - 1 : w.from;
        return to > lineTo ? { from: lineTo, to } : null;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------- completion

const KIND_TYPE: Record<MpWordKind, string> = { keyword: 'keyword', type: 'type', command: 'function', constant: 'constant', unit: 'constant' };

/** A dialect's completion: its words and the macros the file defines, after two letters (or on request). */
export function mpCompletionOf(d: MpDialect): (cx: CompletionContext) => CompletionResult | null {
  const detail: Record<MpWordKind, string> = { keyword: d.label, type: 'type', command: 'plain', constant: 'value', unit: 'unit' };
  const builtIn: Completion[] = [...d.words].map(([label, kind]) => ({ label, type: KIND_TYPE[kind], detail: detail[kind] }));
  return (cx) => completion(d, builtIn, cx);
}

/** MetaPost's words and the macros the file defines, after two letters (or on request). */
export const metapostCompletion = mpCompletionOf(METAPOST_DIALECT);

function completion(d: MpDialect, builtIn: Completion[], cx: CompletionContext): CompletionResult | null {
  const word = cx.matchBefore(/[A-Za-z_]+/);
  if (!word || (word.to - word.from < 2 && !cx.explicit)) return null;
  const node = syntaxTree(cx.state).resolveInner(cx.pos, -1);
  if (/comment|string|tex/i.test(node.name)) return null;
  const own = new Map<string, Completion>();
  const text = cx.state.doc.sliceString(0, Math.min(cx.state.doc.length, 400_000));
  for (const m of text.matchAll(/\b(vardef|def|primarydef|secondarydef|tertiarydef)\s+(?:\w+\s+)?([A-Za-z_]+)/g)) {
    const name = m[2]!;
    if (!d.words.has(name) && name !== text.slice(word.from, word.to)) own.set(name, { label: name, type: 'function', detail: m[1]!, boost: 1 });
  }
  return { from: word.from, options: [...own.values(), ...builtIn], validFor: /^[A-Za-z_]*$/ };
}

/** A MetaPost buffer's extensions (setup.ts, for a `.mp` file). */
export function metapost(): Extension {
  return mpExtensions(METAPOST_DIALECT, metapostLanguage, metapostCompletion);
}

/** A buffer's extensions in a dialect, with its language and completion (made once each). */
export function mpExtensions(d: MpDialect, language: StreamLanguage<unknown>, complete: (cx: CompletionContext) => CompletionResult | null): Extension {
  return [
    // completion: the editor's own asks the language's sources (assist/completion.ts `languageSource`)
    new LanguageSupport(language, [language.data.of({ autocomplete: complete })]),
    syntaxHighlighting(graphicsHighlightStyle),
    syntaxHighlighting(graphicsHighlightStyleDark),
    bracketMatching(),
    closeBrackets(),
    keymap.of(closeBracketsKeymap),
    foldService.of(mpFoldRangeOf(d)),
    foldGutter(),
    keymap.of(foldKeymap),
    Prec.lowest(wrapSettings.of({ mode: 'soft' })),
    wrapPaused.of(d.wrapReason),
    // only comments are prose, for spelling
    codeProse.of(['comment']),
  ];
}
