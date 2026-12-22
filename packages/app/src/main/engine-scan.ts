/**
 * What the class and packages a preamble loads need of the engine, found by reading them
 * (shared/standalone.ts `TexFacts.deep`). The preamble scan sees `\usepackage{luacas}` but not
 * that luacas stops on any engine but LuaTeX, nor that a class loads fontspec itself; this reads
 * each file the preamble loads, from the project's folder or the TeX trees (as kpathsea finds
 * it: the document's folder, then the trees' `tex/latex`, `tex/generic`, `tex`), and the files
 * those load in turn, to `MAX_DEPTH` files deep.
 *
 * A file needs LuaTeX when, outside any condition, it loads fontspec, luacode, luatexbase,
 * luaotfload, luacolor or another package of standalone.ts's sets, uses `\directlua`, or says
 * `\RequireLuaTeX`; or when it stops with an error under a test of the engine on any engine but
 * LuaTeX (`\ifluatex … \else \PackageError…`, expl3's `\sys_if_engine_luatex:F`). It needs XeTeX
 * on `\RequireXeTeX`, a XeTeX primitive (`\XeTeXinterchartoks`), a package of the XeTeX set, or an
 * error on any engine but XeTeX. What stands inside another condition, a group or a definition
 * is passed over: it may never run. A need for XeTeX wins, as in the preamble.
 *
 * Fast, and never in the window's way: every read is asynchronous, a tree's `ls-R` is parsed once
 * (in slices, giving way between them) for its `.sty` and `.cls` files only, and each file's
 * reading is kept by its path and modification time.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { dataLayout, findTexLive, nodeHost } from '@texforge/texdist';
import { packageNeed } from '../shared/standalone.ts';

/** What one file's own text says: what in it needs LuaTeX (or either Unicode engine), or XeTeX, and what it loads. */
export interface SourceScan {
  lua: string | null;
  xetex: string | null;
  /** The files it loads outside any condition, in order: `name.sty`, `name.cls`. */
  loads: string[];
}

/** The need of a preamble: the class or package it names through which a Unicode engine is needed. */
export interface PackageNeed {
  found: string;
  xetexOnly: boolean;
}

/** The preamble's file, the files it loads, and theirs: three files deep. */
export const MAX_DEPTH = 3;
/** A file larger than this is read only so far (the big ones are code, not loading). */
const MAX_READ = 512 * 1024;
/** Files read for one document at most. */
const MAX_FILES = 400;
/** A file's reading, its tree's index and the project's listing are trusted this long before being checked again. */
const FRESH_MS = 3000;

const LOADERS: Readonly<Record<string, 'sty' | 'cls'>> = { RequirePackage: 'sty', RequirePackageWithOptions: 'sty', usepackage: 'sty', LoadClass: 'cls', LoadClassWithOptions: 'cls' };
const ERRORS = /^(?:PackageError|ClassError|@PackageError|@latex@error|errmessage|GenericError|msg_(?:fatal|critical|error):[nNVvexoc]+)$/;
/** Tests of the engine that iftex (and ifluatex, ifxetex) define: the engine, true on it. */
const ENGINE_IFS: Readonly<Record<string, Engine>> = {
  ifluatex: 'lua', ifLuaTeX: 'lua', ifluahbtex: 'lua', ifLuaHBTeX: 'lua',
  ifxetex: 'xe', ifXeTeX: 'xe',
  iftutex: 'tu', ifTUTeX: 'tu',
  ifpdftex: 'pdf', ifPDFTeX: 'pdf',
};
/** etoolbox's and ifthen's tests, which take arguments and end with no `\fi`. */
const MACRO_IFS = /^if(?:thenelse|toggle|bool|boolexpr|boolexpe|blank|str[a-z]+|num[a-z]+|dim[a-z]+|def(?!ined$)[a-z]*|undef|cs(?!name$)[a-z]+|inlist[a-z]*|patchable|rmnum|ltx[a-z]+)$/;
/** Commands whose next control sequence is a name being made or shown, not run. */
const DEFINERS = /^(?:newif|def|gdef|edef|xdef|providecommand|newcommand|renewcommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|string|noexpand|meaning|show|chardef|mathchardef|countdef|dimendef|skipdef|toksdef|new(?:count|dimen|skip|toks|box|length|read|write|muskip))$/;
/** `\let` and its kin: a name being made, then the value it takes (which runs nothing, but says what the code expects). */
const LETS = /^(?:let|glet|cs_(?:new|set|gset)_eq:(?:NN|cN|Nc|cc))$/;
/** Prefixes that leave the next command as it is. */
const PREFIXES = new Set(['global', 'long', 'protected', 'outer', 'expandafter']);

