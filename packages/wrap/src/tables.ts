// The names the scanner knows (docs/09-editor.md §3). Shared by the scanner and the
// oracle, which must agree on what is protected; the logic that uses them is not shared.

const starred = (names: string[]): Set<string> => new Set(names.flatMap((n) => [n, n + '*']));

/** Environments whose contents are read with changed category codes: compared and kept as bytes. */
export const VERBATIM_ENVS: ReadonlySet<string> = starred([
  'verbatim', 'Verbatim', 'BVerbatim', 'LVerbatim', 'SaveVerbatim', 'VerbatimOut', 'VerbatimWrite',
  'lstlisting', 'minted', 'comment', 'filecontents', 'alltt', 'spverbatim', 'boxedverbatim',
  'tcblisting', 'luacode', 'macrocode', 'markdown', 'asy', 'asydef', 'mplibcode', 'sagesilent',
  'sageblock', 'sagecommandline', 'pycode', 'pyblock', 'lilypond', 'gnuplot', 'dot2tex', 'scontents',
  'verbatimwrite', 'writeverbatim', 'LTXexample', 'codeexample',
]);

/** Environment names that are taken as verbatim-like unless the file defines them otherwise. */
export const VERBATIM_NAME_PATTERN = /verbatim|listing|code|example/i;

/** Environments whose line structure is the author's: never re-broken, contents never re-indented. */
export const LAYOUT_ENVS: ReadonlySet<string> = starred([
  'equation', 'align', 'alignat', 'flalign', 'gather', 'multline', 'eqnarray', 'displaymath',
  'dmath', 'dgroup', 'IEEEeqnarray', 'empheq', 'math', 'CD', 'mathpar',
  'tabular', 'array', 'tabularx', 'tabulary', 'longtable', 'supertabular', 'xtabular', 'tabu',
  'longtabu', 'tblr', 'longtblr', 'talltblr', 'NiceTabular', 'NiceArray', 'tabbing',
  'tikzpicture', 'pgfpicture', 'tikzcd', 'circuitikz', 'axis', 'semilogxaxis', 'semilogyaxis',
  'loglogaxis', 'polaraxis', 'groupplot', 'picture', 'pspicture', 'xy',
  'algorithmic', 'algorithm', 'forest', 'prooftree', 'dirtree',
]);

/** Sectioning commands (do not indent what follows). */
export const SECTIONING = new Set([
  'part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph',
  'addpart', 'addchap', 'addsec', 'minisec',
]);

/**
 * Captions (docs/09 §3.2): a line that begins with one of these, whose arguments close on it or on
 * the lines after it, is a block of its own, filled like text, as AUCTeX fills a caption. These are
 * AUCTeX's paragraph commands for captions: `caption` (`LaTeX-paragraph-commands-internal`) and
 * those its caption, subcaption and bicaption styles add (`captionof`, `captionbox`, `subcaption`,
 * `subcaptionbox`, the `bi…` forms). A caption line that is not such a block is a statement.
 */
export const CAPTION_COMMANDS: ReadonlySet<string> = new Set([
  'caption', 'captionof', 'captionbox', 'subcaption', 'subcaptionbox', 'bicaption', 'bicaptionbox', 'bisubcaption',
  'bisubcaptionbox',
]);

/**
 * Commands that make a line structural whenever the line begins with them: the line is
 * never broken, never joined to its neighbours, only re-indented. (A caption is one only when
 * it is not a block of its own, see `CAPTION_COMMANDS`.)
 */
export const STATEMENT_COMMANDS = new Set([
  'begin', 'end', ...SECTIONING, ...CAPTION_COMMANDS,
  'input', 'include', 'includeonly', 'bibliography', 'bibliographystyle',
  'printbibliography', 'addbibresource', 'maketitle', 'tableofcontents', 'listoffigures',
  'listoftables', 'printindex', 'appendix', 'frontmatter', 'mainmatter', 'backmatter', 'newpage',
  'clearpage', 'cleardoublepage', 'documentclass', 'documentstyle', 'usepackage', 'RequirePackage',
  'newcommand', 'renewcommand', 'providecommand', 'newenvironment', 'renewenvironment',
  'DeclareRobustCommand', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand',
  'DeclareDocumentCommand', 'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'def', 'gdef',
  'edef', 'xdef', 'let', 'newtheorem', 'newcounter', 'setlength', 'addtolength', 'setcounter',
  'addtocounter', 'frametitle', 'framesubtitle', 'title', 'author', 'date', 'makeatletter',
  'makeatother', 'ExplSyntaxOn', 'ExplSyntaxOff', 'bye', 'end', 'endinput',
]);

/** Commands that make a line structural only when nothing but their arguments follows. */
export const ALONE_COMMANDS = new Set([
  'par', 'noindent', 'indent', 'label', 'centering', 'raggedright', 'raggedleft', 'smallskip',
  'medskip', 'bigskip', 'vfill', 'vspace', 'vskip', 'newline', 'linebreak', 'pagebreak',
  'nopagebreak', 'hfill', 'includegraphics', 'index', 'pause', 'hline', 'toprule', 'midrule',
  'bottomrule', 'protect', 'relax', 'null', 'selectlanguage', 'footnotemark',
  'onslide', 'only', 'visible', 'uncover', 'nocite', 'glossary', 'phantomsection',
  'addcontentsline', 'thispagestyle', 'pagestyle', 'markboth', 'markright', 'enlargethispage',
]);

