/**
 * Word count as `texcount` counts by default (TeXcount 3.2, TeX Live; handover/project-tools.md
 * and docs/11 §5 "Word count"), ported rule for rule from its parser so the numbers agree: the
 * same word pattern, the same macro and environment rules (core and package rules), the same
 * states (text, headers, floats, math, preamble, excluded). Pure; runs in the renderer's tools
 * worker.
 *
 * What is counted, as texcount: words of running text, and words of headings (\section{…},
 * \title{…}); not commands, not the arguments of commands that take non-text arguments
 * (\label, \ref, \cite keys, lengths, file names), not math (each formula is counted as one
 * formula, not as words), not comments, not the preamble (except \title), not tabular, verbatim
 * or tikzpicture contents. Captions and footnotes are counted apart (texcount's "words outside
 * text"); this counter splits those into captions and notes (\footnote, \footnotetext, \marginpar,
 * \thanks, \endnote).
 *
 * Differences from texcount, on purpose:
 * - included files (\input, \include, \subfile, \import) are always followed, as `texcount
 *   -merge` does (texcount's default counts only the file named);
 * - `%TC:` instructions other than ignore/endignore and break are read as comments;
 * - a word is matched over the whole file, not paragraph by paragraph (texcount's "fast" reading
 *   cuts the text at blank lines; nothing it matches spans one, so this changes no count).
 */

// ---------------------------------------------------------------- counts

export interface Counts {
  /** Words of running text. */
  text: number;
  /** Words in headings and the title. */
  headers: number;
  /** Words in captions. */
  captions: number;
  /** Words in footnotes, margin notes, endnotes, \thanks. */
  notes: number;
  /** Headings. */
  headings: number;
  /** Floats (figure, table, …). */
  floats: number;
  inlineMath: number;
  displayMath: number;
}

export const zeroCounts = (): Counts => ({ text: 0, headers: 0, captions: 0, notes: 0, headings: 0, floats: 0, inlineMath: 0, displayMath: 0 });

/** The number the status bar shows: running text and headings, as texcount's sum of the two. */
export const words = (c: Counts): number => c.text + c.headers;

export interface Section {
  title: string;
  /** 0 part, 1 chapter, 2 section, 3 subsection, 4 subsubsection; -1 for the text before the first heading. */
  level: number;
  file: string;
  /** 1-based line of the heading command. */
  line: number;
  counts: Counts;
}

export interface CountResult {
  total: Counts;
  sections: Section[];
  /** Files read, in the order they were first included. */
  files: string[];
  /** Files named by \input/\include that `read` did not have. */
  missing: string[];
  /** For each file, the section in force where it was first included (to place a cursor before its first heading). */
  entered: Record<string, number>;
}

// ---------------------------------------------------------------- states (texcount's numbers)

const IGNORE = -1;
const MATH = -2;
const FLOAT = -10;
const XX = -20;
const XXX = -30;
const XALL = -40;
const SPECARG = -90;
const PREAMBLE = -99;
const TEXT = 1;
const HEADER = 2;
const OTHER = 3; // captions
const TO_HEADER = 4;
const TO_FLOAT = 5;
const TO_IMATH = 6;
const TO_DMATH = 7;
const NOTE = 8; // texcount's "otherword", for notes: split from captions here
const OPTION = -1000;
const NOOPTION = -1001;
const AUTOOPTION = -1002;
const EXCLUDE_ = -10;

type CountKey = keyof Counts;

const STATE_CNT: Record<number, CountKey> = { [TEXT]: 'text', [HEADER]: 'headers', [OTHER]: 'captions', [NOTE]: 'notes' };
const TRANSITION: Record<number, [number, CountKey]> = {
  [TO_HEADER]: [HEADER, 'headings'],
  [TO_FLOAT]: [FLOAT, 'floats'],
  [TO_IMATH]: [MATH, 'inlineMath'],
  [TO_DMATH]: [MATH, 'displayMath'],
};
const PRIORITY = [XALL, XXX, XX, SPECARG, FLOAT, MATH, IGNORE, PREAMBLE, TO_FLOAT, TO_HEADER, TO_IMATH, TO_DMATH, OTHER, NOTE, HEADER, TEXT];

const KEY_STATE: Record<string, number> = {
  text: TEXT, word: TEXT, w: TEXT,
  header: TO_HEADER, heading: TO_HEADER, head: TO_HEADER,
  headertext: HEADER, headerword: HEADER, hword: HEADER, hw: HEADER,
  otherword: OTHER, other: OTHER, oword: OTHER, ow: OTHER,
  note: NOTE,
  float: TO_FLOAT, table: TO_FLOAT, figure: TO_FLOAT,
  inline: TO_IMATH, inlinemath: TO_IMATH, imath: TO_IMATH, eq: TO_IMATH,
  displaymath: TO_DMATH, dsmath: TO_DMATH, dmath: TO_DMATH, ds: TO_DMATH,
  ignore: IGNORE, x: IGNORE,
  ismath: MATH, isfloat: FLOAT,
  xx: XX, xxx: XXX, xall: XALL,
  specarg: SPECARG, specialargument: SPECARG,
  '[': OPTION, nooption: NOOPTION, nooptions: NOOPTION, autooption: AUTOOPTION,
};

