/**
 * The window functions of the project tools' registry commands (shared/commands/project-tools.ts),
 * spread into `WINDOW_COMMANDS` (renderer/commands/handlers.ts). Each is a plain function of
 * the window's ProjectTools; without one (no panes yet) they do nothing.
 */

import type { WindowCommandFn } from '../commands/handlers.ts';
import { currentProjectTools, type ProjectTools } from './controller.ts';

const withTools =
  (f: (t: ProjectTools) => void | Promise<void>): WindowCommandFn =>
  () => {
    const t = currentProjectTools();
    return t ? f(t) : undefined;
  };

export const findInProject = withTools((t) => t.openFind());
export const fitWidth = withTools((t) => t.previewCommand('zoom-fit-width'));
export const fitPage = withTools((t) => t.previewCommand('zoom-fit-page'));
export const actualSize = withTools((t) => t.previewCommand('zoom-actual'));
export const toggleSpread = withTools((t) => t.toggleSpread());
export const toggleFirstAlone = withTools((t) => t.toggleFirstAlone());
export const toggleThumbnails = withTools((t) => t.toggleThumbnails());
export const toggleHorizontalLock = withTools((t) => t.toggleHorizontalLock());
export const toggleInspector = withTools((t) => t.toggleInspector());
export const toggleGitMarks = withTools((t) => t.toggleGitMarks());
export const wordCount = withTools((t) => t.showWordCount());
export const showNotes = withTools((t) => t.openNotes());

export const PROJECT_TOOLS_WINDOW_COMMANDS: Record<string, WindowCommandFn> = {
  'find.in-project': findInProject,
  'view.fit-width': fitWidth,
  'view.fit-page': fitPage,
  'view.actual-size': actualSize,
  'view.spread': toggleSpread,
  'view.spread-first-alone': toggleFirstAlone,
  'view.thumbnails': toggleThumbnails,
  'view.horizontal-lock': toggleHorizontalLock,
  'view.session-inspector': toggleInspector,
  'view.git-marks': toggleGitMarks,
  'tools.word-count': wordCount,
  'view.notes': showNotes,
};
