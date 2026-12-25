/**
 * One-click fixes for common LaTeX errors (docs/09 §7 "Quick fixes"): from a diagnostic and the
 * text as it is now, the fixes that are certain enough to offer. Each is one edit of the open
 * document (one undo step), a `\usepackage` line for the main file, a place to go to, or a file
 * to choose; none is ever applied without the user asking.
 *
 * The rule is fewer, right fixes rather than many guesses: a fix is offered only when TeX's
 * message and its context (`Diagnostic.context`, what the terminal showed) say exactly what is
 * wrong and where, and the text still reads that way. Computed again when applied, against the
 * text then (`id` finds the same fix).
 */

import type { Diagnostic } from '@texforge/protocol';

import { COMMANDS } from '../completions-data.ts';
import { corrections } from './names.ts';
import { CLASS_COMMANDS, CLASS_ENVIRONMENTS, KERNEL_ENVIRONMENTS, conflicts, curatedDefiners, curatedNames, isPopular, packageOptions } from './packages.ts';
import {
  columnOf, commandsIn, commentStart, documentClass, escaped, fileLevel, lastControlSequence, lineAt, lineOf, lineStarts, matchingEnd, mentions,
  openEnvironments, ownDefinitions, unclosedBrace,
} from './scan.ts';

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

export type QuickFix =
  /** Changes to `file`, made as one undo step; `select` afterwards, if given. */
  | { id: string; title: string; kind: 'edit'; file: string; changes: TextChange[]; select?: { anchor: number; head: number } }
  /** `\usepackage[options]{package}` in the main file's preamble. */
  | { id: string; title: string; kind: 'package'; package: string; options: string }
  /** Show `file` with `from`–`to` selected. */
  | { id: string; title: string; kind: 'goto'; file: string; from: number; to: number }
  /**
   * Ask for a file and put its path (relative to the main file's folder) in place of `from`–`to`
   * in `file`; `dropTex`: without a `.tex` ending (`\input`, `\include`).
   */
  | { id: string; title: string; kind: 'choose-file'; file: string; from: number; to: number; purpose: 'graphics' | 'input'; dropTex: boolean };

/** Names defined in the run as it stands (the live engine's list, when it gives one). */
export interface DefinedNames {
  commands: readonly string[];
  environments?: readonly string[];
}

/** What the fixes are computed from. */
export interface FixWorld {
  /** A project file's text now (the editor's, or the disk's when it is not open), or null when not known yet. */
  text(file: string): string | null;
  /** The diagnostic's line in `text(file)`: its line mapped through the edits made since it was reported. */
  lineNow(d: Diagnostic): number | null;
  /** The main file (project-relative). */
  main: string | null;
  /** Packages the main file loads, with what they imply (renderer document-facts.ts). */
  packages: readonly string[];
  /** The installed packages that define a name, best first (curated, then the tree's index); undefined while not known. */
  definers(name: string, kind: 'command' | 'environment'): readonly string[] | undefined;
  /**
   * The names the live engine defines now, when it can say (a seam for the engine's list of
   * defined names); null or absent: completion's lists, the loaded packages' curated names and
   * the document's own definitions serve.
   */
  defined?(): DefinedNames | null;
  /** The project's files (project-relative paths), or undefined while not known. */
  files(): readonly string[] | undefined;
  /** Every diagnostic shown with this one. */
  all: readonly Diagnostic[];
}

/** At most this many fixes for one problem. */
export const MAX_FIXES = 4;

