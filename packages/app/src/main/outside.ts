/**
 * Files outside the project (docs/03 "Files outside the project"): a project may read its own
 * folder and the TeX trees; a file elsewhere (a bibliography kept in one place for every paper,
 * macros in a sibling folder) only if the user allowed this project to read it. The session
 * reports a refused path with a diagnostic carrying `needs: 'outside-file'` and the `path`; the
 * window offers to allow it; main asks in its own dialog, keeps the grant here, and the project is
 * re-opened with the path in `BuildSettings.outside`.
 *
 * The grants are kept by main in `outside-grants.json` in the user settings directory, beside
 * the programs grant (programs.ts), keyed by the project folder's real path, so a moved or
 * copied project has none. Only main writes the file, only after the user's answer in main's
 * dialog; the renderer can ask for the question (ipc.ts) and can remove a grant, never add one;
 * nothing in the project is read for it. A grant is read only: the session never writes there.
 *
 * Some places deserve a second look (`caution`): folders that commonly hold keys and passwords.
 * For a path there the question says so, and only the file itself can be allowed. The home
 * folder, `/` and the folders above home are never offered as a folder.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { projectKey } from '@texforge/texdist';
import type { BrowserWindow } from 'electron';

import type { OutsideGrant, OutsideOptions, OutsideScope } from '../shared/api.ts';
import { ask } from './prompt.ts';

export const OUTSIDE_FILE = 'outside-grants.json';

const within = (p: string, dir: string): boolean => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The real path of `p`, also when it does not exist (its nearest existing ancestor resolved). */
export function realPathOf(p: string): string {
  let head = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(head), ...tail.reverse());
    } catch {
      const up = path.dirname(head);
      if (up === head) return path.resolve(p);
      tail.push(path.basename(head));
      head = up;
    }
  }
}

/** An absolute path from the renderer or a diagnostic: normalised, or null if it is not one. */
export function absolutePath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096 || raw.includes('\0') || !path.isAbsolute(raw)) return null;
  return path.resolve(raw);
}

export class OutsideGrants {
  readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, OUTSIDE_FILE);
  }

  #read(): Record<string, OutsideGrant[]> {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { version?: number; projects?: Record<string, unknown> };
      const out: Record<string, OutsideGrant[]> = {};
      for (const [root, list] of Object.entries(raw.projects ?? {})) {
        if (!path.isAbsolute(root) || !Array.isArray(list)) continue;
        const ok = list.filter(
          (g): g is OutsideGrant =>
            !!g && typeof g === 'object' && typeof (g as OutsideGrant).path === 'string' && path.isAbsolute((g as OutsideGrant).path) && ((g as OutsideGrant).kind === 'file' || (g as OutsideGrant).kind === 'folder'),
        );
        if (ok.length > 0) out[root] = ok.map((g) => ({ path: g.path, kind: g.kind, ...(typeof g.real === 'string' ? { real: g.real } : {}), ...(typeof g.grantedAt === 'string' ? { grantedAt: g.grantedAt } : {}) }));
      }
      return out;
    } catch {
      return {};
    }
  }

  #write(all: Record<string, OutsideGrant[]>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, projects: all }, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** What this project may read outside its folder. */
  list(root: string): OutsideGrant[] {
    return this.#read()[projectKey(root)] ?? [];
  }

  /** For `BuildSettings.outside`: every granted path, as asked and as it resolves. */
  paths(root: string): string[] {
    const out = new Set<string>();
    for (const g of this.list(root)) {
      out.add(g.path);
      if (g.real && g.real !== g.path) out.add(g.real);
    }
    return [...out].sort();
  }

  /** Main only, after the user said yes in main's dialog. */
  allow(root: string, p: string, kind: 'file' | 'folder'): void {
    const key = projectKey(root);
    // A grants file inside the project would be the project's to write: never.
    if (within(realPathOf(this.file), key)) throw new Error('refusing to keep a grant inside the project it grants');
    if (within(realPathOf(p), key)) return; // inside the project: nothing to allow
    const all = this.#read();
    const list = (all[key] ?? []).filter((g) => g.path !== p);
    const real = realPathOf(p);
    list.push({ path: p, kind, ...(real !== p ? { real } : {}), grantedAt: new Date().toISOString() });
    all[key] = list.sort((a, b) => a.path.localeCompare(b.path));
    this.#write(all);
  }

  /** Forget one grant (anyone may take a right away). True if there was one. */
  remove(root: string, p: string): boolean {
    const key = projectKey(root);
    const all = this.#read();
    const list = all[key] ?? [];
    const rest = list.filter((g) => g.path !== p);
    if (rest.length === list.length) return false;
    if (rest.length > 0) all[key] = rest;
    else delete all[key];
    this.#write(all);
    return true;
  }

  /** Whether `p` is already readable under this project's grants. */
  covers(root: string, p: string): boolean {
    const real = realPathOf(p);
    return this.list(root).some((g) => (g.kind === 'file' ? g.path === p || g.real === p || g.path === real || g.real === real : within(p, g.path) || within(real, g.real ?? g.path)));
  }
}

