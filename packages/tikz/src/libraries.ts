/**
 * TikZ libraries a picture needs (docs/22 §2.3, §9.7): the ones the drawing tools and the style
 * panel write for (arrows.meta's tips, positioning's `right=of`, shapes.geometric's and shapes.misc's
 * shapes, the patterns library's patterns, the decorations' libraries for `decoration=` names,
 * decorate.ts `libraryFor`) and
 * calc's `($…$)`. Apply adds `\usetikzlibrary{…}` to the preamble for those it lacks, as Insert
 * adds `\usepackage`; until then the picture session loads them at the picture, so the working copy
 * typesets. Only names from `TIKZ_LIBRARIES` ever cross a process boundary.
 *
 * The layers' preamble lines (layers.ts `declareLayer`) go into the preamble on Apply too:
 * `preambleLinesChange`, and `preambleChanges` for both at once in one main file.
 */
import { diagramLibraries, usepackageChangeFor } from './cdpackage.ts';
import { decorationName, libraryFor } from './decorate.ts';
import { layersOf, preambleLine } from './layers.ts';
import { pgfplotsLinesChange, pgfplotsPreambleLine } from './pgfplots-preamble.ts';
import type { Options, Picture } from './parse.ts';
import { children, parsePicture } from './parse.ts';
import type { Node } from './parse.ts';

/** The libraries the editor may add or load: nothing else is accepted by main or the session. */
export const TIKZ_LIBRARIES: readonly string[] = ['arrows.meta', 'positioning', 'shapes.geometric', 'shapes.misc', 'patterns', 'calc', 'decorations.pathmorphing', 'decorations.pathreplacing'];

/** arrows.meta's tips (capitalised; TikZ's own are `>`, `to`, `latex`, `stealth`, `|`, brackets). */
const META_TIPS = /\b(?:Stealth|Latex|To|Triangle|Circle|Bar|Kite|Square|Rectangle|Diamond|Ellipse|Hooks|Straight Barb|Arc Barb|Tee Barb|Implies|Rays|Turned Square|Classical TikZ Rightarrow|Computer Modern Rightarrow|Butt Cap|Round Cap|Triangle Cap|Fast Triangle|Fast Round|Parenthesis)\b/;
/** shapes.geometric's node shapes. */
export const GEOMETRIC_SHAPES: readonly string[] = ['diamond', 'ellipse', 'regular polygon', 'star', 'trapezium', 'semicircle', 'isosceles triangle', 'kite', 'dart', 'circular sector', 'cylinder'];
/** shapes.misc's node shapes. */
export const MISC_SHAPES: readonly string[] = ['rounded rectangle', 'chamfered rectangle'];
const PLACED = /^(?:above|below|left|right)(?: (?:left|right))?$/;

/** Every node of the tree; `inNode` for the parts of a `node` (its option lists). */
function walk(n: Node, visit: (n: Node, inNode: boolean) => void, inNode = false): void {
  visit(n, inNode);
  const sub = inNode || n.kind === 'nodespec';
  for (const c of children(n)) walk(c, visit, sub);
}

/** The libraries of `TIKZ_LIBRARIES` a picture's text uses, in that list's order. */
export function librariesNeeded(text: string | Picture): string[] {
  const pic = typeof text === 'string' ? parsePicture(text) : text;
  const s = pic.text;
  const found = new Set<string>();
  const option = (o: Options['list'][number], inNode: boolean): void => {
    const key = o.key;
    const value = o.value ? s.slice(o.value.from, o.value.to) : null;
    if (value === null) {
      // a bare key: arrow tips (`-Stealth`), a shape key of a node (`diamond`)
      if (key.includes('-') && META_TIPS.test(key)) found.add('arrows.meta');
      if (inNode && GEOMETRIC_SHAPES.includes(key)) found.add('shapes.geometric');
      if (inNode && MISC_SHAPES.includes(key)) found.add('shapes.misc');
      return;
    }
    if (key === 'pattern') found.add('patterns');
    if (key === 'decoration') {
      // the decoration's library (decorations.markings is read only: not in the list, so never added)
      const name = decorationName(value);
      const lib = name ? libraryFor(name) : null;
      if (lib) found.add(lib);
    }
    if ((key === 'arrows' || key === '>' || key === '<') && META_TIPS.test(value)) found.add('arrows.meta');
    if (key === 'shape' && GEOMETRIC_SHAPES.includes(value.trim())) found.add('shapes.geometric');
    if (key === 'shape' && MISC_SHAPES.includes(value.trim())) found.add('shapes.misc');
    if (PLACED.test(key) && /(?:^|\s)of\s/.test(value)) found.add('positioning');
  };
  walk(pic, (n, inNode) => {
    if (n.kind === 'options') for (const o of n.list) option(o, inNode);
    else if (n.kind === 'coord' && n.form === 'calc') found.add('calc');
  });
  // a tikz-cd diagram's arrows (`squiggly`)
  for (const l of diagramLibraries(s)) found.add(l);
  return TIKZ_LIBRARIES.filter((l) => found.has(l));
}

const preambleOf = (text: string): string => {
  const end = text.search(/\\begin\s*\{document\}/);
  return end >= 0 ? text.slice(0, end) : text;
};
const uncommented = (s: string): string => s.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');

/** The libraries a main file's preamble loads with `\usetikzlibrary` (comments skipped). */
export function preambleLibraries(text: string): Set<string> {
  const pre = uncommented(preambleOf(text));
  const out = new Set<string>();
  const re = /\\usetikzlibrary\s*\{([^}]*)\}/g;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) for (const l of m[1]!.split(',')) if (l.trim()) out.add(l.trim());
  // `shapes` loads every shapes library
  if (out.has('shapes')) for (const l of ['shapes.geometric', 'shapes.misc']) out.add(l);
  return out;
}

