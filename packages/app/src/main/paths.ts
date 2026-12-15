/**
 * The path check (docs/11 §3): every path that comes from the renderer or from a document is a
 * project-relative `FileId`, resolved against the project root and refused if it leaves the
 * root lexically (`..`, an absolute path): always, in every mode.
 *
 * Symbolic links follow the user's setting `outsideFiles` (settings.ts), applied process-wide
 * through `setLinkPolicy`: with `allow` (the default, the owner's decision of 2026-12-13) a path
 * lexically inside the project may lead out through a symbolic link, and is read and written
 * through it as every editor does; with `ask` the real path must be inside the project too (the
 * check as it was). The renderer's own bundle (app-protocol.ts) is always confined.
 */

import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export type RefusalReason = 'invalid' | 'absolute' | 'escapes' | 'symlink' | 'missing';

export class PathRefused extends Error {
  readonly reason: RefusalReason;
  readonly path: string;
  constructor(reason: RefusalReason, p: string, detail?: string) {
    super(`path refused (${reason}): ${JSON.stringify(p)}${detail ? ` — ${detail}` : ''}`);
    this.name = 'PathRefused';
    this.reason = reason;
    this.path = p;
  }
}

/** Resolve a project root: absolute, symbolic links resolved, must be a directory. */
export async function resolveRoot(root: string): Promise<string> {
  if (!path.isAbsolute(root)) throw new PathRefused('invalid', root, 'a project root must be absolute');
  const real = await realpath(root);
  const st = await stat(real);
  if (!st.isDirectory()) throw new PathRefused('invalid', root, 'not a directory');
  return real;
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Check the form of a project-relative path without touching the disk: '/'-separated, not
 * absolute, no NUL, no backslash, no drive letter. Returns its components (`.` removed; `..`
 * kept, to be judged after resolution).
 */
export function checkRelative(rel: unknown, platform: NodeJS.Platform = process.platform): string[] {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 4096) {
    throw new PathRefused('invalid', String(rel), 'empty, too long or not a string');
  }
  if (rel.includes('\0')) throw new PathRefused('invalid', rel, 'NUL byte');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.startsWith('\\') || path.isAbsolute(rel)) {
    throw new PathRefused('absolute', rel);
  }
  // FileIds use '/'. A backslash is a separator on Windows and a file-name character elsewhere;
  // refusing it everywhere keeps the meaning of a path the same on every system.
  if (rel.includes('\\')) throw new PathRefused('invalid', rel, 'backslash');
  const parts = rel.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0) throw new PathRefused('invalid', rel, 'names the root itself');
  if (platform === 'win32') {
    for (const p of parts) {
      if (p.includes(':') || WIN_RESERVED.test(p) || /[<>"|?*]/.test(p) || /[. ]$/.test(p)) {
        throw new PathRefused('invalid', rel, `"${p}" is not a valid file name on Windows`);
      }
    }
  }
  return parts;
}

/** `p` is `root` or below it. Both must be absolute and normalised. */
export function isWithin(root: string, p: string): boolean {
  const r = path.relative(root, p);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
}

export interface ResolveOptions {
  /** The path may name something that does not exist yet (a file about to be created). */
  allowMissing?: boolean;
  /** Override the process-wide link policy (the renderer's bundle is always `confine`). */
  links?: LinkPolicy;
}

/** `follow`: symbolic links may lead out of the project. `confine`: real paths must stay inside. */
export type LinkPolicy = 'follow' | 'confine';

let policy: LinkPolicy = 'follow';

/** Set from the user setting `outsideFiles` (`allow` → follow, `ask` → confine) by main. */
export function setLinkPolicy(p: LinkPolicy): void {
  policy = p;
}

export function linkPolicy(): LinkPolicy {
  return policy;
}

/**
 * Resolve `rel` against `rootReal` (which must come from `resolveRoot`). Returns the absolute
 * path with every symbolic link resolved, or throws `PathRefused`.
 *
 * For a path that does not exist (allowed with `allowMissing`), the nearest existing ancestor
 * is resolved and must be inside the root, and no missing component may be a dangling symbolic
 * link (writing through one would create a file wherever it points).
 */
export async function resolveInside(rootReal: string, rel: unknown, options: ResolveOptions = {}): Promise<string> {
  const parts = checkRelative(rel);
  const lexical = path.resolve(rootReal, ...parts);
  if (!isWithin(rootReal, lexical)) throw new PathRefused('escapes', String(rel));

  let real: string;
  try {
    real = await realpath(lexical);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') throw new PathRefused('symlink', String(rel), 'symbolic link loop');
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    if (!options.allowMissing) throw new PathRefused('missing', String(rel));
    real = await resolveMissing(rootReal, lexical, String(rel));
  }
  if ((options.links ?? policy) === 'confine' && !isWithin(rootReal, real)) throw new PathRefused('symlink', String(rel), 'a symbolic link leads outside the project');
  return real;
}

async function resolveMissing(rootReal: string, lexical: string, rel: string): Promise<string> {
  const tail: string[] = [];
  let cur = lexical;
  for (;;) {
    // `cur` does not resolve. If it exists at all, it is a dangling link: refuse.
    const exists = await lstat(cur).then(
      () => true,
      () => false,
    );
    if (exists) throw new PathRefused('symlink', rel, 'dangling symbolic link');
    tail.unshift(path.basename(cur));
    const parent = path.dirname(cur);
    if (parent === cur || !isWithin(rootReal, parent)) throw new PathRefused('escapes', rel);
    try {
      const base = await realpath(parent);
      const st = await stat(base);
      if (!st.isDirectory()) throw new PathRefused('invalid', rel, 'a parent is not a directory');
      return path.join(base, ...tail);
    } catch (err) {
      if (err instanceof PathRefused) throw err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ELOOP') throw new PathRefused('symlink', rel, 'symbolic link loop');
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
      cur = parent;
    }
  }
}

/** The project-relative `FileId` of an absolute path inside the root ('/' separators). */
export function toFileId(rootReal: string, abs: string): string {
  return path.relative(rootReal, abs).split(path.sep).join('/');
}
