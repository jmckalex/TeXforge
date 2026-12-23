/**
 * The colours a table window offers (docs/25 stage 5): those the table already uses (packages/tables
 * `tableColours`), then the paper's (packages/tikz `documentColours`: its own `\definecolor`s and
 * `\colorlet`s, the name sets xcolor loads, then xcolor's base colours). One list,
 * `#tt-colours`, for every colour field of the window (each fills it when focused).
 */

import { tableColours, type Grid } from '@texforge/tables';
import { documentColours } from '@texforge/tikz';

import { h } from '../picture/dom.ts';

/** The most names the list holds (a paper loading svgnames has 150 of them). */
const MAX = 400;

/** A colour as xcolor reads it: a name, a mix (`gray!20`, `red!50!blue`), or a model and values (`[HTML]{D9E7F5}`). */
export const COLOUR = /^(?:[A-Za-z][A-Za-z0-9]*(?:![0-9]{1,3}(?:![A-Za-z][A-Za-z0-9]*)?)*|\[(?:rgb|RGB|HTML|gray|cmyk)\]\{[0-9A-Fa-f., ]{1,40}\})$/;

/** The names, the table's first. */
export function colourNames(preamble: string, g: Grid | null): string[] {
  let doc: string[] = [];
  try {
    doc = documentColours(preamble).colours.map((c) => c.name);
  } catch {
    doc = [];
  }
  let used: string[] = [];
  try {
    used = g ? tableColours(g) : [];
  } catch {
    used = [];
  }
  return [...new Set([...used, ...doc])].slice(0, MAX);
}

/** The window's one colour list, made once. */
export function colourList(): HTMLDataListElement {
  let list = document.getElementById('tt-colours') as HTMLDataListElement | null;
  if (!list) {
    list = h('datalist', { id: 'tt-colours' });
    document.body.append(list);
  }
  return list;
}

/** The list filled for the paper and the table as they are now. */
export function fillColours(preamble: string, g: Grid | null): void {
  colourList().replaceChildren(...colourNames(preamble, g).map((c) => h('option', { value: c })));
}

/**
 * A colour as the edits take it: `[HTML]{D9E7F5}` as a model and values, anything else as an
 * expression; null when xcolor would not read it.
 */
export function colourOf(text: string): string | { model: string; spec: string } | null {
  const t = text.trim();
  if (!COLOUR.test(t)) return null;
  const m = /^\[([A-Za-z]+)\]\{(.*)\}$/.exec(t);
  return m ? { model: m[1]!, spec: m[2]! } : t;
}

/** A colour as written, for a field. */
export function colourText(c: string | { model: string; spec: string } | null | undefined): string {
  if (!c) return '';
  return typeof c === 'string' ? c : `[${c.model}]{${c.spec}}`;
}