type Engine = 'lua' | 'xe' | 'tu' | 'pdf';

/** A conditional open at this point: a test of the engine (true on it, or on the others: `positive`), or another. */
interface Frame {
  engine: Engine | null;
  positive: boolean;
  inElse: boolean;
  /** The group depth it was opened at: it ends with its group, and only a `\fi` or `\else` at that depth is its own. */
  depth: number;
}

/** XeTeX's own primitives (XeTeX's reference, by family), not a macro that happens to start with `\XeTeX` (`\XeTeXpar`, a logo). */
const XETEX_PRIMITIVE = /^(?:XeTeX(?:version|revision|count[a-z]+|feature[a-z]+|isexclusivefeature|selector[a-z]+|isdefaultselector|variation[a-z]*|OT[a-z]+|glyph[a-z]*|charglyph|fonttype|firstfontchar|lastfontchar|math[a-z]+|delcode[a-z]*|radical|extmath[a-z]+|charclass|interchar[a-z]+|dashbreakstate|linebreak[a-z]+|upwardsmode|useglyphmetrics|input[a-z]+|defaultencoding|tracingfonts|picfile|pdffile|pdfpagecount|generateactualtext|hyphenatablelength|interwordspaceshaping|protrudechars|find[a-z]+)|newXeTeXintercharclass)$/;

/** A primitive a test of the engine looks at: which engine has it (`tu`: XeTeX's and LuaTeX's both). */
function primitiveEngine(name: string): Engine | null {
  if (/^(?:directlua|latelua|luatexversion|luatexrevision|luatexbanner|luafunction|luaescapestring|pdfvariable|pdfextension|pdffeedback|lastsavedimageresourcepages|saveimageresource|useimageresource|savecatcodetable|initcatcodetable)$/.test(name)) return 'lua';
  if (/^(?:Uchar|Ucharcat|Umathcode|Umathchar|Umathchardef|Udelcode|Uradical)$/.test(name)) return 'tu';
  if (XETEX_PRIMITIVE.test(name)) return 'xe';
  if (/^pdftex(?:version|revision|banner)$/.test(name)) return 'pdf';
  return null;
}

/** Whether pdfTeX takes the branches the open engine tests are in. */
function onPdfTeX(stack: readonly Frame[]): boolean {
  return stack.every((f) => (f.engine === 'pdf' ? f.positive !== f.inElse : f.positive === f.inElse));
}

/** A line without its comment (from the first `%` that is not escaped). */
function uncommented(line: string): string {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') i++;
    else if (c === '%') return line.slice(0, i);
  }
  return line;
}

/** The end (after the closing brace) of the balanced group starting at the first `{` at or after `from`, or -1. */
function groupEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  if (text[i] !== '{') return -1;
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

const HAS_ERROR = /\\(?:PackageError|ClassError|@PackageError|@latex@error|errmessage|GenericError|msg_(?:fatal|critical|error):[nNVvexoc]+)(?![A-Za-z@_:])/;
const TOKEN = /\\([A-Za-z@_:]+|[^A-Za-z@_:])|([{}])/g;
const IFX_OPERAND = String.raw`\s*(?:\\csname\s*([A-Za-z@]*)\s*\\endcsname|\\([A-Za-z@_:]+)|\\.|[^\\\s{}])`;
const IFX = new RegExp(`^${IFX_OPERAND}${IFX_OPERAND}`);
const IFDEFINED = /^\s*\\([A-Za-z@_:]+)/;
const IFCSNAME = /^\s*([A-Za-z@]+)\s*\\endcsname/;
const CSNAME_IF = /^\s*if[^\\\s{}]*\s*\\endcsname/;
const LOAD_ARGS = /^\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}/;
const SYS_ENGINE = /^sys_if_engine_(luatex|xetex|pdftex|opentype):(TF|T|F)$/;

