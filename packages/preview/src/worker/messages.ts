/**
 * Messages between the viewer (UI thread) and a raster worker. Types only.
 *
 * A worker holds one live MuPDF document (docs/08 §2, strategy 3), the shared objects it has been
 * sent (by number and epoch, §1), and the latest version of each page that has it as its home
 * worker. It renders what it is asked, highest priority first, and answers with `ImageBitmap`s.
 *
 * Times named `…At` are absolute milliseconds (`performance.timeOrigin + performance.now()`), so
 * that the UI thread and the worker can be compared; they feed the latency breakdown of
 * handover/viewer.md and nothing else.
 */
import type { Page, PdfObject } from '@texforge/protocol';
import type { TextLine, Tile } from '../raster/types.ts';

/** Priorities, lowest number first. */
export const PRIORITY = {
  /** A page that just changed, while it is on screen: the keystroke path. */
  keystroke: 0,
  /** Tiles of a page on screen that has nothing at the current scale yet. */
  visible: 1,
  /** The rest of a page whose visible part was drawn by the keystroke path; one screen ahead. */
  ahead: 2,
  /** Structured text (text layer, find). */
  text: 3,
} as const;

export interface RenderRequest {
  job: number;
  index: number;
  /** The viewer's content version of the page; a request for another version than the worker's latest is dropped. */
  version: number;
  /** Device pixels per PDF point. */
  scale: number;
  /** Device pixels at `scale`, page origin top-left. */
  rect: Tile;
  /** Draw from the page's display list (several tiles of one version) or directly (one pixmap). */
  list: boolean;
  priority: number;
  /** When the page message reached the renderer (absolute ms), for the latency breakdown. */
  arrivedAt?: number;
}

export type ToWorker =
  | { type: 'resources'; epoch: number; objects: PdfObject[] }
  /**
   * A page for this worker; replaces any earlier version. `render` asks for a drawing at once (the
   * keystroke path). `file`: a `pdf-file` page whose PDF came before as a `file` message, sent with
   * its bytes left out; every page of that PDF shares one document here (a manual of a thousand
   * pages is one copy, not a thousand).
   */
  | { type: 'page'; index: number; version: number; page: Page; render?: RenderRequest; sentAt: number; file?: number }
  /** A PDF that `pdf-file` pages will name by `id` (`page.file`). */
  | { type: 'file'; id: number; bytes: Uint8Array }
  /** No page held here names this PDF any more: its document may go. */
  | { type: 'forget-file'; id: number }
  | { type: 'render'; requests: RenderRequest[] }
  | { type: 'cancel'; jobs: number[] }
  | { type: 'text'; job: number; index: number; version: number }
  | { type: 'drop'; index: number }
  /** Display lists of pages not named here may be freed. */
  | { type: 'retain'; indexes: number[] }
  /** Shared objects no page of these epochs can reach may be dropped (ResourceStore.prune). */
  | { type: 'prune'; epochs: number[] };

export interface RenderTimings {
  /** The UI posted the page (absolute ms); absent for a render request without a page. */
  sentAt?: number;
  arrivedAt?: number;
  /** The job started in the worker. */
  startedAt: number;
  /** The page's objects were written into the live document and the page loaded. */
  loadedAt: number;
  /** Drawn; `createImageBitmap` called. */
  drawnAt: number;
  /** The bitmap exists and is being posted. */
  postedAt: number;
  /** MuPDF's resource store was emptied for this drawing (a cached kind of object was replaced). */
  purged: boolean;
}

export type FromWorker =
  | { type: 'ready'; warmMs: number }
  | {
      type: 'bitmap';
      job: number;
      index: number;
      version: number;
      scale: number;
      rect: Tile;
      bitmap: ImageBitmap;
      /** The page's bounds at `scale` as MuPDF rounds them (pageTile). */
      bounds: Tile;
      timings: RenderTimings;
    }
  | { type: 'text'; job: number; index: number; version: number; lines: TextLine[] }
  /** Jobs that will not be answered: cancelled, or for a version that has been replaced. */
  | { type: 'dropped'; jobs: number[] }
  | { type: 'error'; job?: number; index?: number; version?: number; message: string };
