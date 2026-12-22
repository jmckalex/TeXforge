/**
 * Formatted text as LaTeX (docs/09 §7, "Formatted text as LaTeX"). Text copied in Word, Google
 * Docs, Pages, TextEdit or a web page, pasted into a LaTeX source, becomes LaTeX: rich-read.ts
 * reads the clipboard's HTML (macOS hands RTF over as HTML too), rich-write.ts writes the LaTeX,
 * and this file puts it in the document.
 *
 * - Where: in the body, paragraphs, lists, quotations, tables (Paste as Table's) and headings as
 *   `\section`… at the level of the section the cursor is in (its sibling); inside an environment,
 *   headings are bold paragraphs, and inside a float or a box a table is the tabular alone; in a
 *   command's argument or a table's cell, one line of text. In mathematics, verbatim text, a
 *   comment, the preamble or a picture, the ordinary paste.
 * - The text is laid out as hard wrap lays out text (`formatText` with the file's settings; none
 *   in soft mode) at the indentation of the cursor's line, and pasted as a paste (`input.paste`),
 *   so the fill joins it to the text around it. One undo step.
 * - A table needs booktabs: added to the preamble as Paste as Table adds it. Links need hyperref
 *   (`\url` also url): the notice says so when the document does not load it, and adds nothing
 *   (hyperref wants its place in the preamble).
 * - The notice (when something more than characters was converted) says what was made and what
 *   was left out (pictures, equations, comments, tracked changes), and offers Paste as Text.
 *
 * The automatic conversion follows `editor.pasteRichText`; a table alone on the clipboard is Paste
 * as Table's (and `editor.pasteTables`'), and program code (monospaced throughout) or text that
 * is LaTeX already is pasted as it is. Edit → Paste as LaTeX converts whatever the clipboard
 * holds, plain text too (its characters); Paste and Match Style pastes the text.
 */

import { isolateHistory, undo } from '@codemirror/commands';
import { ChangeSet, EditorSelection, Facet, StateEffect, StateField, type ChangeSpec, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { formatText } from '@texforge/wrap';
import { packagesLoaded, usepackageChange } from '../insert.ts';
import { contextFactsAt } from '../snippets/tex-context.ts';
import { wrapSettings } from '../wrap.ts';
import { settledPosition, type ImageNotice } from './images.ts';
import { addMissing, indentUnit, plainPaste, TABULAR_ENVS, TEX_SOURCE, type TableHost } from './paste-table.ts';
import { readRich, type RichDoc } from './rich-read.ts';
import { plainLatex, richLatex, type RichCounts, type RichLatex } from './rich-write.ts';
import { clipboardTable, type ClipboardData } from './table-read.ts';

/** The notice of a paste converted (one at a time). */
export const RICH_NOTICE = 'assist-rich';

const FLOAT_OR_BOX = /^(?:table\*?|figure\*?|sidewaystable|sidewaysfigure|wraptable|wrapfigure|subtable|subfigure|SCtable|SCfigure|margintable|marginfigure|threeparttable|minipage|adjustbox|tcolorbox|center|parbox|boxedminipage|framed|mdframed)$/;
const PICTURES = /^(?:tikzpicture|scope|axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis|groupplot|pspicture|picture|filecontents\*?|tabbing)$/;
/** Environments that are the document's top level. */
const TOP = /^(?:document)$/;

export type RichPlace =
  | { kind: 'none'; reason: string }
  /** One line: a command's argument or a table's cell. */
  | { kind: 'inline' }
  /** Paragraphs and the rest; `top`: not inside an environment (headings may be sections); `box`: a float or a box. */
  | { kind: 'blocks'; top: boolean; box: boolean };

/** What formatted text pasted at `pos` becomes (or why it is pasted as it is). */
export function richPlace(state: EditorState, pos: number): RichPlace {
  const f = contextFactsAt(state, pos);
  if (f.comment) return { kind: 'none', reason: 'the cursor is in a comment' };
  if (f.verbatim) return { kind: 'none', reason: 'the cursor is in verbatim text' };
  if (f.math) return { kind: 'none', reason: 'the cursor is in mathematics' };
  if (f.preamble) return { kind: 'none', reason: 'the cursor is in the preamble' };
  const envs = f.envs.filter((e) => !TOP.test(e));
  for (const env of envs) if (PICTURES.test(env)) return { kind: 'none', reason: `the cursor is in a ${env}` };
  if (f.arg !== null) return { kind: 'inline' };
  for (const env of envs) {
    if (TABULAR_ENVS.test(env)) return { kind: 'inline' };
    if (FLOAT_OR_BOX.test(env)) return { kind: 'blocks', top: false, box: true };
  }
  return { kind: 'blocks', top: envs.length === 0, box: false };
}

const LEVELS: Record<string, number> = { part: -1, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };

/**
 * The level of a pasted top heading at `pos`: the level of the last sectioning command before it
 * (a sibling of the section the cursor is in; after `\chapter` or `\part`, `\section`), else
 * `\section` (1).
 */
export function headingLevelAt(state: EditorState, pos: number): number {
  const text = state.sliceDoc(0, pos).replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');
  let last: number | null = null;
  const re = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\b\*?\s*[[{]/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) last = LEVELS[m[1]!]!;
  return last === null ? 1 : Math.max(1, last);
}

// ---------------------------------------------------------------- the record Paste as Text uses

interface RichRecord {
  id: number;
  from: number;
  to: number;
  /** What was inserted there (read from the document once the transaction, hard wrap's changes included, is done). */
  text: string;
  /** The clipboard's text. */
  plain: string;
  edits: number;
}

const setRichRecord = StateEffect.define<RichRecord | null>({
  map: (r, m) => (r ? { ...r, from: m.mapPos(r.from, -1), to: m.mapPos(r.to, 1) } : null),
});

/** The last converted paste of this file's state, for its notice's Paste as Text. */
export const richRecord = StateField.define<RichRecord | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setRichRecord)) return e.value ? { ...e.value, text: tr.newDoc.sliceString(e.value.from, e.value.to) } : null;
    if (!value || !tr.docChanged) return value;
    return { ...value, from: tr.changes.mapPos(value.from, 1), to: tr.changes.mapPos(value.to, -1), edits: value.edits + 1 };
  },
});

