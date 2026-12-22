/**
 * Is a TeX file a document of its own, to be typeset by itself, or a part of another (a chapter,
 * a preamble, macros)? (docs/01 §4.) A judgement from the text, not a parse, used by main to find
 * a project's first document and by the window to decide whether the file in a tab is one.
 *
 * What counts, outside comments and verbatim material (verbatim, lstlisting, minted, filecontents
 * and the like, whose contents may well show a whole document):
 *
 * - LaTeX: `\documentclass` (or 2.09's `\documentstyle`) before `\begin{document}`, with no body
 *   material (a heading, an item, an environment) before the class. `\documentclass[..]{subfiles}`
 *   and the standalone class count: they are typeset alone. So does a file with no class of its own
 *   that brings its preamble in with `\input` before `\begin{document}` and ends the document.
 * - Plain TeX: no LaTeX document at all, and `\bye`, or a last line that is `\end` alone.
 * - A `% !TeX root = …` line naming another file makes it a part of that file, whatever else it
 *   holds (the caller resolves the name: `root`).
 *
 * Anything else is a part. A document still being written (a class but no `\begin{document}`
 * yet) is a part until it has both.
 */

import type { DocumentEngine as EngineName } from '@texforge/protocol';
import type { AskedEngines, EngineSource, ProjectInfo } from './api.ts';

export const ENGINE_LIST: readonly EngineName[] = ['pdflatex', 'lualatex', 'xelatex', 'latex', 'pdftex', 'luatex', 'xetex', 'context'];
/** An engine a document or project may ask for: every one TeXforge has. */
export type AskedEngine = EngineName;
export const ASKED_ENGINES: readonly AskedEngine[] = ENGINE_LIST;
/** Each engine as a choice names it (Project Settings, Typeset → Engine): the plain ones say so. */
export const ENGINE_LABELS: Readonly<Record<EngineName, string>> = {
  pdflatex: 'pdfLaTeX',
  lualatex: 'LuaLaTeX',
  xelatex: 'XeLaTeX',
  latex: 'LaTeX (dvips)',
  pdftex: 'pdfTeX (plain TeX)',
  luatex: 'LuaTeX (plain TeX)',
  xetex: 'XeTeX (plain TeX)',
  context: 'ConTeXt (LMTX)',
};

export interface TexFacts {
  /** A LaTeX document, a plain TeX one, a ConTeXt one, or a part of something else. */
  kind: 'latex' | 'plain' | 'context' | 'part';
  /** The file a `% !TeX root = …` line names, as written; null if there is none. */
  root: string | null;
  /** The engine a `% !TeX program = …` line names, lower case, as written; null if there is none. */
  program: string | null;
  /**
   * A LaTeX document whose preamble needs a Unicode engine (`UNICODE_PACKAGES`): what it loads or
   * uses, and whether that works only under XeTeX. Null if nothing does, and for anything but LaTeX.
   */
  unicode: { found: string; xetexOnly: boolean } | null;
  /**
   * A LaTeX document whose preamble loads PSTricks (`pstricks`, `pstricks-add` or a `pst-*`
   * package), which needs DVI and dvips: the package it found. Null if none does, if the preamble
   * also loads `pst-pdf` or `auto-pst-pdf` (written for pdfLaTeX), and for anything but LaTeX.
   */
  dvi: { found: string } | null;
  /**
   * A LaTeX document's class and the packages its preamble loads, as the files TeX looks for
   * (`article.cls`, `luacas.sty`), in order, leaving out what stands inside a test of the engine,
   * as `unicode` does. Main reads them for what they load in turn (main/engine-scan.ts). Empty for
   * anything but LaTeX.
   */
  loads: string[];
  /**
   * What the files in `loads` need, found by reading them (main/engine-scan.ts): `found` is the
   * class or package of the preamble through which the need comes. Never set by `texFacts`; the
   * caller adds it. Absent or null: not looked for, or nothing found.
   */
  deep?: { found: string; xetexOnly: boolean } | null;
  /**
   * A plain TeX document that uses LuaTeX (`PLAIN_LUA`: `\directlua` and its kin outside a test of
   * the engine, or `\input` of luaotfload, luamplib or ltluatex): what it uses, which gives
   * it plain LuaTeX instead of pdfTeX. Absent otherwise.
   */
  lua?: string;
}

