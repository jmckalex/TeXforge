/**
 * Which package defines a command or an environment (docs/09 §7 "Quick fixes"): a curated table
 * of the commonly used ones, for the fix that adds a `\usepackage` line when TeX reports a name
 * it does not know. The table is in order of how much each package is used, most first, which
 * also ranks the packages the TeX tree's index finds for other names (app main/assist/
 * package-index.ts). Data only: main imports it too.
 *
 * Every claim here is checked against TeX Live by `packages/editor/test/fix-packages.test.ts`:
 * each name is defined once its package is loaded and not before (in the class given), so the
 * fix never offers a package for a name the kernel has or the package lacks.
 */

export interface PackageEntry {
  /** The package's name, as in `\usepackage{…}`. */
  pkg: string;
  /** Options the `\usepackage` line should carry (ulem's `normalem`, so `\emph` stays italic). */
  options?: string;
  /** Commands it defines, without the backslash, separated by spaces. */
  commands?: string;
  /** Environments it defines, separated by spaces. */
  environments?: string;
  /** The names are defined only inside this environment (TikZ's `\draw` inside `tikzpicture`). */
  inside?: string;
}

/** The curated packages, most used first. */
export const CURATED_PACKAGES: readonly PackageEntry[] = [
  {
    pkg: 'amsmath',
    commands:
      'text intertext tag notag eqref dfrac tfrac binom dbinom tbinom genfrac cfrac DeclareMathOperator operatorname numberwithin substack ' +
      'overset underset xrightarrow xleftarrow boxed iint iiint iiiint idotsint implies impliedby sideset allowdisplaybreaks boldsymbol pmb ' +
      'overleftrightarrow underleftarrow underrightarrow underleftrightarrow dddot ddddot lvert rvert lVert rVert dotsb dotsc dotsi dotsm dotso ' +
      'hdotsfor raisetag mspace mod varGamma varDelta varTheta varLambda varXi varPi varSigma varUpsilon varPhi varPsi varOmega',
    environments:
      'align align* alignat alignat* flalign flalign* gather gather* multline multline* split aligned alignedat gathered ' +
      'bmatrix Bmatrix vmatrix Vmatrix smallmatrix subequations equation* subarray',
  },
  { pkg: 'graphicx', commands: 'includegraphics graphicspath rotatebox scalebox resizebox reflectbox DeclareGraphicsExtensions DeclareGraphicsRule' },
  {
    pkg: 'hyperref',
    commands: 'href hypersetup autoref nameref hyperlink hypertarget phantomsection texorpdfstring pdfbookmark nolinkurl hyperref hyperbaseurl url',
  },
  {
    pkg: 'amssymb',
    commands:
      'mathbb mathfrak varnothing leqslant geqslant therefore because square blacksquare lozenge blacklozenge checkmark nexists complement ' +
      'eth beth gimel daleth Bbbk hslash triangleq lesssim gtrsim nleq ngeq nless ngtr subsetneq supsetneq nsubseteq nsupseteq rightrightarrows ' +
      'leftleftarrows twoheadrightarrow twoheadleftarrow rightsquigarrow multimap intercal ltimes rtimes boxplus boxminus boxtimes boxdot ' +
      'circledast circledcirc centerdot smallsetminus measuredangle sphericalangle backprime varkappa digamma curvearrowright curvearrowleft',
  },
  { pkg: 'xcolor', commands: 'color textcolor colorbox fcolorbox definecolor pagecolor colorlet nopagecolor' },
  { pkg: 'geometry', commands: 'geometry newgeometry restoregeometry savegeometry loadgeometry' },
  { pkg: 'booktabs', commands: 'toprule midrule bottomrule cmidrule addlinespace specialrule morecmidrules' },
  {
    pkg: 'tikz',
    commands: 'tikz usetikzlibrary tikzset tikzstyle foreach pgfmathsetmacro pgfmathparse usepgflibrary pgfdeclarelayer pgfsetlayers',
    environments: 'tikzpicture pgfonlayer',
  },
  { pkg: 'tikz', inside: 'tikzpicture', commands: 'draw node filldraw coordinate clip shade shadedraw', environments: 'scope' },
  { pkg: 'enumitem', commands: 'setlist newlist setlistdepth' },
  { pkg: 'natbib', commands: 'citep citet citealt citealp citeauthor citeyear citeyearpar citetext citenum Citet Citep Citeauthor setcitestyle bibpunct' },
  {
    pkg: 'biblatex',
    commands:
      'addbibresource printbibliography parencite textcite autocite footcite smartcite fullcite supercite Textcite Parencite Autocite citetitle ' +
      'citedate printbibheading defbibheading DeclareFieldFormat ExecuteBibliographyOptions citeauthor citeyear',
  },
  { pkg: 'siunitx', commands: 'SI si num qty unit ang sisetup qtyrange numrange qtylist numlist tablenum DeclareSIUnit' },
  { pkg: 'listings', commands: 'lstinline lstset lstinputlisting lstdefinelanguage lstdefinestyle lstlistoflistings lstnewenvironment', environments: 'lstlisting' },
  { pkg: 'caption', commands: 'captionsetup captionof DeclareCaptionFormat DeclareCaptionLabelFormat ContinuedFloat' },
  { pkg: 'subcaption', commands: 'subcaption subcaptionbox subref', environments: 'subfigure subtable' },
  { pkg: 'multirow', commands: 'multirow' },
  { pkg: 'url', commands: 'url urldef urlstyle path' },
  { pkg: 'cleveref', commands: 'cref Cref crefrange Crefrange cpageref Cpageref labelcref crefname Crefname namecref nameCref crefformat' },
  {
    pkg: 'mathtools',
    commands:
      'coloneqq eqqcolon Coloneqq coloneq mathclap mathllap mathrlap DeclarePairedDelimiter DeclarePairedDelimiterX shortintertext prescript ' +
      'xmapsto xhookrightarrow xLeftarrow xRightarrow xleftrightarrow xLeftrightarrow underbracket overbracket mathtoolsset vcentcolon ' +
      'adjustlimits newtagform usetagform splitfrac splitdfrac cramped smashoperator',
    environments: 'dcases dcases* rcases multlined lgathered rgathered spreadlines',
  },
  { pkg: 'bm', commands: 'bm bmdefine' },
  { pkg: 'amsthm', commands: 'theoremstyle newtheoremstyle qedhere qed qedsymbol swapnumbers', environments: 'proof' },
  { pkg: 'tabularx', environments: 'tabularx' },
  { pkg: 'array', commands: 'newcolumntype arraybackslash' },
  { pkg: 'longtable', commands: 'endhead endfirsthead endfoot endlastfoot', environments: 'longtable' },
  { pkg: 'float', commands: 'floatstyle restylefloat newfloat floatname listof' },
  { pkg: 'fancyhdr', commands: 'fancyhead fancyfoot fancyhf lhead chead rhead lfoot cfoot rfoot fancypagestyle' },
  { pkg: 'setspace', commands: 'singlespacing onehalfspacing doublespacing setstretch', environments: 'singlespace onehalfspace doublespace spacing' },
  { pkg: 'microtype', commands: 'microtypesetup textls' },
  { pkg: 'csquotes', commands: 'enquote textquote blockquote MakeOuterQuote foreignquote', environments: 'displayquote' },
  { pkg: 'xspace', commands: 'xspace' },
  { pkg: 'pgfplots', commands: 'pgfplotsset' },
  { pkg: 'pgfplots', inside: 'tikzpicture', environments: 'axis semilogxaxis semilogyaxis loglogaxis' },
  { pkg: 'lipsum', commands: 'lipsum' },
  { pkg: 'blindtext', commands: 'blindtext Blindtext blinddocument' },
  { pkg: 'todonotes', commands: 'todo missingfigure listoftodos' },
  { pkg: 'multicol', commands: 'columnbreak', environments: 'multicols multicols*' },
  { pkg: 'wrapfig', environments: 'wrapfigure wraptable' },
  { pkg: 'algorithm', environments: 'algorithm' },
  { pkg: 'algpseudocode', commands: 'State Require Ensure Procedure EndProcedure Function EndFunction Comment', environments: 'algorithmic' },
  { pkg: 'algorithm2e', commands: 'SetAlgoLined KwIn KwOut KwData KwResult', environments: 'algorithm' },
  { pkg: 'minted', commands: 'mint mintinline inputminted usemintedstyle setminted newminted newmintinline', environments: 'minted' },
  { pkg: 'mathrsfs', commands: 'mathscr' },
  { pkg: 'soul', commands: 'hl so st ul caps sethlcolor' },
  { pkg: 'ulem', options: 'normalem', commands: 'uline uuline uwave sout xout dashuline dotuline' },
  { pkg: 'cancel', commands: 'cancel bcancel xcancel cancelto' },
  { pkg: 'placeins', commands: 'FloatBarrier' },
  { pkg: 'appendix', commands: 'appendixpage addappheadtotoc', environments: 'appendices subappendices' },
  { pkg: 'titlesec', commands: 'titleformat titlespacing titlelabel' },
  {
    pkg: 'etoolbox',
    commands:
      'AtEndPreamble AfterEndPreamble ifdefempty ifstrequal patchcmd apptocmd pretocmd newbool setbool ifbool ' +
      'newtoggle toggletrue togglefalse iftoggle robustify',
  },
  { pkg: 'ifthen', commands: 'ifthenelse newboolean setboolean whiledo' },
  { pkg: 'calc', commands: 'widthof heightof depthof totalheightof settototalheight maxof minof' },
  { pkg: 'pdfpages', commands: 'includepdf includepdfmerge includepdfset' },
  { pkg: 'rotating', environments: 'sidewaystable sidewaysfigure sideways turn rotate' },
  { pkg: 'pdflscape', environments: 'landscape' },
  { pkg: 'lscape', environments: 'landscape' },
  { pkg: 'colortbl', commands: 'rowcolor cellcolor arrayrulecolor doublerulesepcolor' },
  { pkg: 'hhline', commands: 'hhline' },
  { pkg: 'makecell', commands: 'makecell thead makegapedcells Xhline Gape' },
  { pkg: 'threeparttable', environments: 'threeparttable tablenotes' },
  { pkg: 'fancyvrb', commands: 'VerbatimInput fvset DefineShortVerb', environments: 'Verbatim BVerbatim LVerbatim' },
  { pkg: 'verbatim', commands: 'verbatiminput', environments: 'comment' },
  { pkg: 'comment', commands: 'includecomment excludecomment specialcomment', environments: 'comment' },
  {
    pkg: 'upgreek',
    commands:
      'upalpha upbeta upgamma updelta upepsilon upvarepsilon upzeta upeta uptheta upvartheta upiota upkappa uplambda upmu upnu upxi uppi upvarpi ' +
      'uprho upvarrho upsigma upvarsigma uptau upupsilon upphi upvarphi upchi uppsi upomega Upgamma Updelta Uptheta Uplambda Upxi Uppi Upsigma ' +
      'Upupsilon Upphi Uppsi Upomega',
  },
  { pkg: 'nicefrac', commands: 'nicefrac' },
  { pkg: 'xfrac', commands: 'sfrac' },
  { pkg: 'dsfont', commands: 'mathds' },
  { pkg: 'bbm', commands: 'mathbbm' },
  { pkg: 'stmaryrd', commands: 'llbracket rrbracket mapsfrom' },
  { pkg: 'amsfonts', commands: 'mathbb mathfrak' },
  { pkg: 'gensymb', commands: 'celsius degree ohm' },
  { pkg: 'eurosym', commands: 'euro' },
  { pkg: 'pifont', commands: 'ding dingline' },
  { pkg: 'wasysym', commands: 'smiley frownie' },
  { pkg: 'tcolorbox', commands: 'tcbset newtcolorbox tcbuselibrary newtcbox', environments: 'tcolorbox' },
  { pkg: 'mdframed', environments: 'mdframed' },
  { pkg: 'framed', environments: 'framed shaded leftbar' },
  { pkg: 'changepage', environments: 'adjustwidth' },
  { pkg: 'afterpage', commands: 'afterpage' },
  { pkg: 'needspace', commands: 'needspace Needspace' },
  { pkg: 'varioref', commands: 'vref vpageref vrefrange' },
  { pkg: 'nameref', commands: 'nameref' },
  { pkg: 'ragged2e', commands: 'justifying RaggedRight RaggedLeft Centering', environments: 'FlushLeft FlushRight Center justify' },
  { pkg: 'paralist', environments: 'compactitem compactenum asparaitem asparaenum inparaenum inparaitem' },
  { pkg: 'makeidx', commands: 'printindex' },
  { pkg: 'imakeidx', commands: 'printindex' },
  { pkg: 'glossaries', commands: 'gls Gls glspl Glspl newglossaryentry newacronym printglossary printglossaries makeglossaries acrshort acrlong acrfull' },
  { pkg: 'acronym', commands: 'ac acs acl acf acp', environments: 'acronym' },
  { pkg: 'nomencl', commands: 'nomenclature printnomenclature makenomenclature' },
  { pkg: 'authblk', commands: 'affil' },
  { pkg: 'sectsty', commands: 'sectionfont subsectionfont allsectionsfont' },
  { pkg: 'lineno', commands: 'linenumbers nolinenumbers' },
  { pkg: 'subfig', commands: 'subfloat' },
  { pkg: 'capt-of', commands: 'captionof' },
  { pkg: 'mhchem', commands: 'ce' },
  { pkg: 'chemfig', commands: 'chemfig' },
  { pkg: 'tikz-cd', environments: 'tikzcd' },
  { pkg: 'circuitikz', commands: 'ctikzset', environments: 'circuitikz' },
  { pkg: 'diagbox', commands: 'diagbox' },
  { pkg: 'adjustbox', commands: 'adjustbox', environments: 'adjustbox' },
  { pkg: 'empheq', environments: 'empheq' },
  { pkg: 'nicematrix', environments: 'NiceTabular NiceMatrix pNiceMatrix bNiceMatrix' },
  { pkg: 'tabularray', environments: 'tblr longtblr' },
  { pkg: 'braket', commands: 'braket bra ket' },
  { pkg: 'physics', commands: 'dv pdv' },
  { pkg: 'fontspec', commands: 'setmainfont setsansfont setmonofont newfontfamily fontspec addfontfeatures defaultfontfeatures' },
  { pkg: 'unicode-math', commands: 'setmathfont symbf symup symit symbb symcal symscr symfrak' },
  { pkg: 'qrcode', commands: 'qrcode' },
  { pkg: 'orcidlink', commands: 'orcidlink' },
  { pkg: 'fontawesome5', commands: 'faIcon' },
];