const stateIsText = (s: number): boolean => s >= TEXT;
const stateIsParsed = (s: number): boolean => s >= TEXT || s === PREAMBLE;
const stateIsExclude = (s: number): boolean => s <= EXCLUDE_;
const stateIncEnvir = (s: number): boolean => s > XX;

function newState(sub: number, old: number | undefined): number {
  if (old === undefined) return sub;
  for (const st of PRIORITY) if (old === st || sub === st) return st;
  return old;
}

/** A rule: a number of ignored arguments, or one state per argument. */
type Rule = number[];
const rule = (r: number | string[]): Rule => (typeof r === 'number' ? Array(r).fill(IGNORE) : r.map((k) => KEY_STATE[k] ?? IGNORE));

// ---------------------------------------------------------------- texcount's rule tables

function add(map: Map<string, Rule>, r: number | string[], ...names: string[]): void {
  const v = rule(r);
  for (const n of names) map.set(n, v);
}

interface Rules {
  macro: Map<string, Rule>;
  preamble: Map<string, Rule>;
  floatInc: Map<string, Rule>;
  packageInc: Map<string, Rule>;
  envir: Map<string, number>;
  macroCount: Map<string, number | CountKey[]>;
  fileInclude: Map<string, string>;
  packages: Set<string>;
}

function coreRules(): Rules {
  const macro = new Map<string, Rule>();
  const preamble = new Map<string, Rule>();
  const floatInc = new Map<string, Rule>();
  const packageInc = new Map<string, Rule>();
  add(packageInc, ['[', 'ignore', 'specialargument'], '\\usepackage', '\\RequirePackage');
  add(preamble, ['header'], '\\title');
  add(preamble, ['note'], '\\thanks');
  add(preamble, ['xxx', 'xxx'], '\\newcommand', '\\renewcommand');
  add(preamble, ['xxx', 'xxx', 'xxx'], '\\newenvironment', '\\renewenvironment');
  add(floatInc, ['otherword'], '\\caption');
  for (const m of [preamble, floatInc, packageInc]) for (const [k, v] of m) macro.set(k, v);
  add(macro, ['text'], '\\textnormal', '\\textrm', '\\textit', '\\textbf', '\\textsf', '\\texttt', '\\textsc', '\\textsl', '\\textup', '\\textmd',
    '\\makebox', '\\mbox', '\\framebox', '\\fbox', '\\uppercase', '\\lowercase', '\\textsuperscript', '\\textsubscript', '\\citetext');
  add(macro, ['[', 'text'], '\\item');
  add(macro, ['[', 'ignore'], '\\linebreak', '\\nolinebreak', '\\pagebreak', '\\nopagebreak');
  add(macro, 0, '\\maketitle', '\\indent', '\\noindent', '\\centering', '\\raggedright', '\\raggedleft', '\\clearpage', '\\cleardoublepage', '\\newline', '\\newpage',
    '\\smallskip', '\\medskip', '\\bigskip', '\\vfill', '\\hfill', '\\hrulefill', '\\dotfill',
    '\\normalsize', '\\small', '\\footnotesize', '\\scriptsize', '\\tiny', '\\large', '\\Large', '\\LARGE', '\\huge', '\\Huge',
    '\\normalfont', '\\em', '\\rm', '\\it', '\\bf', '\\sf', '\\tt', '\\sc', '\\sl',
    '\\rmfamily', '\\sffamily', '\\ttfamily', '\\upshape', '\\itshape', '\\slshape', '\\scshape', '\\mdseries', '\\bfseries',
    '\\selectfont', '\\tableofcontents', '\\listoftables', '\\listoffigures');
  add(macro, 1, '\\begin', '\\end', '\\documentclass', '\\documentstyle', '\\hyphenation', '\\pagestyle', '\\thispagestyle', '\\author', '\\date',
    '\\bibliographystyle', '\\bibliography', '\\pagenumbering', '\\markright', '\\includeonly', '\\includegraphics', '\\special',
    '\\label', '\\ref', '\\pageref', '\\bibitem', '\\eqlabel', '\\eqref', '\\hspace', '\\vspace', '\\addvspace', '\\newsavebox', '\\usebox',
    '\\newlength', '\\newcounter', '\\stepcounter', '\\refstepcounter', '\\usecounter', '\\fontfamily', '\\fontseries',
    '\\alph', '\\arabic', '\\fnsymbol', '\\roman', '\\value', '\\typeout', '\\typein', '\\cline');
  add(macro, 2, '\\newfont', '\\newtheorem', '\\sbox', '\\savebox', '\\rule', '\\markboth', '\\setlength', '\\addtolength', '\\settodepth', '\\settoheight', '\\settowidth',
    '\\setcounter', '\\addtocontents', '\\addtocounter', '\\fontsize');
  add(macro, 3, '\\addcontentsline');
  add(macro, 6, '\\DeclareFontShape');
  add(macro, ['[', 'text', 'ignore'], '\\cite', '\\nocite', '\\citep', '\\citet', '\\citeauthor', '\\citeyear', '\\citeyearpar', '\\citealp', '\\citealt',
    '\\Citep', '\\Citet', '\\Citealp', '\\Citealt', '\\Citeauthor');
  add(macro, ['ignore', 'text'], '\\parbox', '\\raisebox');
  add(macro, ['note'], '\\marginpar', '\\footnote', '\\footnotetext');
  add(macro, ['header'], '\\title', '\\part', '\\chapter', '\\section', '\\subsection', '\\subsubsection', '\\paragraph', '\\subparagraph');
  add(macro, ['xxx', 'xxx', 'text'], '\\multicolumn');
  add(macro, ['xxx', 'xxx'], '\\newcommand', '\\renewcommand');
  add(macro, ['xxx', 'xxx', 'xxx'], '\\newenvironment', '\\renewenvironment');
  // environment parameters
  add(macro, 1, 'beginthebibliography', 'beginlrbox', 'beginminipage');
  add(macro, 2, 'beginlist');
  add(macro, ['ignore'], 'beginletter');
  add(macro, ['xxx'], 'begintabular');
  add(macro, ['ignore', 'xxx'], 'begintabular*');
  add(macro, ['[', 'text'], 'begintheorem', 'beginthm', 'beginlemma', 'begindefinition', 'begincorollary', 'beginexample', 'beginproof', 'beginpf');
  add(macro, ['nooptions'], 'beginverbatim');

  const envir = new Map<string, number>();
  const env = (s: string, ...names: string[]): void => names.forEach((n) => envir.set(n, KEY_STATE[s]!));
  env('ignore', 'titlepage', 'tabbing', 'tabular', 'tabular*', 'thebibliography', 'lrbox');
  env('text', 'document', 'letter', 'center', 'flushleft', 'flushright', 'abstract', 'quote', 'quotation', 'verse', 'minipage', 'description', 'enumerate', 'itemize', 'list',
    'theorem', 'thm', 'lemma', 'definition', 'corollary', 'example', 'proof', 'pf');
  env('inlinemath', 'math');
  env('displaymath', 'displaymath', 'equation', 'equation*', 'eqnarray', 'eqnarray*', 'align', 'align*');
  env('float', 'float', 'picture', 'figure', 'figure*', 'table', 'table*');
  env('xall', 'verbatim', 'tikzpicture');

  const macroCount = new Map<string, number | CountKey[]>([
    ['\\LaTeX', 1],
    ['\\TeX', 1],
    ['beginabstract', ['headings', 'headers']],
  ]);
  const fileInclude = new Map([
    ['\\input', 'input'],
    ['\\include', 'texfile'],
  ]);
  return { macro, preamble, floatInc, packageInc, envir, macroCount, fileInclude, packages: new Set() };
}

