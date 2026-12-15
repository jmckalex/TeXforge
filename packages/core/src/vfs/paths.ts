/**
 * The engine's namespace (docs/04 §4.2): /p the project and the overlay (the working directory),
 * /t/<n> the TeX trees, /v the engine's writable cache, /tmp scratch (part of the overlay). Any
 * other absolute path is the host's own, a file outside the project (vfs/outside.ts), found only
 * as `BuildSettings.outside` allows.
 */

export type Mount =
  | { m: 'p'; rel: string }
  | { m: 't'; tree: number; rel: string }
  | { m: 'v'; rel: string }
  | { m: 'tmp'; rel: string }
  /** A host path outside the project: `rel` is the path without its leading '/'. */
  | { m: 'o'; rel: string }
  /** '/' and '/t': directories that exist and never change. */
  | { m: 'fixed' };

/**
 * Absolute, with '.', '..' and repeated slashes resolved. A relative path is taken from /p. With
 * `root` (the project folder's host path, split), a path that climbs out of /p continues in the
 * host's file system from the project folder's parent: '../shared/x' is '/Users/me/shared/x' for
 * a project in /Users/me/paper.
 */
export function normalize(path: string, root?: readonly string[] | null): string {
  const out: string[] = [];
  const parts = (path.startsWith('/') ? path : '/p/' + path).split('/');
  for (const s of parts) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (root && out.length === 1 && out[0] === 'p') out.splice(0, 1, ...root.slice(0, -1));
      else out.pop();
    } else out.push(s);
  }
  return '/' + out.join('/');
}

/** Which mount a normalised path is in, or null if it is in none. */
export function classify(path: string): Mount | null {
  if (path === '/' || path === '/t') return { m: 'fixed' };
  const slash = path.indexOf('/', 1);
  const top = slash < 0 ? path.slice(1) : path.slice(1, slash);
  const rest = slash < 0 ? '' : path.slice(slash + 1);
  switch (top) {
    case 'p':
      return { m: 'p', rel: rest };
    case 'v':
      return { m: 'v', rel: rest };
    case 'tmp':
      return { m: 'tmp', rel: rest };
    case 't': {
      const s2 = rest.indexOf('/');
      const n = s2 < 0 ? rest : rest.slice(0, s2);
      if (!/^\d+$/.test(n)) return null;
      return { m: 't', tree: Number(n), rel: s2 < 0 ? '' : rest.slice(s2 + 1) };
    }
    default:
      return { m: 'o', rel: path.slice(1) };
  }
}

/** '/p/a/b' → '/p/a'; '/p' → '/'. */
export function parentPath(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The engine path of a project-relative file id (docs/03 §2). */
export function projectPath(file: string): string {
  return normalize('/p/' + file);
}

/** The project-relative id of an engine path under /p, or null. */
export function fileIdOf(path: string): string | null {
  return path.startsWith('/p/') ? path.slice(3) : null;
}

/** Whether `path` is `dir` or below it. */
export function isWithin(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir === '/' ? '/' : dir + '/');
}
