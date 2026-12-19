/**
 * The outline's link to the cursor and the source (docs/01 §5: "the outline, from the document's
 * own table-of-contents data"). The session's `Structure.outline` may give each heading a file
 * and line; when it does, the current section is the last heading at or before the cursor.
 * When it does not (the `.toc` holds no source positions), headings are known by page only, and
 * the current section is the last heading on or before the page the cursor's line is on, as the
 * session's forward search reports it. No DOM.
 */

import type { FileId, Structure } from '@texforge/protocol';
import type { WrapMode, WrapSummary } from '../shared/api.ts';

export type OutlineEntry = Structure['outline'][number];

/** Where the cursor is on the pages: a forward-search hit's page and top (display points). */
export interface CursorHit {
  page: number;
  top: number | null;
}

/**
 * The index of the section the cursor is in, or -1. `cursor` is the cursor's file and 1-based
 * line (in the text now); `hit` where the session last found it on the pages; `tops` the top of
 * each heading on its page, where known (headings on the same page as the cursor are then told
 * apart by position; without them, by page alone).
 */
export function currentSection(outline: readonly OutlineEntry[], cursor: { file: FileId; line: number } | null, hit: CursorHit | null, tops: ReadonlyArray<number | null> = []): number {
  if (outline.length === 0) return -1;
  const sourced = outline.some((o) => o.file !== undefined && o.line !== undefined);
  if (sourced && cursor) {
    // Headings in document order. Those of other files before the cursor's file come before it;
    // once the cursor's file has been met, a heading of another file or one below the cursor
    // ends the search (chapters in their own files, the usual book).
    let current = -1;
    let met = false;
    for (let i = 0; i < outline.length; i++) {
      const o = outline[i]!;
      if (o.file === undefined || o.line === undefined) continue;
      if (o.file === cursor.file) {
        if (o.line > cursor.line) break;
        met = true;
      } else if (met) break;
      current = i;
    }
    return current;
  }
  if (hit === null) return -1;
  let current = -1;
  for (let i = 0; i < outline.length; i++) {
    const o = outline[i]!;
    const top = tops[i];
    if (o.page < hit.page) current = i;
    else if (o.page === hit.page && (top === null || top === undefined || hit.top === null || top <= hit.top + 2)) current = i;
  }
  return current;
}

/** The heading's text as it is printed, without its number ("2.3 Glue" → "Glue"), for finding it on the page. */
export function headingText(title: string): { full: string; bare: string } {
  const full = title.replace(/\s+/g, ' ').trim();
  const bare = full.replace(/^(?:[0-9]+|[A-Z])(?:\.[0-9A-Z]+)*\.?\s+/, '');
  return { full, bare };
}

/**
 * The wrap settings in force: each key the project's `[wrap]` table sets, else the user's default
 * (`"off"`, soft wrap's earlier name, read as `soft`); `project`: whether the mode is the project's.
 */
export function effectiveWrap(project: Pick<WrapSummary, 'table'> | null, user: { mode: WrapMode; column: number }): { mode: WrapMode; column: number; project: boolean } {
  const t = project?.table ?? {};
  const own = t.mode === 'off' ? 'soft' : t.mode === 'fill' || t.mode === 'sentence' || t.mode === 'soft' ? t.mode : null;
  const column = typeof t.column === 'number' && t.column >= 1 ? t.column : user.column;
  return { mode: own ?? user.mode, column, project: own !== null };
}
