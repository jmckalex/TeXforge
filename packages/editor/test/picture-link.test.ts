/**
 * The picture windows' links in the main editor (picture-link.ts): mapped through edits, an
 * insertion at either end outside; Apply only over the text the window's edits were made against,
 * as one Undo step, with the preamble's libraries and layers' lines in it; which picture Edit Picture
 * links at the cursor (an inline `\tikz` too), or why none; the pictures a preview line gives; the
 * gutter mark of a picture whose window is open.
 */

import { history, undo } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorState, type Transaction } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { parsePicture, preambleChanges, preambleEdits, usetikzlibraryChange } from '@texforge/tikz';
import { addPictureLink, diagramNeedsDisplay, pictureApplySpec, pictureLabel, pictureLinkAt, pictureLinkExtensions, pictureLinkOf, pictureLinks, pictureMarksOf, picturePending, picturesOnLine, pictureToLink, removePictureLink, setPicturePending, PICTURE_APPLY_EVENT } from '../src/picture-link.ts';

const PIC = '\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n\\end{tikzpicture}';
const DOC = `Before.\n\n${PIC}\n\nAfter.\n`;
const FROM = DOC.indexOf(PIC);
const TO = FROM + PIC.length;

function linked(): EditorState {
  const s = EditorState.create({ doc: DOC, extensions: [history(), pictureLinks] });
  return s.update({ effects: addPictureLink.of({ id: 1, from: FROM, to: TO }) }).state;
}

