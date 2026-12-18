/**
 * What the preview shows, remembered per project (zoom mode, spread, thumbnails, the horizontal
 * lock): main's small
 * store `project-view.json` beside the user settings, keyed by the project folder's real path.
 * Nothing in the project is written for it. (View → Show Changes from Git is a user setting,
 * `ui.gitMarks`, so that the menu shows it as a checkbox.)
 */

import fs from 'node:fs';
import path from 'node:path';

import { projectKey } from '@texforge/texdist';

import type { PreviewSpread, PreviewZoom, ProjectViewState, ToolsViewState } from '../../shared/project-tools-api.ts';

export const VIEW_STATE_FILE = 'project-view.json';
const MAX_PROJECTS = 200;

interface Stored {
  version: 1;
  projects: Record<string, ProjectViewState & { at?: number }>;
}

/** A patch from the renderer, checked field by field; anything else is dropped. */
export function sanitizeViewState(raw: unknown): ProjectViewState {
  const out: ProjectViewState = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  const z = r['zoom'] as Record<string, unknown> | undefined;
  if (z && typeof z === 'object') {
    if (z['mode'] === 'fit-width' || z['mode'] === 'fit-page') out.zoom = { mode: z['mode'] } as PreviewZoom;
    else if (z['mode'] === 'scale' && typeof z['scale'] === 'number' && Number.isFinite(z['scale']) && z['scale'] >= 0.1 && z['scale'] <= 8) out.zoom = { mode: 'scale', scale: z['scale'] };
  }
  if (r['spread'] === 'single' || r['spread'] === 'pairs' || r['spread'] === 'book') out.spread = r['spread'] as PreviewSpread;
  if (typeof r['thumbnails'] === 'boolean') out.thumbnails = r['thumbnails'];
  if (typeof r['firstAlone'] === 'boolean') out.firstAlone = r['firstAlone'];
  if (typeof r['horizontalLock'] === 'boolean') out.horizontalLock = r['horizontalLock'];
  return out;
}

export class ViewStateStore {
  readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, VIEW_STATE_FILE);
  }

  #read(): Stored {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Stored>;
      const projects: Stored['projects'] = {};
      for (const [k, v] of Object.entries(raw.projects ?? {})) if (path.isAbsolute(k)) projects[k] = { ...sanitizeViewState(v), ...(typeof v?.at === 'number' ? { at: v.at } : {}) };
      return { version: 1, projects };
    } catch {
      return { version: 1, projects: {} };
    }
  }

  #write(s: Stored): void {
    // the most recently used projects only
    const keys = Object.keys(s.projects).sort((a, b) => (s.projects[b]!.at ?? 0) - (s.projects[a]!.at ?? 0));
    for (const k of keys.slice(MAX_PROJECTS)) delete s.projects[k];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get(root: string | null): ToolsViewState {
    const s = this.#read();
    const p = root ? s.projects[projectKey(root)] : undefined;
    const { at: _at, ...project } = p ?? {};
    void _at;
    return { project };
  }

  set(root: string | null, patch: { project?: unknown }): void {
    const s = this.#read();
    if (root && patch.project !== undefined) {
      const key = projectKey(root);
      s.projects[key] = { ...s.projects[key], ...sanitizeViewState(patch.project), at: Date.now() };
    }
    this.#write(s);
  }
}
