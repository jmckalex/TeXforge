/**
 * The symbol palette's preload (sandboxed, context-isolated): `window.palette`, the small API of
 * shared/palette-api.ts, and nothing else. A table entry's id is all the page can send.
 * Bundled to out/palette-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { PALETTE_EVENT, PALETTE_INVOKE, PALETTE_SEND, type PaletteApi, type PaletteState } from '../shared/palette-api.ts';

const id = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 120) : '');

const api: PaletteApi = {
  state: () => ipcRenderer.invoke(PALETTE_INVOKE.state),
  insert: (v) => ipcRenderer.send(PALETTE_SEND.insert, id(v)),
  addPackage: (v) => ipcRenderer.send(PALETTE_SEND.addPackage, id(v)),
  setTab: (v) => ipcRenderer.send(PALETTE_SEND.setTab, id(v)),
  searchFocus: (on) => ipcRenderer.send(PALETTE_SEND.searchFocus, on === true),
  close: () => ipcRenderer.send(PALETTE_SEND.close),
  onState: (listener) => {
    ipcRenderer.on(PALETTE_EVENT.state, (_e, s: PaletteState) => listener(s));
  },
};

contextBridge.exposeInMainWorld('palette', api);
