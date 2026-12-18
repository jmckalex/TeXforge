/**
 * latexminted, answered in-process (docs/17 §2): the commands minted 3 runs through shell escape
 * (`latexminted <command> --timestamp <T> [--debug] <md5>`), ported from latexminted 0.6.0's
 * Python over a small file interface, with codehl's tokenizer in place of Pygments' lexers and
 * Pygments' own LaTeX output (latex.ts).
 *
 * Files are named as TeX names them: relative to the job's directory (minted's `_<md5>.*.minted`
 * and its cache directory, `_minted/`), or as `\inputminted` was given them. The caller decides
 * what may be read and where writes go (texdist's shell-escape runner: the overlay).
 *
 * What differs from latexminted: no Python is run, so a custom lexer (`lexer=file.py`) is refused,
 * and a lexer Pygments has but TeXforge does not is highlighted as plain text with a warning; the
 * Pygments lexer options (`funcnamehighlighting`, `python3`, `startinline`, `stripall`, `stripnl`)
 * are accepted and do nothing.
 *
 * Licence: a modified version (a translation into TypeScript) of latexminted 0.6.0, Copyright (c)
 * 2024 Geoffrey M. Poore, under the LaTeX Project Public License 1.3c or later; the changes are the
 * ones above. This version is TeXforge's, not its author's: report a problem with it to TeXforge,
 * not to latexminted's maintainer, who does not support it. The unmodified latexminted is on CTAN,
 * https://ctan.org/pkg/latexminted. NOTICES has the original's notice.
 */

import { languageForPygments, type Language } from './languages.ts';
import { embedEscapes, formatLatex, isIn, styleDefs, type Token } from './latex.ts';
import { LEXER_ALIASES } from './pygments-data.ts';
import { loadPydata, type PyDict } from './pydata.ts';
import { tokenize } from './tokenize.ts';

/** The version minted is told (it requires at least 0.6.0). */
export const LATEXMINTED_VERSION = '0.6.0';

export interface MintedFiles {
  /** A file's bytes, or null if there is none (or it may not be read). */
  read(path: string): Uint8Array | null;
  write(path: string, text: string): void;
  /** Remove a file if it exists. */
  remove(path: string): void;
  /** The names of the files in a directory (`''`: the job's), or null if there is none. */
  list(dir: string): string[] | null;
  /** The MD5 of bytes, in hexadecimal. */
  md5(data: Uint8Array): string;
  /** Where kpathsea finds a file by name (for `\inputminted` of a file in a tree), or null. */
  find?(name: string): string | null;
}

export interface MintedRun {
  status: number;
  /** What the program printed (only for `--version` and errors in the arguments). */
  stdout: string;
}

const PYGMENTS_LEXERS = new Set(LEXER_ALIASES.split(' '));
const PLAIN_LEXERS = new Set(['text', 'plain', 'output', 'txt', 'none', 'nil']);

// ------------------------------------------------------------------------------- messages

class Messages {
  readonly warnings: string[] = [];
  readonly errors: string[] = [];
  readonly errlogs: string[] = [];
  readonly messageFile: string;
  readonly errlogFile: string;
  #context: PyDict | null = null;

  constructor(md5: string) {
    this.messageFile = `_${md5}.message.minted`;
    this.errlogFile = `_${md5}.errlog.minted`;
  }

  setContext(data: PyDict | null = null): void {
    this.#context = data;
  }

