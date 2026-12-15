/**
 * What the document loads, for the Insert menu (`\citep` with natbib), the symbol palette's
 * package notes and the insert commands' `package` offers: the main file's preamble, and what
 * its class and packages imply (amsart loads amsmath; mathtools loads amsmath; newtxmath gives
 * amssymb's symbols; hyperref gives \url).
 */

import { packagesLoaded } from '@texforge/editor';

const IMPLIES: Record<string, string[]> = {
  mathtools: ['amsmath'],
  amssymb: ['amsfonts'],
  amsthm: [],
  'unicode-math': ['amssymb', 'amsfonts'],
  newtxmath: ['amssymb', 'amsfonts'],
  newpxmath: ['amssymb', 'amsfonts'],
  stix: ['amssymb', 'amsfonts'],
  stix2: ['amssymb', 'amsfonts'],
  txfonts: ['amssymb', 'amsfonts'],
  pxfonts: ['amssymb', 'amsfonts'],
  mathabx: ['amssymb'],
  hyperref: ['url'],
  biblatex: [],
  graphics: [],
  tabularx: ['array'],
};

const CLASS_IMPLIES: Record<string, string[]> = {
  amsart: ['amsmath', 'amsfonts', 'amsthm'],
  amsbook: ['amsmath', 'amsfonts', 'amsthm'],
  amsproc: ['amsmath', 'amsfonts', 'amsthm'],
  beamer: ['amsmath', 'amssymb', 'amsfonts', 'hyperref', 'url', 'graphicx', 'xcolor'],
};

/** Packages a main file's text loads, with what they imply. */
export function documentPackages(text: string): string[] {
  const out = new Set(packagesLoaded(text));
  const cls = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/.exec(text.replace(/(^|[^\\])%.*$/gm, '$1'))?.[1]?.trim();
  if (cls) for (const p of CLASS_IMPLIES[cls] ?? []) out.add(p);
  // biblatex's natbib option gives natbib's commands
  if (/\\usepackage\s*\[[^\]]*\bnatbib\b[^\]]*\]\s*\{biblatex\}/.test(text)) out.add('natbib');
  for (const p of [...out]) for (const q of IMPLIES[p] ?? []) out.add(q);
  return [...out].sort();
}

/** Whether `pkg` counts as loaded (graphics serves for graphicx's \includegraphics, too). */
export function hasPackage(packages: readonly string[], pkg: string): boolean {
  if (packages.includes(pkg)) return true;
  if (pkg === 'graphicx') return packages.includes('graphics');
  return false;
}
