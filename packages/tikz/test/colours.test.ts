// The document's colours (colours.ts): xcolor's conversions and mixing rules, reading definitions
// from a preamble and a picture, the palette's order, and a new colour's place in the preamble.
// colours-run.test.ts checks the values against TeX itself.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BASE_COLOURS, DVIPS_NAMES, SVG_NAMES, X11_NAMES } from '../src/colour-names.ts';
import { colourHex, colourRgb, colourValue, convertColour, defineColourChange, documentColours, MAX_OWN, MAX_STEPS } from '../src/colours.ts';
import type { ColourModel, ColourValue } from '../src/colours.ts';
import { parsePicture } from '../src/parse.ts';

const near = (a: readonly number[], b: readonly number[], eps = 1e-4): boolean => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= eps);
const unit = fc.double({ min: 0, max: 1, noNaN: true });
const rgbArb = fc.tuple(unit, unit, unit);

describe('conversions', () => {
  it("agree with every model xcolor's base colours are given in", () => {
    for (const e of BASE_COLOURS.split(';')) {
      const [name, models, specs] = e.split(':') as [string, string, string];
      const ms = models.split('/') as ColourModel[];
      const ss = specs.split('/').map((s) => s.split(',').map(Number));
      const first: ColourValue = { model: ms[0]!, values: ss[0]! };
      ms.forEach((m, i) => expect(near(convertColour(first, m).values, ss[i]!, 1e-4), `${name} in ${m}`).toBe(true));
    }
  });
  it('rgb to cmy, hsb and gray and back', () => {
    fc.assert(
      fc.property(rgbArb, (rgb) => {
        const v: ColourValue = { model: 'rgb', values: rgb };
        expect(near(convertColour(convertColour(v, 'cmy'), 'rgb').values, rgb, 1e-12)).toBe(true);
        expect(near(convertColour(convertColour(v, 'hsb'), 'rgb').values, rgb, 1e-9)).toBe(true);
        expect(near(convertColour(convertColour(v, 'cmyk'), 'rgb').values, rgb, 1e-9)).toBe(true);
        for (const m of ['cmy', 'cmyk', 'hsb', 'gray'] as const) for (const x of convertColour(v, m).values) expect(x >= 0 && x <= 1).toBe(true);
      }),
    );
  });
  it('cmyk to rgb through cmy, black added and cut at 1', () => {
    expect(convertColour({ model: 'cmyk', values: [0.1, 0.5, 0.3, 0.2] }, 'rgb').values.map((x) => +x.toFixed(6))).toEqual([0.7, 0.3, 0.5]);
    expect(convertColour({ model: 'cmyk', values: [0.9, 0, 0, 0.5] }, 'rgb').values).toEqual([0, 0.5, 0.5]);
    expect(convertColour({ model: 'cmyk', values: [0.1, 0.5, 0.3, 0.2] }, 'gray').values[0]).toBeCloseTo(1 - (0.03 + 0.295 + 0.033 + 0.2), 10);
  });
});

