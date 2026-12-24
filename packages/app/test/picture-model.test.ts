/**
 * The picture window's model (src/picture/model.ts) and its requests (shared/picture-api.ts): what
 * the window does when the paper's text of the picture changes (docs/22 §2.5), the rows of the
 * structure list before a typeset, outlines, and the checks on what crosses to main.
 */

import { Text, type ChangeSet } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { LAYER_NAME, parsePicture, preambleLine, TIKZ_LIBRARIES } from '@texforge/tikz';
import { countRows, diffChanges, itemAt, itemCount, itemsOf, labelOf, matchesFor, normalise, overlaps, paperChanged, pathData, structureRows, type Row } from '../src/picture/model.ts';
import { checkApplyExtra, checkFigureName, checkOpenRequest, checkPreambleLines, isPictureText, isProjectPath, paperPreamble, pictureKey, pictureTitle, PICTURE_LIBRARIES, PICTURE_TEXT_MAX } from '../src/shared/picture-api.ts';

const BASE = '\\begin{tikzpicture}\n  \\draw (0,0) -- (1,0);\n  \\node at (0,1) {A};\n  \\fill (1,1) circle (2pt);\n\\end{tikzpicture}';
const apply = (c: ChangeSet, s: string): string => c.apply(Text.of(s.split('\n'))).toString();
const edit = (s: string, from: string, to: string): string => {
  expect(s).toContain(from);
  return s.replace(from, to);
};