/** The fixes for `d`, best first; empty when none is certain enough. */
export function quickFixes(d: Diagnostic, w: FixWorld): QuickFix[] {
  if (d.severity !== 'error' || d.needs) return [];
  const m = d.message;
  try {
    let out: QuickFix[] = [];
    if (/^Undefined control sequence/.test(m)) out = undefinedCommand(d, w, lastControlSequence(d.context));
    else if (/Command \\([A-Za-z]+) not provided in base LaTeX2e/.test(m)) out = notInBase(d, w, /Command \\([A-Za-z]+) not provided/.exec(m)![1]!);
    else if (/LaTeX Error: Environment (\S+) undefined/.test(m)) out = undefinedEnvironment(d, w, /Environment (\S+) undefined/.exec(m)![1]!);
    else if (missingName(d) !== null) out = missingFile(d, w, missingName(d)!);
    else if (/\\begin\{[^}]*\} on input line \d+ ended by \\end\{[^}]*\}/.test(m)) out = endMismatch(d, w);
    else if (/^(?:Paragraph ended before|File ended while scanning use of|Runaway argument)/.test(m)) out = runaway(d, w);
    else if (/^Missing \} inserted/.test(m)) out = missingBrace(d, w);
    else if (/^(?:Too many \}'s|Extra \}, or forgotten)/.test(m)) out = extraBrace(d, w);
    else if (/^Missing \$ inserted/.test(m)) out = scriptInText(d, w);
    else if (/^Misplaced alignment tab character &/.test(m)) out = escapeAt(d, w, '&');
    else if (/^You can't use `macro parameter character #' in [a-z ]*mode/.test(m)) out = escapeAt(d, w, '#');
    return out.slice(0, MAX_FIXES);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- where the problem is

interface Place {
  file: string;
  text: string;
  starts: number[];
  /** The diagnostic's line now: its start and text. */
  line: { from: number; text: string };
  /** Where TeX stood on it (from the context), or null. */
  column: number | null;
}

function placeOf(d: Diagnostic, w: FixWorld): Place | null {
  if (!d.file) return null;
  const text = w.text(d.file);
  const n = w.lineNow(d);
  if (text === null || n === null) return null;
  const starts = lineStarts(text);
  const line = lineOf(text, starts, n);
  if (!line) return null;
  const level = fileLevel(d.context);
  const column = level && Number(level.where.slice(2)) === d.line ? columnOf(line.text, level) : null;
  return { file: d.file, text, starts, line, column };
}

/** Whether the error happened while TeX read the line itself, not inside a macro or token list. */
const atFileLevel = (d: Diagnostic): boolean => d.context?.length === 1 && d.context[0]!.where.startsWith('l.');

// ---------------------------------------------------------------- names TeX does not know

function packageFix(pkg: string): QuickFix {
  const options = packageOptions(pkg);
  return { id: `package:${pkg}`, title: `Add \\usepackage${options ? `[${options}]` : ''}{${pkg}}`, kind: 'package', package: pkg, options };
}

/** Whether a package counts as loaded (graphics serves for graphicx's commands). */
function loaded(packages: readonly string[], pkg: string): boolean {
  return packages.includes(pkg) || (pkg === 'graphicx' && packages.includes('graphics')) || (pkg === 'xcolor' && packages.includes('color'));
}

/**
 * The packages to offer for a name: the curated ones that define it, when there are any (the
 * tree's other definers are then left out); else the tree index's, at most three (of more, only
 * the commonly used ones). `curated`: a curated package defines the name, installed or not (it
 * is then no misspelling). Null while the definers are not known; nothing to offer when a
 * package that defines it is loaded already (the name is then undefined for another reason).
 */
function packagesFor(name: string, kind: 'command' | 'environment', w: FixWorld): { offer: string[]; curated: boolean; loaded: boolean } | null {
  const all = w.definers(name, kind);
  if (all === undefined) return null;
  const known = curatedDefiners(name, kind);
  if (all.some((p) => loaded(w.packages, p)) || known.some((p) => loaded(w.packages, p))) return { offer: [], curated: known.length > 0, loaded: true };
  const usable = all.filter((p) => !conflicts(p, w.packages));
  const curated = usable.filter((p) => known.includes(p)).slice(0, 3);
  if (curated.length > 0 || known.length > 0) return { offer: curated, curated: true, loaded: false };
  const found = usable.length > 3 ? usable.filter(isPopular).slice(0, 3) : usable;
  return { offer: found, curated: false, loaded: false };
}

/** What `knownCommands` and `knownEnvironments` found for a world (one window's pass over its problems). */
const knownMemo = new WeakMap<FixWorld, { commands?: Known; environments?: Known }>();
type Known = { all: Set<string>; common: Set<string> };

function memo(w: FixWorld, kind: 'commands' | 'environments', fn: (w: FixWorld) => Known): Known {
  const m = knownMemo.get(w) ?? {};
  knownMemo.set(w, m);
  return (m[kind] ??= fn(w));
}

/** Command names a misspelling may be corrected to, and the common ones among them. */
const knownCommands = (w: FixWorld): Known => memo(w, 'commands', findCommands);
const knownEnvironments = (w: FixWorld): Known => memo(w, 'environments', findEnvironments);

function findCommands(w: FixWorld): Known {
  const cls = documentClass((w.main && w.text(w.main)) || '');
  const curated = curatedNames('command');
  const ok = (name: string): boolean => {
    const byClass = CLASS_COMMANDS[name];
    if (byClass) return cls !== null && byClass.includes(cls);
    const pkgs = curated.get(name);
    return !pkgs || pkgs.some((p) => loaded(w.packages, p));
  };
  const common = new Set<string>();
  for (const c of COMMANDS) if (/^[A-Za-z]+$/.test(c.name) && ok(c.name)) common.add(c.name);
  for (const [name, pkgs] of curated) if (/^[A-Za-z]+$/.test(name) && pkgs.some((p) => loaded(w.packages, p))) common.add(name);
  const all = new Set(common);
  for (const f of new Set([w.main, ...w.all.map((x) => x.file)])) {
    const t = f ? w.text(f) : null;
    if (t) for (const n of ownDefinitions(t).commands) if (/^[A-Za-z]+$/.test(n)) common.add(n), all.add(n);
  }
  for (const n of w.defined?.()?.commands ?? []) if (/^[A-Za-z]+$/.test(n)) all.add(n);
  return { all, common };
}

function findEnvironments(w: FixWorld): Known {
  const cls = documentClass((w.main && w.text(w.main)) || '');
  const common = new Set<string>(KERNEL_ENVIRONMENTS);
  for (const [name, classes] of Object.entries(CLASS_ENVIRONMENTS)) if (cls && classes.includes(cls)) common.add(name);
  for (const [name, pkgs] of curatedNames('environment')) if (pkgs.some((p) => loaded(w.packages, p))) common.add(name);
  for (const f of new Set([w.main, ...w.all.map((x) => x.file)])) {
    const t = f ? w.text(f) : null;
    if (t) for (const n of ownDefinitions(t).environments) common.add(n);
  }
  const all = new Set(common);
  for (const n of w.defined?.()?.environments ?? []) all.add(n);
  return { all, common };
}

function undefinedCommand(d: Diagnostic, w: FixWorld, name: string | null): QuickFix[] {
  if (!name || !/^[A-Za-z]+$/.test(name)) return [];
  // the name must be the document's own writing, not a package's internal command
  const own = [d.file, w.main].some((f) => {
    const t = f ? w.text(f) : null;
    return t !== null && mentions(t, name);
  });
  if (!own) return [];
  if (CLASS_COMMANDS[name]) return [];
  const pk = packagesFor(name, 'command', w);
  if (pk === null || pk.loaded) return [];
  if (pk.curated) return pk.offer.map(packageFix);
  // a near miss of a common command comes before a package that happens to define the name
  const known = knownCommands(w);
  const out = known.all.has(name) ? [] : renameCommand(d, w, name, corrections(name, known.all, known.common));
  return [...out, ...pk.offer.map(packageFix)];
}

/** "Did you mean": `\name` on the problem's line changed to each correction (where TeX stood, else every one on the line). */
function renameCommand(d: Diagnostic, w: FixWorld, name: string, to: readonly string[]): QuickFix[] {
  if (to.length === 0) return [];
  const p = placeOf(d, w);
  if (!p) return [];
  let spots = commandsIn(p.line.text, name);
  if (p.column !== null) {
    const at = spots.find((s) => s.to === p.column);
    if (at) spots = [at];
  }
  if (spots.length === 0) return [];
  return to.map((c) => ({
    id: `rename:${c}`,
    title: `Change to \\${c}`,
    kind: 'edit' as const,
    file: p.file,
    changes: spots.map((s) => ({ from: p.line.from + s.from + 1, to: p.line.from + s.to, insert: c })),
  }));
}

/** LaTeX's own error for a symbol only latexsym or the AMS fonts give (`\Box`, `\mho`). */
function notInBase(d: Diagnostic, w: FixWorld, name: string): QuickFix[] {
  const all = w.definers(name, 'command');
  if (all === undefined) return [];
  if (all.some((p) => loaded(w.packages, p))) return [];
  return all.filter((p) => !conflicts(p, w.packages)).slice(0, 2).map(packageFix);
}

function undefinedEnvironment(d: Diagnostic, w: FixWorld, name: string): QuickFix[] {
  if (CLASS_ENVIRONMENTS[name]) return [];
  const pk = packagesFor(name, 'environment', w);
  if (pk === null || pk.loaded) return [];
  if (pk.curated) return pk.offer.map(packageFix);
  const known = knownEnvironments(w);
  const out = known.all.has(name) ? [] : renameEnvironment(d, w, name, corrections(name, known.all, known.common));
  return [...out, ...pk.offer.map(packageFix)];
}

/** "Did you mean": the `\begin{name}` on the problem's line and its `\end{name}` changed. */
function renameEnvironment(d: Diagnostic, w: FixWorld, name: string, to: readonly string[]): QuickFix[] {
  if (to.length === 0) return [];
  const p = placeOf(d, w);
  if (!p) return [];
  const re = new RegExp(`\\\\begin\\s*\\{(\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*)\\}`, 'g');
  const code = p.line.text.slice(0, commentStart(p.line.text));
  const hits = [...code.matchAll(re)].filter((m) => !escaped(code, m.index!));
  if (hits.length !== 1) return [];
  const hit = hits[0]!;
  const nameFrom = p.line.from + hit.index! + hit[0].indexOf('{') + 1;
  const nameTo = nameFrom + hit[1]!.length;
  const end = matchingEnd(p.text, p.line.from + hit.index! + hit[0].length, name);
  return to.map((c) => {
    const changes: TextChange[] = [{ from: nameFrom, to: nameTo, insert: c }];
    if (end) {
      const inner = p.text.slice(end.from, end.to);
      const k = inner.indexOf('{') + 1;
      changes.push({ from: end.from + k, to: end.to - 1, insert: c });
    }
    return { id: `rename-env:${c}`, title: `Change to ${c}`, kind: 'edit' as const, file: p.file, changes };
  });
}

// ---------------------------------------------------------------- a file not found

/**
 * The file a diagnostic says is missing: the session's own (`File \`x' not found`, kind `file`), or
 * the graphics driver's for a name with an extension (`Package pdftex.def Error: File \`x.jpg' not
 * found: using draft setting`).
 */
function missingName(d: Diagnostic): string | null {
  if (d.kind === 'file') return /^File `(.+)' not found$/.exec(d.message)?.[1] ?? null;
  const first = d.message.split('\n')[0]!;
  return /^Package [a-z0-9]+\.def Error: File `(.+)' not found(?:: using draft setting)?\.?$/.exec(first)?.[1] ?? null;
}

const GRAPHICS_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg', 'eps', 'mps', 'jbig2', 'jb2'];
/** What graphicx tries, in order, for a name without an extension (pdfTeX's list). */
const GRAPHICX_TRIES = ['pdf', 'png', 'jpg', 'mps', 'jpeg', 'jbig2', 'jb2'];

function missingFile(d: Diagnostic, w: FixWorld, missing: string): QuickFix[] {
  const p = placeOf(d, w);
  if (!p) return [];
  const code = p.line.text.slice(0, commentStart(p.line.text));
  const re = /\\(includegraphics|input|include)\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)\}/g;
  const hits = [...code.matchAll(re)].filter((m) => {
    if (escaped(code, m.index!)) return false;
    const arg = m[2]!.trim();
    return m[1] === 'includegraphics' ? arg === missing : arg === missing || `${arg}.tex` === missing;
  });
  if (hits.length === 0) return [];
  const hit = hits[0]!;
  const graphics = hit[1] === 'includegraphics';
  const argFrom = p.line.from + hit.index! + hit[0].lastIndexOf('{') + 1;
  const argTo = argFrom + hit[2]!.length;
  const arg = hit[2]!.trim();
  const out: QuickFix[] = [];
  const files = w.files();
  if (files) {
    for (const f of closeMatches(arg, graphics, w.main, files)) {
      out.push({ id: `use-file:${f}`, title: `Use ${f}`, kind: 'edit', file: p.file, changes: [{ from: argFrom, to: argTo, insert: f }] });
    }
  }
  out.push({ id: 'choose-file', title: 'Choose File…', kind: 'choose-file', file: p.file, from: argFrom, to: argTo, purpose: graphics ? 'graphics' : 'input', dropTex: !graphics });
  return out;
}

