/**
 * Editing a `.bib` file (docs/09 §7, "Bibliography files"): the BibTeX language (language.ts)
 * with its colours in light and dark, folding per entry with a one-line summary in place of a
 * folded entry (`key  Authors  year  Title`, in columns), Fold All Entries and Unfold All Entries,
 * and the file's entries for the Outline. Hard wrap leaves a `.bib` alone: it would read fields
 * as paragraphs. Nothing here changes the text except the user's own Return.
 */

import {
  codeFolding, ensureSyntaxTree, foldedRanges, foldEffect, foldGutter, foldKeymap, HighlightStyle, LanguageSupport, syntaxHighlighting,
  syntaxTree, unfoldAll, unfoldEffect, bracketMatching,
} from '@codemirror/language';
import { EditorSelection, EditorState, Facet, Prec, type Extension, type Text } from '@codemirror/state';
import { EditorView, keymap, type Command } from '@codemirror/view';
import { tagHighlighter, tags as t } from '@lezer/highlight';
import { wrapPaused, wrapSettings } from '../wrap.ts';
import { bibLanguage, bibTags } from './language.ts';
import { scanBib, stringMacros, type BibScan } from './scan.ts';
import { summaries, summaryOfText, type EntrySummary } from './summary.ts';
import { bibWriting } from './write.ts';
import { syn } from '../theme-colors.ts';

// ---------------------------------------------------------------- colours

/** The LaTeX mode's colours (latex.ts), given to BibTeX's parts. */
export const bibHighlightStyle = HighlightStyle.define([
  { tag: t.keyword, ...syn('keyword', '#7b30d0', { weight: '600' }) },
  { tag: t.labelName, ...syn('label', '#0b7a75', { weight: '600' }) },
  { tag: t.propertyName, ...syn('property', '#1f5fbf') },
  { tag: [t.variableName, t.definition(t.variableName)], ...syn('variable', '#b35c00') },
  { tag: t.number, ...syn('number', '#9a4d00') },
  { tag: bibTags.math, ...syn('math', '#9a4d00') },
  { tag: [t.lineComment, t.blockComment], ...syn('comment', '#6a737d', { style: 'italic' }) },
  { tag: t.escape, ...syn('escape', '#a8329f') },
  { tag: t.operator, ...syn('operator', '#a8329f') },
  { tag: [t.brace, t.paren, t.punctuation, t.separator, t.definitionOperator], ...syn('punctuation', '#57606a') },
], { themeType: 'light' });

export const bibHighlightStyleDark = HighlightStyle.define([
  { tag: t.keyword, ...syn('keyword', '#c49bff', { weight: '600' }) },
  { tag: t.labelName, ...syn('label', '#56d4bc', { weight: '600' }) },
  { tag: t.propertyName, ...syn('property', '#79b8ff') },
  { tag: [t.variableName, t.definition(t.variableName)], ...syn('variable', '#ffc58f') },
  { tag: t.number, ...syn('number', '#ffab70') },
  { tag: bibTags.math, ...syn('math', '#ffab70') },
  { tag: [t.lineComment, t.blockComment], ...syn('comment', '#8b949e', { style: 'italic' }) },
  { tag: t.escape, ...syn('escape', '#f692ce') },
  { tag: t.operator, ...syn('operator', '#f692ce') },
  { tag: [t.brace, t.paren, t.punctuation, t.separator, t.definitionOperator], ...syn('punctuation', '#8b949e') },
], { themeType: 'dark' });

/** Stable class names beside the colours' generated ones: what tests and the help's pictures look for. */
export const bibClasses = tagHighlighter([
  { tag: t.keyword, class: 'tf-bib-type' },
  { tag: t.labelName, class: 'tf-bib-key' },
  { tag: t.propertyName, class: 'tf-bib-field' },
  { tag: t.definition(t.variableName), class: 'tf-bib-string-name' },
  { tag: t.variableName, class: 'tf-bib-macro' },
  { tag: bibTags.value, class: 'tf-bib-value' },
  { tag: t.number, class: 'tf-bib-number' },
  { tag: [t.lineComment, t.blockComment], class: 'tf-bib-comment' },
  { tag: t.escape, class: 'tf-bib-tex' },
  { tag: [t.brace, t.paren], class: 'tf-bib-brace' },
]);

// ---------------------------------------------------------------- the whole file, read once per text

const scans = new WeakMap<Text, { scan: BibScan; macros: Map<string, string>; summaries?: EntrySummary[]; widths?: Widths }>();

function fileOf(doc: Text): { scan: BibScan; macros: Map<string, string>; summaries?: EntrySummary[]; widths?: Widths } {
  let f = scans.get(doc);
  if (!f) {
    const scan = scanBib(doc.toString());
    f = { scan, macros: stringMacros(scan) };
    scans.set(doc, f);
  }
  return f;
}

/** The scan of a state's text, kept for that text (a second call with the same text is free). */
export function bibScanOf(state: EditorState): BibScan {
  return fileOf(state.doc).scan;
}

