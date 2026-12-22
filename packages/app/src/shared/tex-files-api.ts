/**
 * Files of the TeX installation, read-only (docs/11 §5h): a package's `.sty`, a class, TeX Live's
 * `romanu.mf`, opened in a read-only tab of the editor. `window.texforge.texFiles` (preload.ts);
 * main's side is main/tex-files.ts, which reads only regular files inside the TeX trees TeXforge
 * uses, by real path.
 *
 * The window names a file in one of two ways, never by a path of its own making on the computer:
 * by name, as kpsewhich takes it (`amsmath.sty`, `article`: main finds it in the trees), or by its
 * path inside a tree (`fonts/source/public/cm/romanu.mf`, as the session reports a place), which
 * main looks for in each tree in search order.
 */

import type { TextFormat } from './text-format.ts';

/** What the window asks for: a file name (`amsmath.sty`; `amsmath` tries `.sty`, `.cls`, `.tex`), or a path in a tree. */
export type TexFileRequest = { name: string } | { tree: string };

export type TexFileAnswer =
  | {
      ok: true;
      /** The file's real path on the computer: the tab's key and its tooltip. */
      path: string;
      /** Its name (`romanu.mf`). */
      name: string;
      /** Its path in its tree, `/`-separated (`fonts/source/public/cm/romanu.mf`). */
      tree: string;
      /** Where it is, for people: `TeX Live: fonts/source/public/cm/romanu.mf`. */
      shown: string;
      text: string;
      format: TextFormat;
    }
  | { ok: false; message: string };

/** One of the names the field of File → Open TeX Installation File… offers. */
export interface TexFileChoice {
  name: string;
  /** Where it would be opened from (`TeX Live: tex/latex/amsmath/amsmath.sty`). */
  shown: string;
}

export interface TexFilesApi {
  /** Read a file of the TeX installation for a read-only tab, or why not. */
  open(request: TexFileRequest): Promise<TexFileAnswer>;
  /** Names starting with `prefix` (packages and classes; other files once the prefix has a dot), best first. */
  complete(prefix: string): Promise<TexFileChoice[]>;
  /** The tab on screen is (or is no longer) a read-only one: main disables File → Save meanwhile. */
  shown(readOnly: boolean): void;
}

export const TEX_FILES_INVOKE = {
  open: 'tex-files:open',
  complete: 'tex-files:complete',
} as const;

export const TEX_FILES_SEND = {
  shown: 'tex-files:shown',
} as const;

/** A file name as TeXforge accepts it here: no folders, nothing hidden, at most 100 characters. */
export const TEX_FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._+-]{0,99}$/;

/**
 * Whether `rel` is a path inside a tree as TeXforge accepts it: relative, `/`-separated, with no
 * empty, `.` or `..` part, no part that starts with a dot, no backslash, colon or control
 * character, at most 1024 characters.
 */
export function isTreePath(rel: string): boolean {
  if (rel.length === 0 || rel.length > 1024 || /[\\:\u0000-\u001f\u007f]/.test(rel)) return false;
  return rel.split('/').every((part) => part !== '' && !part.startsWith('.'));
}

/** The request in `raw`, if it has the shape of one (main checks what the window sends). */
export function texFileRequestOf(raw: unknown): TexFileRequest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name === 'string' && !('tree' in r)) {
    const name = r.name.trim();
    return TEX_FILE_NAME.test(name) ? { name } : null;
  }
  if (typeof r.tree === 'string' && !('name' in r)) return isTreePath(r.tree) ? { tree: r.tree } : null;
  return null;
}

/** `openInstallationFile`'s argument as a request: a path in a tree when it has a `/`, else a name. */
export function requestFor(what: string): TexFileRequest {
  const w = what.trim();
  return w.includes('/') ? { tree: w } : { name: w };
}
