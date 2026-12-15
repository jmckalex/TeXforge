/**
 * Scroll anchoring (docs/08 §4): when pages before the viewport change in number or size, or the
 * text moves from page to page, what the user is reading must stay where it is.
 *
 * The anchor is taken at the top edge of the viewport when the user scrolls (not when the viewer
 * scrolls itself, and not when content changes, so that it always describes what the user chose
 * to look at). It is a source position — file, line and the distance from the top of that line's
 * box — when the page there has sync records for what it shows, and always also a page and a
 * fraction of its height. Restoring prefers the source position, looked for on the pages around
 * the old one; failing that (no records, or the line is not found yet because the records trail
 * their page) it keeps the page and fraction.
 *
 * Which box. A source line set as several output lines (a long paragraph line), or one with a
 * figure, has boxes at several heights. The anchor keeps the top of the box it was taken from,
 * and on the anchor's own page restoring takes the line's box nearest that top, so that pages
 * delivered again unchanged move the view by nothing (taking the line's first box instead moved
 * it by the distance between the two, 680 px in the PDF-figures document; handover/perf-app.md).
 * On another page (the text moved across a page break) it takes the line's first box.
 *
 * Line numbers. A record names a line of the file as it was when the page was typeset
 * (`Page.versions`). If lines were inserted or deleted above it since, the same text has a new
 * number. `mapLine` carries a line from one version to another (the editor has the change history
 * for this, docs/08 §6); without it lines are taken as unchanged, which is exact for an edit in
 * another file or one that adds no line, and off by the lines added otherwise.
 *
 * Rotated pages are anchored by page and fraction only.
 *
 * No DOM.
 */
import type { FileId, Version } from '@texforge/protocol';
import { recordFor, recordNear } from './sync.ts';
import type { Layout } from './layout.ts';
import type { DocumentModel, HeldPage } from './model.ts';

export type MapLine = (file: FileId, line: number, from: Version | undefined, to: Version | undefined) => number;

export interface Anchor {
  page: number;
  /** (anchor y − page top) / page height, in layout terms; may be below 0 or above 1 in the gaps. */
  fraction: number;
  /** `top`: the top of the line's box it was taken from, page points; `dy`: the anchor's distance below it. */
  source: { file: FileId; line: number; version: Version | undefined; top: number; dy: number } | null;
}

/** How far around the anchor's page to look for its source line. */
const SEARCH_BEFORE = 3;
const SEARCH_AFTER = 4;

function syncable(p: HeldPage | undefined): p is HeldPage & { sync: NonNullable<HeldPage['sync']> } {
  return p !== undefined && p.sync !== null && p.geometry.rotate === 0;
}

/** The anchor for a viewport whose top edge is at `y` (CSS px, layout coordinates). */
export function captureAnchor(layout: Layout, model: DocumentModel, y: number): Anchor | null {
  if (layout.count === 0) return null;
  let page = layout.pageAt(y);
  if (page < 0) return null;
  let box = layout.box(page);
  // In the gap below a page: anchor to the next one.
  if (y > box.y + box.height && page + 1 < layout.count) {
    const next = layout.box(page + 1);
    if (next.y > box.y) {
      page++;
      box = next;
    }
  }
  const fraction = (y - box.y) / box.height;
  const held = model.page(page);
  let source: Anchor['source'] = null;
  if (syncable(held)) {
    const py = (y - box.y) / layout.zoom; // display points = page points when unrotated
    const r = recordNear(held.sync, Math.max(0, py));
    if (r) source = { file: r.file, line: r.line, version: held.page.versions[r.file], top: r.top, dy: py - r.top };
  }
  return { page, fraction, source };
}

export interface Restored {
  y: number;
  /** The source position was found (true), or the page and fraction were used (false). */
  bySource: boolean;
}

/** Where the viewport's top edge should go to show the anchor again. */
export function restoreAnchor(anchor: Anchor, layout: Layout, model: DocumentModel, mapLine?: MapLine): Restored | null {
  if (layout.count === 0) return null;
  if (anchor.source) {
    const { file, line, version, top, dy } = anchor.source;
    let best: { y: number; distance: number } | null = null;
    const lo = Math.max(0, anchor.page - SEARCH_BEFORE);
    const hi = Math.min(layout.count - 1, anchor.page + SEARCH_AFTER);
    for (let i = lo; i <= hi; i++) {
      const held = model.page(i);
      if (!syncable(held)) continue;
      const target = mapLine ? mapLine(file, line, version, held.page.versions[file]) : line;
      const r = recordFor(held.sync, file, target, i === anchor.page ? top : undefined);
      if (!r) continue;
      const distance = Math.abs(i - anchor.page);
      if (!best || distance < best.distance) best = { y: layout.box(i).y + (r.top + dy) * layout.zoom, distance };
    }
    if (best) return { y: best.y, bySource: true };
  }
  const page = Math.min(anchor.page, layout.count - 1);
  const box = layout.box(page);
  return { y: box.y + anchor.fraction * box.height, bySource: false };
}
