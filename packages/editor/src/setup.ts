/**
 * The editor's configuration: CodeMirror's basics, the LaTeX language, pairs, completion, hard
 * wrap and diagnostics, with compartments for what changes at run time (wrap settings, keymap,
 * font size).
 */

import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import {
  crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars,
  keymap, lineNumbers, rectangularSelection,
} from '@codemirror/view';
import { emacs } from '@replit/codemirror-emacs';
import { vim } from '@replit/codemirror-vim';
import type { WrapSettings } from '@texforge/wrap';
import type { CompletionData } from './completion.ts';
import { assistExtensions, type AssistOptions } from './assist/index.ts';
import { diagnosticsExtension } from './diagnostics.ts';
import { latex } from './latex.ts';
import { pairs } from './pairs.ts';
import { hardWrap, rewrapSelection, wrapRuler, wrapSettings } from './wrap.ts';
import { insertSupport } from './insert.ts';
import { inputGuard } from './input-guard.ts';
import { withoutKeys } from './released-keys.ts';

export type KeymapName = 'default' | 'emacs' | 'vim';

export interface EditorOptions {
  wrap: Partial<WrapSettings>;
  keymap: KeymapName;
  fontSize: number;
  fontFamily?: string;
  completion: CompletionData;
  ruler?: boolean;
  /** CodeMirror keys the app's command registry takes on purpose: taken out of the base keymap (released-keys.ts). */
  released?: readonly string[];
  /** Editing assistance (assist/): the project's labels, bibliographies and environments; typewriter mode. */
  assist?: AssistOptions;
}

export const wrapCompartment = new Compartment();
export const keymapCompartment = new Compartment();
export const themeCompartment = new Compartment();
export const baseKeymapCompartment = new Compartment();

/** CodeMirror's default, history and search keys and the editor's own, without the `released` ones. */
export function baseKeymap(released: readonly string[] = []): Extension {
  return keymap.of(withoutKeys([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab, { key: 'Mod-Alt-q', run: rewrapSelection }], released));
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
  '.cm-gutters': { backgroundColor: 'var(--bg-pane, #fff)', color: 'var(--muted, #6b6b70)', borderRight: '1px solid var(--line, #d4d4d1)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent, #2f6fde) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--accent, #2f6fde) 10%, transparent)' },
  '.cm-content': { caretColor: 'var(--fg, #1c1c1e)' },
});

/** Every extension of a buffer's state. */
export function editorExtensions(o: EditorOptions): Extension {
  return [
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
    latex(),
    pairs(),
    // completion, the recentre key, typewriter mode (assist/; texCompletion's sources, opened only where they serve)
    assistExtensions(o.completion, o.assist),
    wrapCompartment.of(wrapExtension(o.wrap, o.ruler ?? true)),
    hardWrap(),
    diagnosticsExtension(),
    insertSupport(),
    // input the page carries out (typing, dictation, input methods) changes only where it was made
    inputGuard(),
    baseKeymapCompartment.of(baseKeymap(o.released)),
    themeCompartment.of(fontTheme(o.fontSize, o.fontFamily)),
    baseTheme,
  ];
}
