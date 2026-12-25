/**
 * The editor's configuration: CodeMirror's basics, the LaTeX language, pairs, completion, hard
 * wrap, long lines on screen and diagnostics, with compartments for what changes at run time
 * (wrap settings, keymap, font size).
 */

import { defaultKeymap, history, historyKeymap, indentLess, indentMore, selectDocEnd, selectDocStart } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { gotoLine, highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import {
  crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars,
  keymap, lineNumbers, rectangularSelection, type Command, type KeyBinding,
} from '@codemirror/view';
import { emacs } from '@replit/codemirror-emacs';
import { getCM, vim } from '@replit/codemirror-vim';
import type { WrapSettings } from '@texforge/wrap';
import type { CompletionData } from './completion.ts';
import { assistExtensions, type AssistOptions } from './assist/index.ts';
import { diagnosticsExtension } from './diagnostics.ts';
import { latex } from './latex.ts';
import { bibtex } from './bib/editor.ts';
import { context } from './context.ts';
import { metafont } from './metafont/index.ts';
import { metapost } from './metapost/index.ts';
import { postscript } from './postscript/index.ts';
import { codeHighlighting } from './code.ts';
import { pairs } from './pairs.ts';
import { hardWrap, reindentLines, rewrapSelection, wrapRuler, wrapSettings, wrapToWindow } from './wrap.ts';
import { columnWidth, scaleText, textFit } from './column-width.ts';
import { screenWrap } from './soft-wrap.ts';
import { goToLine, goToLineSupport } from './goto-line.ts';
import { pictureLinkExtensions } from './picture-link.ts';
import { tableLinkExtensions } from './table-link.ts';
import { outsideEditExtensions } from './outside-edit.ts';
import { insertSupport } from './insert.ts';
import { snippetSupport } from './snippets/editor.ts';
import { inputGuard } from './input-guard.ts';
import { withoutKeys } from './released-keys.ts';
import { followAppearance } from './appearance.ts';
import { referencePreviewCompartment, referencePreviews } from './ref-preview.ts';
import { commandHovers } from './assist/engine-names.ts';

export type KeymapName = 'default' | 'emacs' | 'vim';

export interface EditorOptions {
  wrap: Partial<WrapSettings>;
  keymap: KeymapName;
  fontSize: number;
  fontFamily?: string;
  completion: CompletionData;
  ruler?: boolean;
  /** Wrap to Window Width, and Scale Text to Editor Width (the settings of the same names). */
  wrapToWindow?: boolean;
  scaleText?: boolean;
  /** CodeMirror keys the app's command registry takes on purpose: taken out of the base keymap (released-keys.ts). */
  released?: readonly string[];
  /** Editing assistance (assist/): the project's labels, bibliographies and environments; typewriter mode. */
  assist?: AssistOptions;
  /** Hover previews of references and citations (ref-preview.ts). Default on. */
  referencePreviews?: boolean;
  /** Tab re-indents the line, as AUCTeX's does (`tabKey`); off, Tab indents by a unit. Default on. */
  tabReindents?: boolean;
  /**
   * The buffer's language: LaTeX (default), BibTeX for a `.bib` file (bib/editor.ts: no hard wrap
   * there), ConTeXt (context.ts), or MetaPost, Metafont or PostScript for a graphics file (docs/21:
   * metapost/, metafont/, postscript/).
   */
  language?: EditorLanguage;
}

export type EditorLanguage = 'latex' | 'bibtex' | 'context' | 'metapost' | 'metafont' | 'postscript';

/**
 * The language of a file by its name (pane.ts); `latex` for a TeX file, which the pane turns into
 * ConTeXt when the document is typeset with ConTeXt.
 */
export function languageOfFile(file: string): EditorLanguage {
  if (/\.bib$/i.test(file)) return 'bibtex';
  if (/\.mp$/i.test(file)) return 'metapost';
  if (/\.mf$/i.test(file)) return 'metafont';
  if (/\.(?:ps|eps|epsf|epsi)$/i.test(file)) return 'postscript';
  if (/\.(?:mkxl|mkiv|mkvi|mkii)$/i.test(file)) return 'context';
  return 'latex';
}

/** A language's own extensions: TeX's pairs only for TeX and BibTeX; a TeX file's language in its compartment. */
function languageExtensions(language: EditorLanguage | undefined): Extension {
  switch (language) {
    case 'bibtex':
      return [bibtex(), pairs()];
    case 'metapost':
      return metapost();
    case 'metafont':
      return metafont();
    case 'postscript':
      return postscript();
    default:
      // program code in minted and listings coloured as minted colours it in the PDF (texLanguage);
      // ConTeXt's colours its MetaPost and Lua itself (context.ts)
      return [languageCompartment.of(texLanguage(language === 'context' ? 'context' : 'latex')), pairs()];
  }
}

export const wrapCompartment = new Compartment();
export const wrapToWindowCompartment = new Compartment();
export const scaleTextCompartment = new Compartment();
export const keymapCompartment = new Compartment();
export const themeCompartment = new Compartment();
export const baseKeymapCompartment = new Compartment();
/** A TeX file's language: LaTeX's, or ConTeXt's for a document typeset with ConTeXt (Pane.setTexLanguage). */
export const languageCompartment = new Compartment();

/** The view to the start or the end of the document; the cursor stays where it is. */
export const scrollToEdge = (end: boolean): Command => (view) => {
  view.dispatch({ effects: EditorView.scrollIntoView(end ? view.state.doc.length : 0, { y: end ? 'end' : 'start' }) });
  return true;
};

/**
 * Home and End on a Mac do what they do in TextEdit and Safari: the view goes to the top or the
 * bottom of the file and the cursor stays where it was (typing brings the view back to it); with
 * Shift, the selection is extended to the start or the end. Elsewhere they keep CodeMirror's
 * meaning (the start and end of the line).
 */
const MAC_HOME_END: readonly KeyBinding[] = [
  { mac: 'Home', run: scrollToEdge(false), shift: selectDocStart, preventDefault: true },
  { mac: 'End', run: scrollToEdge(true), shift: selectDocEnd, preventDefault: true },
];

/** Vim's normal or visual mode (not insert mode), where Tab keeps its old meaning. */
function vimCommandMode(view: EditorView): boolean {
  const v = getCM(view)?.state.vim;
  return v !== null && v !== undefined && !v.insertMode;
}

/**
 * Tab (docs/09 §6). With `reindent`, as AUCTeX's `indent-for-tab-command`: the line, or each
 * line of the selection, gets the wrap engine's indentation (`reindentLines`), and where the
 * engine leaves every line alone (verbatim, protected, hard wrap off) Tab indents by a unit, as
 * before; in Vim's normal and visual modes too. Without, CodeMirror's `indentWithTab`. Shift-Tab
 * indents less either way. Fields, snippets and the emulations bind Tab at a higher precedence
 * and come first.
 */
export function tabKey(reindent: boolean): KeyBinding {
  const run: Command = reindent ? (view) => (!vimCommandMode(view) && reindentLines(view)) || indentMore(view) : indentMore;
  return { key: 'Tab', run, shift: indentLess };
}

/** CodeMirror's default, history and search keys and the editor's own, without the `released` ones. */
export function baseKeymap(released: readonly string[] = [], tabReindents = true): Extension {
  // ⌥⌘G opens the editor's own Go to Line (goto-line.ts), not CodeMirror's bar at the foot
  const searchKeys = searchKeymap.map((b) => (b.run === gotoLine ? { ...b, run: goToLine } : b));
  return keymap.of(withoutKeys([...MAC_HOME_END, ...defaultKeymap, ...historyKeymap, ...searchKeys, tabKey(tabReindents), { key: 'Mod-Alt-q', run: rewrapSelection }], released));
}

export function keymapExtension(name: KeymapName): Extension {
  // the emulations go first: their keys win over the default ones
  if (name === 'vim') return Prec.highest(vim());
  if (name === 'emacs') return Prec.highest(emacs());
  return [];
}

export function wrapExtension(settings: Partial<WrapSettings>, ruler = true): Extension {
  return [wrapSettings.of(settings), wrapRuler.of(ruler), indentUnit.of(settings.indentStyle === 'tab' ? '\t' : ' '.repeat(Math.max(1, settings.indent ?? 2)))];
}

/** The source text's size, and its font family ('' or absent: the app's monospace). */
export function fontTheme(fontSize: number, fontFamily = ''): Extension {
  return EditorView.theme({
    '&': { fontSize: `${fontSize}px` },
    // one class more than the base theme's rule, so that it wins
    ...(fontFamily ? { '&.cm-editor .cm-scroller': { fontFamily } } : {}),
  });
}

const baseTheme = EditorView.theme({
  '&': { flex: '1 1 0', minHeight: '0', backgroundColor: 'var(--bg-pane, #fff)', color: 'var(--fg, #1c1c1e)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: "var(--mono, ui-monospace, Menlo, monospace)", lineHeight: '1.5' },
  '.cm-gutters': { backgroundColor: 'var(--ed-gutter, var(--bg-pane, #fff))', color: 'var(--ed-line-number, var(--muted, #6b6b70))', borderRight: '1px solid var(--line, #d4d4d1)' },
  // an outline for a theme's line border: a box shadow would replace the rewrap mark's (wrap.ts)
  '.cm-activeLine': { backgroundColor: 'var(--ed-active-line, color-mix(in srgb, var(--accent, #2f6fde) 6%, transparent))', outline: '1px solid var(--ed-active-line-border, transparent)', outlineOffset: '-1px' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--ed-active-line, color-mix(in srgb, var(--accent, #2f6fde) 10%, transparent))', color: 'var(--ed-line-number-active, var(--muted, #6b6b70))' },
  '.cm-content': { caretColor: 'var(--ed-cursor, var(--fg, #1c1c1e))' },
  // CodeMirror's own tooltips (completion) and panels (the find bar) in the app's colours: its
  // defaults are light whatever the appearance, under the editor's text colour, which in dark is light
  '.cm-tooltip': { backgroundColor: 'var(--ed-tooltip, var(--bg-pane, #fff))', color: 'var(--ed-tooltip-fg, var(--fg, #1c1c1e))', border: '1px solid var(--ed-tooltip-border, var(--line, #d4d4d1))', borderRadius: '5px', boxShadow: '0 4px 14px var(--shadow, rgba(0, 0, 0, 0.18))', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete': { backgroundColor: 'var(--ed-completion, var(--bg-pane, #fff))', color: 'var(--ed-completion-fg, var(--fg, #1c1c1e))', borderColor: 'var(--ed-completion-border, var(--line, #d4d4d1))' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--ed-list-selection, var(--accent, #2f6fde))', color: 'var(--ed-list-selection-fg, #fff)' },
  '.cm-panels': { backgroundColor: 'var(--ed-panel, var(--bg, #f5f5f4))', color: 'var(--ed-panel-fg, var(--fg, #1c1c1e))' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--line, #d4d4d1)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--line, #d4d4d1)' },
  '.cm-textfield': { backgroundColor: 'var(--ed-input, var(--bg-pane, #fff))', color: 'var(--ed-input-fg, var(--fg, #1c1c1e))', border: '1px solid var(--ed-input-border, var(--line, #d4d4d1))', borderRadius: '4px' },
  // the ring round the search panel's field: a colour theme's, else the system's as Chromium draws it
  '.cm-textfield:focus-visible': { outlineColor: 'var(--ed-focus-ring, -webkit-focus-ring-color)' },
  // the find bar's two fields: CodeMirror draws them at 70% of the editor's text, about twenty
  // characters wide; larger and wider, so that a search or its replacement can be read whole
  '.cm-panel.cm-search .cm-textfield': { fontSize: '90%', width: '26em', maxWidth: 'calc(100% - 2em)', padding: '.3em .6em', boxSizing: 'border-box' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--ed-button, var(--bg-pane, #fff))', color: 'var(--ed-button-fg, var(--fg, #1c1c1e))', border: '1px solid var(--line, #d4d4d1)', borderRadius: '4px' },
  '.cm-button:active': { backgroundImage: 'none', backgroundColor: 'var(--ed-button-active, color-mix(in srgb, var(--accent, #2f6fde) 18%, var(--bg-pane, #fff)))' },
});

/** A TeX file's language extensions. */
export function texLanguage(language: 'latex' | 'context'): Extension {
  return language === 'context' ? context() : [latex(), codeHighlighting()];
}

/** Every extension of a buffer's state. */
export function editorExtensions(o: EditorOptions): Extension {
  return [
    // first: dark when the window is (the TeX colours for dark, CodeMirror's dark cursor and
    // selection), and a colour theme's colours over CodeMirror's own (appearance.ts)
    followAppearance(),
    keymapCompartment.of(keymapExtension(o.keymap)),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    // a `.bib` file has its own language, folding and Outline (bib/editor.ts), a graphics file its
    // own (metapost/, metafont/, postscript/); everything else is LaTeX
    languageExtensions(o.language),
    // completion, the recentre key, typewriter mode (assist/; texCompletion's sources, opened only where they serve)
    assistExtensions(o.completion, o.assist),
    wrapCompartment.of(wrapExtension(o.wrap, o.ruler ?? true)),
    wrapToWindowCompartment.of(wrapToWindow.of(o.wrapToWindow ?? false)),
    hardWrap(),
    // long lines on several rows in every mode, bounded by the fill column in soft mode (soft-wrap.ts)
    screenWrap(),
    // the column's one width, and the text's size where it follows the editor's (column-width.ts)
    columnWidth,
    scaleTextCompartment.of(scaleText.of(o.scaleText ?? false)),
    textFit,
    diagnosticsExtension(),
    // what a reference points to, typeset, and what a command means, when the pointer rests on it
    // (ref-preview.ts, assist/engine-names.ts)
    referencePreviewCompartment.of([referencePreviews(o.referencePreviews ?? true), commandHovers(o.referencePreviews ?? true)]),
    // snippets' Tab comes before the fields' own, so that a trigger inside a field expands (docs/18)
    snippetSupport(),
    insertSupport(),
    // Go to Line's window over the editor: its look, and its end when the state is replaced
    goToLineSupport(),
    // the picture windows' ranges, tinted, and their Apply (picture-link.ts; docs/22 §2.4)
    pictureLinkExtensions(),
    // the table windows' ranges likewise (table-link.ts; docs/25 §5.1)
    tableLinkExtensions(),
    // an AI assistant's edits: highlighted a moment, or shown as a suggestion (outside-edit.ts; docs/23 §8)
    outsideEditExtensions(),
    // input the page carries out (typing, dictation, input methods) changes only where it was made
    inputGuard(),
    baseKeymapCompartment.of(baseKeymap(o.released, o.tabReindents ?? true)),
    themeCompartment.of(fontTheme(o.fontSize, o.fontFamily)),
    baseTheme,
  ];
}

/**
 * A read-only tab's state (a file of the TeX installation, pane.ts `openReadOnly`): coloured and
 * folded as its language, with line numbers, Find, Go to Line, selection and copying, and nothing
 * that changes the text: the state is read-only and refuses every change, whoever makes it.
 * No completion, wrapping, snippets, spelling or diagnostics; long lines on several rows.
 */
export function readOnlyExtensions(o: { language: EditorLanguage; keymap: KeymapName; fontSize: number; fontFamily?: string; released?: readonly string[] }): Extension {
  return [
    followAppearance(),
    EditorState.readOnly.of(true),
    EditorState.changeFilter.of(() => false),
    keymapCompartment.of(keymapExtension(o.keymap)),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    // its language outside the compartment the project's TeX files switch (setTexLanguage)
    o.language === 'latex' || o.language === 'context' ? [texLanguage(o.language), pairs()] : languageExtensions(o.language),
    EditorView.lineWrapping,
    goToLineSupport(),
    baseKeymapCompartment.of(baseKeymap(o.released ?? [], false)),
    themeCompartment.of(fontTheme(o.fontSize, o.fontFamily ?? '')),
    baseTheme,
  ];
}
