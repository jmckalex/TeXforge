/**
 * Preload (sandboxed, context-isolated): exposes `window.texforge`, the narrow API of
 * shared/api.ts, and hands the port to the core to the page. Nothing else from Electron or Node
 * reaches the page. Bundled to out/preload.cjs; a sandboxed preload may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import {
  CORE_PORT_MESSAGE,
  EVENT,
  INVOKE,
  SEND,
  type AppEvents,
  type CorePortMessage,
  type TexforgeApi,
} from '../shared/api.ts';
import { AI_INVOKE, AI_SEND } from '../shared/ai-api.ts';
import { COMMANDS_INVOKE, COMMANDS_SEND } from '../shared/commands-api.ts';
import { DOCS_INVOKE } from '../shared/docs-api.ts';
import { PICTURE_INVOKE, PICTURE_SEND } from '../shared/picture-api.ts';
import { TABLE_INVOKE, TABLE_SEND } from '../shared/table-api.ts';
import { ASSISTANT_SEND } from '../shared/assistant-api.ts';
import { PROJECT_TOOLS_INVOKE } from '../shared/project-tools-api.ts';
import { RENAME_INVOKE } from '../shared/rename-api.ts';
import { BIB_FETCH_INVOKE } from '../shared/bib-fetch-api.ts';
import { SCRIPTS_INVOKE, SCRIPTS_SEND } from '../shared/scripts-api.ts';
import { TEX_FILES_INVOKE, TEX_FILES_SEND } from '../shared/tex-files-api.ts';
import { assistApi, spellingApi } from './assist-preload.ts';
import { bibToolsApi } from './bib-tools-preload.ts';

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
/** Events whose last payload is replayed to a listener that subscribes late. */
const STICKY = new Set<string>(['core-state']);
const lastPayload = new Map<string, unknown>();

ipcRenderer.on(EVENT.app, (_event, name: string, payload: unknown) => {
  if (STICKY.has(name)) lastPayload.set(name, payload);
  for (const l of listeners.get(name) ?? []) {
    try {
      l(payload);
    } catch (err) {
      console.error(err);
    }
  }
});

// A MessagePort cannot cross the context bridge; it is posted to the page's own window, which
// is how Electron documents handing a port to a context-isolated page.
ipcRenderer.on(EVENT.corePort, (event, info: Omit<CorePortMessage, 'type'>) => {
  const message: CorePortMessage = { type: CORE_PORT_MESSAGE, generation: info.generation, core: info.core, reason: info.reason, slot: info.slot };
  window.postMessage(message, window.location.origin, event.ports);
});

