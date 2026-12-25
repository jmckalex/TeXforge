/**
 * The picture window's named styles and colours, the logic of its panels (src/picture/styles-model.ts,
 * preamble-work.ts, style-panel.ts's palette): the styles the selection can take and has, applying
 * one and the keys it then covers, a style's definition edited where it is (the preamble's part held
 * as an intent, one Undo with the picture's), the work's intents made one per target and what is
 * still to Apply, Make Style from Selection… in the picture or the preamble, and the colour pickers'
 * order.
 */

import { history, undo } from '@codemirror/commands';
import { EditorState, type Transaction } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { applyReplacements, documentColours, parsePicture, preambleEdits, type Item, type Picture } from '@texforge/tikz';

import { colourNameProblem, effectivePreamble, freeColourName, NO_WORK, preambleWork, setWork, withColour, withIntent, workOf, type PreambleWork } from '../src/picture/preamble-work.ts';
import { ownColours, suggestedColours } from '../src/picture/style-panel.ts';
import {
  appliedStates,
  applyNamed,
  argsToAsk,
  coveredTexts,
  dropCovered,
  editStyleField,
  makeFromSelection,
  makeKeys,
  makeNameProblem,
  removeNamed,
  styleShading,
  stylesFor,
  styleValues,
  swatchOf,
  whereWords,
} from '../src/picture/styles-model.ts';

const PRE = String.raw`\documentclass{article}
\usepackage[dvipsnames]{xcolor}
\usepackage{tikz}
\definecolor{ink}{RGB}{30,60,110}
\definecolor{hue}{hsb}{0.6,0.5,0.8}
\tikzset{box/.style={draw=ink, fill=yellow}, every node/.style={font=\small}, tag/.style={fill=#1}}
`;
const PIC = String.raw`\begin{tikzpicture}[warm/.style={red, thick}]
  \draw[red, thick] (0,0) -- (1,1);
  \node[box] at (2,0) {A};
  \draw[ink] (0,1) -- (1,2);
\end{tikzpicture}`;

const colours = new Set(documentColours(PRE, PIC).colours.map((c) => c.name));
const statements = (pic: Picture): Item[] => pic.items.filter((x) => x.kind === 'statement');

describe('the Styles section', () => {
  it('lists the styles in force, the picture’s first, the automatic ones last; which the selection has', () => {
    const pic = parsePicture(PIC);
    const [line, node] = statements(pic);
    const styles = stylesFor(pic, PRE, [line!], colours);
    expect(styles.map((s) => s.name)).toEqual(['warm', 'box', 'tag', 'every node']);
    expect(styles.map(whereWords)).toEqual(['picture', 'preamble', 'preamble', 'preamble']);
    expect(styles.find((s) => s.name === 'every node')!.automatic).toBe(true);
    const states = appliedStates(pic, [line!, node!], styles);
    expect(states.get('box')).toBe('some');
    expect(states.get('warm')).toBe('off');
    expect(appliedStates(pic, [node!], styles).get('box')).toBe('on');
    // a style that takes an argument without a default asks for it
    expect(argsToAsk(styles.find((s) => s.name === 'tag')!)).toBe(1);
    expect(argsToAsk(styles.find((s) => s.name === 'box')!)).toBe(0);
    // its swatch: the document's ink as the stroke, yellow as the fill
    const box = styles.find((s) => s.name === 'box')!;
    expect(swatchOf(box, documentColours(PRE, PIC))).toEqual({ stroke: '#1e3c6e', fill: '#ffff00' });
    expect(styleValues(box).get('color')).toBe('ink');
  });

  it('applies a style (asking its arguments), offers the keys it covers, drops them, takes it off', () => {
    let pic = parsePicture(PIC);
    let styles = stylesFor(pic, PRE, statements(pic), colours);
    const warm = styles.find((s) => s.name === 'warm')!;
    const r = applyNamed(pic, [statements(pic)[0]!], warm);
    if ('error' in r) throw new Error(r.error);
    pic = parsePicture(applyReplacements(pic.text, r.reps));
    expect(pic.text).toContain('\\draw[warm, red, thick] (0,0)');
    styles = stylesFor(pic, PRE, statements(pic), colours);
    const w2 = styles.find((s) => s.name === 'warm')!;
    expect(coveredTexts(pic, [statements(pic)[0]!], w2, colours)).toEqual(['red', 'thick']);
    pic = parsePicture(applyReplacements(pic.text, dropCovered(pic, [statements(pic)[0]!], w2, colours)));
    expect(pic.text).toContain('\\draw[warm] (0,0)');
    pic = parsePicture(applyReplacements(pic.text, removeNamed(pic, [statements(pic)[0]!], 'warm')));
    expect(pic.text).toContain('\\draw (0,0)');
    // arguments: refused without, written with
    const tag = styles.find((s) => s.name === 'tag')!;
    expect(applyNamed(pic, [statements(pic)[1]!], tag)).toEqual({ error: '“tag” takes an argument' });
    const t = applyNamed(pic, [statements(pic)[1]!], tag, 'blue!20');
    if ('error' in t) throw new Error(t.error);
    expect(applyReplacements(pic.text, t.reps)).toContain('\\node[tag=blue!20, box]');
    // the document's ink counts as a stroke colour the style covers
    const ink = parsePicture(PIC.replace('\\node[box]', '\\node[ink, box]'));
    const box = stylesFor(ink, PRE, statements(ink), colours).find((s) => s.name === 'box')!;
    expect(coveredTexts(ink, [statements(ink)[1]!], box, colours)).toEqual(['ink']);
  });

  it('an automatic style cannot be put on an item', () => {
    const pic = parsePicture(PIC);
    const every = stylesFor(pic, PRE, statements(pic), colours).find((s) => s.name === 'every node')!;
    expect(every.applicable).toBe(false);
    expect('error' in applyNamed(pic, [statements(pic)[1]!], every)).toBe(true);
  });
});

