/**
 * Finishing an edit (docs/25 §3.10): a table whose `&` the author lined up is lined up again after
 * an edit that moves its columns' text about (a column moved, cells merged or split, a block
 * pasted, the table transposed), by the one aligner (align.ts `lineUp`). A table that was not lined
 * up is left as the edit wrote it.
 */
import { lineUp } from './align.ts';
import type { LineUpOptions } from './align.ts';
import { diffReplacement } from './cells.ts';
import type { EditResult } from './edit.ts';
import { applyReplacements, ok } from './edit.ts';
import type { Grid } from './grid.ts';
import { mannerOf } from './manner.ts';

export interface FinishOptions {
  /** How the aligner measures (the editor's display width, tab width, wrap column); false: never line up. */
  lineUp?: LineUpOptions | false;
}

/** The result lined up again when the table before it was lined up (as one replacement). */
export function finish(g: Grid, r: EditResult, o: FinishOptions = {}): EditResult {
  if (!r.ok || o.lineUp === false || !r.replacements.length || !mannerOf(g).aligned) return r;
  const s = g.table.text;
  const edited = applyReplacements(s, r.replacements);
  const lined = lineUp(edited, g.table.begin ? g.table.begin.to : 0, o.lineUp ?? {});
  if (!lined.ok || !lined.changes.length) return r;
  const done = applyReplacements(edited, lined.changes);
  const out = ok(s, diffReplacement(s, done));
  return r.packages && out.ok ? { ...out, packages: r.packages } : out;
}
