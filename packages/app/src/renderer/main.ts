/** Renderer entry: the shell with the configured panes. Bundled to out/renderer/renderer.js. */

import './styles.css';

import type { TexforgeApi } from '../shared/api.ts';
import { editorPane, previewPane } from './panes-config.ts';
import { SessionLink } from './session-link.ts';
import { Shell } from './shell.ts';

declare global {
  interface Window {
    texforge: TexforgeApi;
  }
}

const link = new SessionLink(window);
const shell = new Shell(window.texforge, link, { editor: editorPane, preview: previewPane });
void shell.start(document.getElementById('root')!);