/**
 * Read one file's text (a `.sty` or `.cls`) for what it needs of the engine and what it loads.
 * Pure: a judgement from the text, not a run.
 */
export function sourceNeeds(source: string): SourceScan {
  const text = source.split(/\r?\n/).map(uncommented).join('\n');
  const out: SourceScan = { lua: null, xetex: null, loads: [] };
  const need = (e: Engine, why: string): void => {
    if (e === 'xe') out.xetex ??= why;
    else out.lua ??= why;
  };
  const stack: Frame[] = [];
  let depth = 0;
  /** Control sequences still to pass over as names (after `\def`, `\let`…). */
  let skip = 0;
  /** The next control sequence is the value of a `\let`: never a condition, but a primitive there counts. */
  let value = false;
  let negate = false;
  /** An `\endinput` stood under a test this does not read: what follows may run on some engines only. */
  let guarded = false;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m !== null; m = TOKEN.exec(text)) {
    if (m[2] === '{') {
      depth++;
      continue;
    }
    if (m[2] === '}') {
      depth = Math.max(0, depth - 1);
      while (stack.length > 0 && stack[stack.length - 1]!.depth > depth) stack.pop();
      continue;
    }
    const name = m[1]!;
    const after = TOKEN.lastIndex;
    if (!/^[A-Za-z@_:]/.test(name)) continue;
    if (skip > 0) {
      skip--;
      continue;
    }
    const isValue = value;
    value = false;
    const top = stack.length === 0 && depth === 0;
    if (!isValue && PREFIXES.has(name)) continue;
    if (isValue) {
      // `\cs_new_eq:NN \xetex_charclass:D \XeTeXcharclass`: code written for XeTeX alone
      if (top && !guarded && primitiveEngine(name) === 'xe' && !/^XeTeX(?:revision|version)$/.test(name)) need('xe', `\\${name}`);
      continue;
    }
    if (DEFINERS.test(name)) {
      skip = 1;
      continue;
    }
    if (LETS.test(name)) {
      skip = 1;
      value = true;
      continue;
    }
    // expl3: an argument of type N is a name, passed over (`\cs_if_exist:NTF \directlua`)
    const sig = /^[A-Za-z@_]+:([A-Za-z]+)$/.exec(name)?.[1];
    const open = stack[stack.length - 1];
    if (name === 'fi' || name === 'fi:') {
      if (open && open.depth === depth) stack.pop();
      continue;
    }
    if (name === 'else' || name === 'else:') {
      // with no test open here, one was missed (`\csname if@x\endcsname` and the like): what
      // follows is a branch of a test this does not know, to its `\fi`
      if (open && open.depth === depth) open.inElse = true;
      else stack.push({ engine: null, positive: true, inElse: true, depth });
      continue;
    }
    if (name === 'csname') {
      // `\csname if@ptxcd@T1\endcsname`: a test called by its name
      const c = CSNAME_IF.exec(text.slice(after, after + 120));
      if (c) {
        TOKEN.lastIndex = after + c[0].length;
        stack.push({ engine: null, positive: true, inElse: false, depth });
      }
      continue;
    }
    if (name === 'unless') {
      negate = true;
      continue;
    }
    if (MACRO_IFS.test(name)) {
      // etoolbox's `\ifdef\directlua{…}{…}`: the name is looked at, the branches are groups
      skip = 1;
      continue;
    }
    if (name.startsWith('if') && !/^\s*\{/.test(text.slice(after, after + 40))) {
      let engine: Engine | null = ENGINE_IFS[name] ?? null;
      let positive = true;
      const rest = text.slice(after, after + 200);
      if (name === 'ifx') {
        const x = IFX.exec(rest);
        if (x) {
          TOKEN.lastIndex = after + x[0].length;
          const first = x[1] ?? x[2];
          const second = x[3] ?? x[4];
          const e = first !== undefined ? primitiveEngine(first) : null;
          if (e && second !== undefined && /^(?:@?undefined|relax)$/.test(second)) {
            engine = e;
            positive = false;
          }
        }
      } else if (name === 'ifdefined') {
        const d = IFDEFINED.exec(rest);
        if (d) {
          TOKEN.lastIndex = after + d[0].length;
          engine = primitiveEngine(d[1]!);
        }
      } else if (name === 'ifcsname') {
        const c = IFCSNAME.exec(rest);
        if (c) {
          TOKEN.lastIndex = after + c[0].length;
          engine = primitiveEngine(c[1]!);
        }
      }
      if (negate) positive = !positive;
      negate = false;
      stack.push({ engine, positive, inElse: false, depth });
      continue;
    }
    negate = false;
    const sys = SYS_ENGINE.exec(name);
    if (sys) {
      // expl3's test of the engine: its branches are the groups that follow
      const e: Engine = sys[1] === 'luatex' ? 'lua' : sys[1] === 'xetex' ? 'xe' : sys[1] === 'pdftex' ? 'pdf' : 'tu';
      const g1 = groupEnd(text, after);
      const g2 = sys[2] === 'TF' && g1 > 0 ? groupEnd(text, g1) : -1;
      // the branch that runs on pdfTeX: the false one, unless the test is for pdfTeX
      const onPdf = e === 'pdf' ? (sys[2] === 'F' ? null : [after, g1]) : sys[2] === 'F' ? [after, g1] : sys[2] === 'TF' ? [g1, g2] : null;
      if (top && onPdf && onPdf[0]! > 0 && onPdf[1]! > 0 && HAS_ERROR.test(text.slice(onPdf[0], onPdf[1]))) need(e === 'xe' ? 'xe' : 'lua', `\\${name}`);
      continue;
    }
    if (name === 'endinput' && !top) {
      // the file ends early under a condition: on pdfTeX (nothing after runs there), or under a
      // test this does not read (what follows may be for some engines only)
      if (depth === 0 && stack.every((f) => f.engine !== null) && onPdfTeX(stack)) break;
      if (depth === 0 && stack.some((f) => f.engine === null)) guarded = true;
      continue;
    }
    if (ERRORS.test(name) && stack.length > 0 && stack.every((f) => f.engine !== null && f.depth === 0)) {
      // an error on pdfTeX's way through the engine tests: which engines avoid it
      if (onPdfTeX(stack)) {
        const engines = new Set(stack.map((f) => f.engine));
        need(engines.has('xe') && !engines.has('lua') && !engines.has('tu') && !engines.has('pdf') ? 'xe' : 'lua', `an error unless ${engines.has('xe') && engines.size === 1 ? 'XeTeX' : 'LuaTeX'}`);
      }
      continue;
    }
    if (sig !== undefined && /^N/.test(sig)) {
      skip = /^N+/.exec(sig)![0].length;
      continue;
    }
    if (!top) continue;
    const kind = LOADERS[name];
    if (kind) {
      const a = LOAD_ARGS.exec(text.slice(after, after + 2000));
      if (a) {
        TOKEN.lastIndex = after + a[0].length;
        for (const raw of a[1]!.split(',')) {
          const n = raw.trim();
          if (/^[A-Za-z0-9@_+-][A-Za-z0-9@._+-]{0,79}$/.test(n) && !out.loads.includes(`${n}.${kind}`)) out.loads.push(`${n}.${kind}`);
        }
      }
      continue;
    }
    if (name === 'RequireXeTeX') need('xe', '\\RequireXeTeX');
    else if (name === 'RequireLuaTeX' || name === 'RequireLuaHBTeX' || name === 'RequireTUTeX') need('lua', `\\${name}`);
    else if (name === 'endinput') break;
    else if (!guarded) {
      const e = primitiveEngine(name);
      if (e === 'lua' && (name === 'directlua' || name === 'latelua')) need('lua', `\\${name}`);
      else if (e === 'xe' && name !== 'XeTeXrevision' && name !== 'XeTeXversion') need('xe', `\\${name}`);
    }
  }
  return out;
}