/** Commands that begin an item block. */
export const ITEM_COMMANDS = new Set(['item', 'bibitem']);

/** Commands whose arguments are never broken (docs/09 §3.3). */
export function isUnbreakableArgCommand(name: string): boolean {
  if (name === 'hyperref' || name === 'href') return false;
  return (
    name === 'label' || name === 'input' || name === 'include' || name === 'includegraphics' ||
    name === 'includeonly' || name === 'bibliography' || name === 'addbibresource' ||
    name === 'documentclass' || name === 'usepackage' ||
    /ref$/i.test(name) || /cite/i.test(name)
  );
}

/** Commands whose braced arguments hold running text where sentences are split (§4.3). */
export const PARAGRAPH_ARG_COMMANDS = new Set([
  'footnote', 'footnotetext', 'marginpar', 'marginnote', 'thanks', 'todo', 'sidenote', 'endnote',
  ...CAPTION_COMMANDS, 'parbox', 'fbox', 'framebox', 'colorbox', 'fcolorbox', 'textblock', 'tcbox',
]);

/** Commands whose braced argument is text even inside mathematics. */
export const TEXT_IN_MATH_COMMANDS = new Set([
  'text', 'mbox', 'hbox', 'vbox', 'textrm', 'textit', 'textbf', 'textsf', 'texttt', 'textup',
  'textsl', 'textsc', 'textnormal', 'intertext', 'shortintertext', 'makebox', 'fbox', 'framebox',
  'parbox', 'raisebox', 'textmd', 'emph', 'operatorname',
]);

/**
 * Inline verbatim: the command and its argument are one unbreakable piece whose bytes are
 * kept. `arg` is how the argument is delimited: `delim` = any character up to its next
 * occurrence (\verb), `brace-or-delim` = `{…}` or a delimiter (\lstinline, \url),
 * `brace` = only `{…}`. `opt` allows a leading `[…]`; `pre` is a number of braced
 * arguments read before the verbatim one (\mintinline{lang}).
 */
export interface InlineVerbatim {
  arg: 'delim' | 'brace-or-delim';
  star: boolean;
  opt: boolean;
  pre: number;
}

export const INLINE_VERBATIM: ReadonlyMap<string, InlineVerbatim> = new Map([
  ['verb', { arg: 'delim', star: true, opt: false, pre: 0 }],
  // spverbatim: \spverb is \verb with breakable spaces, read by \verb itself
  ['spverb', { arg: 'delim', star: true, opt: false, pre: 0 }],
  // fancyvrb: \Verb*[options]|…|, the delimiter read as an argument (blanks before it skipped);
  // fvextra (which patches fancyvrb) also takes \Verb{…}. The owner's decision, 2026-12-19.
  ['Verb', { arg: 'brace-or-delim', star: true, opt: true, pre: 0 }],
  ['lstinline', { arg: 'brace-or-delim', star: false, opt: true, pre: 0 }],
  ['mintinline', { arg: 'brace-or-delim', star: false, opt: true, pre: 1 }],
  ['mint', { arg: 'brace-or-delim', star: false, opt: true, pre: 1 }],
  ['url', { arg: 'brace-or-delim', star: false, opt: false, pre: 0 }],
  ['path', { arg: 'brace-or-delim', star: false, opt: false, pre: 0 }],
  ['nolinkurl', { arg: 'brace-or-delim', star: false, opt: false, pre: 0 }],
  ['href', { arg: 'brace-or-delim', star: false, opt: true, pre: 0 }],
]);

/** Commands declaring a short verbatim character, and those removing one. */
export const SHORTVERB_ON = new Set(['MakeShortVerb', 'DefineShortVerb', 'shortverb', 'lstMakeShortInline']);
export const SHORTVERB_OFF = new Set(['DeleteShortVerb', 'UndefineShortVerb', 'unshortverb', 'lstDeleteShortInline']);

/** Document classes that turn on short verbatim characters at \begin{document}. */
export const CLASS_SHORTVERBS: ReadonlyMap<string, readonly string[]> = new Map([
  ['ltxdoc', ['|']],
  ['ltxguide', ['|']],
  ['source2edoc', ['|']],
  ['l3doc', ['"', '|']],
]);

/** Abbreviations whose full stop never ends a sentence (§4.3). Case-sensitive. */
export const ABBREVIATIONS: readonly string[] = [
  'e.g.', 'i.e.', 'cf.', 'vs.', 'Dr.', 'Prof.', 'Mr.', 'Mrs.', 'Ms.', 'St.', 'Fig.', 'Figs.', 'Eq.',
  'Eqs.', 'Sec.', 'Ch.', 'No.', 'Vol.', 'pp.', 'p.', 'ed.', 'eds.', 'et al.',
  // additions, for the owner to review (handover/wrap.md)
  'viz.', 'resp.', 'approx.', 'Ref.', 'Refs.', 'Thm.', 'Lem.', 'Prop.', 'Cor.', 'Def.', 'Sect.',
  'Chap.', 'Tab.', 'Eqn.', 'Eqns.', 'Jr.', 'Sr.', 'fig.', 'figs.', 'eq.', 'eqs.', 'sec.', 'ch.',
  'vol.', 'cp.', 'ibid.', 'op.', 'cit.', 'ca.', 'esp.',
];
