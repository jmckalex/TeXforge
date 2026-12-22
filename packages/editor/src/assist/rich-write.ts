/**
 * Formatted text as LaTeX (docs/09 §7, "Formatted text as LaTeX"): the model rich-read.ts makes
 * of clipboard HTML, written as LaTeX.
 *
 * - **Runs:** italic `\emph`, bold `\textbf`, small capitals `\textsc`, superscript and subscript
 *   `\textsuperscript`/`\textsubscript`, monospaced `\texttt`; underlining is emphasis (`\emph`:
 *   `\underline` cannot break a line). Neighbouring runs of the same look are one command, a look
 *   shared by several runs is opened once around them (the longest first), blanks take the look
 *   their two neighbours share (so `\emph{word} next`, never `\emph{word }` or `\emph{}`), and
 *   nothing is opened for nothing.
 * - **Notes:** `\footnote{…}` at the reference, no blank before it.
 * - **Links:** `\href{url}{text}`, `\url{url}` when the text is the address.
 * - **Characters:** curly quotes ``` `` ``` `''` `` ` `` `'` (straight double quotes by their side,
 *   apostrophes `'`; `\,` between two quotation marks), en and em dashes `--` `---`, the ellipsis
 *   `\ldots{}`, a no-break space `~`, thin spaces `\,`; LaTeX's special characters escaped (`% $ &
 *   # _ { } ~ ^ \`, and `< > |`, which the old font encoding prints as other signs); invisible
 *   characters (zero-width spaces, soft hyphens, direction marks) left out, ligature characters
 *   (`ﬁ`) spelled out; every other character as it is.
 * - **Blocks:** paragraphs separated by blank lines; `itemize`, `enumerate` and `description`,
 *   nested, the `\item` placed as hard wrap places it (`itemIndent`); `quote`; `verbatim` for
 *   preformatted text; headings as `\section`… from the level the caller gives, else bold
 *   paragraphs; tables by Paste as Table's own writer, as a float (with a caption from Word's
 *   caption paragraph beside it) or the tabular alone.
 */

import type { Block, Inline, Item, RichDoc, Style } from './rich-read.ts';
import { isCell, type TableGrid } from './table-read.ts';
import { tableLatex } from './table-write.ts';

export interface RichWriteOptions {
  /** One indentation step. */
  unit: string;
  itemIndent: 'hanging' | 'nested';
  /** No paragraph may go where the text goes (a command's argument, a table's cell): everything on one line. */
  inline: boolean;
  /** The sectioning level of the paste's top heading (1 `\section` … 5 `\subparagraph`); null: headings are bold paragraphs. */
  headingLevel: number | null;
  /** A table: a float, the tabular alone, or its cells as text. */
  tables: 'table' | 'tabular' | 'text';
  tabWidth?: number;
  column?: number;
  /** Whether the document has this label already (a table's is new). */
  labelTaken?: (label: string) => boolean;
}

export interface RichCounts {
  footnotes: number;
  /** `\href` links, and `\url` ones. */
  links: number;
  urls: number;
  lists: number;
  tables: number;
  headings: number;
  quotes: number;
  math: number;
  /** Commands of the text's look opened (`\emph`, `\textbf` …). */
  styles: number;
}

export interface RichLatex {
  text: string;
  /** One paragraph of text: it goes in at the cursor, in the line. */
  inline: boolean;
  /** The first (last) block is a paragraph, which may run on from (into) the line's text. */
  startsWithText: boolean;
  endsWithText: boolean;
  packages: string[];
  counts: RichCounts;
}

// ---------------------------------------------------------------- characters

const SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
  '`': '\\textasciigrave{}',
  '\u2212': '\\textminus{}',
  '\u2026': '\\ldots{}',
  '\u2013': '--',
  '\u2012': '--',
  '\u2014': '---',
  '\u2015': '---',
  '\u2010': '-',
  '\u2011': '-',
  '\u202f': '\\,',
  '\u2009': '\\,',
  '\u2002': '\\enspace{}',
  '\u2003': '\\quad{}',
  '\ufb00': 'ff',
  '\ufb01': 'fi',
  '\ufb02': 'fl',
  '\ufb03': 'ffi',
  '\ufb04': 'ffl',
  '\ufb05': 'st',
  '\ufb06': 'st',
};
/** Characters that do not show (or should not reach TeX): left out. */
const INVISIBLE = /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb]/;
/** Spaces of other widths: a space. */
const SPACES = /[\t\n\r\f\v \u1680\u2004-\u2008\u200a\u2028\u2029\u205f\u3000]/;
const OPENS_AFTER = /^$|[\s\u00a0([{<\u2013\u2014/\u2018\u201c-]$/;

interface CharState {
  /** The last character of the source text written (for a straight quote's side). */
  prev: string;
  /** The last thing written was a quotation mark (the next one gets `\,` before it). */
  quote: boolean;
  /** The last thing written was `\\` (a `[` or `*` after it would be its argument). */
  afterBreak: boolean;
}

const freshState = (): CharState => ({ prev: '', quote: false, afterBreak: false });

/** Text as LaTeX: special characters escaped, typography written as TeX writes it. */
export function texify(text: string, st: CharState = freshState()): string {
  let out = '';
  let space = false;
  for (const ch of text) {
    if (INVISIBLE.test(ch)) continue;
    if (SPACES.test(ch)) {
      space = true;
      continue;
    }
    if (space) {
      out += ch === '\u00a0' ? '' : ' ';
      if (ch !== '\u00a0') {
        st.prev = ' ';
        st.quote = false;
      }
      space = false;
    }
    if (ch === '\u00a0') {
      if (!out.endsWith('~')) out += '~';
      st.prev = ' ';
      st.quote = false;
      continue;
    }
    let q: string | null = null;
    if (ch === '\u201c') q = '``';
    else if (ch === '\u201d') q = "''";
    else if (ch === '\u2018') q = '`';
    else if (ch === '\u2019') q = "'";
    else if (ch === '"') q = OPENS_AFTER.test(st.prev) ? '``' : "''";
    else if (ch === "'") q = "'";
    if (q !== null) {
      let pre = '';
      if (st.afterBreak && out === '') pre = '{}';
      if (st.quote) pre = '\\,';
      else if (q.startsWith('`') && (st.prev === '?' || st.prev === '!')) pre = '{}';
      out += pre + q;
      st.prev = ch;
      st.quote = true;
      st.afterBreak = false;
      continue;
    }
    let w = SPECIAL[ch] ?? ch;
    if (st.afterBreak && out === '' && (ch === '[' || ch === '*')) w = '{}' + w;
    // a dash after a hyphen would join it (`-` `--` is `---`)
    if (w.startsWith('-') && (out.endsWith('-') || (out === '' && st.prev === '-'))) w = '{}' + w;
    out += w;
    st.prev = ch;
    st.quote = false;
    st.afterBreak = false;
  }
  if (space) {
    out += ' ';
    st.prev = ' ';
    st.quote = false;
  }
  return out;
}

/**
 * A URL as the first argument of `\href` or `\url`, safe in any argument: `%` and `#` escaped,
 * characters TeX would read otherwise (`\ { } ^ ~` and blanks) percent-encoded.
 */
export function latexUrl(url: string): string {
  let out = '';
  for (const ch of url) {
    if (ch === '%') out += '\\%';
    else if (ch === '#') out += '\\#';
    else if (ch === '\\' || ch === '{' || ch === '}' || ch === '^' || ch === '~' || ch === ' ' || ch === '"' || /[\u0000-\u001f\u007f]/.test(ch))
      out += '%' + ch.codePointAt(0)!.toString(16).toUpperCase().padStart(2, '0');
    else out += ch;
  }
  return out;
}

/** Plain text as LaTeX (Paste as LaTeX of text without formatting): each line escaped, its breaks kept. */
export function plainLatex(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => texify(l.replace(/\t/g, ' ')).replace(/ +$/, ''))
    .join('\n');
}

// ---------------------------------------------------------------- runs

type Key = 'em' | 'bf' | 'sc' | 'tt' | 'sup' | 'sub';
const KEYS: Key[] = ['bf', 'em', 'sc', 'tt', 'sup', 'sub'];
const OPEN: Record<Key, string> = { em: '\\emph{', bf: '\\textbf{', sc: '\\textsc{', tt: '\\texttt{', sup: '\\textsuperscript{', sub: '\\textsubscript{' };

interface Atom {
  /** Text to escape, or LaTeX as it is. */
  kind: 'text' | 'raw';
  s: string;
  keys: Set<string>;
  link: string | null;
  /** A blank, a line break or a note: takes the look its neighbours share. */
  neutral: boolean;
  /** A blank or a line break: dropped at the paragraph's ends. */
  trimmable: boolean;
  note?: boolean;
  /** A line break (`\\`). */
  br?: boolean;
}

interface WriteState {
  o: RichWriteOptions;
  counts: RichCounts;
  packages: Set<string>;
  labels: Set<string>;
  /** Heading levels of these blocks to their ranks. */
  ranks: Map<number, number>;
  /** Inside a list (a list here is not counted again). */
  inList?: boolean;
}

function keysOf(s: Style, link: string | null, noBold: boolean): Set<string> {
  const k = new Set<string>();
  if (s.bf && !noBold) k.add('bf');
  if (s.em || (s.ul && !link)) k.add('em');
  if (s.sc) k.add('sc');
  if (s.tt) k.add('tt');
  if (s.sup) k.add('sup');
  else if (s.sub) k.add('sub');
  return k;
}

/** Blanks between words (not the spaces of other widths, which are written as such: `\,`, `\enspace`, `\quad`). */
const BLANKS = /([ \t\n\r\f\v\u00a0\u1680\u2004-\u2008\u200a\u2028\u2029\u205f\u3000]+)/;
const BLANKS_ONLY = /^[ \t\n\r\f\v\u00a0\u1680\u2004-\u2008\u200a\u2028\u2029\u205f\u3000]+$/;

const sameKeys = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));