/** Every entry of the text, summarized (the Outline's rows), kept for that text. */
export function bibSummariesOf(state: EditorState): EntrySummary[] {
  const f = fileOf(state.doc);
  return (f.summaries ??= summaries(f.scan));
}

// ---------------------------------------------------------------- folded entries

export interface Widths {
  key: number;
  authors: number;
}

/** The summary's columns, in characters: as wide as the file's keys and authors need, within bounds. */
function widthsOf(state: EditorState): Widths {
  const f = fileOf(state.doc);
  if (!f.widths) {
    let key = 0;
    let authors = 0;
    for (const s of bibSummariesOf(state)) {
      key = Math.max(key, s.key.length);
      authors = Math.max(authors, s.authors.length);
    }
    f.widths = { key: Math.min(Math.max(key, 6), 32), authors: Math.min(Math.max(authors, 6), 24) };
  }
  return f.widths;
}

export interface Prepared {
  summary: EntrySummary | null;
  /** For a block that is not an entry: its first line. */
  head: string;
  widths: Widths;
}

/** What a folded range shows: its entry's summary (or a block's first line) and the columns' widths. */
export function prepare(state: EditorState, range: { from: number; to: number }): Prepared {
  const text = state.sliceDoc(range.from, range.to);
  const isEntry = !/^@\s*(string|preamble|comment)\b/i.test(text);
  return {
    summary: isEntry ? summaryOfText(text, range.from, fileOf(state.doc).macros) : null,
    head: text.split('\n')[0]!.trim(),
    widths: widthsOf(state),
  };
}

function column(doc: Document, cls: string, text: string, width?: number): HTMLElement {
  const el = doc.createElement('span');
  el.className = cls;
  el.textContent = text;
  if (width !== undefined) el.style.width = `${width}ch`;
  return el;
}

function placeholder(view: EditorView, onclick: (event: Event) => void, p: Prepared): HTMLElement {
  const doc = view.dom.ownerDocument;
  const el = doc.createElement('span');
  el.className = 'cm-foldPlaceholder cm-bib-fold';
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', 'Folded entry: click to unfold');
  el.title = 'Click to unfold';
  el.onclick = onclick;
  const s = p.summary;
  if (s) {
    el.dataset['key'] = s.key;
    el.append(
      column(doc, 'cm-bib-fold-key', s.key, p.widths.key),
      column(doc, 'cm-bib-fold-authors', s.authors, p.widths.authors),
      column(doc, 'cm-bib-fold-year', s.year, 4),
      column(doc, 'cm-bib-fold-title', s.title),
    );
  } else el.append(column(doc, 'cm-bib-fold-head', `${p.head} …`));
  return el;
}

const foldTheme = EditorView.baseTheme({
  // .cm-foldPlaceholder as well, to outweigh CodeMirror's own grey box
  '.cm-foldPlaceholder.cm-bib-fold': {
    display: 'inline-flex', gap: '2ch', alignItems: 'baseline', maxWidth: '100%', boxSizing: 'border-box', cursor: 'pointer',
    margin: '0', padding: '0 0.5ch', border: 'none', borderRadius: '3px', fontFamily: 'inherit', fontSize: 'inherit', verticalAlign: 'baseline',
  },
  '&light .cm-foldPlaceholder.cm-bib-fold': { backgroundColor: 'var(--ed-fold-background, rgba(47, 111, 222, 0.07))', color: 'var(--fg, #1c1c1e)' },
  '&dark .cm-foldPlaceholder.cm-bib-fold': { backgroundColor: 'var(--ed-fold-background, rgba(121, 184, 255, 0.10))', color: 'var(--fg, #e6e6e6)' },
  '.cm-bib-fold > span': { flex: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'pre' },
  // the title takes what is left of the line, cut short with an ellipsis: allowed to wrap but
  // shown as one line, so that it never makes the editor's content wider than the editor
  '.cm-bib-fold > .cm-bib-fold-title': {
    flex: '0 1 auto', minWidth: '0', whiteSpace: 'normal', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: '1',
  },
  '&light .cm-bib-fold-key': { color: 'var(--syn-label, #0b7a75)', fontWeight: '600' },
  '&dark .cm-bib-fold-key': { color: 'var(--syn-label, #56d4bc)', fontWeight: '600' },
  '&light .cm-bib-fold-year, &light .cm-bib-fold-head': { color: 'var(--syn-comment, #6a737d)' },
  '&dark .cm-bib-fold-year, &dark .cm-bib-fold-head': { color: 'var(--syn-comment, #8b949e)' },
  '.cm-bib-fold-title': { fontStyle: 'italic' },
});

/** The top-level entries of the tree spanning more than one line. */
export function multiLineEntries(state: EditorState): Array<{ from: number; to: number }> {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000) ?? syntaxTree(state);
  const out: Array<{ from: number; to: number }> = [];
  const c = tree.cursor();
  if (!c.firstChild()) return out;
  do {
    if (c.name === 'Entry' && state.doc.lineAt(c.from).number < state.doc.lineAt(c.to).number) out.push({ from: c.from, to: c.to });
  } while (c.nextSibling());
  return out;
}

