/**
 * Per-project grants of `full` shell escape (docs/10 §6, docs/11 §4): asked once per project,
 * with the command shown, and remembered in the user's settings, never in `.texforge.toml`. A
 * cloned repository cannot grant itself the right to run programs: a grant is keyed by the
 * project folder's canonical path on this machine, stored outside every project, and nothing
 * read from a project can create one.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { ShellEscapeLevel, ShellEscapePolicy } from './policy.ts';
import { writeFileAtomic } from '../usertree.ts';

export interface Grant {
  /** ISO time. */
  granted: string;
  /** The command that was shown when the user agreed. */
  command?: string;
}

export interface GrantStore {
  isGranted(projectRoot: string): boolean;
  grant(projectRoot: string, info?: { command?: string }): void;
  revoke(projectRoot: string): void;
  list(): Record<string, Grant>;
}

/** The key of a project: its folder's canonical path (`canonicalPath`). */
export function projectKey(root: string): string {
  const p = canonicalPath(root);
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/**
 * A path with every symbolic link resolved, as files outside a project are judged (core
 * vfs/outside.ts): the real path of its nearest existing ancestor, with the names below it that
 * do not exist yet appended. So a settings folder not yet made is placed where it will be (on
 * macOS a temporary folder is `/private/var/…` however it is named), and a link into or out of a
 * project counts for where it leads.
 */
export function canonicalPath(path: string): string {
  const full = nodePath.resolve(path);
  const rest: string[] = [];
  for (let cur = full; ; ) {
    try {
      const real = fs.realpathSync.native(cur);
      return rest.length > 0 ? nodePath.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = nodePath.dirname(cur);
      if (parent === cur) return full;
      rest.push(nodePath.basename(cur));
      cur = parent;
    }
  }
}

function within(file: string, dir: string): boolean {
  const rel = nodePath.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !nodePath.isAbsolute(rel));
}

export const GRANTS_FILE = 'shell-escape-grants.json';

/** Grants in a JSON file in the user's configuration directory (platform.ts, appDirs().config). */
export class FileGrantStore implements GrantStore {
  readonly file: string;

  constructor(configDir: string) {
    this.file = nodePath.join(configDir, GRANTS_FILE);
  }

  #read(): Record<string, Grant> {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { version?: number; grants?: Record<string, Grant> };
      return j.grants && typeof j.grants === 'object' ? j.grants : {};
    } catch {
      return {};
    }
  }

  #write(grants: Record<string, Grant>): void {
    fs.mkdirSync(nodePath.dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, JSON.stringify({ version: 1, grants }, null, 1) + '\n');
  }

  isGranted(projectRoot: string): boolean {
    const key = projectKey(projectRoot);
    // A settings file inside the project is the project's, not the user's: never trusted.
    if (within(projectKey(nodePath.dirname(this.file)), key)) return false;
    return Object.hasOwn(this.#read(), key);
  }

  grant(projectRoot: string, info: { command?: string } = {}): void {
    const key = projectKey(projectRoot);
    if (within(projectKey(nodePath.dirname(this.file)), key)) throw new Error('refusing to store a shell-escape grant inside the project it grants');
    const g = this.#read();
    g[key] = { granted: new Date().toISOString(), ...(info.command ? { command: info.command } : {}) };
    this.#write(g);
  }

  revoke(projectRoot: string): void {
    const g = this.#read();
    delete g[projectKey(projectRoot)];
    this.#write(g);
  }

  list(): Record<string, Grant> {
    return this.#read();
  }
}

/** Grants held in memory (tests, the CLI's --shell-escape for one invocation). */
export class MemoryGrantStore implements GrantStore {
  readonly #g = new Map<string, Grant>();
  isGranted(root: string): boolean {
    return this.#g.has(projectKey(root));
  }
  grant(root: string, info: { command?: string } = {}): void {
    this.#g.set(projectKey(root), { granted: new Date().toISOString(), ...(info.command ? { command: info.command } : {}) });
  }
  revoke(root: string): void {
    this.#g.delete(projectKey(root));
  }
  list(): Record<string, Grant> {
    return Object.fromEntries(this.#g);
  }
}

/**
 * The policy in force for a project: what it asked for (BuildSettings.shellEscape, from the
 * project file or the user) with `full` only if the user granted it for this folder.
 */
export function effectivePolicy(requested: ShellEscapeLevel, projectRoot: string, grants: GrantStore, commands: readonly string[]): ShellEscapePolicy & { granted: boolean } {
  const granted = requested === 'full' && grants.isGranted(projectRoot);
  const level: ShellEscapeLevel = requested === 'full' ? (granted ? 'full' : 'restricted') : requested;
  return { level, requested, commands: [...commands], granted };
}

/**
 * What the app shows when a document asks for more than restricted (docs/10 §6: "asked once per
 * project, with the command shown"). The app implements it; the default answers no.
 */
export interface ShellEscapeConsent {
  ask(request: { projectRoot: string; command: string }): Promise<boolean>;
}

export const denyShellEscape: ShellEscapeConsent = { ask: async () => false };
