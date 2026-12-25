/**
 * Markdown's pipe tables, read and written (docs/25 §4, stage 9), as GitHub writes them: a header
 * row, a delimiter row of dashes whose colons give each column's alignment (`:--` left, `:-:`
 * centre, `--:` right), then rows; the outer pipes optional, `\|` a pipe inside a cell. Fenced code
 * is skipped when looking for a table. A table ends at a blank line or a line without a pipe.
 *
 * A cell's inline Markdown becomes plain text: `**bold**`, `*italic*`, `` `code` ``, links and
 * images (their text), backslash escapes and character references. A cell that is wholly bold or
 * italic is marked so in `emphasis`. Every pass over a cell is linear: no regular expression here
 * can backtrack over more than a token.
 */
import type { Align, DataGrid, IoResult, ReadLimits } from './data.ts';
import { deadline, done, fail, limitsWith } from './data.ts';
import { decodeEntities } from './html.ts';
import { displayWidth } from '../scan.ts';
import { columnKinds } from './values.ts';

/** A line's cells: outer pipes dropped, split at pipes not escaped with `\`. The raw text of each, trimmed. */
export function splitPipeRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let from = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 92 /* \ */) {
      i++;
      continue;
    }
    if (c === 124 /* | */) {
      cells.push(t.slice(from, i).trim());
      from = i + 1;
    }
  }
  cells.push(t.slice(from).trim());
  return cells;
}

/** Whether a pipe occurs not escaped. */
function hasPipe(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 92) i++;
    else if (c === 124) return true;
  }
  return false;
}

/** The alignments of a delimiter row, or null when the line is not one. */
export function delimiterRow(line: string): Array<Align | null> | null {
  if (!/^[\s|:-]+$/.test(line) || !line.includes('-')) return null;
  const cells = splitPipeRow(line);
  const out: Array<Align | null> = [];
  for (const c of cells) {
    const m = /^(:?)-+(:?)$/.exec(c);
    if (!m) return null;
    out.push(m[1] && m[2] ? 'c' : m[2] ? 'r' : m[1] ? 'l' : null);
  }
  // one column needs a pipe somewhere, or a line of dashes would be a heading's underline
  if (out.length === 1 && !line.includes('|')) return null;
  return out;
}

const ESCAPABLE = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');

/**
 * A cell's inline Markdown as plain text, and whether all of it is bold or italic. Backslash
 * escapes undone, character references decoded, code spans' text kept as it is, `[text](url)` and
 * `![alt](src)` as their text, `<br>` a space, other tags dropped, emphasis markers removed.
 */
