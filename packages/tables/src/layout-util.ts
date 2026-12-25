/**
 * What stage 7's edits share (docs/25 stage 7): their result with the packages the paper then needs
 * as data, the inverse of a list of replacements, and what a paper loads.
 */
import type { Replacement } from './edit.ts';
import { applyReplacements } from './edit.ts';
import { tablesIn } from './find.ts';
import { parseTable } from './parse.ts';
import { columnTypesIn } from './spec.ts';

/**
 * A package the paper needs after an edit: `\usepackage[options]{name}`, or a tabularray library
 * (`\UseTblrLibrary{booktabs}`, after tabularray). `builtin` says whether TeXforge's built-in tree has
 * it (TeX Live has them all); the caller asks the tree the engine will use (`assist:installed`) when
 * it is not TeX Live.
 */
export interface Need {
  package: string;
  options?: string;
  /** A tabularray library (`\UseTblrLibrary{…}`) rather than a package. */
  library?: string;
  /** The line to add to the preamble. */
  line: string;
  why: string;
  builtin: boolean;
}

/** Packages TeXforge's built-in tree lacks, of those stage 7 writes (and the others docs/25 §5.4 names). */
export const BUILTIN_LACKS: ReadonlySet<string> = new Set(['tabulary', 'tabularray', 'xltabular', 'pdflscape', 'colortbl', 'siunitx', 'makecell', 'threeparttable', 'csvsimple']);

/** A need for a package. */
export function need(pkg: string, why: string, options?: string): Need {
  return { package: pkg, ...(options ? { options } : {}), line: `\\usepackage${options ? `[${options}]` : ''}{${pkg}}`, why, builtin: !BUILTIN_LACKS.has(pkg) };
}

/** A need for a tabularray library. */
export function library(name: string, why: string): Need {
  return { package: 'tabularray', library: name, line: `\\UseTblrLibrary{${name}}`, why, builtin: false };
}

/**
 * A stage 7 result: replacements (of the table's text for edits of a table, of the buffer for edits
 * around one), the packages it needs (`packages` by name, as stage 1's results carry them for the
 * editor's `\usepackage` lines, and `needs` with the why), and notes for the window.
 */
export type LayoutResult = { ok: true; replacements: Replacement[]; packages: string[]; needs: Need[]; notes: string[] } | { ok: false; why: string };

/** Packages that load array (which stops LaTeX's tabular expanding a macro in a column spec). */
const LOADS_ARRAY: readonly string[] = ['array', 'siunitx', 'dcolumn', 'tabularx', 'tabulary', 'xltabular', 'ltablex', 'colortbl', 'makecell', 'nicematrix', 'tabu', 'arydshln', 'hhline'];

/**
 * What adding these packages breaks: array (loaded by tabularx, tabulary, xltabular) does not expand
 * a macro written as a column spec (`\begin{tabular}{\threecols}`) as LaTeX's own tabular does, so
 * such a table then fails; each is named.
 */
export function arrayNotes(doc: string, needs: readonly Need[]): string[] {
  const adds = needs.filter((n) => !n.library && LOADS_ARRAY.includes(n.package));
  if (!adds.length || LOADS_ARRAY.some((p) => loads(doc, p))) return [];
  const types = columnTypesIn(doc);
  const out: string[] = [];
  for (const f of tablesIn(doc)) {
    if (f.kind !== 'environment' || f.inDefinition || !f.closed) continue;
    const t = parseTable(doc.slice(f.from, f.to), { types });
    const macro = t.spec.find((e) => e.kind === 'unknown' && /^\\[A-Za-z@]+$/.test(e.text.trim()));
    if (macro && macro.kind === 'unknown') out.push(`${adds[0]!.package} loads the array package, which does not expand ${macro.text.trim()} in the column spec of the table at line ${f.line}: write its columns out, or that table fails`);
  }
  return out;
}

/** A result from replacements, needs and notes (no-op replacements left out; needs the paper already loads left out; what they break noted). */
export function done(text: string, reps: readonly Replacement[], needs: readonly Need[] = [], notes: readonly string[] = [], doc?: string): LayoutResult {
  const kept = doc === undefined ? needs : needs.filter((n) => !(n.library ? usesLibrary(doc, n.library) : loads(doc, n.package)));
  const uniq: Need[] = [];
  for (const n of kept) if (!uniq.some((u) => u.line === n.line)) uniq.push(n);
  return {
    ok: true,
    replacements: reps.filter((r) => text.slice(r.from, r.to) !== r.insert),
    packages: [...new Set(uniq.filter((n) => !n.library).map((n) => n.package))],
    needs: uniq,
    notes: [...notes, ...(doc === undefined ? [] : arrayNotes(doc, uniq))],
  };
}

/** A refusal. */
export const no = (why: string): LayoutResult => ({ ok: false, why });

/**
 * The replacements that undo `reps` on the text they make: applied to `applyReplacements(text, reps)`
 * they give `text` back byte for byte. (The replacements must not overlap.)
 */
export function inverseOf(text: string, reps: readonly Replacement[]): Replacement[] {
  const sorted = [...reps].sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Replacement[] = [];
  let shift = 0;
  for (const r of sorted) {
    const from = r.from + shift;
    out.push({ from, to: from + r.insert.length, insert: text.slice(r.from, r.to) });
    shift += r.insert.length - (r.to - r.from);
  }
  return out;
}

/** The text after a layout result (throws on a refusal: for tests and callers that checked). */
export function applied(text: string, r: LayoutResult): string {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
}

/** The preamble of a document: before `\begin{document}` (the whole text when there is none). */
export function preambleOf(doc: string): string {
  const k = doc.indexOf('\\begin{document}');
  return k < 0 ? doc : doc.slice(0, k);
}

/** Whether a document loads a package (`\usepackage{…,name,…}`, `\RequirePackage`), comments left out. */
export function loads(doc: string, pkg: string): boolean {
  const pre = preambleOf(doc).replace(/(^|[^\\])%.*$/gm, '$1');
  const re = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
  for (let m = re.exec(pre); m; m = re.exec(pre)) if (m[1]!.split(',').some((x) => x.trim() === pkg)) return true;
  return false;
}

/** Whether a document loads a tabularray library. */
export function usesLibrary(doc: string, name: string): boolean {
  const pre = preambleOf(doc).replace(/(^|[^\\])%.*$/gm, '$1');
  const re = /\\UseTblrLibrary\s*\{([^}]*)\}/g;
  for (let m = re.exec(pre); m; m = re.exec(pre)) if (m[1]!.split(',').some((x) => x.trim() === name)) return true;
  return false;
}

/** The document class's name, or null. */
export function documentClass(doc: string): string | null {
  return /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/.exec(doc)?.[1]?.trim() ?? null;
}

/** The start of the line holding i, and its indentation. */
export function lineAt(s: string, i: number): { start: number; end: number; indent: string } {
  const start = s.lastIndexOf('\n', i - 1) + 1;
  const nl = s.indexOf('\n', i);
  const end = nl < 0 ? s.length : nl;
  return { start, end, indent: /^[ \t]*/.exec(s.slice(start, end))![0] };
}

/** Whether only blanks stand between `from` and `to`. */
export const blankBetween = (s: string, from: number, to: number): boolean => /^[ \t]*$/.test(s.slice(from, to));
