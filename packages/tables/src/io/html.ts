/**
 * Tables in HTML (docs/25 §4, stage 9): `<table>` read from an HTML string, a file or the
 * clipboard, by a bounded tokenizer of its own. No DOM, no script: `<script>`, `<style>` and the
 * like are skipped as raw text (a `<style>`'s class rules are read only for bold and italic, as
 * Excel writes them), and nothing is fetched, run or resolved. Character references are decoded.
 *
 * A cell keeps the text it shows (blank space collapsed, `<br>` and block ends made spaces),
 * whether all of it is bold or italic (`<b>`, `<strong>`, `<i>`, `<em>`, `font-weight`,
 * `font-style`, inline or through a class), whether it is a `<th>`, its `colspan` and `rowspan`
 * (spans, laid out as a browser does), and its `align`. Cells a style hides (`display:none`, as
 * Excel writes hidden rows) are left out. A table inside a cell gives its text to that cell.
 *
 * Bounded: bytes, tags, element nesting, rows, columns, cells, a cell's length, a span (1000),
 * time. Every loop is linear in the input: the tokenizer is a hand-written scanner, and no
 * regular expression here can backtrack over more than one token.
 *
 * `clipboardHtmlTable` gives the same shape as the editor's clipboard reader
 * (`editor/src/assist/table-read.ts` `htmlGrid`), so that the paste can switch to this reader.
 */
import type { Align, DataGrid, Deadline, IoResult, ReadLimits } from './data.ts';
import { deadline, done, fail, limitsWith } from './data.ts';
import { columnKinds } from './values.ts';

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  ndash: '\u2013', mdash: '\u2014', minus: '\u2212', lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201a', ldquo: '\u201c', rdquo: '\u201d',
  bdquo: '\u201e', hellip: '\u2026', bull: '\u2022', middot: '\u00b7', times: '\u00d7', divide: '\u00f7', plusmn: '\u00b1', deg: '\u00b0',
  micro: '\u00b5', para: '\u00b6', sect: '\u00a7', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', euro: '\u20ac', pound: '\u00a3',
  yen: '\u00a5', cent: '\u00a2', laquo: '\u00ab', raquo: '\u00bb', iexcl: '\u00a1', iquest: '\u00bf', shy: '\u00ad', frac12: '\u00bd',
  frac14: '\u00bc', frac34: '\u00be', sup1: '\u00b9', sup2: '\u00b2', sup3: '\u00b3', permil: '\u2030', prime: '\u2032', Prime: '\u2033',
  larr: '\u2190', rarr: '\u2192', uarr: '\u2191', darr: '\u2193', le: '\u2264', ge: '\u2265', ne: '\u2260', asymp: '\u2248', infin: '\u221e',
  alpha: '\u03b1', beta: '\u03b2', gamma: '\u03b3', delta: '\u03b4', epsilon: '\u03b5', mu: '\u03bc', pi: '\u03c0', sigma: '\u03c3',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', aacute: 'á',
  agrave: 'à', acirc: 'â', atilde: 'ã', iacute: 'í', igrave: 'ì', icirc: 'î', iuml: 'ï', oacute: 'ó', ograve: 'ò', ocirc: 'ô', otilde: 'õ',
  uacute: 'ú', ugrave: 'ù', ucirc: 'û', ntilde: 'ñ', Ntilde: 'Ñ', ccedil: 'ç', Ccedil: 'Ç', Eacute: 'É', Egrave: 'È', Aacute: 'Á',
  aring: 'å', Aring: 'Å', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø', yacute: 'ý', thorn: 'þ', eth: 'ð',
};

/** HTML's character references decoded: numeric ones, and the common named ones; others are kept as written. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]{1,8}|#\d{1,8}|[A-Za-z][A-Za-z0-9]{0,31});?/g, (m, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[name] ?? m;
  });
}

/** A cell as the source gives it (the field names of the editor's clipboard reader). */
export interface HtmlCell {
  /** The text the cell shows: blank space collapsed, line breaks made spaces, trimmed. */
  text: string;
  bold: boolean;
  italic: boolean;
  /** A `<th>`. */
  header: boolean;
  colspan: number;
  rowspan: number;
  /** Its `align` attribute or `text-align`, when it has one. */
  align?: Align;
}