export function inlineText(md: string): { text: string; bold: boolean; italic: boolean } {
  let t = md.trim();
  let bold = false;
  let italic = false;
  // whole-cell emphasis: ***x***, **x**, __x__, *x*, _x_
  for (;;) {
    if (t.length >= 4 && ((t.startsWith('**') && t.endsWith('**')) || (t.startsWith('__') && t.endsWith('__'))) && !/^[*_]{2}\s/.test(t) && !/\s[*_]{2}$/.test(t)) {
      bold = true;
      t = t.slice(2, -2);
      continue;
    }
    if (t.length >= 2 && ((t.startsWith('*') && t.endsWith('*')) || (t.startsWith('_') && t.endsWith('_'))) && !/^[*_]\s/.test(t) && !/\s[*_]$/.test(t) && t.length > 2) {
      italic = true;
      t = t.slice(1, -1);
      continue;
    }
    break;
  }
  const out: string[] = [];
  let i = 0;
  const n = t.length;
  while (i < n) {
    const c = t[i]!;
    if (c === '\\' && i + 1 < n && ESCAPABLE.has(t[i + 1]!)) {
      out.push(t[i + 1]!);
      i += 2;
      continue;
    }
    if (c === '`') {
      // a code span: a run of backticks to the same run
      let k = i;
      while (k < n && t[k] === '`') k++;
      const fence = t.slice(i, k);
      const close = t.indexOf(fence, k);
      if (close < 0) {
        out.push(fence);
        i = k;
        continue;
      }
      out.push(t.slice(k, close).trim());
      i = close + fence.length;
      continue;
    }
    if (c === '!' && t[i + 1] === '[') {
      i++;
      continue; // an image: its alt text, as a link's text
    }
    if (c === '[') {
      // [text](url): the text; scanned without nesting, stopping at the next `[`
      let k = i + 1;
      while (k < n && t[k] !== ']' && t[k] !== '[') k++;
      if (k < n && t[k] === ']' && t[k + 1] === '(') {
        let e = k + 2;
        while (e < n && t[e] !== ')' && t[e] !== '(' && t[e] !== '[') e++;
        if (e < n && t[e] === ')') {
          out.push(inlineText(t.slice(i + 1, k)).text);
          i = e + 1;
          continue;
        }
      }
      out.push('[');
      i++;
      continue;
    }
    if (c === '<') {
      // a tag: <br> is a space, others go; an autolink <http://…> keeps its address
      let k = i + 1;
      while (k < n && t[k] !== '>' && t[k] !== '<') k++;
      if (k < n && t[k] === '>') {
        const inner = t.slice(i + 1, k);
        if (/^br\s*\/?$/i.test(inner)) out.push(' ');
        else if (/^[a-z][a-z0-9+.-]*:\S*$/i.test(inner) || /^[^\s@<>]+@[^\s@<>]+$/.test(inner)) out.push(inner);
        else if (!/^\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?$/i.test(inner)) out.push(t.slice(i, k + 1));
        i = k + 1;
        continue;
      }
      out.push('<');
      i++;
      continue;
    }
    if (c === '*' || c === '_') {
      // an emphasis run: dropped when it opens (non-blank after) or closes (non-blank before); `_` inside a word is a character
      let k = i;
      while (k < n && t[k] === c) k++;
      const before = i > 0 ? t[i - 1]! : ' ';
      const after = k < n ? t[k]! : ' ';
      const word = (x: string): boolean => /[\p{L}\p{N}]/u.test(x);
      const opens = !/\s/.test(after);
      const closes = !/\s/.test(before);
      if (c === '_' && word(before) && word(after)) out.push(t.slice(i, k));
      else if (!opens && !closes) out.push(t.slice(i, k));
      i = k;
      continue;
    }
    if (c === '&') {
      const semi = t.slice(i, i + 34).indexOf(';');
      if (semi > 0) {
        out.push(decodeEntities(t.slice(i, i + semi + 1)));
        i += semi + 1;
        continue;
      }
    }
    out.push(c);
    i++;
  }
  return { text: out.join('').replace(/\s+/g, ' ').trim(), bold, italic };
}

export interface MarkdownTableOptions {
  /** Which table of the text (0-based). Default 0. */
  index?: number;
  limits?: Partial<ReadLimits>;
}