describe('the paper changed (§2.5)', () => {
  it('no edits here: follow', () => {
    const paper = edit(BASE, '{A}', '{B}');
    expect(paperChanged(BASE, BASE, diffChanges(BASE, BASE), paper)).toEqual({ kind: 'follow', text: paper });
  });

  it('the same text as here (an Apply), or as the base still (sent again): nothing to do', () => {
    const mine = edit(BASE, '(1,0)', '(2,0)');
    expect(paperChanged(BASE, mine, diffChanges(BASE, mine), mine).kind).toBe('same');
    expect(paperChanged(BASE, mine, diffChanges(BASE, mine), BASE).kind).toBe('unchanged');
  });

  it('away from the edits here: both kept', () => {
    const mine = edit(BASE, '(1,0)', '(2,0)');
    const paper = edit(BASE, '(2pt)', '(3pt)');
    const out = paperChanged(BASE, mine, diffChanges(BASE, mine), paper);
    expect(out.kind).toBe('merged');
    if (out.kind !== 'merged') return;
    const merged = apply(out.changes, mine);
    expect(merged).toBe(edit(edit(BASE, '(1,0)', '(2,0)'), '(2pt)', '(3pt)'));
    // the merged text's edits against the paper's new text: the edit made here
    expect(apply(out.pending, paper)).toBe(merged);
  });

  it('where the edits here are: asked', () => {
    const mine = edit(BASE, '{A}', '{Mine}');
    const paper = edit(BASE, '{A}', '{Theirs}');
    expect(paperChanged(BASE, mine, diffChanges(BASE, mine), paper)).toEqual({ kind: 'conflict' });
    // touching counts as overlapping
    const a = diffChanges('abcdef', 'abXdef');
    const b = diffChanges('abcdef', 'abcYef');
    expect(overlaps(a, b)).toBe(true);
    expect(overlaps(diffChanges('abcdef', 'Xbcdef'), diffChanges('abcdef', 'abcdeY'))).toBe(false);
  });

  it('line ends as the editor holds them', () => {
    expect(normalise('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });
});

describe('the picture before it is typeset', () => {
  const pic = parsePicture(BASE);

  it('lists its items, not yet typeset', () => {
    const rows = structureRows(pic, null);
    expect(rows.map((r) => r.label)).toEqual(['Line (0,0) → (1,0)', 'Node (A)', 'Filled circle at (1,1)']);
    expect(rows.every((r) => r.status === 'unknown')).toBe(true);
    expect(matchesFor(pic, null).size).toBe(0);
  });

  it('counts its items in words, one item as one', () => {
    expect(itemCount({ items: 1, editable: 0 })).toBe('1 item, 0 editable');
    expect(itemCount({ items: 3, editable: 1 })).toBe('3 items, 1 editable');
    expect(itemCount({ items: 0, editable: 0 })).toBe('0 items, 0 editable');
  });

  it('counts an axis plot mode edits as editable, its status still shown', () => {
    const rows = [
      { status: 'shown', item: 'axis' },
      { status: 'shown', item: 'other' },
      { status: 'editable', item: 'node' },
      { status: 'scope', item: 'scope' },
    ] as unknown as Row[];
    const plotted = (r: Row): boolean => (r.item as unknown) === 'axis';
    expect(countRows(rows, plotted)).toEqual({ items: 3, editable: 2, shown: 1 });
    expect(countRows(rows)).toEqual({ items: 3, editable: 1, shown: 2 });
    expect(itemCount(countRows(rows.slice(0, 1), plotted))).toBe('1 item, 1 editable');
  });

  it('finds the item at a place in the source', () => {
    expect(itemAt(pic, BASE.indexOf('{A}'))).toBe(1);
    expect(itemAt(pic, 3)).toBeNull();
    expect(itemsOf(pic)).toHaveLength(3);
  });

  it('labels a scope by its first line, and cuts long ones', () => {
    const text = '\\begin{tikzpicture}\n\\begin{scope}[red]\n  \\draw (0,0) -- (1,0);\n\\end{scope}\n\\end{tikzpicture}';
    const p = parsePicture(text);
    const items = itemsOf(p);
    expect(items[0]!.item.kind).toBe('scope');
    expect(labelOf(text, items[0]!.item)).toBe('\\begin{scope}[red]');
    expect(items[1]!.depth).toBe(1);
    expect(labelOf(text, items[1]!.item, 10)).toBe('\\draw (0,…');
  });
});

describe('outlines', () => {
  it('a soft path as SVG path data', () => {
    expect(pathData('\\pgfsyssoftpath@movetotoken {0.0pt}{0.0pt}\\pgfsyssoftpath@linetotoken {10.5pt}{-2.0pt}\\pgfsyssoftpath@closepathtoken {10.5pt}{-2.0pt}')).toBe('M0 0L10.5 -2Z');
  });
});

describe('the requests that cross to main', () => {
  const good = { link: 3, file: 'chapters/one.tex', slot: 0, version: 4, from: 10, to: 90, text: '\\begin{tikzpicture}\\end{tikzpicture}', line: 12, label: 'fig:one', preamble: '\\documentclass{article}\n\\usepackage{tikz}\n' };

  it('pass when every field is as it should be', () => {
    expect(checkOpenRequest(good)).toEqual(good);
    expect(checkOpenRequest({ ...good, label: null })?.label).toBeNull();
    // a new picture's place (Insert → Picture…)
    expect(checkOpenRequest({ ...good, to: 10, text: '' })).toEqual({ ...good, to: 10, text: '' });
    // no main file: no preamble; only the named fields come through
    expect(checkOpenRequest({ ...good, preamble: '' })?.preamble).toBe('');
    expect(checkOpenRequest({ ...good, extra: 'x' })).toEqual(good);
    // a new diagram's template (Insert → Commutative Diagram…): a name of the list, only for a new picture's place
    expect(checkOpenRequest({ ...good, to: 10, text: '', template: 'square' })).toEqual({ ...good, to: 10, text: '', template: 'square' });
    expect(checkOpenRequest({ ...good, to: 10, text: '', template: '\\input{x}' })).toBeNull();
    expect(checkOpenRequest({ ...good, template: 'square' })).toBeNull();
  });

  it('the paper’s preamble: the main file up to \\begin{document}, cut to what may cross', () => {
    expect(paperPreamble('\\documentclass{article}\n\\pgfdeclarelayer{bg}\n\\begin{document}\nText.\n\\end{document}\n')).toBe('\\documentclass{article}\n\\pgfdeclarelayer{bg}\n');
    expect(paperPreamble('\\input{preamble}')).toBe('\\input{preamble}');
    const huge = paperPreamble('é'.repeat(PICTURE_TEXT_MAX));
    expect(isPictureText(huge)).toBe(true);
    expect(isPictureText(paperPreamble('a\0b'))).toBe(true);
  });

  it('the layers’ preamble lines: at most 8, each a layer declared or an order with main, of plain names', () => {
    expect(checkPreambleLines(undefined)).toEqual([]);
    expect(checkPreambleLines(['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background, main}', '\\pgfdeclarelayer{background}'])).toEqual(['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}']);
    expect(checkPreambleLines(['\\pgfdeclarelayer{my layer_2}'])).toEqual(['\\pgfdeclarelayer{my layer_2}']);
    const bad: unknown[] = [
      'x',
      {},
      ['\\pgfsetlayers{background}'],
      ['\\pgfsetlayers{,main}'],
      ['\\pgfdeclarelayer{x}\\input{y}'],
      ['\\pgfdeclarelayer{x}\n'],
      [' \\pgfdeclarelayer{x}'],
      ['\\pgfdeclarelayer{\\x}'],
      ['\\pgfdeclarelayer{9}'],
      ['\\pgfdeclarelayer{x\0}'],
      [`\\pgfdeclarelayer{${'a'.repeat(41)}}`],
      ['\\usetikzlibrary{backgrounds}'],
      ['\\pgfdeclarelayer{x}', 7],
      Array.from({ length: 9 }, (_, i) => `\\pgfdeclarelayer{l${i}}`),
    ];
    for (const b of bad) expect(checkPreambleLines(b), JSON.stringify(b)).toBeNull();
    // main's check and packages/tikz's agree
    for (const l of ['\\pgfsetlayers{a,main}', '\\pgfsetlayers{a}', '\\pgfdeclarelayer{ a b }', '\\pgfdeclarelayer{-a}', '\\pgfsetlayers{main,a\nb}'])
      expect(checkPreambleLines([l])?.[0] ?? null).toBe(preambleLine(l));
    expect(String(LAYER_NAME)).toBe('/^[A-Za-z][A-Za-z0-9 _-]{0,39}$/');
    // the lists of libraries are the same, and every library at once passes
    expect([...PICTURE_LIBRARIES]).toEqual([...TIKZ_LIBRARIES]);
    expect(checkApplyExtra({ libraries: [...TIKZ_LIBRARIES] })?.libraries).toEqual([...TIKZ_LIBRARIES]);
  });

  it('an Apply’s libraries and figure, a figure file’s name', () => {
    expect(checkApplyExtra(undefined)).toEqual({ libraries: [], preamble: [], wrap: null });
    expect(checkApplyExtra({ libraries: ['patterns', 'arrows.meta', 'patterns'], wrap: { figure: true, caption: 'A {small} picture', label: 'small-one' } })).toEqual({ libraries: ['patterns', 'arrows.meta'], preamble: [], wrap: { figure: true, caption: 'A {small} picture', label: 'small-one' } });
    expect(checkApplyExtra({ libraries: ['decorations.pathmorphing'], preamble: ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'], wrap: null })).toEqual({ libraries: ['decorations.pathmorphing'], preamble: ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'], wrap: null });
    for (const bad of [
      { libraries: ['external'] },
      { libraries: 'patterns' },
      { libraries: ['decorations.markings'] },
      { preamble: '\\pgfdeclarelayer{background}' },
      { preamble: ['\\pgfdeclarelayer{background}', '\\usepackage{evil}'] },
      { wrap: { figure: true, caption: 'x}', label: '' } },
      // a backslash at the end would take the brace after the caption (review #12); an escaped one is fine
      { wrap: { figure: true, caption: 'ends with \\', label: '' } },
      { wrap: { figure: true, caption: 'two \\\\\\', label: '' } },
      { wrap: { figure: true, caption: 'a\nb', label: '' } },
      { wrap: { figure: true, caption: '', label: 'a b' } },
    ])
      expect(checkApplyExtra(bad)).toBeNull();
    expect(checkApplyExtra({ libraries: [], wrap: { figure: true, caption: 'ends with \\\\', label: '' } })?.wrap?.caption).toBe('ends with \\\\');
    expect(checkFigureName('flow.tex')).toBe('flow');
    expect(checkFigureName(' diagram-2 ')).toBe('diagram-2');
    for (const bad of ['', '../x', 'a/b', '.hidden', 'a..b', 'x'.repeat(81), 7]) expect(checkFigureName(bad)).toBeNull();
  });

  it('fail otherwise', () => {
    for (const bad of [
      null,
      'x',
      { ...good, link: 0 },
      { ...good, file: '/etc/passwd' },
      { ...good, file: '../outside.tex' },
      { ...good, file: 'a/./b.tex' },
      { ...good, slot: -1 },
      { ...good, slot: 1.5 },
      { ...good, to: 9 },
      // an empty range only for a new picture, with no text
      { ...good, to: 10 },
      { ...good, text: 7 },
      { ...good, text: 'a\0b' },
      { ...good, line: 0 },
      { ...good, label: 'x'.repeat(201) },
      // the preamble: a string of at most 1 MiB, no NUL
      { ...good, preamble: undefined },
      { ...good, preamble: null },
      { ...good, preamble: ['\\documentclass{article}'] },
      { ...good, preamble: 'a\0b' },
      { ...good, preamble: 'x'.repeat(PICTURE_TEXT_MAX + 1) },
      { ...good, preamble: 'é'.repeat(PICTURE_TEXT_MAX / 2 + 1) },
    ]) expect(checkOpenRequest(bad)).toBeNull();
    expect(isProjectPath('a\\b.tex')).toBe(false);
    expect(isPictureText('é'.repeat(PICTURE_TEXT_MAX / 2 + 1))).toBe(false);
    expect(isPictureText('x'.repeat(1000))).toBe(true);
  });

  it('titles the window by the picture’s label, else its line', () => {
    expect(pictureTitle(good)).toBe('Picture: fig:one — chapters/one.tex');
    expect(pictureTitle({ ...good, label: null })).toBe('Picture: line 12 — chapters/one.tex');
  });
});

describe('the window’s keys, taken before the menu', () => {
  const key = (k: string, o: Partial<{ meta: boolean; control: boolean; alt: boolean; shift: boolean; type: string }> = {}) => ({ type: 'keyDown', key: k, meta: false, control: false, alt: false, shift: false, ...o });

  it('⌘ on the Mac, Ctrl elsewhere', () => {
    expect(pictureKey(key('s', { meta: true }), true)).toBe('apply');
    expect(pictureKey(key('s', { control: true }), false)).toBe('apply');
    expect(pictureKey(key('s', { control: true }), true)).toBeNull();
    expect(pictureKey(key('Enter', { meta: true }), true)).toBe('apply-close');
    expect(pictureKey(key('w', { meta: true }), true)).toBe('close');
    expect(pictureKey(key('=', { meta: true }), true)).toBe('zoom-in');
    expect(pictureKey(key('-', { meta: true }), true)).toBe('zoom-out');
    expect(pictureKey(key('0', { meta: true }), true)).toBe('zoom-fit');
    // Undo and Redo in the source pane's history, wherever the focus is (a drag is undone so)
    expect(pictureKey(key('z', { meta: true }), true)).toBe('undo');
    expect(pictureKey(key('Z', { meta: true, shift: true }), true)).toBe('redo');
    expect(pictureKey(key('z', { control: true }), false)).toBe('undo');
    expect(pictureKey(key('y', { control: true }), false)).toBe('redo');
    expect(pictureKey(key('y', { meta: true }), true)).toBeNull();
    // stage 5: Duplicate, Group and Ungroup, the order
    expect(pictureKey(key('d', { meta: true }), true)).toBe('duplicate');
    expect(pictureKey(key('g', { meta: true }), true)).toBe('group');
    expect(pictureKey(key('G', { meta: true, shift: true }), true)).toBe('ungroup');
    expect(pictureKey(key(']', { meta: true }), true)).toBe('forward');
    expect(pictureKey(key('[', { control: true }), false)).toBe('backward');
    expect(pictureKey(key('}', { meta: true, shift: true }), true)).toBe('front');
    expect(pictureKey(key('{', { meta: true, shift: true }), true)).toBe('back');
  });

  it('leaves the others to the page and the menu', () => {
    expect(pictureKey(key('s'), true)).toBeNull();
    expect(pictureKey(key('s', { meta: true, shift: true }), true)).toBeNull();
    expect(pictureKey(key('s', { meta: true, alt: true }), true)).toBeNull();
    expect(pictureKey(key('z', { meta: true, alt: true }), true)).toBeNull();
    expect(pictureKey(key('s', { meta: true, type: 'keyUp' }), true)).toBeNull();
  });
});

describe('the Inspector’s words', () => {
  it('fit what the window can do with an item TeX draws by itself', async () => {
    const { inspectorWords } = await import('../src/picture/model.ts');
    // a \foreach: its loop has fields of its own, and it moves as a block
    const loop = inspectorWords('shown', { repeat: true, matrix: false, block: true });
    expect(loop.what).toBe('A repeat');
    expect(loop.note).not.toMatch(/will not change it/);
    expect(loop.note).toMatch(/list, range, step or copies/);
    expect(loop.note).toMatch(/move it as a block/);
    // a shown item that moves as a block, and one that does not
    expect(inspectorWords('shown', { repeat: false, matrix: false, block: true }).note).not.toMatch(/will not change it/);
    expect(inspectorWords('shown', { repeat: false, matrix: false, block: false })).toEqual({ what: 'Shown only', note: 'TeX draws it exactly; the editor will not change it by hand. Edit its text in the source pane.' });
    expect(inspectorWords('editable', { repeat: false, matrix: false, block: false }).what).toBe('Editable');
  });
});
