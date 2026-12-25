/**
 * The preload's part for editing assistance (shared/assist-api.ts): `window.texforge.assist` and
 * `window.texforge.spelling`. The spell checker is the platform's, asked through `webFrame` in
 * this renderer (no round trip to main per word); everything that touches files goes to main.
 */

import { ipcRenderer, webFrame, webUtils } from 'electron';

import { ASSIST_EVENT, ASSIST_INVOKE, type AssistApi, type SpellingApi } from '../shared/assist-api.ts';

const bibListeners = new Set<(path: string) => void>();
ipcRenderer.on(ASSIST_EVENT.bibChanged, (_e, path: string) => {
  for (const l of bibListeners) l(path);
});

export const assistApi: AssistApi = {
  bibs: (names, known) => ipcRenderer.invoke(ASSIST_INVOKE.bibs, names, known),
  onBibChanged: (listener) => {
    bibListeners.add(listener);
    return () => {
      bibListeners.delete(listener);
    };
  },
  describeDrop: (paths) => ipcRenderer.invoke(ASSIST_INVOKE.describeDrop, paths),
  saveImage: (bytes, options) => ipcRenderer.invoke(ASSIST_INVOKE.saveImage, bytes, options),
  reveal: (file) => ipcRenderer.invoke(ASSIST_INVOKE.reveal, file),
  definers: (queries) => ipcRenderer.invoke(ASSIST_INVOKE.definers, queries),
  installed: (names) => ipcRenderer.invoke(ASSIST_INVOKE.installed, names),
  clipboard: () => ipcRenderer.invoke(ASSIST_INVOKE.clipboard),
  lint: (request) => ipcRenderer.invoke(ASSIST_INVOKE.lint, request),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  platform: process.platform,
};

export const spellingApi: SpellingApi = {
  misspelt: (words) => (Array.isArray(words) ? words.slice(0, 64).map((w) => typeof w === 'string' && w.length < 100 && webFrame.isWordMisspelled(w)) : []),
  suggestions: (word) => (typeof word === 'string' && word.length < 100 ? webFrame.getWordSuggestions(word).slice(0, 8) : []),
  menu: (request) => ipcRenderer.invoke(ASSIST_INVOKE.spellMenu, request),
};
