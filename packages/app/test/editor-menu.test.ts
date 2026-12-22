/**
 * The editor's context menu in main (src/main/editor-menu.ts): what the window sends is checked,
 * and the items fit what was clicked.
 */
import { describe, expect, it } from 'vitest';

import { editorMenuItems, editorMenuTarget } from '../src/main/editor-menu.ts';

describe('editorMenuTarget', () => {
  it('takes a package name, a label, a citation key', () => {
    expect(editorMenuTarget({ kind: 'package', key: 'siunitx' })).toEqual({ kind: 'package', key: 'siunitx' });
    expect(editorMenuTarget({ kind: 'class', key: 'article' })).toEqual({ kind: 'class', key: 'article' });
    expect(editorMenuTarget({ kind: 'label', key: 'fig:a' })).toEqual({ kind: 'label', key: 'fig:a' });
    expect(editorMenuTarget({ kind: 'cite', key: 'lewis1969', extra: 1 })).toEqual({ kind: 'cite', key: 'lewis1969' });
    expect(editorMenuTarget({ kind: 'label', key: 'with space' })).toEqual({ kind: 'label', key: 'with space' });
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
});
