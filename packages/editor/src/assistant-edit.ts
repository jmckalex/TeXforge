/**
 * An AI assistant's edits of an open buffer (docs/23 §8), turned into outside edits
 * (outside-edit.ts) against the buffer as it is now. The assistant read the buffer at some
 * version; each replacement names the exact text it replaces, and the line it begins on when that
 * text is in the buffer more than once. An edit is refused, whole, when the text it would replace
 * is no longer where the assistant saw it (the user typed there since, or another edit changed
 * it): the assistant reads again. Changes elsewhere in the buffer since that version do not
 * matter.
 *
 * Pure functions over the editor's state; the pane applies the result.
 */

import type { EditorState } from '@codemirror/state';

import type { OutsideChange } from './outside-edit.ts';

/** The user event of an assistant's edit (not typing: the hard wrap refills nothing). */
export const ASSISTANT_EDIT_EVENT = 'input.assistant';

export interface AssistantReplacement {
  old: string;
  new: string;
  /** The line (1-based) where `old` begins, in the version the assistant read. */
  line?: number;
}

export interface BufferNow {
  state: EditorState;
  /** The buffer's version now. */
  version: number;
  /** A line of version `version` as it is now (null: that version is no longer known). */
  lineNow(line: number, version: number): number | null;
}

export type Resolved = { ok: true; changes: OutsideChange[] } | { ok: false; reason: string };

/** Where `needle` begins in `hay`, every place (at most `max`). */
function occurrences(hay: string, needle: string, max = 1000): number[] {
  const out: number[] = [];
  for (let i = hay.indexOf(needle); i >= 0 && out.length < max; i = hay.indexOf(needle, i + 1)) out.push(i);
  return out;
}

const quote = (s: string): string => JSON.stringify(s.length > 60 ? `${s.slice(0, 57)}…` : s);

/** The replacements against the buffer now, each checked; or why the edit is refused, in words for the assistant. */
export function resolveReplacements(b: BufferNow, version: number, edits: readonly AssistantReplacement[]): Resolved {
  if (version > b.version) return { ok: false, reason: `Version ${version} is newer than the buffer’s (${b.version}). Read the buffer again.` };
  const stale = version !== b.version;
  const since = stale ? ` since version ${version} (it is now ${b.version}); read the buffer again` : '';
  const doc = b.state.doc;
  const text = doc.toString();
  const changes: OutsideChange[] = [];
  for (const [i, e] of edits.entries()) {
    const which = edits.length > 1 ? `Replacement ${i + 1}: ` : '';
    // an empty old: the first text of a file that has none, all of what stands there now
    if (e.old === '') {
      if (text.trim() !== '') return { ok: false, reason: `${which}old is empty, which is only for a file that has no text yet. Give the exact text to replace.` };
      if (edits.length > 1) return { ok: false, reason: 'An empty old stands for the whole file, so give that one replacement only.' };
      return { ok: true, changes: [{ from: 0, to: text.length, insert: e.new, expect: text }] };
    }
    const all = occurrences(text, e.old);
    let at: number;
    if (e.line !== undefined) {
      const line = stale ? b.lineNow(e.line, version) : e.line;
      if (line === null || line > doc.lines) return { ok: false, reason: `${which}line ${e.line} of version ${version} is no longer in the buffer${since}.` };
      const l = doc.line(line);
      const here = all.filter((p) => p >= l.from && p <= l.to);
      if (here.length === 0) {
        return { ok: false, reason: stale ? `${which}the text ${quote(e.old)} is no longer at line ${e.line}: it has changed${since}.` : `${which}the text ${quote(e.old)} does not begin on line ${e.line}${all.length ? ` (it begins on line ${all.slice(0, 5).map((p) => doc.lineAt(p).number).join(', ')})` : ''}.` };
      }
      if (here.length > 1) return { ok: false, reason: `${which}the text ${quote(e.old)} begins ${here.length} times on line ${e.line}: give more of it.` };
      at = here[0]!;
    } else {
      if (all.length === 0) return { ok: false, reason: stale ? `${which}the text ${quote(e.old)} is not in the buffer: it has changed${since}.` : `${which}the text ${quote(e.old)} is not in the buffer. Read it again and copy the text exactly.` };
      if (all.length > 1) return { ok: false, reason: `${which}the text ${quote(e.old)} is in the buffer ${all.length >= 1000 ? 'many' : all.length} times (lines ${all.slice(0, 5).map((p) => doc.lineAt(p).number).join(', ')}${all.length > 5 ? ', …' : ''}): give the line it begins on, or more of the text around it.` };
      at = all[0]!;
    }
    changes.push({ from: at, to: at + e.old.length, insert: e.new, expect: e.old });
  }
  const sorted = [...changes].sort((a, b) => a.from - b.from);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.from < sorted[i - 1]!.to) return { ok: false, reason: 'Two replacements overlap: make them one.' };
  }
  return { ok: true, changes };
}

/** Text inserted at the cursor (the main selection's head), when the buffer is at `version` if one is given. */
export function cursorInsert(b: BufferNow, text: string, version: number | undefined): Resolved {
  if (version !== undefined && version !== b.version) return { ok: false, reason: `The buffer has changed since version ${version} (it is now ${b.version}); read it again.` };
  const head = b.state.selection.main.head;
  return { ok: true, changes: [{ from: head, to: head, insert: text }] };
}

/** The main selection replaced by `text`, when it still holds `expected` (and the buffer is at `version`, if given). */
export function selectionReplace(b: BufferNow, text: string, expected: string, version: number | undefined): Resolved {
  if (version !== undefined && version !== b.version) return { ok: false, reason: `The buffer has changed since version ${version} (it is now ${b.version}); read it again.` };
  const { from, to } = b.state.selection.main;
  const now = b.state.sliceDoc(from, to);
  if (now !== expected) return { ok: false, reason: from === to ? `There is no selection now (expected ${quote(expected)}); read the editor’s state again.` : `The selection now holds ${quote(now)}, not ${quote(expected)}; read the editor’s state again.` };
  return { ok: true, changes: [{ from, to, insert: text, expect: expected }] };
}
