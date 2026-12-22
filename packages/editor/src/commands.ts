/**
 * Functions of the editor view for the app's command registry (`run: 'editor'` entries in
 * packages/app/src/shared/commands/; handover/ui-insert.md "Adding a command"). The key is
 * the command's id; the function is a CodeMirror command (true when it did something).
 *
 * To add yours: export a record like this one from your own module and spread it in below.
 */

import { toggleComment } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { goToLine } from './goto-line.ts';
import { closeEnvironment } from './insert.ts';
import { ASSIST_EDITOR_COMMANDS } from './assist/index.ts';
import { foldAllEntries, unfoldAllEntries } from './bib/editor.ts';
import { BIB_WRITE_EDITOR_COMMANDS } from './bib/write.ts';
import { reindentLines, toggleKeptBreak, unwrapParagraphs } from './wrap.ts';

export type EditorCommandFn = (view: EditorView) => boolean;

export const EDITOR_COMMANDS: Record<string, EditorCommandFn> = {
  'insert.close-environment': closeEnvironment,
  'edit.keep-line-break': (view) => toggleKeptBreak(view),
  // what Tab does (editor.tabReindents); nothing where hard wrap leaves every line alone
  'edit.reindent-lines': (view) => reindentLines(view),
  // each paragraph's lines joined into one (Emacs's unfill), whatever the mode; what it did goes to unwrapReport
  'edit.unwrap-paragraphs': (view) => unwrapParagraphs(view),
  // CodeMirror's dialog (120, 120:8, +10, -10, 50%) and its % toggle (latex.ts commentTokens)
  'edit.go-to-line': goToLine,
  'edit.toggle-comment': toggleComment,
  // a .bib file's entries as one-line summaries, and back (bib/editor.ts); nothing elsewhere
  'view.fold-entries': foldAllEntries,
  'view.unfold-entries': unfoldAllEntries,
  ...ASSIST_EDITOR_COMMANDS,
  // a .bib file: Tidy Entry, Tidy File, Sort Entries (bib/write.ts)
  ...BIB_WRITE_EDITOR_COMMANDS,
};
