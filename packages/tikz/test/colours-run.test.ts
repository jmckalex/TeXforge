// The document's colours against TeX itself (pdfLaTeX with xcolor, through TeXforge's own pdfTeX and
// the built-in tree): made-up papers define colours in every model, mix them, and load the name sets;
// for each colour the paper writes to its log xcolor's own value (\extractcolorspec: its model and
// numbers) and xcolor's conversion to rgb (\convertcolorspec), which documentColours and colourValue
// must give; and a picture fills a swatch with each colour, whose fill operator in the PDF (rg, k, g)
// must be the colour's own model and numbers (`fill=`: a bare `-cyan` would be arrow tips).
import { describe, expect, it } from 'vitest';
import { BASE_COLOURS, DVIPS_NAMES, SVG_NAMES, X11_NAMES } from '../src/colour-names.ts';
import { colourValue, convertColour, documentColours } from '../src/colours.ts';
import type { ColourValue, Palette } from '../src/colours.ts';
import { available, pageContents, typesetPicture } from './typeset.ts';

const TOLERANCE = 1e-4;
const names = (set: string): string[] => set.split(';').map((e) => e.split(/[,:]/)[0]!);

const MACROS = String.raw`\makeatletter
\newcommand\tfswatch[1]{\extractcolorspec{#1}\tf@spec\expandafter\convertcolorspec\tf@spec{rgb}\tf@rgb
  \typeout{SWN #1 \tf@spec}\typeout{SWR #1 {\tf@rgb}}}
\makeatother
\pagestyle{empty}`;

/** A paper: its preamble, then a swatch line in the log for each of `swatched`, then a picture filling one swatch for each of `filled`. */
function paper(preamble: string, swatched: readonly string[], filled: readonly string[] = []): string {
  const fills = filled.map((c, i) => `  \\fill[fill=${c}] (${(i % 20) * 0.6},${-Math.floor(i / 20) * 0.6}) rectangle +(0.5,0.5);`).join('\n');
  return `${preamble}\n${MACROS}\n\\begin{document}\n${swatched.map((s) => `\\tfswatch{${s}}`).join('\n')}\n${filled.length ? `\\begin{tikzpicture}\n${fills}\n\\end{tikzpicture}\n` : 'x\n'}\\end{document}\n`;
}

interface Logged {
  model: string;
  spec: number[];
  rgb: number[];
}

/** The swatch lines of a log (TeX breaks a log line after 79 characters: joined first). */
function swatches(log: string): Map<string, Logged> {
  const text = log.replace(/^(.{79})\n/gm, '$1');
  const out = new Map<string, Logged>();
  for (const m of text.matchAll(/^SWN (\S+) \{(\w+)\}\{([^}]*)\}$/gm)) out.set(m[1]!, { model: m[2]!, spec: m[3]!.split(',').map(Number), rgb: [] });
  for (const m of text.matchAll(/^SWR (\S+) \{([^}]*)\}$/gm)) {
    const e = out.get(m[1]!);
    if (e) e.rgb = m[2]!.split(',').map(Number);
  }
  return out;
}

/** The fill colour of each fill in a page's content stream, in order (q and Q save and restore it). */
function fills(content: string): Array<{ op: string; nums: number[] }> {
  const out: Array<{ op: string; nums: number[] }> = [];
  const stack: Array<{ op: string; nums: number[] } | null> = [];
  let fill: { op: string; nums: number[] } | null = null;
  let nums: number[] = [];
  for (const t of content.split(/\s+/)) {
    if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(t)) {
      nums.push(Number(t));
      continue;
    }
    if (t === 'rg') fill = { op: 'rg', nums: nums.slice(-3) };
    else if (t === 'k') fill = { op: 'k', nums: nums.slice(-4) };
    else if (t === 'g') fill = { op: 'g', nums: nums.slice(-1) };
    else if (t === 'q') stack.push(fill);
    else if (t === 'Q') fill = stack.pop() ?? null;
    else if (['f', 'f*', 'F', 'B', 'B*', 'b', 'b*'].includes(t) && fill) out.push(fill);
    nums = [];
  }
  return out;
}

