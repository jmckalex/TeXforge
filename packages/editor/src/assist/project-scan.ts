/**
 * What completion learns from the project's sources by reading them (docs/09 §7, "Assistance"):
 * labels with what they label, the bibliographies named, the packages loaded, the environments
 * the document defines or uses, the commands it defines and how often it uses each command. A
 * fast scan over the text, outside comments and verbatim; pure.
 *
 * The session's `Structure` knows labels too, with their numbers and pages, but only after a
 * typeset; this scan knows a label the moment it is typed, in every file of the project.
 */

import { citeUsesOf, type CiteUse } from '../bib/cited.ts';

export interface LabelSite {
  key: string;
  file: string;
  /** 1-based line of the `\label`. */
  line: number;
  /** What it labels, for people: `Figure: The caption…`, `§ Introduction`, `equation`. */
  context: string;
  /** The environment or sectioning command it is in: `figure`, `equation`, `section`. */
  kind: string;
}

export interface FileScan {
  labels: LabelSite[];
  /** Names as written in `\bibliography{a,b}` and `\addbibresource{x.bib}`, in order. */
  bibliographies: string[];
  /** `\usepackage{a,b}` and `\RequirePackage`, and the document class. */
  packages: string[];
  /** Environments defined here: `\newenvironment`, `\newtheorem`, `\NewDocumentEnvironment`, … */
  defined: string[];
  /** Environments used here (`\begin{x}`). */
  used: string[];
  /** Commands defined here: `\newcommand\x`, `\def\x`, `\NewDocumentCommand\x`, `\DeclareMathOperator\x`, … (names without the backslash). */
  commands: string[];
  /** How often each command is written here (names without the backslash). */
  uses: Map<string, number>;
  /** Every citation here, with its line (the `.bib` file's "cited here" marks); read when first asked. */
  cites?: () => readonly CiteUse[];
}

/** The commands that define a command named by their first argument (`\newcommand{\x}` or `\newcommand\x`). */
const DEFINERS = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newrobustcmd', 'renewrobustcmd', 'providerobustcmd',
  'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand',
  'NewExpandableDocumentCommand', 'RenewExpandableDocumentCommand', 'ProvideExpandableDocumentCommand', 'DeclareExpandableDocumentCommand',
  'NewCommandCopy', 'RenewCommandCopy', 'DeclareCommandCopy', 'DeclareMathOperator', 'DeclarePairedDelimiter', 'DeclarePairedDelimiterX',
  'DeclareMathSymbol', 'DeclareTextCommand', 'DeclareTextSymbol', 'newcommandx', 'renewcommandx', 'providecommandx',
  'def', 'gdef', 'edef', 'xdef', 'let', 'glet', 'newlength', 'newcounter', 'newif', 'newsavebox', 'newtoks', 'newcount', 'newdimen', 'newskip',
]);

