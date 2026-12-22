/** The preload's part for the bibliography commands (shared/bib-tools-api.ts): `window.texforge.bibTools`. */

import { ipcRenderer } from 'electron';

import { BIB_TOOLS_INVOKE, type BibToolsApi } from '../shared/bib-tools-api.ts';

export const bibToolsApi: BibToolsApi = {
  extract: (request) => ipcRenderer.invoke(BIB_TOOLS_INVOKE.extract, request),
};
