/**
 * The table session's TeX (docs/25 §5.2): what the session's copy of the paper has in the table's
 * range besides the candidate, all on the range's own lines (no line is added, so the paper's
 * checkpoints before the range serve, and errors keep their lines).
 *
 * - **Before the range's first character**: the session's macros, defined globally in a group
 *   with the catcodes of the characters they use as at the job's start (the picture session's
 *   way, picture/macros.ts `defineHere`). Their names are letters only, so they read the same
 *   wherever `@` stands.
 * - **Around a tabular** (tabular, tabular*, tabularx, tabulary, array, tblr, NiceTabular, …):
 *   `\tfTabBegin` before its `\begin`, `\tfTabEnd` after its `\end`. The table is typeset in a box
 *   (array's in math), which is copied and shipped past the output routine and LaTeX's shipout
 *   hooks as a page of its own, the table's size with its top left corner at the page's, then put
 *   back where it was: the paper goes on as it would have.
 * - **Around a longtable** (or longtblr): it breaks across the paper's own pages, so those are
 *   the table's pages: the record names the pages shipped before it starts; after its `\end` the
 *   page is ended (`\newpage`) and the run stopped there.
 *
 * The macros write their record to `<jobname>.tftab` in the session's overlay: `BEGIN` (the table
 * starts), `PAGE n` (the table's page is the next one shipped; n pages shipped before it, LaTeX's
 * `\ReadonlyShipoutCounter`), `LONG n` (a longtable starts, n pages shipped before), `DONE n` (its
 * last page has shipped, n pages in all). Each record replaces the one before.
 */

/** The record file, in the session's overlay. */
export const tableMarkerFile = (jobname: string): string => `/p/${jobname}.tftab`;

/** Environments the session typesets in a box of their own (docs/25 §3.1, packages/tables TABLE_ENVS). */
export const BOX_ENVS: ReadonlySet<string> = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'tabu', 'array', 'tblr', 'talltblr', 'NiceTabular', 'NiceTabular*', 'NiceArray', 'xltabular']);
/** Environments that break across the paper's pages: the table's pages are the paper's own. */
export const LONG_ENVS: ReadonlySet<string> = new Set(['longtable', 'longtable*', 'longtblr', 'xltabular*', 'supertabular', 'mpsupertabular']);
/** Every environment the session takes. */
export const TABLE_SESSION_ENVS: ReadonlySet<string> = new Set([...BOX_ENVS, ...LONG_ENVS]);
/** Environments typeset in math mode (their box is made in `$…$`). */
const MATH_ENVS: ReadonlySet<string> = new Set(['array', 'NiceArray']);

/** The characters the macros use, with the catcodes they have at the job's start. */
const CATCODES: ReadonlyArray<readonly [number, number]> = [
  [58, 12], // :
  [61, 12], // =
  [45, 12], // -
  [96, 12], // `
  [46, 12], // .
  [95, 8], //  _
  [35, 6], //  #
  [36, 3], //  $
  [123, 1], // {
  [125, 2], // }
];

/**
 * The macros (one line). `\tfTabMark{record}` writes the record; `\tfTabShip` ships box 0 as a
 * page of its own (each engine by its own names, as the picture session's capture macros do:
 * packages/tikz tfcapture.tex `\tf@page`); `\tfTabBegin`/`\tfTabEnd` go round a tabular,
 * `\tfTabLong`/`\tfTabLongEnd` round a longtable.
 */
