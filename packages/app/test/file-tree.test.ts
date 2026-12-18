/** The side bar's file tree from the flat listing (src/renderer/file-tree.ts). */

import { describe, expect, test } from 'vitest';

import type { FileEntry } from '../src/shared/api.ts';
import { ancestorFolders, treeRows } from '../src/renderer/file-tree.ts';

const entries = (...paths: string[]): FileEntry[] => paths.map((p) => ({ path: p, size: 1, kind: 'tex' }));
const show = (rows: ReturnType<typeof treeRows>): string[] =>
  rows.map((r) => `${'  '.repeat(r.depth)}${r.type === 'folder' ? `${r.open ? 'v' : '>'} ${r.name}/` : r.name}`);

describe('treeRows', () => {
  // As listProjectFiles sends them: breadth first.
  const files = entries('main.tex', 'Zeta.tex', 'alpha.bib', 'chapters/intro.tex', 'figures/plot.pdf', 'chapters/appendix/notes.tex', 'Build/out.log');

  test('folders closed: only the top level, folders first, names sorted with case ignored', () => {
    expect(show(treeRows(files, new Set()))).toEqual(['> Build/', '> chapters/', '> figures/', 'alpha.bib', 'main.tex', 'Zeta.tex']);
  });

  test("an open folder shows its contents a level in; a closed one inside it stays closed", () => {
    expect(show(treeRows(files, new Set(['chapters'])))).toEqual([
      '> Build/',
      'v chapters/',
      '  > appendix/',
      '  intro.tex',
      '> figures/',
      'alpha.bib',
      'main.tex',
      'Zeta.tex',
    ]);
    expect(show(treeRows(files, new Set(['chapters', 'chapters/appendix'])))).toContain('    notes.tex');
    // A folder open inside a closed one is not shown.
    expect(show(treeRows(files, new Set(['chapters/appendix'])))).not.toContain('    notes.tex');
  });

  test('rows carry paths, and files their entries', () => {
    const rows = treeRows(files, new Set(['chapters', 'chapters/appendix']));
    const appendix = rows.find((r) => r.name === 'appendix')!;
    expect(appendix).toEqual({ type: 'folder', path: 'chapters/appendix', name: 'appendix', depth: 1, open: true });
    const notes = rows.find((r) => r.name === 'notes.tex')!;
    expect(notes.type === 'file' && notes.entry).toBe(files[5]);
    expect(notes.path).toBe('chapters/appendix/notes.tex');
    expect(notes.depth).toBe(2);
  });

  test('no files, no rows', () => {
    expect(treeRows([], new Set(['x']))).toEqual([]);
  });

  test('folders main lists are shown even when empty, in their places', () => {
    expect(show(treeRows(files, new Set(['chapters', 'empty']), ['chapters', 'empty', 'empty/deeper', 'chapters/untitled folder']))).toEqual([
      '> Build/',
      'v chapters/',
      '  > appendix/',
      '  > untitled folder/',
      '  intro.tex',
      'v empty/',
      '  > deeper/',
      '> figures/',
      'alpha.bib',
      'main.tex',
      'Zeta.tex',
    ]);
    expect(show(treeRows([], new Set(), ['only']))).toEqual(['> only/']);
  });
});

test('ancestorFolders', () => {
  expect(ancestorFolders('main.tex')).toEqual([]);
  expect(ancestorFolders('a/b/c.tex')).toEqual(['a', 'a/b']);
});