/** A tree to look in, as kpathsea does: with its `ls-R`, or walked when it has none. */
export interface SearchTree {
  path: string;
  hasLsR: boolean;
}

interface TreeIndex {
  /** `ls-R`'s time when read (0 when walked). */
  stamp: number;
  checked: number;
  /** `name.sty` / `name.cls` → tree-relative folders under `tex/`, best first. */
  files: Map<string, string[]>;
}

/** Folders in kpathsea's order for LaTeX's inputs: `tex/latex//`, `tex/generic//`, then the rest of `tex//`. */
function rank(dir: string): number {
  return dir === 'tex/latex' || dir.startsWith('tex/latex/') ? 0 : dir === 'tex/generic' || dir.startsWith('tex/generic/') ? 1 : 2;
}

function addFile(files: Map<string, string[]>, name: string, dir: string): void {
  const list = files.get(name);
  if (!list) files.set(name, [dir]);
  else if (rank(dir) < rank(list[0]!)) list.unshift(dir);
  else list.push(dir);
}

export const giveWay = (): Promise<void> => new Promise((r) => setImmediate(r));

/** A tree's `ls-R`, its `.sty` and `.cls` files under `tex/`, parsed in slices. */
export async function indexLsR(text: string): Promise<Map<string, string[]>> {
  const files = new Map<string, string[]>();
  let dir: string | null = null;
  let at = 0;
  let n = 0;
  while (at < text.length) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    let line = text.slice(at, end);
    at = end + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (++n % 20000 === 0) await giveWay();
    if (line.endsWith(':') && (line.startsWith('./') || line.startsWith('/'))) {
      const d = line.slice(0, -1).replace(/^\.\//, '').replace(/\/+$/, '');
      dir = (d === 'tex' || d.startsWith('tex/')) && !d.split('/').some((s) => s.startsWith('.')) ? d : null;
      continue;
    }
    if (dir !== null && (line.endsWith('.sty') || line.endsWith('.cls'))) addFile(files, line, dir);
  }
  return files;
}