describe('expressions', () => {
  it('names, tints, mixes and chains', () => {
    expect(colourValue('red')).toEqual({ model: 'rgb', values: [1, 0, 0] });
    expect(colourValue('red!30')!.values).toEqual([1, 0.7, 0.7]);
    expect(near(colourValue('red!50!green!20!blue')!.values, [0.1, 0.1, 0.8])).toBe(true);
    expect(colourValue('red!100!blue')!.values).toEqual([1, 0, 0]);
    expect(colourValue('red!0!cyan')).toEqual({ model: 'cmyk', values: [1, 0, 0, 0] });
    expect(colourHex('red!30')).toBe('#ffb3b3');
    expect(colourHex('blue!30!white')).toBe('#b3b3ff');
  });
  it('mix in the first colour’s model, unless it is gray', () => {
    expect(colourValue('black!40')).toEqual({ model: 'gray', values: [0.6] });
    expect(colourValue('black!40!red')).toEqual({ model: 'rgb', values: [0.6, 0, 0] });
    expect(colourValue('red!40!black')).toEqual({ model: 'rgb', values: [0.4, 0, 0] });
    expect(colourValue('cyan!40!red')!.model).toBe('cmyk');
    expect(near(colourValue('cyan!40!red')!.values, [0.4, 0.6, 0.6, 0])).toBe(true);
  });
  it('complements: rgb, cmyk through cmy, hsb', () => {
    expect(colourValue('-red')!.values).toEqual([0, 1, 1]);
    expect(colourValue('--red')!.values).toEqual([1, 0, 0]);
    expect(near(colourValue('-olive')!.values, [0.5, 0.5, 0, 0])).toBe(true);
    const p = documentColours('\\definecolor{h}{hsb}{0.6,0.5,0.8}');
    expect(near(colourValue('-h', p)!.values, [0.1, 0.4 / 0.6, 0.6])).toBe(true);
    // an hsb colour's tint keeps its hue (xcolor's white in hsb is the current hue)
    expect(near(colourValue('h!30', p)!.values, [0.6, 0.15, 0.94])).toBe(true);
  });
  it('an extended expression, wrapped into [0,1]', () => {
    expect(near(colourValue('rgb:red,4;green,2;yellow,1')!.values, [5 / 7, 3 / 7, 0])).toBe(true);
    expect(colourValue('rgb,2:red,3')!.values).toEqual([0.5, 0, 0]);
  });
  it('null for what it cannot resolve', () => {
    for (const e of ['', '.', 'nosuch', 'red!50!nosuch', 'red!!+', 'foo!![3]', 'red>wheel,30', 'red!120', 'red!x!blue', 'rgb:red', 'rgb:red,0']) expect(colourValue(e), e).toBeNull();
    expect(colourValue(`red${'!50!blue'.repeat(MAX_STEPS + 1)}`)).toBeNull();
    expect(colourValue(`red${'!50!blue'.repeat(MAX_STEPS)}`)).not.toBeNull();
  });
  it('random mixes of rgb colours are xcolor’s weighted sums, within [0,1]', () => {
    fc.assert(
      fc.property(rgbArb, rgbArb, fc.integer({ min: 1, max: 99 }), (x, y, p) => {
        const [a, b] = [x, y].map((c) => c.map((v) => Number(v.toFixed(5)))) as [number[], number[]];
        const pal = documentColours(`\\definecolor{a}{rgb}{${a.join(',')}}\\definecolor{b}{rgb}{${b.join(',')}}`);
        const v = colourValue(`a!${p}!b`, pal)!;
        expect(near(v.values, a.map((x, i) => (p * x + (100 - p) * b[i]!) / 100), 1e-9)).toBe(true);
      }),
    );
  });
  it('random chains over every base colour stay within [0,1]', () => {
    const base = BASE_COLOURS.split(';').map((e) => e.split(':')[0]!);
    fc.assert(
      fc.property(fc.constantFrom(...base), fc.array(fc.tuple(fc.integer({ min: 0, max: 100 }), fc.constantFrom(...base)), { maxLength: 6 }), fc.boolean(), (first, steps, minus) => {
        const expr = `${minus ? '-' : ''}${first}${steps.map(([p, n]) => `!${p}!${n}`).join('')}`;
        const rgb = colourRgb(expr);
        expect(rgb, expr).not.toBeNull();
        for (const x of rgb!) expect(x >= -1e-12 && x <= 1 + 1e-12, expr).toBe(true);
      }),
    );
  });
});