const MACROS = [
  '\\gdef\\tfTabMark#1{\\ifdefined\\tfTabOut\\else\\csname newwrite\\endcsname\\tfTabOut\\fi',
  '\\immediate\\openout\\tfTabOut=\\jobname.tftab\\relax\\begingroup\\newlinechar=-1 \\immediate\\write\\tfTabOut{#1}\\endgroup',
  '\\immediate\\closeout\\tfTabOut}',
  '\\gdef\\tfTabCount{\\ifdefined\\ReadonlyShipoutCounter\\space\\the\\ReadonlyShipoutCounter\\fi}',
  // the page: its size the box's, its origin at its top left corner
  '\\ifdefined\\directlua',
  '\\gdef\\tfTabPage{\\pagewidth=\\wd0 \\pageheight=\\dimen0 \\pdfvariable horigin=0pt \\pdfvariable vorigin=0pt \\hoffset=0pt \\voffset=0pt }',
  '\\global\\let\\tfTabSize\\relax',
  '\\else\\ifdefined\\XeTeXversion',
  '\\gdef\\tfTabPage{\\pdfpagewidth=\\wd0 \\pdfpageheight=\\dimen0 \\hoffset=-1in \\voffset=-1in }',
  '\\global\\let\\tfTabSize\\relax',
  '\\else',
  '\\gdef\\tfTabPage{\\ifnum\\pdfoutput>0 \\pdfpagewidth=\\wd0 \\pdfpageheight=\\dimen0 \\pdfhorigin=0pt \\pdfvorigin=0pt \\hoffset=0pt \\voffset=0pt ',
  '\\else \\hoffset=-1in \\voffset=-1in \\fi}',
  // DVI: dvips takes the page size from a papersize special, and the first page's headers from LaTeX's hook
  '\\gdef\\tfTabSize{\\ifnum\\pdfoutput>0 \\else\\setbox2\\hbox{\\ifdefined\\ReadonlyShipoutCounter\\ifnum\\ReadonlyShipoutCounter=0 ',
  '\\ifdefined\\UseHook\\UseHook{shipout/firstpage}\\fi\\fi\\fi}\\wd2=0pt \\ht2=0pt \\dp2=0pt \\box2 \\prevdepth=-1000pt ',
  '\\special{papersize=\\the\\wd0,\\the\\dimen0}\\fi}',
  '\\fi\\fi',
  '\\gdef\\tfTabShip{\\begingroup\\dimen0=\\ht0 \\advance\\dimen0\\dp0 \\ifdim\\wd0<1sp \\wd0=1sp \\fi\\ifdim\\dimen0<1sp \\dimen0=1sp \\fi',
  '\\tfTabPage\\tfTabMark{PAGE\\tfTabCount}',
  '\\csname\\ifcsname tex_shipout:D\\endcsname tex_shipout:D\\else shipout\\fi\\endcsname\\vbox{\\tfTabSize\\copy0}\\endgroup}',
  '\\gdef\\tfTabBegin{\\tfTabMark{BEGIN}\\setbox0\\hbox\\bgroup}',
  '\\gdef\\tfTabEnd{\\egroup\\tfTabShip\\leavevmode\\box0 }',
  '\\gdef\\tfTabMathBegin{\\tfTabMark{BEGIN}\\setbox0\\hbox\\bgroup$}',
  '\\gdef\\tfTabMathEnd{$\\egroup\\tfTabShip\\leavevmode\\box0 }',
  '\\gdef\\tfTabLong{\\tfTabMark{LONG\\tfTabCount}}',
  '\\gdef\\tfTabLongEnd{\\par\\newpage\\tfTabMark{DONE\\tfTabCount}}',
].join('');

/** The definitions, before the range's first character. */
export const defineTableMacros = (): string => `\\begingroup${CATCODES.map(([c, v]) => `\\catcode${c} ${v}\\relax`).join('')}${MACROS}\\endgroup`;

/**
 * The range as the session's copy of the paper has it: the definitions, then the candidate with the
 * marks round its table (`place`, UTF-16 offsets in `text`). Same lines as `text`.
 */
export function markedTable(text: string, place: { from: number; to: number; env: string }): string {
  const long = LONG_ENVS.has(place.env);
  const math = MATH_ENVS.has(place.env);
  const begin = long ? '\\tfTabLong ' : math ? '\\tfTabMathBegin ' : '\\tfTabBegin ';
  const end = long ? '\\tfTabLongEnd' : math ? '\\tfTabMathEnd' : '\\tfTabEnd';
  // `{}` after the end mark: what follows the table's \end is read as it was (a line's end still a space)
  return `${defineTableMacros()}${text.slice(0, place.from)}${begin}${text.slice(place.from, place.to)}${end}{}${text.slice(place.to)}`;
}

export type TableMarker = { kind: 'begin' } | { kind: 'page'; shipped: number | null } | { kind: 'long'; shipped: number | null } | { kind: 'done'; shipped: number | null };

/** The macros' last record, or null when there is none yet. */
export function readTableMarker(bytes: Uint8Array | null): TableMarker | null {
  if (!bytes || bytes.length === 0) return null;
  const line = new TextDecoder('latin1').decode(bytes).trim().split('\n').at(-1)?.trim() ?? '';
  const m = /^(BEGIN|PAGE|LONG|DONE)(?: (\d+))?$/.exec(line);
  if (!m) return null;
  const n = m[2] !== undefined ? Number(m[2]) : null;
  switch (m[1]) {
    case 'BEGIN':
      return { kind: 'begin' };
    case 'PAGE':
      return { kind: 'page', shipped: n };
    case 'LONG':
      return { kind: 'long', shipped: n };
    default:
      return { kind: 'done', shipped: n };
  }
}