interface PackageRules {
  macro?: Array<[number | string[], ...string[]]>;
  envir?: Array<[string, ...string[]]>;
  macroCount?: Array<[string, number]>;
  fileInclude?: Array<[string, string]>;
  sub?: string[];
}

const COLOR: PackageRules = {
  macro: [
    [['ignore', 'text'], '\\textcolor', '\\colorbox'],
    [1, '\\color', '\\pagecolor'],
    [0, '\\normalcolor'],
    [['ignore', 'ignore', 'text'], '\\fcolorbox'],
    [3, '\\definecolor'],
    [4, "'DefineNamedColor"],
  ],
};

const PACKAGES: Record<string, PackageRules> = {
  alltt: { envir: [['xall', 'alltt']] },
  babel: {
    envir: [['text', 'otherlanguage', 'otherlanguage*']],
    macro: [[1, '\\selectlanguage', 'beginotherlanguage', 'beginotherlanguage*'], [['ignore', 'text'], '\\foreignlanguage']],
  },
  comment: { envir: [['xxx', 'comment']] },
  color: COLOR,
  endnotes: { macro: [[['note'], '\\endnote', '\\endnotetext', '\\addtoendnotetext']] },
  etoolbox: { macro: [[['xxx', 'ignore', 'ignore', 'ignore'], '\\apptocmd', '\\pretocmd'], [['xxx', 'xxx', 'xxx', 'ignore', 'ignore'], '\\patchcmd']] },
  fancyhdr: { macro: [[1, '\\fancyhf', '\\lhead', '\\chead', '\\rhead', '\\lfoot', '\\cfoot', '\\rfoot']] },
  geometry: { macro: [[1, '\\geometry', '\\newgeometry', '\\savegeometry', '\\loadgeometry'], [0, '\\restoregeometry']] },
  graphicx: {
    macro: [
      [1, '\\DeclareGraphicsExtensions', '\\graphicspath', '\\rotatebox', '\\scalebox', '\\reflectbox', '\\resizebox'],
      [['[', 'ignore', 'ignore'], '\\includegraphics'],
      [['[', 'ignore', '[', 'ignore', '[', 'ignore', 'ignore'], '\\includegraphics*'],
    ],
  },
  hyperref: {
    macro: [
      [['[', 'ignore', 'text'], '\\hyperref'],
      [1, '\\url', '\\nolinkurl', '\\hyperbaseurl', '\\autoref', '\\autopageref', '\\hypersetup', '\\urlstyle', '\\hypercalcbp'],
      [['ignore', 'text'], '\\href', '\\hyperlink', '\\hypertarget', '\\hyperimage'],
      [['ignore', 'ignore', 'text'], '\\hyperdef'],
      [0, '\\phantomsection'],
      [2, '\\pdfbookmark', '\\currentpdfbookmark', '\\subpdfbookmark', '\\belowpdfbookmark', '\\pdfstringref', '\\Acrobatmenu'],
      [['text', 'ignore'], '\\texorpdfstring'],
    ],
    macroCount: [
      ['\\url', 1],
      ['\\nolinkurl', 1],
    ],
  },
  import: {
    fileInclude: [
      ['\\import', 'dir file'],
      ['\\subimport', 'subdir file'],
      ['\\inputfrom', 'dir file'],
      ['\\subinputfrom', 'subdir file'],
      ['\\includefrom', 'dir file'],
      ['\\subincludefrom', 'subdir file'],
    ],
  },
  inputenc: { macro: [[1, '\\inputencoding']] },
  listings: { envir: [['xall', 'lstlisting']], macro: [[['ignore'], '\\lstset', '\\lstinputlisting']] },
  psfig: { macro: [[1, '\\psfig']] },
  sectsty: {
    macro: [
      [1, '\\allsectionsfont', '\\partfont', '\\chapterfont', '\\sectionfont', '\\subsectionfont', '\\subsubsectionfont', '\\paragraphfont', '\\subparagraphfont',
        '\\minisecfont', '\\partnumberfont', '\\parttitlefont', '\\chapternumberfont', '\\chaptertitlefont'],
      [0, '\\nohang'],
    ],
  },
  // texcount's table assigns setspace twice; the second assignment (\url only) is the one in force
  setspace: { envir: [['text', 'singlespace', 'singlespace*', 'onehalfspace', 'doublespace', 'spacing']], macro: [[1, '\\url']] },
  subfiles: { fileInclude: [['\\subfile', 'file']] },
  url: { macro: [[1, '\\url', '\\urlstyle'], [2, '\\urldef'], [['ignore', 'xxx'], '\\DeclareUrlCommand']] },
  wrapfig: { envir: [['float', 'wrapfigure', 'wraptable']], macro: [[2, 'beginwrapfigure', 'beginwraptable']] },
  xcolor: { macro: [...COLOR.macro!, [2, '\\colorlet']] },
  xparse: { sub: ['etoolbox'] },
};