/**
 * Project files that are the one meant: the same name but for case, or for the extension (a
 * graphic with another graphics extension, `.tex` for `\input`), anywhere in the project; as
 * the document should name them (relative to the main file's folder). At most three, else none.
 */
export function closeMatches(arg: string, graphics: boolean, main: string | null, files: readonly string[]): string[] {
  const dir = main && main.includes('/') ? main.slice(0, main.lastIndexOf('/')) : '';
  const base = (s: string): string => s.slice(s.lastIndexOf('/') + 1);
  const stem = (s: string): string => (s.includes('.') ? s.slice(0, s.lastIndexOf('.')) : s);
  const ext = (s: string): string => (base(s).includes('.') ? base(s).slice(base(s).lastIndexOf('.') + 1) : '');
  const argExt = ext(arg).toLowerCase();
  const wantedExts = graphics ? GRAPHICS_EXTENSIONS : ['tex', 'ltx'];
  const argHasExt = argExt !== '' && wantedExts.includes(argExt);
  const want = (argHasExt ? stem(base(arg)) : base(arg)).toLowerCase();
  const out: string[] = [];
  for (const f of files) {
    const e = ext(f).toLowerCase();
    if (!wantedExts.includes(e)) continue;
    if (stem(base(f)).toLowerCase() !== want) continue;
    const ref = relative(dir, f);
    // what TeX would find already is not a match (it was not found: another folder or case)
    let written = ref;
    if (!argHasExt) {
      if (graphics && GRAPHICX_TRIES.includes(ext(f))) written = stem(ref);
      else if (!graphics && ext(f) === 'tex') written = stem(ref);
    }
    if (written === arg) continue;
    if (!out.includes(written)) out.push(written);
  }
  return out.length <= 3 ? out.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)) : [];
}

