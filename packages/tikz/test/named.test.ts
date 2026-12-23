// Named styles (named.ts): read from the picture and the preamble, applied and taken off, made from
// a selection, edited where they are defined; every edited picture prints back from its tree.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  appliedStyles, applyReplacements, mannerOf, applyStyle, applyStyleToItems, checkStyleIntent, coveredKeys, dropCoveredKeys, flatItems, makeStyle, namedStyles, parsePicture, picturesIn, preambleStyleChange, preambleStyleDefs,
  print, proposeStyleName, removeStyle, setStyleField, setStyleKey, setStyleShading, styleEntry, styleKeysOf, styleNameProblem, stylesAt, stylesLine,
} from '../src/index.ts';
import type { Item, NamedStyle, Picture, Replacement } from '../src/index.ts';
import { CORPUS } from './typeset.ts';

const edit = (pic: Picture, reps: readonly Replacement[] | null): string => {
  expect(reps).not.toBeNull();
  const out = applyReplacements(pic.text, reps!);
  expect(print(parsePicture(out))).toBe(out);
  return out;
};
const item = (pic: Picture, start: string): Item => {
  const found = flatItems(pic.items).find((x) => pic.text.slice(x.item.span.from).startsWith(start));
  if (!found) throw new Error(`no item ${start}`);
  return found.item;
};
const byName = (styles: readonly NamedStyle[], name: string): NamedStyle => {
  const s = styles.find((x) => x.name === name);
  if (!s) throw new Error(`no style ${name}: ${styles.map((x) => x.name).join(', ')}`);
  return s;
};

const paper = fs.readFileSync(path.join(CORPUS, 'styles.tex'), 'utf8');
const preamble = paper.slice(0, paper.indexOf('\\begin{document}'));
const pics = picturesIn(paper).map((f) => parsePicture(paper.slice(f.from, f.to)));

