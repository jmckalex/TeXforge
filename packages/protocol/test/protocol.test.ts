import { expect, test } from 'vitest';
import { Errno, type FilesChanged, type Page } from '../src/index.ts';

test('errno numbers are the ones Emscripten uses', () => {
  expect(Errno.ENOENT).toBe(44);
  expect(Errno.EEXIST).toBe(20);
});

test('the message types compose', () => {
  const change: FilesChanged = {
    type: 'files',
    changes: [{ file: 'main.tex', version: 2, edits: [{ from: 10, to: 10, insert: new TextEncoder().encode('x') }] }],
  };
  const page: Page = {
    type: 'page',
    index: 0,
    epoch: 1,
    label: '1',
    box: [0, 0, 612, 792],
    output: { kind: 'pdf-objects', page: 5, parent: 2, own: [], needs: [], inherited: '' },
    versions: { 'main.tex': 2 },
  };
  expect(change.changes[0]?.version).toBe(page.versions['main.tex']);
});
