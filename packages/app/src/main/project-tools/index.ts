/**
 * Main's side of the project tools (handover/project-tools.md; shared/project-tools-api.ts):
 * Find in Project (a worker thread reads and matches the files), Replace in files not open
 * (written by main, inside the project only), the HEAD copy of a file for the change marks (read
 * from the repository by main itself, git/), the preview's view state per project, the window
 * as it was left in each project (its tabs and places, view-state.ts; the last session's pages,
 * ../last-pages.ts), and a TeX input outside the project for the word count (read-input.ts,
 * under the outside rule).
 *
 * Every handler identifies its window by the sender (our own page only) and checks every
 * argument. Nothing here runs a program: in particular git is never run (docs/11 §3, "Git").
 */

import path from 'node:path';

import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';

import { SEARCH_LIMITS, type ExpectedMatch, type ReplaceRequest, type SearchOptions, type SearchRequest, type SearchResponse } from '../../shared/project-search.ts';
import { PROJECT_TOOLS_INVOKE, type GitHeadReply, type LastPages, type ReplaceReply, type SessionView, type UndoReplaceReply } from '../../shared/project-tools-api.ts';
import { listProjectFiles, normalizeFileId } from '../files.ts';
import { LastPagesStore } from '../last-pages.ts';
import { linkedOutsideBib } from '../linked-bib.ts';
import { holdQuit } from '../quit-hold.ts';
import { checkRelative, isWithin } from '../paths.ts';
import { realPathOf } from '../outside.ts';
import { setMenuView } from '../registry-menu.ts';
import { editsLinkedBibs, type UserSettingsStore } from '../settings.ts';
import type { WindowManager, WindowRecord } from '../windows.ts';
import { GitHost } from './git-host.ts';
import { readInput } from './read-input.ts';
import { replaceInFile, undoReplace, type LinkedBib, type ReplaceDone } from './replace.ts';
import { emptyResponse, SearchHost } from './search-host.ts';
import { existingSessionView, sanitizeViewState, ViewStateStore } from './view-state.ts';

export interface ProjectToolsContext {
  windows: WindowManager;
  settings: UserSettingsStore;
  /** Where `project-view.json` is kept (the user settings folder). */
  dir: string;
  /** TeXforge's own data folder, where the last session's pages are kept (default: `dir`). */
  dataDir?: string;
  /** out/project-search-worker.cjs */
  workerFile: string;
  /** out/project-git-worker.cjs (default: beside `workerFile`). */
  gitWorkerFile?: string;
}

const MAX_BUFFER_CHARS = 64 * 1024 * 1024;
const MAX_REPLACE = 10_000;

// ---------------------------------------------------------------- checking what the page sends

function relPath(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('refused: not a path');
  checkRelative(raw);
  return normalizeFileId(raw);
}

function searchOptions(raw: unknown): SearchOptions {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o['query'] !== 'string' || o['query'].length > SEARCH_LIMITS.maxQuery) throw new Error('refused: bad query');
  return { query: o['query'], regex: o['regex'] === true, matchCase: o['matchCase'] === true, wholeWord: o['wholeWord'] === true };
}

function searchRequest(raw: unknown): SearchRequest {
  const r = (raw ?? {}) as Record<string, unknown>;
  const buffers = Array.isArray(r['buffers']) ? r['buffers'] : [];
  if (buffers.length > 2_000) throw new Error('refused: too many buffers');
  let total = 0;
  const out: SearchRequest = {
    options: searchOptions(r['options']),
    buffers: buffers.map((b: unknown) => {
      const bb = (b ?? {}) as Record<string, unknown>;
      if (typeof bb['text'] !== 'string') throw new Error('refused: bad buffer');
      total += bb['text'].length;
      if (total > MAX_BUFFER_CHARS) throw new Error('refused: buffers too large');
      return { path: relPath(bb['path']), text: bb['text'] };
    }),
  };
  if (r['replace'] !== undefined) {
    if (typeof r['replace'] !== 'string' || r['replace'].length > MAX_REPLACE) throw new Error('refused: bad replacement');
    out.replace = r['replace'];
  }
  return out;
}

