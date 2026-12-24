/**
 * The Insert menu's commands (docs/11 §5a): sectioning, text, mathematics, lists and
 * environments, figures and tables, code, references, files. Most are `run: 'insert'` (a template the
 * editor inserts); the ones that ask something first (a file, a size, a name) are window
 * commands in renderer/commands/handlers.ts.
 *
 * Keys: the conventions TeXstudio, TeXShop and Texifier share where they agree (they agree on
 * little: TeXstudio's ⌘B; TeXShop's ⌃⌘C close environment and ⌃⌘T tabular), and otherwise a
 * Mac's ⌃⌘ plane, which macOS, CodeMirror and the Emacs-style Ctrl keys leave free. Elsewhere
 * that plane is ⇧Alt (⌃⇧Alt for its Shift row).
 */

import type { KeySpec } from '../keys.ts';
import type { Command, InsertSpec, MenuPlace, ToolbarPlace } from './types.ts';

/** ⌃⌘ and the key on a Mac, Shift+Alt and the key elsewhere. */
const cc = (k: string): KeySpec => ({ mac: `Ctrl-Cmd-${k}`, other: `Shift-Alt-${k}` });
/** ⌃⇧⌘ and the key on a Mac, Ctrl+Shift+Alt and the key elsewhere. */
const ccs = (k: string): KeySpec => ({ mac: `Ctrl-Shift-Cmd-${k}`, other: `Ctrl-Shift-Alt-${k}` });

const at = (submenu: string, group?: string): MenuPlace => ({ menu: 'Insert', submenu, ...(group ? { group } : {}) });
const ins = (
  id: string,
  title: string,
  insert: InsertSpec,
  menu: MenuPlace,
  more: { key?: KeySpec; toolbar?: ToolbarPlace; detail?: string; showsWith?: string } = {},
): Command => ({ id: `insert.${id}`, title, run: 'insert', insert, menu, ...more });
const win = (id: string, title: string, menu: MenuPlace, more: Partial<Command> = {}): Command => ({ id: `insert.${id}`, title, run: 'window', menu, ...more });

const sectioning = at('Sectioning');
const sec = (name: string, key: string | undefined, order: number): Command[] => [
  ins(name, `\\${name}`, { template: `\\${name}{\${1}}`, line: true }, { ...sectioning, group: 'plain' }, {
    ...(key ? { key } : {}),
    toolbar: { group: 'sectioning', dropdown: true, order },
  }),
  ins(`${name}-star`, `\\${name}*`, { template: `\\${name}*{\${1}}`, line: true }, { ...sectioning, group: 'starred' }, {
    toolbar: { group: 'sectioning', dropdown: true, order: order + 50 },
    detail: 'Unnumbered, and left out of the table of contents',
  }),
];

const text = at('Text');
const math = at('Mathematics');
const lists = at('Lists and Environments');
const floats = at('Figures and Tables');
const code = at('Code');
const refs = at('References');
const files = at('Files');

const env = (name: string, body = '\t${1}', extra: Partial<InsertSpec> = {}): InsertSpec => ({
  template: `\\begin{${name}}\n${body}\n\\end{${name}}`,
  block: true,
  ...extra,
});