/** `to` relative to the folder `from` (project-relative, '/' separated). */
export function relative(from: string, to: string): string {
  const a = from ? from.split('/') : [];
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}

// ---------------------------------------------------------------- groups and environments

/** "Paragraph ended before \x was complete", "File ended while scanning use of \x": the brace the argument began with. */
function runaway(d: Diagnostic, w: FixWorld): QuickFix[] {
  const p = placeOf(d, w);
  if (!p) return [];
  let at: number | null;
  if (/^File ended/.test(d.message)) at = unclosedBrace(p.text, p.text.length);
  else {
    // TeX reports the paragraph's end on the line after the blank line: look back from there
    let n = lineAt(p.starts, p.line.from);
    while (n > 1 && lineOf(p.text, p.starts, n - 1)!.text.trim() === '') n--;
    const blankAbove = n < lineAt(p.starts, p.line.from) || p.line.text.trim() === '';
    const from = blankAbove ? p.starts[n - 1]! : p.column !== null ? p.line.from + p.column : p.line.from;
    at = unclosedBrace(p.text, from, { paragraph: true });
  }
  return at === null ? [] : [{ id: 'goto-open', title: 'Go to the Unclosed Brace', kind: 'goto', file: p.file, from: at, to: at + 1 }];
}

/** "Missing } inserted": the group not closed before the place TeX shows. */
function missingBrace(d: Diagnostic, w: FixWorld): QuickFix[] {
  const p = placeOf(d, w);
  if (!p || p.column === null) return [];
  const at = unclosedBrace(p.text, p.line.from + p.column, { paragraph: true });
  return at === null ? [] : [{ id: 'goto-open', title: 'Go to the Unclosed Brace', kind: 'goto', file: p.file, from: at, to: at + 1 }];
}

