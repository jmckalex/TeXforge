/**
 * The per-user tree (docs/10 §1, §8): packages installed on demand and the user's own additions.
 * TeXforge keeps its ls-R current and identifies it by a fingerprint that the installer bumps:
 * an identifier made when the tree is created, and a counter (docs/10 §2).
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { renderLsR, walkForLsR } from './lsr.ts';

export const USER_TREE_STATE = 'texforge-tree.json';
/** Directories at the root of the per-user tree that are TeXforge's bookkeeping, not TeX's. */
export const USER_TREE_PRIVATE = new Set(['.staging', '.backup', USER_TREE_STATE]);

export interface InstalledPackage {
  revision: number;
  /** Tree-relative paths of the files it installed. */
  files: string[];
  /** Map files it registered (`execute addMap` / `addMixedMap`). */
  maps: Array<{ kind: 'Map' | 'MixedMap' | 'KanjiMap'; file: string }>;
  /** ISO time of installation. */
  installed: string;
}

export interface UserTreeState {
  /** Made when the tree is created, so that a re-created tree never repeats an old fingerprint. */
  id: string;
  /** Bumped by every change the installer makes. */
  generation: number;
  packages: Record<string, InstalledPackage>;
}

export function readUserTreeState(dir: string): UserTreeState | null {
  try {
    const s = JSON.parse(fs.readFileSync(nodePath.join(dir, USER_TREE_STATE), 'utf8')) as UserTreeState;
    if (typeof s.id !== 'string' || typeof s.generation !== 'number') return null;
    s.packages ??= {};
    return s;
  } catch {
    return null;
  }
}

/** Write atomically: a temporary file in the same directory, then rename. */
export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function writeUserTreeState(dir: string, state: UserTreeState): void {
  writeFileAtomic(nodePath.join(dir, USER_TREE_STATE), JSON.stringify(state, null, 1) + '\n');
}

/** Regenerate the tree's ls-R from what is on disk. */
export function updateLsR(dir: string): void {
  const lsr = nodePath.join(dir, 'ls-R');
  if (!fs.existsSync(lsr)) fs.writeFileSync(lsr, '');
  writeFileAtomic(lsr, renderLsR(walkForLsR(dir, USER_TREE_PRIVATE)));
}

/** Create the per-user tree if needed (directory, state file, ls-R). Returns its state. */
export function ensureUserTree(dir: string): UserTreeState {
  fs.mkdirSync(dir, { recursive: true });
  let state = readUserTreeState(dir);
  if (!state) {
    state = { id: randomBytes(8).toString('hex'), generation: 0, packages: {} };
    writeUserTreeState(dir, state);
  }
  if (!fs.existsSync(nodePath.join(dir, 'ls-R'))) updateLsR(dir);
  return state;
}

export function userTreeFingerprint(state: UserTreeState): string {
  return `user:${state.id}:${state.generation}`;
}