describe('editing a style where it is defined', () => {
  it('a picture style: the source pane’s text; a preamble style: an intent, typeset and applied against the preamble', () => {
    const pic = parsePicture(PIC);
    const styles = stylesFor(pic, PRE, [], colours);
    const warm = styles.find((s) => s.name === 'warm')!;
    const e1 = editStyleField(pic, PRE, NO_WORK, warm, 'color', 'blue', colours);
    if ('error' in e1) throw new Error(e1.error);
    expect(e1.work).toBeNull();
    expect(applyReplacements(pic.text, e1.reps)).toContain('warm/.style={blue, thick}');
    const box = styles.find((s) => s.name === 'box')!;
    const e2 = editStyleField(pic, PRE, NO_WORK, box, 'fill', 'Apricot', colours);
    if ('error' in e2) throw new Error(e2.error);
    expect(e2.reps).toEqual([]);
    expect(e2.work!.styles).toEqual([{ kind: 'set', name: 'box', field: 'fill', value: 'Apricot' }]);
    const eff = effectivePreamble(PRE, e2.work!);
    expect(eff.preamble).toContain('box/.style={draw=ink, fill=Apricot}');
    expect(eff.pending).toEqual(e2.work);
    // the main file's Apply makes the same change
    const main = `${PRE}\\begin{document}\n${PIC}\n\\end{document}\n`;
    const made = preambleEdits(main, { styles: e2.work!.styles });
    if ('error' in made) throw new Error(made.error);
    expect(applyReplacements(main, made.changes).startsWith(eff.preamble)).toBe(true);
  });

  it('the work holds one intent a target, the latest; after Apply what the paper has is not pending; a colour too', () => {
    let w: PreambleWork = NO_WORK;
    w = withIntent(w, { kind: 'set', name: 'box', field: 'fill', value: 'red' })!;
    w = withIntent(w, { kind: 'set', name: 'box', field: 'color', value: 'blue' })!;
    w = withIntent(w, { kind: 'set', name: 'box', field: 'fill', value: 'green' })!;
    expect(w.styles).toEqual([
      { kind: 'set', name: 'box', field: 'color', value: 'blue' },
      { kind: 'set', name: 'box', field: 'fill', value: 'green' },
    ]);
    w = withColour(w, { name: 'sea', hex: '#2e8b57' })!;
    const eff = effectivePreamble(PRE, w);
    expect(eff.pending.styles).toHaveLength(2);
    expect(eff.pending.colours).toEqual([{ name: 'sea', hex: '#2e8b57' }]);
    expect(eff.preamble).toContain('\\definecolor{sea}{HTML}{2E8B57}');
    // after Apply the window's preamble has them: the same work (an Undo brings it back) is not pending
    expect(effectivePreamble(eff.preamble, w).pending).toBe(NO_WORK);
    // set back to what the paper has: nothing to apply
    expect(effectivePreamble(PRE, withIntent(NO_WORK, { kind: 'set', name: 'box', field: 'fill', value: 'yellow' })!).pending).toBe(NO_WORK);
    // a style the paper no longer has: said
    expect(effectivePreamble(PRE, withIntent(NO_WORK, { kind: 'set', name: 'gone', field: 'fill', value: 'red' })!).failed).toEqual(['the preamble’s style “gone”']);
    // too many
    let many: PreambleWork | null = NO_WORK;
    for (let i = 0; i < 40 && many; i++) many = withIntent(many, { kind: 'key', name: 'box', key: `k${i}`, value: true });
    expect(many).toBeNull();
    expect(freeColourName(new Set(['colour1', 'colour2']))).toBe('colour3');
    expect(colourNameProblem('ink', colours)).toMatch(/already/);
    expect(colourNameProblem('my colour', colours)).toMatch(/letters and digits/);
    expect(colourNameProblem('sea', colours)).toBeNull();
  });

  it('one Undo in the source pane takes back the picture’s part and the preamble’s together', () => {
    let s = EditorState.create({ doc: PIC, extensions: [history(), preambleWork] });
    const w = withIntent(NO_WORK, { kind: 'set', name: 'box', field: 'fill', value: 'red' })!;
    s = s.update({ changes: { from: 0, insert: '%\n' }, effects: setWork.of(w), userEvent: 'input.style' }).state;
    expect(workOf(s)).toBe(w);
    // the preamble's part alone is a step of its own too
    const w2 = withColour(w, { name: 'sea', hex: '#2e8b57' })!;
    s = s.update({ effects: setWork.of(w2), userEvent: 'input.colour' }).state;
    const back = (st: EditorState): EditorState => {
      let out: EditorState | null = null;
      undo({ state: st, dispatch: (t: Transaction) => (out = t.state) });
      return out!;
    };
    s = back(s);
    expect(workOf(s)).toBe(w);
    expect(s.doc.toString().startsWith('%\n')).toBe(true);
    s = back(s);
    expect(workOf(s)).toBe(NO_WORK);
    expect(s.doc.toString()).toBe(PIC);
  });

  it('a style’s shading is read from its keys', () => {
    const pre = '\\tikzset{glow/.style={top color=white, bottom color=blue!30}}';
    const glow = stylesFor(parsePicture(PIC), pre, [], colours).find((s) => s.name === 'glow')!;
    expect(styleShading(glow)).toMatchObject({ kind: 'vertical', from: 'white', to: 'blue!30' });
  });
});