/** A slot of a laid-out table: a cell that starts there, or a place a merged cell covers. */
export type HtmlSlot = { cell: HtmlCell } | { covered: { row: number; col: number } };

/** Laid-out rows of slots, every row as long as the widest (the editor's `TableGrid`). */
export interface HtmlSlots {
  rows: HtmlSlot[][];
  source: 'html';
}

export interface HtmlTableRows {
  rows: HtmlCell[][];
  /** Rows inside `<thead>` at its top. */
  headRows: number;
  /** A table inside one of its cells was met. */
  nested: boolean;
}

export interface HtmlRead {
  /** The top-level tables, in order. */
  tables: HtmlTableRows[];
  /** Text outside every table (blank space included). */
  outside: string;
  /** `<tr>` met outside any `<table>` (a fragment of rows, as some clipboards give). */
  looseRows: HtmlCell[][];
}

export interface HtmlLimits extends ReadLimits {
  /** Tags of every kind. */
  maxTags: number;
  /** Open elements at once. */
  maxDepth: number;
  /** colspan and rowspan are clamped to this. */
  maxSpan: number;
}

export const DEFAULT_HTML_LIMITS: Readonly<Pick<HtmlLimits, 'maxTags' | 'maxDepth' | 'maxSpan'>> = { maxTags: 1_000_000, maxDepth: 512, maxSpan: 1_000 };

const htmlLimits = (o: Partial<HtmlLimits> | undefined): HtmlLimits => ({ ...limitsWith(o), ...DEFAULT_HTML_LIMITS, ...o });

interface Look {
  bold?: boolean;
  italic?: boolean;
  hidden?: boolean;
  align?: Align;
}

/** A CSS declaration list as lower-case properties to lower-case values. */
function declarations(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of css.split(';')) {
    const k = part.indexOf(':');
    if (k < 0) continue;
    out.set(part.slice(0, k).trim().toLowerCase(), part.slice(k + 1).trim().toLowerCase());
  }
  return out;
}

/** What declarations say of weight, slant, display and alignment (the `font` shorthand too). */
function lookOf(d: Map<string, string>): Look {
  const look: Look = {};
  const weight = d.get('font-weight');
  if (weight !== undefined) look.bold = /^(?:bold|bolder|[6-9]00)\b/.test(weight);
  const style = d.get('font-style');
  if (style !== undefined) look.italic = /^(?:italic|oblique)\b/.test(style);
  const font = d.get('font');
  if (font !== undefined) {
    const words = font.split(/\s+/);
    if (look.bold === undefined && words.some((w) => /^(?:bold|bolder|[6-9]00)$/.test(w))) look.bold = true;
    if (look.italic === undefined && words.some((w) => w === 'italic' || w === 'oblique')) look.italic = true;
  }
  if (d.get('display') === 'none') look.hidden = true;
  const align = alignOf(d.get('text-align'));
  if (align) look.align = align;
  return look;
}

const alignOf = (v: string | undefined): Align | undefined => {
  const t = v?.trim().toLowerCase();
  return t === 'left' || t === 'start' ? 'l' : t === 'center' || t === 'centre' || t === 'middle' ? 'c' : t === 'right' || t === 'end' ? 'r' : undefined;
};

/** A `<style>`'s class rules, read for weight, slant, display and alignment (Excel's `.xl65 {font-weight:700;}`), by splitting at braces. */
function classRules(css: string, into: Map<string, Look>): void {
  let text = css;
  // comments out, linearly
  if (text.includes('/*')) {
    const parts: string[] = [];
    let at = 0;
    for (;;) {
      const a = text.indexOf('/*', at);
      if (a < 0) break;
      parts.push(text.slice(at, a));
      const b = text.indexOf('*/', a + 2);
      at = b < 0 ? text.length : b + 2;
    }
    parts.push(text.slice(at));
    text = parts.join('');
  }
  for (const rule of text.split('}')) {
    const k = rule.indexOf('{');
    if (k < 0) continue;
    const look = lookOf(declarations(rule.slice(k + 1)));
    if (look.bold === undefined && look.italic === undefined && look.hidden === undefined && look.align === undefined) continue;
    for (const sel of rule.slice(0, k).replace(/<!--|-->/g, '').split(',')) {
      const last = sel.trim().split(/[\s>]+/).pop() ?? '';
      const dot = last.lastIndexOf('.');
      if (dot < 0) continue;
      const cls = last.slice(dot + 1);
      if (/^[A-Za-z0-9_-]+$/.test(cls)) into.set(cls, { ...into.get(cls), ...look });
    }
  }
}

