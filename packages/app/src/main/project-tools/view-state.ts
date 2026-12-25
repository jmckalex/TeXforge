/**
 * What the preview shows, remembered per project (zoom mode, spread, thumbnails, the horizontal
 * lock), and the window as it was left (`session`: the editor's tabs and their places, the
 * preview's place, the file list's open folders; renderer/session-view.ts): main's small
 * store `project-view.json` beside the user settings, keyed by the project folder's real path.
 * Nothing in the project is written for it. (View → Show Changes from Git is a user setting,
 * `ui.gitMarks`, so that the menu shows it as a checkbox.)
 */

import fs from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { projectKey } from '@texforge/texdist';

import type { PreviewPlace, PreviewSpread, PreviewZoom, ProjectViewState, SessionView, TabView, TextPlace, ToolsViewState } from '../../shared/project-tools-api.ts';
import { normalizeFileId } from '../files.ts';
import { checkRelative, resolveInside } from '../paths.ts';

export const VIEW_STATE_FILE = 'project-view.json';
const MAX_PROJECTS = 200;

/** What a kept session view may hold: tabs, open folders, and the largest line or column taken. */
export const SESSION_VIEW_LIMITS = { tabs: 64, folders: 500, line: 10_000_000, offset: 100_000 } as const;

interface Stored {
  version: 1;
  projects: Record<string, ProjectViewState & { at?: number; session?: SessionView }>;
}

/** A project-relative path as the window names files, or null (absolute, `..`, too long, not a string). */
function fileId(raw: unknown): string | null {
  try {
    checkRelative(raw);
    const id = normalizeFileId(raw as string);
    return id.split('/').includes('..') ? null : id;
  } catch {
    return null;
  }
}

const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const finite = (v: unknown, limit: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit;

function textPlace(raw: unknown): TextPlace | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || !whole(r['line'], 1, SESSION_VIEW_LIMITS.line) || !whole(r['column'], 0, SESSION_VIEW_LIMITS.line)) return null;
  return { line: r['line'], column: r['column'] };
}

function tabView(raw: unknown): TabView | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const file = fileId(r['file']);
  const head = textPlace(r['head']);
  if (file === null || head === null) return null;
  const tab: TabView = { file, anchor: textPlace(r['anchor']) ?? head, head };
  const top = r['top'] as Record<string, unknown> | undefined;
  if (top && typeof top === 'object' && whole(top['line'], 1, SESSION_VIEW_LIMITS.line) && finite(top['offset'], SESSION_VIEW_LIMITS.offset)) tab.top = { line: top['line'], offset: top['offset'] };
  return tab;
}

function previewPlace(raw: unknown): PreviewPlace | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || !whole(r['page'], 0, 1_000_000) || !finite(r['x'], SESSION_VIEW_LIMITS.offset) || !finite(r['y'], SESSION_VIEW_LIMITS.offset)) return null;
  return { page: r['page'], x: r['x'], y: r['y'] };
}

/**
 * The window's view as the renderer sent it (or as the file had it), checked field by field: a
 * tab with a bad path or place is dropped, a repeated one kept once, `active` only if it is one
 * of the tabs; null if it is not a view at all.
 */
export function sanitizeSessionView(raw: unknown): SessionView | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r['tabs'])) return null;
  const tabs: TabView[] = [];
  const seen = new Set<string>();
  for (const t of r['tabs'].slice(0, SESSION_VIEW_LIMITS.tabs)) {
    const tab = tabView(t);
    if (!tab || seen.has(tab.file)) continue;
    seen.add(tab.file);
    tabs.push(tab);
  }
  const active = fileId(r['active']);
  const view: SessionView = { tabs, active: active !== null && seen.has(active) ? active : null };
  const preview = previewPlace(r['preview']);
  if (preview) view.preview = preview;
  if (Array.isArray(r['folders'])) {
    const folders = [...new Set(r['folders'].slice(0, SESSION_VIEW_LIMITS.folders).map(fileId).filter((f): f is string => f !== null))];
    if (folders.length > 0) view.folders = folders;
  }
  if (Array.isArray(r['unsaved'])) {
    const unsaved = [...new Set(r['unsaved'].slice(0, SESSION_VIEW_LIMITS.tabs).map(fileId).filter((f): f is string => f !== null && seen.has(f)))];
    if (unsaved.length > 0) view.unsaved = unsaved;
  }
  // the AI side bar's switches (docs/27): APA 7th, kept only while it is on
  if ((r['ai'] as { style?: unknown } | null | undefined)?.style === 'apa7') view.ai = { style: 'apa7' };
  return view;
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

/**
 * The view kept for a project, less the tabs of files that are gone or are no longer files of
 * the project (moved away, or reached through a link that now leads outside it while projects
 * are confined), and less the open folders that are gone: dropped quietly.
 */
export async function existingSessionView(root: string, view: SessionView | null): Promise<SessionView | null> {
  if (!view) return null;
  const isFile = (rel: string): Promise<boolean> => resolveInside(root, rel).then((abs) => stat(abs)).then((s) => s.isFile(), () => false);
  const isFolder = (rel: string): Promise<boolean> => resolveInside(root, rel).then((abs) => stat(abs)).then((s) => s.isDirectory(), () => false);
  const keep = await Promise.all(view.tabs.map((t) => isFile(t.file)));
  const tabs = view.tabs.filter((_t, i) => keep[i]);
  const out: SessionView = { tabs, active: view.active !== null && tabs.some((t) => t.file === view.active) ? view.active : null };
  if (view.preview) out.preview = view.preview;
  if (view.ai) out.ai = view.ai;
  if (view.folders) {
    const there = await Promise.all(view.folders.map(isFolder));
    const folders = view.folders.filter((_f, i) => there[i]);
    if (folders.length > 0) out.folders = folders;
  }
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
      for (const [k, v] of Object.entries(raw.projects ?? {})) {
        if (!path.isAbsolute(k)) continue;
        const session = sanitizeSessionView(v?.session);
        projects[k] = { ...sanitizeViewState(v), ...(typeof v?.at === 'number' ? { at: v.at } : {}), ...(session ? { session } : {}) };
      }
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
    const { at: _at, session, ...project } = p ?? {};
    void _at;
    return { project, ...(session?.preview ? { place: session.preview } : {}) };
  }

  /** The window as it was left in the project, if it was kept (renderer/session-view.ts). */
  getSession(root: string | null): SessionView | null {
    if (!root) return null;
    return this.#read().projects[projectKey(root)]?.session ?? null;
  }

  /** Keep the window's view for the project (checked; a view that is not one is ignored). */
  setSession(root: string | null, raw: unknown): void {
    const view = sanitizeSessionView(raw);
    if (!root || !view) return;
    const s = this.#read();
    const key = projectKey(root);
    s.projects[key] = { ...s.projects[key], session: view, at: Date.now() };
    this.#write(s);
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
