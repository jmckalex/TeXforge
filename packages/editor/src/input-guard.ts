/**
 * Input changes the text only where it was made (docs/09 §7, "Input the page carries out").
 *
 * Typing, and the text that dictation, an input method or a service inserts, is carried out by
 * the browser in the page; CodeMirror reads the changed part of the page back and makes the
 * difference a transaction. CodeMirror 6.44 can misread it. When the browser splits a line for
 * a multi-line insertion inside a highlighted token (any span the highlighter or a mark puts
 * there: `\end`, a brace, the matched environment, a misspelling), its copy of the span in the
 * new line has no previous sibling, and CodeMirror takes the change to start at the top of the
 * document (`readMutation`, `findChild`). It then reads the page from its first element, the
 * gap that stands for the lines above the drawn part, and leaves out the line break after the
 * gap (`DOMReader.readRange`: a line is not a block tile, the gap's break is never emitted).
 * The transaction deletes that line break, far above the insertion: two lines become one, or,
 * when the line above the drawn part is blank, two paragraphs.
 *
 * Two parts:
 * - a multi-line insertion the page announces (`beforeinput`, cancelable) is made by the editor
 *   instead, as CodeMirror makes a paste: one exact change at the announced range, and the
 *   browser never splits a line;
 * - a change read back from the page must lie within the lines of the selection and of the
 *   range the page announced (for a composition, which names none: the composition's text so
 *   far), with the line break on either side. One that reaches beyond is a misreading: the
 *   announced insertion is made instead when there is one (a composition that commits several
 *   lines), otherwise nothing; CodeMirror then redraws the page from the document. Either way
 *   no text outside changes.
 */

