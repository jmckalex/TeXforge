/**
 * pgfplots in a paper's preamble (docs/26 §6, stage P4): what a picture with an axis needs that the
 * preamble does not load, as the lines Apply adds (`\usepackage{pgfplots}` with
 * `\pgfplotsset{compat=1.18}`, `\usepgfplotslibrary{…}`), and as the line the picture session puts
 * before the paper so that the working copy typesets before Apply.
 *
 * The compat level is written only with the `\usepackage{pgfplots}` this adds: a paper that loads
 * pgfplots keeps its own level (another level changes the layout of every axis in it).
 */

/** The compat level written with a new `\usepackage{pgfplots}`: the built-in tree's pgfplots. */
export const PGFPLOTS_COMPAT = '1.18';

/** pgfplots libraries a line may load (each name plain; anything else is not added). */
export const PGFPLOTS_LIBRARIES: readonly string[] = ['groupplots', 'statistics', 'fillbetween', 'colorbrewer', 'dateplot', 'polar', 'ternary', 'smithchart', 'units'];

const USE = '\\usepackage{pgfplots}';
const COMPAT = `\\pgfplotsset{compat=${PGFPLOTS_COMPAT}}`;

const preambleOf = (text: string): string => {
  const end = text.search(/\\begin\s*\{document\}/);
  return end >= 0 ? text.slice(0, end) : text;
};
const uncommented = (s: string): string => s.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');

/**
 * A pgfplots preamble line in its one form, or null: exactly `\usepackage{pgfplots}`,
 * `\pgfplotsset{compat=1.18}`, or `\usepgfplotslibrary{NAME}` with NAME one of
 * `PGFPLOTS_LIBRARIES` (checked again by main: app shared/picture-api.ts, which must agree).
 */
export function pgfplotsPreambleLine(line: string): string | null {
  if (line === USE || line === COMPAT) return line;
  const m = /^\\usepgfplotslibrary\{([a-z]+)\}$/.exec(line);
  return m && PGFPLOTS_LIBRARIES.includes(m[1]!) ? line : null;
}

/** The preamble loads pgfplots (`\usepackage` or `\RequirePackage` naming it; comments skipped). */
export function loadsPgfplots(text: string): boolean {
  return /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\bpgfplots\b[^}]*\}/.test(uncommented(preambleOf(text)));
}

/** The pgfplots libraries a preamble loads (`\usepgfplotslibrary`, `\usetikzlibrary{pgfplots.X}`). */
export function pgfplotsLibrariesLoaded(text: string): Set<string> {
  const pre = uncommented(preambleOf(text));
  const out = new Set<string>();
  for (const m of pre.matchAll(/\\usepgfplotslibrary\s*\{([^}]*)\}/g)) for (const l of m[1]!.split(',')) if (l.trim()) out.add(l.trim());
  for (const m of pre.matchAll(/\\usetikzlibrary\s*\{([^}]*)\}/g)) for (const l of m[1]!.split(',')) if (l.trim().startsWith('pgfplots.')) out.add(l.trim().slice(9));
  return out;
}

/** What a picture's text needs of pgfplots: whether it has an axis, and the libraries its axes use. */
export function pgfplotsNeeded(body: string): { axis: boolean; libraries: string[] } {
  const s = uncommented(body);
  const axis = /\\begin\s*\{(?:axis|semilogxaxis|semilogyaxis|loglogaxis|groupplot|polaraxis|ternaryaxis|smithchart)\}/.test(s);
  if (!axis) return { axis: false, libraries: [] };
  const found = new Set<string>();
  if (/\\begin\s*\{groupplot\}/.test(s)) found.add('groupplots');
  if (/\\begin\s*\{polaraxis\}/.test(s)) found.add('polar');
  if (/\\begin\s*\{ternaryaxis\}/.test(s)) found.add('ternary');
  if (/\\begin\s*\{smithchart\}/.test(s)) found.add('smithchart');
  if (/fill between/.test(s)) found.add('fillbetween');
  if (/[[,\s]hist\s*[=,\]]|boxplot/.test(s)) found.add('statistics');
  if (/date coordinates in/.test(s)) found.add('dateplot');
  return { axis, libraries: PGFPLOTS_LIBRARIES.filter((l) => found.has(l)) };
}

