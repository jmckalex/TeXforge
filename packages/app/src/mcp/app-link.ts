/**
 * The running TeXforge app, as far as the MCP server reaches it without a channel of its own
 * (docs/23-mcp.md §4): no socket, no listener.
 *
 * - The open tabs: the window keeps its view of each project (tabs, the one shown, which have
 *   unsaved changes) in `project-view.json` in the user settings folder, a moment after each
 *   change (renderer/session-view.ts), for reopening the project. That file is read here, never
 *   written. Whether the app is running comes from Chromium's single-instance lock in the same
 *   folder (`SingletonLock`, a link naming the host and process).
 * - Opening a file: the app's executable is started with `--texforge-open=<file>` and
 *   `--texforge-line=<n>`. If TeXforge is running, Electron's single-instance mechanism hands
 *   those to it (main.ts `second-instance`) and the new process quits at once; if not, it starts
 *   TeXforge with the file open. The server only ever asks for files inside its project.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { projectKey } from '@texforge/texdist';

import type { FileId } from '@texforge/protocol';

import { LINE_SWITCH, OPEN_SWITCH, PROJECT_SWITCH } from '../main/open-request.ts';


export interface TabsView {
  /** TeXforge is running with this user settings folder. */
  running: boolean;
  /** When the window last recorded its view of the project (ISO), or null if it never has. */
  recordedAt: string | null;
  tabs: Array<{ file: FileId; shown: boolean; unsaved: boolean }>;
}

/** Whether a TeXforge using `userData` is running: its single-instance lock names a live process on this computer. */
export function appRunning(userData: string): boolean {
  let target: string;
  try {
    target = fs.readlinkSync(path.join(userData, 'SingletonLock'));
  } catch {
    return false;
  }
  const m = /^(.*)-(\d+)$/.exec(target);
  if (!m) return false;
  if (m[1] !== os.hostname()) return false;
  try {
    process.kill(Number(m[2]), 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const isFileId = (v: unknown): v is FileId => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !v.startsWith('/') && !v.split('/').includes('..');

/** The tabs the window recorded for the project at `root` (main/project-tools/view-state.ts's file), read only. */
export function readTabs(userData: string, root: string): TabsView {
  const running = appRunning(userData);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(userData, 'project-view.json'), 'utf8'));
  } catch {
    return { running, recordedAt: null, tabs: [] };
  }
  const p = ((raw as { projects?: Record<string, unknown> })?.projects ?? {})[projectKey(root)] as { at?: unknown; session?: { tabs?: unknown; active?: unknown; unsaved?: unknown } } | undefined;
  const s = p?.session;
  if (!s || !Array.isArray(s.tabs)) return { running, recordedAt: typeof p?.at === 'number' ? new Date(p.at).toISOString() : null, tabs: [] };
  const unsaved = new Set(Array.isArray(s.unsaved) ? s.unsaved.filter(isFileId) : []);
  const tabs: TabsView['tabs'] = [];
  for (const t of s.tabs.slice(0, 64) as Array<{ file?: unknown }>) {
    if (!isFileId(t?.file)) continue;
    // a closed app has no unsaved text: what was unsaved was saved or dropped when it quit
    tabs.push({ file: t.file, shown: t.file === s.active, unsaved: running && unsaved.has(t.file) });
  }
  return { running, recordedAt: typeof p?.at === 'number' ? new Date(p.at).toISOString() : null, tabs };
}

export interface OpenRequest {
  /** The app's executable and the arguments before ours (development: Electron and the app's folder). */
  command: readonly string[];
  /** Absolute, real path of a file inside the project. */
  file: string;
  /** The project's folder (real path), opened if TeXforge has no window on it. */
  root: string;
  line?: number;
  env?: NodeJS.ProcessEnv;
}

/** Asks TeXforge to open a file (at a line): starts its executable with the switches, detached. */
export function askToOpen(r: OpenRequest): void {
  const [exe, ...pre] = r.command;
  if (!exe) throw new Error('no TeXforge executable to ask');
  const env = { ...(r.env ?? process.env) };
  // the new process is the app, not another server
  delete env.TEXFORGE_MCP;
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [...pre, `${PROJECT_SWITCH}=${r.root}`, `${OPEN_SWITCH}=${r.file}`, ...(r.line !== undefined ? [`${LINE_SWITCH}=${r.line}`] : [])];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', env });
  child.on('error', () => undefined);
  child.unref();
}