/** A pipe table of Markdown text as a DataGrid: one header row, the alignments, emphasis. */
export function readMarkdownTable(text: string, o: MarkdownTableOptions = {}): IoResult<DataGrid & { tables: number }> {
  try {
    const L = limitsWith(o.limits);
    if (text.length > L.maxBytes) return fail(`the text is larger than ${L.maxBytes} characters`);
    const clock = deadline(L.timeLimitMs);
    const lines = text.split(/\r\n|\r|\n/);
    const found: Array<{ head: string[]; align: Array<Align | null>; body: string[][] }> = [];
    let fence: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      if ((i & 4095) === 0 && clock.over()) return fail('the text took too long to read');
      const line = lines[i]!;
      const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (fence === null) fence = f[1]!;
        else if (f[1]!.startsWith(fence[0]!) && f[1]!.length >= fence.length) fence = null;
        continue;
      }
      if (fence !== null || /^ {4,}|^\t/.test(line) || !hasPipe(line)) continue;
      const next = lines[i + 1];
      if (next === undefined) continue;
      const align = delimiterRow(next);
      if (!align) continue;
      const head = splitPipeRow(line);
      if (head.length !== align.length) continue;
      if (align.length > L.maxColumns) return fail(`a table has more than ${L.maxColumns} columns`);
      const body: string[][] = [];
      let k = i + 2;
      for (; k < lines.length; k++) {
        const l = lines[k]!;
        if (l.trim() === '' || !hasPipe(l)) break;
        if (body.length >= L.maxRows) return fail(`a table has more than ${L.maxRows} rows`);
        // GitHub's rule: a row is cut or filled to the header's width
        const cells = splitPipeRow(l).slice(0, align.length);
        while (cells.length < align.length) cells.push('');
        body.push(cells);
      }
      found.push({ head, align, body });
      i = k - 1;
    }
    const index = o.index ?? 0;
    const t = found[index];
    if (!t) return fail(found.length === 0 ? 'the text has no pipe table' : `the text has ${found.length} table${found.length === 1 ? '' : 's'}, not ${index + 1}`);
    const columns = t.align.length;
    if ((t.body.length + 1) * columns > L.maxCells) return fail(`the table has more than ${L.maxCells} cells`);
    const raw = [t.head, ...t.body];
    const emphasis: string[][] = [];
    const rows: string[][] = [];
    for (const r of raw) {
      const er: string[] = [];
      const tr: string[] = [];
      for (const cell of r) {
        if (cell.length > L.maxCellLength) return fail(`a cell is longer than ${L.maxCellLength} characters`);
        const x = inlineText(cell);
        tr.push(x.text);
        er.push((x.bold ? 'b' : '') + (x.italic ? 'i' : ''));
      }
      rows.push(tr);
      emphasis.push(er);
    }
    const grid: DataGrid & { tables: number } = { rows, columns, spans: [], header: 1, align: t.align, kinds: columnKinds(rows, columns, 1), tables: found.length };
    if (emphasis.some((r) => r.some((e) => e !== ''))) grid.emphasis = emphasis;
    return done(grid, found.length > 1 ? [`the text has ${found.length} tables: table ${index + 1} is read`] : []);
  } catch (e) {
    return fail(`the text could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** Plain text escaped for a Markdown table cell: the characters inline Markdown would read, and `|`. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<>|]/g, (c) => `\\${c}`);
}

export interface WriteMarkdownOptions {
  /** Cell text is plain and is escaped (default); false when it is Markdown already (export.ts writes it so). */
  escape?: boolean;
  /** Pad cells so that the pipes line up (default true). */
  pad?: boolean;
}

/**
 * A grid as a pipe table. The first row is the header (Markdown has exactly one: further header
 * rows are written as rows). Alignment from the grid's `align`, else right for a column of numbers.
 * Line breaks in a cell become `<br>`; spans cannot be written, so a merged cell's text stands in
 * its first slot. Whole-cell emphasis is written as `**…**` and `*…*` when cells are escaped.
 */
export function writeMarkdown(g: DataGrid, o: WriteMarkdownOptions = {}): string {
  const escape = o.escape ?? true;
  const pad = o.pad ?? true;
  const cols = Math.max(1, g.columns);
  const cell = (r: number, c: number): string => {
    let t = (g.rows[r]?.[c] ?? '').trim();
    if (escape) {
      t = escapeMarkdown(t);
      const e = g.emphasis?.[r]?.[c] ?? '';
      if (t !== '' && e.includes('i')) t = `*${t}*`;
      if (t !== '' && e.includes('b')) t = `**${t}**`;
    } else t = t.replace(/(?<!\\)\|/g, '\\|');
    return t.replace(/\r\n|\r|\n/g, '<br>');
  };
  const rows = (g.rows.length > 0 ? g.rows : [[]]).map((_, r) => Array.from({ length: cols }, (_, c) => cell(r, c)));
  const align = Array.from({ length: cols }, (_, c) => g.align[c] ?? (g.kinds[c] === 'number' ? 'r' : null));
  const widths = Array.from({ length: cols }, (_, c) => (pad ? Math.max(3, ...rows.map((r) => displayWidth(r[c]!))) : 3));
  const fit = (t: string, c: number): string => (pad ? t + ' '.repeat(Math.max(0, widths[c]! - displayWidth(t))) : t);
  const line = (cells: string[]): string => `| ${cells.map((t, c) => fit(t, c)).join(' | ')} |`;
  const rule = align.map((a, c) => {
    const w = widths[c]!;
    return a === 'c' ? `:${'-'.repeat(w - 2)}:` : a === 'r' ? `${'-'.repeat(w - 1)}:` : a === 'l' ? `:${'-'.repeat(w - 1)}` : '-'.repeat(w);
  });
  return [line(rows[0]!), `| ${rule.join(' | ')} |`, ...rows.slice(1).map(line)].join('\n') + '\n';
}
