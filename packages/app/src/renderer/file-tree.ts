/**
 * The side bar's file tree (docs/11 §5) from the flat listing main sends: each folder's
 * folders first, then its files, each sorted by name with case ignored, as Clew's explorer sorts;
 * a folder's contents only while it is open. Folders come from the files' paths and from main's
 * list of folders, so an empty one is shown too. Pure: test/file-tree.test.ts.
 */

import type { FileEntry } from '../shared/api.ts';

export type TreeRow =
  | { type: 'folder'; path: string; name: string; depth: number; open: boolean }
  | { type: 'file'; path: string; name: string; depth: number; entry: FileEntry };

interface Folder {
  folders: Map<string, Folder>;
  files: FileEntry[];
}

const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

/**
 * The rows to draw, in order, given which folders (by path) are open. `folders`: folders to show
 * even with no file in them (main's listing gives every folder).
 */
export function treeRows(files: readonly FileEntry[], expanded: ReadonlySet<string>, folders: readonly string[] = []): TreeRow[] {
  const root: Folder = { folders: new Map(), files: [] };
  const folderOf = (parts: readonly string[]): Folder => {
    let dir = root;
    for (const part of parts) {
      let next = dir.folders.get(part);
      if (!next) {
        next = { folders: new Map(), files: [] };
        dir.folders.set(part, next);
      }
      dir = next;
    }
    return dir;
  };
  for (const folder of folders) if (folder !== '') folderOf(folder.split('/'));
  for (const f of files) folderOf(f.path.split('/').slice(0, -1)).files.push(f);
  const rows: TreeRow[] = [];
  const walk = (dir: Folder, prefix: string, depth: number): void => {
    for (const name of [...dir.folders.keys()].sort(byName)) {
      const folder = prefix + name;
      const open = expanded.has(folder);
      rows.push({ type: 'folder', path: folder, name, depth, open });
      if (open) walk(dir.folders.get(name)!, `${folder}/`, depth + 1);
    }
    for (const entry of [...dir.files].sort((a, b) => byName(baseName(a.path), baseName(b.path)))) {
      rows.push({ type: 'file', path: entry.path, name: baseName(entry.path), depth, entry });
    }
  };
  walk(root, '', 0);
  return rows;
}

/** The folders that hold `file`, outermost first: `a/b/c.tex` → `a`, `a/b`. */
export function ancestorFolders(file: string): string[] {
  const parts = file.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}