/** Magic comments are read from the head of a file, as TeXShop and TeXstudio read them. */
const MAGIC_BYTES = 4096;
/** Enough for any document's preamble and a long plain TeX file; the end is read separately. */
const SCAN_CHARS = 2 << 20;
const TAIL_CHARS = 16 << 10;

export function magicRoot(text: string): string | null {
  const m = /^[ \t]*%[ \t]*!\s*TeX\s+root\s*=\s*(.+?)\s*$/im.exec(text);
  return m ? m[1]! : null;
}

export function magicProgram(text: string): string | null {
  const m = /^[ \t]*%[ \t]*!\s*TeX\s+(?:TS-)?program\s*=\s*(\S+)/im.exec(text);
  return m ? m[1]!.toLowerCase() : null;
}

/** Environments whose contents are not the document's own commands. */
const VERBATIM = /\\begin\s*\{(verbatim\*?|Verbatim\*?|BVerbatim\*?|LVerbatim\*?|alltt|lstlisting|minted|comment|filecontents\*?|tcblisting|codeblock)\}/;

/** A line without its comment: from the first `%` that is not escaped by a backslash. */
function uncommented(line: string): string {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') i++;
    else if (c === '%') return line.slice(0, i);
  }
  return line;
}

/** `\verb|…|` and `\lstinline|…|` taken out, so that what they show is not read as commands. */
function withoutInlineVerbatim(line: string): string {
  return line.replace(/\\(?:verb\*?|lstinline|mintinline\{[^}]*\})([^\sa-zA-Z{])[^\n]*?\1/g, '');
}