/** A tree without `ls-R`: its `tex/` folder walked (a home tree is small), at most `limit` entries. */
export async function indexWalk(root: string, limit = 20000): Promise<Map<string, string[]>> {
  const files = new Map<string, string[]>();
  let seen = 0;
  const visit = async (rel: string): Promise<void> => {
    let ents;
    try {
      ents = await readdir(path.join(root, ...rel.split('/')), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (++seen > limit) return;
      if (e.isDirectory() && !e.name.startsWith('.')) await visit(`${rel}/${e.name}`);
      else if (e.isFile() && (e.name.endsWith('.sty') || e.name.endsWith('.cls'))) addFile(files, e.name, rel);
    }
  };
  await visit('tex');
  return files;
}

export interface EngineScannerOptions {
  /** The trees, in kpathsea's order. Default: TeX Live's (found as the session finds it) and the per-user tree. */
  trees?: () => SearchTree[];
  /** The data folder holding the per-user tree (the default trees). */
  dataDir?: string;
  now?: () => number;
}

interface FileEntry {
  mtime: number;
  size: number;
  checked: number;
  scan: SourceScan;
}

/** The TeX Live trees and the per-user tree, without running anything (as Report a Problem finds them). */
export function defaultTrees(dataDir: string | undefined): SearchTree[] {
  const host = nodeHost({ allowRun: false });
  const out: SearchTree[] = [];
  const user = dataLayout(host, dataDir).userTree;
  out.push({ path: user, hasLsR: true });
  try {
    const d = findTexLive(host);
    if (d.kind === 'texlive') for (const t of d.texlive.trees) out.push({ path: t.path, hasLsR: t.hasLsR });
    else if (d.kind === 'settings-tree') out.push({ path: d.path, hasLsR: true });
    // MiKTeX's roots have no ls-R (texdist makes its own for the engines): walked.
    else if (d.kind === 'miktex') for (const r of d.miktex.roots) out.push({ path: r.path, hasLsR: false });
  } catch {
    // no TeX installation: only the project's own files are read
  }
  return out;
}

/** Reads the files a preamble loads; one for the application (main.ts), kept for its life. */
export class EngineScanner {
  readonly #o: EngineScannerOptions;
  #trees: SearchTree[] | null = null;
  readonly #indexes = new Map<string, Promise<TreeIndex | null>>();
  readonly #files = new Map<string, FileEntry>();
  /** Folders of a project: their `.sty` and `.cls` files. */
  readonly #folders = new Map<string, { checked: number; names: Map<string, string> }>();
  /** One answer per document and preamble at a time, and for `FRESH_MS` after. */
  readonly #answers = new Map<string, { at: number; answer: Promise<PackageNeed | null> }>();

  constructor(options: EngineScannerOptions = {}) {
    this.#o = options;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  /** The data folder of the per-user tree (main.ts, before the first project opens). */
  configure(options: { dataDir?: string }): void {
    if (options.dataDir !== undefined) this.#o.dataDir = options.dataDir;
    this.#trees = null;
    this.#indexes.clear();
  }

  /**
   * What the files `loads` (the preamble's class and packages, `TexFacts.loads`) of the document
   * `doc` (a path in the project `root`) need: the first of them through which XeTeX is needed,
   * else the first through which LuaTeX is; null when none is. Never throws.
   */
  needs(root: string, doc: string, loads: readonly string[]): Promise<PackageNeed | null> {
    const key = `${root}\n${doc}\n${loads.join(',')}`;
    const now = this.#now();
    const kept = this.#answers.get(key);
    if (kept && now - kept.at < FRESH_MS) return kept.answer;
    const answer = this.#needs(root, doc, loads).catch(() => null);
    this.#answers.set(key, { at: now, answer });
    if (this.#answers.size > 64) for (const [k, v] of this.#answers) if (now - v.at >= FRESH_MS) this.#answers.delete(k);
    return answer;
  }

  async #needs(root: string, doc: string, loads: readonly string[]): Promise<PackageNeed | null> {
    const docDir = path.posix.dirname(doc) === '.' ? '' : path.posix.dirname(doc);
    const folders = docDir === '' ? [root] : [path.join(root, ...docDir.split('/')), root];
    const done = new Map<string, { depth: number; need: { lua: string | null; xetex: string | null } }>();
    const budget = { files: 0 };
    let lua: string | null = null;
    for (const file of loads) {
      const n = await this.#fileNeed(file, 1, folders, done, new Set(), budget);
      const name = file.replace(/\.(?:sty|cls)$/, '');
      if (n.xetex) return { found: name, xetexOnly: true };
      if (n.lua) lua ??= name;
    }
    return lua === null ? null : { found: lua, xetexOnly: false };
  }

  /** What `file` needs, with what it loads, to `MAX_DEPTH`. */
  async #fileNeed(
    file: string,
    depth: number,
    folders: string[],
    done: Map<string, { depth: number; need: { lua: string | null; xetex: string | null } }>,
    chain: Set<string>,
    budget: { files: number },
  ): Promise<{ lua: string | null; xetex: string | null }> {
    const none = { lua: null, xetex: null };
    const p = await this.#find(file, folders);
    if (p === null || chain.has(p)) return none;
    const was = done.get(p);
    if (was && was.depth <= depth) return was.need;
    if (++budget.files > MAX_FILES) return none;
    const scan = await this.#scan(p);
    if (scan === null) return none;
    const need = { lua: scan.lua, xetex: scan.xetex };
    chain.add(p);
    for (const child of scan.loads) {
      if (need.xetex) break;
      const sets = packageNeed(child.replace(/\.(?:sty|cls)$/, ''));
      if (sets === 'xetex') need.xetex = child;
      else if (sets === 'unicode') need.lua ??= child;
      else if (depth < MAX_DEPTH) {
        const n = await this.#fileNeed(child, depth + 1, folders, done, chain, budget);
        if (n.xetex) need.xetex = child;
        else if (n.lua) need.lua ??= child;
      }
    }
    chain.delete(p);
    done.set(p, { depth, need });
    return need;
  }

  /** Where TeX would find `file`: the document's folder, the project's, then the trees. */
  async #find(file: string, folders: string[]): Promise<string | null> {
    for (const f of folders) {
      const own = (await this.#folder(f)).get(file.toLowerCase());
      if (own) return path.join(f, own);
    }
    for (const t of this.#treeList()) {
      const index = await this.#index(t);
      const dirs = index?.files.get(file);
      if (dirs && dirs.length > 0) return path.join(t.path, ...dirs[0]!.split('/'), file);
    }
    return null;
  }

  /** The `.sty` and `.cls` files directly in a project folder, by lower-case name (a Mac's disk ignores case). */
  async #folder(dir: string): Promise<Map<string, string>> {
    const now = this.#now();
    const kept = this.#folders.get(dir);
    if (kept && now - kept.checked < FRESH_MS) return kept.names;
    const names = new Map<string, string>();
    try {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if ((e.isFile() || e.isSymbolicLink()) && /\.(?:sty|cls)$/i.test(e.name)) names.set(e.name.toLowerCase(), e.name);
      }
    } catch {
      // not a folder: nothing there
    }
    this.#folders.set(dir, { checked: now, names });
    if (this.#folders.size > 64) for (const [k, v] of this.#folders) if (now - v.checked >= FRESH_MS) this.#folders.delete(k);
    return names;
  }

  #treeList(): SearchTree[] {
    return (this.#trees ??= this.#o.trees ? this.#o.trees() : defaultTrees(this.#o.dataDir));
  }

  /** A tree's index of `.sty` and `.cls` files: made once, again when its `ls-R` changes. */
  async #index(t: SearchTree): Promise<TreeIndex | null> {
    const kept = this.#indexes.get(t.path);
    if (kept) {
      const i = await kept;
      const now = this.#now();
      if (!i || now - i.checked < FRESH_MS) return i;
      i.checked = now;
      const stamp = t.hasLsR ? await stat(path.join(t.path, 'ls-R')).then((s) => s.mtimeMs, () => -1) : 0;
      if (stamp === i.stamp) return i;
    }
    const made = this.#makeIndex(t);
    this.#indexes.set(t.path, made);
    return made;
  }

  async #makeIndex(t: SearchTree): Promise<TreeIndex | null> {
    const now = this.#now();
    if (!t.hasLsR) return { stamp: 0, checked: now, files: await indexWalk(t.path) };
    const lsr = path.join(t.path, 'ls-R');
    try {
      const s = await stat(lsr);
      return { stamp: s.mtimeMs, checked: now, files: await indexLsR(await readFile(lsr, 'latin1')) };
    } catch {
      return null;
    }
  }

  /** A file's reading, kept by path and modification time. */
  async #scan(p: string): Promise<SourceScan | null> {
    const now = this.#now();
    const kept = this.#files.get(p);
    if (kept && now - kept.checked < FRESH_MS) return kept.scan;
    let s;
    try {
      s = await stat(p);
    } catch {
      this.#files.delete(p);
      return null;
    }
    if (kept && kept.mtime === s.mtimeMs && kept.size === s.size) {
      kept.checked = now;
      return kept.scan;
    }
    let text: string;
    try {
      const bytes = await readFile(p);
      text = bytes.subarray(0, MAX_READ).toString('latin1');
    } catch {
      return null;
    }
    const scan = sourceNeeds(text);
    this.#files.set(p, { mtime: s.mtimeMs, size: s.size, checked: now, scan });
    return scan;
  }
}

/** The application's scanner (main.ts configures its data folder). */
export const engineScanner = new EngineScanner();