/** The operator and numbers pgf writes for a colour (pgfsys-common-pdf.def: cmy as cmyk with no black). */
function operator(v: ColourValue): { op: string; nums: number[] } {
  if (v.model === 'rgb') return { op: 'rg', nums: v.values };
  if (v.model === 'cmyk') return { op: 'k', nums: v.values };
  if (v.model === 'gray') return { op: 'g', nums: v.values };
  if (v.model === 'cmy') return { op: 'k', nums: [...v.values, 0] };
  throw new Error(`pgf draws no ${v.model} colour`);
}

const close = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= TOLERANCE);

/** Every swatched colour as TeX logged it: model and numbers, and rgb; returns the largest difference (and the colour's name in `worstOf`). */
let worstOf = '';
function checkLog(palette: Palette, logged: Map<string, Logged>, swatched: readonly string[]): number {
  let worst = 0;
  for (const s of swatched) {
    const t = logged.get(s);
    expect(t, `${s} in the log`).toBeDefined();
    const v = colourValue(s, palette);
    expect(v, `${s} has a value`).not.toBeNull();
    expect(v!.model, `${s}'s model`).toBe(t!.model);
    expect(close(v!.values, t!.spec), `${s}: ${v!.values.join(',')} as TeX's ${t!.spec.join(',')}`).toBe(true);
    const rgb = convertColour(v!, 'rgb').values;
    expect(close(rgb, t!.rgb), `${s} in rgb: ${rgb.join(',')} as TeX's ${t!.rgb.join(',')}`).toBe(true);
    for (const [a, b] of [...v!.values.map((x, i) => [x, t!.spec[i]!]), ...rgb.map((x, i) => [x, t!.rgb[i]!])])
      if (Math.abs(a! - b!) > worst) {
        worst = Math.abs(a! - b!);
        worstOf = s;
      }
  }
  return worst;
}

const OWN = String.raw`\definecolor{cR}{rgb}{0.2,0.4,0.6}
\definecolor{cRGB}{RGB}{30,60,110}
\definecolor{cHTML}{HTML}{1e3C6E}
\definecolor{cK}{cmyk}{0.1,0.5,0.3,0.2}
\definecolor{cCMY}{cmy}{0.2,0.5,0.7}
\definecolor{cG}{gray}{0.35}
\definecolor{cGr}{Gray}{7}
\definecolor{cH}{hsb}{0.6,0.5,0.8}
\definecolor{cHSB}{HSB}{120,200,180}
\definecolor{cHd}{Hsb}{200,0.4,0.9}
\definecolor{cT}{tHsb}{100,0.5,0.7}
\definecolor{cW}{wave}{500}
\definecolor{cL}{rgb/cmyk}{0.1,0.2,0.3/0.5,0.4,0.3,0.2}
\definecolor{cE}{rgb:cmyk}{0.2,0.3,0.4,0.1}
\definecolor{cS}{rgb}{.1 .7 .3}
\definecolorset{rgb/cmyk}{x}{y}{one,1,0,0/0,1,1,0;%
  two,0,.5,1/1,.5,0,0}
\providecolor{cR}{rgb}{1,1,1}% no effect: cR is defined
\providecolor{cP}{gray}{0.6}
\colorlet{mA}{blue!30!white}
\colorlet{mB}{cRGB!20}
\colorlet{mC}{-cRGB}
\colorlet{mD}{red!50!green!20!blue}
\colorlet{mE}{black!40!red}
\colorlet{mF}{red!0!cK}
\colorlet{mG}{cK!100!red}
\colorlet{mH}{cK!40!cR}
\colorlet{mI}{cH!40!cR}
\colorlet{mJ}{cH!30}
\colorlet{mK}{-cK}
\colorlet{mL}{-cH}
\colorlet{mM}{Maroon!60!SkyBlue}
\colorlet{mN}{rgb:red,4;green,2;yellow,1}
\colorlet{mO}{cG!50!cK}
\colorlet{mP}[cmyk]{cR!50}
\colorlet{mQ}{cCMY!25!cH}
\colorlet{mR}{gray!50!cH}
\colorlet{mS}{cH!50!gray}
\colorlet{mT}{cK!30!cG}
\colorlet{mU}{-cG}
\colorlet{mV}{cE!33.3!OliveGreen}
\colorlet{mW}{cmyk,2:cR,1;cK,-1;white,3}
\colorlet{mX}{-cCMY!50!cRGB}
\colorlet{mY}[RGB]{cR!37}
\colorlet{mZ}{cHSB}`;
const OWN_NAMES = [...OWN.matchAll(/\\(?:definecolor|providecolor|colorlet)(?:\[[^\]]*\])?\{(\w+)\}/g)].map((m) => m[1]!).filter((n, i, a) => a.indexOf(n) === i).concat(['xoney', 'xtwoy']);
const EXPRESSIONS = ['cK!40!cR', 'Maroon!60!SkyBlue', 'cyan!30', '-cyan', 'olive!50!magenta', 'brown!20!cK', 'cG!10', 'gray!50', '--cR!70!cK', 'cR!20!cG!50!cK', 'mH!50!mM', 'Melon!25!cCMY', 'lightgray!50!cK'];