/** View → Fold All Entries: every entry shows as its one-line summary. A cursor inside one goes to its start. */
export const foldAllEntries: Command = (view) => {
  const state = view.state;
  if (!isBibState(state)) return false;
  const folded = foldedRanges(state);
  const ranges = multiLineEntries(state);
  const effects = [];
  for (const r of ranges) {
    let exists = false;
    folded.between(r.from, r.from, (a, b) => {
      if (a === r.from && b === r.to) exists = true;
    });
    if (!exists) effects.push(foldEffect.of(r));
  }
  if (effects.length === 0) return ranges.length > 0;
  const head = state.selection.main.head;
  const inside = ranges.find((r) => r.from < head && head < r.to);
  view.dispatch({ effects, ...(inside ? { selection: EditorSelection.cursor(inside.from) } : {}) });
  return true;
};

/** View → Unfold All Entries. */
export const unfoldAllEntries: Command = (view) => isBibState(view.state) && (unfoldAll(view) || true);

/** A cursor put inside a folded entry (the Outline, Find, Go to Line) unfolds it. */
const unfoldAtCursor = EditorState.transactionExtender.of((tr) => {
  if (!tr.selection) return null;
  const folded = foldedRanges(tr.startState);
  if (folded.size === 0) return null;
  const mapped = tr.docChanged ? folded.map(tr.changes) : folded;
  const effects: ReturnType<typeof unfoldEffect.of>[] = [];
  for (const r of tr.selection.ranges) {
    mapped.between(r.head, r.head, (from, to) => {
      if (from < r.head && r.head < to) effects.push(unfoldEffect.of({ from, to }));
    });
  }
  return effects.length ? { effects } : null;
});

// ---------------------------------------------------------------- Return after the key

const HEAD_LINE = /^\s*@\s*[A-Za-z][^\s{(]*\s*[{(][^,]*,\s*$/;
const FIELD_LINE = /^([ \t]+)[A-Za-z][\w:.+-]*\s*=/;

/** The indentation of field lines near `line`: the file's own (two spaces when it has none). */
function fieldIndent(doc: Text, line: number): string {
  for (let n = line + 1; n <= Math.min(doc.lines, line + 50); n++) {
    const m = FIELD_LINE.exec(doc.line(n).text);
    if (m) return m[1]!;
  }
  for (let n = line - 1; n >= Math.max(1, line - 400); n--) {
    const m = FIELD_LINE.exec(doc.line(n).text);
    if (m) return m[1]!;
  }
  return '  ';
}

/**
 * Return at the end of `@type{key,`: the new line is indented as the file's fields are; before
 * the `}` that typing `{` closed, that `}` goes to a line of its own below. Elsewhere the usual
 * Return.
 */
export const bibNewline: Command = (view) => {
  const { state } = view;
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  const rest = line.text.slice(pos - line.from).trim();
  if (!HEAD_LINE.test(line.text.slice(0, pos - line.from)) || (rest !== '' && rest !== '}' && rest !== ')')) return false;
  const indent = fieldIndent(state.doc, line.number);
  const first = '\n' + indent;
  const insert = rest === '' ? first : `${first}\n${/^[ \t]*/.exec(line.text)![0]}${rest}`;
  view.dispatch({ changes: { from: pos, to: line.to, insert }, selection: EditorSelection.cursor(pos + first.length), scrollIntoView: true, userEvent: 'input' });
  return true;
};

// ---------------------------------------------------------------- the extension

/** Why hard wrap leaves a `.bib` alone (the editor header's tooltip). */
export const BIB_WRAP_REASON = 'a .bib file keeps its lines as they are';

/**
 * Everything a `.bib` buffer has in place of the LaTeX language: the BibTeX language and its
 * colours, bracket matching, folding with summaries, Return after the key, and hard wrap
 * off (the wrap settings' facet takes the last value: `Prec.lowest` puts this one last).
 */
export function bibtex(): Extension {
  return [
    new LanguageSupport(bibLanguage),
    syntaxHighlighting(bibHighlightStyle),
    syntaxHighlighting(bibHighlightStyleDark),
    syntaxHighlighting(bibClasses),
    bracketMatching(),
    codeFolding({ preparePlaceholder: prepare, placeholderDOM: placeholder }),
    foldGutter(),
    foldTheme,
    unfoldAtCursor,
    keymap.of(foldKeymap),
    Prec.high(keymap.of([{ key: 'Enter', run: bibNewline }])),
    Prec.lowest(wrapSettings.of({ mode: 'soft' })),
    wrapPaused.of(BIB_WRAP_REASON),
    bibFile.of(true),
    // templates, the key made at a template's end, pastes laid out (bib/write.ts)
    bibWriting(),
  ];
}

/** Whether a state is a `.bib` buffer's. */
export const bibFile = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

export function isBibState(state: EditorState): boolean {
  return state.facet(bibFile);
}
