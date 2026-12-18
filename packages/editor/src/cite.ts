/**
 * Citing from the bibliography panel (docs/11 §5b; app/src/bib-panel/): keys put in at the
 * cursor. Inside the braces of a citation command (completion's `CITE_COMMANDS`), the keys join
 * that list after the key the cursor is in; elsewhere a new `\command{keys}` replaces the
 * selection. A key the list already has is not repeated. The edit is an `input.complete`, so the
 * hard wrap treats it as an accepted completion.
 */

import type { EditorState, TransactionSpec } from '@codemirror/state';

import { CITE_COMMANDS, keyArgument } from './assist/completion.ts';

/** What a citation key may be: no blanks, braces, commas, comment signs or backslashes. */
export const CITE_KEY = /^[^\s{},%\\#~]{1,200}$/;

/** A citation command the panel may write: a name of letters, with an optional star. */
export const CITE_COMMAND = /^[A-Za-z]{1,30}\*?$/;

/**
 * The transaction that cites `keys` at the main cursor, with `command` (no backslash; '' for the
 * keys alone, comma-separated). Null when no key is a valid key; when every key is already in the
 * list the cursor is in, only a cursor move to the end of that key.
 */
export function citeSpec(state: EditorState, keys: readonly string[], command: string): TransactionSpec | null {
  const wanted = [...new Set(keys.filter((k) => CITE_KEY.test(k)))];
  if (wanted.length === 0) return null;
  const sel = state.selection.main;
  const inside = sel.empty ? keyArgument(state, sel.head, CITE_COMMANDS) : null;
  if (inside) {
    const line = state.doc.lineAt(sel.head);
    const text = line.text;
    const p = sel.head - line.from;
    const open = text.lastIndexOf('{', p - 1);
    const closeAt = text.indexOf('}', p);
    const end = closeAt < 0 ? text.length : closeAt;
    const present = new Set(
      text
        .slice(open + 1, end)
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    );
    // after the key the cursor is in: at the next comma or the closing brace
    const comma = text.indexOf(',', p);
    const q = comma >= 0 && comma < end ? comma : end;
    const at = line.from + q;
    const add = wanted.filter((k) => !present.has(k));
    if (add.length === 0) return { selection: { anchor: at }, scrollIntoView: true };
    const before = text.slice(open + 1, q).trim();
    const lead = before === '' || before.endsWith(',') ? '' : ',';
    const insert = lead + add.join(',');
    return { changes: { from: at, insert }, selection: { anchor: at + insert.length }, scrollIntoView: true, userEvent: 'input.complete' };
  }
  const name = command.replace(/^\\/, '');
  const insert = name && CITE_COMMAND.test(name) ? `\\${name}{${wanted.join(',')}}` : wanted.join(',');
  return { changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length }, scrollIntoView: true, userEvent: 'input.complete' };
}