interface Tag {
  name: string;
  close: boolean;
  selfClosing: boolean;
  attrs: Map<string, string>;
}

const isNameChar = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 58 || c === 95 || c === 45;
const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;

/**
 * The tag at `<` (index i), scanned by hand: its name, attributes (quoted, unquoted or bare) and
 * end. Null when what follows `<` is not a tag (then `<` is text); `end: -1` when the tag never
 * closes (the rest of the input is an unfinished tag).
 */
function scanTag(s: string, i: number): { tag: Tag; end: number } | null {
  let j = i + 1;
  const close = s.charCodeAt(j) === 47; /* / */
  if (close) j++;
  const c0 = s.charCodeAt(j);
  if (!((c0 >= 97 && c0 <= 122) || (c0 >= 65 && c0 <= 90))) return null;
  const nameFrom = j;
  while (j < s.length && isNameChar(s.charCodeAt(j))) j++;
  const name = s.slice(nameFrom, j).toLowerCase();
  const attrs = new Map<string, string>();
  let selfClosing = false;
  const n = s.length;
  for (;;) {
    while (j < n && isSpace(s.charCodeAt(j))) j++;
    if (j >= n) return { tag: { name, close, selfClosing, attrs }, end: -1 };
    const c = s.charCodeAt(j);
    if (c === 62 /* > */) return { tag: { name, close, selfClosing, attrs }, end: j + 1 };
    if (c === 47 /* / */) {
      selfClosing = true;
      j++;
      continue;
    }
    selfClosing = false;
    // an attribute name: up to blank, =, >, /
    const from = j;
    while (j < n) {
      const d = s.charCodeAt(j);
      if (isSpace(d) || d === 61 || d === 62 || d === 47) break;
      j++;
    }
    if (j === from) {
      j++;
      continue;
    }
    const key = s.slice(from, j).toLowerCase();
    while (j < n && isSpace(s.charCodeAt(j))) j++;
    let value = '';
    if (s.charCodeAt(j) === 61 /* = */) {
      j++;
      while (j < n && isSpace(s.charCodeAt(j))) j++;
      const q = s.charCodeAt(j);
      if (q === 34 || q === 39) {
        const e = s.indexOf(q === 34 ? '"' : "'", j + 1);
        if (e < 0) return { tag: { name, close, selfClosing, attrs }, end: -1 };
        value = s.slice(j + 1, e);
        j = e + 1;
      } else {
        const vf = j;
        while (j < n) {
          const d = s.charCodeAt(j);
          if (isSpace(d) || d === 62) break;
          j++;
        }
        value = s.slice(vf, j);
      }
    }
    if (!attrs.has(key) && attrs.size < 256) attrs.set(key, decodeEntities(value));
  }
}

const BLOCK_IN_CELL = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'ul', 'ol', 'dl', 'dt', 'dd']);
const VOID = new Set(['br', 'col', 'img', 'meta', 'link', 'hr', 'input', 'wbr', 'area', 'base', 'source', 'embed', 'param', 'track', 'keygen']);
const RAW_TEXT = new Set(['style', 'script', 'title', 'xml', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'template', 'svg', 'math', 'object']);
/** Elements a new one of the same kind closes, when it is open in the same cell. */
const SELF_CLOSING_KIN = new Set(['p', 'li', 'dt', 'dd', 'option']);

const CELL_SCOPE: ReadonlySet<string> = new Set(['tr', 'table', 'tbody', 'thead', 'tfoot']);
const ROW_SCOPE: ReadonlySet<string> = new Set(['table']);
const INLINE_SCOPE: ReadonlySet<string> = new Set(['td', 'th', 'tr', 'table']);
const NO_BOUNDS: ReadonlySet<string> = new Set();

const cleanText = (s: string): string => s.replace(/[\s\u00a0]+/g, ' ').trim();

interface Frame {
  name: string;
  bold: boolean;
  italic: boolean;
  hidden: boolean;
}

interface OpenCell {
  cell: HtmlCell;
  runs: Array<{ text: string; bold: boolean; italic: boolean }>;
  length: number;
}