import { EditorSelection, Prec, type EditorState, type Extension, type Text, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

/** What the page said an input would do (its `beforeinput` event), in document positions. */
export interface Announced {
  inputType: string;
  /** The text the input inserts; null when it carries none (a deletion). */
  text: string | null;
  /** The range it replaces: the event's target range, or the selection when it names none. */
  from: number;
  to: number;
  /** The document it was announced against; it says nothing about any other. */
  doc: Text;
}

/**
 * Input types whose text, when it holds a line break, the editor inserts itself, and the user
 * event it gives (hard wrap leaves typed line breaks alone and fills pasted text). A paste or a
 * drop CodeMirror took is never announced: these are the ones nothing took (a service).
 */
const TAKEN = new Map([
  ['insertText', 'input.type'], ['insertReplacementText', 'input.type'], ['insertFromYank', 'input.type'], ['insertFromDictation', 'input.type'],
  ['insertParagraph', 'input.type'], ['insertLineBreak', 'input.type'], ['insertFromPaste', 'input.paste'], ['insertFromDrop', 'input.drop'],
]);

const LINE_BREAK = /[\r\n]/;

function announcedText(e: InputEvent, state: EditorState): string | null {
  if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') return state.lineBreak;
  if (e.data !== null) return e.data;
  const t = e.dataTransfer?.getData('text/plain');
  return t === undefined || (t === '' && !e.inputType.startsWith('insert')) ? null : t;
}

function announcedRange(view: EditorView, e: InputEvent): { from: number; to: number } {
  const r = typeof e.getTargetRanges === 'function' ? e.getTargetRanges()[0] : undefined;
  if (r !== undefined && view.contentDOM.contains(r.startContainer) && view.contentDOM.contains(r.endContainer)) {
    try {
      const a = view.posAtDOM(r.startContainer, r.startOffset);
      const b = view.posAtDOM(r.endContainer, r.endOffset);
      return { from: Math.min(a, b), to: Math.max(a, b) };
    } catch {
      // a node CodeMirror does not know: the selection below
    }
  }
  const sel = view.state.selection.main;
  return { from: sel.from, to: sel.to };
}

/**
 * Inserting `text` over [from, to) as typing it would: over every selection range when the
 * range is the main selection (CodeMirror's typing does the same), else at the range alone.
 */
export function insertionSpec(state: EditorState, from: number, to: number, text: string, userEvent = 'input.type'): TransactionSpec {
  const sel = state.selection.main;
  if (from === sel.from && to === sel.to) return { ...state.replaceSelection(text), userEvent, scrollIntoView: true };
  const insert = state.toText(text);
  return { changes: { from, to, insert }, selection: EditorSelection.cursor(from + insert.length), userEvent, scrollIntoView: true };
}

/** The part of the document an input at these positions may change: their whole lines and the line break on either side. */
export function inputPlace(doc: Text, positions: readonly number[]): { from: number; to: number } {
  const clamp = (p: number): number => Math.max(0, Math.min(doc.length, p));
  const lo = clamp(Math.min(...positions));
  const hi = clamp(Math.max(...positions));
  return { from: Math.max(0, doc.lineAt(lo).from - 1), to: Math.min(doc.length, doc.lineAt(hi).to + 1) };
}

/**
 * What to do with a change CodeMirror read back from the page (as its input handlers get it):
 * null to let it through, a transaction to make instead, or 'drop'. `announced` is the page's
 * last announcement, used only if it was made against this document.
 */
export function checkReadChange(state: EditorState, change: { from: number; to: number }, announced: Announced | null, composing = false): TransactionSpec | 'drop' | null {
  const ann = announced !== null && announced.doc === state.doc ? announced : null;
  const sel = state.selection.main;
  const place = inputPlace(state.doc, ann === null ? [sel.from, sel.to] : [sel.from, sel.to, ann.from, ann.to]);
  if (change.from >= place.from && change.to <= place.to) return null;
  if (ann !== null && ann.text !== null) return insertionSpec(state, ann.from, ann.to, ann.text, composing ? 'input.type.compose' : TAKEN.get(ann.inputType) ?? 'input.type');
  return 'drop';
}

/** The page's last announcement, and the range the current composition's text holds, kept mapped. */
class Watch {
  announced: Announced | null = null;
  composition: { from: number; to: number } | null = null;

  update(u: ViewUpdate): void {
    const c = this.composition;
    if (c !== null && u.docChanged) this.composition = { from: u.changes.mapPos(c.from, -1), to: u.changes.mapPos(c.to, 1) };
  }
}

const watch = ViewPlugin.fromClass(Watch, {
  eventObservers: {
    compositionstart(this: Watch, _e, view) {
      const sel = view.state.selection.main;
      this.composition = { from: sel.from, to: sel.to };
    },
  },
  eventHandlers: {
    beforeinput(this: Watch, e, view) {
      if (view.state.readOnly) return false;
      const text = announcedText(e, view.state);
      // the page names no range for a composition's text: it replaces the composition's text so far
      const composing = e.inputType === 'insertCompositionText';
      const { from, to } = composing && this.composition !== null ? this.composition : announcedRange(view, e);
      this.announced = { inputType: e.inputType, text, from, to, doc: view.state.doc };
      const userEvent = TAKEN.get(e.inputType);
      if (composing || e.isComposing || view.composing || !e.cancelable || text === null || userEvent === undefined || !LINE_BREAK.test(text)) return false;
      view.dispatch(insertionSpec(view.state, from, to, text, userEvent));
      return true; // CodeMirror calls preventDefault: the browser leaves the page alone
    },
  },
});

const guard = EditorView.inputHandler.of((view, from, to) => {
  const w = view.plugin(watch);
  const r = checkReadChange(view.state, { from, to }, w?.announced ?? null, view.composing);
  if (r === null) return false;
  if (r !== 'drop') view.dispatch(r);
  return true; // dropped: the state is unchanged, and CodeMirror redraws the page from it
});

/** Both parts; the guard goes first among the input handlers, before any that acts on what was typed. */
export function inputGuard(): Extension {
  return [watch, Prec.highest(guard)];
}