/**
 * Packages a candidate may ask for before its Apply adds them (protocol table.ts `packages`): the
 * ones the table editor's edits need (packages/tables `EditResult.packages`), and how each is loaded.
 */
export const TABLE_PACKAGES: ReadonlyMap<string, string> = new Map([
  ['booktabs', '\\usepackage{booktabs}'],
  ['multirow', '\\usepackage{multirow}'],
  ['array', '\\usepackage{array}'],
  ['colortbl', '\\usepackage{colortbl}'],
  ['xcolor', '\\usepackage[table]{xcolor}'],
  ['makecell', '\\usepackage{makecell}'],
  ['hhline', '\\usepackage{hhline}'],
  ['longtable', '\\usepackage{longtable}'],
  ['tabularx', '\\usepackage{tabularx}'],
  ['tabulary', '\\usepackage{tabulary}'],
  ['siunitx', '\\usepackage{siunitx}'],
  ['dcolumn', '\\usepackage{dcolumn}'],
  ['threeparttable', '\\usepackage{threeparttable}'],
  ['rotating', '\\usepackage{rotating}'],
  ['pdflscape', '\\usepackage{pdflscape}'],
  ['diagbox', '\\usepackage{diagbox}'],
  ['graphicx', '\\usepackage{graphicx}'],
  ['adjustbox', '\\usepackage{adjustbox}'],
  ['tabularray', '\\usepackage{tabularray}'],
  ['caption', '\\usepackage{caption}'],
  ['float', '\\usepackage{float}'],
  ['ltablex', '\\usepackage{ltablex}'],
  ['xltabular', '\\usepackage{xltabular}'],
  ['bigstrut', '\\usepackage{bigstrut}'],
  ['amsmath', '\\usepackage{amsmath}'],
  ['lscape', '\\usepackage{lscape}'],
  // a tabularray library (stage 7's needs: a converted table's booktabs rules), after tabularray
  ['tblr-booktabs', '\\UseTblrLibrary{booktabs}'],
]);

/** Whether `main` loads the tabularray library a `tblr-<name>` package stands for (`\UseTblrLibrary{…}`, not commented out). */
export function loadsLibrary(main: string, name: string): boolean {
  const re = /^[^%\n]*?\\UseTblrLibrary\s*\{([^}]*)\}/gm;
  for (let m = re.exec(main); m; m = re.exec(main)) if (m[1]!.split(',').some((x) => x.trim() === name)) return true;
  return false;
}

/** Whether `main` (the paper's main file, as one character a byte) loads `pkg` in its preamble, roughly: a `\usepackage` or `\RequirePackage` naming it, not commented out. */
export function loads(main: string, pkg: string): boolean {
  const re = /^[^%\n]*?\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/gm;
  for (let m = re.exec(main); m; m = re.exec(main)) if (m[1]!.split(',').some((x) => x.trim() === pkg)) return true;
  return false;
}

/**
 * The main file with the packages the candidate asks for and the paper does not load put just
 * before its `\begin{document}`, on that line (no line added); with xcolor loaded already
 * without `table`, colortbl instead. Unchanged when there are none, or no `\begin{document}`.
 */
export function withPackages(main: string, packages: readonly string[]): string {
  if (packages.length === 0) return main;
  const at = /^[^%\n]*?(\\begin\s*\{document\})/m.exec(main);
  if (!at) return main;
  const k = at.index + at[0].length - at[1]!.length;
  let lines = '';
  // tabularray's libraries after the packages (after tabularray itself)
  for (const p of [...packages].sort((a, b) => Number(a.startsWith('tblr-')) - Number(b.startsWith('tblr-')))) {
    const line = TABLE_PACKAGES.get(p);
    if (!line) continue;
    if (p === 'xcolor' && loads(main, 'xcolor')) {
      if (!loads(main, 'colortbl') && !/\\usepackage\s*\[[^\]]*\btable\b[^\]]*\]\s*\{xcolor\}/.test(main)) lines += '\\usepackage{colortbl}';
      continue;
    }
    if (p.startsWith('tblr-') ? !loadsLibrary(main, p.slice(5)) : !loads(main, p)) lines += line;
  }
  return lines ? main.slice(0, k) + lines + main.slice(k) : main;
}
