/**
 * The commands and environments offered by completion (docs/09 §7): the LaTeX kernel and the
 * most used packages. Each command has the arguments its completion inserts: `{}` a mandatory
 * argument, `[]` an optional one (inserted only where it is usually given).
 */

export interface CommandEntry {
  name: string;
  args: string;
  pkg: string;
}

const table: Record<string, string> = {
  // the kernel: document structure
  'documentclass': '[]{}', 'usepackage': '[]{}', 'RequirePackage': '{}', 'begin': '{}', 'end': '{}',
  'part': '{}', 'chapter': '{}', 'section': '{}', 'subsection': '{}', 'subsubsection': '{}', 'paragraph': '{}', 'subparagraph': '{}',
  'part*': '{}', 'chapter*': '{}', 'section*': '{}', 'subsection*': '{}', 'subsubsection*': '{}',
  'appendix': '', 'frontmatter': '', 'mainmatter': '', 'backmatter': '', 'tableofcontents': '', 'listoffigures': '', 'listoftables': '',
  'title': '{}', 'author': '{}', 'date': '{}', 'thanks': '{}', 'maketitle': '', 'and': '',
  'input': '{}', 'include': '{}', 'includeonly': '{}',
  'label': '{}', 'ref': '{}', 'pageref': '{}', 'cite': '{}', 'nocite': '{}', 'bibliography': '{}', 'bibliographystyle': '{}', 'bibitem': '{}',
  'footnote': '{}', 'footnotemark': '', 'footnotetext': '{}', 'marginpar': '{}', 'caption': '{}', 'item': '',
  'newcommand': '{}{}', 'renewcommand': '{}{}', 'providecommand': '{}{}', 'newenvironment': '{}{}{}', 'renewenvironment': '{}{}{}',
  'newtheorem': '{}{}', 'newcounter': '{}', 'setcounter': '{}{}', 'addtocounter': '{}{}', 'stepcounter': '{}', 'refstepcounter': '{}',
  'value': '{}', 'arabic': '{}', 'roman': '{}', 'Roman': '{}', 'alph': '{}', 'Alph': '{}', 'the': '',
  'newlength': '{}', 'setlength': '{}{}', 'addtolength': '{}{}', 'settowidth': '{}{}',
  'def': '', 'let': '', 'makeatletter': '', 'makeatother': '', 'relax': '', 'protect': '', 'ensuremath': '{}',
  // text
  'emph': '{}', 'textbf': '{}', 'textit': '{}', 'texttt': '{}', 'textsf': '{}', 'textrm': '{}', 'textsc': '{}', 'textsl': '{}', 'textup': '{}', 'textmd': '{}', 'textnormal': '{}', 'underline': '{}',
  'bfseries': '', 'itshape': '', 'ttfamily': '', 'sffamily': '', 'rmfamily': '', 'scshape': '', 'normalfont': '', 'em': '',
  'tiny': '', 'scriptsize': '', 'footnotesize': '', 'small': '', 'normalsize': '', 'large': '', 'Large': '', 'LARGE': '', 'huge': '', 'Huge': '',
  'mbox': '{}', 'makebox': '[]{}', 'fbox': '{}', 'framebox': '[]{}', 'parbox': '{}{}', 'raisebox': '{}{}', 'rule': '{}{}',
  'hspace': '{}', 'hspace*': '{}', 'vspace': '{}', 'vspace*': '{}', 'hfill': '', 'vfill': '', 'quad': '', 'qquad': '',
  'smallskip': '', 'medskip': '', 'bigskip': '', 'newline': '', 'linebreak': '', 'newpage': '', 'clearpage': '', 'cleardoublepage': '', 'pagebreak': '', 'nopagebreak': '',
  'noindent': '', 'indent': '', 'par': '', 'centering': '', 'raggedright': '', 'raggedleft': '',
  'today': '', 'LaTeX': '', 'TeX': '', 'ldots': '', 'dots': '', 'textbackslash': '', 'S': '', 'P': '', 'dag': '', 'copyright': '',
  'pagestyle': '{}', 'thispagestyle': '{}', 'pagenumbering': '{}', 'verb': '', 'url': '{}',
  // mathematics (kernel and amsmath, amssymb)
  'frac': '{}{}', 'dfrac': '{}{}', 'tfrac': '{}{}', 'sqrt': '{}', 'binom': '{}{}', 'sum': '', 'prod': '', 'int': '', 'iint': '', 'oint': '', 'lim': '', 'limsup': '', 'liminf': '', 'sup': '', 'inf': '', 'max': '', 'min': '',
  'log': '', 'ln': '', 'exp': '', 'sin': '', 'cos': '', 'tan': '', 'det': '', 'dim': '', 'ker': '', 'deg': '', 'gcd': '', 'Pr': '',
  'left': '', 'right': '', 'big': '', 'Big': '', 'bigg': '', 'Bigg': '', 'middle': '',
  'alpha': '', 'beta': '', 'gamma': '', 'delta': '', 'epsilon': '', 'varepsilon': '', 'zeta': '', 'eta': '', 'theta': '', 'vartheta': '', 'iota': '', 'kappa': '', 'lambda': '', 'mu': '', 'nu': '', 'xi': '', 'pi': '', 'varpi': '', 'rho': '', 'varrho': '', 'sigma': '', 'varsigma': '', 'tau': '', 'upsilon': '', 'phi': '', 'varphi': '', 'chi': '', 'psi': '', 'omega': '',
  'Gamma': '', 'Delta': '', 'Theta': '', 'Lambda': '', 'Xi': '', 'Pi': '', 'Sigma': '', 'Upsilon': '', 'Phi': '', 'Psi': '', 'Omega': '',
  'infty': '', 'partial': '', 'nabla': '', 'forall': '', 'exists': '', 'neg': '', 'emptyset': '', 'varnothing': '', 'in': '', 'notin': '', 'subset': '', 'subseteq': '', 'supset': '', 'supseteq': '', 'cup': '', 'cap': '', 'setminus': '',
  'leq': '', 'geq': '', 'neq': '', 'approx': '', 'equiv': '', 'sim': '', 'simeq': '', 'cong': '', 'propto': '', 'll': '', 'gg': '', 'pm': '', 'mp': '', 'times': '', 'div': '', 'cdot': '', 'circ': '', 'ast': '', 'star': '', 'oplus': '', 'otimes': '',
  'to': '', 'mapsto': '', 'rightarrow': '', 'leftarrow': '', 'leftrightarrow': '', 'Rightarrow': '', 'Leftarrow': '', 'Leftrightarrow': '', 'implies': '', 'iff': '', 'uparrow': '', 'downarrow': '', 'hookrightarrow': '', 'longrightarrow': '',
  'cdots': '', 'vdots': '', 'ddots': '', 'langle': '', 'rangle': '', 'lfloor': '', 'rfloor': '', 'lceil': '', 'rceil': '', 'mid': '', 'parallel': '', 'perp': '', 'angle': '', 'ell': '', 'hbar': '', 'Re': '', 'Im': '', 'aleph': '', 'wp': '',
  'hat': '{}', 'widehat': '{}', 'tilde': '{}', 'widetilde': '{}', 'bar': '{}', 'overline': '{}', 'underbrace': '{}', 'overbrace': '{}', 'vec': '{}', 'dot': '{}', 'ddot': '{}', 'acute': '{}', 'grave': '{}', 'check': '{}', 'breve': '{}',
  'mathrm': '{}', 'mathbf': '{}', 'mathit': '{}', 'mathsf': '{}', 'mathtt': '{}', 'mathcal': '{}', 'mathbb': '{}', 'mathfrak': '{}', 'mathscr': '{}', 'boldsymbol': '{}', 'operatorname': '{}',
  'text': '{}', 'intertext': '{}', 'tag': '{}', 'notag': '', 'nonumber': '', 'eqref': '{}', 'DeclareMathOperator': '{}{}', 'numberwithin': '{}{}',
  'stackrel': '{}{}', 'overset': '{}{}', 'underset': '{}{}', 'substack': '{}', 'xrightarrow': '{}', 'xleftarrow': '{}', 'pmod': '{}', 'bmod': '', 'mod': '{}',
  'displaystyle': '', 'textstyle': '', 'scriptstyle': '', 'limits': '', 'nolimits': '', 'qedhere': '', 'qed': '',
  // graphics, floats, tables
  'includegraphics': '[]{}', 'graphicspath': '{}', 'rotatebox': '{}{}', 'scalebox': '{}{}', 'resizebox': '{}{}{}',
  'hline': '', 'cline': '{}', 'multicolumn': '{}{}{}', 'multirow': '{}{}{}', 'toprule': '', 'midrule': '', 'bottomrule': '', 'cmidrule': '{}', 'addlinespace': '', 'tabularnewline': '', 'arraystretch': '',
  'textwidth': '', 'linewidth': '', 'columnwidth': '', 'textheight': '', 'paperwidth': '', 'baselineskip': '', 'parindent': '', 'parskip': '',
  // hyperref, cleveref, varioref, url
  'href': '{}{}', 'hyperref': '[]{}', 'hypersetup': '{}', 'autoref': '{}', 'nameref': '{}', 'cref': '{}', 'Cref': '{}', 'crefrange': '{}{}', 'cpageref': '{}', 'labelcref': '{}', 'vref': '{}', 'nolinkurl': '{}', 'path': '{}',
  // natbib, biblatex
  'citep': '{}', 'citet': '{}', 'citealt': '{}', 'citealp': '{}', 'citeauthor': '{}', 'citeyear': '{}', 'citeyearpar': '{}',
  'parencite': '{}', 'textcite': '{}', 'autocite': '{}', 'footcite': '{}', 'smartcite': '{}', 'fullcite': '{}', 'supercite': '{}', 'Textcite': '{}', 'Parencite': '{}', 'Autocite': '{}', 'citetitle': '{}', 'citedate': '{}',
  'addbibresource': '{}', 'printbibliography': '[]', 'printindex': '', 'makeindex': '', 'index': '{}', 'glossary': '{}',
  // colour, units, lists, layout, misc packages
  'color': '{}', 'textcolor': '{}{}', 'colorbox': '{}{}', 'fcolorbox': '{}{}{}', 'definecolor': '{}{}{}', 'pagecolor': '{}',
  'SI': '{}{}', 'si': '{}', 'num': '{}', 'qty': '{}{}', 'unit': '{}', 'ang': '{}', 'sisetup': '{}',
  'setlist': '{}', 'newlist': '{}{}{}', 'geometry': '{}', 'newgeometry': '{}', 'restoregeometry': '',
  'lstinline': '', 'lstset': '{}', 'lstinputlisting': '[]{}', 'mintinline': '{}', 'inputminted': '{}{}', 'usemintedstyle': '{}',
  'tikz': '', 'usetikzlibrary': '{}', 'draw': '', 'node': '', 'fill': '', 'coordinate': '', 'foreach': '', 'tikzset': '{}',
  'todo': '{}', 'blindtext': '', 'lipsum': '[]', 'phantom': '{}', 'hphantom': '{}', 'vphantom': '{}', 'xspace': '',
  'fancyhead': '[]{}', 'fancyfoot': '[]{}', 'fancyhf': '{}', 'lhead': '{}', 'chead': '{}', 'rhead': '{}', 'lfoot': '{}', 'cfoot': '{}', 'rfoot': '{}',
  'NewDocumentCommand': '{}{}{}', 'RenewDocumentCommand': '{}{}{}', 'NewDocumentEnvironment': '{}{}{}{}', 'ExplSyntaxOn': '', 'ExplSyntaxOff': '',
  'frametitle': '{}', 'framesubtitle': '{}', 'pause': '', 'only': '{}', 'onslide': '{}', 'uncover': '{}', 'alert': '{}', 'usetheme': '{}', 'usecolortheme': '{}', 'titlepage': '',
};

export const COMMANDS: readonly CommandEntry[] = Object.entries(table).map(([name, args]) => ({ name, args, pkg: '' }));

export const ENVIRONMENTS: readonly string[] = [
  'document', 'abstract', 'itemize', 'enumerate', 'description', 'quote', 'quotation', 'verse', 'center', 'flushleft', 'flushright',
  'figure', 'figure*', 'table', 'table*', 'tabular', 'tabular*', 'tabularx', 'longtable', 'array', 'minipage', 'thebibliography', 'titlepage',
  'verbatim', 'verbatim*', 'lstlisting', 'minted', 'Verbatim', 'comment', 'filecontents', 'filecontents*',
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*',
  'split', 'aligned', 'gathered', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'subequations', 'displaymath', 'math', 'eqnarray',
  'theorem', 'lemma', 'proposition', 'corollary', 'definition', 'example', 'remark', 'proof', 'conjecture', 'exercise',
  'tikzpicture', 'scope', 'axis', 'picture', 'frame', 'block', 'columns', 'column', 'subfigure', 'wrapfigure', 'multicols', 'appendices', 'landscape',
];