describe('reading named styles', () => {
  it('the preamble\'s \\tikzset: names, keys, what they set, where', () => {
    const styles = namedStyles(pics[0]!, preamble);
    const box = byName(styles, 'box');
    expect(box.where).toBe('preamble');
    expect(box.keys).toBe('draw=ink, fill=soft, rounded corners=2pt, minimum width=2cm');
    expect(box.sets).toEqual([
      { field: 'color', value: 'ink' },
      { field: 'fill', value: 'soft' },
      { field: 'corners', value: 'rounded corners=2pt' },
    ]);
    expect(box.swatch).toEqual({ stroke: 'ink', fill: 'soft' });
    expect(preamble.slice(box.defs[0]!.span.from, box.defs[0]!.span.to)).toBe('box/.style={draw=ink, fill=soft, rounded corners=2pt, minimum width=2cm}');
    expect(box.applicable && box.editable && !box.automatic).toBe(true);
    const link = byName(styles, 'link');
    expect(link.sets.map((x) => x.field)).toEqual(['color', 'width', 'arrows']);
    // a style with an argument and a default: applied without one, or with one
    const dot = byName(styles, 'dot');
    expect([dot.args, dot.default]).toEqual([1, 'black']);
    expect(dot.sets).toContainEqual({ field: 'fill', value: '#1' });
    expect(dot.swatch.fill).toBeNull();
  });

  it('the picture\'s options, every …, \\tikzset and \\tikzstyle in the picture', () => {
    const p2 = namedStyles(pics[1]!, preamble);
    expect(byName(p2, 'state').where).toBe('picture');
    expect(byName(p2, 'every path')).toMatchObject({ automatic: true, applicable: false, why: 'TikZ applies it by itself' });
    // picture styles first, then the preamble's, automatic ones last
    expect(p2.map((s) => s.name)).toEqual(['state', 'box', 'link', 'dot', 'every path']);
    const p7 = namedStyles(pics[6]!, preamble);
    expect(byName(p7, 'marked')).toMatchObject({ where: 'picture', keys: 'draw=red, very thick' });
    expect(byName(p7, 'marked').defs[0]!.form).toBe('tikzset');
    expect(byName(p7, 'faint')).toMatchObject({ where: 'picture', keys: 'gray!50' });
    expect(byName(p7, 'faint').defs[0]!.form).toBe('tikzstyle');
  });

  it('/.append style and /.prefix style merged in order, across the preamble and the picture', () => {
    const pre = '\\usepackage{tikz}\n\\tikzset{a/.style={red}, a/.append style={thick}}\n\\tikzstyle{a}+=[dashed]\n';
    const pic = parsePicture('\\begin{tikzpicture}[a/.prefix style={fill=blue}, a/.append style={opacity=0.5}]\n  \\draw[a] (0,0) -- (1,0);\n\\end{tikzpicture}');
    const a = byName(namedStyles(pic, pre), 'a');
    expect(a.keys).toBe('fill=blue, red, thick, dashed, opacity=0.5');
    expect(a.defs.map((d) => `${d.text}:${d.handler}`)).toEqual(['preamble:style', 'preamble:append style', 'preamble:append style', 'picture:prefix style', 'picture:append style']);
    expect(a.where).toBe('preamble');
    // a later /.style starts again
    const again = parsePicture('\\begin{tikzpicture}[a/.style={blue}]\n\\end{tikzpicture}');
    expect(byName(namedStyles(again, pre), 'a')).toMatchObject({ keys: 'blue', where: 'picture' });
  });

  it('arguments: /.style 2 args, /.style n args, /.style args, \\tikzstyle with a default; code read only', () => {
    const pre = [
      '\\tikzset{',
      '  pair/.style 2 args={draw=#1, fill=#2},',
      '  three/.style n args={3}{draw=#1, fill=#2, line width=#3},',
      '  between/.style args={#1 and #2}{draw=#1, fill=#2},',
      '  coded/.code={\\pgfkeysalso{red}},',
      '  /tikz/full/.style={blue},',
      '}',
      '\\tikzstyle{wide}[2pt]=[line width=#1]',
      '% \\tikzset{commented/.style={red}}',
      '\\pgfkeys{/tikz/viapgf/.style={green}, plain/.style={red}}',
      '\\tikzset{mine/.cd, inner/.style={red}}',
      '\\tikzset{/tikz/.cd, back/.style={red}}',
    ].join('\n');
    const s = namedStyles(null, pre);
    expect(s.map((x) => x.name).sort()).toEqual(['back', 'between', 'coded', 'full', 'pair', 'three', 'viapgf', 'wide']);
    expect(byName(s, 'pair')).toMatchObject({ args: 2, pattern: null, default: null, applicable: true });
    expect(byName(s, 'three')).toMatchObject({ args: 3, keys: 'draw=#1, fill=#2, line width=#3' });
    expect(byName(s, 'between')).toMatchObject({ args: 2, pattern: '#1 and #2' });
    expect(byName(s, 'coded')).toMatchObject({ applicable: false, editable: false, why: 'defined by code (/.code), not by keys' });
    expect(byName(s, 'wide')).toMatchObject({ args: 1, default: '2pt', keys: 'line width=#1' });
    expect(styleEntry(byName(s, 'pair'), ['red', 'blue!20'])).toBe('pair={red}{blue!20}');
    expect(styleEntry(byName(s, 'between'), ['red', 'blue'])).toBe('between=red and blue');
    expect(styleEntry(byName(s, 'wide'), '3pt')).toBe('wide=3pt');
    expect(styleEntry(byName(s, 'wide'), 'a, b')).toBe('wide={a, b}');
  });

  it('a style is in force from its definition to the end of its group', () => {
    const pic = parsePicture(['\\begin{tikzpicture}', '  \\draw (0,0) -- (1,0);', '  \\tikzset{late/.style={red}}', '  \\draw (0,1) -- (1,1);', '  \\begin{scope}[local/.style={blue}]', '    \\draw (0,2) -- (1,2);', '  \\end{scope}', '  \\draw (0,3) -- (1,3);', '\\end{tikzpicture}'].join('\n'));
    const names = (start: string): string[] => stylesAt(pic, '', item(pic, start)).map((s) => s.name);
    expect(names('\\draw (0,0)')).toEqual([]);
    expect(names('\\draw (0,1)')).toEqual(['late']);
    expect(names('\\draw (0,2)')).toEqual(['late', 'local']);
    expect(names('\\draw (0,3)')).toEqual(['late']);
    expect(byName(namedStyles(pic, ''), 'local')).toMatchObject({ scoped: true, where: 'scope' });
  });

  it('never throws on what does not close', () => {
    for (const pre of ['\\tikzset{a/.style={red}', '\\tikzstyle{a}=[red', '\\tikzset', '\\tikzstyle', '\\tikzset{a/.style n args={x}{red}}', '\\tikzset{/.style={red}, #1/.style={red}}']) expect(() => namedStyles(null, pre)).not.toThrow();
  });
});

