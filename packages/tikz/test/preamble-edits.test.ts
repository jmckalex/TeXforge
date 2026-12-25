// An Apply's preamble changes (preamble-edits.ts): libraries, layers, named styles' intents and new
// colours made against the main file's text, as one change; the checks of what crosses; the
// session's colours line.
import { describe, expect, it } from 'vitest';
import { applyReplacements, checkNewColour, checkPreambleExtra, coloursLine, NEW_COLOURS_MAX, preambleEdits, STYLE_INTENTS_MAX } from '../src/index.ts';
import type { PreambleStyleIntent } from '../src/index.ts';

const PAPER = String.raw`\documentclass{article}
\usepackage{xcolor}
\definecolor{ink}{RGB}{30,60,110}
\usepackage{tikz}
\tikzset{box/.style={draw=ink, fill=ink!10}}
\begin{document}
\begin{tikzpicture}
  \node[box] at (0,0) {A};
\end{tikzpicture}
\end{document}
`;

const made = (o: Parameters<typeof preambleEdits>[1]): string => {
  const r = preambleEdits(PAPER, o);
  if ('error' in r) throw new Error(r.error);
  return applyReplacements(PAPER, r.changes);
};

describe('preamble edits', () => {
  it('libraries alone are preambleChanges’ own', () => {
    const r = preambleEdits(PAPER, { libraries: ['positioning'] });
    expect('error' in r).toBe(false);
    if ('error' in r) return;
    expect(r.libraries).toEqual(['positioning']);
    expect(applyReplacements(PAPER, r.changes)).toContain('\\usepackage{tikz}\n\\usetikzlibrary{positioning}\n');
  });

  it('a style field set, a new style and a library: one change, only in the preamble', () => {
    const styles: PreambleStyleIntent[] = [
      { kind: 'set', name: 'box', field: 'fill', value: 'red!20' },
      { kind: 'define', name: 'warm', keys: ['red', 'thick'] },
    ];
    const r = preambleEdits(PAPER, { libraries: ['arrows.meta'], styles });
    if ('error' in r) throw new Error(r.error);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]!.to).toBeLessThan(PAPER.indexOf('\\begin{document}'));
    expect(r.styles).toEqual(['box', 'warm']);
    const out = applyReplacements(PAPER, r.changes);
    expect(out).toContain('\\tikzset{box/.style={draw=ink, fill=red!20}, warm/.style={red, thick}}');
    expect(out).toContain('\\usetikzlibrary{arrows.meta}');
    expect(out.slice(out.indexOf('\\begin{document}'))).toBe(PAPER.slice(PAPER.indexOf('\\begin{document}')));
  });

  it('a new colour after the preamble’s own; one the paper has with the same value is left alone', () => {
    const out = made({ colours: [{ name: 'sea', hex: '#2E8B57' }] });
    expect(out).toContain('\\definecolor{ink}{RGB}{30,60,110}\n\\definecolor{sea}{HTML}{2E8B57}\n');
    const again = preambleEdits(out, { colours: [{ name: 'sea', hex: '#2e8b57' }] });
    expect(again).toEqual({ changes: [], libraries: [], lines: [], styles: [], colours: [], packages: [] });
    expect(preambleEdits(out, { colours: [{ name: 'sea', hex: '#000000' }] })).toEqual({ error: 'the paper has a colour “sea” already' });
  });

  it('an intent the preamble cannot take refuses the whole', () => {
    expect('error' in preambleEdits(PAPER, { styles: [{ kind: 'set', name: 'nosuch', field: 'fill', value: 'red' }] })).toBe(true);
    expect('error' in preambleEdits(PAPER, { styles: [{ kind: 'define', name: 'box', keys: ['red'] }] })).toBe(true);
  });

  it('what crosses is checked: names, counts, values', () => {
    expect(checkNewColour({ name: 'sea', hex: '2E8B57' })).toEqual({ name: 'sea', hex: '#2e8b57' });
    for (const bad of [{ name: '1sea', hex: '#2e8b57' }, { name: 'se-a', hex: '#2e8b57' }, { name: 'sea', hex: '#2e8b5' }, { name: 'sea', hex: 'red' }, null, 'sea']) expect(checkNewColour(bad)).toBeNull();
    expect(checkPreambleExtra(undefined, undefined)).toEqual({ styles: [], colours: [] });
    expect(checkPreambleExtra([{ kind: 'define', name: 'warm', keys: ['red'] }], [{ name: 'sea', hex: '#2e8b57' }])).toEqual({ styles: [{ kind: 'define', name: 'warm', keys: ['red'] }], colours: [{ name: 'sea', hex: '#2e8b57' }] });
    expect(checkPreambleExtra([{ kind: 'define', name: 'warm', keys: ['red}\\end{document}'] }], [])).toBeNull();
    expect(checkPreambleExtra([{ kind: 'define', name: 'warm', keys: ['\\end{document}'] }], [])).toBeNull();
    expect(checkPreambleExtra(Array.from({ length: STYLE_INTENTS_MAX + 1 }, () => ({ kind: 'key', name: 'box', key: 'thick', value: true })), [])).toBeNull();
    expect(checkPreambleExtra([], Array.from({ length: NEW_COLOURS_MAX + 1 }, (_, i) => ({ name: `c${i}`, hex: '#000000' })))).toBeNull();
    expect(checkPreambleExtra([], [{ name: 'sea', hex: '#000000' }, { name: 'sea', hex: '#ffffff' }])).toBeNull();
    expect(checkPreambleExtra('box', [])).toBeNull();
  });

  it('the session’s colours line', () => {
    expect(coloursLine([])).toBe('');
    expect(coloursLine([{ name: 'sea', hex: '#2e8b57' }, { name: 'bad name', hex: '#000000' }])).toBe('\\AtBeginDocument{\\ifdefined\\definecolor\\definecolor{sea}{HTML}{2E8B57}\\fi}');
  });
});
