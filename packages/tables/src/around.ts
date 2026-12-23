/**
 * The text around a table (docs/25 stages 5 and 8): what holds it (a float, `threeparttable`, a box
 * command), the packages the paper loads, and the line-wise writing that edits outside the table's
 * own text need (`\rowcolors` before it, a `threeparttable` round it, its caption and label).
 *
 * Edits of the table's own text work on a grid and give replacements of the table's text, as stage
 * 2's do. Edits that reach outside it take a `Place`: a text holding the table (the whole buffer,
 * or the region the window links, a float say) and the table found in it; their replacements are
 * that text's offsets. `shiftReplacements` turns the first kind into the second.
 */
import type { Container, FoundTable } from './find.ts';
import { tablesIn } from './find.ts';
import type { Grid, GridOptions } from './grid.ts';
import { gridOf } from './grid.ts';
import { blank, lineEnd, lineStart } from './manner.ts';
import type { ParseOptions } from './parse.ts';
import { parseTable } from './parse.ts';
import type { EditResult, Replacement } from './edit.ts';
import { commentEnd } from './scan.ts';

/** A table in a text that holds it, with its grid. */
export interface Place {
  /** The text the table was found in (a buffer, or a region of one). */
  text: string;
  found: FoundTable;
  /** The grid of the table's own text (`text.slice(found.from, found.to)`). */
  grid: Grid;
  /** The options the grid was read with (column types, row makers), for edits that read the text again. */
  options: ParseOptions & GridOptions;
}

/** The table environment at an offset of `text` (the innermost closed one outside a definition), or null. */
export function placeAt(text: string, offset: number, o: ParseOptions & GridOptions = {}): Place | null {
  const found = tablesIn(text).filter((f) => f.kind === 'environment' && f.closed && !f.inDefinition && f.from <= offset && offset <= f.to);
  const f = found[found.length - 1];
  return f ? placeOf(text, f, o) : null;
}

/** The place of a table found in `text`. */
export function placeOf(text: string, found: FoundTable, o: ParseOptions & GridOptions = {}): Place {
  return { text, found, grid: gridOf(parseTable(text.slice(found.from, found.to), o), o), options: o };
}

/** The `index`-th table of `text` (as `tablesIn` lists them) as a place, or null. */
export function placeOfIndex(text: string, index: number, o: ParseOptions & GridOptions = {}): Place | null {
  const f = tablesIn(text)[index];
  return f && f.kind === 'environment' ? placeOf(text, f, o) : null;
}

/** Replacements of a table's text as replacements of the text holding it (the table starting at `by`). */
export function shiftReplacements(reps: readonly Replacement[], by: number): Replacement[] {
  return reps.map((r) => ({ from: r.from + by, to: r.to + by, insert: r.insert }));
}

/** A grid edit's result as a result over the place's text. */
export function inPlace(p: Place, r: EditResult): EditResult {
  return r.ok ? { ...r, replacements: shiftReplacements(r.replacements, p.found.from) } : r;
}

// ---------------------------------------------------------------- packages

/**
 * The packages a preamble loads (`\usepackage[opts]{a,b}` and `\RequirePackage`), name → options,
 * comments left out. The text may be a whole main file: it is read up to `\begin{document}`.
 */
export function loadedPackages(preamble: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const end = preamble.search(/\\begin\s*\{document\}/);
  const s = (end >= 0 ? preamble.slice(0, end) : preamble).replace(/(^|[^\\])%[^\n]*/g, '$1');
  const re = /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const opts = (m[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    for (const name of m[2]!.split(',').map((x) => x.trim()).filter(Boolean)) out.set(name, [...(out.get(name) ?? []), ...opts]);
  }
  return out;
}

/** The line a package is loaded with: xcolor with its `table` option (colortbl's colours: `\rowcolors`, `\cellcolor`). */
export const packageLine = (pkg: string): string => (pkg === 'xcolor' ? '\\usepackage[table]{xcolor}' : `\\usepackage{${pkg}}`);

/** Packages that load others the edits need (colortbl's commands come with xcolor's `table`; array with colortbl, siunitx…). */
const LOADS: Readonly<Record<string, readonly string[]>> = {
  colortbl: ['array'], xcolor: [], siunitx: ['array'], dcolumn: ['array'], tabularx: ['array'], makecell: ['array'], longtable: [], booktabs: [], diagbox: ['pict2e', 'array'],
  threeparttablex: ['threeparttable'], rotating: ['graphicx'], tabularray: [], nicematrix: ['array'], xltabular: ['tabularx', 'longtable', 'array'], tabu: ['array'], hhline: [], arydshln: [],
};

/** A table environment whose column spec is a macro (`\begin{tabular}{\threecols}`): LaTeX's own tabular expands it, array does not. */
const MACRO_SPEC = /\\begin\s*\{(?:tabular|tabular\*|array|longtable)\}\s*(?:\[[^\]]*\]\s*)?(?:\{[^{}]*\}\s*)?\{\s*\\[A-Za-z@]+\s*\}/;