const SECTIONS = /^(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?$/;
const FLOATS = /^(figure|table|wrapfigure|wraptable|subfigure|subtable|sidewaysfigure|sidewaystable|listing|algorithm)\*?$/;
const VERBATIM = /^(verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|comment|filecontents|alltt)\*?$/;

/** The text of a braced group starting at `i` (at `{`), and the index after it; null if unclosed. */
function group(text: string, i: number, max = 2000): { body: string; end: number } | null {
  if (text[i] !== '{') return null;
  let depth = 0;
  const stop = Math.min(text.length, i + max);
  for (let k = i; k < stop; k++) {
    const c = text[k];
    if (c === '\\') {
      k++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { body: text.slice(i + 1, k), end: k + 1 };
  }
  return null;
}

/** After a command name at `i`: skip blanks, `*`, and `[…]` options; the index of what follows. */
function skipOptions(text: string, i: number): number {
  let k = i;
  for (;;) {
    while (text[k] === ' ' || text[k] === '\t' || text[k] === '\n' || text[k] === '*') k++;
    if (text[k] !== '[') return k;
    const close = text.indexOf(']', k);
    if (close < 0 || close - k > 500) return k;
    k = close + 1;
  }
}

/** A title for people: commands and braces taken off, shortened. */
export function plain(tex: string, max = 60): string {
  const s = tex
    .replace(/\\(?:label|ref|cite[a-z]*|footnote|index)\s*(?:\[[^\]]*\])?\{[^{}]*\}/g, '')
    .replace(/\\[A-Za-z@]+\*?\s*/g, '')
    .replace(/\\(.)/g, '$1')
    .replace(/[{}$~]/g, (c) => (c === '~' ? ' ' : ''))
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

/** Scan one file. */
export function scanFile(text: string, file: string): FileScan {
  const out: FileScan = { labels: [], bibliographies: [], packages: [], defined: [], used: [], commands: [], uses: new Map() };
  const uses = out.uses;
  const used = new Set<string>();
  // open environments, with the caption seen inside each float
  const envs: Array<{ name: string; at: number; caption: string | null; labels: LabelSite[] }> = [];
  let heading: { kind: string; title: string; at: number } | null = null;
  let line = 1;
  let lineAt = 0;
  const n = text.length;
  const lineOf = (pos: number): number => {
    for (; lineAt < pos && lineAt < n; lineAt++) if (text.charCodeAt(lineAt) === 10) line++;
    return line;
  };
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 37 /* % */) {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? n : nl;
      continue;
    }
    if (c !== 92 /* \ */) {
      i++;
      continue;
    }
    const at = i;
    let j = i + 1;
    while (j < n && /[A-Za-z@]/.test(text[j]!)) j++;
    if (j === i + 1) {
      i += 2;
      continue;
    }
    const cs = text.slice(i + 1, j);
    i = j;
    uses.set(cs, (uses.get(cs) ?? 0) + 1);
    if (DEFINERS.has(cs)) {
      // the name defined: `\newcommand{\x}`, `\newcommand*\x`, `\def\x#1`, `\newif\ifx`; a counter's `\thex`
      let k = i;
      if (text[k] === '*') k++;
      while (text[k] === ' ' || text[k] === '\t') k++;
      const braced = text[k] === '{';
      if (braced) k++;
      while (text[k] === ' ') k++;
      if (cs === 'newcounter') {
        const close = braced ? text.indexOf('}', k) : -1;
        const name = close > k ? text.slice(k, close).trim() : '';
        if (/^[A-Za-z]+$/.test(name)) out.commands.push('the' + name);
      } else if (text[k] === '\\') {
        let e = k + 1;
        while (e < n && /[A-Za-z@]/.test(text[e]!)) e++;
        if (e > k + 1) out.commands.push(text.slice(k + 1, e));
      }
    }
    switch (cs) {
      case 'verb': {
        const d = text[text[i] === '*' ? i + 1 : i];
        const s = text[i] === '*' ? i + 2 : i + 1;
        const e = d === undefined ? -1 : text.indexOf(d, s);
        if (e >= 0 && text.lastIndexOf('\n', e) < s) i = e + 1;
        break;
      }
      case 'begin':
      case 'end': {
        const k = skipOptions(text, i);
        const g = group(text, k, 200);
        if (g === null) break;
        const name = g.body.trim();
        i = g.end;
        if (cs === 'begin') {
          used.add(name);
          if (VERBATIM.test(name)) {
            const endTag = `\\end{${name}}`;
            const e = text.indexOf(endTag, i);
            i = e < 0 ? n : e + endTag.length;
            break;
          }
          envs.push({ name, at, caption: null, labels: [] });
        } else {
          for (let s = envs.length - 1; s >= 0; s--) {
            if (envs[s]!.name !== name) continue;
            const env = envs[s]!;
            // a caption after the label still says what the label is
            if (env.caption !== null) for (const l of env.labels) if (!l.context.includes(':')) l.context = `${capital(env.name)}: ${env.caption}`;
            envs.length = s;
            break;
          }
        }
        break;
      }
      case 'caption': {
        const k = skipOptions(text, i);
        const g = group(text, k);
        if (g === null) break;
        const float = [...envs].reverse().find((e) => FLOATS.test(e.name));
        if (float) float.caption = plain(g.body);
        i = g.end;
        break;
      }
      case 'label': {
        const k = skipOptions(text, i);
        const g = group(text, k, 300);
        if (g === null) break;
        const key = g.body.trim();
        i = g.end;
        if (key === '' || /[\\{}%]/.test(key)) break;
        const inner = envs.length > 0 ? envs[envs.length - 1]! : null;
        const float = [...envs].reverse().find((e) => FLOATS.test(e.name));
        let kind: string;
        let context: string;
        if (inner && inner.name !== 'document' && (!heading || inner.at > heading.at)) {
          kind = float ? float.name.replace(/\*$/, '') : inner.name.replace(/\*$/, '');
          context = float ? (float.caption !== null ? `${capital(kind)}: ${float.caption}` : capital(kind)) : kind;
        } else if (heading) {
          kind = heading.kind;
          context = `§ ${heading.title}`;
        } else {
          kind = '';
          context = '';
        }
        const site: LabelSite = { key, file, line: lineOf(at), context, kind };
        out.labels.push(site);
        if (float) float.labels.push(site);
        break;
      }
      case 'bibliography':
      case 'addbibresource':
      case 'addglobalbib':
      case 'addsectionbib': {
        const k = skipOptions(text, i);
        const g = group(text, k, 4000);
        if (g === null) break;
        i = g.end;
        for (const name of g.body.split(',')) if (name.trim()) out.bibliographies.push(name.trim());
        break;
      }
      case 'usepackage':
      case 'RequirePackage':
      case 'documentclass':
      case 'LoadClass': {
        const k = skipOptions(text, i);
        const g = group(text, k, 2000);
        if (g === null) break;
        i = g.end;
        for (const name of g.body.replace(/%[^\n]*/g, '').split(',')) if (name.trim()) out.packages.push(name.trim());
        break;
      }
      case 'newenvironment':
      case 'renewenvironment':
      case 'provideenvironment':
      case 'NewDocumentEnvironment':
      case 'RenewDocumentEnvironment':
      case 'ProvideDocumentEnvironment':
      case 'DeclareDocumentEnvironment':
      case 'NewEnviron':
      case 'newtheorem':
      case 'declaretheorem':
      case 'newtcolorbox':
      case 'newtcbtheorem':
      case 'DeclareTColorBox':
      case 'NewTColorBox':
      case 'lstnewenvironment':
      case 'newmintedfile':
      case 'DefineVerbatimEnvironment':
      case 'newfloat':
      case 'DeclareFloatingEnvironment':
      case 'newlist': {
        let k = i;
        if (text[k] === '*') k++;
        while (text[k] === ' ') k++;
        if (text[k] === '[') k = skipOptions(text, k);
        const g = group(text, k, 200);
        if (g === null) break;
        i = g.end;
        const name = g.body.trim();
        if (name && !/[\\{}%\s]/.test(name)) out.defined.push(name);
        break;
      }
      default: {
        const m = SECTIONS.exec(cs);
        if (m) {
          let k = i;
          if (text[k] === '*') k++;
          k = skipOptions(text, k);
          const g = group(text, k);
          if (g === null) break;
          heading = { kind: m[1]!, title: plain(g.body), at: g.end };
          i = g.end;
        }
      }
    }
  }
  out.used = [...used];
  let cites: readonly CiteUse[] | null = null;
  out.cites = () => (cites ??= citeUsesOf(text, file));
  return out;
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Environments each package defines (the ones people type), for `\begin{` completion. */
export const PACKAGE_ENVIRONMENTS: Record<string, readonly string[]> = {
  amsmath: ['align', 'align*', 'alignat', 'alignat*', 'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*', 'split', 'aligned', 'alignedat', 'gathered', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'subequations', 'equation*'],
  mathtools: ['dcases', 'dcases*', 'rcases', 'multlined', 'pmatrix*', 'bmatrix*', 'matrix*'],
  amsthm: ['proof'],
  tikz: ['tikzpicture', 'scope'],
  pgfplots: ['axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis', 'groupplot'],
  graphicx: [],
  subcaption: ['subfigure', 'subtable'],
  subfig: [],
  wrapfig: ['wrapfigure', 'wraptable'],
  multicol: ['multicols', 'multicols*'],
  appendix: ['appendices', 'subappendices'],
  lscape: ['landscape'],
  pdflscape: ['landscape'],
  rotating: ['sidewaysfigure', 'sidewaystable', 'turn', 'rotate'],
  listings: ['lstlisting'],
  minted: ['minted'],
  fancyvrb: ['Verbatim', 'BVerbatim', 'LVerbatim'],
  verbatim: ['comment'],
  comment: ['comment'],
  tabularx: ['tabularx'],
  tabulary: ['tabulary'],
  longtable: ['longtable', 'longtable*'],
  array: [],
  booktabs: [],
  enumitem: [],
  algorithm: ['algorithm'],
  algorithmic: ['algorithmic'],
  algorithm2e: ['algorithm'],
  algpseudocode: ['algorithmic'],
  tcolorbox: ['tcolorbox'],
  mdframed: ['mdframed'],
  framed: ['framed', 'shaded', 'leftbar'],
  csquotes: ['displayquote'],
  quoting: ['quoting'],
  beamer: ['frame', 'block', 'alertblock', 'exampleblock', 'columns', 'column', 'itemize', 'overlayarea', 'onlyenv'],
  forest: ['forest'],
  'tikz-cd': ['tikzcd'],
  filecontents: ['filecontents', 'filecontents*'],
  cleveref: [],
  hyperref: [],
  biblatex: ['refsection', 'refsegment'],
  frenchle: [],
  polyglossia: [],
  babel: ['otherlanguage', 'otherlanguage*'],
  xltabular: ['xltabular'],
  threeparttable: ['threeparttable', 'tablenotes'],
  adjustbox: ['adjustbox'],
  float: [],
  floatrow: [],
  minipage: [],
  center: [],
};

/** LaTeX's own environments (the kernel and the standard classes). */
export const LATEX_ENVIRONMENTS: readonly string[] = [
  'document', 'abstract', 'itemize', 'enumerate', 'description', 'quote', 'quotation', 'verse', 'center', 'flushleft', 'flushright',
  'figure', 'figure*', 'table', 'table*', 'tabular', 'tabular*', 'array', 'minipage', 'thebibliography', 'titlepage', 'theindex',
  'verbatim', 'verbatim*', 'equation', 'eqnarray', 'eqnarray*', 'displaymath', 'math', 'picture', 'list', 'trivlist', 'filecontents', 'filecontents*',
  'tabbing', 'lrbox', 'letter',
];