describe('picture links', () => {
  it('follow edits; an insertion at either end is outside', () => {
    let s = linked();
    s = s.update({ changes: { from: 0, insert: 'xx' } }).state;
    expect(pictureLinkOf(s, 1)).toEqual({ id: 1, from: FROM + 2, to: TO + 2 });
    s = s.update({ changes: [{ from: FROM + 2, insert: 'A' }, { from: TO + 2, insert: 'B' }] }).state;
    const l = pictureLinkOf(s, 1)!;
    expect(s.sliceDoc(l.from, l.to)).toBe(PIC);
    // an edit inside is inside
    s = s.update({ changes: { from: l.from + 25, to: l.from + 26, insert: '5' } }).state;
    expect(s.sliceDoc(pictureLinkOf(s, 1)!.from, pictureLinkOf(s, 1)!.to)).toBe(PIC.slice(0, 25) + '5' + PIC.slice(26));
    expect(pictureLinkAt(s, l.from + 3)?.id).toBe(1);
    expect(pictureLinkAt(s, 0)).toBeNull();
  });

  it('go when their text is deleted', () => {
    const s = linked().update({ changes: { from: FROM - 2, to: TO + 2 } }).state;
    expect(pictureLinkOf(s, 1)).toBeNull();
  });

  it('Apply replaces the text as one Undo step, and the link covers the new text', () => {
    let s = linked();
    // an edit before, in its own history step
    s = s.update({ changes: { from: 0, insert: 'Very ' }, userEvent: 'input.type' }).state;
    const text = PIC.replace('(1,1)', '(2,3)');
    const out = pictureApplySpec(s, 1, PIC, text);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const tr: Transaction = s.update(out.spec);
    expect(tr.isUserEvent(PICTURE_APPLY_EVENT)).toBe(true);
    s = tr.state;
    expect(s.doc.toString()).toBe(`Very ${DOC.replace('(1,1)', '(2,3)')}`);
    const l = pictureLinkOf(s, 1)!;
    expect(s.sliceDoc(l.from, l.to)).toBe(text);
    let undone: EditorState | null = null;
    undo({ state: s, dispatch: (t) => (undone = t.state) });
    expect(undone!.doc.toString()).toBe(`Very ${DOC}`);
  });

  it('refuses when the paper changed under the window, or the picture went', () => {
    let s = linked();
    s = s.update({ changes: { from: FROM + 25, to: FROM + 26, insert: '7' } }).state;
    expect(pictureApplySpec(s, 1, PIC, 'x')).toEqual({ ok: false, reason: 'changed' });
    // no link (a file closed and opened again): found again by its text, once
    const plain = EditorState.create({ doc: DOC, extensions: [pictureLinks] });
    const found = pictureApplySpec(plain, 9, PIC, PIC + '%');
    expect(found.ok).toBe(true);
    const twice = EditorState.create({ doc: DOC + DOC, extensions: [pictureLinks] });
    expect(pictureApplySpec(twice, 9, PIC, 'x')).toEqual({ ok: false, reason: 'ambiguous' });
    const none = EditorState.create({ doc: 'Nothing here.', extensions: [pictureLinks] });
    expect(pictureApplySpec(none, 9, PIC, 'x')).toEqual({ ok: false, reason: 'gone' });
  });

  it('a new picture: an empty link stays before what is typed there; Apply puts the picture on lines of its own, alone or in a figure', () => {
    const doc = 'Before.\n\n  Some text here.\nAfter.\n';
    const at = doc.indexOf('here.') ;
    let s = EditorState.create({ doc, extensions: [history(), pictureLinks, indentUnit.of('\t')] });
    s = s.update({ effects: addPictureLink.of({ id: 2, from: at, to: at }) }).state;
    s = s.update({ changes: { from: at, insert: 'x' } }).state;
    expect(pictureLinkOf(s, 2)).toEqual({ id: 2, from: at, to: at });
    s = s.update({ changes: { from: at, to: at + 1 } }).state;
    const pic = '\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n\\end{tikzpicture}';
    const alone = pictureApplySpec(s, 2, '', pic);
    expect(alone.ok).toBe(true);
    if (!alone.ok) return;
    const a = s.update(alone.spec).state;
    expect(a.doc.toString()).toBe('Before.\n\n  Some text \n  \\begin{tikzpicture}\n    \\draw (0,0) -- (1,1);\n  \\end{tikzpicture}\n  here.\nAfter.\n');
    const l = pictureLinkOf(a, 2)!;
    expect(a.sliceDoc(l.from, l.to)).toBe(pic.replace(/\n/g, '\n  '));
    // in a figure, at the start of an empty line; the preamble's library in the same Undo step
    const main = '\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n\nText.\n\\end{document}\n';
    const p = main.indexOf('\n\nText') + 1;
    let m = EditorState.create({ doc: main, extensions: [history(), pictureLinks, indentUnit.of('\t')] });
    m = m.update({ effects: addPictureLink.of({ id: 3, from: p, to: p }) }).state;
    const lib = usetikzlibraryChange(main, ['patterns'])!;
    const fig = pictureApplySpec(m, 3, '', pic, { changes: [{ from: lib.from, to: lib.from, insert: lib.insert }], wrap: { figure: true, caption: 'A new picture.', label: 'new' } });
    expect(fig.ok).toBe(true);
    if (!fig.ok) return;
    const f = m.update(fig.spec).state;
    expect(f.doc.toString()).toBe('\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{patterns}\n\\begin{document}\n\\begin{figure}[htbp]\n\t\\centering\n\t\\begin{tikzpicture}\n\t  \\draw (0,0) -- (1,1);\n\t\\end{tikzpicture}\n\t\\caption{A new picture.}\n\t\\label{fig:new}\n\\end{figure}\nText.\n\\end{document}\n');
    const fl = pictureLinkOf(f, 3)!;
    expect(f.sliceDoc(fl.from, fl.to)).toBe(pic.replace(/\n/g, '\n\t'));
    let undone: EditorState | null = null;
    undo({ state: f, dispatch: (t) => (undone = t.state) });
    expect(undone!.doc.toString()).toBe(main);
  });

  it('a new diagram: in \\[ … \\] in text, bare in mathematics; tikz-cd in the same Undo step (docs/24 §5)', () => {
    const cd = '\\begin{tikzcd}\n  A \\arrow[r] & B\n\\end{tikzcd}';
    const main = '\\documentclass{article}\n\\begin{document}\n\nText.\n\\begin{equation}\n\n\\end{equation}\n\\end{document}\n';
    const p = main.indexOf('\n\nText') + 1;
    let m = EditorState.create({ doc: main, extensions: [history(), pictureLinks, indentUnit.of('  ')] });
    m = m.update({ effects: addPictureLink.of({ id: 5, from: p, to: p }) }).state;
    const pre = preambleChanges(main, [], [], ['tikz-cd']);
    const out = pictureApplySpec(m, 5, '', cd, { changes: pre.changes });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const after = m.update(out.spec).state;
    expect(after.doc.toString()).toBe(main.replace('\\begin{document}\n\n', '\\begin{document}\n\\[\n  \\begin{tikzcd}\n    A \\arrow[r] & B\n  \\end{tikzcd}\n\\]\n').replace('\\documentclass{article}\n', '\\documentclass{article}\n\\usepackage{tikz-cd}\n'));
    const l = pictureLinkOf(after, 5)!;
    expect(after.sliceDoc(l.from, l.to)).toBe(cd.replace(/\n/g, '\n  '));
    let undone: EditorState | null = null;
    undo({ state: after, dispatch: (t) => (undone = t.state) });
    expect(undone!.doc.toString()).toBe(main);
    // in an equation: bare
    expect(diagramNeedsDisplay(main, main.indexOf('\n\n\\end{equation}') + 1)).toBe(false);
    const centred = '\\begin{document}\n\\begin{center}\n\n\\end{center}';
    expect(diagramNeedsDisplay(centred, centred.indexOf('\n\n') + 1)).toBe(true);
    expect(diagramNeedsDisplay('Text $ x $ more.', 7)).toBe(false);
    // a tikzpicture: never
    const pic = pictureApplySpec(m, 5, '', PIC);
    expect(pic.ok && m.update(pic.spec).state.doc.toString().includes('\\[')).toBe(false);
  });

  it('with the libraries and the layers’ lines in the main file: one change, one Undo step', () => {
    const main = '\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{calc}\n\\begin{document}\n' + PIC + '\n\\end{document}\n';
    const from = main.indexOf(PIC);
    let m = EditorState.create({ doc: main, extensions: [history(), pictureLinks] });
    m = m.update({ effects: addPictureLink.of({ id: 4, from, to: from + PIC.length }) }).state;
    const text = PIC.replace('\\draw', '\\begin{pgfonlayer}{background}\\draw[decorate, decoration=snake]').replace(';', ';\\end{pgfonlayer}');
    const pre = preambleChanges(main, ['decorations.pathmorphing'], ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}']);
    expect(pre.changes).toHaveLength(1);
    const out = pictureApplySpec(m, 4, PIC, text, { changes: pre.changes });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const after = m.update(out.spec).state;
    expect(after.doc.toString()).toBe(main.replace('\\usetikzlibrary{calc}\n', '\\usetikzlibrary{calc}\n\\usetikzlibrary{decorations.pathmorphing}\n\\pgfdeclarelayer{background}\n\\pgfsetlayers{background,main}\n').replace(PIC, text));
    const l = pictureLinkOf(after, 4)!;
    expect(after.sliceDoc(l.from, l.to)).toBe(text);
    let undone: EditorState | null = null;
    undo({ state: after, dispatch: (t) => (undone = t.state) });
    expect(undone!.doc.toString()).toBe(main);
  });

  it('with a library, a preamble style’s change, a new style and a new colour: one change, one Undo step', () => {
    const main = '\\documentclass{article}\n\\usepackage{tikz}\n\\tikzset{box/.style={draw=blue}}\n\\begin{document}\n' + PIC + '\n\\end{document}\n';
    const from = main.indexOf(PIC);
    let m = EditorState.create({ doc: main, extensions: [history(), pictureLinks] });
    m = m.update({ effects: addPictureLink.of({ id: 5, from, to: from + PIC.length }) }).state;
    const text = PIC.replace('\\draw', '\\draw[box, warm, ->, >=Stealth, sea]');
    const pre = preambleEdits(main, { libraries: ['arrows.meta'], styles: [{ kind: 'set', name: 'box', field: 'fill', value: 'yellow' }, { kind: 'define', name: 'warm', keys: ['red', 'thick'] }], colours: [{ name: 'sea', hex: '#2e8b57' }] });
    if ('error' in pre) throw new Error(pre.error);
    const out = pictureApplySpec(m, 5, PIC, text, { changes: pre.changes });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const after = m.update(out.spec).state;
    expect(after.doc.toString()).toBe(
      main
        .replace('\\usepackage{tikz}\n', '\\usepackage{tikz}\n\\definecolor{sea}{HTML}{2E8B57}\n\\usetikzlibrary{arrows.meta}\n')
        .replace('box/.style={draw=blue}', 'box/.style={draw=blue, fill=yellow}, warm/.style={red, thick}')
        .replace(PIC, text),
    );
    let undone: EditorState | null = null;
    undo({ state: after, dispatch: (t) => (undone = t.state) });
    expect(undone!.doc.toString()).toBe(main);
  });
});