/** "Too many }'s", "Extra }": the `}` TeX stopped at, when nothing before it opens it. */
function extraBrace(d: Diagnostic, w: FixWorld): QuickFix[] {
  const p = placeOf(d, w);
  if (!p || p.column === null) return [];
  const at = p.line.from + p.column - 1;
  if (p.text[at] !== '}' || escaped(p.text, at)) return [];
  if (unclosedBrace(p.text, at) !== null) return [];
  return [{ id: 'goto-extra', title: 'Go to the Unmatched Brace', kind: 'goto', file: p.file, from: at, to: at + 1 }];
}

/**
 * `\begin{x}` ended by `\end{y}`: with `y` open further out, `x` was not closed (insert its
 * `\end`); with `y` open nowhere, the `\end` names the wrong one (change it). Not when `x` is
 * itself unknown (its own fix renames it) or is `document`.
 */
function endMismatch(d: Diagnostic, w: FixWorld): QuickFix[] {
  const mm = /\\begin\{([^}]*)\} on input line (\d+) ended by \\end\{([^}]*)\}/.exec(d.message)!;
  const x = mm[1]!;
  const y = mm[3]!;
  if (x === 'document' || x === y) return [];
  if (w.all.some((o) => new RegExp(`Environment ${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} undefined`).test(o.message))) return [];
  const p = placeOf(d, w);
  if (!p) return [];
  const code = p.line.text.slice(0, commentStart(p.line.text));
  const re = new RegExp(`\\\\end\\s*\\{\\s*${y.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`, 'g');
  const hits = [...code.matchAll(re)].filter((h) => !escaped(code, h.index!));
  let hit = hits[0];
  if (p.column !== null) hit = hits.find((h) => h.index! + h[0].length === p.column) ?? (hits.length === 1 ? hits[0] : undefined);
  else if (hits.length !== 1) return [];
  if (!hit) return [];
  const from = p.line.from + hit.index!;
  const open = openEnvironments(p.text, from);
  if (open.at(-1)?.name !== x) return [];
  if (open.slice(0, -1).some((e) => e.name === y)) {
    const lineStart = p.line.from;
    const alone = p.line.text.slice(0, hit.index!).trim() === '';
    const beginLine = lineOf(p.text, p.starts, lineAt(p.starts, open.at(-1)!.at))!;
    const innerIndent = /^[ \t]*/.exec(beginLine.text)![0];
    const change: TextChange = alone ? { from: lineStart, to: lineStart, insert: `${innerIndent}\\end{${x}}\n` } : { from, to: from, insert: `\\end{${x}}` };
    return [{ id: `end-insert:${x}`, title: `Insert \\end{${x}} Before`, kind: 'edit', file: p.file, changes: [change] }];
  }
  const k = hit[0].indexOf('{') + 1;
  return [{ id: `end-change:${x}`, title: `Change to \\end{${x}}`, kind: 'edit', file: p.file, changes: [{ from: from + k, to: from + hit[0].length - 1, insert: x }] }];
}

