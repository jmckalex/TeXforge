/**
 * The bibliography panel's preload (sandboxed, context-isolated): `window.bibPanel`, the small API
 * of shared/bib-panel-api.ts, and nothing else. Citation keys and a command name are all the page
 * can send; main checks both. Bundled to out/bib-panel-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { BIB_PANEL_EVENT, BIB_PANEL_INVOKE, BIB_PANEL_SEND, MAX_CITE_KEYS, type BibPanelApi, type BibPanelState } from '../shared/bib-panel-api.ts';

const word = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const keys = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, MAX_CITE_KEYS).map((k) => word(k, 200)) : []);

const api: BibPanelApi = {
  state: () => ipcRenderer.invoke(BIB_PANEL_INVOKE.state),
  data: () => ipcRenderer.invoke(BIB_PANEL_INVOKE.data),
  insert: (k, command) => ipcRenderer.send(BIB_PANEL_SEND.insert, keys(k), word(command, 40)),
  setCommand: (command) => ipcRenderer.send(BIB_PANEL_SEND.setCommand, word(command, 40)),
  searchFocus: (on) => ipcRenderer.send(BIB_PANEL_SEND.searchFocus, on === true),
  close: () => ipcRenderer.send(BIB_PANEL_SEND.close),
  onState: (listener) => {
    ipcRenderer.on(BIB_PANEL_EVENT.state, (_e, s: BibPanelState) => listener(s));
  },
  onChanged: (listener) => {
    ipcRenderer.on(BIB_PANEL_EVENT.changed, () => listener());
  },
  onFocusSearch: (listener) => {
    ipcRenderer.on(BIB_PANEL_EVENT.focusSearch, () => listener());
  },
};

contextBridge.exposeInMainWorld('bibPanel', api);