const CLASS = /\\document(?:class|style)(?![a-zA-Z@])/;
const BEGIN_DOC = /\\begin\s*\{document\}/;
const END_DOC = /\\end\s*\{document\}/;
const BYE = /\\bye(?![a-zA-Z@])/;
/** What belongs in a document's body: before a class, it says the class is shown, not used. */
const BODY = /\\(?:part|chapter|section|subsection|subsubsection|paragraph|item|maketitle)(?![a-zA-Z@])|\\begin\s*\{(?!filecontents)/;
/** What can bring a preamble in from another file. */
const INPUT = /\\(?:input|include|import|subimport|subfile)(?![a-zA-Z@])/;
/**
 * ConTeXt: a document of its own (`\starttext`, or a component or product of a project, each
 * typeset on its own as `context` does); with no `\documentclass`, typeset with ConTeXt.
 */
const CONTEXT = /\\start(?:text|component|product)(?![a-zA-Z@])/;
/** What in a plain TeX document asks for LuaTeX: a Lua primitive (not under `\ifx`, `\ifdefined`) or a LuaTeX-only macro file. */
const PLAIN_LUA = /(?<!\\if(?:x|defined)\s*(?:\\[A-Za-z@]+\s*)?)(\\(?:directlua|latelua|luafunction|luaescapestring))(?![a-zA-Z@])|\\input\s*\{?\s*(luaotfload|luamplib|ltluatex)(?:\.sty|\.tex)?(?![a-zA-Z@])/;

/**
 * Packages that run only under a Unicode engine, so that a LaTeX document loading one with no
 * engine named is typeset with LuaLaTeX (or XeLaTeX, `XETEX_PACKAGES`) instead of failing at once
 * under pdfLaTeX. Each was read for its own engine test (TeX Live 2025):
 *
 * - XeTeX or LuaTeX: fontspec ("requires either XeTeX or LuaTeX"), polyglossia and unicode-math
 *   (their `\sys_if_engine_luatex:` branches, on fontspec), fontsetup ("Use Unicode-compliant
 *   TeX-engines"), realscripts (fontspec).
 * - LuaTeX only: luacode (`\ifluatex`), lua-ul and emoji (`\sys_if_engine_luatex:F`), luacolor
 *   (`\directlua` undefined), luatexja, luatexja-fontspec, luatexja-preset, luamplib and
 *   luaotfload and luatexbase (their Lua code, through `\directlua`).
 *
 * Packages that run on pdfTeX with less (selnolig warns and carries on) are not listed: such a
 * document works as it is.
 */
const UNICODE_PACKAGES = new Set(['fontspec', 'polyglossia', 'unicode-math', 'fontsetup', 'realscripts', 'luacode', 'lua-ul', 'emoji', 'luacolor', 'luatexja', 'luatexja-fontspec', 'luatexja-preset', 'luamplib', 'luaotfload', 'luatexbase']);
/**
 * Packages that run only under XeTeX, so the document was written for XeLaTeX and is typeset with
 * it: xeCJK, bidi and xepersian (`\sys_if_engine_xetex:F`), mathspec and ucharclasses
 * (`\RequireXeTeX`), xunicode (`\XeTeXpicfile` undefined elsewhere). xltxtra would load fontspec
 * in its place under LuaTeX, with a warning, but was written for XeTeX. Lower case: names are
 * compared so, as a Mac's file system finds them.
 */
const XETEX_PACKAGES = new Set(['xecjk', 'bidi', 'xepersian', 'mathspec', 'ucharclasses', 'xunicode', 'xltxtra']);

/**
 * PSTricks: its drawing is PostScript, which only dvips turns into pages, so a document loading
 * it is typeset with `latex` (DVI, dvips, Ghostscript). `pst-pdf` and `auto-pst-pdf` are the
 * other way, PSTricks under pdfLaTeX (they run latex and dvips themselves through shell escape),
 * so a preamble loading either keeps pdfLaTeX.
 */
const PSTRICKS = /^(?:pstricks(?:-add)?|pst-[a-z0-9-]+)$/;
const PSTRICKS_FOR_PDF = new Set(['pst-pdf', 'auto-pst-pdf']);

/** The package sets, for what a package loads in its turn (main/engine-scan.ts). Lower case. */
export function packageNeed(name: string): 'xetex' | 'unicode' | null {
  const lower = name.toLowerCase();
  return XETEX_PACKAGES.has(lower) ? 'xetex' : UNICODE_PACKAGES.has(lower) ? 'unicode' : null;
}

/** A class or package name that can be a file of the project or of a TeX tree: no folder, nothing odd. */
const LOADABLE = /^[A-Za-z0-9@_+-][A-Za-z0-9@._+-]{0,79}$/;
/** At most this many files of a preamble are read for what they load. */
const MAX_LOADS = 120;

/**
 * What the preamble scan reads, in order: (1) a package loaded, (2) iftex's `\RequireXeTeX`,
 * `\RequireLuaTeX` or `\RequireTUTeX`, (3) a XeTeX primitive (`\XeTeXlinebreaklocale`; the logo
 * `\XeTeX` is not one), (4) a test of the engine (iftex's `\ifxetex`, `\ifPDFTeX`, `\iftutex` and
 * the like, ifpdf's `\ifpdf`, `\ifdefined\XeTeXrevision`, `\ifx\directlua\undefined`), (5) another
 * of TeX's own conditionals, which nests inside a test, (6) `\fi`.
 */
const PREAMBLE_TOKENS = new RegExp(
  [
    String.raw`\\(?:usepackage|RequirePackage(?:WithOptions)?)\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}`,
    String.raw`\\Require(XeTeX|LuaTeX|TUTeX)(?![a-zA-Z@])`,
    String.raw`\\(XeTeX[a-z][a-zA-Z]*)`,
    String.raw`(\\if(?:pdftex|PDFTeX|xetex|XeTeX|luatex|LuaTeX|luahbtex|LuaHBTeX|tutex|TUTeX|pdf)(?![a-zA-Z@])|\\if(?:defined|x)\s*\\(?:XeTeX[a-zA-Z]*|directlua|luatexversion|pdftexversion)(?![a-zA-Z@])|\\ifcsname\s*(?:XeTeX[a-zA-Z]*|directlua|luatexversion|pdftexversion)\s*\\endcsname)`,
    String.raw`\\if(?:x|num|dim|odd|case|defined|csname|cat|true|false|vmode|hmode|mmode|inner|void|hbox|vbox|eof|fontchar)?(?![a-zA-Z@])`,
    String.raw`\\fi(?![a-zA-Z@])`,
  ].join('|'),
  'g',
);

/** The class a preamble names: `\documentclass[…]{name}` (or 2.09's `\documentstyle`). */
const DOCUMENT_CLASS = /\\document(?:class|style)\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}/;

/**
 * What a preamble (comments and verbatim already out) needs of the engine. `unicode`: the first
 * XeTeX-only package or primitive, else the first package of `UNICODE_PACKAGES` or
 * `\RequireLuaTeX`. `dvi`: the first PSTricks package (`PSTRICKS`), unless the preamble also loads
 * one of `PSTRICKS_FOR_PDF`. What stands inside a test of the engine is passed over: such a
 * preamble was written to run under more than one engine, pdfLaTeX among them. Only TeX's own
 * conditionals are counted for nesting, so one of a package's (`\if@twoside`) inside such a test
 * ends it early; that errs towards reading the rest.
 */
function preambleNeeds(preamble: string): Pick<TexFacts, 'unicode' | 'dvi' | 'loads'> {
  let depth = 0;
  let first: string | null = null;
  let xetex: string | null = null;
  let pst: string | null = null;
  let forPdf = false;
  const loads: string[] = [];
  const load = (file: string): void => {
    if (loads.length < MAX_LOADS && !loads.includes(file)) loads.push(file);
  };
  const cls = DOCUMENT_CLASS.exec(preamble)?.[1]?.trim();
  if (cls && LOADABLE.test(cls)) load(`${cls}.cls`);
  for (const m of preamble.matchAll(PREAMBLE_TOKENS)) {
    const [all, packages, required, primitive, engineTest] = m;
    if (engineTest !== undefined) depth++;
    else if (packages === undefined && required === undefined && primitive === undefined) {
      if (all.startsWith('\\fi')) depth = Math.max(0, depth - 1);
      else if (depth > 0) depth++;
    } else if (depth > 0) continue;
    else if (primitive !== undefined) xetex ??= `\\${primitive}`;
    else if (required !== undefined) {
      if (required === 'XeTeX') xetex ??= '\\RequireXeTeX';
      else first ??= `\\Require${required}`;
    } else {
      for (const p of packages!.split(',')) {
        const name = p.trim();
        const lower = name.toLowerCase();
        if (XETEX_PACKAGES.has(lower)) xetex ??= name;
        if (UNICODE_PACKAGES.has(lower)) first ??= name;
        if (PSTRICKS_FOR_PDF.has(lower)) forPdf = true;
        else if (PSTRICKS.test(lower)) pst ??= name;
        if (LOADABLE.test(name)) load(`${name}.sty`);
      }
    }
  }
  return {
    unicode: xetex !== null ? { found: xetex, xetexOnly: true } : first !== null ? { found: first, xetexOnly: false } : null,
    dvi: pst !== null && !forPdf ? { found: pst } : null,
    loads,
  };
}

export function texFacts(text: string): TexFacts {
  const head = text.slice(0, MAGIC_BYTES);
  const root = magicRoot(head);
  const program = magicProgram(head);
  const scanned = text.length > SCAN_CHARS ? text.slice(0, SCAN_CHARS) + '\n' + text.slice(-TAIL_CHARS) : text;

  // Positions: the line's start in `scanned` plus the column in the line as read (comment and
  // inline verbatim taken out), so that a class and \begin{document} on one line keep their order.
  let at = 0;
  let classAt = -1;
  let beginAt = -1;
  let endAt = -1;
  let bye = false;
  let lua: string | undefined;
  let bodyBeforeClass = false;
  let inputBeforeBegin = false;
  let context = false;
  let lastCommandLine = '';
  let verbatim: string | null = null;
  const preamble: string[] = [];
  for (const raw of scanned.split('\n')) {
    const lineAt = at;
    at += raw.length + 1;
    if (verbatim !== null) {
      if (raw.includes(`\\end{${verbatim}}`)) verbatim = null;
      continue;
    }
    const l = withoutInlineVerbatim(uncommented(raw));
    if (l.trim() === '') continue;
    lastCommandLine = l.trim();
    const cls = classAt < 0 ? l.search(CLASS) : -1;
    const begin = beginAt < 0 ? l.search(BEGIN_DOC) : -1;
    if (cls >= 0) {
      if (BODY.test(l.slice(0, cls))) bodyBeforeClass = true;
      classAt = lineAt + cls;
    } else if (classAt < 0 && BODY.test(begin >= 0 ? l.slice(0, begin) : l)) bodyBeforeClass = true;
    if (beginAt < 0 && INPUT.test(begin >= 0 ? l.slice(0, begin) : l)) inputBeforeBegin = true;
    if (beginAt < 0) preamble.push(begin >= 0 ? l.slice(0, begin) : l);
    if (begin >= 0) beginAt = lineAt + begin;
    if (beginAt >= 0) {
      const from = beginAt >= lineAt ? beginAt - lineAt : 0;
      const end = l.slice(from).search(END_DOC);
      if (end >= 0) endAt = lineAt + from + end;
    }
    if (BYE.test(l)) bye = true;
    const lu = lua === undefined ? PLAIN_LUA.exec(l) : null;
    if (lu) lua = lu[1] ?? lu[2];
    if (CONTEXT.test(l)) context = true;
    const v = VERBATIM.exec(l);
    if (v && !l.slice(v.index).includes(`\\end{${v[1]}}`)) verbatim = v[1]!;
  }

  let kind: TexFacts['kind'] = 'part';
  if (classAt >= 0 && beginAt > classAt && !bodyBeforeClass) kind = 'latex';
  else if (classAt < 0 && beginAt >= 0 && endAt > beginAt && inputBeforeBegin) kind = 'latex';
  else if (classAt < 0 && beginAt < 0 && !context && (bye || /^\\end$/.test(lastCommandLine))) kind = 'plain';
  else if (classAt < 0 && context) kind = 'context';
  return { kind, root, program, ...(kind === 'latex' ? preambleNeeds(preamble.join('\n')) : { unicode: null, dvi: null, loads: [] }), ...(kind === 'plain' && lua ? { lua } : {}) };
}

export interface EngineChoice {
  engine: EngineName;
  source: EngineSource;
  /** A `% !TeX program` this does not know, as written; null if there is none. */
  unsupported: string | null;
  /** `source: 'package'` or `'pstricks'`: what in the preamble chose the engine (`fontspec`, `xeCJK`, `\RequireXeTeX`, `pst-node`). */
  found?: string;
}

/**
 * The engine for a document, from the strongest reason to the weakest: its own entry in
 * `.texforge.toml`'s `[engines]` table (`fileEngine`), the project's `[project] engine`, the
 * document's own `% !TeX program` line (TeXShop's `xelatexmk` and its kin are the engine they
 * name), then what the document needs: pdfTeX for plain TeX (LuaTeX for plain TeX that uses it,
 * `TexFacts.lua`), a Unicode engine for a preamble that
 * needs one (`TexFacts.unicode`: XeLaTeX for one written for XeTeX alone, LuaLaTeX for the rest,
 * such as fontspec, polyglossia and unicode-math, which run under either; also when a package or
 * the class the preamble loads needs one, `TexFacts.deep`), `latex` (DVI and dvips) for a preamble
 * loading PSTricks (`TexFacts.dvi`); else pdfLaTeX.
 */
export function engineFor(facts: TexFacts, projectEngine: AskedEngine | undefined, fileEngine?: AskedEngine): EngineChoice {
  if (fileEngine) return { engine: fileEngine, source: 'toml-file', unsupported: null };
  if (projectEngine) return { engine: projectEngine, source: 'toml', unsupported: null };
  let unsupported: string | null = null;
  if (facts.program !== null) {
    const program = facts.program.replace(/^(pdf|lua|xe)latexmk$/, '$1latex');
    if ((ASKED_ENGINES as readonly string[]).includes(program)) return { engine: program as AskedEngine, source: 'magic', unsupported: null };
    unsupported = facts.program;
  }
  if (facts.kind === 'plain') return facts.lua ? { engine: 'luatex', source: 'plain', unsupported, found: facts.lua } : { engine: 'pdftex', source: 'plain', unsupported };
  if (facts.kind === 'context') return { engine: 'context', source: 'context', unsupported };
  const unicode = unicodeNeed(facts);
  if (unicode) return { engine: unicode.xetexOnly ? 'xelatex' : 'lualatex', source: 'package', unsupported, found: unicode.found };
  if (facts.dvi) return { engine: 'latex', source: 'pstricks', unsupported, found: facts.dvi.found };
  return { engine: 'pdflatex', source: 'default', unsupported };
}

/**
 * What the document needs of a Unicode engine: from the preamble itself (`unicode`) or from the
 * files it loads (`deep`). A need for XeTeX wins over one for LuaTeX or either, wherever it is
 * found (such a document runs only under XeTeX); otherwise the preamble's own reason comes first.
 */
function unicodeNeed(facts: TexFacts): { found: string; xetexOnly: boolean } | null {
  const own = facts.unicode;
  const deep = facts.deep ?? null;
  if (own?.xetexOnly) return own;
  if (deep?.xetexOnly) return deep;
  return own ?? deep;
}

/**
 * Whether what the preamble's class and packages need (`TexFacts.deep`, read by main) can change
 * the engine `engineFor` gives without `.texforge.toml`: a LaTeX document that loads something,
 * with no `% !TeX program` line it takes, whose own preamble does not already ask for XeTeX.
 */
export function wantsDeep(facts: TexFacts): boolean {
  return facts.kind === 'latex' && facts.deep === undefined && facts.loads.length > 0 && !facts.unicode?.xetexOnly && engineFor(facts, undefined).source !== 'magic';
}

/** The engine for `file`, a document of the project, from what `.texforge.toml` asks for. */
export function engineForFile(facts: TexFacts, asked: AskedEngines, file: string | null): EngineChoice {
  return engineFor(facts, asked.project, file === null ? undefined : fileEngine(asked, file));
}

/**
 * A project path as the file system compares it: a Mac's disk (APFS, HFS+) usually ignores case
 * and Unicode normalisation, as file-ops.ts does when it renames.
 */
export function pathKey(file: string): string {
  return file.normalize('NFC').toLowerCase();
}

/** `.texforge.toml`'s `[engines]` entry for `file`, if it has one. */
export function fileEngine(asked: AskedEngines, file: string): AskedEngine | undefined {
  const key = pathKey(file);
  for (const [f, e] of Object.entries(asked.files)) if (pathKey(f) === key) return e;
  return undefined;
}

/**
 * A key of `.texforge.toml`'s `[engines]` table: the path of a document from the project's top
 * folder, with `/`. `./` and repeated slashes are taken out; refused (with why, for a warning): an
 * empty path, an absolute one, one with `..` or a backslash, and a file TeX does not typeset as a document.
 */
export function engineKey(raw: string): { ok: true; file: string } | { ok: false; why: string } {
  if (raw.includes('\\')) return { ok: false, why: 'has a “\\”: write the path with “/”' };
  if (raw.startsWith('/') || raw.startsWith('~') || /^[A-Za-z]:/.test(raw)) return { ok: false, why: 'is not a path from the project’s folder' };
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) return { ok: false, why: 'has “..”: write the path from the project’s folder' };
  const file = parts.join('/');
  if (file === '') return { ok: false, why: 'is not a file name' };
  if (!isTexSource(file)) return { ok: false, why: 'is not a .tex file' };
  return { ok: true, file };
}

/** An engine choice as ProjectInfo says it. */
export function engineInfo(e: EngineChoice): Pick<ProjectInfo, 'engine' | 'engineSource' | 'engineFound'> {
  return { engine: e.engine, engineSource: e.source, ...(e.found ? { engineFound: e.found } : {}) };
}

/** `% !TeX root = …` resolved from the folder of `file` (project paths with `/`); null if it leaves the project. */
export function resolveRoot(file: string, root: string): string | null {
  if (root.startsWith('/') || /^[A-Za-z]:/.test(root)) return null;
  const parts = file.split('/').slice(0, -1);
  for (const p of root.replace(/\\/g, '/').split('/')) {
    if (p === '' || p === '.') continue;
    if (p === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(p);
  }
  return parts.join('/');
}

/** Files that may be typeset: what TeX itself reads as a document. */
export function isTexSource(file: string): boolean {
  return /\.(?:tex|ltx)$/i.test(file);
}