/** One paragraph's runs as LaTeX. `bold`: every run bold (a title); `noBold`: none (a heading). */
function runsLatex(inlines: Inline[], w: WriteState, opts: { bold?: boolean; noBold?: boolean } = {}): string {
  const atoms: Atom[] = [];
  for (const x of inlines) {
    if (x.kind === 'text') {
      const keys = keysOf(x.style, x.link, opts.noBold === true);
      if (opts.bold) keys.add('bf');
      for (const part of x.text.split(BLANKS)) {
        if (part === '') continue;
        if (BLANKS_ONLY.test(part)) {
          atoms.push({ kind: 'text', s: part.includes('\u00a0') ? '\u00a0' : ' ', keys, link: x.link, neutral: true, trimmable: true });
        } else atoms.push({ kind: 'text', s: part, keys, link: x.link, neutral: false, trimmable: false });
      }
    } else if (x.kind === 'break') atoms.push({ kind: 'raw', s: '\\\\\n', keys: new Set(), link: null, neutral: true, trimmable: true, br: true });
    else if (x.kind === 'note') {
      const body = noteLatex(x.blocks, w);
      if (body === '') continue;
      w.counts.footnotes++;
      // no blank before the mark
      while (atoms.length > 0 && atoms[atoms.length - 1]!.trimmable && !atoms[atoms.length - 1]!.br) atoms.pop();
      atoms.push({ kind: 'raw', s: `\\footnote{${body}}`, keys: new Set(), link: null, neutral: true, trimmable: false, note: true });
    } else {
      w.counts.math++;
      const keys = keysOf(x.style, null, opts.noBold === true);
      keys.delete('tt');
      atoms.push({ kind: 'raw', s: x.display ? `\\[ ${x.tex} \\]` : `$${x.tex}$`, keys, link: null, neutral: false, trimmable: false });
    }
  }
  // the ends: no blanks, no line breaks; blanks in a row are one (a no-break space wins)
  while (atoms.length > 0 && atoms[0]!.trimmable) atoms.shift();
  while (atoms.length > 0 && atoms[atoms.length - 1]!.trimmable) atoms.pop();
  for (let i = atoms.length - 1; i > 0; i--) {
    const a = atoms[i]!;
    const b = atoms[i - 1]!;
    if (a.trimmable && b.trimmable && !a.br && !b.br) {
      if (a.s === '\u00a0') b.s = '\u00a0';
      atoms.splice(i, 1);
    } else if (a.br && b.trimmable && !b.br) atoms.splice(i - 1, 1);
    else if (b.br && a.trimmable && !a.br) atoms.splice(i, 1);
  }
  // neutral atoms take what their neighbours share
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i]!;
    if (!a.neutral) continue;
    let p = i - 1;
    while (p >= 0 && atoms[p]!.neutral) p--;
    let n = i + 1;
    while (n < atoms.length && atoms[n]!.neutral) n++;
    const pa = atoms[p];
    const na = atoms[n];
    a.keys = pa && na ? new Set([...pa.keys].filter((k) => na.keys.has(k))) : new Set();
    a.link = pa && na && pa.link === na.link ? pa.link : null;
    // a line break inside a superscript or a link would be odd: it closes them
    if (a.br) {
      a.keys = new Set();
      a.link = null;
    }
  }
  // neighbouring text of one look is one atom
  const merged: Atom[] = [];
  for (const a of atoms) {
    const last = merged[merged.length - 1];
    if (last && last.kind === 'text' && a.kind === 'text' && last.link === a.link && sameKeys(last.keys, a.keys)) {
      last.s += a.s;
      last.neutral = last.neutral && a.neutral;
      continue;
    }
    merged.push({ ...a });
  }
  // a link whose text is its address: \url
  const list: Atom[] = [];
  for (let i = 0; i < merged.length; ) {
    const a = merged[i]!;
    if (!a.link) {
      list.push(a);
      i++;
      continue;
    }
    let j = i;
    while (j < merged.length && merged[j]!.link === a.link) j++;
    const group = merged.slice(i, j);
    const shown = group.map((g) => (g.kind === 'text' ? g.s.replace(/\u00a0/g, ' ') : '\u0000')).join('').trim();
    const url = a.link;
    const bare = url.replace(/^mailto:/i, '');
    const same = shown === url || shown === bare || shown.replace(/\/$/, '') === url.replace(/^https?:\/\//i, '').replace(/\/$/, '') || shown.replace(/\/$/, '') === url.replace(/\/$/, '');
    if (same && !shown.includes('\u0000')) {
      w.counts.urls++;
      const keys = new Set([...group[0]!.keys].filter((k) => group.every((g) => g.keys.has(k)) && k !== 'tt'));
      const s = /^mailto:/i.test(url) ? `\\href{${latexUrl(url)}}{${texify(shown)}}` : `\\url{${latexUrl(url)}}`;
      list.push({ kind: 'raw', s, keys, link: null, neutral: false, trimmable: false });
    } else {
      w.counts.links++;
      list.push(...group);
    }
    i = j;
  }
  return emitRuns(list, w.counts);
}

