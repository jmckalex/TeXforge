/**
 * The one place that names the pane implementations: the CodeMirror editor (packages/editor)
 * and the MuPDF viewer (packages/preview).
 */

import type { EditorPaneFactory, PreviewPaneFactory } from './panes.ts';
import { createEditorPane } from '@texforge/editor';
import { createPreviewPane } from '@texforge/preview/pane';
import { projectToolsOf } from './project-tools/controller.ts';

// The project tools (Find in Project, change marks, word count, the preview's view per project)
// are handed both panes as they are made (renderer/project-tools/controller.ts).
export const editorPane: EditorPaneFactory = (host) => {
  const tools = projectToolsOf(window.texforge);
  const pane = createEditorPane(tools.wrapEditorHost(host), window.texforge);
  tools.attachEditor(pane);
  return pane;
};
export const previewPane: PreviewPaneFactory = (host) => {
  const pane = createPreviewPane(host);
  projectToolsOf(window.texforge).attachPreview(pane, host);
  return pane;
};
