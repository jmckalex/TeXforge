/**
 * One Undo across files (docs/26 stage P5): a picture window's Apply that changes the paper and a
 * data file is one step in each file's history; undoing (or redoing) it in either file undoes (or
 * redoes) it in the others, as long as each still has that step at the top of its history (an
 * edit made there since leaves that file alone).
 *
 * The pane records each such change's files with their undo depths just after it (`record`); when a
 * transaction in a file is an undo or a redo, `follow` says which other files take the same step.
 */

import { redoDepth, undoDepth } from '@codemirror/commands';
import type { EditorState, Transaction } from '@codemirror/state';

type FileId = string;

interface Group {
  /** Each file's undo depth just after the change. */
  depth: Map<FileId, number>;
}

/** Groups kept: older ones are forgotten (their steps are far down every history by then). */
const KEEP = 32;

export class LinkedUndo {
  #groups: Group[] = [];

  /** A change made in several files at once: their states just after it. */
  record(states: ReadonlyMap<FileId, EditorState>): void {
    if (states.size < 2) return;
    this.#groups.push({ depth: new Map([...states].map(([f, s]) => [f, undoDepth(s)])) });
    if (this.#groups.length > KEEP) this.#groups.shift();
  }

  /**
   * After transactions in `file` (its state now `state`): the other files to undo or redo with it,
   * and which, when one of them undid or redid a linked change; else null.
   */
  follow(file: FileId, trs: readonly Transaction[], state: EditorState, stateOf: (f: FileId) => EditorState | null): { kind: 'undo' | 'redo'; files: FileId[] } | null {
    const kind = trs.some((t) => t.isUserEvent('undo')) ? 'undo' : trs.some((t) => t.isUserEvent('redo')) ? 'redo' : null;
    if (!kind) return null;
    const now = undoDepth(state);
    // the newest first: an older group's depths may come round again
    for (let k = this.#groups.length - 1; k >= 0; k--) {
      const g = this.#groups[k]!;
      const d = g.depth.get(file);
      if (d === undefined) continue;
      // undo: the file went from the change's depth down one; redo: back up to it
      if (kind === 'undo' ? now !== d - 1 : now !== d) continue;
      const files: FileId[] = [];
      for (const [f, fd] of g.depth) {
        if (f === file) continue;
        const s = stateOf(f);
        if (!s) continue;
        if (kind === 'undo' ? undoDepth(s) === fd : undoDepth(s) === fd - 1 && redoDepth(s) > 0) files.push(f);
      }
      return { kind, files };
    }
    return null;
  }
}

/**
 * The replacements that make `base` into `text`, line by line where the line count is kept (a data
 * file's changed cells: only the lines that differ), else one replacement between the common
 * prefix and suffix.
 */
export function lineChanges(base: string, text: string): Array<{ from: number; to: number; insert: string }> {
  if (base === text) return [];
  const a = base.split('\n');
  const b = text.split('\n');
  if (a.length === b.length) {
    const out: Array<{ from: number; to: number; insert: string }> = [];
    let at = 0;
    for (let i = 0; i < a.length; i++) {
      const la = a[i]!;
      const lb = b[i]!;
      if (la !== lb) {
        // within the line: its common start and end kept
        let p = 0;
        while (p < la.length && p < lb.length && la[p] === lb[p]) p++;
        let q = 0;
        while (q < la.length - p && q < lb.length - p && la[la.length - 1 - q] === lb[lb.length - 1 - q]) q++;
        out.push({ from: at + p, to: at + la.length - q, insert: lb.slice(p, lb.length - q) });
      }
      at += la.length + 1;
    }
    return out;
  }
  let p = 0;
  while (p < base.length && p < text.length && base[p] === text[p]) p++;
  let q = 0;
  while (q < base.length - p && q < text.length - p && base[base.length - 1 - q] === text[text.length - 1 - q]) q++;
  return [{ from: p, to: base.length - q, insert: text.slice(p, text.length - q) }];
}
