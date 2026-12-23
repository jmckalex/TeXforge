// The picture's range mapped through the main window's changes (docs/22 §2.5), found from an
// offset, and the picture session's messages checked as they arrive.
import { describe, expect, it } from 'vitest';
import { applyEdits } from '../../src/vfs/content.ts';
import { lineAt, mapPoint, mapRange, pictureAround, pictureIn, textEdit } from '../../src/picture/link.ts';
import { checkPictureMessage, PICTURE_TEXT_MAX } from '../../src/picture/messages.ts';

const enc = new TextEncoder();
const ed = (from: number, to: number, insert: string) => ({ from, to, insert: enc.encode(insert) });

describe('mapRange', () => {
  const r = { from: 10, to: 20 };
  it('moves the range for changes before it, and leaves it for changes after it', () => {
    expect(mapRange(r, [ed(2, 4, 'abcd')])).toEqual({ state: 'moved', from: 12, to: 22 });
    expect(mapRange(r, [ed(25, 30, '')])).toEqual({ state: 'same', from: 10, to: 20 });
    // an insertion at either end is outside
    expect(mapRange(r, [ed(10, 10, 'xx')])).toEqual({ state: 'moved', from: 12, to: 22 });
    expect(mapRange(r, [ed(20, 20, 'xx')])).toEqual({ state: 'same', from: 10, to: 20 });
    expect(mapRange(r, [ed(5, 10, '')])).toEqual({ state: 'moved', from: 5, to: 15 });
  });
  it('says changed for edits in it or across one of its ends, and takes them in', () => {
    expect(mapRange(r, [ed(12, 14, 'abcdef')])).toEqual({ state: 'changed', from: 10, to: 24 });
    expect(mapRange(r, [ed(15, 15, 'x')])).toEqual({ state: 'changed', from: 10, to: 21 });
    expect(mapRange(r, [ed(8, 12, 'z')])).toEqual({ state: 'changed', from: 8, to: 17 });
    expect(mapRange(r, [ed(18, 25, 'zz')])).toEqual({ state: 'changed', from: 10, to: 20 });
    expect(mapRange(r, [ed(1, 2, 'aa'), ed(12, 13, ''), ed(30, 31, '')])).toEqual({ state: 'changed', from: 11, to: 20 });
  });
  it('says changed when exactly the range is replaced (an Apply), gone when more or all of it goes', () => {
    expect(mapRange(r, [ed(3, 4, 'ab'), ed(10, 20, 'new text')])).toEqual({ state: 'changed', from: 11, to: 19 });
    expect(mapRange(r, [ed(10, 20, '')])).toEqual({ state: 'gone' });
    expect(mapRange(r, [ed(9, 20, 'whatever')])).toEqual({ state: 'gone' });
    expect(mapRange(r, [ed(5, 30, '')])).toEqual({ state: 'gone' });
  });
  it('agrees with applying the edits: the range holds the same text when nothing in it changed', () => {
    const text = enc.encode('0123456789<picture>9876543210');
    const pr = { from: 10, to: 19 };
    for (const edits of [[ed(0, 3, 'abcdefg')], [ed(2, 2, '!'), ed(25, 27, '')], [ed(9, 10, '')], [ed(19, 21, 'xyz')]]) {
      const next = applyEdits(text, edits);
      const m = mapRange(pr, edits);
      if (m.state === 'gone') throw new Error('gone');
      expect(new TextDecoder().decode(next.subarray(m.from, m.to))).toBe('<picture>');
    }
  });
});

describe('mapPoint (a new picture\'s place)', () => {
  it('moves with edits before it, stays for edits after it or at it that insert nothing', () => {
    expect(mapPoint(10, [ed(2, 4, 'abcd')])).toEqual({ state: 'moved', at: 12 });
    expect(mapPoint(10, [ed(12, 14, '')])).toEqual({ state: 'same', at: 10 });
    expect(mapPoint(10, [ed(10, 12, '')])).toEqual({ state: 'same', at: 10 });
    expect(mapPoint(10, [ed(8, 10, '')])).toEqual({ state: 'moved', at: 8 });
  });
  it('is filled by an insertion exactly there, gone when an edit takes both sides', () => {
    expect(mapPoint(10, [ed(2, 2, 'xx'), ed(10, 10, 'picture')])).toEqual({ state: 'filled', from: 12, to: 19 });
    expect(mapPoint(10, [ed(8, 12, 'y')])).toEqual({ state: 'gone' });
  });
  it('finds the picture an Apply inserted, inside its figure', () => {
    const t = enc.encode('ab\\begin{figure}\n\\begin{tikzpicture}\n\\end{tikzpicture}\n\\caption{c}\\end{figure}cd');
    const r = pictureIn(t, 2, t.length - 2)!;
    expect(new TextDecoder().decode(t.subarray(r.from, r.to))).toBe('\\begin{tikzpicture}\n\\end{tikzpicture}');
    expect(pictureIn(enc.encode('no picture'), 0, 10)).toBeNull();
  });
  it('finds a diagram an Apply inserted, in its display (docs/24 §5)', () => {
    const t = enc.encode('ab\\[\n\\begin{tikzcd}\n  A \\arrow[r] & B\n\\end{tikzcd}\n\\]cd');
    const r = pictureIn(t, 2, t.length - 2)!;
    expect(new TextDecoder().decode(t.subarray(r.from, r.to))).toBe('\\begin{tikzcd}\n  A \\arrow[r] & B\n\\end{tikzcd}');
  });
});

