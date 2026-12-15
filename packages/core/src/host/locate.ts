/**
 * Where the repository is, for the development layout of the session's resources (resources.ts)
 * and for tests: found the same way under Node's ES modules (`import.meta.url`) and inside the
 * app's CommonJS bundle, where esbuild leaves `import.meta` empty and the bundle's own file
 * (`packages/app/out/core.cjs`) is all there is to go by. Nothing here may throw while the module
 * loads: the app's core process imports it. Nothing here runs unless the development layout is
 * asked for: a session given its resources never looks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** This module's own path, or null when neither form of it is available. */
export function hereFile(): string | null {
  try {
    const u = import.meta.url as string | undefined;
    if (typeof u === 'string' && u.startsWith('file:')) return fileURLToPath(u);
  } catch {
    // not an ES module
  }
  return typeof __filename === 'string' ? __filename : null;
}

/** The first directory at or above `start` that contains `marker`, or null. */
export function findUp(start: string, marker: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, marker))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

let root: string | null | undefined;

/** The repository root: the directory holding `packages/core/package.json`. */
export function repoRoot(): string | null {
  if (root !== undefined) return root;
  const here = hereFile();
  const starts = [here ? path.dirname(here) : null, process.cwd(), process.argv[1] ? path.dirname(process.argv[1]) : null].filter(
    (s): s is string => !!s,
  );
  for (const s of starts) {
    const r = findUp(s, path.join('packages', 'core', 'package.json'));
    if (r) return (root = r);
  }
  return (root = null);
}

/**
 * The repository root by path arithmetic from this file (packages/core/src/host → ../../../..),
 * touching no file; in a bundle, where this file is not known, `repoRoot()`'s walk.
 */
export function sourceRepoRoot(): string | null {
  try {
    const u = import.meta.url as string | undefined;
    if (typeof u === 'string' && u.startsWith('file:')) return path.resolve(path.dirname(fileURLToPath(u)), '..', '..', '..', '..');
  } catch {
    // not an ES module
  }
  return repoRoot();
}
