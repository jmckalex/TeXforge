/**
 * The picture window's Labels section, its logic (src/picture/labels-model.ts): a path's segments in
 * the structure list's words with their labels, the place and side lists (their choices and the one
 * chosen, a side the list has no word for shown as written), what needs a place first, the
 * Inspector's key changing with what the section shows, and a canvas node found as a label.
 */

import { describe, expect, it } from 'vitest';
import { applyReplacements, nodeSpecs, parsePicture, pathLabels, setPathLabelPlace, type Picture, type Statement } from '@texforge/tikz';

import { AT_POINT, AT_POS, labelOfSpec, labelsKey, placeChoices, placeNeeded, PLACE_WORDS, posProblem, segmentsView, sideChoices } from '../src/picture/labels-model.ts';

const pic = (body: string): Picture => parsePicture(`\\begin{tikzpicture}\n  \\node (a) at (0,0) {A};\n  \\node (b) at (4,0) {B};\n  ${body}\n\\end{tikzpicture}`);
const last = (p: Picture): Statement => p.items[p.items.length - 1] as Statement;

describe('the Labels section', () => {
  it('segments in the structure list’s words, each with its labels', () => {
    const p = pic('\\draw[->] (a) -- node[auto] {$f$} (b) to[bend left] node[swap, auto] {$g$} (a) -- (1,1);');
    const v = segmentsView(p.text, p, last(p));
    expect(v.map((s) => [s.words, s.labels.map((l) => l.text)])).toEqual([
      ['a → b', ['$f$']],
      ['b → a', ['$g$']],
      ['a → (1,1)', []],
    ]);
  });
  it('the place list: words in order along the segment, a pos as written, an after-node’s own point', () => {
    expect(PLACE_WORDS).toEqual(['at start', 'very near start', 'near start', 'midway', 'near end', 'very near end', 'at end']);
    const p = pic('\\draw (a) -- node {x} (b) node[pos=.3] {y} node {z} -- node[pos=0.5] {w} (1,1);');
    const ls = pathLabels(p.text, p, last(p));
    expect(placeChoices(ls[0]!).value).toBe('midway');
    expect(placeChoices(ls[0]!).options[0]).toEqual(['at start', 'at start']);
    expect(placeChoices(ls[1]!)).toEqual({ value: AT_POS, options: [[AT_POINT, 'at its point'], ...PLACE_WORDS.map((w) => [w, w]), [AT_POS, 'pos=.3']] });
    expect(placeChoices(ls[2]!).value).toBe(AT_POINT);
    // a pos written at a word's place stays a pos
    expect(placeChoices(ls[3]!).value).toBe(AT_POS);
    expect(posProblem(0.4)).toBeNull();
    expect(posProblem(1.2)).toMatch(/from 0/);
  });
  it('the side list: its seven choices, another side shown as written; auto and sloped need a place along the segment', () => {
    const p = pic('\\draw (a) -- node[above left] {x} (b) node[auto] {y} node[auto, near end] {z};');
    const ls = pathLabels(p.text, p, last(p));
    const c = sideChoices(ls[0]!);
    expect(c.value).toBe('');
    expect(c.options.map((o) => o[0])).toEqual(['auto', 'swap', 'above', 'below', 'left', 'right', 'on', '']);
    expect(c.options[c.options.length - 1]).toEqual(['', 'above left']);
    expect(placeNeeded(ls[1]!)).toMatch(/choose a place first/);
    expect(placeNeeded(ls[2]!)).toBeNull();
    expect(placeNeeded(ls[0]!)).toBeNull();
  });
  it('the key changes with a label’s settings, not with other text', () => {
    const p = pic('\\draw (a) -- node[auto] {x} (b);');
    const k = labelsKey(p.text, p, last(p));
    const moved = parsePicture(applyReplacements(p.text, setPathLabelPlace(p.text, p, last(p), 0, 'near end')!));
    expect(labelsKey(moved.text, moved, last(moved))).not.toBe(k);
    const other = parsePicture(p.text.replace('{A}', '{AA}'));
    expect(labelsKey(other.text, other, last(other))).toBe(k);
  });
  it('a node the canvas hit, found as a label of its statement', () => {
    const p = pic('\\draw (a) -- node {x} (b) -- node {y} (1,1);');
    const specs = nodeSpecs(last(p));
    expect(labelOfSpec(p.text, p, last(p), specs[1]!)).toBe(1);
    const a = nodeSpecs(p.items[0] as Statement)[0]!;
    expect(labelOfSpec(p.text, p, last(p), a)).toBeNull();
  });
});
