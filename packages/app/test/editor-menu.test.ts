/**
 * The editor's context menu in main (src/main/editor-menu.ts): what the window sends is checked,
 * and the items fit what was clicked (Edit Picture first in a picture). The preview's menu: the
 * lines a right click on a page gave, checked, and an item for each.
 */
import { describe, expect, it } from 'vitest';

import { editorMenuItems, editorMenuTarget, previewMenuItems, previewMenuLines } from '../src/main/editor-menu.ts';

describe('editorMenuTarget', () => {
  it('takes a package name, a label, a citation key', () => {
    expect(editorMenuTarget({ kind: 'package', key: 'siunitx' })).toEqual({ kind: 'package', key: 'siunitx' });
    expect(editorMenuTarget({ kind: 'class', key: 'article' })).toEqual({ kind: 'class', key: 'article' });
    expect(editorMenuTarget({ kind: 'label', key: 'fig:a' })).toEqual({ kind: 'label', key: 'fig:a' });
    expect(editorMenuTarget({ kind: 'cite', key: 'lewis1969', extra: 1 })).toEqual({ kind: 'cite', key: 'lewis1969' });
    expect(editorMenuTarget({ kind: 'label', key: 'with space' })).toEqual({ kind: 'label', key: 'with space' });
  });

  it('takes a picture, alone or with what else was clicked', () => {
    expect(editorMenuTarget({ kind: 'picture', key: '' })).toEqual({ kind: 'picture', key: '' });
    expect(editorMenuTarget({ kind: 'label', key: 'fig:a', picture: true })).toEqual({ kind: 'label', key: 'fig:a', picture: true });
    // only `true` counts
    expect(editorMenuTarget({ kind: 'label', key: 'fig:a', picture: 'yes' })).toEqual({ kind: 'label', key: 'fig:a' });
    expect(editorMenuTarget({ kind: 'picture', key: 'x' })).toBeNull();
  });

  it('refuses anything else', () => {
    for (const raw of [
      null, 'fig:a', 42, {}, { kind: 'label' }, { kind: 'file', key: 'a.tex' }, { kind: 'label', key: 7 },
      { kind: 'package', key: '../x' }, { kind: 'package', key: 'sub/pkg' }, { kind: 'package', key: '' }, { kind: 'class', key: 'a b' },
      { kind: 'label', key: '' }, { kind: 'cite', key: 'a\nb' }, { kind: 'cite', key: 'a\u0000' }, { kind: 'label', key: 'x'.repeat(201) },
    ]) expect(editorMenuTarget(raw), JSON.stringify(raw)).toBeNull();
  });
});

describe('editorMenuItems', () => {
  it('the items for what was clicked; a long key shortened; & doubled off the Mac', () => {
    expect(editorMenuItems({ kind: 'package', key: 'siunitx' })).toEqual([
      { label: 'Show Documentation for ‘siunitx’', choice: 'docs' },
      { label: 'Open ‘siunitx.sty’ (Read-Only)', choice: 'source' },
    ]);
    expect(editorMenuItems({ kind: 'class', key: 'article' }).map((i) => i.label)).toEqual(['Show Documentation for ‘article’', 'Open ‘article.cls’ (Read-Only)']);
    expect(editorMenuItems({ kind: 'label', key: 'fig:a' })).toEqual([{ label: 'Rename Label ‘fig:a’…', choice: 'rename' }]);
    expect(editorMenuItems({ kind: 'cite', key: 'lewis1969' })).toEqual([{ label: 'Rename Citation Key ‘lewis1969’…', choice: 'rename' }]);
    expect(editorMenuItems({ kind: 'label', key: 'x'.repeat(100) })[0]!.label).toBe(`Rename Label ‘${'x'.repeat(59)}…’…`);
    expect(editorMenuItems({ kind: 'cite', key: 'a&b' }, 'linux')[0]!.label).toBe('Rename Citation Key ‘a&&b’…');
    expect(editorMenuItems({ kind: 'cite', key: 'a&b' }, 'darwin')[0]!.label).toBe('Rename Citation Key ‘a&b’…');
  });

  it('Edit Picture first, in a picture', () => {
    expect(editorMenuItems({ kind: 'picture', key: '' })).toEqual([{ label: 'Edit Picture', choice: 'picture' }]);
    expect(editorMenuItems({ kind: 'label', key: 'fig:a', picture: true })).toEqual([
      { label: 'Edit Picture', choice: 'picture' },
      { label: 'Rename Label ‘fig:a’…', choice: 'rename' },
    ]);
  });
});

describe('the preview’s menu', () => {
  it('takes one to eight line numbers', () => {
    expect(previewMenuLines([12])).toEqual([12]);
    expect(previewMenuLines([5, 9, 30])).toEqual([5, 9, 30]);
    for (const raw of [null, [], 'x', [0], [-1], [1.5], ['3'], [1e8], Array.from({ length: 9 }, (_, i) => i + 1), { 0: 1 }]) expect(previewMenuLines(raw), JSON.stringify(raw)).toBeNull();
  });

  it('Edit Picture, or one for each picture of a beamer frame', () => {
    expect(previewMenuItems([12])).toEqual(['Edit Picture']);
    expect(previewMenuItems([5, 9])).toEqual(['Edit Picture at Line 5', 'Edit Picture at Line 9']);
  });
});