describe('textEdit', () => {
  it('makes one edit of a whole new text', () => {
    const a = enc.encode('abc picture def');
    const b = enc.encode('abc pictures def');
    const e = textEdit(a, b)!;
    expect(applyEdits(a, [e])).toEqual(b);
    expect(e.from).toBe(11);
    expect(textEdit(a, a)).toBeNull();
    expect(applyEdits(a, [textEdit(a, enc.encode(''))!])).toEqual(enc.encode(''));
  });
});

describe('pictureAround', () => {
  const doc = 'x\n% \\begin{tikzpicture} in a comment\n\\begin{tikzpicture}\n\\node {a \\% b};\n\\begin{tikzpicture}\\end{tikzpicture}\n\\end{tikzpicture}\ny';
  const bytes = enc.encode(doc);
  it('finds the innermost picture, comments skipped', () => {
    const outer = doc.indexOf('\\begin{tikzpicture}\n\\node');
    const r = pictureAround(bytes, outer + 3)!;
    expect(doc.slice(r.from, r.to)).toMatch(/^\\begin\{tikzpicture\}\n\\node[^]*\\end\{tikzpicture\}\n\\end\{tikzpicture\}$/);
    const inner = doc.indexOf('\\begin{tikzpicture}\\end');
    const q = pictureAround(bytes, inner + 2)!;
    expect(doc.slice(q.from, q.to)).toBe('\\begin{tikzpicture}\\end{tikzpicture}');
    expect(pictureAround(bytes, 1)).toBeNull();
    expect(pictureAround(bytes, doc.indexOf('comment'))).toBeNull();
    expect(lineAt(bytes, outer)).toBe(3);
  });
  it('finds a tikzcd, and plain TeX’s \\tikzcd … \\endtikzcd; an end closes only its own kind', () => {
    const d = 'x \\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd} \\tikzcd C \\endtikzcd \\begin{tikzcd} D \\end{tikzpicture} E \\end{tikzcd}';
    const b = enc.encode(d);
    const r = pictureAround(b, d.indexOf('A'))!;
    expect(d.slice(r.from, r.to)).toBe('\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}');
    const q = pictureAround(b, d.indexOf('C'))!;
    expect(d.slice(q.from, q.to)).toBe('\\tikzcd C \\endtikzcd');
    const w = pictureAround(b, d.indexOf('E'))!;
    expect(d.slice(w.from, w.to)).toBe('\\begin{tikzcd} D \\end{tikzpicture} E \\end{tikzcd}');
  });
  it("finds plain TeX's \\tikzpicture … \\endtikzpicture, not a name that only starts so", () => {
    const plain = '\\input tikz\n\\tikzpicture\n\\scope \\draw (0,0); \\endscope\n\\endtikzpicture \\tikzpicturex\n\\begin{tikzpicture}\\endtikzpicture\\end{tikzpicture}';
    const b = enc.encode(plain);
    const r = pictureAround(b, plain.indexOf('\\scope'))!;
    expect(plain.slice(r.from, r.to)).toBe('\\tikzpicture\n\\scope \\draw (0,0); \\endscope\n\\endtikzpicture');
    // the two forms do not close each other
    const q = pictureAround(b, plain.indexOf('\\begin{tikzpicture}') + 3)!;
    expect(plain.slice(q.from, q.to)).toBe('\\begin{tikzpicture}\\endtikzpicture\\end{tikzpicture}');
  });
});