export const INSERT_COMMANDS: Command[] = [
  ...sec('part', undefined, 1),
  ...sec('chapter', 'Mod-Alt-0', 2),
  ...sec('section', 'Mod-Alt-1', 3),
  ...sec('subsection', 'Mod-Alt-2', 4),
  ...sec('subsubsection', 'Mod-Alt-3', 5),
  ...sec('paragraph', 'Mod-Alt-4', 6),

  ins('bold', 'Bold', { template: '\\textbf{${1}}' }, { ...text, group: 'style' }, { key: 'Mod-b', toolbar: { group: 'text', icon: 'bold', order: 1 } }),
  // ⌘I and ⌘E are taken on purpose from CodeMirror and macOS (taken.ts says why)
  ins('italic', 'Italic', { template: '\\textit{${1}}' }, { ...text, group: 'style' }, {
    // off the Mac Ctrl-I stays CodeMirror's (it is not free there)
    key: { mac: 'Mod-i', other: 'Mod-Shift-i' },
    toolbar: { group: 'text', icon: 'italic', order: 2 },
  }),
  ins('emph', 'Emphasis', { template: '\\emph{${1}}' }, { ...text, group: 'style' }, { key: 'Mod-e', toolbar: { group: 'text', icon: 'emph', order: 3 } }),
  ins('typewriter', 'Typewriter', { template: '\\texttt{${1}}' }, { ...text, group: 'style' }, { key: 'Mod-Shift-t', toolbar: { group: 'text', icon: 'typewriter', order: 4 } }),
  ins('small-caps', 'Small Capitals', { template: '\\textsc{${1}}' }, { ...text, group: 'style' }, { key: 'Mod-Shift-c', toolbar: { group: 'text', dropdown: true, order: 10 } }),
  ins('underline', 'Underline', { template: '\\underline{${1}}' }, { ...text, group: 'style' }, { toolbar: { group: 'text', dropdown: true, order: 11 } }),
  ins('quotes', 'Quotation Marks', { template: "``${1}''" }, { ...text, group: 'marks' }, { key: "Mod-Alt-'", toolbar: { group: 'text', dropdown: true, order: 20 } }),
  ins('footnote', 'Footnote', { template: '\\footnote{${1}}' }, { ...text, group: 'marks' }, { key: cc('n'), toolbar: { group: 'text', dropdown: true, order: 21 } }),
  ins('url', 'URL', { template: '\\url{${1}}', package: 'url' }, { ...text, group: 'links' }, { toolbar: { group: 'text', dropdown: true, order: 30 } }),
  ins('href', 'Link', { template: '\\href{${1:url}}{${2}}', wrap: 2, package: 'hyperref' }, { ...text, group: 'links' }, {
    key: 'Mod-k',
    toolbar: { group: 'text', dropdown: true, order: 31 },
    detail: '\\href{url}{text}',
  }),

  ins('inline-math', 'Inline Mathematics', { template: '\\(${1}\\)' }, { ...math, group: 'displays' }, {
    key: cc('m'),
    toolbar: { group: 'math', icon: 'inline-math', order: 1 },
    detail: '\\( … \\)',
  }),
  ins('display-math', 'Display Mathematics', { template: '\\[\n\t${1}\n\\]', block: true }, { ...math, group: 'displays' }, {
    key: ccs('m'),
    toolbar: { group: 'math', icon: 'display-math', order: 2 },
    detail: '\\[ … \\]',
  }),
  ins('equation', 'Equation', env('equation'), { ...math, group: 'displays' }, { key: ccs('e'), toolbar: { group: 'math', icon: 'equation', order: 3 } }),
  ins('align', 'Align', env('align', '\t${1} &= ${2}', { package: 'amsmath' }), { ...math, group: 'displays' }, {
    key: { mac: 'Ctrl-Cmd-a', other: 'Ctrl-Shift-Alt-a' },
    toolbar: { group: 'math', dropdown: true, order: 10 },
  }),
  ins('gather', 'Gather', env('gather', '\t${1}', { package: 'amsmath' }), { ...math, group: 'displays' }, { toolbar: { group: 'math', dropdown: true, order: 11 } }),
  ins('cases', 'Cases', env('cases', '\t${1} & ${2:\\text{if } x > 0} \\\\\n\t${3} & ${4:\\text{otherwise}}', { package: 'amsmath' }), { ...math, group: 'parts' }, {
    toolbar: { group: 'math', dropdown: true, order: 20 },
  }),
  ins('fraction', 'Fraction', { template: '\\frac{${1}}{${2}}' }, { ...math, group: 'parts' }, { key: cc('/'), toolbar: { group: 'math', dropdown: true, order: 21 } }),
  ins('root', 'Square Root', { template: '\\sqrt{${1}}' }, { ...math, group: 'parts' }, { key: cc('v'), toolbar: { group: 'math', dropdown: true, order: 22 } }),
  ins('subscript', 'Subscript', { template: '_{${1}}' }, { ...math, group: 'parts' }, { key: cc('-'), toolbar: { group: 'math', dropdown: true, order: 23 } }),
  ins('superscript', 'Superscript', { template: '^{${1}}' }, { ...math, group: 'parts' }, { key: cc('6'), toolbar: { group: 'math', dropdown: true, order: 24 } }),
  ins('sum', 'Sum', { template: '\\sum_{${1:i=1}}^{${2:n}} ${3}', wrap: 3 }, { ...math, group: 'parts' }, { toolbar: { group: 'math', dropdown: true, order: 25 } }),
  ins('integral', 'Integral', { template: '\\int_{${1:a}}^{${2:b}} ${3} \\,d${4:x}', wrap: 3 }, { ...math, group: 'parts' }, {
    toolbar: { group: 'math', dropdown: true, order: 26 },
  }),
  ins('matrix', 'Matrix', env('pmatrix', '\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}', { package: 'amsmath' }), { ...math, group: 'parts' }, {
    toolbar: { group: 'math', dropdown: true, order: 27 },
    detail: 'pmatrix, 2 × 2',
  }),
  {
    id: 'insert.symbols',
    title: 'Math Symbols…',
    run: 'main',
    menu: { ...math, group: 'palette' },
    key: cc('s'),
    toolbar: { group: 'math', icon: 'sigma', order: 90 },
    detail: 'The symbol palette: click a symbol to insert it',
  },

  ins('itemize', 'Itemize', env('itemize', '\\item ${1}', { items: true }), { ...lists, group: 'lists' }, { key: cc('u'), toolbar: { group: 'lists', icon: 'itemize', order: 1 } }),
  ins('enumerate', 'Enumerate', env('enumerate', '\\item ${1}', { items: true }), { ...lists, group: 'lists' }, {
    key: cc('o'),
    toolbar: { group: 'lists', icon: 'enumerate', order: 2 },
  }),
  ins('description', 'Description', env('description', '\\item[${1:term}] ${2}', { items: true }), { ...lists, group: 'lists' }, {
    toolbar: { group: 'lists', dropdown: true, order: 10 },
  }),
  ins('item', '\\item', { template: '\\item ${1}', line: true }, { ...lists, group: 'lists' }, { key: cc('i'), toolbar: { group: 'lists', dropdown: true, order: 11 } }),
  ins('quote', 'Quote', env('quote'), { ...lists, group: 'environments' }, { toolbar: { group: 'lists', dropdown: true, order: 20 } }),
  ins('center', 'Center', env('center'), { ...lists, group: 'environments' }, { toolbar: { group: 'lists', dropdown: true, order: 21 } }),
  ins('verbatim', 'Verbatim', env('verbatim', '${1}'), { ...lists, group: 'environments' }, { toolbar: { group: 'lists', dropdown: true, order: 22 } }),
  ins('abstract', 'Abstract', env('abstract'), { ...lists, group: 'environments' }, { toolbar: { group: 'lists', dropdown: true, order: 23 } }),
  ins('theorem', 'Theorem', env('theorem'), { ...lists, group: 'environments' }, {
    toolbar: { group: 'lists', dropdown: true, order: 24 },
    detail: 'Needs \\newtheorem{theorem}{Theorem} in the preamble',
  }),
  ins('proof', 'Proof', env('proof', '\t${1}', { package: 'amsthm' }), { ...lists, group: 'environments' }, { toolbar: { group: 'lists', dropdown: true, order: 25 } }),
  ins('minipage', 'Minipage', { template: '\\begin{minipage}{${1:0.5\\linewidth}}\n\t${2}\n\\end{minipage}', block: true, wrap: 2 }, { ...lists, group: 'environments' }, {
    toolbar: { group: 'lists', dropdown: true, order: 26 },
  }),
  win('environment', 'Environment…', { ...lists, group: 'any' }, {
    key: cc('b'),
    toolbar: { group: 'lists', dropdown: true, order: 40 },
    detail: 'Asks for the name, offering the environments this document uses',
  }),
  {
    id: 'insert.close-environment',
    title: 'Close Environment',
    run: 'editor',
    menu: { ...lists, group: 'any' },
    key: cc('c'),
    toolbar: { group: 'lists', dropdown: true, order: 41 },
    detail: 'Writes the \\end{…} for the innermost open \\begin',
  },

  win('figure', 'Figure…', { ...floats, group: 'figures' }, {
    key: cc('g'),
    toolbar: { group: 'floats', icon: 'figure', order: 1 },
    detail: 'A figure with \\includegraphics of a file you choose',
  }),
  win('graphics', 'Graphics…', { ...floats, group: 'figures' }, { toolbar: { group: 'floats', dropdown: true, order: 10 }, detail: '\\includegraphics of a file you choose' }),
  // the picture editor's new picture (docs/22 §2.4; renderer/picture-links.ts)
  win('picture', 'Picture…', { ...floats, group: 'figures' }, { detail: 'A new TikZ picture drawn in a picture window; Apply puts it at the cursor, in a figure if you like' }),
  // a new tikz-cd diagram from a template (docs/24 §5; renderer/diagram-gallery.ts)
  win('diagram', 'Commutative Diagram…', { ...floats, group: 'figures' }, { detail: 'A new tikz-cd diagram from a template, in a picture window; Apply puts it at the cursor and adds \\usepackage{tikz-cd} if the paper lacks it' }),
  // a new pgfplots axis from a gallery, or from data pasted from a spreadsheet (docs/26 §6)
  win('plot', 'Plot…', { ...floats, group: 'figures' }, { detail: 'A new pgfplots plot from a gallery or pasted spreadsheet data, edited in a picture window; Apply adds pgfplots to the preamble if it is missing' }),
  win('table', 'Table…', { ...floats, group: 'tables' }, {
    key: cc('t'),
    toolbar: { group: 'floats', icon: 'table', order: 2 },
    detail: 'A table float with a tabular of the size you pick',
  }),
  win('tabular', 'Tabular…', { ...floats, group: 'tables' }, { toolbar: { group: 'floats', dropdown: true, order: 11 }, detail: 'A tabular of the size you pick' }),

  // Program code (docs/17). The code is not indented: a listing keeps its spaces.
  ins('minted', 'Listing (minted)', { template: '\\begin{minted}{${1:python}}\n${2}\n\\end{minted}', block: true, wrap: 2, package: 'minted' }, { ...code, group: 'minted' }, {
    detail: 'Highlighted code; minted runs latexminted, which TeXforge answers itself under restricted shell escape',
  }),
  ins('mintinline', '\\mintinline', { template: '\\mintinline{${1:python}}{${2}}', wrap: 2, package: 'minted' }, { ...code, group: 'minted' }, { detail: 'Highlighted code in a line of text' }),
  win('inputminted', '\\inputminted…', { ...code, group: 'minted' }, { detail: 'A file of code you choose, highlighted' }),
  ins('lstlisting', 'Listing (listings)', { template: '\\begin{lstlisting}[language=${1:Python}]\n${2}\n\\end{lstlisting}', block: true, wrap: 2, package: 'listings' }, { ...code, group: 'listings' }, {
    detail: 'Code typeset by the listings package, which needs no shell escape',
  }),
  ins('lstinline', '\\lstinline', { template: '\\lstinline|${1}|', package: 'listings' }, { ...code, group: 'listings' }, { detail: 'Code in a line of text, with listings' }),
  win('lstinputlisting', '\\lstinputlisting…', { ...code, group: 'listings' }, { detail: 'A file of code you choose, with listings' }),

  ins('label', '\\label', { template: '\\label{${1}}' }, { ...refs, group: 'refs' }, { key: cc('l'), toolbar: { group: 'references', dropdown: true, order: 1 } }),
  ins('ref', '\\ref', { template: '\\ref{${1}}', complete: true }, { ...refs, group: 'refs' }, { key: cc('r'), toolbar: { group: 'references', dropdown: true, order: 2 } }),
  ins('eqref', '\\eqref', { template: '\\eqref{${1}}', complete: true, package: 'amsmath' }, { ...refs, group: 'refs' }, {
    toolbar: { group: 'references', dropdown: true, order: 3 },
  }),
  ins('cite', '\\cite', { template: '\\cite{${1}}', complete: true }, { ...refs, group: 'cites' }, { key: cc('k'), toolbar: { group: 'references', dropdown: true, order: 10 } }),
  ins('citep', '\\citep', { template: '\\citep{${1}}', complete: true }, { ...refs, group: 'cites' }, {
    toolbar: { group: 'references', dropdown: true, order: 11 },
    showsWith: 'natbib',
    detail: 'natbib: (Author, year)',
  }),
  ins('citet', '\\citet', { template: '\\citet{${1}}', complete: true }, { ...refs, group: 'cites' }, {
    toolbar: { group: 'references', dropdown: true, order: 12 },
    showsWith: 'natbib',
    detail: 'natbib: Author (year)',
  }),
  {
    id: 'insert.bibliography',
    title: 'Cite from Bibliography…',
    run: 'main',
    menu: { ...refs, group: 'panel' },
    key: ccs('b'),
    toolbar: { group: 'references', icon: 'bibliography', order: 90 },
    detail: 'The bibliography panel: search the .bib files the document names and cite entries at the cursor',
  },

  win('input', '\\input…', files, { toolbar: { group: 'references', dropdown: true, order: 20 }, detail: '\\input of a file you choose' }),
  win('include', '\\include…', files, { toolbar: { group: 'references', dropdown: true, order: 21 }, detail: '\\include of a file you choose' }),
];