/**
 * For a few names the package that gives the least, or the one meant, comes before the more used
 * one: `\url` alone is the url package's; `\mathbb` is amssymb's, and amsfonts' too.
 */
const PREFERRED: Readonly<Record<string, readonly string[]>> = {
  url: ['url', 'hyperref'],
  nameref: ['hyperref', 'nameref'],
  printindex: ['makeidx', 'imakeidx'],
  comment: ['verbatim', 'comment'],
  landscape: ['pdflscape', 'lscape'],
  captionof: ['caption', 'capt-of'],
  algorithm: ['algorithm', 'algorithm2e'],
};

/**
 * Symbols the kernel defines only to stop with "Command \Box not provided in base LaTeX2e": they
 * are amssymb's and latexsym's (and amsfonts').
 */
export const NOT_IN_BASE: readonly string[] = ['Box', 'Diamond', 'leadsto', 'lhd', 'rhd', 'unlhd', 'unrhd', 'mho', 'Join', 'sqsubset', 'sqsupset'];
export const NOT_IN_BASE_PACKAGES: readonly string[] = ['amssymb', 'latexsym'];

/** Packages that cannot be loaded together: never offered beside one already loaded. */
export const CONFLICTS: readonly (readonly [string, string])[] = [
  ['natbib', 'biblatex'],
  ['cite', 'biblatex'],
  ['subfig', 'subcaption'],
  ['algorithm2e', 'algorithm'],
  ['algorithm2e', 'algpseudocode'],
  ['acronym', 'glossaries'],
  ['amsfonts', 'unicode-math'],
  ['amssymb', 'unicode-math'],
];