describe('applying and removing a style', () => {
  const pic = parsePicture(['\\begin{tikzpicture}[hot/.style={draw=red, line width=2pt}]', '  \\draw (0,0) -- (1,0);', '  \\draw[blue,thick] (0,1) -- (1,1);', '  \\node[draw] (a) at (2,0) {A};', '  \\begin{scope}', '    \\draw (0,2) -- (1,2);', '  \\end{scope}', '  \\foreach \\x in {1,2} \\draw (\\x,3) -- +(0,1);', '\\end{tikzpicture}'].join('\n'));
  const hot = byName(namedStyles(pic, ''), 'hot');

  it('first in the item\'s own list, in the list\'s manner; a list made when there is none', () => {
    expect(edit(pic, applyStyle(pic, item(pic, '\\draw (0,0)'), hot))).toContain('\\draw[hot] (0,0) -- (1,0);');
    expect(edit(pic, applyStyle(pic, item(pic, '\\draw[blue'), hot))).toContain('\\draw[hot,blue,thick] (0,1)');
    expect(edit(pic, applyStyle(pic, item(pic, '\\node'), hot))).toContain('\\node[hot,draw] (a)');
    expect(edit(pic, applyStyle(pic, item(pic, '\\begin{scope}'), hot))).toContain('\\begin{scope}[hot]\n');
    // already there: nothing; not an item that takes options: refused
    const on = parsePicture(edit(pic, applyStyle(pic, item(pic, '\\draw (0,0)'), hot)));
    expect(applyStyle(on, item(on, '\\draw[hot]'), hot)).toEqual([]);
    expect(applyStyle(pic, item(pic, '\\foreach'), hot)).toBeNull();
    expect(appliedStyles(on, item(on, '\\draw[hot]'), [hot])).toEqual([{ name: 'hot', value: null }]);
  });

  it('removed with its comma; the brackets go when it was alone', () => {
    const on = parsePicture(edit(pic, applyStyle(pic, item(pic, '\\draw[blue'), hot)));
    expect(edit(on, removeStyle(on, item(on, '\\draw[hot'), 'hot'))).toBe(pic.text);
    const alone = parsePicture(edit(pic, applyStyle(pic, item(pic, '\\draw (0,0)'), hot)));
    expect(edit(alone, removeStyle(alone, item(alone, '\\draw[hot]'), 'hot'))).toBe(pic.text);
    expect(removeStyle(pic, item(pic, '\\draw (0,0)'), 'hot')).toEqual([]);
  });

  it('with arguments; refused for a style that applies by itself, is code, or needs arguments not given', () => {
    const pre = '\\tikzset{dot/.style={fill=#1}, dot/.default=black, pair/.style 2 args={draw=#1, fill=#2}, every node/.style={draw}, c/.code={}}';
    const s = namedStyles(pic, pre);
    const st = item(pic, '\\draw (0,0)');
    expect(edit(pic, applyStyle(pic, st, byName(s, 'dot')))).toContain('\\draw[dot] (0,0)');
    expect(edit(pic, applyStyle(pic, st, byName(s, 'dot'), 'red!50'))).toContain('\\draw[dot=red!50] (0,0)');
    expect(edit(pic, applyStyle(pic, st, byName(s, 'pair'), ['red', 'blue']))).toContain('\\draw[pair={red}{blue}] (0,0)');
    expect(applyStyle(pic, st, byName(s, 'pair'))).toBeNull();
    expect(applyStyle(pic, st, byName(s, 'every node'))).toBeNull();
    expect(applyStyle(pic, st, byName(s, 'c'))).toBeNull();
    // another argument: replaced
    const on = parsePicture(edit(pic, applyStyle(pic, st, byName(s, 'dot'), 'red')));
    expect(edit(on, applyStyle(on, item(on, '\\draw[dot'), byName(s, 'dot'), 'blue'))).toContain('\\draw[dot=blue] (0,0)');
  });

  it('several items in one edit, those that cannot take it said', () => {
    const r = applyStyleToItems(pic, [item(pic, '\\draw (0,0)'), item(pic, '\\node'), item(pic, '\\foreach')], hot);
    expect(r.skipped.length).toBe(1);
    const out = edit(pic, r.reps);
    expect(out).toContain('\\draw[hot] (0,0)');
    expect(out).toContain('\\node[hot,draw] (a)');
  });

  it('the keys the style now covers, dropped as an edit of its own (a document colour counted as a colour)', () => {
    const p = parsePicture('\\begin{tikzpicture}[hot/.style={draw=red, line width=2pt, minimum width=1cm}]\n  \\node[hot, ink, very thick, minimum width=2cm, fill=blue] at (0,0) {x};\n\\end{tikzpicture}');
    const h = byName(namedStyles(p, ''), 'hot');
    const node = item(p, '\\node');
    expect(coveredKeys(p, node, h).map((o) => o.key)).toEqual(['very thick', 'minimum width']);
    expect(coveredKeys(p, node, h, new Set(['ink'])).map((o) => o.key)).toEqual(['ink', 'very thick', 'minimum width']);
    expect(edit(p, dropCoveredKeys(p, node, h, new Set(['ink'])))).toContain('\\node[hot, fill=blue] at (0,0)');
  });
});

