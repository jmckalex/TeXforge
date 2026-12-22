/**
 * Formatted text on the clipboard (docs/09 §7, "Formatted text as LaTeX"): the HTML that Word,
 * Google Docs, Pages and TextEdit (whose RTF the platform hands over as Cocoa's HTML), LibreOffice
 * and web browsers put on the clipboard, read into a small model of paragraphs, headings, lists,
 * quotations, tables and runs of text with their emphasis, links and notes. rich-write.ts writes
 * the model as LaTeX. No DOM: rich-html.ts parses the HTML into inert objects.
 *
 * What each source writes, and how it is read:
 *
 * - **Word** (`class=MsoNormal`, `mso-` styles): `<i>`, `<b>`, `<u>`, `<sup>`, `<sub>` and
 *   `font-variant:small-caps`; headings `<h1>`…; lists as `<ul>`/`<ol>` (Word on a Mac now) or as
 *   paragraphs with `mso-list:l0 level1 lfo1` and their marker in a `<![if !supportLists]>` region
 *   (Word on Windows), told bullets from numbers by the `@list l0:level1` rule of the `<style>`;
 *   `class=MsoQuote` paragraphs; footnotes and endnotes as `<a style='mso-footnote-id:ftn1'
 *   href="#_ftn1">` with the notes in `mso-element:footnote-list` and `endnote-list` blocks;
 *   comments (`mso-element:comment-list`, `MsoCommentReference`) and tracked changes
 *   (`msoIns`/`msoDel` around `<ins>`/`<del>`): comments dropped, insertions kept, deletions
 *   dropped, and counted; equations (`<!--[if gte msEquation 12]>` OMML, a picture for browsers)
 *   and pictures dropped and counted; `mso-spacerun` and `mso-tab-count` spaces are spaces.
 * - **Google Docs** (`<b style="font-weight:normal" id="docs-internal-guid-…">`, which is not
 *   bold): every run a `<span>` with its own `font-weight:700`, `font-style:italic`,
 *   `text-decoration:underline`, `vertical-align:super`; `<h1>`…; lists with `aria-level`, nested
 *   lists directly inside their list; links (Google's `google.com/url?q=` redirect undone); notes
 *   as `<a href="#ftnt1" id="ftnt_ref1">` with their text after an `<hr>`.
 * - **Pages, TextEdit** (Cocoa HTML Writer): `<i>`, `<b>`, class rules (`span.s1 {text-decoration:
 *   underline}`), `Apple-converted-space` and `Apple-tab-span`, nested lists directly inside their
 *   list, markers written into the item when the RTF came from Word.
 * - **Web pages** (a browser's copy, styles inline): the HTML elements and their CSS; MathML with
 *   a TeX annotation (KaTeX, Wikipedia) becomes mathematics; notes of the common forms (an
 *   internal link in a superscript to a target that follows, LibreOffice's `sdfootnote`,
 *   Wikipedia's `cite_note`) become notes when their target was copied too.
 */

import { findAll, parseHtml, textOf, within, type HElement, type HNode } from './rich-html.ts';
import { columnsOf, htmlGrid, type TableGrid } from './table-read.ts';

export interface Style {
  em: boolean;
  bf: boolean;
  sc: boolean;
  sup: boolean;
  sub: boolean;
  tt: boolean;
  /** Underlined (written as emphasis, rich-write.ts). */
  ul: boolean;
}

export const PLAIN: Style = Object.freeze({ em: false, bf: false, sc: false, sup: false, sub: false, tt: false, ul: false });

export type Inline =
  | { kind: 'text'; text: string; style: Style; link: string | null }
  | { kind: 'break' }
  | { kind: 'note'; blocks: Block[] }
  | { kind: 'math'; tex: string; display: boolean; style: Style };

export interface Item {
  /** A description list's term. */
  label: Inline[] | null;
  blocks: Block[];
}

export type Block =
  | { kind: 'para'; inlines: Inline[]; title?: boolean; caption?: boolean }
  | { kind: 'heading'; level: number; inlines: Inline[] }
  | { kind: 'list'; ordered: boolean; description: boolean; items: Item[] }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'pre'; text: string }
  | { kind: 'table'; grid: TableGrid; html: string };

export type RichSource = 'word' | 'google-docs' | 'apple' | 'libreoffice' | 'web';

export interface Dropped {
  images: number;
  equations: number;
  comments: number;
  /** Tracked changes: deleted runs (left out) and inserted runs (kept as text). */
  deletions: number;
  insertions: number;
}

export interface RichDoc {
  blocks: Block[];
  source: RichSource;
  dropped: Dropped;
  /** Every character of text is in a monospaced font or preformatted: program code, not prose. */
  code: boolean;
  /** The text the HTML shows (paragraphs by blank lines), for Paste as Text when the clipboard has no plain text. */
  plain: string;
}

// ---------------------------------------------------------------- CSS

interface Look {
  em?: boolean;
  bf?: boolean;
  sc?: boolean;
  sup?: boolean;
  sub?: boolean;
  tt?: boolean;
  ul?: boolean;
  hidden?: boolean;
}

/** A CSS declaration list as a map of lower-case properties to lower-case values (the last one wins). */
export function declarations(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of css.split(';')) {
    const k = part.indexOf(':');
    if (k < 0) continue;
    out.set(part.slice(0, k).trim().toLowerCase(), part.slice(k + 1).trim().toLowerCase().replace(/\s*!important$/, ''));
  }
  return out;
}

const MONO = /\b(monospace|courier|menlo|monaco|consolas|sf ?mono|source ?code|fira ?(code|mono)|dejavu ?sans ?mono|lucida ?(console|sans ?typewriter)|andale ?mono|roboto ?mono|jetbrains ?mono|liberation ?mono|ubuntu ?mono|inconsolata|cascadia|hack|iosevka|ibm ?plex ?mono|noto ?(sans )?mono|pt ?mono)\b/;