describe('Make Style from Selection…', () => {
  it('offers the first item’s style keys, ticked when every item has them; makes it in the picture or the preamble', () => {
    const text = PIC.replace('\\draw[ink] (0,1)', '\\draw[red, thick, dashed] (0,1)');
    const pic = parsePicture(text);
    const [a, , c] = statements(pic);
    expect(makeKeys(pic, [a!, c!])).toEqual([
      { key: 'red', ticked: true },
      { key: 'thick', ticked: true },
    ]);
    expect(makeKeys(pic, [c!, a!]).map((k) => [k.key, k.ticked])).toEqual([
      ['red', true],
      ['thick', true],
      ['dashed', false],
    ]);
    expect(makeNameProblem(pic, PRE, 'box', colours)).toMatch(/already/);
    expect(makeNameProblem(pic, PRE, 'ink', colours)).toMatch(/colour/);
    expect(makeNameProblem(pic, PRE, 'hot', colours)).toBeNull();
    const inPic = makeFromSelection(pic, [a!, c!], { name: 'hot', keys: ['red', 'thick'], where: 'picture', preamble: PRE, colours, work: NO_WORK });
    if ('error' in inPic) throw new Error(inPic.error);
    expect(inPic.work).toBeNull();
    const after = applyReplacements(text, inPic.reps);
    expect(after).toContain('hot/.style={red, thick}');
    expect(after).toContain('\\draw[hot] (0,0)');
    expect(after).toContain('\\draw[hot, dashed] (0,1)');
    const inPre = makeFromSelection(pic, [a!], { name: 'hot', keys: ['red', 'thick'], where: 'preamble', preamble: PRE, colours, work: NO_WORK });
    if ('error' in inPre) throw new Error(inPre.error);
    expect(inPre.work!.styles).toEqual([{ kind: 'define', name: 'hot', keys: ['red', 'thick'] }]);
    expect(applyReplacements(text, inPre.reps)).not.toContain('hot/.style');
    expect(effectivePreamble(PRE, inPre.work!).preamble).toContain('hot/.style={red, thick}');
    expect(makeFromSelection(pic, [a!], { name: 'hot', keys: [], where: 'picture', preamble: PRE, colours, work: NO_WORK })).toEqual({ error: 'tick at least one key' });
  });
});

describe('the colour pickers', () => {
  it('the document’s own first, then the name sets loaded, then xcolor’s; an hsb colour not offered', () => {
    const p = documentColours(PRE, PIC);
    expect(ownColours(p).map((c) => c.name)).toEqual(['ink', 'hue']);
    const names = suggestedColours(p);
    expect(names[0]).toBe('ink');
    expect(names).not.toContain('hue');
    expect(names.indexOf('Apricot')).toBeGreaterThan(0);
    expect(names.indexOf('Apricot')).toBeLessThan(names.indexOf('red'));
  });
});