/**
 * The preamble lines Apply adds for a picture's axes (`preamble`: the paper's preamble, or its whole
 * main file): `\usepackage{pgfplots}` and `\pgfplotsset{compat=1.18}` when it does not load
 * pgfplots, and `\usepgfplotslibrary{…}` for each library the axes use that it does not load.
 */
export function pgfplotsLines(preamble: string, body: string): string[] {
  const need = pgfplotsNeeded(body);
  if (!need.axis) return [];
  const out: string[] = [];
  if (!loadsPgfplots(preamble)) {
    out.push(USE);
    if (!/\\pgfplotsset\s*\{[^}]*\bcompat\s*=/.test(uncommented(preambleOf(preamble)))) out.push(COMPAT);
  }
  const have = pgfplotsLibrariesLoaded(preamble);
  for (const l of need.libraries) if (!have.has(l)) out.push(`\\usepgfplotslibrary{${l}}`);
  return out;
}

/**
 * What the picture session puts before the main file for a picture's axes (core picture/session.ts
 * `#copyText`, beside `layersLine`): `pgfplotsLines`' lines run at the start of `\begin{document}`
 * (`begindocument/before`, where packages may still be loaded), pgfplots only when nothing has
 * loaded it by then. '' when nothing is missing.
 */
export function pgfplotsJobLine(paper: string, body: string): string {
  const lines = pgfplotsLines(paper, body);
  if (lines.length === 0) return '';
  const load = lines.includes(USE) ? `\\ifdefined\\pgfplotsset\\else${USE}${lines.includes(COMPAT) ? COMPAT : ''}\\fi` : '';
  const libs = lines.filter((l) => l.startsWith('\\usepgfplotslibrary')).join('');
  return `\\ifdefined\\AddToHook\\AddToHook{begindocument/before}{${load}${libs ? `\\ifdefined\\pgfplotsset${libs}\\fi` : ''}}\\fi`;
}

/**
 * Where a main file's preamble takes the pgfplots lines it lacks (each again checked against it:
 * pgfplots loaded by then, its compat set, a library loaded): after its last `\usepackage` line,
 * else after `\documentclass`. Null when nothing is missing or the text is no main file.
 */
export function pgfplotsLinesChange(text: string, lines: readonly string[]): { from: number; insert: string; added: string[] } | null {
  const loaded = loadsPgfplots(text);
  const have = pgfplotsLibrariesLoaded(text);
  const pre = preambleOf(text);
  const compat = /\\pgfplotsset\s*\{[^}]*\bcompat\s*=/.test(uncommented(pre));
  const added: string[] = [];
  for (const raw of lines) {
    const line = pgfplotsPreambleLine(raw);
    if (line === null || added.includes(line)) continue;
    if (line === USE && loaded) continue;
    // the compat level only with the \usepackage added here
    if (line === COMPAT && (loaded || compat || !lines.includes(USE))) continue;
    if (line.startsWith('\\usepgfplotslibrary') && have.has(line.slice(20, -1))) continue;
    added.push(line);
  }
  if (added.length === 0) return null;
  let at = -1;
  for (const m of pre.matchAll(/^[ \t]*\\usepackage\b.*$/gm)) at = m.index + m[0].length;
  if (at < 0) for (const m of pre.matchAll(/^[ \t]*\\documentclass\b.*$/gm)) at = m.index + m[0].length;
  if (at < 0) return null;
  // the package before its settings and libraries
  added.sort((a, b) => rank(a) - rank(b));
  return { from: at, insert: `\n${added.join('\n')}`, added };
}

const rank = (l: string): number => (l === USE ? 0 : l === COMPAT ? 1 : 2);