/** The atoms written with their commands: each look opened once over the atoms that share it, the longest-lasting first. */
function emitRuns(atoms: Atom[], counts: RichCounts): string {
  const keyOf = (a: Atom): string[] => [...(a.link ? [`link:${a.link}`] : []), ...a.keys];
  const stack: string[] = [];
  let out = '';
  const st = freshState();
  const runLength = (from: number, key: string): number => {
    let n = 0;
    for (let k = from; k < atoms.length; k++) {
      if (!keyOf(atoms[k]!).includes(key)) break;
      n += atoms[k]!.s.length;
    }
    return n;
  };
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i]!;
    const want = new Set(keyOf(a));
    const bad = stack.findIndex((k) => !want.has(k));
    if (bad >= 0) {
      out += '}'.repeat(stack.length - bad);
      stack.length = bad;
      st.quote = false;
    }
    const missing = [...want].filter((k) => !stack.includes(k));
    const rank = (k: string): number => (k.startsWith('link:') ? -1 : KEYS.indexOf(k as Key));
    missing.sort((x, y) => runLength(i, y) - runLength(i, x) || rank(x) - rank(y));
    for (const k of missing) {
      if (!k.startsWith('link:')) counts.styles++;
      out += k.startsWith('link:') ? `\\href{${latexUrl(k.slice(5))}}{` : OPEN[k as Key];
      stack.push(k);
      st.quote = false;
    }
    if (a.kind === 'text') out += texify(a.s, st);
    else {
      out += a.s;
      st.quote = false;
      st.prev = a.s.slice(-1);
      st.afterBreak = a.br === true;
    }
  }
  out += '}'.repeat(stack.length);
  return out;
}