function includePackage(r: Rules, name: string): void {
  if (r.packages.has(name)) return;
  r.packages.add(name);
  const p = PACKAGES[name];
  if (!p) return;
  for (const [ru, ...names] of p.macro ?? []) add(r.macro, ru, ...names);
  for (const [s, ...names] of p.envir ?? []) for (const n of names) r.envir.set(n, KEY_STATE[s]!);
  for (const [n, c] of p.macroCount ?? []) r.macroCount.set(n, c);
  for (const [n, t] of p.fileInclude ?? []) r.fileInclude.set(n, t);
  for (const s of p.sub ?? []) includePackage(r, s);
}

// ---------------------------------------------------------------- tokens

const NOT_ALPHA = '\\p{Ideographic}\\p{sc=Katakana}\\p{sc=Hiragana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Hangul}';
const LETTER_CHAR = `(?:(?![${NOT_ALPHA}])[\\p{Alphabetic}\\p{Nd}])`;
const LETTER_MACROS = 'ae|AE|o|O|aa|AA|oe|OE|ss|alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lamda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega';
const LETTER = `(?:${LETTER_CHAR}|\\\\['"\`~^=](?:${LETTER_CHAR}|\\{${LETTER_CHAR}\\})|\\\\(?:${LETTER_MACROS})(?:\\{\\}|\\s+|(?![A-Za-z0-9_])))`;
const WORD_SRC = `(?:(?:${LETTER})+|\\{(?:${LETTER})+\\}(?:${LETTER})+)(?:[-'.]?(?:(?:${LETTER})+|\\{(?:${LETTER})+\\}))*|[${NOT_ALPHA}]`;
const WORD_RE = new RegExp(WORD_SRC, 'uy');
const SIMPLE_WORD_RE = new RegExp(`^(?:${WORD_SRC})$`, 'u');
const WCHAR_RE = /[\p{L}\p{N}_]/uy;
const SPACE_RE = /[ \t\f]+/y;
const MACRO_RE = /\\(?:[a-zA-Z@]+|[^a-zA-Z@\s])/y;
const OPTION_RE = /\[[^[\]\n]*\]/y;

