/**
 * The one place that names the pane implementations: the CodeMirror editor (packages/editor)
 * and the MuPDF viewer (packages/preview).
 */

import type { EditorPaneFactory, PreviewPaneFactory } from './panes.ts';
import { createEditorPane, setPictureEditing, setTableEditing } from '@texforge/editor';
import { createPreviewPane } from '@texforge/preview/pane';
import { documentApiOf } from './document-api.ts';
import { projectToolsOf } from './project-tools/controller.ts';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../shared/features.ts';

// The project tools (Find in Project, change marks, word count, the preview's view per project)
// are handed both panes as they are made (renderer/project-tools/controller.ts). Both see the
// project with the document the window typesets as its main file (document-api.ts).
const api = () => documentApiOf(window.texforge).api;
export const editorPane: EditorPaneFactory = (host) => {
  // the table editor's keys, paste and right click, on or off with its menus (shared/features.ts)
  setTableEditing(TABLE_EDITOR);
  // Edit Picture on a right click, on or off with the picture editor's menus (shared/features.ts)
  setPictureEditing(TIKZ_EDITOR);
  const tools = projectToolsOf(api());
  const pane = createEditorPane(tools.wrapEditorHost(host), api());
  tools.attachEditor(pane);
  return pane;
};
export const previewPane: PreviewPaneFactory = (host) => {
  const pane = createPreviewPane(host);
  projectToolsOf(api()).attachPreview(pane, host);
  return pane;
};