// ---------------------------------------------------------------- blocks

const SECTIONS = ['', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];

/** A heading's own number (`1.`, `2.3`, `IV.`) taken off its text: LaTeX numbers its sections. */
function withoutNumber(inlines: Inline[]): Inline[] {
  const first = inlines.findIndex((x) => x.kind === 'text' && x.text.trim() !== '');
  const x = inlines[first];
  if (!x || x.kind !== 'text') return inlines;
  const m = /^\s*(?:\d+(?:\.\d+)*\.|\d+(?:\.\d+)+|[IVXLC]+\.)[\s\u00a0]+(?=\S)/.exec(x.text);
  if (!m) return inlines;
  const out = [...inlines];
  out[first] = { ...x, text: x.text.slice(m[0].length) };
  return out;
}

const indentLines = (s: string, ind: string): string => (ind === '' ? s : s.split('\n').map((l) => (l === '' ? l : ind + l)).join('\n'));

/** The state for blocks inside others (a note, an item, a quotation): their headings are bold paragraphs, a table is the tabular alone. */
const innerState = (w: WriteState): WriteState => ({ ...w, o: { ...w.o, headingLevel: null, tables: w.o.tables === 'table' ? 'tabular' : w.o.tables }, ranks: new Map() });

function noteLatex(blocks: Block[], w: WriteState): string {
  return w.o.inline ? inlineBlocks(blocks, w) : blocksLatex(blocks, innerState(w));
}

/** Blocks on one line (an argument, a cell): paragraphs, items and cells joined by a space, headings as text. */
function inlineBlocks(blocks: Block[], w: WriteState): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.kind === 'para') parts.push(runsLatex(b.inlines, w, b.title && blocks.length > 1 ? { bold: true } : {}));
    else if (b.kind === 'heading') parts.push(runsLatex(b.inlines, w, { noBold: true }));
    else if (b.kind === 'list') {
      for (const it of b.items) {
        if (it.label) parts.push(runsLatex(it.label, w, { bold: true }));
        parts.push(inlineBlocks(it.blocks, w));
      }
    } else if (b.kind === 'quote') parts.push(inlineBlocks(b.blocks, w));
    else if (b.kind === 'pre') parts.push(`\\texttt{${texify(b.text)}}`);
    else parts.push(gridText(b.grid));
  }
  return parts.filter((p) => p !== '').join(' ');
}

function gridText(g: TableGrid): string {
  return g.rows.map((r) => r.filter(isCell).map((s) => texify(s.cell.text)).filter((t) => t !== '').join(' ')).filter((t) => t !== '').join(' ');
}

/** Whether a paragraph is a table's caption: Word's caption style, or text that starts `Table 3:`. */
const captionLike = (b: Block | undefined): b is Extract<Block, { kind: 'para' }> =>
  b?.kind === 'para' && (b.caption === true || (b.inlines[0]?.kind === 'text' && /^\s*Table\s+\d+\s*[.:\u2013\u2014-]/i.test(b.inlines[0].text)));