describe('making a style from a selection', () => {
  const pic = parsePicture(['\\begin{tikzpicture}[scale=2]', '  \\node[draw, fill=yellow, circle] (a) at (0,0) {A};', '  \\node[circle,  fill = yellow, draw, above] (b) at (1,0) {B};', '  \\node[draw] (c) at (2,0) {C};', '\\end{tikzpicture}'].join('\n'));

  it('the keys common to the items, in the picture\'s options, the items rewritten with the name, one edit', () => {
    const r = makeStyle(pic, [item(pic, '\\node[draw, fill'), item(pic, '\\node[circle')], 'state');
    if ('error' in r) throw new Error(r.error);
    expect(r.keys).toEqual(['draw', 'fill=yellow', 'circle']);
    expect(r.definition).toBe('state/.style={draw, fill=yellow, circle}');
    const out = edit(pic, r.picture);
    expect(out).toContain('\\begin{tikzpicture}[scale=2, state/.style={draw, fill=yellow, circle}]');
    expect(out).toContain('\\node[state] (a) at (0,0) {A};');
    expect(out).toContain('\\node[state, above] (b) at (1,0) {B};');
    expect(r.skipped).toEqual([]);
  });

  it('keys chosen from the first item; items lacking one are left and said', () => {
    const r = makeStyle(pic, [item(pic, '\\node[draw, fill'), item(pic, '\\node[draw] (c)')], 'filled', { keys: ['fill=yellow'] });
    if ('error' in r) throw new Error(r.error);
    expect(r.skipped).toHaveLength(1);
    expect(edit(pic, r.picture)).toContain('\\node[draw, filled, circle] (a)');
  });

  it('options made when the picture has none; a list written a line per key keeps that', () => {
    const bare = parsePicture('\\begin{tikzpicture}\n  \\draw[red, thick] (0,0) -- (1,0);\n\\end{tikzpicture}');
    const r = makeStyle(bare, [bare.items[0]!], 'warm');
    if ('error' in r) throw new Error(r.error);
    expect(edit(bare, r.picture)).toBe('\\begin{tikzpicture}[warm/.style={red, thick}]\n  \\draw[warm] (0,0) -- (1,0);\n\\end{tikzpicture}');
    const lines = parsePicture('\\begin{tikzpicture}[\n    a/.style={blue},\n    scale=2,\n  ]\n  \\draw[red, thick] (0,0) -- (1,0);\n\\end{tikzpicture}');
    const r2 = makeStyle(lines, [item(lines, '\\draw')], 'warm');
    if ('error' in r2) throw new Error(r2.error);
    expect(edit(lines, r2.picture)).toContain('[\n    a/.style={blue},\n    warm/.style={red, thick},\n    scale=2,\n  ]');
  });

  it('in the preamble: an entry of its last \\tikzset, or a new line', () => {
    const r = makeStyle(pics[1]!, [item(pics[1]!, '\\draw (s)')], 'plain', { where: 'preamble', preamble, keys: [] as string[] });
    expect('error' in r).toBe(true);
    const p = parsePicture('\\begin{tikzpicture}\n  \\draw[red, thick] (0,0) -- (1,0);\n\\end{tikzpicture}');
    const made = makeStyle(p, [p.items[0]!], 'warm', { where: 'preamble', preamble });
    if ('error' in made) throw new Error(made.error);
    expect(edit(p, made.picture)).toContain('\\draw[warm] (0,0)');
    const after = applyReplacements(preamble, made.preamble);
    expect(after).toContain('  dot/.default=black,\n  warm/.style={red, thick},\n}');
    expect(byName(namedStyles(null, after), 'warm').keys).toBe('red, thick');
    expect(made.intent).toEqual({ kind: 'define', name: 'warm', keys: ['red', 'thick'] });
    expect(preambleStyleChange(paper, made.intent!)).toEqual(made.preamble);
    // no \tikzset: a line of its own after the libraries
    const plain = '\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta}\n\\usepackage{amsmath}\n';
    expect(applyReplacements(plain, preambleStyleChange(plain, made.intent!)!)).toBe('\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta}\n\\tikzset{warm/.style={red, thick}}\n\\usepackage{amsmath}\n');
  });

  it('names: plain, not TikZ\'s, not taken; proposed from the item', () => {
    const styles = namedStyles(pics[0]!, preamble);
    expect(styleNameProblem('box', styles)).toMatch(/already/);
    expect(styleNameProblem('thick', styles)).toMatch(/TikZ/);
    expect(styleNameProblem('ink', styles, new Set(['ink']))).toMatch(/colour/);
    expect(styleNameProblem('a{b}', styles)).toMatch(/plain words/);
    expect(styleNameProblem('every thing', styles)).toMatch(/by themselves/);
    expect(styleNameProblem('my box', styles)).toBeNull();
    expect(proposeStyleName(pics[0]!, item(pics[0]!, '\\node[box] (a)'), styles)).toBe('box2');
    expect(proposeStyleName(pics[0]!, item(pics[0]!, '\\draw[link]'), styles)).toBe('line');
    expect(styleKeysOf(pic, item(pic, '\\node[circle'))).toEqual(['circle', 'fill = yellow', 'draw']);
  });
});