describe('checkPictureMessage', () => {
  it('takes the shapes of the protocol', () => {
    expect(checkPictureMessage({ type: 'picture-open', file: 'ch/a.tex', version: 3, from: 4, to: 9 })).toEqual({ type: 'picture-open', file: 'ch/a.tex', version: 3, from: 4, to: 9 });
    expect(checkPictureMessage({ type: 'picture-open', file: 'a.tex', version: 1, at: 0 })).toEqual({ type: 'picture-open', file: 'a.tex', version: 1, at: 0 });
    // a new picture's place (Insert → Picture…)
    expect(checkPictureMessage({ type: 'picture-open', file: 'a.tex', version: 1, from: 5, to: 5 })).toEqual({ type: 'picture-open', file: 'a.tex', version: 1, from: 5, to: 5 });
    expect(checkPictureMessage({ type: 'picture-text', id: 1, text: null })).toEqual({ type: 'picture-text', id: 1, text: null });
    expect(checkPictureMessage({ type: 'picture-view', visible: true })).toEqual({ type: 'picture-view', visible: true });
    expect(checkPictureMessage({ type: 'resource', objects: [3, 4] })).toEqual({ type: 'resource', objects: [3, 4] });
    expect(checkPictureMessage({ type: 'picture-open', file: 'a.tex', version: 1, at: 0, slide: 2 })).toEqual({ type: 'picture-open', file: 'a.tex', version: 1, at: 0, slide: 2 });
    expect(checkPictureMessage({ type: 'picture-text', id: 1, text: 'x', slide: 3 })).toEqual({ type: 'picture-text', id: 1, text: 'x', slide: 3 });
  });
  it('refuses the rest with a reason', () => {
    const refused = [
      null,
      [],
      { type: 'open', root: '/' },
      { type: 'picture-open', file: '../x.tex', version: 1, at: 0 },
      { type: 'picture-open', file: '/etc/x.tex', version: 1, at: 0 },
      { type: 'picture-open', file: 'a.tex', version: 1, from: 5, to: 4 },
      { type: 'picture-open', file: 'a.tex', version: 1, from: 1, to: 5, at: 2 },
      { type: 'picture-open', file: 'a.tex', version: 0, at: 2 },
      { type: 'picture-open', file: 'a.tex', version: 1, at: 2, root: '/elsewhere' },
      { type: 'picture-text', id: 0, text: 'x' },
      { type: 'picture-text', id: 1.5, text: 'x' },
      { type: 'picture-text', id: 1, text: 7 },
      { type: 'picture-text', id: 1, text: 'é'.repeat(PICTURE_TEXT_MAX / 2 + 1) },
      { type: 'picture-text', id: 1, text: 'a\0b' },
      { type: 'picture-text', id: 1, text: 'x', slide: 0 },
      { type: 'picture-text', id: 1, text: 'x', slide: 1.5 },
      { type: 'picture-text', id: 1, text: 'x', slide: 10_001 },
      { type: 'picture-open', file: 'a.tex', version: 1, at: 2, slide: '2' },
      { type: 'picture-view', visible: 'yes' },
      { type: 'resource', objects: [-1] },
      { type: 'resource', objects: new Array(5000).fill(1) },
    ];
    for (const m of refused) expect(typeof checkPictureMessage(m)).toBe('string');
  });
  it('takes a candidate’s preamble styles and colours, checked; refuses what does not pass', () => {
    const styles = [{ kind: 'define', name: 'warm', keys: ['fill=red'] }];
    const colours = [{ name: 'sea', hex: '2E8B57' }];
    expect(checkPictureMessage({ type: 'picture-text', id: 2, text: 'x', preamble: { styles, colours } })).toEqual({ type: 'picture-text', id: 2, text: 'x', preamble: { styles, colours: [{ name: 'sea', hex: '#2e8b57' }] } });
    // none: left out
    expect(checkPictureMessage({ type: 'picture-text', id: 2, text: null, preamble: { styles: [], colours: [] } })).toEqual({ type: 'picture-text', id: 2, text: null });
    const refused = [
      { type: 'picture-text', id: 2, text: 'x', preamble: null },
      { type: 'picture-text', id: 2, text: 'x', preamble: { styles, colours, more: 1 } },
      { type: 'picture-text', id: 2, text: 'x', preamble: { styles: [{ kind: 'define', name: 'warm', keys: ['\\end{document}'] }], colours: [] } },
      { type: 'picture-text', id: 2, text: 'x', preamble: { styles: [{ kind: 'define', name: 'warm', keys: ['a}{b'] }], colours: [] } },
      { type: 'picture-text', id: 2, text: 'x', preamble: { styles: [], colours: [{ name: 'se a', hex: '#000000' }] } },
      { type: 'picture-text', id: 2, text: 'x', preamble: { styles: new Array(40).fill(styles[0]), colours: [] } },
    ];
    for (const m of refused) expect(typeof checkPictureMessage(m)).toBe('string');
  });
});