/** What declarations say of the run's look. */
function lookOf(d: Map<string, string>): Look {
  const look: Look = {};
  const weight = d.get('font-weight');
  if (weight !== undefined) look.bf = /^(bold|bolder|[6-9]00)\b/.test(weight);
  const style = d.get('font-style');
  if (style !== undefined) look.em = /^(italic|oblique)\b/.test(style);
  const variant = d.get('font-variant-caps') ?? d.get('font-variant');
  if (variant !== undefined) look.sc = /\b(all-)?small-caps\b/.test(variant);
  const va = d.get('vertical-align');
  if (va !== undefined) {
    look.sup = /^(super|text-top)\b/.test(va);
    look.sub = /^sub\b/.test(va);
  }
  const deco = d.get('text-decoration-line') ?? d.get('text-decoration');
  if (deco !== undefined) look.ul = /\bunderline\b/.test(deco);
  const family = d.get('font-family');
  if (family !== undefined) look.tt = MONO.test(family);
  const font = d.get('font');
  if (font !== undefined) {
    if (look.bf === undefined && /(^|\s)(bold|bolder|[6-9]00)(\s|$)/.test(font)) look.bf = true;
    if (look.em === undefined && /(^|\s)(italic|oblique)(\s|$)/.test(font)) look.em = true;
    if (look.sc === undefined && /(^|\s)small-caps(\s|$)/.test(font)) look.sc = true;
    if (look.tt === undefined) look.tt = MONO.test(font);
  }
  if (d.get('display') === 'none' || d.get('visibility') === 'hidden' || d.get('mso-hide') === 'all') look.hidden = true;
  return look;
}

interface Sheet {
  /** `tag.class` and `.class` to what the rules say. */
  classes: Map<string, Look>;
  /** Word's list levels: `l0:1` to whether its numbers are numbers (not bullets). */
  levels: Map<string, boolean>;
}

/** The rules of a `<style>`: class rules (by `tag.class` and `.class`) and Word's `@list` levels. */
function readSheet(css: string, into: Sheet): void {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/<!--|-->/g, ' ');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const selectors = m[1]!.trim();
    const d = declarations(m[2]!);
    const list = /^@list\s+(l\d+):level(\d+)$/i.exec(selectors);
    if (list) {
      const format = d.get('mso-level-number-format');
      into.levels.set(`${list[1]!.toLowerCase()}:${list[2]}`, format !== 'bullet' && format !== 'none' && format !== 'image');
      continue;
    }
    if (selectors.startsWith('@')) continue;
    const look = lookOf(d);
    if (Object.keys(look).length === 0) continue;
    for (const sel of selectors.split(',')) {
      const last = sel.trim().split(/\s+|>/).pop() ?? '';
      const cm = /^([a-z0-9]*)\.([A-Za-z0-9_-]+)$/i.exec(last);
      if (!cm) continue;
      const key = cm[1] ? `${cm[1].toLowerCase()}.${cm[2]}` : `.${cm[2]}`;
      into.classes.set(key, { ...into.classes.get(key), ...look });
    }
  }
}

// ---------------------------------------------------------------- the flow of blocks

interface ListMark {
  id: string;
  level: number;
  ordered: boolean;
}

/** Where the notes' texts were (a heading straight before them, "Notes", goes with them). */
const NOTES_HERE = { kind: 'notes-here' } as const;

type FlowBlock = Block | { kind: 'para'; inlines: Inline[]; list: ListMark } | typeof NOTES_HERE;

/** Blocks being made: the paragraph being gathered, and what its `<p>` said of it. */
class Flow {
  readonly out: FlowBlock[] = [];
  para: Inline[] = [];
  title = false;
  caption = false;
  list: ListMark | null = null;
  /** A Word list paragraph's marker, from its `<![if !supportLists]>` region. */
  marker = '';

  push(x: Inline): void {
    this.para.push(x);
  }

  /** The paragraph gathered so far, as a block (or blocks: two line breaks in a row part paragraphs). */
  flush(): void {
    const parts: Inline[][] = [[]];
    let breaks = 0;
    for (const x of this.para) {
      if (x.kind === 'break') {
        breaks++;
        parts[parts.length - 1]!.push(x);
        continue;
      }
      if (x.kind === 'text' && x.text.replace(/[ \t\n\r\f]/g, '') === '') {
        parts[parts.length - 1]!.push(x);
        continue;
      }
      if (breaks >= 2) {
        // the breaks (and blanks among them) end the paragraph before
        const cur = parts[parts.length - 1]!;
        while (cur.length > 0 && (cur[cur.length - 1]!.kind === 'break' || isBlank(cur[cur.length - 1]!))) cur.pop();
        parts.push([]);
      }
      breaks = 0;
      parts[parts.length - 1]!.push(x);
    }
    for (const p of parts) {
      const inlines = trimInlines(p);
      if (inlines.length === 0) continue;
      if (this.list) this.out.push({ kind: 'para', inlines, list: this.list });
      else this.out.push({ kind: 'para', inlines, ...(this.title ? { title: true } : {}), ...(this.caption ? { caption: true } : {}) });
    }
    this.para = [];
  }

  /** What was made, with Word's list paragraphs made lists and neighbouring quotations one. */
  done(): Block[] {
    this.flush();
    return finishBlocks(this.out);
  }
}

const isBlank = (x: Inline): boolean => x.kind === 'text' && x.text.replace(/[\s\u00a0]/g, '') === '';

/** A paragraph's runs without the blanks and line breaks at its ends; empty when nothing shows. */
function trimInlines(list: Inline[]): Inline[] {
  let a = 0;
  let b = list.length;
  while (a < b && (list[a]!.kind === 'break' || isBlank(list[a]!))) a++;
  while (b > a && (list[b - 1]!.kind === 'break' || isBlank(list[b - 1]!))) b--;
  return list.slice(a, b);
}

/** Word's list paragraphs as nested lists; quotations next to each other as one. */
function finishBlocks(blocks: FlowBlock[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i]!;
    if (b.kind === 'notes-here') {
      if (out.length > 0 && out[out.length - 1]!.kind === 'heading') out.pop();
      i++;
      continue;
    }
    if (b.kind === 'para' && 'list' in b) {
      // a run of list paragraphs of one list: nested by level
      const run: Array<{ inlines: Inline[]; list: ListMark }> = [];
      while (i < blocks.length) {
        const x = blocks[i]!;
        if (x.kind !== 'para' || !('list' in x) || (run.length > 0 && x.list.id !== run[0]!.list.id && x.list.level <= run[0]!.list.level)) break;
        run.push(x as { inlines: Inline[]; list: ListMark });
        i++;
      }
      out.push(nestList(run));
      continue;
    }
    if (b.kind === 'quote' && out.length > 0 && out[out.length - 1]!.kind === 'quote') {
      (out[out.length - 1] as { blocks: Block[] }).blocks.push(...b.blocks);
      i++;
      continue;
    }
    out.push(b as Block);
    i++;
  }
  return out;
}