const T = { Space: 0, Linebreak: 1, Word: 2, Macro: 3, Math: 4, Brace: 5, Bracket: 6, Symbol: 7, Comment: 8, Tc: 9, End: 10 } as const;
type T = (typeof T)[keyof typeof T];

const STAR_RE = /\*/y;
const REST_OF_LINE_RE = /[^\r\n]*/y;
const OPT_OPEN_RE = /\s*\[/y;
const ENV_NAME_RE = /\{([^{}\s]+)\}[ \t\r\f]*/y;
const DOCCLASS_RE = /\{\s*([^{}\s]+)\s*\}/y;
const DEF_RE = /[^{]*(?=\{)/y;
const NONSPACE_RE = /\S/y;
const INPUT_RES = [/\s*\{([^{}\s]+)\}/y, /\s*([^{}%\\\s]+)/y, /\s*\{(.+?)\}/y];
const FILE_ARG_RE = /\s*\{([^{}%]*)\}/y;
const HEADING_RE = /^\*?(?:\s*\[[^\]]*?\])*\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/;

interface Source {
  file: string;
  text: string;
  pos: number;
  /** Line counting, kept as reading moves on: the line at `linePos`. */
  line: number;
  linePos: number;
}

const source = (file: string, text: string): Source => ({ file, text, pos: 0, line: 1, linePos: 0 });

const BREAKS: Record<string, number> = {
  '\\part': 0,
  '\\chapter': 1,
  '\\section': 2,
  '\\subsection': 3,
  '\\subsubsection': 4,
};

/** The text of a heading's argument for the table: commands dropped, groups opened. */
function headingTitle(raw: string): string {
  return raw
    .replace(/\\(?:label|index|footnote)\s*\{[^{}]*\}/g, '')
    .replace(/\\[a-zA-Z@]+\*?\s*/g, '')
    .replace(/[{}$~]/g, (c) => (c === '~' ? ' ' : ''))
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------- the parser

export interface CountOptions {
  /** The text of a file by the name an \input/\include gives (already resolved against the project), or null. */
  read?: (name: string) => string | null;
  /** Resolve an include's name to a project file name (adds `.tex` as TeX would). */
  resolve?: (name: string, kind: 'input' | 'texfile' | 'file', dir?: string) => string[];
  /** Collect sections (headings). Default true. */
  sections?: boolean;
}

class Parser {
  readonly rules = coreRules();
  readonly total = zeroCounts();
  readonly sections: Section[] = [];
  readonly files: string[] = [];
  readonly missing = new Set<string>();
  readonly entered: Record<string, number> = {};
  current: Counts;
  stack: Source[] = [];
  src: Source;
  eof = false;
  next: string | null = null;
  type: T = T.End;
  readonly options: CountOptions;

  constructor(file: string, text: string, options: CountOptions) {
    this.options = options;
    this.src = source(file, text);
    this.files.push(file);
    this.entered[file] = 0;
    this.current = zeroCounts();
    this.sections.push({ title: '', level: -1, file, line: 1, counts: this.current });
  }

  inc(key: CountKey, n = 1): void {
    this.total[key] += n;
    this.current[key] += n;
  }

  // ---- reading

  /** The current file is read to its end (an included file ends where it ends: parseInclude). */
  #atEnd(): boolean {
    return this.src.pos >= this.src.text.length;
  }

  #set(text: string, type: T, length: number): string {
    this.src.pos += length;
    this.next = text;
    this.type = type;
    return text;
  }

  #sticky(re: RegExp): string | null {
    re.lastIndex = this.src.pos;
    const m = re.exec(this.src.text);
    return m ? m[0] : null;
  }

  #rawToken(simple: boolean): string | null {
    while (!this.eof) {
      if (this.#atEnd()) {
        this.eof = true;
        break;
      }
      const text = this.src.text;
      const p = this.src.pos;
      const ch = text[p]!;
      if (ch === ' ' || ch === '\t' || ch === '\f') {
        const s = this.#sticky(SPACE_RE)!;
        return this.#set(s, T.Space, s.length);
      }
      if (ch === '\n' || ch === '\r') {
        const len = ch === '\r' && text[p + 1] === '\n' ? 2 : 1;
        return this.#set(text.slice(p, p + len), T.Linebreak, len);
      }
      if (!simple) {
        const w = this.#sticky(WORD_RE);
        if (w) return this.#set(w, T.Word, w.length);
      } else {
        const c = this.#sticky(WCHAR_RE);
        if (c) return this.#set(c, SIMPLE_WORD_RE.test(c) ? T.Word : T.Symbol, c.length);
      }
      if (ch === '\\') {
        const n = text[p + 1];
        if (n === '{' || n === '}' || n === '%') return this.#set(text.slice(p, p + 2), T.Symbol, 2);
        const m = this.#sticky(MACRO_RE);
        if (m) return this.#set(m, T.Macro, m.length);
        return this.#set(ch, T.End, 1);
      }
      if (ch === '$') {
        const len = text[p + 1] === '$' ? 2 : 1;
        return this.#set(text.slice(p, p + len), T.Math, len);
      }
      if (ch === '{' || ch === '}') return this.#set(ch, T.Brace, 1);
      if (ch === '[' || ch === ']') return this.#set(ch, T.Bracket, 1);
      if (ch === '%') {
        REST_OF_LINE_RE.lastIndex = p;
        const comment = REST_OF_LINE_RE.exec(text)![0];
        if (/^%+TC:\s*endignore\b/i.test(comment)) {
          this.#set(comment, T.Tc, comment.length);
          return (this.next = '%TC:endignore');
        }
        if (/^%+tc:/i.test(comment)) return this.#set(comment, T.Tc, comment.length);
        return this.#set(comment, T.Comment, comment.length);
      }
      const s = String.fromCodePoint(text.codePointAt(p)!);
      return this.#set(s, /['"`:.,()!+\-*=/^_@<>~#&]/.test(ch) ? T.Symbol : T.End, s.length);
    }
    this.next = null;
    return null;
  }

  /** The next token, comments and line breaks skipped. */
  token(simple = false): string | null {
    for (;;) {
      const t = this.#rawToken(simple);
      if (t === null) return null;
      if (this.type === T.Comment || this.type === T.Linebreak) continue;
      return t;
    }
  }

  /** Gobble spaces, line breaks and comments (not %TC: lines). */
  gobbleSpace(): void {
    for (;;) {
      if (this.#atEnd()) return;
      const text = this.src.text;
      let p = this.src.pos;
      while (p < text.length && (text[p] === ' ' || text[p] === '\t' || text[p] === '\f' || text[p] === '\n' || text[p] === '\r')) p++;
      this.src.pos = p;
      if (p >= text.length) continue;
      if (text[p] === '%' && !/^%TC:/i.test(text.slice(p, p + 4))) {
        REST_OF_LINE_RE.lastIndex = p;
        this.src.pos = p + REST_OF_LINE_RE.exec(text)![0].length;
        continue;
      }
      return;
    }
  }

  /** The rest of the current source from here, up to `n` characters (texcount's look at 'line'). */
  ahead(n = 4096): string {
    if (this.#atEnd()) return '';
    return this.src.text.slice(this.src.pos, this.src.pos + n);
  }

  /** Remove a match of the sticky `re` at the reading position; returns the match or null. */
  take(re: RegExp): RegExpExecArray | null {
    if (this.#atEnd()) return null;
    re.lastIndex = this.src.pos;
    const m = re.exec(this.src.text);
    if (m) this.src.pos += m[0].length;
    return m;
  }

  gobbleOption(): string | null {
    this.gobbleSpace();
    if (this.#atEnd()) return null;
    const m = this.#sticky(OPTION_RE);
    if (m) this.src.pos += m.length;
    return m;
  }

  gobbleOptions(): void {
    while (this.gobbleOption() !== null);
  }

  // ---- parsing (texcount's _parse_unit and friends)

  parseAll(state = TEXT): void {
    while (!this.eof) this.parseUnit(state);
  }

  /**
   * Parse one unit (a token, a group) in `state`, or, with `end`, up to the token `end`.
   * `param`: a macro argument (a single token when not a group).
   */
  parseUnit(state: number, end?: string, param = false): string[] {
    const tr = TRANSITION[state];
    if (tr) {
      this.inc(tr[1]);
      state = tr[0];
    }
    const simple = param;
    const specarg: string[] = [];
    for (let next = this.token(simple); next !== null; next = this.token(simple)) {
      if (end !== undefined && end === next) return specarg;
      if (state === PREAMBLE && next === '\\begin' && /^\{\s*document\s*\}/.test(this.ahead(40))) state = TEXT;
      if (state === XALL) {
        // ignore everything
      } else if (this.type === T.Space) {
        // nothing
      } else if (next === '{') {
        specarg.push(...this.parseUnit(state, '}'));
      } else if (next === '}') {
        // unbalanced: texcount reports an error and goes on
      } else if (this.type === T.Tc) {
        this.parseTc(next);
      } else if (state === SPECARG) {
        specarg.push(next);
      } else if (this.type === T.Word) {
        const cnt = STATE_CNT[state];
        if (cnt) this.inc(cnt);
      } else if (state === XXX) {
        // ignore remaining tokens
      } else if (next === '\\documentclass') {
        this.gobbleOption();
        const m = this.take(DOCCLASS_RE);
        if (m) includePackage(this.rules, `class%${m[1]}`);
        else this.parseUnit(IGNORE);
        while (!this.eof) specarg.push(...this.parseUnit(PREAMBLE));
      } else if (this.type === T.Macro) {
        this.parseMacro(next, state);
      } else if (next === '$') {
        this.parseMath(state, 'inlineMath', '$');
      } else if (next === '$$') {
        if (end !== '$') this.parseMath(state, 'displayMath', '$$');
      }
      if (end === undefined) return specarg;
    }
    return specarg;
  }

  parseTc(next: string): void {
    const m = /^%+TC:\s*(\w+)\s*(.*)$/i.exec(next);
    if (!m) return;
    const instr = m[1]!.toLowerCase();
    if (instr === 'ignore') this.parseUnit(XALL, '%TC:endignore');
    else if (instr === 'break') this.#break(m[2]!.trim(), -1);
  }

  parseMath(state: number, cnt: CountKey, end: string): void {
    if (stateIsText(state)) this.inc(cnt);
    this.parseUnit(MATH, end);
  }

  #lineOf(): number {
    const s = this.src;
    if (s.pos < s.linePos) {
      s.line = 1;
      s.linePos = 0;
    }
    for (let i = s.text.indexOf('\n', s.linePos); i !== -1 && i < s.pos; i = s.text.indexOf('\n', i + 1)) {
      s.line++;
      s.linePos = i + 1;
    }
    return s.line;
  }

  #break(title: string, level: number): void {
    if (this.options.sections === false) return;
    this.current = zeroCounts();
    this.sections.push({ title, level, file: this.src.file, line: this.#lineOf(), counts: this.current });
  }

  countMacro(next: string, state: number): boolean {
    const def = this.rules.macroCount.get(next);
    if (def === undefined) return false;
    if (Array.isArray(def)) {
      for (const k of def) this.inc(k === 'text' ? (STATE_CNT[state] ?? 'text') : k);
    } else {
      const cnt = STATE_CNT[state];
      if (cnt) this.inc(cnt, def);
    }
    return true;
  }

  parseMacro(next: string, state: number): void {
    const level = BREAKS[next];
    if (level !== undefined && stateIsParsed(state) && !stateIsExclude(state)) {
      const m = HEADING_RE.exec(this.ahead(2000));
      this.#break(m ? headingTitle(m[1]!) : '', level);
    }
    let sub: Rule | undefined;
    let inc: string | undefined;
    if (next === '\\begin' && stateIncEnvir(state)) this.parseEnvir(state);
    else if (next === '\\end' && stateIncEnvir(state)) {
      // \end without \begin: texcount reports an error
    } else if (next === '\\verb') this.parseVerb();
    else if (stateIsParsed(state) && (sub = this.rules.packageInc.get(next))) {
      const args = this.gobbleParams(sub, 1, true);
      for (const p of args.join('').split(/\s*,\s*/)) if (p) includePackage(this.rules, p.trim());
    } else if (stateIsParsed(state) && (inc = this.rules.fileInclude.get(next))) {
      this.countMacro(next, state);
      this.parseInclude(state, inc);
    } else if (state === FLOAT && (sub = this.rules.floatInc.get(next))) {
      this.gobbleParams(sub, 1);
    } else if (state === PREAMBLE && (sub = this.rules.preamble.get(next))) {
      this.countMacro(next, TEXT);
      this.gobbleParams(sub, 1);
    } else if (stateIsExclude(state)) {
      this.gobbleOptions();
    } else if (next === '\\(') this.parseMath(state, 'inlineMath', '\\)');
    else if (next === '\\[') this.parseMath(state, 'displayMath', '\\]');
    else if (/^\\(def|edef|gdef|xdef)$/.test(next)) {
      this.take(DEF_RE);
      this.parseUnit(XX);
    } else if ((sub = this.rules.macro.get(next))) {
      this.countMacro(next, state);
      this.gobbleParams(sub, state);
    } else if (this.countMacro(next, state)) {
      // counted as words
    } else this.gobbleOptions();
  }

  /** texcount's __gobble_macro_parms: the arguments by the rule; returns special arguments' tokens. */
  gobbleParams(r: Rule, old: number, special = false): string[] {
    const out: string[] = [];
    const n = r.length;
    if (n > 0) this.take(STAR_RE);
    let auto = true;
    for (let j = 0; j < n; j++) {
      let p = r[j]!;
      if (p === OPTION) {
        p = r[++j] ?? IGNORE;
        if (this.take(OPT_OPEN_RE)) {
          this.gobbleSpace();
          this.parseUnit(newState(p, old), ']');
        }
      } else if (p === NOOPTION) auto = false;
      else if (p === AUTOOPTION) auto = true;
      else {
        if (auto) this.gobbleOptions();
        const args = this.parseUnit(newState(p, old), undefined, true);
        if (p === SPECARG && special) out.push(...args);
      }
    }
    if (auto) this.gobbleOptions();
    return out;
  }

  parseVerb(): void {
    this.take(STAR_RE);
    const d = this.take(NONSPACE_RE);
    if (!d) return;
    const close = this.src.text.indexOf(d[0], this.src.pos);
    if (close !== -1) this.src.pos = close + d[0].length;
  }

  parseEnvir(state: number): void {
    this.gobbleSpace();
    const m = this.take(ENV_NAME_RE);
    if (!m) return;
    const name = m[1]!;
    const key = `begin${name}`;
    this.countMacro(key, state);
    const def = this.rules.macro.get(key);
    if (def) this.gobbleParams(def, 1);
    else this.gobbleOptions();
    const defined = this.rules.envir.get(name);
    const sub = defined === undefined ? state : newState(defined, state);
    if (stateIncEnvir(sub)) {
      this.parseUnit(sub, '\\end');
      this.gobbleSpace();
      this.take(ENV_NAME_RE);
    } else {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const endRe = new RegExp(`\\s*\\{${esc}\\}[ \\t\\r\\f]*`, 'y');
      while (!this.eof) {
        this.parseUnit(sub, '\\end');
        if (this.take(endRe)) return;
      }
    }
  }

  parseInclude(state: number, kind: string): void {
    const names: string[] = [];
    let dir = '';
    if (kind === 'input') {
      const m = this.take(INPUT_RES[0]!) ?? this.take(INPUT_RES[1]!) ?? this.take(INPUT_RES[2]!);
      if (!m) return;
      names.push(...(this.options.resolve?.(m[1]!, 'input') ?? [m[1]!]));
    } else {
      for (const param of kind.split(/\s+|,/)) {
        const m = this.take(FILE_ARG_RE);
        if (!m) return;
        if (param === 'file' || param === 'texfile') names.push(...(this.options.resolve?.(m[1]!, param, dir || undefined) ?? [param === 'texfile' ? `${m[1]}.tex` : m[1]!]));
        else if (param === 'dir' || param === 'subdir') dir = m[1]!;
      }
    }
    if (!stateIsParsed(state) || names.length === 0) return;
    const read = this.options.read;
    if (!read) return;
    for (const name of names) {
      const text = read(name);
      if (text === null) continue;
      if (this.stack.length > 30 || this.stack.some((s) => s.file === name) || this.src.file === name) return; // an include loop
      if (!(name in this.entered)) {
        this.entered[name] = this.sections.length - 1;
        this.files.push(name);
      }
      // texcount -merge: the file's text is read in place, in the current state; its end ends
      // whatever it left open (a group, an environment), so nothing of it spills into the parent
      this.stack.push(this.src);
      this.src = source(name, text);
      while (!this.eof) this.parseUnit(state);
      this.eof = false;
      this.src = this.stack.pop()!;
      return;
    }
    this.missing.add(names[0]!);
  }
}

/** Count a file (and what it includes, through `options.read`). */
export function countWords(file: string, text: string, options: CountOptions = {}): CountResult {
  const p = new Parser(file, text, options);
  p.parseAll(TEXT);
  return { total: p.total, sections: p.sections, files: p.files, missing: [...p.missing], entered: p.entered };
}

/** Count a piece of text (a selection), as running text. */
export function countFragment(text: string): Counts {
  const p = new Parser('', text, { sections: false });
  p.parseAll(TEXT);
  return p.total;
}

/**
 * Which section a position is in: the last heading before it in its file, else the section in
 * force where the file was included. -1 if the file is not part of the count.
 */
export function sectionAt(result: CountResult, file: string, line: number): number {
  let best = -1;
  for (let i = 1; i < result.sections.length; i++) {
    const s = result.sections[i]!;
    if (s.file === file && s.line <= line) best = i;
  }
  if (best !== -1) return best;
  return result.entered[file] ?? -1;
}

/**
 * A file name with `.` and `a/..` taken out, `/` between parts. A relative name may start with
 * `..` (a file beside the project); an absolute one keeps its leading `/`.
 */
export function normalizeName(n: string): string {
  const abs = n.startsWith('/');
  const out: string[] = [];
  for (const part of n.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') out.push(part);
    else if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
    else if (!abs) out.push('..');
  }
  return (abs ? '/' : '') + out.join('/');
}

/**
 * TeX's way of finding a file named by \input or \include: relative to the project folder,
 * `.tex` added for \include always and for \input when the name has none. A full path
 * (`/Users/me/shared/macros`) and a name that leaves the folder (`../common/defs`) are kept: the
 * documents read outside the project by default, and whoever reads the file applies the
 * outside rule (the word count: main's `projectTools.readInput`).
 */
export function resolveInclude(name: string, kind: 'input' | 'texfile' | 'file', dir?: string): string[] {
  const clean = (s: string): string => s.trim().replace(/^"(.*)"$/, '$1');
  let n = clean(name);
  if (dir && !n.startsWith('/')) n = `${clean(dir).replace(/\/+$/, '')}/${n}`;
  n = normalizeName(n);
  if (n === '' || n === '/' || n.includes('\0')) return [];
  if (kind === 'texfile') return [`${n}.tex`];
  return /\.tex$/i.test(n) ? [n] : [`${n}.tex`, n];
}

/** A name from `resolveInclude` as seen from the main file's folder (`folder` ends in `/` or is empty). */
export function fromFolder(folder: string, name: string): string {
  return name.startsWith('/') ? name : normalizeName(folder + name);
}

/** Whether a resolved name is outside the project folder (a full path, or one that leaves it). */
export function leavesProject(name: string): boolean {
  return name.startsWith('/') || name === '..' || name.startsWith('../');
}