let pastes = 0;

// ---------------------------------------------------------------- the transaction

export interface RichPasteOptions {
  /** The clipboard's text, for Paste as Text. */
  plain: string;
  /** This file is the document's main file (absent: when it has a `\documentclass`). */
  mainHere?: boolean;
  /** Whether a label is in use in the document (besides this file, which is looked at here). */
  labelTaken?(label: string): boolean;
}

export interface RichPaste {
  tr: Transaction;
  latex: RichLatex;
  place: Exclude<RichPlace, { kind: 'none' }>;
  /** Packages added to this file's preamble in the same transaction. */
  added: string[];
  /** Needed, not loaded here, not added here. */
  missing: string[];
  id: number;
}

const width = (s: string, tab: number): number => {
  let n = 0;
  for (const c of s) n = c === '\t' ? n + tab - (n % tab) : n + 1;
  return n;
};

/**
 * The transaction pasting `doc` (or, when it is a string, plain text whose characters are made
 * LaTeX's) over the main selection: one undo step, a paste for hard wrap. `{ none }` when the place
 * takes no conversion, or there is nothing to paste.
 */
export function richPaste(state: EditorState, doc: RichDoc | string, o: RichPasteOptions): RichPaste | { none: string; place?: true } {
  const sel = state.selection.main;
  const place = richPlace(state, sel.from);
  if (place.kind === 'none') return { none: place.reason, place: true };
  const base = sel.empty ? state : state.update({ changes: { from: sel.from, to: sel.to } }).state;
  const s = base.facet(wrapSettings);
  const unit = indentUnit(base);
  const docText = base.doc.toString();
  const latex: RichLatex =
    typeof doc === 'string'
      ? { text: plainLatex(doc), inline: !/\n/.test(doc.trim()), startsWithText: true, endsWithText: true, packages: [], counts: { footnotes: 0, links: 0, urls: 0, lists: 0, tables: 0, headings: 0, quotes: 0, math: 0, styles: 0 } }
      : richLatex(doc, {
          unit,
          itemIndent: s.itemIndent,
          inline: place.kind === 'inline',
          headingLevel: place.kind === 'blocks' && place.top ? headingLevelAt(base, sel.from) : null,
          tables: place.kind === 'inline' ? 'text' : place.box ? 'tabular' : 'table',
          tabWidth: s.tabWidth,
          column: s.column,
          labelTaken: (l) => docText.includes(`\\label{${l}}`) || (o.labelTaken?.(l) ?? false),
        });
  if (latex.text.trim() === '') return { none: 'the clipboard holds no text' };

  const at = sel.empty && !latex.inline ? settledPosition(base, sel.from) : sel.from;
  const line = base.doc.lineAt(at);
  const indent = /^[ \t]*/.exec(line.text)![0];
  const before = base.sliceDoc(line.from, at);
  const after = base.sliceDoc(at, line.to);
  // laid out as hard wrap lays out text (soft: as written), at the line's indentation
  let body = latex.text;
  if (!latex.inline && s.mode !== 'soft') body = formatText(body, { ...s, column: Math.max(30, s.column - width(indent, s.tabWidth)) });
  body = body.split('\n').map((l, k) => (k === 0 || l === '' ? l : indent + l)).join('\n');

  let from = at;
  let to = at;
  let prefix = '';
  let suffix = '';
  if (!latex.inline) {
    if (before.trim() === '') {
      // from the line's start, at its indentation
      [from, prefix] = [line.from, indent];
      // at a line's start: what the line holds goes on after the paste, on a line of its own
      if (after.trim() !== '') [to, suffix] = [at + (after.length - after.trimStart().length), '\n' + indent];
      else {
        to = line.to;
        // on an empty line between paragraphs: a blank line between them and the paste (not by \begin or \end)
        const text = (n: number): string | null => (n >= 1 && n <= base.doc.lines ? base.doc.line(n).text : null);
        const apart = (t: string | null): boolean => t !== null && t.trim() !== '' && !/^\s*\\(?:begin|end)\s*\{/.test(t);
        if (apart(text(line.number - 1))) prefix = '\n' + prefix;
        if (apart(text(line.number + 1))) suffix = '\n';
      }
    } else {
      if (!latex.startsWithText) [from, prefix] = [line.from + before.trimEnd().length, '\n' + indent];
      if (after.trim() === '') to = line.to;
      else if (!latex.endsWithText) [to, suffix] = [at + (after.length - after.trimStart().length), '\n' + indent];
    }
  }
  const insert = prefix + body + suffix;

  // the packages a table needs: in this file's preamble, in the same transaction, when it is the main file
  const loaded = packagesLoaded(docText);
  const wanted = latex.packages.filter((p) => !loaded.has(p));
  const changes: ChangeSpec[] = [];
  const added: string[] = [];
  const mainHere = o.mainHere ?? /^[ \t]*\\documentclass\b/m.test(docText);
  if (mainHere) {
    for (const p of wanted) {
      const c = usepackageChange(docText, p);
      if (c && c.from <= from) {
        changes.push({ from: c.from, insert: c.insert });
        added.push(p);
      }
    }
  }
  changes.push({ from, to, insert });
  const set = ChangeSet.of(changes, base.doc.length);
  const start = set.mapPos(from, -1);
  const end = start + insert.length;
  const id = ++pastes;
  const effects = setRichRecord.of({ id, from: start, to: end, text: '', plain: o.plain, edits: 0 });
  const common = { userEvent: 'input.paste', annotations: isolateHistory.of('full'), scrollIntoView: true, effects };
  const selection = EditorSelection.cursor(end - suffix.length);
  const tr = sel.empty
    ? state.update({ changes: set, selection, ...common })
    : state.update({ changes: { from: sel.from, to: sel.to } }, { changes: set, selection, sequential: true, ...common });
  return { tr, latex, place, added, missing: wanted.filter((p) => !added.includes(p)), id };
}

// ---------------------------------------------------------------- what the notice says

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What a conversion made: "2 footnotes, a list and a link". */
export function madeOf(c: RichCounts): string {
  const parts: string[] = [];
  if (c.headings) parts.push(plural(c.headings, 'heading'));
  if (c.footnotes) parts.push(plural(c.footnotes, 'footnote'));
  if (c.lists) parts.push(plural(c.lists, 'list'));
  if (c.quotes) parts.push(plural(c.quotes, 'quotation'));
  if (c.tables) parts.push(plural(c.tables, 'table'));
  if (c.links + c.urls) parts.push(plural(c.links + c.urls, 'link'));
  if (c.math) parts.push(plural(c.math, 'formula', 'formulas'));
  if (parts.length === 0) return '';
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** What was left out, for the notice: pictures, equations, comments; tracked changes taken as accepted. */
export function droppedOf(doc: RichDoc): string[] {
  const d = doc.dropped;
  const out: string[] = [];
  const left: string[] = [];
  if (d.images) left.push(plural(d.images, 'picture'));
  if (d.equations) left.push(plural(d.equations, 'equation'));
  if (d.comments) left.push(plural(d.comments, 'comment'));
  if (left.length > 0) out.push(`Left out: ${left.join(', ')}${d.equations ? ' (equations need typing in LaTeX)' : ''}.`);
  if (d.insertions || d.deletions) out.push('Tracked changes taken as accepted: insertions kept, deletions left out.');
  return out;
}

// ---------------------------------------------------------------- the DOM side

/** What the pane gives the paste handler and the command, besides Paste as Table's host. */
export interface RichHost extends TableHost {
  /** Paste converts formatted text by itself (`editor.pasteRichText`). */
  richAuto(): boolean;
  /** Whether the document defines a command (the engine's list of names); null when not known. */
  defined?(name: string): boolean | null;
  /** The main file's text, when it is open and is another file than the one shown. */
  mainText?(): string | null;
  /** Whether a label is used in another open file. */
  labelTaken?(label: string): boolean;
}

export const richHost = Facet.define<() => RichHost | null, (() => RichHost | null) | null>({ combine: (v) => v[0] ?? null });

/** Whether the document can link: hyperref (for `\href`; `\url` also url or xurl). Null when not known. */
function canLink(state: EditorState, h: RichHost | null, urlOnly: boolean): boolean | null {
  const engine = h?.defined?.(urlOnly ? 'url' : 'href') ?? null;
  if (engine !== null) return engine;
  const own = state.doc.toString();
  const text = /^[ \t]*\\documentclass\b/m.test(own) ? own : (h?.mainText?.() ?? null);
  if (text === null) return null;
  const p = packagesLoaded(text);
  return p.has('hyperref') || (urlOnly && (p.has('url') || p.has('xurl')));
}

/** Text that is LaTeX already (a command with an argument, an environment, `\\` line ends, mathematics with commands). */
const LATEX_LIKE = /\\[A-Za-z@]+\*?\s*[{[]|\\begin\s*\{|\\\\\s*$|\$[^$\n]*[\\^_][^$\n]*\$/m;

/**
 * Paste the clipboard's formatted text as LaTeX in the view: true when it did. `explicit`: Paste
 * as LaTeX (plain text too, code too; the reason it did not goes to `report`).
 */
export function pasteRich(view: EditorView, data: ClipboardData, h: RichHost | null, explicit: boolean, report?: (why: string) => void): boolean {
  const state = view.state;
  if (state.readOnly || state.selection.ranges.length !== 1) {
    report?.(state.readOnly ? 'the file cannot be changed' : 'there are several cursors');
    return false;
  }
  const html = data.html ?? '';
  const doc = html.trim() !== '' ? readRich(html) : null;
  const plain = data.text || doc?.plain || '';
  if (!explicit) {
    if (!doc || doc.code || LATEX_LIKE.test(plain)) return false;
  }
  const what: RichDoc | string = doc && doc.blocks.length > 0 ? doc : plain;
  if (what === '') {
    report?.('the clipboard holds no text');
    return false;
  }
  const main = h?.main() ?? null;
  const file = h?.file() ?? null;
  const p = richPaste(state, what, {
    plain,
    ...(main !== null && file !== null ? { mainHere: main === file } : {}),
    ...(h?.labelTaken ? { labelTaken: (l: string) => h.labelTaken!(l) } : {}),
  });
  if ('none' in p) {
    // Paste as LaTeX where LaTeX text cannot go (verbatim, a comment, mathematics): the text as it is
    if (explicit && p.place && plainPaste(view, plain)) {
      view.focus();
      h?.notify({ id: RICH_NOTICE, tone: 'info', text: 'Pasted as text', detail: `Not converted: ${p.none}.`, timeoutMs: 6000 });
      return true;
    }
    report?.(p.none);
    return false;
  }
  const c = p.latex.counts;
  const dropped = typeof what === 'string' ? [] : droppedOf(what);
  const structural = c.footnotes + c.links + c.urls + c.lists + c.tables + c.headings + c.quotes + c.math + c.styles > 0 || dropped.length > 0;
  // automatic, and nothing but characters to convert, the same as the text: the ordinary paste
  if (!explicit && !structural && p.latex.text.replace(/\s+/g, ' ').trim() === plain.replace(/\s+/g, ' ').trim()) return false;
  view.dispatch(p.tr);
  view.focus();
  if (!h || (!explicit && !structural)) return true;
  const notes: string[] = [];
  const made = madeOf(c);
  if (made) notes.push(`Made ${made}.`);
  if (p.added.length > 0) notes.push(`Added ${p.added.map((x) => `\\usepackage{${x}}`).join(' and ')} to the preamble; Undo takes ${p.added.length > 1 ? 'them' : 'it'} away with the paste.`);
  notes.push(...dropped);
  if (c.links > 0 || c.urls > 0) {
    const ok = canLink(state, h, c.links === 0);
    if (ok === false) notes.push(c.links > 0 ? 'Links need hyperref: the document does not load it (\\usepackage{hyperref}, last in the preamble).' : '\\url needs the url package or hyperref: the document loads neither.');
  }
  const show = (extra: string[] = []): void => {
    const detail = [...notes, ...extra].join(' ');
    h.notify({
      id: RICH_NOTICE,
      tone: 'info',
      text: 'Pasted as LaTeX',
      ...(detail ? { detail } : {}),
      actions: [{ label: 'Paste as Text', run: () => pasteRichAsText(view, p.id, h), testId: 'paste-rich-text' }],
      timeoutMs: 15000,
    });
  };
  show();
  if (p.missing.length > 0) void addMissing(p.missing, h, main === null || file === null || main === file).then((extra) => show(extra));
  return true;
}

/**
 * The notice's Paste as Text: the clipboard's text in the place of the LaTeX, as an ordinary paste
 * would have put it (straight after the paste, Undo and the paste again; after other edits, the
 * LaTeX replaced if it is as it was inserted).
 */
export function pasteRichAsText(view: EditorView, id: number, h?: Pick<TableHost, 'notify'> | null): boolean {
  const r = view.state.field(richRecord, false);
  const tell = (n: Omit<ImageNotice, 'id'>): void => h?.notify({ id: RICH_NOTICE, ...n });
  if (!r || r.id !== id) {
    tell({ tone: 'warning', text: 'Paste as Text: the pasted text is not in the file shown.', timeoutMs: 6000 });
    return false;
  }
  if (r.edits === 0 && undo(view)) {
    plainPaste(view, r.plain);
    view.dispatch({ effects: setRichRecord.of(null) });
    tell({ tone: 'info', text: 'Pasted as text', timeoutMs: 3000 });
    return true;
  }
  if (view.state.sliceDoc(r.from, r.to) !== r.text) {
    tell({ tone: 'warning', text: 'Paste as Text: the pasted text has been changed since; it is left as it is.', timeoutMs: 8000 });
    return false;
  }
  const text = view.state.toText(r.plain);
  view.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: EditorSelection.cursor(r.from + text.length), userEvent: 'input.paste', scrollIntoView: true, effects: setRichRecord.of(null) });
  tell({ tone: 'info', text: 'Pasted as text', timeoutMs: 3000 });
  return true;
}

/** The paste handler: formatted text on the clipboard, in a LaTeX source, becomes LaTeX (after Paste as Table's handler, which takes tables). */
function pasteHandler(host: () => RichHost | null) {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const h = host();
      const data = event.clipboardData;
      if (!h || !data || !h.richAuto() || !TEX_SOURCE.test(h.file() ?? '')) return false;
      const html = data.getData('text/html') ?? '';
      if (html.trim() === '') return false;
      const text = data.getData('text/plain') ?? '';
      // a table alone is Paste as Table's (here when it is off, or the place takes no table)
      if (clipboardTable({ html, text })) return false;
      if (!pasteRich(view, { html, text }, h, false)) return false;
      event.preventDefault();
      return true;
    },
  });
}

/** The extensions: the handler, the record Paste as Text reads, the host for the command. */
export function richPasting(host: () => RichHost | null): Extension {
  return [pasteHandler(host), richRecord, richHost.of(host)];
}

// ---------------------------------------------------------------- the command

/** Paste as LaTeX (`edit.paste-latex`): the clipboard's formatted text, or its plain text, as LaTeX, wherever LaTeX text may go. */
export function pasteLatexCommand(view: EditorView): boolean {
  const h = view.state.facet(richHost)?.() ?? null;
  if (!h?.clipboard) return false;
  void h.clipboard().then((data) => {
    const ok = pasteRich(view, data, h, true, (why) => h.notify({ id: RICH_NOTICE, tone: 'warning', text: `Paste as LaTeX: ${why}.`, timeoutMs: 8000 }));
    if (!ok) view.focus();
  });
  return true;
}