// ---------------------------------------------------------------- characters that need escaping

/** Environments of running text: an `&` in them can only be meant as an ampersand. */
const TEXT_ENVIRONMENTS = new Set(['document', 'itemize', 'enumerate', 'description', 'quote', 'quotation', 'verse', 'center', 'flushleft', 'flushright', 'abstract', 'minipage']);

/** `&` or `#` in running text, where TeX stopped at it: escape it. */
function escapeAt(d: Diagnostic, w: FixWorld, ch: '&' | '#'): QuickFix[] {
  if (!atFileLevel(d)) return [];
  const p = placeOf(d, w);
  if (!p || p.column === null) return [];
  const at = p.line.from + p.column - 1;
  if (p.text[at] !== ch || escaped(p.text, at)) return [];
  if (ch === '&') {
    if (/\\\\/.test(p.line.text.slice(0, commentStart(p.line.text)))) return [];
    const open = openEnvironments(p.text, at);
    if (open.length === 0 || open.some((e) => !TEXT_ENVIRONMENTS.has(e.name))) return [];
  }
  return [{ id: `escape:${ch}`, title: `Escape as \\${ch}`, kind: 'edit', file: p.file, changes: [{ from: at, to: at, insert: '\\' }] }];
}

/**
 * "Missing $ inserted" at a `_` or `^` in running text: the word as mathematics (`$x_1$`) when it
 * reads as a symbol with an index, and for `_`, the underscores escaped (`file\_name`).
 */