function blocksLatex(blocks: Block[], w: WriteState): string {
  const out: string[] = [];
  /** The last paragraph written, when it may be the caption of a table after it: its block and its place in `out`. */
  let caption: { block: number; at: number } | null = null;
  const skip = new Set<number>();
  for (let i = 0; i < blocks.length; i++) {
    if (skip.has(i)) continue;
    const b = blocks[i]!;
    if (b.kind === 'table') {
      // its caption: the paragraph just before, or else just after
      let text: Inline[] | null = null;
      if (w.o.tables === 'table') {
        if (caption && caption.block === i - 1 && caption.at === out.length - 1) {
          text = (blocks[i - 1] as { inlines: Inline[] }).inlines;
          out.pop();
        } else if (captionLike(blocks[i + 1])) {
          text = (blocks[i + 1] as { inlines: Inline[] }).inlines;
          skip.add(i + 1);
        }
      }
      out.push(tableBlock(b.grid, text, w));
      caption = null;
      continue;
    }
    const s = blockLatex(b, w);
    if (s === '') continue;
    out.push(s);
    caption = captionLike(b) ? { block: i, at: out.length - 1 } : null;
  }
  return out.join('\n\n');
}

function tableBlock(grid: TableGrid, caption: Inline[] | null, w: WriteState): string {
  const o = w.o;
  if (o.tables === 'text') return gridText(grid);
  w.counts.tables++;
  const latex = tableLatex(grid, { unit: o.unit, rules: true, tabWidth: o.tabWidth ?? 8, column: o.column ?? 80 });
  for (const p of latex.packages) w.packages.add(p);
  const tabular = [`\\begin{tabular}{${latex.spec}}`, ...latex.body.map((l) => o.unit + l), '\\end{tabular}'];
  if (o.tables === 'tabular') return tabular.join('\n');
  let text = '';
  if (caption) {
    const c = [...caption];
    const first = c[0];
    if (first?.kind === 'text') c[0] = { ...first, text: first.text.replace(/^\s*Table\s+\d+\s*[.:\u2013\u2014-]\s*/i, '') };
    text = runsLatex(c, w);
  }
  let n = 1;
  while (w.labels.has(`tab:${n}`) || o.labelTaken?.(`tab:${n}`)) n++;
  w.labels.add(`tab:${n}`);
  return ['\\begin{table}[htbp]', `${o.unit}\\centering`, ...tabular.map((l) => o.unit + l), `${o.unit}\\caption{${text}}`, `${o.unit}\\label{tab:${n}}`, '\\end{table}'].join('\n');
}

function blockLatex(b: Block, w: WriteState): string {
  const o = w.o;
  switch (b.kind) {
    case 'para':
      return runsLatex(b.inlines, w, b.title ? { bold: true } : {});
    case 'heading': {
      const rank = w.ranks.get(b.level);
      const level = o.headingLevel === null || rank === undefined ? null : o.headingLevel + rank;
      // too deep for a sectioning command, or not at the top level: a bold paragraph, its number kept
      if (level === null || level > 5) return runsLatex(b.inlines, w, { bold: true });
      w.counts.headings++;
      const inlines = withoutNumber(b.inlines);
      const full = runsLatex(inlines, w, { noBold: true });
      // a note in a heading would go to the table of contents with it: the short title without it
      const short = inlines.some((x) => x.kind === 'note') ? `[${runsLatex(inlines.filter((x) => x.kind !== 'note'), { ...w, counts: { ...w.counts } }, { noBold: true })}]` : '';
      return `\\${SECTIONS[level]}${short}{${full}}`;
    }
    case 'list':
      return listLatex(b, w);
    case 'quote': {
      const inner = blocksLatex(b.blocks, innerState(w));
      if (inner === '') return '';
      w.counts.quotes++;
      return `\\begin{quote}\n${indentLines(inner, o.unit)}\n\\end{quote}`;
    }
    case 'pre':
      // verbatim, unless the text would end it
      if (/\\end\s*\{verbatim\}/.test(b.text)) return b.text.split('\n').map((l) => `\\texttt{${texify(l)}}`).join('\\\\\n');
      return `\\begin{verbatim}\n${b.text.replace(/\t/g, '    ')}\n\\end{verbatim}`;
    case 'table':
      return tableBlock(b.grid, null, w);
  }
}