describe('the picture Edit Picture links', () => {
  const inline = 'Text with \\tikz[baseline] \\draw (0,0) circle (1ex); inside, and \\tikz{\\node[draw] (a) {A}; \\draw (a) -- (1,0);} too.\n';

  it('a tikzpicture environment, or an inline \\tikz at the cursor: its range is the picture’s text', () => {
    const env = pictureToLink(DOC, FROM + 5);
    expect(env).toEqual({ from: FROM, to: TO, inline: false, diagram: false });
    const single = pictureToLink(inline, inline.indexOf('circle'));
    expect('error' in single).toBe(false);
    if ('error' in single) return;
    expect(inline.slice(single.from, single.to)).toBe('\\tikz[baseline] \\draw (0,0) circle (1ex);');
    expect(single.inline).toBe(true);
    const group = pictureToLink(inline, inline.indexOf('{A}'));
    if ('error' in group) throw new Error(group.error);
    const text = inline.slice(group.from, group.to);
    expect(text).toBe('\\tikz{\\node[draw] (a) {A}; \\draw (a) -- (1,0);}');
    // the parser reads it as a picture, its items in its braces
    const pic = parsePicture(text);
    expect(pic.inline?.form).toBe('group');
    expect(pic.items.filter((i) => i.kind === 'statement')).toHaveLength(2);
  });

  it('a tikz-cd diagram is linked (the window opens in its diagram mode), the environment and the plain form', () => {
    const cd = 'A \\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd} after';
    expect(pictureToLink(cd, cd.indexOf('arrow'))).toEqual({ from: 2, to: cd.indexOf(' after'), inline: false, diagram: true });
    const plain = 'x \\tikzcd A \\arrow[d] \\\\ B \\endtikzcd y';
    expect(pictureToLink(plain, plain.indexOf('arrow'))).toEqual({ from: 2, to: plain.indexOf(' y'), inline: false, diagram: true });
    // a picture stays a picture
    const pic = pictureToLink(PIC, 5);
    expect('error' in pic ? pic.error : pic.diagram).toBe(false);
  });

  it('why not: no picture, a library’s, in a definition, not closed', () => {
    expect(pictureToLink('Just text.', 3)).toEqual({ error: 'The cursor is not in a tikzpicture environment or a \\tikz picture.' });
    const circuit = 'A \\begin{circuitikz} \\draw (0,0) to[R] (2,0); \\end{circuitikz}';
    expect(pictureToLink(circuit, 8)).toEqual({ error: 'A circuitikz diagram is drawn by its library and cannot be edited in a picture window.' });
    const cdOpen = 'A \\begin{tikzcd} A \\arrow[r] & B';
    expect(pictureToLink(cdOpen, 8)).toEqual({ error: 'This diagram has no \\end{tikzcd}.' });
    const cdDef = '\\newcommand{\\sq}{\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}}';
    expect(pictureToLink(cdDef, cdDef.indexOf('arrow'))).toEqual({ error: 'This picture is in a macro’s definition: it is typeset where the macro is used, so it cannot be edited here.' });
    const def = '\\newcommand{\\dot}{\\tikz \\fill (0,0) circle (1pt);}';
    expect(pictureToLink(def, def.indexOf('fill'))).toEqual({ error: 'This picture is in a macro’s definition: it is typeset where the macro is used, so it cannot be edited here.' });
    const open = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);';
    expect(pictureToLink(open, 5)).toEqual({ error: 'This picture has no \\end{tikzpicture}.' });
    const unclosed = 'Text \\tikz \\draw (0,0) -- (1,1)\n\nNext paragraph.';
    expect(pictureToLink(unclosed, 8)).toEqual({ error: 'This \\tikz picture is not closed: its braces or its “;” are missing.' });
  });

  it('the label: in the picture, else just after it before another picture', () => {
    const fig = `\\begin{figure}\n${PIC}\n\\caption{C}\\label{fig:a}\n\\end{figure}\n${PIC}\n\\label{fig:b}`;
    const at = fig.indexOf(PIC);
    expect(pictureLabel(fig, at, at + PIC.length)).toBe('fig:a');
    const second = fig.lastIndexOf(PIC);
    expect(pictureLabel(fig, second, second + PIC.length)).toBe('fig:b');
    const inside = '\\begin{tikzpicture}\\node {\\label{in}};\\end{tikzpicture}';
    expect(pictureLabel(inside, 0, inside.length)).toBe('in');
    // an inline picture's: not a later picture's label
    const t = 'A \\tikz \\fill (0,0) circle (1pt); and \\tikz \\draw (0,0) -- (1,0); \\label{other}';
    const r = pictureToLink(t, 6);
    if ('error' in r) throw new Error(r.error);
    expect(pictureLabel(t, r.from, r.to)).toBeNull();
  });
});

