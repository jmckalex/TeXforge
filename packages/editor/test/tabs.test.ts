/**
 * The editor's tab strip, the parts without a DOM (src/tabs.ts): the labels of files sharing a
 * base name, the tab shown after a close, and stepping to the next and previous tab.
 */

import { describe, expect, it } from 'vitest';
import { neighbourOf, stepFrom, tabLabels } from '../src/tabs.ts';

const shown = (files: string[]): string[] => tabLabels(files).map((l) => `${l.dir}${l.name}`);

describe('tab labels', () => {
  it('are base names when no two open files share one', () => {
    expect(tabLabels(['main.tex', 'chapters/intro.tex', 'refs.bib'])).toEqual([
      { name: 'main.tex', dir: '' },
      { name: 'intro.tex', dir: '' },
      { name: 'refs.bib', dir: '' },
    ]);
  });

  it('carry as much of the folder as tells files of the same name apart', () => {
    expect(shown(['a/intro.tex', 'b/intro.tex', 'main.tex'])).toEqual(['a/intro.tex', 'b/intro.tex', 'main.tex']);
    expect(shown(['part1/ch/intro.tex', 'part2/ch/intro.tex'])).toEqual(['part1/ch/intro.tex', 'part2/ch/intro.tex']);
    // one at the root: it keeps its bare name, the other gets its folder
    expect(shown(['intro.tex', 'chapters/intro.tex'])).toEqual(['intro.tex', 'chapters/intro.tex']);
    // a file outside the project, by its full path
    expect(shown(['/Users/x/texmf/tex/macros.sty', 'macros.sty'])).toEqual(['tex/macros.sty', 'macros.sty']);
    // the folder is only what is needed, and only within the group
    expect(shown(['x/a/main.tex', 'y/b/main.tex', 'x/a/refs.bib'])).toEqual(['a/main.tex', 'b/main.tex', 'refs.bib']);
  });
});

describe('closing and stepping', () => {
  const files = ['a.tex', 'b.tex', 'c.tex'];

  it('shows the next tab after a close, else the one before, else none', () => {
    expect(neighbourOf(files, 'a.tex')).toBe('b.tex');
    expect(neighbourOf(files, 'b.tex')).toBe('c.tex');
    expect(neighbourOf(files, 'c.tex')).toBe('b.tex');
    expect(neighbourOf(['a.tex'], 'a.tex')).toBeNull();
  });

  it('steps forwards and backwards, wrapping round', () => {
    expect(stepFrom(files, 'a.tex', 1)).toBe('b.tex');
    expect(stepFrom(files, 'c.tex', 1)).toBe('a.tex');
    expect(stepFrom(files, 'a.tex', -1)).toBe('c.tex');
    expect(stepFrom(files, null, 1)).toBe('a.tex');
    expect(stepFrom(files, null, -1)).toBe('c.tex');
    expect(stepFrom([], null, 1)).toBeNull();
  });
});
