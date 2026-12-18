/**
 * Names given to files and folders in the side bar's file list (Rename, New Folder): what is
 * refused and why, and where a renamed path takes the paths below it. Shared by main, which
 * decides, and the window, which says what is wrong while the name is still being typed. No DOM,
 * no Node.
 */

export type NameCheck = { ok: true; name: string } | { ok: false; message: string };

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** The longest name most file systems take, in bytes of UTF-8. */
export const MAX_NAME_BYTES = 255;

/**
 * Check a new name for a file or a folder. Space around it is dropped. Refused: an empty name,
 * `.` and `..`, a slash or a backslash (a path, not a name; a backslash is refused in every
 * project path), control characters, a colon on a Mac (Finder shows it as a slash), names
 * longer than 255 bytes, the save's own temporary names, a folder whose name begins with a dot
 * (the list does not show such folders), and on Windows what Windows refuses.
 */
export function checkName(raw: string, options: { folder?: boolean; platform?: string } = {}): NameCheck {
  const name = raw.trim();
  const platform = options.platform ?? 'darwin';
  if (name === '') return { ok: false, message: 'A name is needed.' };
  if (name === '.' || name === '..') return { ok: false, message: `“${name}” is not a name a file can have.` };
  if (name.includes('/') || name.includes('\\')) return { ok: false, message: 'A name cannot contain “/” or “\\”.' };
  if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, message: 'A name cannot contain control characters.' };
  if (platform === 'darwin' && name.includes(':')) return { ok: false, message: 'A name cannot contain “:”.' };
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return { ok: false, message: 'The name is too long.' };
  if (name.endsWith('.tf-save')) return { ok: false, message: 'Names ending in “.tf-save” are TeXforge’s own, for saving.' };
  if (options.folder && name.startsWith('.')) return { ok: false, message: 'A folder whose name begins with a dot is hidden: the list would not show it.' };
  if (platform === 'win32' && (name.includes(':') || WIN_RESERVED.test(name) || /[<>"|?*]/.test(name) || /[. ]$/.test(name))) {
    return { ok: false, message: `“${name}” is not a valid name on Windows.` };
  }
  return { ok: true, name };
}

/** Where `file` is after `from` became `to`: `to` itself, the same place below `to`, or null if not moved. */
export function movedPath(file: string, from: string, to: string): string | null {
  if (file === from) return to;
  return file.startsWith(`${from}/`) ? to + file.slice(from.length) : null;
}

/** `file` is `entry` or below it. */
export function isUnder(file: string, entry: string): boolean {
  return file === entry || file.startsWith(`${entry}/`);
}

/** The name Finder gives a new folder: `untitled folder`, then `untitled folder 2`, … */
export function untitledFolder(n: number): string {
  return n <= 1 ? 'untitled folder' : `untitled folder ${n}`;
}

/** The part of a file name before its last extension (all of a folder's, or of `.latexmkrc`). */
export function stemLength(name: string, folder: boolean): number {
  if (folder) return name.length;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? dot : name.length;
}
