/**
 * The report window's preload (sandboxed, context-isolated): `window.report`, the small API of
 * shared/report-api.ts, and nothing else. The page can hand main text, never a URL.
 * Bundled to out/report-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { REPORT_INVOKE, REPORT_SEND, type ReportApi } from '../shared/report-api.ts';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const api: ReportApi = {
  state: () => ipcRenderer.invoke(REPORT_INVOKE.state),
  copy: (t) => ipcRenderer.invoke(REPORT_INVOKE.copy, text(t)),
  openIssue: (title, words, details) => ipcRenderer.invoke(REPORT_INVOKE.openIssue, text(title), text(words), text(details)),
  close: () => ipcRenderer.send(REPORT_SEND.close),
};

contextBridge.exposeInMainWorld('report', api);