/**
 * Which of the packages an edit needs the preamble lacks, as the lines to add, and what to say: xcolor
 * loaded without its `table` option (colortbl's commands are then undefined), and array coming in
 * with a package when a table of the document writes its column spec as a macro (array does not
 * expand it: `Illegal pream-token`). `preamble` may be the whole main file.
 */
export function missingPackages(preamble: string, packages: readonly string[]): { add: string[]; lines: string[]; notes: string[] } {
  const loaded = loadedPackages(preamble);
  const have = new Set<string>(loaded.keys());
  const closure = (set: Set<string>): void => {
    for (let changed = true; changed; ) {
      changed = false;
      for (const p of [...set]) for (const q of LOADS[p] ?? []) if (!set.has(q)) (set.add(q), (changed = true));
    }
  };
  closure(have);
  if (have.has('xcolor') && (loaded.get('xcolor') ?? []).includes('table')) (have.add('colortbl'), have.add('array'));
  const add: string[] = [];
  const notes: string[] = [];
  for (const p of packages) {
    if (p === 'xcolor') {
      if (have.has('colortbl')) continue;
      if (have.has('xcolor')) {
        notes.push('Table colours need xcolor’s table option: \\usepackage[table]{xcolor}.');
        continue;
      }
    }
    if (p === 'array' && have.has('array')) continue;
    if (have.has(p) || add.includes(p)) continue;
    add.push(p);
  }
  if (!have.has('array')) {
    const after = new Set<string>([...add, ...(add.includes('xcolor') || notes.length ? ['colortbl'] : [])]);
    closure(after);
    const m = MACRO_SPEC.exec(blankComments(preamble));
    if (after.has('array') && m) {
      const line = preamble.slice(0, m.index).split('\n').length;
      notes.push(`The array package comes with these: it reads a column spec written as a macro (line ${line}) as an error. Write that spec out, or leave the edit.`);
    }
  }
  return { add, lines: add.map(packageLine), notes };
}

// ---------------------------------------------------------------- lines

/** The blanks at the start of the line holding offset i. */
export function indentAt(s: string, i: number): string {
  const ls = lineStart(s, i);
  return /^[ \t]*/.exec(s.slice(ls))![0];
}

/** Whether only blanks stand before offset i on its line. */
export const startsLine = (s: string, i: number): boolean => blank(s, lineStart(s, i), i);

/** Whether only blanks (or a comment) stand after offset i on its line. */
export const endsLine = (s: string, i: number): boolean => /^[ \t\r]*(%.*)?$/.test(s.slice(i, lineEnd(s, i)));

/**
 * A line of text put before what starts at `at`: on a line of its own at that line's indentation when
 * `at` starts its line, else just before it on the line (`\centering\rowcolors{…}\begin{tabular}`).
 * `removeWritten` takes either away again.
 */
export function lineBefore(s: string, at: number, line: string): Replacement {
  if (startsLine(s, at)) {
    const ls = lineStart(s, at);
    return { from: ls, to: ls, insert: `${indentAt(s, at)}${line}\n` };
  }
  return { from: at, to: at, insert: line };
}

/**
 * A line of text put after what ends at `at`: on a line of its own at the indentation of the line
 * holding `at` (or `indent`) when only blanks or a comment follow `at`, else just after it.
 */
export function lineAfter(s: string, at: number, line: string, indent = indentAt(s, at)): Replacement {
  if (endsLine(s, at)) {
    const le = lineEnd(s, at);
    return { from: le, to: le, insert: `\n${indent}${line}` };
  }
  return { from: at, to: at, insert: line };
}

/**
 * The replacement taking a command (or any span) away: its whole line when it has the line to itself;
 * else with the blanks after it (`\rowcolor{c} a & b` → `a & b`), or, at the end of its line, with
 * the blanks before it; else the span alone (`Text \rowcolors{…}{…}{…}\begin{tabular}`).
 */
export function removeSpan(s: string, sp: { from: number; to: number }): Replacement {
  const ls = lineStart(s, sp.from);
  const le = lineEnd(s, sp.to);
  if (blank(s, ls, sp.from) && blank(s, sp.to, le)) return { from: ls, to: Math.min(s.length, le + 1), insert: '' };
  let to = sp.to;
  while (s[to] === ' ' || s[to] === '\t') to++;
  if (to > sp.to && to < le) return { from: sp.from, to, insert: '' };
  if (endsLine(s, sp.to)) {
    let from = sp.from;
    while (from > ls && (s[from - 1] === ' ' || s[from - 1] === '\t')) from--;
    return { from, to: sp.to, insert: '' };
  }
  return { from: sp.from, to: sp.to, insert: '' };
}

/** The containers holding a table, innermost first, up to (and with) its float. */
export function containersOut(f: FoundTable): Container[] {
  return [...f.containers].filter((c) => c.from < f.from && f.to <= c.to).sort((a, b) => b.from - a.from);
}

/** Text with its comments blanked (same length), so that searches skip them. */
export function blankComments(s: string): string {
  let out = '';
  let at = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '%') {
      const e = commentEnd(s, i);
      out += s.slice(at, i) + ' '.repeat(e - i);
      at = e;
      i = e - 1;
    }
  }
  return out + s.slice(at);
}