describe.runIf(available())('the document colours against xcolor (pdfLaTeX)', () => {
  it('every model, mixes, complements, dvipsnames: in the log, and filled in the PDF', { timeout: 600_000 }, async () => {
    const preamble = `\\documentclass{article}\n\\usepackage[dvipsnames]{xcolor}\n\\usepackage{tikz}\n${OWN}`;
    const swatched = [...names(BASE_COLOURS), ...names(DVIPS_NAMES), ...OWN_NAMES, ...EXPRESSIONS];
    const palette = documentColours(preamble);
    // pgf draws in rgb, cmy, cmyk and gray (pgfsys-common-pdf.def): an hsb colour is "Unsupported color model"
    const filled = swatched.filter((s) => colourValue(s, palette)?.model !== 'hsb');
    const text = paper(preamble, swatched, filled);
    const run = await typesetPicture(text, { from: 0, to: 0 }, { plain: true, toEnd: true, uncompressed: true });
    expect(run.errors).toEqual([]);
    const worst = checkLog(palette, swatches(run.log), swatched);
    const got = fills(pageContents(run.pdf!)[0]!);
    expect(got.length).toBe(filled.length);
    filled.forEach((s, i) => {
      const want = operator(colourValue(s, palette)!);
      expect(got[i]!.op, `${s}'s operator`).toBe(want.op);
      expect(close(got[i]!.nums, want.nums), `${s}: ${got[i]!.nums.join(' ')} ${got[i]!.op} for ${want.nums.join(' ')}`).toBe(true);
    });
    expect(worst).toBeLessThan(TOLERANCE);
    console.log(`colours: ${swatched.length} in the log (largest difference ${worst.toExponential(2)}, ${worstOf}), ${filled.length} filled`);
  });

  it('an hsb colour is one TikZ cannot draw with, as cannotDraw says', { timeout: 600_000 }, async () => {
    const preamble = '\\documentclass{article}\n\\usepackage{tikz}\n\\definecolor{h}{hsb}{0.6,0.5,0.8}\n\\colorlet{r}[rgb]{h}';
    const palette = documentColours(preamble);
    expect(palette.colours.find((c) => c.name === 'h')!.cannotDraw).toMatch(/hsb/);
    expect(palette.colours.find((c) => c.name === 'r')!.cannotDraw).toBeUndefined();
    const bad = await typesetPicture(paper(preamble, [], ['h']), { from: 0, to: 0 }, { plain: true, toEnd: true });
    expect(bad.errors.join('\n')).toMatch(/Unsupported color model `hsb'/);
    const good = await typesetPicture(paper(preamble, [], ['r']), { from: 0, to: 0 }, { plain: true, toEnd: true });
    expect(good.errors).toEqual([]);
  });

  it('svgnames and x11names, and their mixes', { timeout: 600_000 }, async () => {
    const preamble = `\\documentclass[svgnames]{article}\n\\PassOptionsToPackage{x11names}{xcolor}\n\\usepackage{tikz}`;
    const swatched = [...names(SVG_NAMES), ...names(X11_NAMES), 'DarkOrchid!25', 'Tomato!40!SteelBlue4', '-Gold3'];
    const palette = documentColours(preamble);
    expect(palette.sets).toEqual(['svgnames', 'x11names']);
    const run = await typesetPicture(paper(preamble, swatched, ['Tomato!40!SteelBlue4', 'DarkOrchid']), { from: 0, to: 0 }, { plain: true, toEnd: true, uncompressed: true });
    expect(run.errors).toEqual([]);
    expect(checkLog(palette, swatches(run.log), swatched)).toBeLessThan(TOLERANCE);
  });

  it('both dvipsnames and svgnames: the later set wins a name both have; starred sets only prepare, \\definecolors defines', { timeout: 600_000 }, async () => {
    const preamble = `\\documentclass{article}\n\\usepackage[dvipsnames,svgnames,x11names*]{xcolor}\n\\usepackage{tikz}\n\\definecolors{Firebrick3,deep=DeepPink4}`;
    const both = names(DVIPS_NAMES).filter((n) => names(SVG_NAMES).includes(n));
    expect(both.length).toBeGreaterThan(5);
    const palette = documentColours(preamble);
    expect(palette.sets).toEqual(['dvipsnames', 'svgnames', 'x11names*']);
    const swatched = [...both, 'Firebrick3', 'deep'];
    const run = await typesetPicture(paper(preamble, swatched), { from: 0, to: 0 }, { plain: true, toEnd: true, uncompressed: true });
    expect(run.errors).toEqual([]);
    expect(checkLog(palette, swatches(run.log), swatched)).toBeLessThan(TOLERANCE);
    expect(colourValue('Bisque1', palette)).toBeNull();
  });

  it('a target model: every colour converted as it is defined (cmyk, then natural again, then RGB)', { timeout: 600_000 }, async () => {
    const preamble = String.raw`\documentclass{article}
\usepackage[cmyk]{xcolor}
\usepackage{tikz}
\definecolor{tR}{rgb}{0.2,0.4,0.6}
\definecolor{tH}{hsb}{0.6,0.5,0.8}
\definecolor{tL}{rgb/cmyk/gray}{0.1,0.2,0.3/0.5,0.4,0.3,0.2/0.4}
\colorlet{tM}{tR!40!tH}
\colorlet{tN}{-tR}
\selectcolormodel{natural}
\definecolor{tS}{rgb}{0.3,0.2,0.1}
\colorlet{tO}{tS!50!tR}
\selectcolormodel{RGB}
\definecolor{tP}{rgb}{0.123,0.456,0.789}
\colorlet{tQ}{tP!33!tS}
\selectcolormodel{gray}
\definecolor{tG}{rgb}{0.2,0.4,0.6}`;
    const palette = documentColours(preamble);
    expect(palette.target).toBe('gray');
    const swatched = ['red', 'cyan', 'black', 'brown', 'tR', 'tH', 'tL', 'tM', 'tN', 'tS', 'tO', 'tP', 'tQ', 'tG', 'tR!50', 'tS!50!tR'];
    const run = await typesetPicture(paper(preamble, swatched), { from: 0, to: 0 }, { plain: true, toEnd: true, uncompressed: true });
    expect(run.errors).toEqual([]);
    expect(checkLog(palette, swatches(run.log), swatched)).toBeLessThan(TOLERANCE);
  });
});