describe('reading a preamble', () => {
  const pre = String.raw`\documentclass[11pt]{article}
\usepackage{tikz}
\definecolor{ink}{RGB}{30,60,110} % a comment with a brace {
\colorlet{soft}{ink!20}
% \definecolor{gone}{rgb}{1,0,0}
\definecolor{h}{hsb}{0.6,0.5,0.8}
\definecolorset{rgb/cmyk}{x}{y}{one,1,0,0/0,1,1,0;%
  two,0,.5,1/1,.5,0,0}
\providecolor{ink}{gray}{0.5}
\providecolor{dim}{gray}{0.5}
\colorlet{deep}[cmyk]{ink!50}
\definecolor{red}{rgb}{0.9,0.1,0.1}
\newcommand\mycolour[1]{\definecolor{#1}{rgb}{0,0,0}}
\definecolor{macro}{rgb}{\x,0,0}
\begin{document}
\definecolor{body}{rgb}{0,0,0}`;
  const p = documentColours(pre);
  const own = p.colours.filter((c) => c.source === 'preamble');
  it('the document’s own, in order, each once, with its span and its definition as written', () => {
    expect(own.map((c) => c.name)).toEqual(['ink', 'soft', 'h', 'xoney', 'xtwoy', 'dim', 'deep', 'red', 'macro']);
    for (const c of own) expect(pre.slice(c.span!.from, c.span!.to)).toMatch(new RegExp(`^\\\\${c.command}`));
    expect(own.find((c) => c.name === 'ink')).toMatchObject({ command: 'definecolor', definition: '{RGB}{30,60,110}', hex: '#1e3c6e' });
    expect(own.find((c) => c.name === 'soft')).toMatchObject({ command: 'colorlet', definition: 'ink!20' });
    expect(own.find((c) => c.name === 'xtwoy')).toMatchObject({ command: 'definecolorset', definition: '{rgb/cmyk}{0,.5,1/1,.5,0,0}', hex: '#0080ff' });
    expect(own.find((c) => c.name === 'deep')).toMatchObject({ definition: '[cmyk]{ink!50}', value: { model: 'cmyk' } });
    expect(own.find((c) => c.name === 'dim')!.value).toEqual({ model: 'gray', values: [0.5] });
    expect(own.find((c) => c.name === 'macro')).toMatchObject({ value: null, why: 'not 3 plain numbers' });
  });
  it('a base colour redefined is listed with the document’s own; then the base colours', () => {
    expect(p.colours.filter((c) => c.name === 'red')).toHaveLength(1);
    expect(p.colours.find((c) => c.name === 'red')!.source).toBe('preamble');
    expect(p.colours.slice(own.length).every((c) => c.source === 'base')).toBe(true);
    expect(p.colours.length).toBe(own.length + 18);
    expect(colourValue('red!50', p)!.values).toEqual([0.95, 0.55, 0.55]);
  });
  it('the picture’s colours after the preamble’s, with spans into the picture', () => {
    const text = '\\begin{tikzpicture}\n  \\colorlet{local}{ink!50!h}\n  \\definecolor{ink}{gray}{0.2}\n  \\fill[local] (0,0) circle (1);\n\\end{tikzpicture}';
    for (const pic of [text, parsePicture(text)]) {
      const q = documentColours(pre, pic);
      const local = q.colours.find((c) => c.name === 'local')!;
      expect(local.source).toBe('picture');
      expect(text.slice(local.span!.from, local.span!.to)).toBe('\\colorlet{local}{ink!50!h}');
      // ink stays where the preamble put it, with the picture's definition
      expect(q.colours[0]).toMatchObject({ name: 'ink', source: 'picture', value: { model: 'gray', values: [0.2] } });
    }
  });
  it('the name sets: package options, a package list, options passed, the class’s, beamer’s', () => {
    expect(documentColours('\\usepackage[dvipsnames]{xcolor}').sets).toEqual(['dvipsnames']);
    expect(documentColours('\\usepackage[svgnames]{tikz,xcolor}').sets).toEqual(['svgnames']);
    expect(documentColours('\\PassOptionsToPackage{x11names}{xcolor}\\usepackage{tikz}').sets).toEqual(['x11names']);
    expect(documentColours('\\documentclass[dvipsnames,11pt]{article}').sets).toEqual(['dvipsnames']);
    expect(documentColours('\\documentclass[xcolor={svgnames,table}]{beamer}').sets).toEqual(['svgnames']);
    expect(documentColours('\\documentclass[xcolor=dvipsnames]{beamer}').sets).toEqual(['dvipsnames']);
    expect(documentColours('\\usepackage{xcolor}% [dvipsnames]').sets).toEqual([]);
    const all = documentColours('\\usepackage[dvipsnames,svgnames,x11names]{xcolor}');
    const setNames = [DVIPS_NAMES, SVG_NAMES, X11_NAMES].flatMap((s) => s.split(';').map((e) => e.split(',')[0]!));
    expect(all.colours.length).toBe(new Set(setNames).size + 19);
    // the sets in the order loaded, svgnames' Blue over dvipsnames'
    expect(all.colours.find((c) => c.name === 'Blue')!.source).toBe('svgnames');
    expect(all.colours.findIndex((c) => c.source === 'dvipsnames')).toBeLessThan(all.colours.findIndex((c) => c.source === 'svgnames'));
  });
  it('a starred set only prepares its colours; \\definecolors defines them', () => {
    const q = documentColours('\\usepackage[svgnames*]{xcolor}\\definecolors{Tomato,sky=SkyBlue}');
    expect(q.sets).toEqual(['svgnames*']);
    expect(q.colours.filter((c) => c.source !== 'base').map((c) => [c.name, c.command])).toEqual([
      ['Tomato', 'definecolors'],
      ['sky', 'definecolors'],
    ]);
    expect(colourValue('Coral', q)).toBeNull();
  });
  it('a target model converts as colours are defined', () => {
    const q = documentColours('\\usepackage[cmyk]{xcolor}\\definecolor{a}{rgb}{0.2,0.4,0.6}\\selectcolormodel{natural}\\definecolor{b}{rgb}{0.2,0.4,0.6}');
    expect(q.target).toBeNull();
    expect(colourValue('a', q)!.model).toBe('cmyk');
    expect(colourValue('b', q)!.model).toBe('rgb');
    expect(colourValue('red', q)).toEqual({ model: 'cmyk', values: [0, 1, 1, 0] });
    expect(documentColours('\\usepackage[RGB]{xcolor}').target).toBe('rgb');
    expect(colourValue('x', documentColours('\\usepackage[RGB]{xcolor}\\definecolor{x}{rgb}{0.123,0.5,1}'))!.values).toEqual([31 / 255, 128 / 255, 1]);
  });
  it('a whole main file is read up to \\begin{document}', () => {
    expect(documentColours(pre).colours.some((c) => c.name === 'body')).toBe(false);
  });
  it('never throws on any text, and every span is its definition', () => {
    const piece = fc.constantFrom('\\definecolor', '\\colorlet', '\\definecolorset', '\\providecolor', '\\selectcolormodel', '\\definecolors', '\\usepackage', '{', '}', '[', ']', '{a}', '{rgb}', '{1,0,0}', '{red!30}', '%', '\n', ' ', '#1', '\\', 'x', '!', '{cmyk}{0,1,0,0}', '{b,0,0,1;c,1,0,0}', '{}', '[cmyk]');
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 40 }), (parts) => {
        const text = parts.join('');
        const q = documentColours(text, text);
        for (const c of q.colours) {
          if (!c.span) continue;
          expect(text.slice(c.span.from, c.span.to)).toMatch(/^\\(?:definecolor|colorlet|definecolorset|providecolor|definecolors)/);
          if (c.value) for (const x of c.value.values) expect(Number.isFinite(x)).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });
  it('quick on hostile text: arguments that never close, brackets that never end', () => {
    const t0 = performance.now();
    documentColours('\\usepackage[{'.repeat(20_000) + '\\definecolor{'.repeat(20_000) + '\\colorlet[x'.repeat(20_000));
    documentColours('{'.repeat(50_000) + '\\definecolor{a}{rgb}{1,0,0}'.repeat(5_000));
    expect(performance.now() - t0).toBeLessThan(3000);
  });
  it('at most MAX_OWN colours of the document’s own', () => {
    const many = Array.from({ length: MAX_OWN + 500 }, (_, i) => `\\definecolor{c${i}}{gray}{0.5}`).join('\n');
    expect(documentColours(many).colours.filter((c) => c.source === 'preamble')).toHaveLength(MAX_OWN);
  });
});

