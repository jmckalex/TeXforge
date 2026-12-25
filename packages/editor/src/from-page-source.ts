/**
 * A LaTeX source read as its pages print it, for from-page.ts (docs/08 §6, "From a drag on the
 * pages"): a row of atoms, each what one printed character stands for in the source, or a piece
 * that may print anything (a citation, a number from \ref, a list's mark).
 *
 * Not a TeX. Commands are known by name; an unknown one is taken to print something of its own
 * and then its brace arguments; comments, labels, lengths and the like print nothing. Footnotes
 * and floats are marked so that an alignment can pass over them, as a page sets them elsewhere.
 * ConTeXt and plain TeX are read the same way.
 *
 * No DOM, no CodeMirror.
 */

/** What an atom is: one printed character … */
export const CHAR = 0;
/** … a piece that may print anything … */
export const WILD = 1;
/** … a list made elsewhere (a bibliography, a table of contents) … */
export const LIST = 2;
/** … a picture from a file, whose text is not in the source … */
export const PICTURE = 3;
/** … or the title page, whose words stand in the preamble, far from it. */
export const TITLE = 4;

export interface Atom {
  /** The printed character, folded (`fold`); '' for what may print anything. */
  key: string;
  /** The source it stands for: a sign written another way, a formula or a command's output, the whole. */
  from: number;
  to: number;
  kind: number;
  /** For what may print anything: the most characters it takes. 0 for a character. */
  cap: number;
  /** It certainly prints something: a character, a citation, a formula. */
  prints: boolean;
}

/** A brace group outside comments and formulas, and where the command that takes it begins. */
export interface Group {
  open: number;
  close: number;
  command: number;
}

export interface Reading {
  atoms: readonly Atom[];
  /** The 1-based line each atom begins on. */
  lines: Int32Array;
  /**
   * The boundary (atoms before it) from which boundary `j` may be reached over a footnote or a
   * float, or -1; `jumpTo` is the same, the other way.
   */
  jumpFrom: Int32Array;
  jumpTo: Int32Array;
  groups: readonly Group[];
  /** The offset where each line begins. */
  lineStarts: readonly number[];
}

// ---------------------------------------------------------------- characters

const folds = new Map<string, string>();