/**
 * Commands of document classes, not packages: a misspelling may be corrected to one only in
 * these classes, and no package is offered for them.
 */
export const CLASS_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  chapter: ['book', 'report', 'memoir', 'scrbook', 'scrreprt'],
  'chapter*': ['book', 'report', 'memoir', 'scrbook', 'scrreprt'],
  frontmatter: ['book', 'memoir', 'scrbook'],
  mainmatter: ['book', 'memoir', 'scrbook'],
  backmatter: ['book', 'memoir', 'scrbook'],
  frametitle: ['beamer'],
  framesubtitle: ['beamer'],
  pause: ['beamer'],
  only: ['beamer'],
  onslide: ['beamer'],
  uncover: ['beamer'],
  alert: ['beamer'],
  usetheme: ['beamer'],
  usecolortheme: ['beamer'],
  titlepage: ['beamer'],
};

/** The kernel's environments and those of the standard classes, always defined (with `document`). */
export const KERNEL_ENVIRONMENTS: readonly string[] = [
  'document', 'abstract', 'itemize', 'enumerate', 'description', 'quote', 'quotation', 'verse', 'center', 'flushleft', 'flushright',
  'figure', 'figure*', 'table', 'table*', 'tabular', 'tabular*', 'array', 'minipage', 'thebibliography', 'titlepage', 'verbatim', 'verbatim*',
  'filecontents', 'filecontents*', 'equation', 'eqnarray', 'eqnarray*', 'displaymath', 'math', 'picture', 'list', 'trivlist', 'theindex',
  'lrbox', 'sloppypar', 'tabbing',
];