const api: TexforgeApi = {
  project: {
    current: () => ipcRenderer.invoke(INVOKE.projectCurrent),
    openDialog: () => ipcRenderer.invoke(INVOKE.projectOpenDialog),
    openRecent: (root) => ipcRenderer.invoke(INVOKE.projectOpenRecent, root),
    recent: () => ipcRenderer.invoke(INVOKE.projectRecent),
    files: () => ipcRenderer.invoke(INVOKE.projectFiles),
    listing: () => ipcRenderer.invoke(INVOKE.projectListing),
    fileMenu: (target) => ipcRenderer.invoke(INVOKE.projectFileMenu, target),
    rename: (path, name) => ipcRenderer.invoke(INVOKE.projectRename, path, name),
    reveal: (path) => ipcRenderer.invoke(INVOKE.projectReveal, path),
    trash: (path, unsaved) => ipcRenderer.invoke(INVOKE.projectTrash, path, unsaved),
    newFolder: (parent) => ipcRenderer.invoke(INVOKE.projectNewFolder, parent),
    newFile: (folder) => ipcRenderer.invoke(INVOKE.projectNewFile, folder),
    requestTrust: (kind) => ipcRenderer.invoke(INVOKE.projectRequestTrust, kind),
    outsideOptions: (p) => ipcRenderer.invoke(INVOKE.projectOutsideOptions, p),
    allowOutside: (p, scope) => ipcRenderer.invoke(INVOKE.projectAllowOutside, p, scope),
    outsideList: () => ipcRenderer.invoke(INVOKE.projectOutsideList),
    installMiktexPackage: (pkg) => ipcRenderer.invoke(INVOKE.projectInstallMiktex, pkg),
    removeOutside: (p) => ipcRenderer.invoke(INVOKE.projectRemoveOutside, p),
    setWrapMode: (mode) => ipcRenderer.invoke(INVOKE.projectSetWrapMode, mode),
    showDocument: (file) => ipcRenderer.invoke(INVOKE.projectShowDocument, file),
    engineNeeds: (file, loads) => ipcRenderer.invoke(INVOKE.projectEngineNeeds, file, loads),
    runEngine: (file, run) => ipcRenderer.invoke(INVOKE.projectRunEngine, file, run),
    exportDialog: (document) => ipcRenderer.invoke(INVOKE.projectExportDialog, document),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke(INVOKE.shellOpenExternal, url),
    reveal: (path) => ipcRenderer.invoke(INVOKE.shellReveal, path),
  },
  fs: {
    read: (path) => ipcRenderer.invoke(INVOKE.fsRead, path),
    readBytes: (path) => ipcRenderer.invoke(INVOKE.fsReadBytes, path),
    write: (path, text, format, expect) => ipcRenderer.invoke(INVOKE.fsWrite, path, text, format, expect),
    saveAs: (request) => ipcRenderer.invoke(INVOKE.fsSaveAs, request),
  },
  settings: {
    get: () => ipcRenderer.invoke(INVOKE.settingsGet),
    set: (patch) => ipcRenderer.invoke(INVOKE.settingsSet, patch),
  },
  core: {
    connect: (slot = 0) => ipcRenderer.send(SEND.coreConnect, slot),
    disconnect: (slot) => ipcRenderer.send(SEND.coreDisconnect, slot),
    show: (slot) => ipcRenderer.send(SEND.coreShow, slot),
  },
  window: {
    setDirty: (dirty) => ipcRenderer.send(SEND.windowSetDirty, dirty === true),
    closeAfterSave: () => ipcRenderer.send(SEND.windowCloseAfterSave),
    close: () => ipcRenderer.send(SEND.windowClose),
    openHelp: (anchor) => ipcRenderer.send(SEND.windowOpenHelp, anchor),
    shownTextSize: (px) => ipcRenderer.send(SEND.windowTextSize, px),
    changeWidth: (dx) => ipcRenderer.invoke(INVOKE.windowChangeWidth, dx),
    editorMenu: (target) => ipcRenderer.invoke(INVOKE.editorMenu, target),
    previewMenu: (lines) => ipcRenderer.invoke(INVOKE.previewMenu, lines),
    panelMenu: (target) => ipcRenderer.invoke(INVOKE.panelMenu, target),
  },
  commands: {
    run: (id) => ipcRenderer.invoke(COMMANDS_INVOKE.run, id),
    menuItems: () => ipcRenderer.invoke(COMMANDS_INVOKE.menuItems),
    runMenuItem: (ref, label) => ipcRenderer.invoke(COMMANDS_INVOKE.runMenuItem, ref, label),
    menuCommand: (id) => ipcRenderer.invoke(COMMANDS_INVOKE.menuCommand, id),
    pickFile: (purpose) => ipcRenderer.invoke(COMMANDS_INVOKE.pickFile, purpose),
    saveLog: (name, text) => ipcRenderer.invoke(COMMANDS_INVOKE.saveLog, name, text),
    docFacts: (facts) => ipcRenderer.send(COMMANDS_SEND.docFacts, facts),
    docEngine: (engine) => ipcRenderer.send(COMMANDS_SEND.docEngine, engine),
    sessionFacts: (nonce, facts) => ipcRenderer.send(COMMANDS_SEND.sessionFacts, String(nonce), facts),
  },
  projectTools: {
    search: (request) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.search, request),
    cancelSearch: () => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.cancelSearch),
    replace: (request) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.replace, request),
    undoReplace: (path) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.undoReplace, path),
    gitHead: (path, known) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.gitHead, path, known),
    viewState: () => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.viewState),
    setViewState: (patch) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.setViewState, patch),
    readInput: (name) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.readInput, name),
    sessionView: () => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.sessionView),
    setSessionView: (root, view) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.setSessionView, root, view),
    lastPages: () => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.lastPages),
    saveLastPages: (root, pages) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.saveLastPages, root, pages),
  },
  assist: assistApi,
  rename: {
    bibliographies: (names) => ipcRenderer.invoke(RENAME_INVOKE.bibliographies, names),
    writeBibliography: (request) => ipcRenderer.invoke(RENAME_INVOKE.writeBibliography, request),
    undoBibliography: (path) => ipcRenderer.invoke(RENAME_INVOKE.undoBibliography, path),
  },
  bibFetch: {
    fetch: (input) => ipcRenderer.invoke(BIB_FETCH_INVOKE.fetch, input),
  },
  spelling: spellingApi,
  bibTools: bibToolsApi,
  ai: {
    state: (backend) => ipcRenderer.invoke(AI_INVOKE.state, backend),
    send: (message) => ipcRenderer.invoke(AI_INVOKE.send, message),
    stop: (turn) => ipcRenderer.send(AI_SEND.stop, turn),
    forget: (conversation) => ipcRenderer.send(AI_SEND.forget, conversation),
    access: () => ipcRenderer.invoke(AI_INVOKE.access),
    allow: () => ipcRenderer.invoke(AI_INVOKE.allow),
    openSettings: (part) => ipcRenderer.send(AI_SEND.openSettings, part === 'assistant' ? part : undefined),
    look: () => ipcRenderer.send(AI_SEND.look),
  },
  scripts: {
    load: () => ipcRenderer.invoke(SCRIPTS_INVOKE.load),
    menu: (state) => ipcRenderer.send(SCRIPTS_SEND.menu, state),
    openFolder: () => ipcRenderer.invoke(SCRIPTS_INVOKE.openFolder),
    importDialog: () => ipcRenderer.invoke(SCRIPTS_INVOKE.importDialog),
    write: (source, name, text, expect) => ipcRenderer.invoke(SCRIPTS_INVOKE.write, source, name, text, expect),
  },
  assistant: {
    answer: (nonce, answer) => ipcRenderer.send(ASSISTANT_SEND.answer, String(nonce), answer),
    disconnect: () => ipcRenderer.send(ASSISTANT_SEND.disconnect),
  },
  picture: {
    open: (request) => ipcRenderer.invoke(PICTURE_INVOKE.open, request),
    applied: (nonce, result) => ipcRenderer.send(PICTURE_SEND.applied, String(nonce), result),
    focus: (link) => ipcRenderer.send(PICTURE_SEND.focus, Number(link)),
  },
  table: {
    open: (request) => ipcRenderer.invoke(TABLE_INVOKE.open, request),
    applied: (nonce, result) => ipcRenderer.send(TABLE_SEND.applied, String(nonce), result),
    focus: (link) => ipcRenderer.send(TABLE_SEND.focus, Number(link)),
  },
  docs: {
    open: (name) => ipcRenderer.invoke(DOCS_INVOKE.open, typeof name === 'string' ? name.slice(0, 120) : ''),
  },
  texFiles: {
    open: (request) => ipcRenderer.invoke(TEX_FILES_INVOKE.open, request),
    complete: (prefix) => ipcRenderer.invoke(TEX_FILES_INVOKE.complete, typeof prefix === 'string' ? prefix.slice(0, 100) : ''),
    shown: (readOnly) => ipcRenderer.send(TEX_FILES_SEND.shown, readOnly === true),
  },
  updates: {
    answer: (version, choice) => ipcRenderer.invoke(INVOKE.updatesAnswer, version, choice),
  },
  on<K extends keyof AppEvents>(event: K, listener: (payload: AppEvents[K]) => void): () => void {
    const set = listeners.get(event) ?? new Set<Listener>();
    listeners.set(event, set);
    const l = listener as Listener;
    set.add(l);
    if (lastPayload.has(event)) {
      const payload = lastPayload.get(event);
      queueMicrotask(() => set.has(l) && l(payload));
    }
    return () => {
      set.delete(l);
    };
  },
};

contextBridge.exposeInMainWorld('texforge', api);