function listLatex(b: Extract<Block, { kind: 'list' }>, w: WriteState): string {
  const o = w.o;
  const inner = { ...innerState(w), inList: true };
  const items = b.items.map((it) => itemLatex(it, inner, o.unit)).filter((s) => s !== '');
  if (items.length === 0) return '';
  if (!w.inList) w.counts.lists++;
  const env = b.description ? 'description' : b.ordered ? 'enumerate' : 'itemize';
  // hanging (AUCTeX's): `\item` at the list's level, what follows it a step in; nested: `\item` a step in, the rest two
  const itemIndent = o.itemIndent === 'nested' ? o.unit : '';
  return [`\\begin{${env}}`, ...items.map((s) => indentLines(s, itemIndent)), `\\end{${env}}`].join('\n');
}

/** An item: `\item` and its first paragraph, then its other blocks a step in. */
function itemLatex(it: Item, w: WriteState, step: string): string {
  let head = '\\item';
  if (it.label) {
    const label = runsLatex(it.label, w);
    head += label.includes(']') ? `[{${label}}]` : `[${label}]`;
  }
  let rest = it.blocks;
  const first = it.blocks[0];
  if (first?.kind === 'para') {
    let text = runsLatex(first.inlines, w, first.title ? { bold: true } : {});
    // a `[` straight after \item would be its label
    if (text.startsWith('[') && !it.label) text = '{}' + text;
    if (text !== '') head += ' ' + indentLines(text, step).slice(step.length);
    rest = it.blocks.slice(1);
  }
  let s = head;
  let prev: Block | undefined = first?.kind === 'para' ? first : undefined;
  for (const b of rest) {
    const text = blockLatex(b, w);
    if (text === '') continue;
    // a paragraph after a paragraph is another paragraph of the item; anything else follows on the next line
    s += (prev?.kind === 'para' && b.kind === 'para' ? '\n\n' : '\n') + indentLines(text, step);
    prev = b;
  }
  return s === '\\item' && it.blocks.length > 0 ? '' : s;
}

// ---------------------------------------------------------------- the whole

/** Each heading level of the top-level blocks to its rank (the highest 0): `<h2>` and `<h4>` are a section and its subsection. */
function headingRanks(blocks: Block[]): Map<number, number> {
  const levels = [...new Set(blocks.filter((b) => b.kind === 'heading').map((b) => (b as { level: number }).level))].sort((a, b) => a - b);
  return new Map(levels.map((l, k) => [l, k]));
}

/** The model as LaTeX, for a place the options describe. */
export function richLatex(doc: RichDoc, o: RichWriteOptions): RichLatex {
  const blocks = doc.blocks;
  const w: WriteState = {
    o,
    counts: { footnotes: 0, links: 0, urls: 0, lists: 0, tables: 0, headings: 0, quotes: 0, math: 0, styles: 0 },
    packages: new Set(),
    labels: new Set(),
    ranks: headingRanks(blocks),
  };
  const one = blocks.length === 1 && blocks[0]!.kind === 'para';
  const text = o.inline || one ? inlineBlocks(blocks, w) : blocksLatex(blocks, w);
  return {
    text,
    inline: o.inline || one,
    startsWithText: blocks[0]?.kind === 'para',
    endsWithText: blocks[blocks.length - 1]?.kind === 'para',
    packages: [...w.packages],
    counts: w.counts,
  };
}