/**
 * Every table of an HTML string, with the text outside them. Errors (limits) as values. Windows'
 * clipboard header (`Version:0.9 StartHTML:…`) is skipped.
 */
export function readHtml(html: string, o: Partial<HtmlLimits> = {}): IoResult<HtmlRead> {
  try {
    return readHtmlInner(html, htmlLimits(o));
  } catch (e) {
    return fail(`the HTML could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
}

function readHtmlInner(html: string, L: HtmlLimits): IoResult<HtmlRead> {
  if (html.length > L.maxBytes) return fail(`the HTML is larger than ${L.maxBytes} characters`);
  const clock: Deadline = deadline(L.timeLimitMs);
  const src = /^\s*Version:\d/.test(html.slice(0, 64)) ? html.slice(Math.max(0, html.indexOf('<'))) : html;
  const classes = new Map<string, Look>();
  const out: HtmlRead = { tables: [], outside: '', looseRows: [] };
  const outside: string[] = [];
  let outsideLength = 0;
  const stack: Frame[] = [{ name: '#root', bold: false, italic: false, hidden: false }];
  let tableDepth = 0;
  let current: HtmlTableRows | null = null;
  let row: HtmlCell[] | null = null;
  let cell: OpenCell | null = null;
  let inHead = false;
  let inThead = false;
  let rows = 0;
  let cells = 0;
  let error: string | null = null;
  const top = (): Frame => stack[stack.length - 1]!;
  const lookFor = (tag: Tag): Look => {
    const look: Look = {};
    const cls = tag.attrs.get('class');
    if (cls)
      for (const c of cls.split(/\s+/)) {
        const r = classes.get(c);
        if (r) for (const [k, v] of Object.entries(r)) if (v !== undefined) (look as Record<string, unknown>)[k] = v;
      }
    const inline = tag.attrs.get('style');
    if (inline) for (const [k, v] of Object.entries(lookOf(declarations(inline)))) if (v !== undefined) (look as Record<string, unknown>)[k] = v;
    return look;
  };
  const text = (t: string): void => {
    if (top().hidden || inHead || t === '') return;
    if (cell) {
      cell.length += t.length;
      if (cell.length > L.maxCellLength * 4 + 1024) error ??= `a cell is longer than ${L.maxCellLength} characters`;
      else cell.runs.push({ text: t, bold: top().bold, italic: top().italic });
    } else if (tableDepth === 0 && outsideLength < 4096 && /[^\s\u00a0]/.test(t)) {
      // only whether there is text outside matters (and a little of it)
      outside.push(t.slice(0, 256));
      outsideLength += Math.min(256, t.length);
    }
  };
  const endCell = (): void => {
    if (!cell) return;
    const c = cell;
    cell = null;
    const joined = cleanText(c.runs.map((r) => r.text).join(''));
    if (joined.length > L.maxCellLength) {
      error ??= `a cell is longer than ${L.maxCellLength} characters`;
      return;
    }
    const shown = c.runs.filter((r) => /[^\s\u00a0]/.test(r.text));
    c.cell.text = joined;
    c.cell.bold = shown.length > 0 && shown.every((r) => r.bold);
    c.cell.italic = shown.length > 0 && shown.every((r) => r.italic);
    (row ??= []).push(c.cell);
    if (++cells > L.maxCells) error ??= `the HTML has more than ${L.maxCells} cells`;
    if (row.length > L.maxColumns) error ??= `a row has more than ${L.maxColumns} cells`;
  };
  const endRow = (): void => {
    endCell();
    if (row === null) return;
    if (current) {
      current.rows.push(row);
      if (inThead && current.headRows === current.rows.length - 1) current.headRows++;
    } else out.looseRows.push(row);
    row = null;
    if (++rows > L.maxRows) error ??= `the HTML has more than ${L.maxRows} rows`;
  };
  /** Pop the frames above the innermost one named in `names`. */
  const popAbove = (names: ReadonlySet<string>): void => {
    for (let k = stack.length - 1; k > 0; k--) {
      if (!names.has(stack[k]!.name)) continue;
      stack.length = k + 1;
      return;
    }
  };
  /** Pop the innermost frame named `name` and those above it; a close tag does not reach out of its scope (an inline one out of a cell, a cell out of its row). */
  const popTo = (name: string): void => {
    const bounds = name === 'table' ? NO_BOUNDS : name === 'tr' || name === 'thead' || name === 'tbody' || name === 'tfoot' ? ROW_SCOPE : name === 'td' || name === 'th' ? CELL_SCOPE : INLINE_SCOPE;
    for (let k = stack.length - 1; k > 0; k--) {
      const f = stack[k]!.name;
      if (f === name) {
        stack.length = k;
        return;
      }
      if (bounds.has(f)) return;
    }
  };

  const n = src.length;
  let tags = 0;
  let i = 0;
  while (i < n) {
    if (error) return fail(error);
    const lt = src.indexOf('<', i);
    const end = lt < 0 ? n : lt;
    if (end > i) text(decodeEntities(src.slice(i, end)));
    if (lt < 0) break;
    i = lt;
    if (++tags > L.maxTags) return fail(`the HTML has more than ${L.maxTags} tags`);
    if ((tags & 4095) === 0 && clock.over()) return fail('the HTML took too long to read');
    if (src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    const next = src.charCodeAt(i + 1);
    if (next === 33 /* ! */ || next === 63 /* ? */) {
      // a doctype, `<![endif]>`, a processing instruction
      const close = src.indexOf('>', i);
      i = close < 0 ? n : close + 1;
      continue;
    }
    const scanned = scanTag(src, i);
    if (!scanned) {
      text('<');
      i++;
      continue;
    }
    if (scanned.end < 0) break; // an unfinished tag: the rest of the input is not read
    i = scanned.end;
    const tag = scanned.tag;
    const name = tag.name;
    if (!tag.close && RAW_TEXT.has(name)) {
      // raw text: to its close tag, found case-insensitively without lower-casing the whole input
      let close = -1;
      for (let k = src.indexOf('</', i); k >= 0; k = src.indexOf('</', k + 2)) {
        if (src.slice(k + 2, k + 2 + name.length).toLowerCase() === name && !isNameChar(src.charCodeAt(k + 2 + name.length))) {
          close = k;
          break;
        }
      }
      if (name === 'style') classRules(src.slice(i, close < 0 ? n : close), classes);
      if (close < 0) break;
      const gt = src.indexOf('>', close);
      i = gt < 0 ? n : gt + 1;
      continue;
    }
    if (name === 'head') {
      inHead = !tag.close;
      continue;
    }
    if (tag.close) {
      if (name === 'td' || name === 'th') {
        if (tableDepth <= 1) endCell();
      } else if (name === 'tr') {
        if (tableDepth <= 1) endRow();
      } else if (name === 'thead') {
        if (tableDepth <= 1) {
          endRow();
          inThead = false;
        }
      } else if (name === 'table') {
        if (tableDepth === 1) endRow();
        if (tableDepth > 0) {
          tableDepth--;
          if (tableDepth === 0 && current) {
            out.tables.push(current);
            current = null;
            inThead = false;
          }
        }
        if (tableDepth > 0) {
          if (cell) text(' ');
          continue;
        }
      } else if (cell && BLOCK_IN_CELL.has(name)) text(' ');
      if (tableDepth <= 1) popTo(name);
      continue;
    }
    // an opening tag
    if (name === 'table') {
      if (tableDepth > 0 && current) current.nested = true;
      if (tableDepth === 0) current = { rows: [], headRows: 0, nested: false };
      tableDepth++;
      if (tableDepth > 64) return fail('tables nested more than 64 deep');
      if (tableDepth > 1) {
        text(' ');
        continue;
      }
    }
    if (tableDepth > 1) {
      // a table inside a cell: its text is the cell's
      if (name === 'br' || BLOCK_IN_CELL.has(name) || name === 'td' || name === 'th') text(' ');
      continue;
    }
    if (name === 'thead') {
      endRow();
      inThead = current !== null && current.rows.length === current.headRows;
    } else if (name === 'tbody' || name === 'tfoot') {
      endRow();
      inThead = false;
    }
    if (name === 'tr') {
      endRow();
      row = [];
      // a row left open (`</tr>` may be left out): its frames go
      popAbove(ROW_SCOPE);
    }
    if (name === 'td' || name === 'th') {
      endCell();
      if (row === null) row = [];
      // a cell left open (`</td>` may be left out): its frames go, so nothing of its look carries over
      popAbove(CELL_SCOPE);
      const span = (k: string): number => {
        const v = parseInt(tag.attrs.get(k) ?? '1', 10);
        return Number.isFinite(v) && v >= 1 ? Math.min(v, L.maxSpan) : 1;
      };
      const look = lookFor(tag);
      const parent = top();
      const hidden = parent.hidden || look.hidden === true;
      if (!hidden) {
        const c: HtmlCell = { text: '', bold: false, italic: false, header: name === 'th', colspan: span('colspan'), rowspan: span('rowspan') };
        const align = alignOf(tag.attrs.get('align')) ?? look.align;
        if (align) c.align = align;
        cell = { cell: c, runs: [], length: 0 };
      }
      if (stack.length >= L.maxDepth) return fail(`elements nested more than ${L.maxDepth} deep`);
      stack.push({ name, bold: look.bold ?? parent.bold, italic: look.italic ?? parent.italic, hidden });
      continue;
    }
    if (name === 'br') {
      text(' ');
      continue;
    }
    if (cell && BLOCK_IN_CELL.has(name)) text(' ');
    if (VOID.has(name) || tag.selfClosing) continue;
    if (SELF_CLOSING_KIN.has(name)) {
      // `<p>` after an open `<p>` in the same cell closes it
      for (let k = stack.length - 1; k > 0; k--) {
        const f = stack[k]!.name;
        if (f === name) {
          stack.length = k;
          break;
        }
        if (f === 'td' || f === 'th' || f === 'table' || f === 'tr') break;
      }
    }
    const look = lookFor(tag);
    const parent = top();
    const bold = name === 'b' || name === 'strong' ? true : (look.bold ?? parent.bold);
    const italic = name === 'i' || name === 'em' ? true : (look.italic ?? parent.italic);
    if (stack.length >= L.maxDepth) return fail(`elements nested more than ${L.maxDepth} deep`);
    stack.push({ name, bold, italic, hidden: parent.hidden || look.hidden === true });
  }
  if (tableDepth <= 1) endRow();
  if (current) out.tables.push(current);
  if (error) return fail(error);
  out.outside = outside.join('');
  return done(out);
}

/** Rows of cells laid out on slots as a browser places them: spans placed, row spans clipped to the rows there are, short rows filled. */
export function layoutHtmlRows(rows: HtmlCell[][], o: Partial<ReadLimits> = {}): IoResult<HtmlSlots> {
  const L = limitsWith(o);
  const grid: Array<Array<HtmlSlot | undefined>> = [];
  let width = 0;
  for (let r = 0; r < rows.length; r++) {
    grid[r] ??= [];
    let col = 0;
    for (const cell of rows[r]!) {
      while (grid[r]![col] !== undefined) col++;
      if (col + cell.colspan > L.maxColumns) return fail(`the table is wider than ${L.maxColumns} columns`);
      const rowspan = Math.min(cell.rowspan, rows.length - r);
      cell.rowspan = rowspan;
      for (let dr = 0; dr < rowspan; dr++) {
        const target = (grid[r + dr] ??= []);
        for (let dc = 0; dc < cell.colspan; dc++) target[col + dc] = dr === 0 && dc === 0 ? { cell } : { covered: { row: r, col } };
      }
      col += cell.colspan;
      width = Math.max(width, col);
      if (width * rows.length > L.maxCells) return fail(`the table has more than ${L.maxCells} cells`);
    }
  }
  if (grid.length === 0 || width === 0) return fail('the table has no cells');
  const empty = (): HtmlSlot => ({ cell: { text: '', bold: false, italic: false, header: false, colspan: 1, rowspan: 1 } });
  return done({ source: 'html', rows: grid.map((r) => Array.from({ length: width }, (_, k) => r[k] ?? empty())) });
}

const isCell = (s: HtmlSlot | undefined): s is { cell: HtmlCell } => s !== undefined && 'cell' in s;

function allEmpty(g: HtmlSlots): boolean {
  return g.rows.every((r) => r.every((s) => !isCell(s) || s.cell.text === ''));
}

/** Laid-out slots as a DataGrid: spans, header rows (`<thead>`, or leading rows of `<th>` only), emphasis, column alignment where every cell agrees. */
export function slotsToData(g: HtmlSlots, headRows = 0): DataGrid {
  const columns = g.rows[0]?.length ?? 0;
  const rows = g.rows.map((r) => r.map((s) => (isCell(s) ? s.cell.text : '')));
  const spans = g.rows.flatMap((r, ri) => r.flatMap((s, ci) => (isCell(s) && (s.cell.colspan > 1 || s.cell.rowspan > 1) ? [{ row: ri, col: ci, rows: s.cell.rowspan, cols: s.cell.colspan }] : [])));
  let header = headRows;
  if (header === 0) {
    while (header < g.rows.length - 1) {
      const cs = g.rows[header]!.filter(isCell).map((s) => s.cell);
      if (cs.length === 0 || !cs.every((c) => c.header)) break;
      header++;
    }
  }
  const emphasis = g.rows.map((r) => r.map((s) => (isCell(s) ? (s.cell.bold ? 'b' : '') + (s.cell.italic ? 'i' : '') : '')));
  const align: Array<Align | null> = Array.from({ length: columns }, (_, c) => {
    const as = g.rows.slice(header).map((r) => r[c]).filter((s): s is { cell: HtmlCell } => isCell(s) && s.cell.colspan === 1 && s.cell.text !== '').map((s) => s.cell.align);
    return as.length > 0 && as.every((a) => a !== undefined && a === as[0]) ? as[0]! : null;
  });
  const grid: DataGrid = { rows, columns, spans, header, align, kinds: columnKinds(rows, columns, header) };
  if (emphasis.some((r) => r.some((e) => e !== ''))) grid.emphasis = emphasis;
  return grid;
}

export interface HtmlTableOptions {
  /** Which top-level table (0-based, in document order). Default 0. */
  index?: number;
  limits?: Partial<HtmlLimits>;
}

/** One table of an HTML document or fragment as a DataGrid; the count of tables found is in the notices when there are several. */
export function readHtmlTable(html: string, o: HtmlTableOptions = {}): IoResult<DataGrid & { tables: number }> {
  const r = readHtml(html, o.limits);
  if (!r.ok) return r;
  const tables = r.value.tables.filter((t) => t.rows.some((x) => x.length > 0));
  const candidates = tables.length > 0 ? tables : r.value.looseRows.length > 0 ? [{ rows: r.value.looseRows, headRows: 0, nested: false }] : [];
  const index = o.index ?? 0;
  const t = candidates[index];
  if (!t) return fail(candidates.length === 0 ? 'the HTML has no table' : `the HTML has ${candidates.length} table${candidates.length === 1 ? '' : 's'}, not ${index + 1}`);
  const laid = layoutHtmlRows(t.rows.filter((x) => x.length > 0), o.limits);
  if (!laid.ok) return laid;
  const notices: string[] = [];
  if (candidates.length > 1) notices.push(`the HTML has ${candidates.length} tables: table ${index + 1} is read`);
  if (t.nested) notices.push('a table inside a cell is read as that cell\u2019s text');
  return done({ ...slotsToData(laid.value, t.headRows), tables: candidates.length }, notices);
}

/**
 * The table of clipboard HTML, as the editor's `htmlGrid` reads it: one table and nothing else
 * (text outside it means a page with a table in it was copied: pasted as text), no table inside a
 * cell, at least one cell with text; rows copied without their `<table>` count as one. The value
 * has the editor's `TableGrid` shape.
 */
export function clipboardHtmlTable(html: string, limits: Partial<HtmlLimits> = {}): IoResult<HtmlSlots> {
  if (!/<t[rdh][\s>]/i.test(html)) return fail('no table');
  const read = readHtml(html, limits);
  if (!read.ok) return read;
  if (read.value.outside.replace(/[\s\u00a0]/g, '') !== '') return fail('text outside the table');
  const tables = read.value.tables.filter((t) => t.rows.length > 0);
  let rows: HtmlCell[][];
  if (tables.length === 1 && read.value.looseRows.length === 0) {
    if (tables[0]!.nested) return fail('a table inside a cell');
    rows = tables[0]!.rows;
  } else if (tables.length === 0 && read.value.looseRows.length > 0) rows = read.value.looseRows;
  else return fail(tables.length === 0 ? 'no table' : 'several tables');
  const laid = layoutHtmlRows(rows.filter((r) => r.length > 0), limits);
  if (!laid.ok) return laid;
  return allEmpty(laid.value) ? fail('no cell has text') : laid;
}