describe('a new colour', () => {
  const main = '\\documentclass{article}\n\\usepackage{tikz}\n\\definecolor{ink}{RGB}{30,60,110}\n\\begin{document}\nx\n\\end{document}\n';
  it('after the preamble’s last colour definition, else after xcolor or tikz', () => {
    const c = defineColourChange(main, 'sea', '#2e8b57')!;
    expect(c).toEqual({ from: main.indexOf('110}') + 4, to: main.indexOf('110}') + 4, insert: '\n\\definecolor{sea}{HTML}{2E8B57}' });
    const bare = '\\documentclass{article}\n\\usepackage{xcolor}\n\\usepackage{tikz}\n\\begin{document}\n';
    expect(defineColourChange(bare, 'sea', '2e8b57')!.from).toBe(bare.indexOf('{xcolor}') + 8);
    const t = '\\documentclass{article}\n\\usepackage{tikz}\n';
    expect(defineColourChange(t, 'sea', '2e8b57')!.from).toBe(t.length - 1);
  });
  it('refused for a name taken, a name that is not letters and digits, a colour that is not six hex digits', () => {
    for (const [name, hex] of [['ink', '#000000'], ['red', '#000000'], ['my colour', '#000000'], ['x!y', '#000000'], ['sea', '#12345'], ['sea', 'red']]) expect(defineColourChange(main, name!, hex!), `${name} ${hex}`).toBeNull();
    expect(defineColourChange('no main file', 'sea', '#000000')).toBeNull();
  });
});