describe('editing a style where it is defined', () => {
  it('in the picture\'s options: a field set, a key added, removed; the braces stay when the last goes', () => {
    const pic = parsePicture('\\begin{tikzpicture}[hot/.style={draw=red, line width=2pt}]\n  \\draw[hot] (0,0) -- (1,0);\n\\end{tikzpicture}');
    const e = setStyleField(pic, '', 'hot', 'color', 'blue')!;
    expect(edit(pic, e.picture)).toContain('[hot/.style={draw=blue, line width=2pt}]');
    expect(e.preamble).toEqual([]);
    expect(edit(pic, setStyleField(pic, '', 'hot', 'fill', 'yellow')!.picture)).toContain('[hot/.style={draw=red, line width=2pt, fill=yellow}]');
    expect(edit(pic, setStyleField(pic, '', 'hot', 'arrows', '->')!.picture)).toContain('line width=2pt, ->}]');
    expect(edit(pic, setStyleKey(pic, '', 'hot', 'line width', null)!.picture)).toContain('[hot/.style={draw=red}]');
    const one = parsePicture('\\begin{tikzpicture}[hot/.style={red}]\n\\end{tikzpicture}');
    expect(edit(one, setStyleField(one, '', 'hot', 'color', null)!.picture)).toBe('\\begin{tikzpicture}[hot/.style={}]\n\\end{tikzpicture}');
    expect(setStyleField(pic, '', 'hot', 'width', 'very fat')).toBeNull();
  });

  it('a bare value is braced when a key is added; \\tikzstyle\'s brackets kept', () => {
    const pic = parsePicture('\\begin{tikzpicture}[hot/.style=red]\n  \\tikzstyle{cold}=[blue]\n\\end{tikzpicture}');
    expect(edit(pic, setStyleField(pic, '', 'hot', 'width', 'thick')!.picture)).toContain('[hot/.style={red, thick}]');
    expect(edit(pic, setStyleField(pic, '', 'hot', 'color', 'green')!.picture)).toContain('[hot/.style=green]');
    expect(edit(pic, setStyleField(pic, '', 'cold', 'dash', 'dashed')!.picture)).toContain('\\tikzstyle{cold}=[blue, dashed]');
    expect(edit(pic, setStyleField(pic, '', 'cold', 'color', null)!.picture)).toContain('\\tikzstyle{cold}=[]');
  });

  it('in the preamble: replacements in the main file\'s text, and the intent the project window computes them from', () => {
    const e = setStyleField(pics[0]!, preamble, 'box', 'fill', 'red!20')!;
    expect(e.picture).toEqual([]);
    expect(applyReplacements(preamble, e.preamble)).toContain('box/.style={draw=ink, fill=red!20, rounded corners=2pt');
    expect(e.intent).toEqual({ kind: 'set', name: 'box', field: 'fill', value: 'red!20' });
    expect(preambleStyleChange(paper, e.intent!)).toEqual(e.preamble);
    expect(checkStyleIntent(JSON.parse(JSON.stringify(e.intent)))).toEqual(e.intent);
    expect(stylesLine(preamble, [e.intent!])).toBe('\\AtBeginDocument{\\tikzset{box/.style={draw=ink, fill=red!20, rounded corners=2pt, minimum width=2cm}}}');
    const sh = setStyleShading(pics[0]!, preamble, 'box', { kind: 'vertical', from: 'white', to: 'ink' }, true)!;
    expect(applyReplacements(preamble, sh.preamble)).toContain('box/.style={draw=ink, top color=white, bottom color=ink, rounded corners=2pt');
    expect(preambleStyleChange(paper, checkStyleIntent(JSON.parse(JSON.stringify(sh.intent)))!)).toEqual(sh.preamble);
  });

  it('through an append chain: the definition that sets the field, else the last; removal from each', () => {
    const pre = '\\tikzset{a/.style={red, thick}}\n';
    const pic = parsePicture('\\begin{tikzpicture}[a/.append style={dashed, blue}]\n\\end{tikzpicture}');
    const blue = setStyleField(pic, pre, 'a', 'color', 'green')!;
    expect(blue.preamble).toEqual([]);
    expect(edit(pic, blue.picture)).toContain('a/.append style={dashed, green}');
    const width = setStyleField(pic, pre, 'a', 'width', 'very thick')!;
    expect(applyReplacements(pre, width.preamble)).toBe('\\tikzset{a/.style={red, very thick}}\n');
    const fill = setStyleField(pic, pre, 'a', 'fill', 'yellow')!;
    expect(edit(pic, fill.picture)).toContain('a/.append style={dashed, blue, fill=yellow}');
    const none = setStyleField(pic, pre, 'a', 'color', null)!;
    expect(applyReplacements(pre, none.preamble)).toBe('\\tikzset{a/.style={thick}}\n');
    expect(edit(pic, none.picture)).toContain('a/.append style={dashed}');
  });

  it('intents checked: names, fields, keys, values', () => {
    expect(checkStyleIntent({ kind: 'define', name: 'warm', keys: ['red', 'fill=blue!20'] })).not.toBeNull();
    for (const bad of [
      null, 1, { kind: 'define', name: 'a}b', keys: ['red'] }, { kind: 'define', name: 'warm', keys: [] }, { kind: 'define', name: 'warm', keys: ['red}'] }, { kind: 'define', name: 'warm', keys: ['red % x'] },
      { kind: 'define', name: 'warm', keys: ['\\end{document}'] }, { kind: 'define', name: 'warm', keys: ['a\nb'] }, { kind: 'set', name: 'a', field: 'nope', value: 'red' }, { kind: 'key', name: 'a', key: 'x}', value: true },
      { kind: 'shading', name: 'a', shading: { kind: 'ball', from: '\\x' }, replaceFill: false }, { kind: 'other', name: 'a' },
    ]) expect(checkStyleIntent(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('generated names and values', () => {
  const name = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,6}(?: [A-Za-z0-9]{1,5})?$/).filter((n) => styleNameProblem(n, []) === null);
  const leaf = fc.constantFrom('red', 'thick', 'draw=blue', 'fill=green!20', 'font=\\small', 'label={[red]above:$x$}', '-{Stealth[length=3pt]}', 'text={a, b}');
  const value = fc.array(leaf, { minLength: 1, maxLength: 4 }).map((l) => l.join(', '));

  it('a style written in the preamble is read back with its name and keys', () => {
    fc.assert(
      fc.property(name, value, (n, v) => {
        const s = namedStyles(null, `\\tikzset{${n}/.style={${v}}}\n\\tikzstyle{${n}2}=[${v}]`);
        expect(byName(s, n).keys).toBe(v);
        expect(byName(s, `${n}2`).keys).toBe(v);
      }),
      { numRuns: 150 },
    );
  });

  it('made, applied, taken off: the picture prints back and comes back', () => {
    fc.assert(
      fc.property(name, value, (n, v) => {
        const pic = parsePicture(`\\begin{tikzpicture}\n  \\draw[${v}] (0,0) -- (1,0);\n  \\node at (0,0) {x};\n\\end{tikzpicture}`);
        const made = makeStyle(pic, [pic.items[0]!], n);
        if ('error' in made) return;
        const out = parsePicture(edit(pic, made.picture));
        const s = byName(namedStyles(out, ''), n);
        const node = out.items[1]!;
        const on = parsePicture(edit(out, applyStyle(out, node, s)));
        expect(appliedStyles(on, on.items[1]!, [s])).toEqual([{ name: n, value: null }]);
        expect(edit(on, removeStyle(on, on.items[1]!, n))).toBe(out.text);
      }),
      { numRuns: 150 },
    );
  });
});

describe('the corpus: every item', () => {
  const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();
  for (const name of papers)
    it(`${name}: a style put on and taken off each item, a style made from each, each style edited`, () => {
      const src = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      const pre = src.slice(0, Math.max(0, src.indexOf('\\begin{document}')));
      expect(() => preambleStyleDefs(pre)).not.toThrow();
      for (const f of picturesIn(src)) {
        const pic = parsePicture(src.slice(f.from, f.to));
        const n = pic.text.length;
        flatItems(pic.items).forEach(({ item: it }, k) => {
          const reps = applyStyle(pic, it, 'tfstyle');
          if (reps === null) return;
          const on = parsePicture(edit(pic, reps));
          const again = flatItems(on.items)[k]!.item;
          expect(appliedStyles(on, again, new Set(['tfstyle'])).map((x) => x.name), `${name} ${pic.text.slice(it.span.from, it.span.from + 30)}`).toEqual(['tfstyle']);
          expect(edit(on, removeStyle(on, again, 'tfstyle'))).toBe(pic.text);
          if (styleKeysOf(pic, it).length > 0) {
            const made = makeStyle(pic, [it], 'tfmade');
            if ('error' in made) throw new Error(`${name}: ${made.error}`);
            const out = parsePicture(edit(pic, made.picture));
            expect(flatItems(out.items).length).toBe(flatItems(pic.items).length);
            expect(byName(namedStyles(out, pre), 'tfmade').keys).toBe(made.keys.join(mannerOf(pic).comma));
          }
        });
        for (const s of namedStyles(pic, pre).filter((x) => x.editable)) {
          const e = setStyleField(pic, pre, s, 'color', 'blue');
          expect(e, `${name} ${s.name}`).not.toBeNull();
          edit(pic, e!.picture);
          const changed = applyReplacements(pre, e!.preamble);
          if (e!.preamble.length) expect(byName(namedStyles(null, changed), s.name).sets.find((x) => x.field === 'color')?.value).toBe('blue');
        }
        expect(pic.text.length).toBe(n);
      }
    });
});