/** Folders that commonly hold keys, passwords and other secrets, below home or absolute. */
const SECRET_IN_HOME = ['.ssh', '.gnupg', '.aws', '.config', 'Library/Keychains'];
const SECRET_ABSOLUTE = ['/etc', '/private'];

/**
 * Whether `p` is in a folder that deserves a second look, and which one: the folders above,
 * and any folder in home whose name starts with a dot.
 */
export function secretPlace(p: string, home: string): string | null {
  const homes = [...new Set([path.resolve(home), realPathOf(home)])];
  for (const candidate of [...new Set([path.resolve(p), realPathOf(p)])]) {
    for (const h of homes) {
      for (const s of SECRET_IN_HOME) if (within(candidate, path.join(h, s))) return path.join(h, s);
      if (within(candidate, h) && candidate !== h) {
        const first = path.relative(h, candidate).split(path.sep)[0]!;
        if (first.startsWith('.')) return path.join(h, first);
      }
    }
    for (const s of SECRET_ABSOLUTE) if (within(candidate, s)) return s;
  }
  return null;
}

/** What can be offered for a refused path: its folder (unless that is too much), and a caution. */
export function outsideOptions(asked: string, home = os.homedir()): OutsideOptions {
  const p = path.resolve(asked);
  const real = realPathOf(p);
  const secret = secretPlace(p, home);
  const caution = secret
    ? `This is in ${secret}, a folder that often holds passwords, keys or other secrets. Allow the file only if you know what it is; its folder cannot be allowed.`
    : null;
  const folder = path.dirname(p);
  const homes = [path.resolve(home), realPathOf(home)];
  const tooMuch = (f: string): boolean => f === path.parse(f).root || homes.some((h) => within(h, f));
  const offerFolder = !secret && !tooMuch(folder) && !tooMuch(realPathOf(folder));
  return { path: p, ...(real !== p ? { real } : {}), folder: offerFolder ? folder : null, caution };
}

/** The question main asks (the brief: the full path, read not change, Don't Allow by default). */
export function outsideQuestion(
  projectName: string,
  root: string,
  o: OutsideOptions,
  scope: OutsideScope,
): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number; grants: Array<{ path: string; kind: 'file' | 'folder' } | null> } {
  const resolves = o.real ? `\n(which is ${o.real})` : '';
  const keep = `TeXforge remembers this for ${root} only, outside the project. You can remove it in Project → Files Outside the Project….`;
  const caution = o.caution ? `\n\n${o.caution}` : '';
  if (scope === 'folder' && o.folder) {
    return {
      message: `Allow “${projectName}” to read a folder outside its own?`,
      detail: `${o.folder}\n\nThe project will be able to read every file in this folder and in the folders inside it, but not change them. It asked for:\n${o.path}${resolves}\n\n${keep}`,
      buttons: ['Allow This Folder', 'Allow Only This File', 'Don’t Allow'],
      defaultId: 2,
      cancelId: 2,
      grants: [{ path: o.folder, kind: 'folder' }, { path: o.path, kind: 'file' }, null],
    };
  }
  return {
    message: `Allow “${projectName}” to read a file outside its folder?`,
    detail: `${o.path}${resolves}\n\nThe project will be able to read this file, but not change it.${caution}\n\n${keep}`,
    buttons: ['Allow This File', 'Don’t Allow'],
    defaultId: 1,
    cancelId: 1,
    grants: [{ path: o.path, kind: 'file' }, null],
  };
}

/** Ask, and on yes keep the grant. True if the project may now read the path. */
export async function askToAllowOutside(
  store: OutsideGrants,
  headless: boolean,
  win: BrowserWindow | null,
  project: { name: string; root: string },
  asked: string,
  scope: OutsideScope,
): Promise<boolean> {
  const o = outsideOptions(asked);
  const q = outsideQuestion(project.name, projectKey(project.root), o, scope);
  const { grants, ...options } = q;
  const answer = await ask(headless, 'trust-outside', win, { type: o.caution ? 'warning' : 'question', ...options });
  const g = grants[answer];
  if (!g) return false;
  store.allow(project.root, g.path, g.kind);
  return store.covers(project.root, o.path);
}
