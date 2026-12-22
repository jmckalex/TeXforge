/**
 * Which words of a TeX source are prose, for the spell checker (docs/09 §7, "Assistance").
 * Pure: nothing from CodeMirror or the DOM. The same approach as the owner's Clew
 * (`spell-ranges.js`): the language's tokens say which stretches are not prose (mathematics,
 * verbatim, `\url`), and a scan of the rest drops what TeX reads as names rather than words:
 * command names, the arguments of `\ref`, `\cite`, `\label`, `\input`, `\includegraphics`,
 * `\usepackage`, `\begin`, `\end` and their kind, options in brackets, environments whose body is
 * code (TikZ and the like), URLs, file names, e-mail addresses. Comments are prose; the
 * commands in them are not. When in doubt a word is left out: a missed misspelling costs less
 * than red under every macro name.
 */

import { cleanTeX } from './bib.ts';

export interface ProseWord {
  from: number;
  to: number;
  /** The word as a person reads it (`G\"odel` → `Gödel`, `hy\-phen` → `hyphen`). */
  word: string;
}

/** A stretch that is not prose, from the tokens (mathematics, verbatim). Sorted, absolute. */
export interface Region {
  from: number;
  to: number;
}

/**
 * Mandatory arguments that are names, not prose, by command (and all its optional ones).
 * `Infinity`: every group that follows.
 */
const NAME_ARGS: Record<string, number> = {
  label: 1, ref: 1, eqref: 1, pageref: 1, autoref: 1, nameref: 1, vref: 1, vpageref: 1, cref: 1, Cref: 1, cpageref: 1, Cpageref: 1,
  namecref: 1, nameCref: 1, lcnamecref: 1, labelcref: 1, crefrange: 2, Crefrange: 2, cpagerefrange: 2, zcref: 1, subref: 1, hyperref: 0,
  nocite: 1, bibentry: 1, bibitem: 1,
  input: 1, include: 1, includeonly: 1, InputIfFileExists: 1, subfile: 1, import: 2, subimport: 2, includegraphics: 1, includepdf: 1,
  includesvg: 1, includestandalone: 1, lstinputlisting: 1, inputminted: 2, verbatiminput: 1,
  usepackage: 1, RequirePackage: 1, documentclass: 1, LoadClass: 1, PassOptionsToPackage: 2, usetikzlibrary: 1, usepgfplotslibrary: 1,
  begin: 1, end: 1,
  bibliography: 1, bibliographystyle: 1, addbibresource: 1, addglobalbib: 1, printbibliography: 0, ExecuteBibliographyOptions: 1,
  hypersetup: 1, geometry: 1, lstset: 1, setminted: 1, tikzset: 1, pgfplotsset: 1, sisetup: 1, captionsetup: 1, setlist: 1, setkeys: 2,
  color: 1, textcolor: 1, colorbox: 1, fcolorbox: 2, pagecolor: 1, definecolor: 3, colorlet: 2,
  setlength: 2, addtolength: 2, settowidth: 2, settoheight: 2, settodepth: 2, setcounter: 2, addtocounter: 2, stepcounter: 1,
  refstepcounter: 1, newcounter: 1, value: 1, arabic: 1, roman: 1, Roman: 1, alph: 1, Alph: 1, fnsymbol: 1, theoremstyle: 1,
  newcommand: Infinity, renewcommand: Infinity, providecommand: Infinity, DeclareRobustCommand: Infinity, NewDocumentCommand: Infinity,
  RenewDocumentCommand: Infinity, ProvideDocumentCommand: Infinity, DeclareDocumentCommand: Infinity, newenvironment: Infinity,
  renewenvironment: Infinity, NewDocumentEnvironment: Infinity, RenewDocumentEnvironment: Infinity, DeclareMathOperator: 2, newtheorem: 1,
  declaretheorem: 1, newtcolorbox: Infinity, newlist: 3, newfloat: Infinity, crefname: Infinity, Crefname: Infinity, newcolumntype: Infinity,
  pagestyle: 1, thispagestyle: 1, pagenumbering: 1, vspace: 1, hspace: 1, rule: 2, raisebox: 1, resizebox: 2, scalebox: 1, rotatebox: 1,
  parbox: 1, makebox: 0, framebox: 0, selectlanguage: 1, foreignlanguage: 1, setmainfont: 1, setsansfont: 1, setmonofont: 1, setmathfont: 1,
  newfontfamily: 2, fontspec: 1, fontsize: 2, graphicspath: 1, multicolumn: 2, multirow: 2, cline: 1, cmidrule: 1, SI: Infinity, si: 1,
  num: 1, qty: Infinity, unit: 1, ang: 1, gls: 1, Gls: 1, glspl: 1, Glspl: 1, acrshort: 1, acrlong: 1, acrfull: 1, ac: 1, acs: 1, acl: 1,
  acp: 1, newacronym: 1, newglossaryentry: Infinity, ensuremath: 1, mathrm: 1, mathbf: 1, mathit: 1, mathsf: 1, mathtt: 1, mathcal: 1,
  mathbb: 1, mathfrak: 1, operatorname: 1, url: 1, path: 1, nolinkurl: 1, href: 1, email: 1, doi: 1, eprint: 1, isbn: 1, issn: 1,
  titleformat: Infinity, titlespacing: Infinity, fancyhead: 0, fancyfoot: 0, AtBeginDocument: 0, tableofcontents: 0,
  DeclareFieldFormat: Infinity, DeclareBibliographyDriver: Infinity, DeclareSourcemap: Infinity, mbox: 0, hbox: 0, vbox: 0,
};
/** Commands whose `[…]` is prose (a short title, an item's label). Every other command's `[…]` is left out. */
const PROSE_OPTIONS = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'caption', 'item', 'footnote', 'thanks']);
/** Environments whose body is code, not prose (verbatim and mathematics come from the tokens). */
const CODE_ENVS = /^(tikzpicture|pgfpicture|circuitikz|tikzcd|forest|axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis|groupplot|scope|pspicture|picture|thebibliography|filecontents\*?|lstlisting|minted|verbatim\*?|Verbatim|comment|asy|asydef|sagesilent|sageblock|pycode|luacode\*?|dot2tex|gnuplot)$/;
/** Accents written as control symbols (`\"o`) and as control words (`\c c`), and letters written as commands. */
const ACCENT_SYMBOLS = new Set(["'", '"', '^', '`', '~', '=', '.']);
const ACCENT_WORDS = new Set(['u', 'v', 'H', 'c', 'k', 'r', 'd', 'b', 't']);
const LETTER_WORDS = new Set(['ss', 'o', 'O', 'ae', 'AE', 'oe', 'OE', 'aa', 'AA', 'l', 'L', 'i', 'j']);