  #add(message: string, latex: boolean): string {
    const c = this.#context;
    if (c === null) return latex ? message : `${'='.repeat(80)}\n\n${message}`;
    let path = str(c, 'currentfilepath');
    if (path) {
      if (!path.startsWith('/') && !path.startsWith('.')) path = `./${path}`;
      if (!path.endsWith('/')) path += '/';
    } else path = './';
    let name = str(c, 'currentfile');
    if (!name) {
      name = str(c, 'jobname');
      if ((name.startsWith('"') && name.endsWith('"')) || (name.startsWith("'") && name.endsWith("'"))) name = name.slice(1, -1);
    }
    const number = str(c, 'inputlineno');
    if (latex) return `^^J => \\detokenize{${path}${name}:${number}:} ${message}`;
    return `${'='.repeat(80)}\n${path}${name}:${number}\n${'-'.repeat(80)}\n${message}`;
  }

  warning(m: string): void {
    this.warnings.push(this.#add(m, true));
  }
  error(m: string): void {
    this.errors.push(this.#add(m, true));
  }
  errlog(m: string): void {
    this.errlogs.push(this.#add(m.endsWith('\n') ? m : m + '\n', false));
  }
  hasErrors(): boolean {
    return this.errors.length > 0;
  }

  communicate(files: MintedFiles): void {
    const lines: string[] = [];
    if (this.warnings.length) {
      lines.push('\\def\\minted@exec@warning{%');
      for (const m of this.warnings) lines.push(`  \\minted@warning{${m}}%`);
      lines.push('}%');
    }
    if (this.errors.length) {
      lines.push('\\def\\minted@exec@error{%');
      for (const m of this.errors) lines.push(`  \\minted@error{${m}}%`);
      lines.push('}%');
    }
    if (lines.length) files.write(this.messageFile, lines.join('\n'));
    if (this.errlogs.length) {
      let text = this.errlogs.join('\n');
      if (!text.endsWith('\n')) text += '\n';
      if (!text.endsWith('\n\n')) text += '\n';
      const old = files.read(this.errlogFile);
      files.write(this.errlogFile, (old ? new TextDecoder().decode(old) : '') + text);
    }
  }
}

function str(d: PyDict, k: string): string {
  const v = d[k];
  return typeof v === 'string' ? v : '';
}

// ------------------------------------------------------------------------------- cleaning

const ALL_ROLES = ['config', 'data', 'errlog', 'highlight', 'message', 'style'];

function cleanTemp(files: MintedFiles, md5: string, roles: readonly string[], keepDebugData = false): void {
  for (const role of roles) files.remove(`_${md5}.${role}.minted`);
  for (let n = 1; n <= 100 && !keepDebugData; n++) {
    const p = `_${md5}_${n}.data.minted`;
    if (files.read(p) === null) break;
    files.remove(p);
  }
}

function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
}

function dateOf(ts: string): number {
  return Date.UTC(Number(ts.slice(0, 4)), Number(ts.slice(4, 6)) - 1, Number(ts.slice(6, 8)));
}

function clean(files: MintedFiles, md5: string, timestamp: string, debug: boolean, data: PyDict, extra: readonly string[]): void {
  if (!debug) cleanTemp(files, md5, ALL_ROLES.filter((r) => r !== 'errlog'));
  const cachePath = str(data, 'cachepath');
  const currentIndex = `_${md5}.index.minted`;
  const current = new Set<string>([currentIndex, ...extra, ...((data['cachefiles'] as string[] | undefined) ?? [])]);
  const oldCurrent = new Set<string>();
  const used = new Set(current);
  let deletedOld = false;
  const names = files.list(cachePath.replace(/\/$/, '')) ?? [];
  for (const name of names.filter((n) => n.endsWith('.index.minted'))) {
    const p = joinPath(cachePath, name);
    let index: { timestamp?: string; cachefiles?: string[] };
    try {
      index = JSON.parse(new TextDecoder().decode(files.read(p) ?? new Uint8Array())) as typeof index;
    } catch {
      continue;
    }
    const age = (dateOf(timestamp) - dateOf(index.timestamp ?? timestamp)) / 86_400_000;
    if (age > 30) {
      files.remove(p);
      deletedOld = true;
      continue;
    }
    for (const f of index.cachefiles ?? []) (name === currentIndex ? oldCurrent : used).add(f);
  }
  const same = current.size === oldCurrent.size && [...current].every((f) => oldCurrent.has(f));
  if (deletedOld || !same) {
    for (const name of files.list(cachePath.replace(/\/$/, '')) ?? []) {
      if (name.endsWith('.minted') && !used.has(name)) files.remove(joinPath(cachePath, name));
    }
  }
  if (same) return;
  const index = { jobname: str(data, 'jobname'), md5, timestamp, cachefiles: [...current].sort() };
  files.write(joinPath(cachePath, currentIndex), JSON.stringify(index, null, 2));
}

// ------------------------------------------------------------------------------- config, styledef

function config(files: MintedFiles, md5: string, timestamp: string, data: PyDict | null, debug: boolean): void {
  // clean_initial_temp; with --debug the data file is kept, to be moved aside afterwards
  cleanTemp(files, md5, debug ? ALL_ROLES.filter((r) => r !== 'data') : ALL_ROLES, debug);
  const lines = [
    `\\xdef\\minted@executable@version{\\detokenize{${LATEXMINTED_VERSION}}}%`,
    `\\xdef\\minted@executable@timestamp{\\detokenize{${timestamp}}}%`,
  ];
  if (data !== null) {
    lines.push(`\\xdef\\minted@config@timestamp{\\detokenize{${str(data, 'timestamp')}}}%`);
    let cachepath = str(data, 'cachedir');
    if (cachepath && !cachepath.endsWith('/')) cachepath += '/';
    lines.push(`\\xdef\\minted@config@cachepath{\\detokenize{${cachepath}}}%`);
  }
  files.write(`_${md5}.config.minted`, lines.join('\n'));
}

function styledef(files: MintedFiles, messages: Messages, data: PyDict): string | null {
  messages.setContext(data);
  const style = str(data, 'style');
  const defs = styleDefs(style, str(data, 'commandprefix') || 'PYG');
  if (defs === null) {
    messages.error(`Pygments style \\detokenize{"${style}"} was not found`);
    return null;
  }
  files.write(joinPath(str(data, 'cachepath'), str(data, 'styledeffilename')), defs);
  return str(data, 'styledeffilename');
}

// ------------------------------------------------------------------------------- highlight

const BOOL_KEYS = new Set(['autogobble', 'funcnamehighlighting', 'mathescape', 'python3', 'rangeregexdotall', 'rangeregexmultiline', 'startinline', 'stripall', 'stripnl', 'texcl', 'texcomments', 'tokenmerge']);
const NONNEG_OR_NONE_KEYS = new Set(['gobble', 'gobblefilter']);
const POSITIVE_KEYS = new Set(['rangeregexmatchnumber']);
const VALUE_SETS: Record<string, readonly string[]> = { keywordcase: ['lower', 'upper', 'capitalize', 'none'] };
const SET_KEYS = new Set(['extrakeywords', 'extrakeywordsconstant', 'extrakeywordsdeclaration', 'extrakeywordsnamespace', 'extrakeywordspseudo', 'extrakeywordsreserved', 'extrakeywordstype']);
const STRING_KEYS = new Set(['codetagify', 'commandprefix', 'encoding', 'literalenvname', 'literatecomment', 'escapeinside', 'lexer', 'rangestartstring', 'rangestartafterstring', 'rangestopstring', 'rangestopbeforestring', 'rangeregex']);

type Opt = string | number | boolean | null | Set<string>;

function options(messages: Messages, pyopt: PyDict): Map<string, Opt> | null {
  const o = new Map<string, Opt>();
  for (const [k, raw] of Object.entries(pyopt)) {
    const v = typeof raw === 'string' ? raw : '';
    if (BOOL_KEYS.has(k)) {
      if (v === 'true' || v === 'false') o.set(k, v === 'true');
      else messages.error(`Key "${k}" has invalid value \\detokenize{"${v}"} (expected "true" or "false")`);
    } else if (NONNEG_OR_NONE_KEYS.has(k)) {
      if (v === 'none') o.set(k, 0);
      else if (/^(?:[1-9][0-9]*|0)$/.test(v)) o.set(k, Number(v));
      else messages.error(`Key "${k}" has invalid value \\detokenize{"${v}"} (expected non-negative integer or "none")`);
    } else if (POSITIVE_KEYS.has(k)) {
      if (/^[1-9][0-9]*$/.test(v)) o.set(k, Number(v));
      else messages.error(`Key "${k}" has invalid value \\detokenize{"${v}"} (expected positive integer)`);
    } else if (VALUE_SETS[k]) {
      if (VALUE_SETS[k]!.includes(v)) o.set(k, v === 'none' ? null : v);
      else messages.error(`Key "${k}" has invalid value \\detokenize{"${v}"} (expected ${VALUE_SETS[k]!.map((x) => `"${x}"`).join(', ')})`);
    } else if (SET_KEYS.has(k)) {
      o.set(k, new Set((v.includes(',') ? v.split(',') : v.split(' ')).map((x) => x.trim()).filter(Boolean)));
    } else if (STRING_KEYS.has(k)) o.set(k, v);
    else messages.error(`Key "${k}" is unknown and will be ignored`);
  }
  return messages.hasErrors() ? null : o;
}

const s = (o: Map<string, Opt>, k: string): string => {
  const v = o.get(k);
  return typeof v === 'string' ? v : '';
};
const b = (o: Map<string, Opt>, k: string): boolean => o.get(k) === true;
const n = (o: Map<string, Opt>, k: string, d: number): number => {
  const v = o.get(k);
  return typeof v === 'number' ? v : d;
};

/** Python's `textwrap.dedent`: the common leading whitespace of the non-blank lines removed. */
function dedent(text: string): string {
  const lines = text.split('\n');
  let margin: string | null = null;
  for (const l of lines) {
    if (l.trim() === '') continue;
    const ws = /^[ \t]*/.exec(l)![0];
    if (margin === null) margin = ws;
    else {
      let i = 0;
      while (i < margin.length && i < ws.length && margin[i] === ws[i]) i++;
      margin = margin.slice(0, i);
    }
  }
  return lines.map((l) => (l.trim() === '' ? l.replace(/^[ \t]+$/, '') : l.slice(margin?.length ?? 0))).join('\n');
}

function preprocess(code: string, messages: Messages, o: Map<string, Opt>): string | null {
  const [rs, rsa, rp, rpb, rx] = ['rangestartstring', 'rangestartafterstring', 'rangestopstring', 'rangestopbeforestring', 'rangeregex'].map((k) => s(o, k));
  if (rx && (rs || rsa || rp || rpb)) return (messages.error('Cannot use "rangeregex" at the same time as range string options'), null);
  if (rs && rsa) return (messages.error('Cannot use "rangestartstring" and "rangestartafterstring" at the same time'), null);
  if (rp && rpb) return (messages.error('Cannot use "rangestopstring" and "rangestopbeforestring" at the same time'), null);
  if (rx) {
    let re: RegExp;
    try {
      re = new RegExp(rx, 'g' + (b(o, 'rangeregexdotall') ? 's' : '') + (b(o, 'rangeregexmultiline') ? 'm' : ''));
    } catch (e) {
      messages.error(`Failed to compile "rangeregex" regular expression (see \\detokenize{${messages.errlogFile}} if it exists)`);
      messages.errlog(String(e));
      return null;
    }
    const want = n(o, 'rangeregexmatchnumber', 1);
    const all = [...code.matchAll(re)];
    if (all.length === 0) return (messages.error('Failed to find match with regular expression "rangeregex"'), null);
    if (all.length < want) return (messages.error(`Failed to find match number ${want} with regular expression "rangeregex"`), null);
    code = all[want - 1]![0];
  }
  const find = (needle: string, what: string): number | null => {
    const i = code.indexOf(needle);
    if (i < 0) messages.error(`Failed to find string for "${what}"`);
    return i < 0 ? null : i;
  };
  if (rs) {
    const i = find(rs, 'rangestartstring');
    if (i === null) return null;
    code = code.slice(i);
  }
  if (rsa) {
    const i = find(rsa, 'rangestartafterstring');
    if (i === null) return null;
    code = code.slice(i + rsa.length);
  }
  if (rp) {
    const i = find(rp, 'rangestopstring');
    if (i === null) return null;
    code = code.slice(0, i + rp.length);
  }
  if (rpb) {
    const i = find(rpb, 'rangestopbeforestring');
    if (i === null) return null;
    code = code.slice(0, i);
  }
  const lc = s(o, 'literatecomment');
  if (lc) {
    const lines = code.split(/(?<=\n)/);
    if (lines.every((l) => l.startsWith(lc))) code = lines.map((l) => l.slice(lc.length)).join('');
  }
  if (b(o, 'autogobble')) code = dedent(code);
  const gobble = n(o, 'gobble', 0) + n(o, 'gobblefilter', 0);
  if (gobble) code = code.split(/(?<=\n)/).map((l) => l.slice(gobble) || '\n').join('');
  if (!code.endsWith('\n')) code += '\n';
  return code;
}

const ENCODINGS: Record<string, string> = { utf8: 'utf-8', 'utf-8': 'utf-8', 'utf-8-sig': 'utf-8', latin1: 'latin1', 'latin-1': 'latin1', 'iso-8859-1': 'latin1', ascii: 'ascii' };

function inputFile(files: MintedFiles, messages: Messages, path: string, md5: string, encoding: string): string | null {
  let bytes = files.read(path);
  if (bytes === null || files.md5(bytes).toLowerCase() !== md5) {
    const found = files.find?.(path) ?? null;
    if (found === null) return (messages.error(`Cannot locate file \\detokenize{"${path}"} (kpsewhich failed)`), null);
    bytes = files.read(found);
    if (bytes === null) return (messages.error(`Cannot locate file \\detokenize{"${path}"}`), null);
    if (files.md5(bytes).toLowerCase() !== md5) {
      messages.error(`Cannot find the correct input file \\detokenize{"${path}"}; there may be multiple files with the same name, or the file may have been modified during compilation`);
      return null;
    }
  }
  try {
    return new TextDecoder(ENCODINGS[encoding.toLowerCase()] ?? encoding, { fatal: true }).decode(bytes);
  } catch {
    messages.error(`Cannot decode file \\detokenize{"${path}"} with encoding=\\detokenize{"${encoding}"}`);
    return null;
  }
}

const EXTRA: Array<[string, string]> = [
  ['extrakeywords', 'Keyword'],
  ['extrakeywordsconstant', 'Keyword.Constant'],
  ['extrakeywordsdeclaration', 'Keyword.Declaration'],
  ['extrakeywordsnamespace', 'Keyword.Namespace'],
  ['extrakeywordspseudo', 'Keyword.Pseudo'],
  ['extrakeywordsreserved', 'Keyword.Reserved'],
  ['extrakeywordstype', 'Keyword.Type'],
];

/** The tokens of `code` with the filters minted asks for. */
function lex(code: string, lang: Language | null, o: Map<string, Opt>): Token[] {
  const base = (text: string): Token[] => {
    let tokens = lang ? tokenize(text, lang) : text ? [{ type: 'Text', value: text }] : [];
    // the extra keywords: names the lexer gave as plain names
    const extra = EXTRA.flatMap(([k, t]) => [...((o.get(k) as Set<string> | undefined) ?? [])].map((w) => [w, t] as const));
    if (extra.length) {
      const map = new Map(extra);
      tokens = tokens.flatMap((t) => (t.type === 'Name' ? splitWords(t.value).map((w) => ({ type: map.get(w) ?? 'Name', value: w })) : [t]));
    }
    return tokens;
  };
  const esc = s(o, 'escapeinside');
  let tokens = esc.length === 2 ? embedEscapes(code, esc[0]!, esc[1]!, base) : base(code);
  const kc = o.get('keywordcase');
  if (typeof kc === 'string') {
    const f = kc === 'lower' ? (x: string) => x.toLowerCase() : kc === 'upper' ? (x: string) => x.toUpperCase() : (x: string) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase();
    tokens = tokens.map((t) => (isIn(t.type, 'Keyword') ? { type: t.type, value: f(t.value) } : t));
  }
  const tags = s(o, 'codetagify');
  if (tags !== '') tokens = codetagify(tokens, (tags.includes(',') ? tags.split(',') : tags.split(/\s+/)).map((x) => x.trim()).filter(Boolean));
  if (o.get('tokenmerge') !== false) {
    const merged: Token[] = [];
    for (const t of tokens) {
      const last = merged[merged.length - 1];
      if (last && last.type === t.type) last.value += t.value;
      else merged.push({ ...t });
    }
    tokens = merged;
  }
  return tokens;
}

/** A name token may hold several words only if the lexer merged them; keep separators apart. */
function splitWords(v: string): string[] {
  return v.split(/(\W+)/).filter((x) => x !== '');
}

/** Pygments' CodeTagFilter: the tags in comments (not the preprocessor's) and doc strings are `Comment.Special`. */
function codetagify(tokens: Token[], tags: readonly string[]): Token[] {
  const re = new RegExp(`\\b(${tags.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`);
  return tokens.flatMap((t) => {
    const comment = isIn(t.type, 'Comment') && !isIn(t.type, 'Comment.Preproc');
    if (!(comment || isIn(t.type, 'Literal.String.Doc'))) return [t];
    // split keeps the captured tags at the odd places
    return t.value
      .split(re)
      .map((p, i) => ({ type: i % 2 === 1 ? 'Comment.Special' : t.type, value: p }))
      .filter((x) => x.value !== '');
  });
}

function highlight(files: MintedFiles, messages: Messages, data: PyDict): string | null {
  messages.setContext(data);
  const pyopt = (typeof data['pyopt'] === 'object' && !Array.isArray(data['pyopt']) ? data['pyopt'] : {}) as PyDict;
  const o = options(messages, pyopt);
  if (o === null) return null;
  let code: string | null;
  if (typeof data['code'] === 'string') code = data['code'];
  else code = inputFile(files, messages, str(data, 'inputfilepath'), str(data, 'inputfilemdfivesum').toLowerCase(), s(o, 'encoding') || 'utf8');
  if (code === null) return null;
  code = code.replace(/\r\n?/g, '\n');
  code = preprocess(code, messages, o);
  if (code === null) return null;
  const lexer = s(o, 'lexer');
  const lower = lexer.toLowerCase();
  let lang: Language | null = languageForPygments(lower);
  if (!lang && !PLAIN_LEXERS.has(lower)) {
    if (lexer.endsWith('.py') || lexer.includes('.py:')) {
      messages.error(`Custom lexer \\detokenize{"${lexer}"} is not supported: TeXforge does not run Python`);
      return null;
    }
    if (!PYGMENTS_LEXERS.has(lower)) {
      messages.error(`Pygments lexer \\detokenize{"${lexer}"} is unknown`);
      return null;
    }
    messages.warning(`TeXforge does not highlight \\detokenize{"${lexer}"}: it is typeset as plain text`);
    lang = null;
  }
  const tokens = lex(code, lang, o);
  const out = formatLatex(tokens, {
    commandprefix: s(o, 'commandprefix') || 'PYG',
    envname: s(o, 'literalenvname') || 'Verbatim',
    mathescape: b(o, 'mathescape'),
    texcomments: b(o, 'texcl') || b(o, 'texcomments'),
    escapeinside: s(o, 'escapeinside'),
  });
  files.write(joinPath(str(data, 'cachepath'), str(data, 'highlightfilename')), out);
  return str(data, 'highlightfilename');
}

// ------------------------------------------------------------------------------- the program

interface Args {
  command: string;
  timestamp: string | null;
  debug: boolean;
  md5: string | null;
}

function parseArgs(args: readonly string[]): Args | string {
  const a: Args = { command: '', timestamp: null, debug: false, md5: null };
  for (let i = 0; i < args.length; i++) {
    const x = args[i]!;
    if (x === '--timestamp') a.timestamp = args[++i] ?? null;
    else if (x.startsWith('--timestamp=')) a.timestamp = x.slice(12);
    else if (x === '--debug') a.debug = true;
    else if (x === '--version' || x === '-h' || x === '--help') return x;
    else if (!a.command) a.command = x;
    else if (a.md5 === null) a.md5 = x;
    else return `unrecognized arguments: ${x}`;
  }
  return a;
}

const COMMANDS = new Set(['batch', 'clean', 'cleanconfig', 'cleantemp', 'config', 'highlight', 'styledef']);

/** Run `latexminted` with these arguments (without the program's name). */
export function latexminted(args: readonly string[], files: MintedFiles): MintedRun {
  const a = parseArgs(args);
  if (typeof a === 'string') {
    if (a === '--version') return { status: 0, stdout: `latexminted ${LATEXMINTED_VERSION} (TeXforge)\nPython executable for the LaTeX minted package, answered in-process by TeXforge\n` };
    if (a === '-h' || a === '--help') return { status: 0, stdout: 'usage: latexminted [-h] [--version] COMMAND [--debug] --timestamp TIME MD5\n' };
    return { status: 2, stdout: `latexminted: error: ${a}\n` };
  }
  if (!COMMANDS.has(a.command) || a.md5 === null || !/^[0-9A-Fa-f]{32}$/.test(a.md5)) return { status: 2, stdout: 'latexminted: error: invalid arguments\n' };
  const md5 = a.md5;
  if (a.command === 'cleanconfig' || a.command === 'cleantemp') {
    if (!a.debug) cleanTemp(files, md5, a.command === 'cleanconfig' ? ['config'] : ALL_ROLES.filter((r) => r !== 'errlog'));
    return { status: 0, stdout: '' };
  }
  if (a.timestamp === null) return { status: 2, stdout: 'latexminted: error: the following arguments are required: --timestamp\n' };
  const timestamp = a.timestamp;
  files.remove(`_${md5}.message.minted`);
  const messages = new Messages(md5);

  // load_data
  const dataFile = `_${md5}.data.minted`;
  let data: PyDict | PyDict[] | null = null;
  const bytes = files.read(dataFile);
  if (bytes === null) messages.error(`Failed to find file \\detokenize{"${dataFile}"}`);
  else {
    let text: string | null = null;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      messages.error(`Failed to decode file \\detokenize{"${dataFile}"} (expected UTF-8)`);
    }
    if (text !== null) {
      try {
        data = loadPydata(text, { list: ['cachefiles'] });
      } catch (e) {
        messages.error(`Failed to load data from file \\detokenize{"${dataFile}"} (see \\detokenize{"${messages.errlogFile}"})`);
        messages.errlog(e instanceof Error ? e.message : String(e));
      }
    }
    if (data !== null) {
      if (!Array.isArray(data)) {
        if (str(data, 'command') !== a.command) messages.error(`minted data file \\detokenize{"${dataFile}"} is for "${str(data, 'command')}", but expected "${a.command}"`);
        else if (str(data, 'timestamp') !== timestamp) messages.error(`minted data file \\detokenize{"${dataFile}"} has incorrect timestamp`);
      } else if (a.command !== 'batch') messages.error(`minted data file \\detokenize{"${dataFile}"} is for "batch", but expected "${a.command}"`);
      else if (!data.every((d) => ['styledef', 'highlight', 'clean'].includes(str(d, 'command')))) messages.error(`minted data file \\detokenize{"${dataFile}"} is for "batch", but contains invalid data`);
      else if (data.length && str(data[0]!, 'timestamp') !== timestamp) messages.error(`minted data file \\detokenize{"${dataFile}"} has incorrect timestamp`);
    }
  }
  if (messages.hasErrors() || data === null) {
    if (a.command === 'config') config(files, md5, timestamp, null, false);
    messages.communicate(files);
    return { status: 1, stdout: '' };
  }

  const one = data as PyDict;
  switch (a.command) {
    case 'config':
      config(files, md5, timestamp, one, a.debug);
      break;
    case 'styledef':
      styledef(files, messages, one);
      break;
    case 'highlight':
      highlight(files, messages, one);
      break;
    case 'clean':
      messages.setContext();
      clean(files, md5, timestamp, a.debug, one, []);
      break;
    case 'batch': {
      const list = data as PyDict[];
      const made: string[] = [];
      for (const d of list) {
        const c = str(d, 'command');
        if (c === 'styledef') {
          const f = styledef(files, messages, d);
          if (f) made.push(f);
        } else if (c === 'highlight') {
          const f = highlight(files, messages, d);
          if (f) made.push(f);
        } else {
          messages.setContext();
          clean(files, md5, timestamp, a.debug, d, made);
        }
      }
      if (list.length && str(list[list.length - 1]!, 'command') !== 'clean') {
        messages.setContext();
        const last = list[list.length - 1]!;
        clean(files, md5, timestamp, a.debug, { jobname: str(last, 'jobname'), cachepath: str(last, 'cachepath'), cachefiles: [] }, made);
      }
      break;
    }
  }
  if (a.debug) {
    // debug_mv_data: the data kept as _<md5>_<n>.data.minted
    let k = 1;
    while (files.read(`_${md5}_${k}.data.minted`) !== null && k < 100) k++;
    files.write(`_${md5}_${k}.data.minted`, new TextDecoder().decode(bytes!));
    files.remove(dataFile);
  }
  messages.communicate(files);
  return { status: messages.hasErrors() ? 1 : 0, stdout: '' };
}