describe('the pictures on a line (the preview’s right click, through SyncTeX)', () => {
  const PAPER = [
    '\\documentclass{beamer}', // 1
    '\\usepackage{tikz}', // 2
    '\\begin{document}', // 3
    '\\begin{frame}{One}', // 4
    '  \\begin{tikzpicture}', // 5
    '    \\draw (0,0) -- (1,1);', // 6
    '  \\end{tikzpicture}', // 7
    '  % \\end{frame} in a comment', // 8
    '  \\begin{tikzpicture}', // 9
    '    \\fill (0,0) circle (1pt);', // 10
    '  \\end{tikzpicture}', // 11
    '\\end{frame}', // 12
    'Text \\tikz \\draw (0,0) -- (1,0); and \\tikz \\fill (0,0) circle (2pt);', // 13
    '\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}', // 14
    '\\begin{circuitikz} \\draw (0,0) to[R] (2,0); \\end{circuitikz}', // 15
    '\\end{document}', // 16
  ].join('\n');
  const lines = (line: number, o?: { frameOnly?: boolean }) => picturesOnLine(PAPER, line, o).map((p) => p.line);

  it('the picture whose lines hold it, its \\end line too', () => {
    expect(lines(5)).toEqual([5]);
    expect(lines(6)).toEqual([5]);
    expect(lines(7)).toEqual([5]);
    expect(lines(10)).toEqual([9]);
    // one per line: the first \tikz of two
    expect(lines(13)).toEqual([13]);
  });

  it('a frame’s \\end{frame} line: the frame’s pictures (beamer gives it for the whole slide)', () => {
    expect(lines(12)).toEqual([5, 9]);
    expect(lines(12, { frameOnly: true })).toEqual([5, 9]);
    // with frameOnly, a picture's own line gives nothing
    expect(lines(6, { frameOnly: true })).toEqual([]);
    expect(lines(8)).toEqual([]);
  });

  it('a tikz-cd diagram (docs/24 stage C2); nothing for text, another library’s diagram or a line out of range', () => {
    expect(lines(14)).toEqual([14]);
    expect(lines(3)).toEqual([]);
    expect(lines(15)).toEqual([]);
    expect(lines(99)).toEqual([]);
  });
});

