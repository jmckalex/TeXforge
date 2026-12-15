/**
 * Images dropped or pasted (src/assist/images.ts): a figure on lines of its own where the image
 * was dropped, only `\includegraphics` inside a figure, never splitting a word, a command, a brace
 * group or a comment, and one undo step that hard wrap leaves alone.
 */

import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { editorExtensions } from '../../src/setup.ts';
import type { CompletionData } from '../../src/completion.ts';
import { imageInsertion, labelFor, settledPosition } from '../../src/assist/images.ts';

const NONE: CompletionData = { labels: () => [], citations: () => [], files: () => [], current: () => null };

function stateAt(doc: string): EditorState {
  const pos = doc.indexOf('|');
  return EditorState.create({
    doc: doc.replace('|', ''),
    selection: { anchor: pos },
    extensions: [editorExtensions({ wrap: { mode: 'fill', column: 60 }, keymap: 'default', fontSize: 13, completion: NONE }), history()],
  });
}

function insert(doc: string, refs: string[]): { text: string; cursor: number; state: EditorState } {
  const s = stateAt(doc);
  const spec = imageInsertion(s, s.selection.main.head, refs.map((ref) => ({ ref })));
  if (!spec) throw new Error('nothing inserted');
  const next = s.update(spec).state;
  return { text: next.doc.toString(), cursor: next.selection.main.head, state: next };
}

describe('a dropped image', () => {
  it('is a figure on lines of its own, with the cursor in the caption', () => {
    const r = insert('First paragraph.\n|\nSecond.\n', ['figures/plot.png']);
    expect(r.text).toBe(
      'First paragraph.\n\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=\\linewidth]{figures/plot.png}\n  \\caption{}\n  \\label{fig:plot}\n\\end{figure}\nSecond.\n',
    );
    expect(r.text.slice(r.cursor - '\\caption{'.length, r.cursor + 1)).toBe('\\caption{}');
  });

  it('breaks a line of prose between words, at the line’s indentation', () => {
    const r = insert('  Some words | more words.\n', ['/Users/me/Pictures/a b.jpg']);
    expect(r.text).toBe(
      '  Some words\n  \\begin{figure}[htbp]\n    \\centering\n    \\includegraphics[width=\\linewidth]{/Users/me/Pictures/a b.jpg}\n    \\caption{}\n    \\label{fig:a-b}\n  \\end{figure}\n  more words.\n',
    );
  });

  it('never splits a word, a command, a brace group or a comment: the line’s end instead', () => {
    for (const doc of ['\\begin{docu|ment}\n', 'A wo|rd here.\n', 'See \\textbf{bold | text} here.\n', 'Text % a comment | that goes on\n']) {
      const s = stateAt(doc);
      expect(settledPosition(s, s.selection.main.head), doc).toBe(s.doc.line(1).to);
      const r = insert(doc, ['x.png']);
      expect(r.text.startsWith(doc.replace('|', '').trimEnd() + '\n\\begin{figure}'), r.text).toBe(true);
    }
  });

  it('inside a figure is only \\includegraphics, on a line of its own', () => {
    const r = insert('\\begin{figure}\n  \\centering|\n  \\caption{Two.}\n\\end{figure}\n', ['b.pdf']);
    expect(r.text).toBe('\\begin{figure}\n  \\centering\n  \\includegraphics[width=\\linewidth]{b.pdf}\n  \\caption{Two.}\n\\end{figure}\n');
  });

  it('gets a label new in the document', () => {
    expect(labelFor('figures/Plot é.png', 'x')).toBe('fig:plot-e');
    expect(labelFor('plot.png', '\\label{fig:plot} \\label{fig:plot-2}')).toBe('fig:plot-3');
  });

  it('is one undo step, and hard wrap leaves it as it is', () => {
    const doc = 'A paragraph of text that is long enough to be wrapped at sixty columns |and on.\n';
    const r = insert(doc, ['figures/a-long-name-for-a-picture-that-goes-past-the-column.png']);
    expect(r.text).toContain('{figures/a-long-name-for-a-picture-that-goes-past-the-column.png}\n');
    let back = r.state;
    undo({ state: back, dispatch: (tr) => (back = tr.state) });
    expect(back.doc.toString()).toBe(doc.replace('|', ''));
  });
});