function nestList(run: Array<{ inlines: Inline[]; list: ListMark }>): Block {
  const base = Math.min(...run.map((r) => r.list.level));
  const make = (ordered: boolean): Extract<Block, { kind: 'list' }> => ({ kind: 'list', ordered, description: false, items: [] });
  const root = make(run[0]!.list.ordered);
  const stack: Array<{ list: Extract<Block, { kind: 'list' }>; level: number }> = [{ list: root, level: base }];
  for (const r of run) {
    const level = Math.max(base, r.list.level);
    while (stack.length > 1 && stack[stack.length - 1]!.level > level) stack.pop();
    let top = stack[stack.length - 1]!;
    if (level > top.level) {
      // a deeper level: a list inside the last item (an empty item when there is none)
      const parent = top.list.items[top.list.items.length - 1] ?? (top.list.items.push({ label: null, blocks: [] }), top.list.items[top.list.items.length - 1]!);
      const inner = make(r.list.ordered);
      parent.blocks.push(inner);
      top = { list: inner, level };
      stack.push(top);
    }
    top.list.items.push({ label: null, blocks: [{ kind: 'para', inlines: r.inlines }] });
  }
  return root;
}

// ---------------------------------------------------------------- reading

interface Ctx {
  style: Style;
  link: string | null;
  /** Inside a note's text: references there are not notes again. */
  inNote: boolean;
  /** Inside Word's `mso-spacerun` or Cocoa's `Apple-converted-space`: no-break spaces are spaces. */
  plainSpace: boolean;
}

