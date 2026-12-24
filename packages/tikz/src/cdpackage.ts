/**
 * The package a new diagram needs (docs/24 §5): a paper that loads neither `tikz-cd` nor
 * `\usetikzlibrary{cd}` gets `\usepackage{tikz-cd}` on Apply, in the picture's Undo step (and
 * `\usetikzlibrary{babel}` with babel, whose shorthands break a label's quotes otherwise); until
 * then the picture session loads it at `\begin{document}` (core `macros.ts` `packagesLine`).
 * Nothing but these names crosses a process boundary.
 */

import { readDiagram } from './cd.ts';

/** An arrow's keys that need a TikZ library: tikz-cd's squiggly line, and the whole names drawn with it. */
const ARROW_LIBRARIES: Readonly<Record<string, string>> = {
  squiggly: 'decorations.pathmorphing',
  rightsquigarrow: 'decorations.pathmorphing',
  leftsquigarrow: 'decorations.pathmorphing',
  leftrightsquigarrow: 'decorations.pathmorphing',
};

/** The TikZ libraries a diagram's arrows need (packages/tikz `librariesNeeded` adds them): `decorations.pathmorphing` for `squiggly`. */
export function diagramLibraries(text: string): string[] {
  if (!/\\(?:begin\s*\{tikzcd\}|tikzcd(?![A-Za-z@]))/.test(text)) return [];
  const d = readDiagram(text);
  const out = new Set<string>();
  for (const a of d?.arrows ?? []) for (const o of a.options?.list ?? []) if (!o.value && ARROW_LIBRARIES[o.key]) out.add(ARROW_LIBRARIES[o.key]!);
  return [...out];
}

/** The packages an Apply may add, or the session load: tikz-cd, and amssymb for a pullback's corner. */
export const PICTURE_PACKAGES: readonly string[] = ['tikz-cd', 'amssymb'];

/** amssymb's corners (`\lrcorner`, a pullback's mark). */
const CORNERS = /\\(?:ulcorner|urcorner|llcorner|lrcorner)(?![A-Za-z@])/;
/** Packages that give the corners themselves, some of which clash with amssymb. */
const CORNER_PACKAGES = ['amssymb', 'newtxmath', 'newpxmath', 'stix', 'stix2', 'mathabx', 'unicode-math', 'txfonts', 'pxfonts', 'kpfonts', 'mathdesign', 'fdsymbol', 'MnSymbol', 'boisik', 'mtpro2', 'lucidabr', 'arev', 'fourier'];

const DOCUMENT = /\\begin\s*\{document\}/;
const preambleOf = (text: string): string => {
  const end = text.search(DOCUMENT);
  return end >= 0 ? text.slice(0, end) : text;
};
const uncommented = (s: string): string => s.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');

/** Packages a preamble loads with `\usepackage`/`\RequirePackage` (comments skipped). */
function packagesOf(pre: string): Set<string> {
  const out = new Set<string>();
  const re = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) for (const p of m[1]!.split(',')) if (p.trim()) out.add(p.trim());
  return out;
}

/** Libraries a preamble loads with `\usetikzlibrary` (comments skipped). */
function librariesOf(pre: string): Set<string> {
  const out = new Set<string>();
  const re = /\\usetikzlibrary\s*\{([^}]*)\}/g;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) for (const l of m[1]!.split(',')) if (l.trim()) out.add(l.trim());
  return out;
}

/** A picture's text is a tikz-cd diagram: a `tikzcd` environment, or plain TeX's `\tikzcd`. */
export const isDiagramPicture = (text: string): boolean => /^\s*(?:\\begin\s*\{tikzcd\}|\\tikzcd(?![A-Za-z@]))/.test(text);

/** The main file's preamble loads tikz-cd (the package, or TikZ's `cd` library). */
export function loadsTikzcd(main: string): boolean {
  const pre = uncommented(preambleOf(main));
  return packagesOf(pre).has('tikz-cd') || librariesOf(pre).has('cd');
}

/** The main file loads babel (its shorthands: `"` in German, `;` `:` `!` `?` in French). */
export function loadsBabel(main: string): boolean {
  return packagesOf(uncommented(preambleOf(main))).has('babel');
}

/** The main file gives amssymb's corners: a package that has them, or a definition of its own. */
function hasCorners(main: string): boolean {
  const pre = uncommented(preambleOf(main));
  const have = packagesOf(pre);
  return CORNER_PACKAGES.some((p) => have.has(p)) || CORNERS.test(pre);
}

/** The packages of `PICTURE_PACKAGES` a diagram needs that the main file does not load (none for a picture that is no diagram). */
export function packagesNeeded(main: string, picture: string): string[] {
  if (!isDiagramPicture(picture)) return [];
  return [...(loadsTikzcd(main) ? [] : ['tikz-cd']), ...(CORNERS.test(picture) && !hasCorners(main) ? ['amssymb'] : [])];
}

/** The last match's end of a line pattern in `pre`, or -1. */
function lastLineEnd(pre: string, re: RegExp): number {
  let at = -1;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) at = m.index + m[0].length;
  return at;
}

/**
 * Where the packages of `packages` a main file lacks go (docs/24 §5): `\usepackage{tikz-cd}`, then
 * `\usepackage{amssymb}`, after the line loading tikz, else after the last `\usepackage`, else after
 * `\documentclass`; with tikz-cd added, babel loaded and TikZ's babel library not,
 * `\usetikzlibrary{babel}` after them. Only names of `PICTURE_PACKAGES`; null when none is missing
 * or the text is no main file.
 */
export function usepackageChangeFor(main: string, packages: readonly string[]): { from: number; insert: string; lines: string[] } | null {
  const cd = packages.includes('tikz-cd') && !loadsTikzcd(main);
  const ams = packages.includes('amssymb') && !hasCorners(main);
  if (!cd && !ams) return null;
  const pre = preambleOf(main);
  let at = lastLineEnd(pre, /^[ \t]*\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\btikz\b[^}]*\}.*$/gm);
  if (at < 0) at = lastLineEnd(pre, /^[ \t]*\\usepackage\b.*$/gm);
  if (at < 0) at = lastLineEnd(pre, /^[ \t]*\\documentclass\b.*$/gm);
  if (at < 0) return null;
  const babel = cd && loadsBabel(main) && !librariesOf(uncommented(pre)).has('babel');
  const lines = [...(cd ? ['\\usepackage{tikz-cd}'] : []), ...(ams ? ['\\usepackage{amssymb}'] : []), ...(babel ? ['\\usetikzlibrary{babel}'] : [])];
  return { from: at, insert: lines.map((l) => `\n${l}`).join(''), lines };
}