function scriptInText(d: Diagnostic, w: FixWorld): QuickFix[] {
  const ctx = d.context;
  if (!ctx || ctx.length !== 2 || ctx[0]!.where !== '<inserted text>' || ctx[0]!.after.trim() !== '$' || !ctx[1]!.where.startsWith('l.')) return [];
  if (!/[_^]$/.test(ctx[1]!.before)) return [];
  const p = placeOf(d, w);
  if (!p || p.column === null) return [];
  const line = p.line.text;
  const i = p.column - 1;
  const ch = line[i];
  if ((ch !== '_' && ch !== '^') || escaped(line, i)) return [];
  const code = line.slice(0, commentStart(line));
  // the word: the run of characters around it up to a space or a character with a meaning
  let a = i;
  while (a > 0 && !/[\s{}$%&~\\]/.test(code[a - 1]!)) a--;
  let b = i + 1;
  while (b < code.length && !/[\s$%&~\\]/.test(code[b]!)) {
    if (code[b] === '{') {
      const close = code.indexOf('}', b);
      if (close < 0) return [];
      b = close + 1;
    } else if (code[b] === '}') break;
    else b++;
  }
  let word = code.slice(a, b);
  // trailing punctuation stays outside
  const trail = /[.,;:!?)]+$/.exec(word)?.[0] ?? '';
  word = word.slice(0, word.length - trail.length);
  // A symbol with indices or powers (x_1, x_{ij}, a^2, x_1^2) is mathematics; a name whose parts
  // after each underscore are words (file_name, max_value) is text; anything else (H_2O) is left
  // alone, as either reading may be meant.
  if (/^[A-Za-z][A-Za-z0-9]{0,2}(?:[_^](?:[A-Za-z0-9]|\{[^{}$\\]{1,12}\}|[+-]))+$/.test(word)) {
    const from = p.line.from + a;
    const to = from + word.length;
    return [{ id: 'math', title: `Write $${word}$`, kind: 'edit', file: p.file, changes: [{ from, to: from, insert: '$' }, { from: to, to, insert: '$' }] }];
  }
  if (ch === '_' && /^[A-Za-z0-9./-]*[A-Za-z0-9](?:_[A-Za-z]{2}[A-Za-z0-9./-]*)+$/.test(word)) {
    const changes: TextChange[] = [];
    for (let k = a; k < a + word.length; k++) if (code[k] === '_' && !escaped(code, k)) changes.push({ from: p.line.from + k, to: p.line.from + k, insert: '\\' });
    return [{ id: 'escape:_', title: 'Escape as \\_', kind: 'edit', file: p.file, changes }];
  }
  return [];
}
