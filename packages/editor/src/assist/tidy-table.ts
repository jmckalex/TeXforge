/**
 * Tidy Table (`edit.tidy-table`): with the cursor in a `tabular`, `tabularx`, `longtable`,
 * `array`, `align`, `alignat`, a `matrix` or a `cases` environment (and their relatives), line
 * up the `&` separators and the `\\` of its rows.
 *
 * Only blank space is changed, and only where TeX ignores it: around `&`, before `\\`, and at
 * the start of a line. Every alignment cell begins with `\ignorespaces` and ends with
 * `\unskip` (LaTeX's and the array package's templates; in amsmath's environments the cells are
 * mathematics, where spaces count for nothing), so the typeset table is the same. Line breaks
 * are never added or removed. `\&`, comments, braces, nested environments, `\verb`,
 * `\multicolumn`, rules (`\hline`, booktabs) and `\\[2pt]` are respected: `&` and `\\` count
 * only at the table's own level, and the text after a row's `\\` on its line is kept as it is.
 *
 * A table is left alone, with a reason, when lining it up would not make sense: a row whose
 * cells are spread over several lines, two rows on one line, or a row that would become too
 * long. A row that continues on the next lines (its `&`s all on its first line) is lined up by
 * its `&`s; its `\\` is not. The result must be text that hard wrap leaves exactly as it is in
 * both modes (it does: these environments are protected regions, docs/09 §3.1); the command
 * checks that and refuses otherwise.
 *
 * The aligner itself is `@texforge/tables`' (`lineUp`, docs/25 §3.10): one for Tidy Table, the
 * table commands and the tables a paste writes. This file adds the wrap package's display width
 * (wide characters count two), its verbatim environments, and hard wrap's check.
 */

import { alignedEnvAt, blankChanges, environmentSpans as spansOf, lineUp, TIDY_ENVIRONMENTS, type EnvSpan } from '@texforge/tables';
import { displayWidth, formatRange, tables, type Change, type WrapSettings } from '@texforge/wrap';

export { blankChanges, TIDY_ENVIRONMENTS };

export interface TidyOptions {
  /** Hard-wrap settings of the file: the result must be left alone by both modes. */
  wrap?: Partial<WrapSettings>;
  /** Display width of a tab. Default the wrap settings' or 8. */
  tabWidth?: number;
}

export type TidyResult =
  | { ok: true; env: string; changes: Change[]; rows: number }
  | { ok: false; env?: string; reason: string };

/** The aligner's options for the editor: the wrap package's display width and verbatim environments. */
export function lineUpOptions(tabWidth: number, column: number): { tabWidth: number; column: number; width: (s: string, tab: number, start: number) => number; verbatim: ReadonlySet<string> } {
  return { tabWidth, column, width: (s, tab, start) => displayWidth(s, tab, start), verbatim: tables.VERBATIM_ENVS };
}

/**
 * Every environment of the text (outside comments, `\verb` and verbatim environments), with its
 * `\begin` and `\end`. Unmatched ones are dropped.
 */
export function environmentSpans(text: string): EnvSpan[] {
  return spansOf(text, tables.VERBATIM_ENVS);
}

/** The innermost environment Tidy Table handles that holds `pos` (on its `\begin` or `\end` too). */
export function tableAt(text: string, pos: number): EnvSpan | null {
  return alignedEnvAt(text, pos, tables.VERBATIM_ENVS);
}

/**
 * Tidy the table at `pos`. The changes replace only runs of blank space (spaces and tabs) by
 * other runs, so the text's characters other than blanks stay the same, in the same order.
 */
export function tidyTable(text: string, pos: number, options: TidyOptions = {}): TidyResult {
  const r = lineUp(text, pos, lineUpOptions(options.tabWidth ?? options.wrap?.tabWidth ?? 8, options.wrap?.column ?? 80));
  if (!r.ok || r.changes.length === 0 || !options.wrap || options.wrap.mode === 'soft') return r;
  // hard wrap must leave the lines tidied as they are, in both modes (only those: the formatter
  // may have its own views on the indentation of the \begin and \end lines, which Tidy Table
  // does not touch)
  const after = applyAll(text, r.changes);
  const delta = after.length - text.length;
  const first = text.lastIndexOf('\n', Math.min(...r.changes.map((c) => c.from)) - 1) + 1;
  const lastTo = Math.max(...r.changes.map((c) => c.to));
  const nl = text.indexOf('\n', lastTo);
  const lastLine = nl < 0 ? text.length : nl;
  for (const mode of ['fill', 'sentence'] as const) {
    const w = formatRange(after, first, lastLine + delta, { ...options.wrap, mode });
    if (w.length > 0) return { ok: false, env: r.env, reason: 'Hard wrap would change the tidied table here; it is left as it is.' };
  }
  return r;
}

function applyAll(text: string, changes: readonly Change[]): string {
  let out = '';
  let at = 0;
  for (const c of [...changes].sort((a, b) => a.from - b.from)) {
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + text.slice(at);
}