const isLetter = (c: string | undefined): boolean => c !== undefined && /\p{L}/u.test(c);
const isAsciiLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);

/**
 * The prose words of `text`, which is the document's text from `offset` on (whole lines). `skip`
 * lists the stretches the tokens say are not prose (absolute positions).
 */
export function proseWords(text: string, offset = 0, skip: readonly Region[] = []): ProseWord[] {
  const out: ProseWord[] = [];
  const n = text.length;
  let r = 0; // next skip region
  let i = 0;
  /** Groups still to leave out after a command: how many mandatory, and whether `[…]` counts. */
  let pendingArgs = 0;
  let pendingOptions = false;

  const skipTo = (k: number): number => {
    while (r < skip.length && skip[r]!.to - offset <= k) r++;
    if (r < skip.length && skip[r]!.from - offset <= k) return skip[r]!.to - offset;
    return -1;
  };

  /** The end of a balanced group starting at `k` (at its opener), or the end of the line for a broken one. */
  const groupEnd = (k: number, open: string, close: string): number => {
    let depth = 0;
    for (let j = k; j < n; j++) {
      const c = text[j]!;
      if (c === '\\') {
        j++;
        continue;
      }
      if (c === '%') {
        const nl = text.indexOf('\n', j);
        if (nl < 0) return n;
        j = nl;
        continue;
      }
      if (c === open) depth++;
      else if (c === close && --depth === 0) return j + 1;
      if (open === '[' && c === '\n' && text[j + 1] === '\n') return j; // a blank line ends a broken option
    }
    return n;
  };

  while (i < n) {
    const jump = skipTo(i);
    if (jump >= 0) {
      i = Math.max(i + 1, jump);
      continue;
    }
    const c = text[i]!;
    // the arguments a command still owes
    if (pendingArgs > 0 || pendingOptions) {
      if (c === ' ' || c === '\t' || (c === '\n' && text[i + 1] !== '\n')) {
        i++;
        continue;
      }
      if (c === '[' && pendingOptions) {
        i = groupEnd(i, '[', ']');
        continue;
      }
      if (c === '{' && pendingArgs > 0) {
        i = groupEnd(i, '{', '}');
        pendingArgs--;
        continue;
      }
      if (c === '*' && pendingOptions) {
        i++;
        continue;
      }
      pendingArgs = 0;
      pendingOptions = false;
    }
    if (c === '%') {
      // a magic comment (`% !TEX program = lualatex`) is settings, not prose; other comments are
      const lineStart = text.lastIndexOf('\n', i - 1) + 1;
      if (/^\s*%\s*!/.test(text.slice(lineStart, i + 3))) {
        const nl = text.indexOf('\n', i);
        i = nl < 0 ? n : nl;
        continue;
      }
      i++;
      continue;
    }
    if (c === '\\') {
      const next = text[i + 1];
      if (isAsciiLetter(next)) {
        let j = i + 1;
        while (j < n && isAsciiLetter(text[j])) j++;
        const name = text.slice(i + 1, j);
        // an accented letter or a letter command starts a word: read it as one
        if ((ACCENT_WORDS.has(name) && /^(\s*\{?\s*\\?[A-Za-z])/.test(text.slice(j, j + 4))) || LETTER_WORDS.has(name)) {
          // Not an accent after all (`\c{abc}`, a document's own `\v{x}`): an ordinary command.
          const e = readWord(i);
          if (e > i) {
            i = e;
            continue;
          }
        }
        i = j;
        if (name === 'begin' || name === 'end') {
          let k = i;
          while (text[k] === ' ') k++;
          if (text[k] === '{') {
            const e = groupEnd(k, '{', '}');
            const env = text.slice(k + 1, e - 1).trim();
            i = e;
            if (name === 'begin' && CODE_ENVS.test(env)) {
              const endTag = `\\end{${env}}`;
              const at = text.indexOf(endTag, i);
              i = at < 0 ? n : at + endTag.length;
              continue;
            }
            // `\begin{tabular}{lll}`, `\begin{figure}[htbp]`, `\begin{minipage}{0.5\textwidth}`: options and specs
            if (name === 'begin') {
              pendingArgs = env === 'document' ? 0 : /^(tabular\*|tabularx|tabulary|xltabular)$/.test(env) ? 2 : /^(tabular|array|longtable\*?|multicols\*?|minipage|wrapfigure|wraptable|subfigure|subtable|alignat\*?|alignedat|list|tabbing|adjustbox|tcolorbox|mdframed)$/.test(env) ? (/^(wrapfigure|wraptable|list)$/.test(env) ? 2 : 1) : 0;
              pendingOptions = true;
            }
          }
          continue;
        }
        if (name === 'def' || name === 'gdef' || name === 'edef' || name === 'xdef' || name === 'let') {
          // `\def\name#1#2{…}`: the name, the parameters and the body
          let k = i;
          while (text[k] === ' ') k++;
          if (text[k] === '\\') {
            k++;
            while (k < n && isAsciiLetter(text[k])) k++;
          }
          while (k < n && text[k] !== '{' && text[k] !== '\n') k++;
          i = name === 'let' ? k : text[k] === '{' ? groupEnd(k, '{', '}') : k;
          continue;
        }
        // natbib's and biblatex's citation commands (`\citep`, `\parencite`, `\textcites`) and `\figref`-style references
        const owed = NAME_ARGS[name] ?? (/cite/i.test(name) ? Infinity : /ref$/.test(name) ? 1 : 0);
        pendingArgs = owed === Infinity ? 1e9 : owed;
        pendingOptions = !PROSE_OPTIONS.has(name);
        continue;
      }
      // a control symbol: an accent starts (or continues) a word; anything else ends one
      if (next !== undefined && ACCENT_SYMBOLS.has(next) && /^\s*\{?\s*\\?[A-Za-z]/.test(text.slice(i + 2, i + 6))) {
        const e = readWord(i);
        if (e > i) {
          i = e;
          continue;
        }
      }
      i += 2;
      continue;
    }
    if (isLetter(c) || (c === '{' && /^\{\\(['"^`~=.]|[uvHckrdbt]\b|ss|o|ae|oe|aa|l)/.test(text.slice(i, i + 5)))) {
      // a URL, an e-mail address or a file name is not prose
      const tail = text.slice(i, i + 12);
      if (/^(https?|ftp|file|mailto):/i.test(tail) || /^www\./i.test(tail)) {
        const m = /^[^\s{}%]*/.exec(text.slice(i))!;
        i += Math.max(1, m[0].length);
        continue;
      }
      // `{\label{…}`, `{\large …}`, `{\omega}` look like `{\l}` and `{\o}` from their first
      // characters and are not: the brace is passed, and the command is read as a command. Every
      // call of readWord is followed by this test: where it reads nothing, the scan must still move.
      const e = readWord(i);
      i = e > i ? e : i + 1;
      continue;
    }
    i++;
  }
  return out;

  /** Read a word from `start`; record it if it is one to check. Returns where it ends. */
  function readWord(start: number): number {
    let j = start;
    let tex = false;
    for (;;) {
      const c = text[j];
      if (c === undefined) break;
      if (isLetter(c)) {
        j++;
        continue;
      }
      if ((c === "'" || c === '’') && isLetter(text[j + 1]) && isLetter(text[j - 1])) {
        j++;
        continue;
      }
      if (c === '\\') {
        const d = text[j + 1];
        if (d === '-' && isLetter(text[j + 2])) {
          tex = true;
          j += 2;
          continue;
        }
        if (d !== undefined && ACCENT_SYMBOLS.has(d)) {
          const m = /^\\.\s*(?:\{\s*\\?[A-Za-z]\s*\}|\\?[A-Za-z])/.exec(text.slice(j, j + 8));
          if (m) {
            tex = true;
            j += m[0].length;
            continue;
          }
        }
        if (isAsciiLetter(d)) {
          let k = j + 1;
          while (k < n && isAsciiLetter(text[k])) k++;
          const name = text.slice(j + 1, k);
          if (ACCENT_WORDS.has(name)) {
            const m = /^\s*(?:\{\s*\\?[A-Za-z]\s*\}|\s\\?[A-Za-z])/.exec(text.slice(k, k + 6));
            if (m) {
              tex = true;
              j = k + m[0].length;
              continue;
            }
          }
          if (LETTER_WORDS.has(name)) {
            tex = true;
            j = k;
            if (text[j] === '{' && text[j + 1] === '}') j += 2;
            else if (text[j] === ' ' && isLetter(text[j + 1])) j++;
            continue;
          }
        }
        break;
      }
      if (c === '{' && /^\{\\(['"^`~=.]|[uvHckrdbt][\s{]|ss\}|o\}|ae\}|oe\}|aa\}|l\})/.test(text.slice(j, j + 6))) {
        const e = text.indexOf('}', j);
        if (e > j && e - j < 10) {
          tex = true;
          j = e + 1;
          continue;
        }
      }
      break;
    }
    const raw = text.slice(start, j);
    const before = text[start - 1];
    const after = text[j];
    // names and paths: next to digits, `_`, `/`, `.letter`, `@`, `:`, `=`, inside a dotted name
    const joined =
      (before !== undefined && /[0-9_/@=]/.test(before)) ||
      (after !== undefined && /[0-9_/@=]/.test(after)) ||
      (after === '.' && isLetter(text[j + 1])) ||
      (before === '.' && isLetter(text[start - 2])) ||
      (after === ':' && isLetter(text[j + 1])) ||
      (after === '\\' && text[j + 1] === '_');
    if (joined) {
      // the whole dotted or slashed name goes
      let k = j;
      while (k < n && /[^\s{}\\%,;()[\]]/.test(text[k]!)) k++;
      return Math.max(k, j);
    }
    const word = tex ? cleanTeX(raw.replace(/\\-/g, '')).replace(/\s+/g, '') : raw;
    if (word.length >= 2 && !/^\p{Lu}+$/u.test(word) && !/\p{Ll}\p{Lu}/u.test(word)) out.push({ from: offset + start, to: offset + j, word: word.replace(/’/g, "'") });
    return j;
  }
}

/** Token types of latex.ts that are never prose. */
export const NOT_PROSE_TOKENS = new Set([
  'math', 'mathDelim', 'mathCommand', 'mathOp', 'verbatim',
  // a `.bib` file's nodes (bib/language.ts): only fields of running text (`ProseValue`) and comments are prose
  'EntryType', 'Key', 'FieldName', 'StringName', 'Value', 'MacroRef', 'Number', 'TexCommand', 'Math', 'CommentBlock',
]);