const BLOCKS = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'aside', 'nav', 'main', 'figure', 'figcaption', 'address', 'center', 'body', 'html', 'form', 'fieldset',
  'details', 'summary', 'dialog', 'hgroup', 'caption', 'legend', 'tr', 'td', 'th', 'tbody', 'thead', 'tfoot', 'dd', 'dt',
]);
const HEADING = /^h([1-6])$/;
const DROP = new Set(['script', 'style', 'template', 'noscript', 'title', 'head', 'meta', 'link', 'xml', 'input', 'button', 'select', 'option', 'textarea', 'rt', 'rp', 'colgroup', 'col', 'area', 'map', 'base']);
const MEDIA = new Set(['img', 'svg', 'canvas', 'picture', 'video', 'audio', 'object', 'embed', 'iframe', 'image']);
/** The conditions of Word's downlevel-revealed regions that hold only what Word draws itself. */
const WORD_REGIONS = /^(supportlists|supportfootnotes|supportendnotes|supportannotations|vml|msequation|supportemptyparas|supportlinebreaknewline|supportmisalignedcolumns|supportmisalignedrows|supportnestedanchors|supportfields)$/i;
const MARK = /^\s*[[(]?\s*(\d{1,4}|[ivxlcdm]{1,6}|[a-z]|[*†‡§¶#]{1,3})\s*[\])]?\s*$/i;
const NOTE_FRAGMENT = /^(_?ftn\d|_?edn\d|ftnt\d|ftnt_ref|fn\d|fn[:-]|footnote|endnote|sdfootnote|sdendnote|note-?\d|cite_note|easy-footnote)/i;
const NOTE_CLASS = /footnote|endnote|noteref|fnref|ftnref|sdfootnoteanc|sdendnoteanc/i;
const NOTEY = /(foot|end)note|^_?ftn|^_?edn|^fn\d|sdfootnote|sdendnote|ftnt/i;
/** TeX from an annotation that may not be pasted: input and output, definitions, catcodes, engine primitives. */
const UNSAFE_TEX = new RegExp(
  String.raw`\\(?:input|include|InputIfFileExists|openin|openout|read|readline|write|immediate|special|csname|catcode|[egx]?def|let|futurelet|(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|usepackage|RequirePackage|documentclass|directlua|latelua|lua[A-Za-z]*|pdf[A-Za-z]*|shipout|output|every[A-Za-z]+|after(?:assignment|group)|uppercase|lowercase|scantokens|expandafter|noexpand|jobname|endinput|batchmode|errorstopmode|scrollmode|nonstopmode|typeout|message|errmessage|ExplSyntax[A-Za-z]*|makeat[A-Za-z]+|loop|lccode|uccode|sfcode|mathcode|delcode|setbox|chardef|mathchardef|newread|newwrite|closein|closeout|href|url|hyperref|includegraphics|verb|tikz[A-Za-z]*)(?![A-Za-z])` +
    // \end alone ends the run (\end{aligned} is an environment's end); `%` would comment the rest of the line out, `#` is a parameter, `$` ends the mathematics
    String.raw`|\\end(?![A-Za-z])(?!\s*\{)|\\begin\s*\{\s*(?:filecontents|tikzpicture)|@|\^\^|(?:^|[^\\])(?:\\\\)*[%#$]`,
);

function fragmentOf(href: string): string | null {
  const k = href.indexOf('#');
  if (k < 0 || k === href.length - 1) return null;
  try {
    return decodeURIComponent(href.slice(k + 1));
  } catch {
    return href.slice(k + 1);
  }
}

/** The URL a link goes to, when LaTeX can link there: http(s), ftp, mailto; Google's redirect undone. */
export function linkTarget(href: string): string | null {
  let h = href.trim().replace(/[\s\u00a0]+/g, '');
  const google = /^https?:\/\/(?:www\.)?google\.[a-z.]+\/url\?(.*)$/i.exec(h);
  if (google) {
    const q = /(?:^|&)(?:q|url)=([^&]*)/.exec(google[1]!.replace(/&amp;/g, '&'));
    if (q) {
      try {
        h = decodeURIComponent(q[1]!);
      } catch {
        h = q[1]!;
      }
    }
  }
  return /^(https?|ftp):\/\/[^\s]+$/i.test(h) || /^mailto:[^\s]+$/i.test(h) ? h : null;
}

function sourceOf(html: string): RichSource {
  if (/docs-internal-guid-/.test(html)) return 'google-docs';
  if (/content="?Microsoft Word|urn:schemas-microsoft-com:office:word|class=["']?Mso/i.test(html)) return 'word';
  if (/Cocoa HTML Writer/i.test(html)) return 'apple';
  if (/content="?LibreOffice|sdfootnote|sdendnote/i.test(html)) return 'libreoffice';
  return 'web';
}

/** The part of clipboard HTML to read: Windows' header gone, and between the fragment markers when there are (the `<style>` before them kept). */
function fragmentHtml(html: string): string {
  let src = /^\s*Version:\d/.test(html) ? html.slice(Math.max(0, html.indexOf('<'))) : html;
  const start = src.search(/<!--\s*StartFragment\s*-->/i);
  const end = src.search(/<!--\s*EndFragment\s*-->/i);
  if (start >= 0 && end > start) {
    const styles = (src.slice(0, start).match(/<style\b[\s\S]*?<\/style\s*>/gi) ?? []).join('\n');
    src = styles + src.slice(src.indexOf('>', start) + 1, end);
  }
  return src;
}

class Reader {
  readonly sheet: Sheet = { classes: new Map(), levels: new Map() };
  readonly dropped: Dropped = { images: 0, equations: 0, comments: 0, deletions: 0, insertions: 0 };
  /** Note references (`<a>`) and the elements holding their text. */
  readonly notes = new Map<HElement, { body: HElement; target: HElement }>();
  /** Note texts: not part of the flow. */
  readonly bodies = new Set<HElement>();
  /** Elements left out of a note's text (its mark, its link back). */
  readonly skip = new Set<HElement>();
  readonly used = new Set<HElement>();
  /** Note texts passed over in lists (a list of notes is where the notes were). */
  noteTexts = 0;
  /** Lists made of items outside any list, which the next such item joins. */
  readonly orphans = new Set<Block>();
  styles = '';
  textChars = 0;
  monoChars = 0;
  commentAnchors = 0;

  readonly src: string;
  readonly root: HElement;

  constructor(src: string, root: HElement) {
    this.src = src;
    this.root = root;
    for (const st of findAll(root, (e) => e.name === 'style')) {
      const css = st.children.map((c) => (c.kind === 'text' ? c.text : '')).join('');
      readSheet(css, this.sheet);
      this.styles += `<style>${css}</style>`;
    }
    this.findNotes();
  }

  // ------------------------------------------------ notes

  findNotes(): void {
    const ids = new Map<string, HElement>();
    for (const el of findAll(this.root, (e) => e.attrs.has('id') || (e.name === 'a' && e.attrs.has('name')))) {
      for (const key of [el.attrs.get('id'), el.name === 'a' ? el.attrs.get('name') : undefined]) if (key && !ids.has(key)) ids.set(key, el);
    }
    const found: Array<{ a: HElement; target: HElement }> = [];
    for (const a of findAll(this.root, (e) => e.name === 'a' && e.attrs.has('href'))) {
      const frag = fragmentOf(a.attrs.get('href')!);
      if (!frag) continue;
      const target = ids.get(frag);
      if (!target || target === a || within(target, a) || within(a, target) || target.from <= a.from) continue;
      if (!this.looksLikeReference(a, frag)) continue;
      found.push({ a, target });
    }
    const refs = new Set(found.map((f) => f.a));
    const targets = new Set(found.map((f) => f.target));
    const candidates: Array<{ a: HElement; target: HElement; body: HElement }> = [];
    for (const { a, target } of found) {
      const body = this.noteBody(target, refs, targets);
      if (body && !within(a, body)) candidates.push({ a, target, body });
    }
    for (const { a, target, body } of candidates) {
      // a reference inside another note's text is not a note (notes do not nest): its text stays where it is
      if (candidates.some((c) => c.a !== a && within(a, c.body))) continue;
      this.notes.set(a, { body, target });
      this.bodies.add(body);
      if (target.name === 'a') this.skip.add(target);
      // links back to the reference, and Wikipedia's caret
      const back = new Set([a.attrs.get('id'), a.attrs.get('name'), ...findAll(a, (e) => e.attrs.has('id')).map((e) => e.attrs.get('id'))].filter((x): x is string => !!x));
      for (const l of findAll(body, (e) => e.name === 'a' && e.attrs.has('href'))) {
        const f = fragmentOf(l.attrs.get('href')!);
        if (f && back.has(f)) this.skip.add(l);
      }
      for (const s of findAll(body, (e) => /\bmw-cite-backlink\b/.test(e.attrs.get('class') ?? ''))) this.skip.add(s);
    }
  }

  looksLikeReference(a: HElement, frag: string): boolean {
    const style = a.attrs.get('style') ?? '';
    if (/mso-(foot|end)note-id/i.test(style)) return true;
    const text = textOf(a);
    const markLike = MARK.test(text);
    const classes = [a, ...findAll(a, () => true)].map((e) => e.attrs.get('class') ?? '').join(' ') + ' ' + (a.parent?.attrs.get('class') ?? '');
    if (NOTE_CLASS.test(classes) && !/back/i.test(classes) && (markLike || text.trim() === '')) return true;
    if (NOTE_FRAGMENT.test(frag) && markLike) return true;
    if (!markLike) return false;
    // a mark in a superscript
    for (let e: HElement | null = a; e && e.name !== '#root'; e = e.parent) {
      if (e.name === 'sup' || /vertical-align\s*:\s*super/i.test(e.attrs.get('style') ?? '')) return true;
      if (e !== a && textOf(e).trim() !== text.trim()) break;
    }
    return findAll(a, (e) => e.name === 'sup' || /vertical-align\s*:\s*super/i.test(e.attrs.get('style') ?? '')).length > 0;
  }

  /** The element holding a note's text, from its target: the target's block, then the containers holding nothing else. */
  noteBody(target: HElement, refs: Set<HElement>, targets: Set<HElement>): HElement | null {
    const isBlock = (e: HElement): boolean => BLOCKS.has(e.name) || e.name === 'li' || e.name === 'blockquote' || HEADING.test(e.name);
    let body: HElement | null = isBlock(target) ? target : null;
    for (let e = target.parent; !body && e && e.name !== '#root'; e = e.parent) if (isBlock(e)) body = e;
    if (!body) body = target.parent && target.parent.name !== '#root' ? target.parent : target;
    for (let p = body.parent; p && p.name !== '#root' && p.name !== 'body' && p.name !== 'html'; p = p.parent) {
      // an item is a note of a list of notes (the list holds the others, or will when more are copied)
      if (body.name === 'li') break;
      if ([...refs].some((r) => within(r, p!)) || [...targets].some((t) => t !== target && within(t, p!))) break;
      const notey = /mso-element\s*:\s*(foot|end)note\s*(;|$)/i.test(p.attrs.get('style') ?? '') || NOTEY.test(p.attrs.get('id') ?? '') || NOTEY.test(p.attrs.get('class') ?? '');
      if (!notey && !this.onlyAround(p, body)) break;
      body = p;
    }
    return body;
  }

  /** Whether `p` holds nothing that shows besides `inner` (blanks, rules, line breaks, comments). */
  onlyAround(p: HElement, inner: HElement): boolean {
    for (const c of p.children) {
      if (c === inner || c.kind === 'comment') continue;
      if (c.kind === 'text') {
        if (c.text.replace(/[\s\u00a0]/g, '') !== '') return false;
        continue;
      }
      if (c.name === 'br' || c.name === 'hr') continue;
      if (textOf(c).replace(/[\s\u00a0]/g, '') !== '') return false;
    }
    return true;
  }

  noteBlocks(a: HElement): Block[] {
    const n = this.notes.get(a)!;
    const flow = new Flow();
    const ctx: Ctx = { style: PLAIN, link: null, inNote: true, plainSpace: false };
    this.children(n.body, ctx, flow);
    const blocks = flow.done();
    // a mark written as text at the start (`1. The note`), the same as the reference's
    const mark = textOf(a).replace(/[[\]()\s]/g, '');
    const first = blocks[0];
    if (mark && first?.kind === 'para') {
      const t = first.inlines[0];
      if (t?.kind === 'text') {
        const re = new RegExp(`^\\s*[\\[(]?${mark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\])]?[.:]?(?=\\s|$)`);
        if (re.test(t.text)) first.inlines[0] = { ...t, text: t.text.replace(re, '') };
        first.inlines = trimInlines(first.inlines);
      }
    }
    return blocks.filter((b) => b.kind !== 'para' || b.inlines.length > 0);
  }

  // ------------------------------------------------ the walk

  /**
   * What an element's class rules and style say of its look. A block's class rules give only
   * whether it is hidden: the rest is its paragraph style's (Word's Quote and Caption are italic,
   * its Title large), not emphasis; the runs carry their own.
   */
  lookFor(el: HElement): Look {
    const look: Look = {};
    const block = BLOCKS.has(el.name) || el.name === 'li' || HEADING.test(el.name) || el.name === 'blockquote';
    for (const cls of (el.attrs.get('class') ?? '').split(/\s+/)) {
      if (!cls) continue;
      for (const key of [`.${cls}`, `${el.name}.${cls}`]) {
        const r = this.sheet.classes.get(key);
        if (r && block) {
          if (r.hidden) look.hidden = true;
        } else if (r) Object.assign(look, r);
      }
    }
    const inline = el.attrs.get('style');
    if (inline) Object.assign(look, lookOf(declarations(inline)));
    return look;
  }

  styleFor(el: HElement, parent: Style, look: Look): Style {
    const s: Style = { ...parent };
    switch (el.name) {
      case 'b':
      case 'strong':
        s.bf = true;
        break;
      case 'i':
      case 'em':
      case 'cite':
      case 'dfn':
      case 'var':
        s.em = true;
        break;
      case 'u':
        s.ul = true;
        break;
      case 'sup':
        s.sup = true;
        s.sub = false;
        break;
      case 'sub':
        s.sub = true;
        s.sup = false;
        break;
      case 'code':
      case 'kbd':
      case 'samp':
      case 'tt':
        s.tt = true;
        break;
      case 'font': {
        const face = el.attrs.get('face');
        if (face !== undefined) s.tt = MONO.test(face.toLowerCase());
        break;
      }
    }
    if (look.bf !== undefined) s.bf = look.bf;
    if (look.em !== undefined) s.em = look.em;
    if (look.sc !== undefined) s.sc = look.sc;
    if (look.sup !== undefined || look.sub !== undefined) {
      // a run at the baseline inside a <sup> (Google Docs writes vertical-align on every span) stays raised
      if (look.sup) [s.sup, s.sub] = [true, false];
      else if (look.sub) [s.sup, s.sub] = [false, true];
      else if (el.name !== 'span' || !(parent.sup || parent.sub)) [s.sup, s.sub] = [false, false];
    }
    if (look.ul !== undefined) s.ul = look.ul;
    if (look.tt !== undefined) s.tt = look.tt;
    return s;
  }

  text(t: string, ctx: Ctx, flow: Flow): void {
    const shown = t.replace(/[\s\u00a0\u200b\ufeff]/g, '').length;
    this.textChars += shown;
    if (ctx.style.tt) this.monoChars += shown;
    flow.push({ kind: 'text', text: ctx.plainSpace ? t.replace(/\u00a0/g, ' ') : t, style: ctx.style, link: ctx.link });
  }

  children(el: HElement, ctx: Ctx, flow: Flow): void {
    const kids = el.children;
    for (let k = 0; k < kids.length; k++) {
      const c = kids[k]!;
      if (c.kind === 'comment') {
        k = this.comment(kids, k, flow);
        continue;
      }
      this.visit(c, ctx, flow);
    }
  }

  /** A comment among `kids` at `k`: Word's equations counted, its downlevel-revealed regions passed over. Where to go on from. */
  comment(kids: HNode[], k: number, flow: Flow): number {
    const d = (kids[k] as { data: string }).data.trim();
    if (/^\[if\s+gte\s+msEquation\b/i.test(d)) {
      this.dropped.equations++;
      return k;
    }
    const cond = /^\[if\s+!\s*([A-Za-z]+)\s*\]$/i.exec(d);
    if (!cond || !WORD_REGIONS.test(cond[1]!)) return k;
    let depth = 0;
    for (let j = k + 1; j < kids.length; j++) {
      const c = kids[j]!;
      if (c.kind !== 'comment') continue;
      const x = c.data.trim();
      if (/^\[if\b/i.test(x)) depth++;
      else if (/^\[endif\]$/i.test(x)) {
        if (depth > 0) {
          depth--;
          continue;
        }
        const region = kids.slice(k + 1, j);
        const what = cond[1]!.toLowerCase();
        if (what === 'supportlists') flow.marker += region.map(textOf).join('');
        else if (what === 'vml') this.dropped.images += region.reduce((n, r) => n + (r.kind === 'element' ? findAll(r, (e) => e.name === 'img').length : 0), 0);
        return j;
      }
    }
    // no end among its neighbours (a tag-level conditional): the comment alone is passed over
    return k;
  }

  visit(node: HNode, ctx: Ctx, flow: Flow): void {
    if (node.kind === 'text') {
      this.text(node.text, ctx, flow);
      return;
    }
    if (node.kind === 'comment') return;
    const el = node;
    if (this.skip.has(el)) return;
    if (this.bodies.has(el)) {
      flow.flush();
      flow.out.push(NOTES_HERE);
      return;
    }
    const name = el.name;
    if (DROP.has(name)) return;
    const style = el.attrs.get('style') ?? '';
    const cls = el.attrs.get('class') ?? '';
    const look = this.lookFor(el);
    if (look.hidden || (el.attrs.get('aria-hidden') === 'true' && /katex-html|MathJax/.test(cls))) {
      // hidden: nothing shows, but the TeX of a formula drawn beside it (Wikipedia's MathML) is kept
      for (const m of findAll(el, (e) => e.name === 'math')) this.math(m, ctx, flow);
      return;
    }
    // Word's own blocks: notes (read at their references), comments
    const element = /mso-element\s*:\s*([a-z-]+)/i.exec(style)?.[1]?.toLowerCase();
    if ((element === 'footnote-list' || element === 'endnote-list' || element === 'footnote' || element === 'endnote') && !ctx.inNote) {
      flow.flush();
      flow.out.push(NOTES_HERE);
      return;
    }
    if (element === 'comment-list') {
      this.dropped.comments += Math.max(1, findAll(el, (e) => /mso-element\s*:\s*comment\s*(;|$)/i.test(e.attrs.get('style') ?? '')).length);
      return;
    }
    if (element === 'comment') {
      this.dropped.comments++;
      return;
    }
    if (/\bMsoCommentReference\b/.test(cls) || /mso-special-character\s*:\s*comment/i.test(style)) return;
    if (/\bmsocomanchor\b/.test(cls)) {
      this.commentAnchors++;
      return;
    }
    // tracked changes: insertions kept, deletions left out
    const tracked = el.attrs.has('cite') || el.attrs.has('datetime') || /\bmso(Ins|Del)\b/.test(el.parent?.attrs.get('class') ?? '');
    if (name === 'del' && tracked) {
      this.dropped.deletions++;
      return;
    }
    if (name === 'ins' && tracked) {
      // Word underlines an insertion to show it (span.msoIns): not the text's underlining
      this.dropped.insertions++;
      this.children(el, { ...ctx, style: { ...ctx.style, ul: false } }, flow);
      return;
    }
    if (name.startsWith('v:')) return;
    if (name.startsWith('m:')) {
      if (name === 'm:omath' || name === 'm:omathpara') this.dropped.equations++;
      return;
    }
    if (name === 'o:p') {
      if (textOf(el).replace(/[\s\u00a0]/g, '') !== '') this.children(el, ctx, flow);
      return;
    }
    if (this.notes.has(el) && !ctx.inNote) {
      const body = this.notes.get(el)!.body;
      // a second reference to a note already given: its mark
      if (this.used.has(body)) this.text(textOf(el).trim(), { ...ctx, style: { ...ctx.style, sup: true, sub: false } }, flow);
      else {
        this.used.add(body);
        flow.push({ kind: 'note', blocks: this.noteBlocks(el) });
      }
      return;
    }
    if (MEDIA.has(name)) {
      // a formula's picture (Wikipedia's fallback beside its MathML) is not a picture left out
      if (!/math|tex|latex|equation/i.test(cls) && name !== 'object' && name !== 'embed' && name !== 'iframe') this.dropped.images++;
      return;
    }
    if (name === 'math') {
      this.math(el, ctx, flow);
      return;
    }
    if (/\bmjx-container\b|^mjx-container$/.test(cls) || name === 'mjx-container' || /\bMathJax(_Display|_Preview)?\b/.test(cls)) {
      const m = findAll(el, (e) => e.name === 'math')[0];
      if (m) this.math(m, ctx, flow);
      else if (!/MathJax_Preview/.test(cls)) this.dropped.equations++;
      return;
    }
    if (name === 'br') {
      if (!/Apple-interchange-newline/.test(cls)) flow.push({ kind: 'break' });
      return;
    }
    if (name === 'hr') {
      flow.flush();
      return;
    }
    const heading = HEADING.exec(name);
    if (heading) {
      flow.flush();
      // the heading style's own look (Word's, a page's) is the heading's, not emphasis
      const inner = new Flow();
      this.children(el, ctx, inner);
      const inlines = joinParas(inner.done());
      if (inlines.length > 0) flow.out.push({ kind: 'heading', level: Number(heading[1]), inlines });
      return;
    }
    if (name === 'ul' || name === 'ol' || name === 'menu' || name === 'dir') {
      flow.flush();
      const notes = this.noteTexts;
      const list = this.list(el, ctx, this.ordered(el));
      // a list of notes, every one read at its reference: where the notes were
      if (list.kind === 'list' && list.items.length === 0 && this.noteTexts > notes) flow.out.push(NOTES_HERE);
      else flow.out.push(list);
      return;
    }
    if (name === 'li') {
      // an item outside a list: a list of its own, joined to its neighbours
      flow.flush();
      const blocks = this.item(el, ctx);
      const last = flow.out[flow.out.length - 1];
      if (last?.kind === 'list' && this.orphans.has(last)) last.items.push({ label: null, blocks });
      else {
        const list: Block = { kind: 'list', ordered: false, description: false, items: [{ label: null, blocks }] };
        this.orphans.add(list);
        flow.out.push(list);
      }
      return;
    }
    if (name === 'dl') {
      flow.flush();
      flow.out.push(this.descriptions(el, ctx));
      return;
    }
    if (name === 'blockquote' || /\bMso(Intense)?Quote\b/.test(cls)) {
      flow.flush();
      // the quotation style's own look (Word's Quote is often italic) is the quotation's
      const inner = new Flow();
      this.children(el, ctx, inner);
      const blocks = inner.done();
      if (blocks.length > 0) flow.out.push({ kind: 'quote', blocks });
      return;
    }
    if (name === 'pre') {
      flow.flush();
      const text = preText(el).replace(/^\n/, '').replace(/\s+$/, '');
      const shown = text.replace(/\s/g, '').length;
      this.textChars += shown;
      this.monoChars += shown;
      if (text.trim() !== '') flow.out.push({ kind: 'pre', text });
      return;
    }
    if (name === 'table') {
      flow.flush();
      this.table(el, ctx, flow);
      return;
    }
    // inline elements and blocks of paragraphs
    const s = this.styleFor(el, ctx.style, look);
    let inner: Ctx = s === ctx.style ? ctx : { ...ctx, style: s };
    if (/mso-spacerun\s*:\s*yes/i.test(style) || /\bApple-converted-space\b/.test(cls)) inner = { ...inner, plainSpace: true };
    if (/mso-tab-count/i.test(style) || /\bApple-tab-span\b/.test(cls)) {
      // a tab: a blank (and the end of a list marker written into the text)
      this.text('\t', ctx, flow);
      return;
    }
    if (name === 'a') {
      const href = el.attrs.get('href');
      const url = href !== undefined ? linkTarget(href) : null;
      if (url) inner = { ...inner, link: url };
    }
    if (name === 'q') {
      this.text('\u201c', inner, flow);
      this.children(el, inner, flow);
      this.text('\u201d', inner, flow);
      return;
    }
    if (BLOCKS.has(name)) {
      flow.flush();
      const list = /mso-list\s*:\s*(l\d+)\s+level(\d+)(?:\s+(lfo\d+))?/i.exec(style);
      if (name === 'p' && list && !/mso-list\s*:\s*(none|skip)/i.test(style)) {
        flow.marker = '';
        flow.list = { id: `${list[1]!.toLowerCase()}-${list[3] ?? ''}`, level: Number(list[2]), ordered: false };
        const key = `${list[1]!.toLowerCase()}:${list[2]}`;
        this.children(el, inner, flow);
        const known = this.sheet.levels.get(key);
        flow.list.ordered = known ?? /^\s*[([]?(\d+|[a-z]|[ivxlcdm]+)[.)\]]/i.test(flow.marker);
        flow.flush();
        flow.list = null;
        return;
      }
      flow.title = /\bMsoTitle\b/.test(cls);
      flow.caption = /\bMsoCaption\b/.test(cls) || name === 'figcaption' || name === 'caption';
      this.children(el, inner, flow);
      flow.flush();
      flow.title = false;
      flow.caption = false;
      return;
    }
    this.children(el, inner, flow);
  }

  /** Whether a list is numbered: `<ol>`, or a list style (its own or its first item's) or `type` of numbers. */
  ordered(el: HElement): boolean {
    if (el.name === 'ol') return true;
    const first = el.children.find((c): c is HElement => c.kind === 'element' && c.name === 'li');
    const types = [el, first].map((e) => (e ? (declarations(e.attrs.get('style') ?? '').get('list-style-type') ?? '') : '')).join(' ');
    return /decimal|roman|alpha|latin|greek|armenian|georgian/.test(types) || /^[1aAiI]$/.test(el.attrs.get('type') ?? '');
  }

  list(el: HElement, ctx: Ctx, ordered: boolean): Block {
    const list: Extract<Block, { kind: 'list' }> = { kind: 'list', ordered, description: false, items: [] };
    for (const c of el.children) {
      if (c.kind !== 'element') continue;
      if (this.bodies.has(c)) {
        this.noteTexts++;
        continue;
      }
      if (c.name === 'li') list.items.push({ label: null, blocks: this.item(c, ctx) });
      else if (c.name === 'ul' || c.name === 'ol') {
        // a list directly inside a list (Google Docs, Cocoa): it belongs to the item before
        const inner = this.list(c, ctx, this.ordered(c));
        const last = list.items[list.items.length - 1];
        if (last) last.blocks.push(inner);
        // a list that starts with a list (Cocoa's HTML of some numbering): its items are the list's
        else if (inner.kind === 'list') list.items.push(...inner.items);
      } else {
        const flow = new Flow();
        this.visit(c, ctx, flow);
        const blocks = flow.done();
        if (blocks.length > 0) list.items.push({ label: null, blocks });
      }
    }
    return list;
  }

  item(li: HElement, ctx: Ctx): Block[] {
    const flow = new Flow();
    this.children(li, { ...ctx, style: this.styleFor(li, ctx.style, this.lookFor(li)) }, flow);
    const blocks = flow.done();
    // a marker written into the item (Cocoa's HTML of Word's RTF: `•<tab>`, `1.<tab>`)
    const first = blocks[0];
    if (first?.kind === 'para') stripMarker(first.inlines);
    return blocks.filter((b) => b.kind !== 'para' || b.inlines.length > 0);
  }

  descriptions(dl: HElement, ctx: Ctx): Block {
    const list: Extract<Block, { kind: 'list' }> = { kind: 'list', ordered: false, description: true, items: [] };
    for (const c of dl.children) {
      if (c.kind !== 'element') continue;
      const flow = new Flow();
      this.children(c, ctx, flow);
      const blocks = flow.done();
      if (c.name === 'dt') list.items.push({ label: joinParas(blocks), blocks: [] });
      else if (c.name === 'dd') {
        const last = list.items[list.items.length - 1];
        if (last) last.blocks.push(...blocks);
        else list.items.push({ label: null, blocks });
      }
    }
    return list;
  }

  table(el: HElement, ctx: Ctx, flow: Flow): void {
    const html = this.styles + this.src.slice(el.from, el.to);
    const grid = htmlGrid(html);
    if (grid && columnsOf(grid) >= 2) {
      flow.out.push({ kind: 'table', grid, html });
      this.dropped.images += findAll(el, (e) => e.name === 'img').length;
      return;
    }
    // not a table of data (one column, a layout table, tables in cells): its cells as paragraphs
    this.children(el, ctx, flow);
    flow.flush();
  }

  math(m: HElement, ctx: Ctx, flow: Flow): void {
    const ann = findAll(m, (e) => e.name === 'annotation' && /^(application\/x-tex|application\/x-latex|tex|latex)$/i.test(e.attrs.get('encoding') ?? ''))[0];
    let tex = ann ? textOf(ann).replace(/\s+/g, ' ').trim() : '';
    const inner = /^\{\s*\\(?:displaystyle|textstyle)\s*([\s\S]*)\}$/.exec(tex);
    if (inner) tex = inner[1]!.trim();
    if (!tex || tex.length > 2000 || UNSAFE_TEX.test(tex) || !balanced(tex)) {
      this.dropped.equations++;
      return;
    }
    this.textChars += 1;
    flow.push({ kind: 'math', tex, display: m.attrs.get('display') === 'block', style: ctx.style });
  }
}

/** Braces balanced, ignoring escaped ones. */
function balanced(tex: string): boolean {
  let depth = 0;
  for (let i = 0; i < tex.length; i++) {
    const c = tex[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

/** A `<pre>`'s text: line breaks for `<br>` and between its blocks. */
function preText(el: HElement): string {
  let s = '';
  const walk = (n: HNode): void => {
    if (n.kind === 'text') s += n.text;
    else if (n.kind === 'element') {
      if (n.name === 'br') {
        s += '\n';
        return;
      }
      const block = n.name === 'p' || n.name === 'div' || n.name === 'li';
      if (block && s !== '' && !s.endsWith('\n')) s += '\n';
      n.children.forEach(walk);
      if (block && !s.endsWith('\n')) s += '\n';
    }
  };
  el.children.forEach(walk);
  return s.replace(/\r\n?/g, '\n');
}

/** Blocks as one run of inlines (a heading's, a term's): paragraphs joined by a space. */
function joinParas(blocks: Block[]): Inline[] {
  const out: Inline[] = [];
  const add = (b: Block): void => {
    if (b.kind === 'para' || b.kind === 'heading') {
      if (out.length > 0) out.push({ kind: 'text', text: ' ', style: PLAIN, link: null });
      out.push(...b.inlines.map((x) => (x.kind === 'break' ? ({ kind: 'text', text: ' ', style: PLAIN, link: null } as Inline) : x)));
    } else if (b.kind === 'list') for (const it of b.items) {
      if (it.label) add({ kind: 'para', inlines: it.label });
      it.blocks.forEach(add);
    }
    else if (b.kind === 'quote') b.blocks.forEach(add);
    else if (b.kind === 'pre') add({ kind: 'para', inlines: [{ kind: 'text', text: b.text, style: { ...PLAIN, tt: true }, link: null }] });
  };
  blocks.forEach(add);
  return trimInlines(out);
}

/** A list marker at the start of an item's text, followed by a tab or no-break space, taken away. */
function stripMarker(inlines: Inline[]): void {
  let head = '';
  for (const x of inlines) {
    if (x.kind !== 'text') break;
    head += x.text;
    if (head.length > 12) break;
  }
  const m = /^[ \n]*(?:[•◦▪▫‣⁃∙·○●■□\-–—*o§]|\(?(?:\d{1,3}|[a-zA-Z]|[ivxlcdmIVXLCDM]{1,5})[.)])[\t\u00a0]+/.exec(head);
  if (!m) return;
  let cut = m[0].length;
  while (cut > 0 && inlines.length > 0) {
    const x = inlines[0]!;
    if (x.kind !== 'text') break;
    if (x.text.length <= cut) {
      cut -= x.text.length;
      inlines.shift();
    } else {
      inlines[0] = { ...x, text: x.text.slice(cut) };
      cut = 0;
    }
  }
}

/** The plain text of blocks: paragraphs by blank lines, items by lines. */
function plainOf(blocks: Block[]): string {
  const inl = (xs: Inline[]): string =>
    xs
      .map((x) => (x.kind === 'text' ? x.text.replace(/[\s\u00a0]+/g, ' ') : x.kind === 'break' ? '\n' : x.kind === 'math' ? x.tex : ''))
      .join('')
      .replace(/ *\n */g, '\n')
      .replace(/ {2,}/g, ' ')
      .trim();
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind === 'para' || b.kind === 'heading') out.push(inl(b.inlines));
    else if (b.kind === 'list') out.push(b.items.map((it) => (it.label ? inl(it.label) + ' ' : '') + plainOf(it.blocks).replace(/\n\n/g, '\n')).join('\n'));
    else if (b.kind === 'quote') out.push(plainOf(b.blocks));
    else if (b.kind === 'pre') out.push(b.text);
    else if (b.kind === 'table') out.push(b.grid.rows.map((r) => r.map((s) => ('cell' in s ? s.cell.text : '')).join('\t')).join('\n'));
  }
  return out.filter((s) => s !== '').join('\n\n');
}

/** Read clipboard HTML into the model. */
export function readRich(html: string): RichDoc {
  const src = fragmentHtml(html);
  const root = parseHtml(src);
  const r = new Reader(src, root);
  const flow = new Flow();
  r.children(root, { style: PLAIN, link: null, inNote: false, plainSpace: false }, flow);
  const blocks = flow.done();
  if (r.dropped.comments === 0) r.dropped.comments = r.commentAnchors;
  return {
    blocks,
    source: sourceOf(html),
    dropped: r.dropped,
    code: r.textChars > 0 && r.monoChars >= r.textChars,
    plain: plainOf(blocks),
  };
}
