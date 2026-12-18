/**
 * The preview's view settings that the shell remembers per project (handover/project-tools.md):
 * the zoom mode (fit width, fit page or a scale), the spread, whether the thumbnails strip is
 * shown and the horizontal lock. The pane reports changes; the shell stores them and gives them back when the project
 * is opened again.
 */
import type { Spread, ZoomMode } from '../layout.ts';

export interface PreviewViewState {
  zoom: ZoomMode;
  spread: Spread;
  thumbnails: boolean;
  /** A page wider than the pane scrolls only up and down (`ViewerController.setHorizontalLock`). */
  horizontalLock: boolean;
}

/** What a preview pane offers beyond `PreviewPaneLike` (createPreviewPane's panes have it). */
export interface PreviewViewApi {
  viewState(): PreviewViewState;
  /** Applies what is given; the rest stays. */
  setViewState(state: Partial<PreviewViewState>): void;
  /** Called (at most once a frame) when the user changes the zoom mode, the spread, the strip or the lock. Returns an unsubscribe function. */
  onViewChange(listener: (state: PreviewViewState) => void): () => void;
}

/** The pane's view interface, if it has one. */
export function viewStateOf(pane: unknown): PreviewViewApi | null {
  const p = pane as Partial<PreviewViewApi> | null;
  return p && typeof p.viewState === 'function' && typeof p.setViewState === 'function' && typeof p.onViewChange === 'function' ? (p as PreviewViewApi) : null;
}

export function sameViewState(a: PreviewViewState, b: PreviewViewState): boolean {
  return a.zoom === b.zoom && a.spread === b.spread && a.thumbnails === b.thumbnails && a.horizontalLock === b.horizontalLock;
}