function replaceRequest(raw: unknown): ReplaceRequest {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r['replace'] !== 'string' || r['replace'].length > MAX_REPLACE) throw new Error('refused: bad replacement');
  const req: ReplaceRequest = { path: relPath(r['path']), options: searchOptions(r['options']), replace: r['replace'] };
  if (r['only'] !== undefined) {
    if (!Array.isArray(r['only']) || r['only'].length > SEARCH_LIMITS.maxMatches) throw new Error('refused: bad match list');
    req.only = r['only'].map((m: unknown): ExpectedMatch => {
      const mm = (m ?? {}) as Record<string, unknown>;
      if (!Number.isInteger(mm['from']) || !Number.isInteger(mm['to']) || typeof mm['text'] !== 'string') throw new Error('refused: bad match');
      return { from: mm['from'] as number, to: mm['to'] as number, text: mm['text'] };
    });
  }
  return req;
}

// ---------------------------------------------------------------- the handlers

/** How long quitting waits for the last session's pages to be written. */
const QUIT_WAIT_MS = 3000;

export function registerProjectTools(ctx: ProjectToolsContext): { dispose(): void } {
  const { windows, settings } = ctx;
  const searches = new SearchHost(ctx.workerFile);
  const views = new ViewStateStore(ctx.dir);
  const lastPages = new LastPagesStore(ctx.dataDir ?? ctx.dir);
  /** Undo for replaces in closed files: window id → path → what was there. */
  const undo = new Map<number, Map<string, ReplaceDone>>();
  /** The git reader, in its worker thread (git-host.ts, git-worker.ts). */
  const gits = new GitHost(ctx.gitWorkerFile ?? path.join(path.dirname(ctx.workerFile), 'project-git-worker.cjs'));

  const sender = (event: IpcMainInvokeEvent): WindowRecord => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    return record;
  };
  const rootOf = (record: WindowRecord): string => {
    if (!record.project) throw new Error('this window has no project');
    return record.project.root;
  };
  const handle = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => fn(sender(event), ...args));
  };
  const readsOutside = (): boolean => settings.get().outsideFiles !== 'ask';
  // the user's bib.treatLinkedAsProject: a .bib link in the project to a .bib file outside it is the
  // project's own for search and replace (linked-bib.ts decides, from real paths, each time)
  const linkedBib = (root: string): LinkedBib | undefined => (editsLinkedBibs(settings.get()) ? (rel) => linkedOutsideBib(root, rel) : undefined);

  handle(PROJECT_TOOLS_INVOKE.search, async (record, raw): Promise<SearchResponse> => {
    const root = rootOf(record);
    const req = searchRequest(raw);
    if (req.options.query === '') return emptyResponse(true);
    const listing = await listProjectFiles(root, SEARCH_LIMITS.maxFiles);
    const linked = linkedBib(root);
    const files = await Promise.all(
      listing.map(async (f) => {
        // a file through a link, or in a linked folder: is its real path outside the project?
        let outside = (f.link === true || f.via !== undefined) && !isWithin(root, realPathOf(path.join(root, ...f.path.split('/'))));
        if (outside && linked && f.link === true && f.via === undefined && (await linked(f.path)) !== null) outside = false;
        return { path: f.path, size: f.size, outside };
      }),
    );
    const response = await searches.search(record.id, { root, files, options: req.options, ...(req.replace !== undefined ? { replace: req.replace } : {}), buffers: req.buffers, readsOutside: readsOutside() });
    return { ...response, readsOutside: readsOutside() };
  });

  handle(PROJECT_TOOLS_INVOKE.cancelSearch, (record) => searches.cancel(record.id));

  handle(PROJECT_TOOLS_INVOKE.replace, async (record, raw): Promise<ReplaceReply> => {
    const root = rootOf(record);
    const req = replaceRequest(raw);
    const reply = await replaceInFile(
      root,
      req,
      (d) => {
        const m = undo.get(record.id) ?? new Map<string, ReplaceDone>();
        m.set(`${root}\0${d.path}`, d);
        undo.set(record.id, m);
      },
      linkedBib(root),
    );
    if (reply.ok) record.watcher?.ownWrite(reply.path, reply.stamp);
    return reply;
  });

  handle(PROJECT_TOOLS_INVOKE.undoReplace, async (record, raw): Promise<UndoReplaceReply> => {
    const root = rootOf(record);
    const rel = relPath(raw);
    const d = undo.get(record.id)?.get(`${root}\0${rel}`);
    if (!d) return { path: rel, ok: false, message: `nothing to undo in ${rel}` };
    const reply = await undoReplace(root, d, linkedBib(root));
    if (reply.ok) {
      undo.get(record.id)?.delete(`${root}\0${rel}`);
      record.watcher?.ownWrite(rel, reply.stamp);
    }
    return reply;
  });

  handle(PROJECT_TOOLS_INVOKE.gitHead, async (record, rawPath, rawKnown): Promise<GitHeadReply> => {
    const root = rootOf(record);
    const rel = relPath(rawPath);
    const known = typeof rawKnown === 'string' && /^[0-9a-f]{40}$/.test(rawKnown) ? rawKnown : undefined;
    // View → Show Changes from Git off: nothing is read at all.
    if (settings.get().ui.gitMarks === false) return { kind: 'none', reason: 'off' };
    // The outside-read rule (docs/11 §3): by default the repository may be read wherever it is;
    // in "ask" mode only inside the project or under the project's grants, and then a repository
    // above the project shows no marks rather than a question. The worker gets the rule as data.
    const roots = readsOutside() ? null : [root, ...windows.outside.paths(root)];
    return gits.head({ root, roots, file: path.join(root, ...rel.split('/')), ...(known ? { known } : {}) });
  });

  // (the View menu's lock, spread and thumbnails items show the window's: setMenuView; what the
  // project has not kept is the default until the renderer says otherwise)
  handle(PROJECT_TOOLS_INVOKE.viewState, (record) => {
    const v = views.get(record.project?.root ?? null);
    setMenuView(record, { horizontalLock: false, spread: 'single', thumbnails: false, ...v.project });
    return v;
  });
  handle(PROJECT_TOOLS_INVOKE.setViewState, (record, raw) => {
    const p = (raw ?? {}) as { project?: unknown };
    if (p.project === undefined) return;
    views.set(record.project?.root ?? null, { project: p.project });
    setMenuView(record, sanitizeViewState(p.project));
  });

  // The window as it was left (renderer/session-view.ts) and the last session's pages (renderer/last-pages.ts).
  handle(PROJECT_TOOLS_INVOKE.sessionView, async (record): Promise<SessionView | null> => {
    const root = record.project?.root ?? null;
    return root ? existingSessionView(root, views.getSession(root)) : null;
  });
  // (each for the project it was asked for: a window that has just been given another one may still ask for the last)
  handle(PROJECT_TOOLS_INVOKE.setSessionView, (record, root, raw) => {
    if (record.project && root === record.project.root) views.setSession(root, raw);
  });
  handle(PROJECT_TOOLS_INVOKE.lastPages, async (record): Promise<LastPages | null> => {
    const root = record.project?.root;
    return root ? lastPages.read(root) : null;
  });
  handle(PROJECT_TOOLS_INVOKE.saveLastPages, async (record, root, raw) => {
    if (record.project && root === record.project.root) await lastPages.write(root, raw);
  });
  // pages kept as the last window closes are written before the app quits (for a moment at most)
  holdQuit(app, { busy: () => lastPages.busy, idle: () => lastPages.idle(), maxMs: QUIT_WAIT_MS });

  // A TeX input for the word count, outside the project only as the outside rule allows (read-input.ts).
  handle(PROJECT_TOOLS_INVOKE.readInput, async (record, raw) => {
    const root = rootOf(record);
    return readInput({ root: realPathOf(root), readsOutside: readsOutside(), covers: (p) => windows.outside.covers(root, p) }, raw);
  });

  return {
    dispose: () => {
      searches.dispose();
      gits.dispose();
    },
  };
}
