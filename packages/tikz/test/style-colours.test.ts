// The stroke with a colour the paper defines (style.ts with colours.ts's documentColours): a bare
// `ink` is the stroke's, shown as it, and a later colour replaces it rather than being added.
import { describe, expect, it } from 'vitest';
import { applyReplacements, documentColours, parsePicture, setStyle, styleOf, type Statement } from '../src/index.ts';

const PREAMBLE = '\\documentclass{article}\n\\usepackage{tikz}\n\\definecolor{ink}{RGB}{30,60,110}\n\\colorlet{soft}{ink!20}\n';
const names = (pic: string): ReadonlySet<string> => new Set(documentColours(PREAMBLE, pic).colours.map((c) => c.name));
const pic = (line: string): string => `\\begin{tikzpicture}\n  ${line}\n\\end{tikzpicture}`;
const first = (t: string): Statement => parsePicture(t).items[0] as Statement;
const stroke = (t: string, colours: ReadonlySet<string>): string | null => styleOf(t, first(t), colours).find((f) => f.field === 'color')!.value;
const set = (t: string, value: string | null, colours: ReadonlySet<string>): string => applyReplacements(t, setStyle(t, first(t), 'color', value, colours)!);

describe('the stroke with the paper’s own colours', () => {
  it('a bare `ink` is the stroke, and a later colour takes its place', () => {
    const t0 = pic('\\draw[thick] (0,0) -- (1,0);');
    const c = names(t0);
    const t1 = set(t0, 'ink', c);
    expect(t1).toContain('\\draw[thick, ink] (0,0)');
    expect(stroke(t1, c)).toBe('ink');
    const t2 = set(t1, 'red', c);
    expect(t2).toContain('\\draw[thick, red] (0,0)');
    // a mix of it, a colour defined from it, and one the picture defines
    expect(stroke(pic('\\draw[ink!40] (0,0) -- (1,0);'), c)).toBe('ink!40');
    expect(stroke(pic('\\draw[soft] (0,0) -- (1,0);'), c)).toBe('soft');
    const own = '\\begin{tikzpicture}\n  \\definecolor{mine}{rgb}{1,0,0}\n  \\draw[mine] (0,0) -- (1,0);\n\\end{tikzpicture}';
    expect(styleOf(own, parsePicture(own).items[1] as Statement, names(own)).find((f) => f.field === 'color')!.value).toBe('mine');
    // removed with the field
    expect(set(t1, null, c)).toContain('\\draw[thick] (0,0)');
  });

  it('a name the paper does not define stays an unknown key, as before', () => {
    const t = pic('\\draw[thick, ink] (0,0) -- (1,0);');
    expect(stroke(t, new Set())).toBeNull();
    expect(stroke(t, names(t))).toBe('ink');
  });
});