describe('the gutter mark of an open picture', () => {
  // the markers' state (their DOM is drawn by toDOM, in the window: the e2e checks it)
  type Mark = { id: number; first: boolean; last: boolean; pending: boolean };
  const marks = (s: EditorState): Array<[number, string]> => {
    const out: Array<[number, string]> = [];
    for (const it = pictureMarksOf(s).iter(); it.value; it.next()) {
      const m = it.value as unknown as Mark;
      out.push([s.doc.lineAt(it.from).number, `${m.id}${m.first ? ' first' : ''}${m.last ? ' last' : ''}${m.pending ? ' pending' : ''}`]);
    }
    return out;
  };

  it('a mark on each of the linked picture’s lines, first and last told apart; pending while not applied', () => {
    let s = EditorState.create({ doc: DOC, extensions: [history(), pictureLinkExtensions()] });
    expect(marks(s)).toEqual([]);
    s = s.update({ effects: addPictureLink.of({ id: 1, from: FROM, to: TO }) }).state;
    expect(marks(s)).toEqual([
      [3, '1 first'],
      [4, '1'],
      [5, '1 last'],
    ]);
    s = s.update({ effects: setPicturePending.of({ id: 1, pending: true }) }).state;
    expect(s.field(picturePending).has(1)).toBe(true);
    expect(marks(s).map(([, c]) => c)).toEqual(['1 first pending', '1 pending', '1 last pending']);
    // it follows edits
    s = s.update({ changes: { from: 0, insert: 'One more line.\n' } }).state;
    expect(marks(s).map(([n]) => n)).toEqual([4, 5, 6]);
    // applied: not pending; the window closed: gone
    s = s.update({ effects: setPicturePending.of({ id: 1, pending: false }) }).state;
    expect(marks(s).map(([, c]) => c)).toEqual(['1 first', '1', '1 last']);
    s = s.update({ effects: setPicturePending.of({ id: 1, pending: true }) }).state;
    s = s.update({ effects: removePictureLink.of(1) }).state;
    expect(marks(s)).toEqual([]);
    expect(s.field(picturePending).size).toBe(0);
  });

  it('several windows: a mark for each; a one-line picture’s is first and last', () => {
    const two = `${DOC}\nA \\tikz \\draw (0,0) -- (1,0); here.\n`;
    const at = two.indexOf('\\tikz');
    let s = EditorState.create({ doc: two, extensions: [pictureLinkExtensions()] });
    s = s.update({ effects: [addPictureLink.of({ id: 1, from: FROM, to: TO }), addPictureLink.of({ id: 2, from: at, to: at + 26 })] }).state;
    s = s.update({ effects: setPicturePending.of({ id: 2, pending: true }) }).state;
    expect(marks(s).map(([, c]) => c)).toEqual(['1 first', '1', '1 last', '2 first last pending']);
  });
});
