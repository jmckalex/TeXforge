/**
 * A documentation window's preload (sandboxed, context-isolated; main/package-docs.ts):
 * `window.docs`, the small API of shared/docs-api.ts, and nothing else. The page can name a
 * package and the index of one of the files main found for it; never a path.
 * Bundled to out/docs-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { DOCS_WINDOW_EVENT, DOCS_WINDOW_INVOKE, type DocsCommand, type DocsWindowApi } from '../shared/docs-api.ts';

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

const api: DocsWindowApi = {
  state: () => ipcRenderer.invoke(DOCS_WINDOW_INVOKE.state),
  lookup: (name) => ipcRenderer.invoke(DOCS_WINDOW_INVOKE.lookup, text(name, 120)),
  names: () => ipcRenderer.invoke(DOCS_WINDOW_INVOKE.names),
  load: (name, index) => ipcRenderer.invoke(DOCS_WINDOW_INVOKE.load, text(name, 120), typeof index === 'number' ? index : -1),
  ctan: (name) => ipcRenderer.invoke(DOCS_WINDOW_INVOKE.ctan, text(name, 120)),
  link: (url) => ipcRenderer.invoke(DOCS_WINDOW_INVOKE.link, text(url, 8192)),
  onShow: (listener) => {
    ipcRenderer.on(DOCS_WINDOW_EVENT.show, (_e, name: string) => listener(name));
  },
  onCommand: (listener) => {
    ipcRenderer.on(DOCS_WINDOW_EVENT.command, (_e, command: DocsCommand) => listener(command));
  },
  onFocusField: (listener) => {
    ipcRenderer.on(DOCS_WINDOW_EVENT.focusField, () => listener());
  },
};

contextBridge.exposeInMainWorld('docs', api);