/**
 * Where `\usetikzlibrary{…}` goes in a main file for `libs` it does not load yet: after its last
 * `\usetikzlibrary` line, else after the line loading tikz, else after the last `\usepackage`,
 * else after `\documentclass`. Null when nothing is missing or the text is no main file.
 */
export function usetikzlibraryChange(text: string, libs: readonly string[]): { from: number; insert: string; added: string[] } | null {
  const have = preambleLibraries(text);
  const added = [...new Set(libs)].filter((l) => !have.has(l));
  if (added.length === 0) return null;
  const pre = preambleOf(text);
  const lastLine = (re: RegExp): number => {
    let at = -1;
    for (let m = re.exec(pre); m !== null; m = re.exec(pre)) at = m.index + m[0].length;
    return at;
  };
  let at = lastLine(/^[ \t]*\\usetikzlibrary\b.*$/gm);
  if (at < 0) at = lastLine(/^[ \t]*\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\btikz\b[^}]*\}.*$/gm);
  if (at < 0) at = lastLine(/^[ \t]*\\usepackage\b.*$/gm);
  if (at < 0) at = lastLine(/^[ \t]*\\documentclass\b.*$/gm);
  if (at < 0) return null;
  return { from: at, insert: `\n\\usetikzlibrary{${added.join(',')}}`, added };
}

/** The last match's end of a line pattern in `pre`, or -1. */
function lastLineEnd(pre: string, re: RegExp): number {
  let at = -1;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) at = m.index + m[0].length;
  return at;
}

/**
 * Where the layers' preamble lines go in a main file (layers.ts `declareLayer`'s, each checked by
 * `preambleLine`; others are left out): those its preamble does not have yet (a layer it declares,
 * by `\pgfdeclarelayer` or the backgrounds library, or the order its last `\pgfsetlayers` already
 * sets, comments skipped), after its last `\pgfsetlayers`/`\pgfdeclarelayer` line (so a new
 * `\pgfsetlayers` comes after any there: TeX uses the last), else its last `\usetikzlibrary` line,
 * the line loading tikz, the last `\usepackage`, `\documentclass`. Null when nothing is missing
 * or the text is no main file.
 */
export function preambleLinesChange(text: string, lines: readonly string[]): { from: number; insert: string; added: string[] } | null {
  const pre = preambleOf(text);
  const layers = layersOf(uncommented(pre));
  const added: string[] = [];
  for (const raw of lines) {
    const line = preambleLine(raw);
    if (line === null || added.includes(line)) continue;
    const names = line.slice(line.indexOf('{') + 1, -1);
    if (line.startsWith('\\pgfdeclarelayer') ? layers.declared.includes(names) : layers.order.join(',') === names) continue;
    added.push(line);
  }
  if (added.length === 0) return null;
  let at = lastLineEnd(pre, /^[ \t]*\\(?:pgfsetlayers|pgfdeclarelayer)\b.*$/gm);
  if (at < 0) at = lastLineEnd(pre, /^[ \t]*\\usetikzlibrary\b.*$/gm);
  if (at < 0) at = lastLineEnd(pre, /^[ \t]*\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\btikz\b[^}]*\}.*$/gm);
  if (at < 0) at = lastLineEnd(pre, /^[ \t]*\\usepackage\b.*$/gm);
  if (at < 0) at = lastLineEnd(pre, /^[ \t]*\\documentclass\b.*$/gm);
  if (at < 0) return null;
  return { from: at, insert: `\n${added.join('\n')}`, added };
}

/**
 * The packages (cdpackage.ts: `\usepackage{tikz-cd}` for a new diagram), the pgfplots lines
 * (`pgfplotsLinesChange`), the TikZ libraries and the layers' lines a main file's preamble lacks, as
 * insertions into it that do not overlap (`usepackageChangeFor`, `usetikzlibraryChange`,
 * `preambleLinesChange`; where several go at one place, one insertion: the packages first, then
 * pgfplots, the libraries, the layers), in the text's order: one change for one Undo step.
 * `packages` lists the package lines added.
 */
export function preambleChanges(
  text: string,
  libraries: readonly string[],
  lines: readonly string[],
  packages: readonly string[] = [],
): { changes: Array<{ from: number; to: number; insert: string }>; libraries: string[]; lines: string[]; packages: string[] } {
  const pkg = packages.length > 0 ? usepackageChangeFor(text, packages) : null;
  const plots = lines.filter((l) => pgfplotsPreambleLine(l) !== null);
  const layers = lines.filter((l) => pgfplotsPreambleLine(l) === null);
  const pg = plots.length > 0 ? pgfplotsLinesChange(text, plots) : null;
  const lib = libraries.length > 0 ? usetikzlibraryChange(text, libraries) : null;
  const pre = layers.length > 0 ? preambleLinesChange(text, layers) : null;
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (const c of [pkg, pg, lib, pre]) {
    if (!c) continue;
    const same = changes.find((x) => x.from === c.from);
    if (same) same.insert += c.insert;
    else changes.push({ from: c.from, to: c.from, insert: c.insert });
  }
  changes.sort((a, b) => a.from - b.from);
  return { changes, libraries: lib?.added ?? [], lines: [...(pg?.added ?? []), ...(pre?.added ?? [])], packages: pkg?.lines ?? [] };
}
