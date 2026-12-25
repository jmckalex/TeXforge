/**
 * What a snippet (render_snippet) may read while the AI side bar's own rules hold (docs/27 §3): the
 * model writes its TeX, so this is the model's reading. That is the TeX installation and TeXforge's
 * own files, of the project what read_file gives, and of the files outside the project only those
 * the user has allowed for it. Everything else is for TeX not there.
 *
 * Core asks `OutsideAccess` (vfs/outside.ts) about every file a document reads. This one keeps the
 * project's hidden files and its links out to itself as well, also where a folder the user has
 * allowed holds the project.
 */

import fs from 'node:fs';
import path from 'node:path';

import { vfs } from '@texforge/core';

import { barred, isHidden, outsideBib } from '../main/ai/own-names.ts';
import { isWithin } from '../main/paths.ts';

/** A file of the project that may be read; one that never is; one that the allowed files decide on. */
type Reading = 'project' | 'kept' | 'outside';

const realOf = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

/**
 * `project`: the folder the server works on. `linkedBib`: a .bib of the project that is a link to
 * a .bib outside it is read (the user's “Files outside the project” is not “ask”).
 */
export function ownReading(project: string, linkedBib: boolean): typeof vfs.OutsideAccess {
  const root = realOf(project) ?? project;

  /** What the host path `abs` is to the rules. */
  function judge(abs: string): Reading {
    if (isWithin(root, abs)) {
      const name = path.relative(root, abs).split(path.sep).join('/');
      const why = barred(root, name);
      if (why === null) return 'project';
      if (why !== 'linked') return 'kept';
      if (linkedBib && outsideBib(root, name) !== null) return 'project';
      // through a link out of the project: a file outside it, which the allowed files decide on
      const real = realOf(abs);
      return real !== null && !isWithin(root, real) ? 'outside' : 'kept';
    }
    // a file of the project by another name (a link from outside, another spelling of its folder)
    const real = realOf(abs);
    if (real === null || !isWithin(root, real)) return 'outside';
    return path.relative(root, real).split(path.sep).some(isHidden) ? 'kept' : 'project';
  }

  return class OwnReading extends vfs.OutsideAccess {
    constructor(...[at, setting, disk = new vfs.NodeDisk('/'), home, texLive]: ConstructorParameters<typeof vfs.OutsideAccess>) {
      let made: vfs.OutsideAccess | null = null;
      // a folder of the project listed by its host path (`..` from a paper's) shows what may be read
      const list = (rel: string): string[] | null => {
        const names = disk.list(rel);
        const dir = `/${rel}`;
        if (names === null || !isWithin(root, realOf(dir) ?? dir)) return names;
        return names.filter((name) => made!.allowed(path.join(dir, name)));
      };
      super(at, setting, { stat: (rel) => disk.stat(rel), read: (rel) => disk.read(rel), list, failure: (rel) => disk.failure?.(rel) ?? null }, home, texLive);
      made = this;
    }

    override allowed(abs: string): boolean {
      const is = judge(abs);
      return is === 'project' || (is === 'outside' && super.allowed(abs));
    }

    override project(source: vfs.DiskSource): ReturnType<vfs.OutsideAccess['project']> {
      const base = super.project(source);
      // (a name with '..' or '.' is not the VFS's: the base has it absent)
      const is = (rel: string): Reading => (rel.split('/').some((s) => s === '..' || s === '.') ? 'outside' : judge(path.join(this.root, rel)));
      const from = <T>(rel: string, own: () => T, other: () => T): T | null => {
        const what = is(rel);
        return what === 'kept' ? null : what === 'project' ? own() : other();
      };
      return {
        stat: (rel) => from(rel, () => source.stat(rel), () => base.stat(rel)),
        read: (rel) => from(rel, () => source.read(rel), () => base.read(rel)),
        failure: (rel) => from(rel, () => source.failure?.(rel) ?? null, () => base.failure(rel)),
        list: (rel) => from(rel, () => source.list(rel), () => base.list(rel))?.filter((name) => this.allowed(path.join(this.root, rel, name))) ?? null,
        denied: (rel) => (is(rel) === 'outside' ? base.denied(rel) : null),
      };
    }
  };
}
