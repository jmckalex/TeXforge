/**
 * Ctrl-L and typewriter mode (docs/09 §7, "Assistance").
 *
 * `recenter` (`edit.recenter`) puts the cursor's line in the middle of the pane: Emacs's C-l, as
 * in the owner's Clew (`editor:recenter`). On a Mac it is Ctrl-L, which CodeMirror gives to
 * "select line" (`selectLine` stays on its other key elsewhere); off the Mac it has no key.
 *
 * Typewriter mode (`view.typewriter`) keeps the cursor's line at the middle of the pane while
 * typing. The scroll is a `scrollIntoView` effect added to the keystroke's own transaction, after
 * every filter (the hard-wrap filter's refill included), aimed at the final cursor: CodeMirror
 * measures once and scrolls once per keystroke, so a refill that moves the cursor to the next
 * line scrolls by exactly that line, and a keystroke that leaves the cursor's line where it was
 * does not scroll at all. Only keyboard transactions (typing, deleting, moving with keys, undo,
 * completion, the commands) re-centre; the mouse wheel makes no transaction and a click is
 * `select.pointer`, so mouse scrolling is left alone until the next keystroke. With the mode on
 * the document may scroll past its end, so the last lines can reach the middle too.
 */

import { Compartment, EditorState, Facet, Transaction, type Extension } from '@codemirror/state';
import { EditorView, scrollPastEnd } from '@codemirror/view';

/** Centre the cursor's line in the pane. */
export function recenter(view: EditorView): boolean {
  view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' }) });
  return true;
}

/** Typewriter mode is on in this state. */
export const typewriterOn = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

/** Transactions that come from the keyboard (and the commands), not from the mouse or the program. */
export function fromKeyboard(tr: Transaction): boolean {
  const ev = tr.annotation(Transaction.userEvent);
  if (ev === undefined) return false;
  if (ev === 'select.pointer' || ev.startsWith('move.drop') || ev === 'input.drop' || ev === 'reload') return false;
  return /^(input|delete|select|undo|redo|move|rewrap|tidy)\b/.test(ev);
}

const centreOnKeys = EditorState.transactionExtender.of((tr) => {
  if (!tr.startState.facet(typewriterOn)) return null;
  if (!tr.docChanged && !tr.selection) return null;
  if (!fromKeyboard(tr)) return null;
  return { effects: EditorView.scrollIntoView(tr.newSelection.main.head, { y: 'center' }) };
});

export const typewriterCompartment = new Compartment();

/** The extension for a state; reconfigure `typewriterCompartment` with `typewriter(on)` to switch. */
export function typewriter(on: boolean): Extension {
  return on ? [typewriterOn.of(true), scrollPastEnd()] : [];
}

/** Everything typewriter mode needs in every state: the extender (inert while the mode is off) and the compartment. */
export function typewriterExtension(on: boolean): Extension {
  return [centreOnKeys, typewriterCompartment.of(typewriter(on))];
}