/** Environments of document classes (`frame` is beamer's). */
export const CLASS_ENVIRONMENTS: Readonly<Record<string, readonly string[]>> = {
  frame: ['beamer'],
  block: ['beamer'],
  alertblock: ['beamer'],
  exampleblock: ['beamer'],
  columns: ['beamer'],
  column: ['beamer'],
};

const words = (s: string | undefined): string[] => (s ? s.split(/\s+/).filter(Boolean) : []);

function tableOf(kind: 'commands' | 'environments'): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of CURATED_PACKAGES) {
    for (const name of words(e[kind])) {
      const list = out.get(name) ?? [];
      if (!list.includes(e.pkg)) list.push(e.pkg);
      out.set(name, list);
    }
  }
  for (const [name, order] of Object.entries(PREFERRED)) if (out.has(name)) out.set(name, sortBy(out.get(name)!, order));
  return out;
}

function sortBy(list: readonly string[], order: readonly string[]): string[] {
  const rank = (p: string): number => {
    const i = order.indexOf(p);
    return i < 0 ? order.length : i;
  };
  return [...list].sort((a, b) => rank(a) - rank(b));
}

let commandTable: Map<string, string[]> | null = null;
let environmentTable: Map<string, string[]> | null = null;

/** The curated packages that define a command (without its backslash) or an environment, best first; empty when none. */
export function curatedDefiners(name: string, kind: 'command' | 'environment'): readonly string[] {
  if (kind === 'command' && NOT_IN_BASE.includes(name)) return NOT_IN_BASE_PACKAGES;
  const t = kind === 'command' ? (commandTable ??= tableOf('commands')) : (environmentTable ??= tableOf('environments'));
  return t.get(name) ?? [];
}

/** Every curated name of a kind, with its packages (for the misspelling candidates and the tests). */
export function curatedNames(kind: 'command' | 'environment'): ReadonlyMap<string, readonly string[]> {
  return kind === 'command' ? (commandTable ??= tableOf('commands')) : (environmentTable ??= tableOf('environments'));
}

/** The options the `\usepackage` line of a curated package carries, or ''. */
export function packageOptions(pkg: string): string {
  return CURATED_PACKAGES.find((e) => e.pkg === pkg && e.options)?.options ?? '';
}

/** A package's place in the popularity order (lower: more used); unknown packages after all known ones. */
export function popularity(pkg: string): number {
  const i = CURATED_PACKAGES.findIndex((e) => e.pkg === pkg);
  return i < 0 ? CURATED_PACKAGES.length : i;
}

/** Whether a package is one of the curated, commonly used ones. */
export function isPopular(pkg: string): boolean {
  return CURATED_PACKAGES.some((e) => e.pkg === pkg);
}

/** Whether `pkg` cannot be loaded beside one of `loaded`. */
export function conflicts(pkg: string, loaded: readonly string[]): boolean {
  return CONFLICTS.some(([a, b]) => (a === pkg && loaded.includes(b)) || (b === pkg && loaded.includes(a)));
}