/** A printed character as both sides compare it: no case, no accents, one quote of each kind, one hyphen, one bracket. */
export function fold(c: string): string {
  let f = folds.get(c);
  if (f === undefined) {
    f = c
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[‘’‚‛ʼ′`]/g, "'")
      .replace(/[“”„‟″]/g, '"')
      .replace(/[‐‑‒−]/g, '-')
      .replace(/\[/g, '(')
      .replace(/\]/g, ')');
    folds.set(c, f);
  }
  return f;
}

/** Combining marks, and the vowels and finals of Hangul written as jamo. */
const joins = (c: number): boolean => c >= 0x300 && ((c <= 0x36f) || (c >= 0x1160 && c <= 0x11ff) || (c >= 0xd7b0 && c <= 0xd7ff) || (c >= 0x20d0 && c <= 0x20ff) || (c >= 0xfe20 && c <= 0xfe2f));

/** The end of the character of `s` at `i`, with its combining marks or its Hangul jamo. */
export function clusterEnd(s: string, i: number): number {
  let j = i + (s.codePointAt(i)! > 0xffff ? 2 : 1);
  while (j < s.length && joins(s.charCodeAt(j))) j++;
  return j;
}

// ---------------------------------------------------------------- what the commands print

/** Commands that print these characters. */
const SYMBOLS: Record<string, string> = {
  LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2ε', ldots: '...', dots: '...', textellipsis: '...', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^',
  textbar: '|', textless: '<', textgreater: '>', S: '§', textsection: '§', P: '¶', textparagraph: '¶', copyright: '©', textcopyright: '©', textregistered: '®',
  texttrademark: '™', euro: '€', texteuro: '€', pounds: '£', textsterling: '£', textdollar: '$', textdegree: '°', textemdash: '—', textendash: '–',
  textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”', textunderscore: '_', textbraceleft: '{', textbraceright: '}',
  textquotesingle: "'", textquotedbl: '"', textasciigrave: '`', textbullet: '•', textperiodcentered: '·', textpm: '±', texttimes: '×', textdiv: '÷',
  textmu: 'µ', dag: '†', ddag: '‡', ss: 'ß', ae: 'æ', oe: 'œ', AE: 'Æ', OE: 'Œ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  dh: 'ð', th: 'þ', DH: 'Ð', TH: 'Þ', slash: '/', checkmark: '✓',
};

/** The same, inside a formula. */
const MATH: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', times: '×', cdot: '·', pm: '±', mp: '∓',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', sim: '∼', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒',
  longrightarrow: '⟶', infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇', in: '∈', subset: '⊂', cup: '∪', cap: '∩', forall: '∀',
  exists: '∃', ast: '∗', circ: '∘', ll: '≪', gg: '≫', mid: '|', ldots: '...', cdots: '⋯', prime: '′', checkmark: '✓',
};

/** Commands whose braces hold printed text, and how many other brace arguments come first. */
const TEXT: Record<string, number> = {
  textit: 0, textbf: 0, emph: 0, textsc: 0, textsf: 0, texttt: 0, textrm: 0, textmd: 0, textup: 0, textsl: 0, textnormal: 0, underline: 0, uline: 0,
  uwave: 0, sout: 0, mbox: 0, fbox: 0, text: 0, MakeUppercase: 0, MakeLowercase: 0, uppercase: 0, lowercase: 0, textsuperscript: 0, textsubscript: 0,
  hl: 0, textcolor: 1, colorbox: 1, href: 1, foreignlanguage: 1, hyperref: 0, hyperlink: 1, hypertarget: 1, parbox: 1, raisebox: 1, resizebox: 2,
  scalebox: 1, rotatebox: 1, multicolumn: 2, multirow: 2, makebox: 0, framebox: 0, centerline: 0, leftline: 0, rightline: 0, title: 0, author: 0,
  abstract: 0, keywords: 0, authornote: 0, date: 0, subtitle: 0, institute: 0, affiliation: 0, authorsnames: 0, authorsaffiliations: 0,
};

/** Of those, what the preamble sets aside for the title page. */
const PREAMBLE_TEXT = new Set(['title', 'author', 'abstract', 'keywords', 'authornote', 'date', 'subtitle', 'institute', 'affiliation', 'authorsnames', 'authorsaffiliations']);

/** Switches and spaces: they print nothing. */
const SWITCHES = new Set(
  'centering raggedright raggedleft noindent indent par medskip bigskip smallskip newpage clearpage cleardoublepage pagebreak nopagebreak linebreak nolinebreak newline hline toprule midrule bottomrule vfill hfill hrule small footnotesize scriptsize tiny normalsize large Large LARGE huge Huge bfseries itshape mdseries upshape slshape scshape sffamily ttfamily rmfamily normalfont em bf it rm sf tt sc sl relax protect sloppy fussy singlespacing onehalfspacing doublespacing appendix frontmatter mainmatter backmatter quad qquad thinspace enspace allowbreak nobreak leavevmode strut null ignorespaces unskip nobreakspace begingroup endgroup bgroup egroup linewidth textwidth columnwidth paperwidth hsize baselineskip parskip parindent makeatletter makeatother selectfont newblock arraybackslash endhead endfoot endfirsthead endlastfoot nonumber notag displaystyle textstyle scriptstyle limits nolimits frenchspacing nonfrenchspacing obeylines raggedbottom flushbottom onecolumn twocolumn justifying starttext stoptext bye startcomponent stopcomponent'.split(' '),
);

/** Commands whose arguments are not printed where they stand. */
const SILENT = new Set(
  'label index nocite vspace hspace setlength addtolength setcounter addtocounter stepcounter refstepcounter usepackage RequirePackage documentclass input include includeonly bibliographystyle addbibresource pagestyle thispagestyle pagenumbering definecolor color pagecolor graphicspath geometry hypersetup captionsetup setmainfont setmainhangulfont setsansfont setmonofont setCJKmainfont setkomafont sisetup linespread theoremstyle newtheorem phantom hphantom vphantom rule cmidrule cline addlinespace pdfbookmark addcontentsline markboth markright fontsize selectlanguage usetikzlibrary setlist newlist usemintedstyle shorttitle leftheader rightheader urlstyle bibpunct newcommand renewcommand providecommand newenvironment renewenvironment DeclareMathOperator NewDocumentCommand RenewDocumentCommand DeclareRobustCommand newcolumntype setstretch enlargethispage needspace usemodule setupexternalfigure setuplayout setupbodyfont'.split(' '),
);

const DIMENSION = new Set(['vskip', 'hskip', 'kern', 'mkern', 'mskip']);
const LISTS = new Set('tableofcontents listoffigures listoftables printbibliography printindex printglossary printglossaries printacronyms bibliography listoftodos lstlistoflistings placelist completecontent placecontent placelistofpublications'.split(' '));
const HEADINGS = new Set('part chapter section subsection subsubsection paragraph subparagraph addpart addchap addsec caption captionof'.split(' '));
const REFS = new Set('ref eqref pageref autoref cref Cref crefrange Crefrange cpageref nameref Nameref vref Vref labelcref subref in at about'.split(' '));
const FOOTNOTES = new Set(['footnote', 'footnotetext', 'marginpar', 'todo', 'tablefootnote']);
const ACCENTS = new Set(["'", '`', '^', '"', '~', '=', '.', 'c', 'v', 'u', 'H', 'k', 'd', 'b', 'r', 't']);
const MADE = new Set(['today', 'thepage', 'thesection', 'thesubsection', 'thechapter', 'thefigure', 'thetable', 'theequation', 'footnotemark']);

const MATH_ENVS = new Set(['math', 'displaymath', 'equation', 'align', 'alignat', 'gather', 'multline', 'eqnarray', 'flalign']);
const VERBATIM_ENVS = new Set(['verbatim', 'Verbatim', 'lstlisting', 'minted', 'alltt', 'BVerbatim']);
const FLOAT_ENVS = new Set(['figure', 'table', 'sidewaysfigure', 'sidewaystable', 'wrapfigure', 'wraptable', 'SCfigure', 'SCtable', 'subfigure', 'subtable']);
const HEADING_ENVS = new Set(['theorem', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'example', 'proof', 'conjecture', 'assumption', 'hypothesis', 'abstract']);
const PICTURE_ENVS = new Set(['tikzpicture', 'pgfpicture']);
/** Arguments after `\begin{…}` that are not text: `[` for brackets, `{` for one brace argument each. */
const ENV_ARGS: Record<string, string> = {
  tabular: '[{', longtable: '[{', array: '[{', supertabular: '[{', tabularx: '{[{', tabulary: '{[{', minipage: '[[[{', multicols: '{',
  thebibliography: '{', wrapfigure: '[{[{', wraptable: '[{[{', subfigure: '[{', subtable: '[{', adjustbox: '{',
};

const LETTERS = /[A-Za-z]+/y;

/** The most characters what a command makes takes on the page, by what it is. */
const CAP_MARK = 4; // a footnote mark, a sign, the end of a proof
const CAP_NUMBER = 12; // a heading's or a list's number, \ref
const CAP_LABEL = 60; // “Tables 3–5”, a theorem's heading
const CAP_MACRO = 80; // a command that is not known
const CAP_CITE = 36; // a citation: for each work it names, and once more for what goes round them
const CAP_FULL = 400; // \fullcite, \nameref

// ---------------------------------------------------------------- reading

class Reader {
  readonly s: string;
  p = 0;
  readonly atoms: Atom[] = [];
  readonly jumps: Array<[number, number]> = [];
  readonly groups: Group[] = [];
  #open: Array<{ open: number; command: number }> = [];
  /** A brace's offset → where the command that takes it begins. */
  readonly #commandOf = new Map<number, number>();
  /** What to do when the reading reaches an offset (the innermost last). */
  readonly #later: Array<{ at: number; run: () => void }> = [];
  readonly #floats: Array<{ env: string; atom: number }> = [];
  /** The body's beginning (0 without `\begin{document}`). */
  readonly #body: number;
  /** In the preamble, the end of text that the title page prints. */
  #textUntil = 0;

  constructor(s: string) {
    this.s = s;
    const begin = /^[^%\n]*?\\begin[ \t]*\{document\}/m.exec(s);
    this.#body = begin ? begin.index + begin[0].length : 0;
  }

  run(): void {
    while (this.p < this.s.length) {
      this.#due(this.p);
      if (this.p < this.s.length) this.#step();
    }
    this.#due(Infinity);
  }

  #due(p: number): void {
    for (let top = this.#later.at(-1); top && top.at <= p; top = this.#later.at(-1)) {
      this.#later.pop();
      top.run();
    }
  }

  #emit(key: string, from: number, to: number, kind = CHAR, cap = 0, prints = true): void {
    if (from < this.#body && from >= this.#textUntil) return;
    this.atoms.push({ key, from, to, kind, cap, prints });
  }

  /** A piece that may print anything, up to `cap` characters; `prints`: it certainly prints. */
  #wild(from: number, to: number, cap: number, prints: boolean, kind = WILD): void {
    this.#emit('', from, to, kind, cap, prints);
  }

  /** The characters of `shown`, each standing for the source `from`..`to`. */
  #print(shown: string, from: number, to: number): void {
    for (const c of shown.normalize('NFKC')) {
      const key = fold(c);
      if (key !== '' && !/^\s+$/.test(key)) this.#emit(key, from, to);
    }
  }

  #endOfLine(q: number): number {
    const nl = this.s.indexOf('\n', q);
    return nl < 0 ? this.s.length : nl;
  }

  /** Past spaces, comments and single line ends (not a blank line). */
  #blanks(q: number): number {
    const s = this.s;
    let newline = false;
    for (;;) {
      const c = s[q];
      if (c === ' ' || c === '\t' || c === '\r') q++;
      else if (c === '%') q = this.#endOfLine(q);
      else if (c === '\n' && !newline) {
        newline = true;
        q++;
      } else return q;
    }
  }

  /** `q` is at `{` or `[`: the offset after the matching close, or -1. */
  #closeOf(q: number): number {
    const s = this.s;
    const bracket = s[q] === '[';
    let depth = 0;
    for (let i = q + 1; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') i++;
      else if (c === '%') i = this.#endOfLine(i);
      else if (c === '{') depth++;
      else if (c === '}') {
        if (depth === 0) return bracket ? -1 : i + 1;
        depth--;
      } else if (c === ']' && bracket && depth === 0) return i + 1;
    }
    return -1;
  }

  /** The [..] and {..} groups that follow `q`, with blanks before the first only: the offset after the last. */
  #argsEnd(q: number, loose = false): number {
    let end = q;
    for (;;) {
      const at = loose || end === q ? this.#blanks(end) : end;
      const c = this.s[at];
      if (c !== '{' && c !== '[') return end;
      const close = this.#closeOf(at);
      if (close < 0) return end;
      end = close;
    }
  }

  /** Skips arguments as `spec` says (`[` an optional one, `{` a brace one). */
  #skip(spec: string): void {
    for (const want of spec) {
      let at = this.#blanks(this.p);
      if (want === '[') {
        while (this.s[at] === '[' || this.s[at] === '<') {
          const close = this.s[at] === '[' ? this.#closeOf(at) : this.s.indexOf('>', at) + 1;
          if (close <= 0) return;
          this.p = close;
          at = this.#blanks(this.p);
        }
      } else if (this.s[at] === '{') {
        const close = this.#closeOf(at);
        if (close < 0) return;
        this.p = close;
      }
    }
  }

  #step(): void {
    const s = this.s;
    const p = this.p;
    const c = s[p]!;
    switch (c) {
      case '%':
        this.p = this.#endOfLine(p);
        return;
      case '\\':
        this.#command();
        return;
      case '{':
        this.#open.push({ open: p, command: this.#commandOf.get(p) ?? p });
        this.p++;
        return;
      case '}': {
        const g = this.#open.pop();
        if (g) this.groups.push({ open: g.open, close: p, command: g.command });
        this.p++;
        return;
      }
      case '$':
        this.#dollar();
        return;
      case ' ':
      case '\n':
      case '\t':
      case '\r':
      case '~':
      case '&':
      case '#':
      case '^':
      case '_':
        this.p++;
        return;
    }
    if (c === '-') {
      const n = s[p + 1] !== '-' ? 1 : s[p + 2] !== '-' ? 2 : 3;
      this.p += n;
      this.#emit(n === 1 ? '-' : n === 2 ? '–' : '—', p, p + n);
    } else if (c === '`' || c === "'") {
      const n = s[p + 1] === c ? 2 : 1;
      this.p += n;
      this.#emit(n === 2 ? '"' : "'", p, p + n);
    } else if ((c === '!' || c === '?') && s[p + 1] === '`') {
      this.p += 2;
      this.#emit(c === '!' ? '¡' : '¿', p, p + 2);
    } else {
      const end = clusterEnd(s, p);
      this.p = end;
      if (c < '\u0080' && end === p + 1) this.#emit(fold(c), p, end);
      else this.#print(s.slice(p, end), p, end);
    }
  }

  /** The name of the command at `q` (a backslash), and the offset after it (and its `*`). */
  #name(q: number): { name: string; end: number } {
    LETTERS.lastIndex = q + 1;
    const m = LETTERS.exec(this.s);
    if (!m) return { name: this.s[q + 1] ?? '', end: q + 2 };
    let end = q + 1 + m[0].length;
    if (this.s[end] === '*') end++;
    return { name: m[0], end };
  }

  #command(): void {
    const start = this.p;
    const { name, end } = this.#name(start);
    this.p = end;
    if (name.length === 1 && !/[A-Za-z]/.test(name)) return this.#sign(name, start);
    const symbol = Object.hasOwn(SYMBOLS, name) ? SYMBOLS[name] : undefined;
    if (symbol !== undefined) return this.#print(symbol, start, this.p);
    if (ACCENTS.has(name) && this.#accent(name, start)) return;
    if (name === 'begin') return this.#begin(start);
    if (name === 'end') return this.#end(start);
    if (SWITCHES.has(name)) return;
    if (SILENT.has(name)) {
      this.p = this.#argsEnd(this.p);
      return;
    }
    if (DIMENSION.has(name)) {
      const m = /\s*-?[\d.]+\s*[a-z]{2}(\s+(plus|minus)\s+-?[\d.]+\s*[a-z]{2,4})*/y;
      m.lastIndex = this.p;
      if (m.exec(this.s)) this.p = m.lastIndex;
      return;
    }
    if (name === 'def' || name === 'gdef' || name === 'edef' || name === 'xdef') {
      const brace = this.s.indexOf('{', this.p);
      if (brace >= 0) this.p = Math.max(this.p, this.#closeOf(brace));
      return;
    }
    if (name === 'let') {
      const m = /\s*\\[A-Za-z@]+\s*=?\s*(\\[A-Za-z@]+|.)/y;
      m.lastIndex = this.p;
      if (m.exec(this.s)) this.p = m.lastIndex;
      return;
    }
    if (LISTS.has(name) || name === 'includegraphics' || name === 'externalfigure') {
      const to = this.#argsEnd(this.p);
      this.p = to;
      // (a list takes no characters: its entries are no part of the file, and are not looked for in it)
      return LISTS.has(name) ? this.#wild(start, to, 0, true, LIST) : this.#wild(start, to, CAP_LABEL, false, PICTURE);
    }
    if (name === 'maketitle' || name === 'titlepage') return this.#wild(start, this.p, CAP_LABEL, true, TITLE);
    if (name === 'item') return this.#item(start);
    if (/cite/i.test(name) && name !== 'footcite' && name !== 'Footcite') {
      const to = this.#argsEnd(this.p);
      // (works named: by the commas and the brace groups of the arguments, more rather than fewer)
      const works = (this.s.slice(this.p, to).match(/[,{]/g)?.length ?? 0) + 1;
      this.p = to;
      return this.#cite(name, start, to, /full/i.test(name) ? CAP_FULL : CAP_CITE * works);
    }
    if (REFS.has(name) || name === 'footcite' || name === 'Footcite' || MADE.has(name)) {
      const to = this.#argsEnd(this.p);
      this.p = to;
      return this.#wild(start, to, /nameref/i.test(name) ? CAP_FULL : /^(sub|eq|page)?ref$/.test(name) ? CAP_NUMBER : /^foot/i.test(name) ? CAP_MARK : CAP_LABEL, true);
    }
    if (name === 'url' || name === 'nolinkurl' || name === 'path') return this.#verbatimArgument();
    if (name === 'verb') return this.#verb();
    if (FOOTNOTES.has(name)) return this.#footnote(start);
    if (HEADINGS.has(name)) return this.#around(start, name === 'captionof' ? 1 : 0, false);
    if (name === 'enquote' || name === 'textquote') return this.#around(start, 0, true);
    if (Object.hasOwn(TEXT, name)) return this.#textCommand(start, name);
    this.#unknown(start);
  }

  /** A citation: names and years, which may be anything, with the brackets its command sets. */
  #cite(name: string, start: number, to: number, cap: number): void {
    const around = /^([Pp]arencites?|[Aa]utocites?|[Cc]itep)$/.test(name);
    const after = /^([Tt]extcites?|[Cc]itet)$/.test(name);
    if (!around && !after) return this.#wild(start, to, cap, true);
    if (after) this.#wild(start, to, cap, true);
    this.#emit('(', start, to);
    this.#wild(start, to, cap, true);
    this.#emit(')', start, to);
  }

  /** A backslash and a sign: an escaped character, a space, a line break, an accent, `\(` or `\[`. */
  #sign(name: string, start: number): void {
    if ('%&#$_{}'.includes(name)) return this.#emit(name, start, this.p);
    if (name === '\\') {
      if (this.s[this.p] === '*') this.p++;
      if (this.s[this.p] === '[') this.p = Math.max(this.p, this.#closeOf(this.p));
      return;
    }
    if (name === '(' || name === '[') {
      const closer = name === '(' ? '\\)' : '\\]';
      const at = this.#find(closer, this.p);
      if (at >= 0) this.#math(start, this.p, at, at + 2);
      return;
    }
    if (ACCENTS.has(name)) void this.#accent(name, start);
    else if (name === '|') this.#emit('‖', start, this.p);
  }

  /** `\'e`, `\"{o}`, `\c{c}`, `\v s`: one character. False: not an accent here (`\d` of something else). */
  #accent(name: string, start: number): boolean {
    const s = this.s;
    let q = this.#blanks(this.p);
    if (/[A-Za-z]/.test(name) && s[q] !== '{' && !(q > this.p && /[A-Za-z]/.test(s[q] ?? ''))) return false;
    let base: string;
    let end: number;
    if (s[q] === '{') {
      end = this.#closeOf(q);
      if (end < 0) return false;
      base = s.slice(q + 1, end - 1).trim().replace(/^\\([ij])$/, '$1');
    } else if (s[q] === '\\' && (s[q + 1] === 'i' || s[q + 1] === 'j')) {
      base = s[q + 1]!;
      end = q + 2;
    } else {
      base = s[q] ?? '';
      end = q + 1;
    }
    if (!/^\p{L}\p{M}*$/u.test(base)) return false;
    this.p = end;
    this.#print(base, start, end);
    return true;
  }

  /** The offset of `what` from `q`, outside comments and not escaped; -1 if it is not there. */
  #find(what: string, q: number): number {
    const s = this.s;
    for (let i = q; i < s.length; i++) {
      if (s.startsWith(what, i)) return i;
      if (s[i] === '\\') i++;
      else if (s[i] === '%') i = this.#endOfLine(i);
    }
    return -1;
  }

  #dollar(): void {
    const start = this.p;
    const closer = this.s[start + 1] === '$' ? '$$' : '$';
    const at = this.#find(closer, start + closer.length);
    if (at < 0) {
      this.p = start + closer.length;
      return;
    }
    this.#math(start, start + closer.length, at, at + closer.length);
  }

  /**
   * A formula `start`..`end`: it may print anything, and the letters, digits and known symbols of
   * its inside `from`..`to` are matched as they are. All of them stand for the whole formula.
   */
  #math(start: number, from: number, to: number, end: number): void {
    const s = this.s;
    // (a formula's source is longer than what it prints, as a rule)
    const cap = Math.max(CAP_MARK, end - start);
    this.#wild(start, end, cap, true);
    for (let q = from; q < to; ) {
      const c = s[q]!;
      if (c === '%') q = this.#endOfLine(q);
      else if (c === '\\') {
        const { name, end: after } = this.#name(q);
        q = after;
        const shown = Object.hasOwn(MATH, name) ? MATH[name] : Object.hasOwn(SYMBOLS, name) ? SYMBOLS[name] : undefined;
        if (shown !== undefined) this.#print(shown, start, end);
        else if ('%&#$_{}'.includes(name)) this.#print(name, start, end);
        else if (name === 'begin' || name === 'end' || name === 'label' || name === 'tag') q = this.#argsEnd(q);
      } else if ('{}^_&~ \n\t\r'.includes(c)) q++;
      else {
        const next = clusterEnd(s, q);
        this.#print(s.slice(q, next), start, end);
        q = next;
      }
    }
    this.#wild(start, end, cap, true);
    this.p = end;
  }

  /** `\url{…}`: its argument as it stands. */
  #verbatimArgument(): void {
    const at = this.#blanks(this.p);
    if (this.s[at] !== '{') return;
    const end = this.#closeOf(at);
    if (end < 0) return;
    for (let q = at + 1; q < end - 1; q = clusterEnd(this.s, q)) this.#print(this.s.slice(q, clusterEnd(this.s, q)), q, clusterEnd(this.s, q));
    this.p = end;
  }

  #verb(): void {
    const delimiter = this.s[this.p];
    if (delimiter === undefined) return;
    const end = this.s.indexOf(delimiter, this.p + 1);
    if (end < 0) return;
    for (let q = this.p + 1; q < end; q = clusterEnd(this.s, q)) this.#print(this.s.slice(q, clusterEnd(this.s, q)), q, clusterEnd(this.s, q));
    this.p = end + 1;
  }

  /** A footnote: its mark in the text, then its own text, which a page sets at its foot. */
  #footnote(start: number): void {
    let at = this.#blanks(this.p);
    if (this.s[at] === '[') at = this.#blanks(Math.max(at + 1, this.#closeOf(at)));
    const end = this.s[at] === '{' ? this.#closeOf(at) : -1;
    if (end < 0) return this.#wild(start, this.p, CAP_MARK, false);
    this.#wild(start, end, CAP_MARK, true);
    const from = this.atoms.length;
    this.#commandOf.set(at, start);
    this.#later.push({ at: end, run: () => void this.jumps.push([from, this.atoms.length]) });
    this.p = at;
  }

  /**
   * A command that prints something of its own around its text: a heading's or a caption's number
   * before it, or (`after`) a quotation mark on each side. `skip`: brace arguments before it.
   */
  #around(start: number, skip: number, after: boolean): void {
    this.#skip(`[${'{'.repeat(skip)}[`);
    const at = this.#blanks(this.p);
    const end = this.s[at] === '{' ? this.#closeOf(at) : -1;
    if (end < 0) return this.#wild(start, this.p, CAP_NUMBER, false);
    this.#wild(start, end, after ? 1 : CAP_NUMBER, after);
    this.#commandOf.set(at, start);
    if (after) this.#later.push({ at: end, run: () => this.#wild(start, end, 1, true) });
    this.p = at;
  }

  /** `\item`, its mark; `\item[…]`, its mark and its label's words. */
  #item(start: number): void {
    this.#skip('');
    let at = this.#blanks(this.p);
    if (this.s[at] === '<') at = this.#blanks(this.s.indexOf('>', at) + 1 || at);
    const end = this.s[at] === '[' ? this.#closeOf(at) : -1;
    if (end < 0) return this.#wild(start, this.p, CAP_NUMBER, true);
    this.#wild(start, end, CAP_NUMBER, false);
    this.p = at + 1;
    while (this.p < end - 1) {
      this.#due(this.p);
      this.#step();
    }
    this.p = end;
  }

  /** A command whose last brace argument is printed as it stands (`TEXT`). */
  #textCommand(start: number, name: string): void {
    let skip = TEXT[name]!;
    for (;;) {
      const at = this.#blanks(this.p);
      const c = this.s[at];
      if (c !== '[' && c !== '{') return;
      const end = this.#closeOf(at);
      if (end < 0) return;
      if (c === '[' || skip > 0) {
        if (c === '{') skip--;
        this.p = end;
        continue;
      }
      this.#commandOf.set(at, start);
      if (PREAMBLE_TEXT.has(name)) this.#textUntil = Math.max(this.#textUntil, end);
      this.p = at;
      return;
    }
  }

  /** A command that is not known: something of its own, and its brace arguments as text. */
  #unknown(start: number): void {
    const end = this.#argsEnd(this.p);
    this.#wild(start, end, CAP_MACRO, false);
    if (end === this.p) return;
    for (let q = this.#blanks(this.p); q < end; ) {
      const close = this.#closeOf(q);
      if (close < 0) break;
      if (this.s[q] === '{') this.#commandOf.set(q, start);
      q = close;
    }
    this.#skip('[');
    this.#later.push({ at: end, run: () => this.#wild(start, end, CAP_MACRO, false) });
  }

  #environment(): { env: string; base: string } | null {
    const at = this.#blanks(this.p);
    if (this.s[at] !== '{') return null;
    const end = this.#closeOf(at);
    if (end < 0) return null;
    const env = this.s.slice(at + 1, end - 1).trim();
    this.p = end;
    return { env, base: env.replace(/\*$/, '') };
  }

  #begin(start: number): void {
    const e = this.#environment();
    if (!e) return;
    const { env, base } = e;
    if (base === 'document') return;
    if (MATH_ENVS.has(base)) {
      const closer = `\\end{${env}}`;
      const at = this.#find(closer, this.p);
      if (at >= 0) this.#math(start, this.p, at, at + closer.length);
      return;
    }
    if (VERBATIM_ENVS.has(base) || env === 'comment') {
      const at = this.s.indexOf(`\\end{${env}}`, this.p);
      const end = at < 0 ? this.s.length : at;
      if (env !== 'comment') {
        this.#skip(base === 'minted' ? '[{' : '[');
        for (let q = this.p; q < end; q = clusterEnd(this.s, q)) if (!/\s/.test(this.s[q]!)) this.#print(this.s.slice(q, clusterEnd(this.s, q)), q, clusterEnd(this.s, q));
      }
      this.p = end;
      return;
    }
    if (PICTURE_ENVS.has(base)) return this.#picture(env);
    if (FLOAT_ENVS.has(base)) this.#floats.push({ env, atom: this.atoms.length });
    if (base === 'frame') {
      this.#skip('[');
      return;
    }
    this.#skip(Object.hasOwn(ENV_ARGS, base) ? ENV_ARGS[base]! : '');
    if (HEADING_ENVS.has(base)) this.#wild(start, this.p, CAP_LABEL, false);
    if (this.s[this.p] === '[') {
      // a theorem's name is printed; a list's or a float's settings are not
      if (HEADING_ENVS.has(base)) return;
      this.p = Math.max(this.p, this.#closeOf(this.p));
    }
  }

  #end(start: number): void {
    const e = this.#environment();
    if (!e) return;
    if (FLOAT_ENVS.has(e.base)) {
      const at = this.#floats.findLastIndex((f) => f.env === e.env);
      if (at >= 0) {
        this.jumps.push([this.#floats[at]!.atom, this.atoms.length]);
        this.#floats.length = at;
      }
    }
    if (e.base === 'proof') this.#wild(start, this.p, CAP_MARK, false);
    if (e.base === 'document') this.p = this.s.length;
  }

  /** A TikZ picture: only the text of its nodes is printed. */
  #picture(env: string): void {
    const closer = `\\end{${env}}`;
    const found = this.#find(closer, this.p);
    const stop = found < 0 ? this.s.length : found;
    const node = /(?:\\node|\bnode)\b/g;
    node.lastIndex = this.p;
    for (let m = node.exec(this.s); m && m.index < stop; m = node.exec(this.s)) {
      // its text is the first brace group before the statement ends, past options and places
      let q = m.index + m[0].length;
      while (q < stop && this.s[q] !== '{' && this.s[q] !== ';') {
        if (this.s[q] === '[') q = Math.max(q + 1, this.#closeOf(q));
        else if (this.s[q] === '%') q = this.#endOfLine(q);
        else q++;
      }
      const end = this.s[q] === '{' ? this.#closeOf(q) : -1;
      if (end < 0 || end > stop) continue;
      this.p = q;
      while (this.p < end) {
        this.#due(this.p);
        this.#step();
      }
      node.lastIndex = end;
    }
    this.p = stop;
  }
}

/** Reads `source` as its pages print it. */
export function readSource(source: string): Reading {
  const r = new Reader(source);
  r.run();
  const lineStarts = [0];
  for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  const atoms = r.atoms;
  const lines = new Int32Array(atoms.length);
  let line = 1;
  for (let j = 0; j < atoms.length; j++) {
    const at = atoms[j]!.from;
    // (the atoms are in order but for a command's last one, which begins where its command does)
    while (line > 1 && lineStarts[line - 1]! > at) line--;
    while (line < lineStarts.length && lineStarts[line]! <= at) line++;
    lines[j] = j > 0 && line < lines[j - 1]! ? lines[j - 1]! : line;
  }
  const jumpFrom = new Int32Array(atoms.length + 1).fill(-1);
  const jumpTo = new Int32Array(atoms.length + 1).fill(-1);
  for (const [from, to] of r.jumps) {
    if (to <= from) continue;
    if (jumpFrom[to] === -1 || from < jumpFrom[to]!) jumpFrom[to] = from;
    if (to > jumpTo[from]!) jumpTo[from] = to;
  }
  return { atoms, lines, jumpFrom, jumpTo, groups: r.groups, lineStarts };
}
