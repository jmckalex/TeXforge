/**
 * Tables a paper typesets from a data file (docs/25 §2.4, §4 "csvsimple and pgfplotstable data
 * files", stage 9): csvsimple's `\csvautotabular` family and `\csvreader`, pgfplotstable's
 * `\pgfplotstabletypeset` (with a file, a table read by `\pgfplotstableread`, or inline data).
 *
 * - `dataCommandsIn(paper)` finds each command with its file's path as written (TeX reads it
 *   relative to the main file's folder: `resolveDataPath`), its read options (separator, header,
 *   csvsimple's `respect …`, pgfplotstable's comment characters, columns) after the document's
 *   `\csvset`, `\csvstyle{every csv}` and `\pgfplotstableset` before it.
 * - `readDataFile(text, read)` reads the file as the package does: csvsimple's values grouped by
 *   braces (not quotes; one outer pair stripped), `%` a comment unless respected, lines of another
 *   length left out; pgfplotstable's `%` and `#` comment lines, whitespace or a character between
 *   columns, braces protecting, the header found as the package finds it.
 * - `convertDataCommand(paper, cmd, fileText)` gives the replacement that writes the table inline:
 *   the auto commands as csvsimple lays them out (`|l|…|` and `\hline`, or booktabs; longtable);
 *   `\csvreader` by filling its row template with each line's values (its table options, head and
 *   foot kept; `\ifcsvoddrow` and `\ifcsvstrcmp` decided); pgfplotstable with its column names and
 *   types. What it cannot carry faithfully (filters, line ranges, preprocessors, other conditionals,
 *   a tabularray table) is refused with the reason; what it changes (pgfplotstable's number
 *   formatting) is said in the notices.
 *
 * The cells of such files are TeX (csvsimple and pgfplotstable typeset them as they stand), so
 * they are written as they are, except the characters a `respect …` option makes literal, which
 * are escaped. Nothing here reads a file: the caller reads the path (inside its own confinement
 * rules) and passes the text. Nothing in the data file is used as a path.
 */
import type { Span } from '../scan.ts';
import { argAt, beginAt, commentEnd, csAt, csEnd, envEnd, groupEnd, lineCounter, skipSpaces, verbEnd } from '../scan.ts';
import type { Align, DataGrid, IoResult, ReadLimits } from './data.ts';
import { deadline, done, fail, limitsWith } from './data.ts';
import type { LatexPackage, TableStyle } from './latex.ts';
import { latexTable } from './latex.ts';
import { columnKinds, isPlainNumber } from './values.ts';

export type DataSeparator = 'comma' | 'semicolon' | 'pipe' | 'tab' | 'space' | 'colon' | 'braces' | 'ampersand';

export interface DataReadOptions {
  package: 'csvsimple' | 'pgfplotstable';
  separator: DataSeparator;
  /** csvsimple: true or false; pgfplotstable: 'auto' (`header=true`: a header when the first line has text), true (`has colnames`) or false. */
  header: boolean | 'auto';
  /** Characters a csvsimple `respect …` makes literal (escaped when written into a table). */
  respect: string;
  /** pgfplotstable: comment characters besides `%` and `#`. */
  commentChars: string;
  /** pgfplotstable: lines skipped at the top. */
  skipFirst: number;
  /** pgfplotstable: a text indicator (`"`), or ''. */
  textIndicator: string;
  /** pgfplotstable's inline data: rows end at `\\` rather than at line ends. */
  rowSepBackslash: boolean;
  /** csvsimple: the number of values a line must have (0: the first line's). */
  columnCount: number;
}

export interface DataFileCommand {
  package: 'csvsimple' | 'pgfplotstable';
  /** With its backslash and star: `\csvautobooktabular`, `\csvreader`, `\pgfplotstabletypeset`. */
  command: string;
  /** The command's whole text in the paper, arguments included. */
  from: number;
  to: number;
  line: number;
  /** The file as written (TeX reads it from the main file's folder), or null: inline data, a macro, a parameter. */
  path: string | null;
  /** Why there is no path. */
  why?: string;
  /** pgfplotstable's inline data, when the table is written in the command. */
  inline?: string;
  /** For `\pgfplotstabletypeset\macro`: the `\pgfplotstableread` that read it. */
  via?: Span;
  read: DataReadOptions;
  /** The options as key–value pairs, the document's settings before them first. */
  options: Array<{ key: string; value: string | null }>;
  /** `\csvreader`'s assignments and row template. */
  assignments?: string;
  template?: string;
  /** Whether the command writes a whole table (the auto commands, a `\csvreader` with `tabular=`, pgfplotstable) or rows inside one. */
  whole: boolean;
}

const AUTO = new Set(['csvautotabular', 'csvautobooktabular', 'csvautolongtable', 'csvautobooklongtable', 'csvautotabularray', 'csvautolongtabularray']);
const PGF = new Set(['pgfplotstabletypeset', 'pgfplotstabletypesetfile']);
const VERBATIM = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*', 'tcbverbatimwrite']);

/** Top-level comma-separated `key=value` pairs (brace-aware; keys' blanks collapsed, values' outer braces stripped). */
export function keyValues(s: string): Array<{ key: string; value: string | null }> {
  const out: Array<{ key: string; value: string | null }> = [];
  let depth = 0;
  let from = 0;
  const push = (part: string): void => {
    const eq = topLevelIndex(part, '=');
    const key = (eq < 0 ? part : part.slice(0, eq)).replace(/\s+/g, ' ').trim();
    if (key === '') return;
    out.push({ key, value: eq < 0 ? null : stripBraces(part.slice(eq + 1).trim()) });
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) {
      push(s.slice(from, i));
      from = i + 1;
    }
  }
  push(s.slice(from));
  return out;
}

function topLevelIndex(s: string, ch: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ch && depth === 0) return i;
  }
  return -1;
}

/** One pair of braces around the whole text removed, when they match each other. */
export function stripBraces(v: string): string {
  if (!v.startsWith('{') || !v.endsWith('}')) return v;
  return groupEnd(v, 0) === v.length ? v.slice(1, -1) : v;
}

const RESPECT: Readonly<Record<string, string>> = { tab: '\t', percent: '%', sharp: '#', dollar: '$', and: '&', backslash: '\\', underscore: '_', tilde: '~', circumflex: '^', leftbrace: '{', rightbrace: '}' };

const defaults = (pkg: DataReadOptions['package']): DataReadOptions => ({
  package: pkg,
  separator: pkg === 'csvsimple' ? 'comma' : 'space',
  header: pkg === 'csvsimple' ? true : 'auto',
  respect: '',
  commentChars: '',
  skipFirst: 0,
  textIndicator: '',
  rowSepBackslash: false,
  columnCount: 0,
});

/** The read options that key–value pairs set, over a starting set. */
function readOptionsOf(pairs: ReadonlyArray<{ key: string; value: string | null }>, start: DataReadOptions): DataReadOptions {
  const r = { ...start };
  const on = (v: string | null): boolean => v === null || v.trim() !== 'false';
  for (const { key, value } of pairs) {
    const v = value?.trim() ?? null;
    if (r.package === 'csvsimple') {
      if (key === 'separator' && v) {
        const sep = ({ comma: 'comma', semicolon: 'semicolon', pipe: 'pipe', tab: 'tab', space: 'space' } as Record<string, DataSeparator>)[v];
        if (sep) r.separator = sep;
        if (sep === 'tab' && !r.respect.includes('\t')) r.respect += '\t';
      } else if (key === 'head') r.header = on(v);
      else if (key === 'no head') r.header = false;
      else if (key === 'respect all') r.respect = Object.values(RESPECT).join('');
      else if (key === 'respect none') r.respect = '';
      else if (key.startsWith('respect ')) {
        const ch = RESPECT[key.slice(8)];
        if (ch) r.respect = on(v) ? (r.respect.includes(ch) ? r.respect : r.respect + ch) : r.respect.replace(ch, '');
      } else if (key === 'column count' && v && /^\d+$/.test(v)) r.columnCount = +v;
      else if (key === 'default') Object.assign(r, defaults('csvsimple'));
    } else {
      if (key === 'col sep' && v) {
        const sep = ({ space: 'space', tab: 'tab', comma: 'comma', semicolon: 'semicolon', colon: 'colon', braces: 'braces', '&': 'ampersand', ampersand: 'ampersand' } as Record<string, DataSeparator>)[v];
        if (sep) r.separator = sep;
      } else if (key === 'header' && v !== null) r.header = v === 'has colnames' ? true : v === 'false' ? false : 'auto';
      else if (key === 'header') r.header = 'auto';
      else if (key === 'comment chars' && v !== null) r.commentChars = keyValues(v).map((x) => x.key.replace(/^\\/, '')).join('');
      else if (key === 'skip first n' && v && /^\d+$/.test(v)) r.skipFirst = +v;
      else if (key === 'text indicator' && v !== null) r.textIndicator = v.slice(0, 1);
      else if (key === 'row sep' && v) r.rowSepBackslash = v === '\\\\';
    }
  }
  return r;
}

/** Where a data file's path leads from the main file's folder (POSIX, `.` and `..` resolved; an absolute path stays). Strings only: nothing is read. */
export function resolveDataPath(mainDir: string, path: string): string {
  const parts = (path.startsWith('/') ? path : `${mainDir.replace(/\/+$/, '')}/${path}`).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '' || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return `${path.startsWith('/') || mainDir.startsWith('/') ? '/' : ''}${out.join('/')}`;
}

/** A file argument's path: the text, unless it holds a macro or a parameter. */
function pathOf(arg: string): { path: string | null; why?: string } {
  const t = arg.trim();
  if (t === '') return { path: null, why: 'the file name is empty' };
  if (t.includes('#')) return { path: null, why: 'the file name is a macro\u2019s parameter' };
  if (/\\(?!string\b)[A-Za-z@]/.test(t)) return { path: null, why: 'the file name is made by a macro' };
  return { path: t.replace(/\{|\}/g, '') };
}

/** After optional `[…]` groups at i (skipping blanks): the groups' inner texts and the index after. */
function optionals(s: string, i: number, max: number): { opts: string[]; end: number } {
  const opts: string[] = [];
  let k = i;
  for (let n = 0; n < max; n++) {
    const at = skipSpaces(s, k);
    if (s[at] !== '[') break;
    const a = argAt(s, at);
    if (!a) break;
    opts.push(s.slice(a.inner.from, a.inner.to));
    k = a.span.to;
  }
  return { opts, end: k };
}

/** A mandatory argument at i (after blanks): a `{…}` group's inner text, or a single control sequence. */
function mandatory(s: string, i: number): { text: string; span: Span; end: number } | null {
  const at = skipSpaces(s, i);
  if (s[at] === '{') {
    const a = argAt(s, at);
    return a ? { text: s.slice(a.inner.from, a.inner.to), span: a.inner, end: a.span.to } : null;
  }
  if (s[at] === '\\') {
    const name = csAt(s, at);
    if (name === null) return null;
    const e = csEnd(at, name);
    return { text: s.slice(at, e), span: { from: at, to: e }, end: e };
  }
  return null;
}

/** The data-file commands of a paper, in order, with the settings in force at each. */
export function dataCommandsIn(paper: string): DataFileCommand[] {
  const out: DataFileCommand[] = [];
  const lineOf = lineCounter(paper);
  let csvGlobal: Array<{ key: string; value: string | null }> = [];
  let pgfGlobal: Array<{ key: string; value: string | null }> = [];
  const reads = new Map<string, { text: string; options: Array<{ key: string; value: string | null }>; span: Span }>();
  const s = paper;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '%') {
      i = commentEnd(s, i);
      continue;
    }
    if (c !== '\\') continue;
    const name = csAt(s, i);
    if (name === null) continue;
    let after = csEnd(i, name);
    if (name === 'verb') {
      i = verbEnd(s, i) - 1;
      continue;
    }
    if (name === 'begin') {
      const b = beginAt(s, i);
      if (b && VERBATIM.has(b.name)) {
        const e = envEnd(s, b.name, b.after);
        i = e < 0 ? s.length : e + b.name.length + 5;
        continue;
      }
      i = after - 1;
      continue;
    }
    if (name === 'csvset' || name === 'pgfplotstableset') {
      const m = mandatory(s, after);
      if (m) {
        const kv = keyValues(m.text);
        if (name === 'csvset') csvGlobal = [...csvGlobal, ...kv];
        else pgfGlobal = [...pgfGlobal, ...kv];
        i = m.end - 1;
      }
      continue;
    }
    if (name === 'csvstyle') {
      // \csvstyle{every csv}{keys}: applied to every file after it
      const a = mandatory(s, after);
      const b = a ? mandatory(s, a.end) : null;
      if (a && b) {
        if (a.text.trim().replace(/\s+/g, ' ') === 'every csv') csvGlobal = [...csvGlobal, ...keyValues(b.text)];
        i = b.end - 1;
      }
      continue;
    }
    if (name === 'pgfplotstableread') {
      // \pgfplotstableread[opts]{file or data}\macro (or {\macro})
      const o = optionals(s, after, 1);
      const a = mandatory(s, o.end);
      const m = a ? mandatory(s, a.end) : null;
      if (a && m) {
        const macro = m.text.trim().replace(/^\{|\}$/g, '');
        reads.set(macro, { text: a.text, options: keyValues(o.opts[0] ?? ''), span: { from: i, to: m.end } });
        i = m.end - 1;
      }
      continue;
    }
    const star = s[after] === '*';
    if (AUTO.has(name) || name === 'csvreader' || PGF.has(name)) {
      if (star) after++;
      const o = optionals(s, after, 1);
      const a = mandatory(s, o.end);
      if (!a) continue;
      const own = keyValues(o.opts[0] ?? '');
      if (PGF.has(name)) {
        let options = [...pgfGlobal];
        let source = a.text;
        let via: Span | undefined;
        const viaRead = a.text.trim().startsWith('\\') ? reads.get(a.text.trim()) : undefined;
        if (viaRead) {
          options = [...options, ...viaRead.options];
          source = viaRead.text;
          via = viaRead.span;
        }
        options = [...options, ...own];
        const read = readOptionsOf(options, defaults('pgfplotstable'));
        const format = options.filter((x) => x.key === 'format').pop()?.value?.trim() ?? 'auto';
        const hasRowSep = read.rowSepBackslash ? source.includes('\\\\') : source.includes('\n');
        const cmd: DataFileCommand = {
          package: 'pgfplotstable', command: `\\${name}${star ? '*' : ''}`, from: i, to: a.end, line: lineOf(i), path: null, read, options, whole: true,
        };
        if (via) cmd.via = via;
        if (format === 'inline' || (format === 'auto' && hasRowSep)) {
          cmd.inline = source;
          cmd.why = 'the table is written in the command';
        } else if (a.text.trim().startsWith('\\') && !viaRead) {
          cmd.why = 'the table is a macro read elsewhere';
        } else {
          const p = pathOf(source);
          cmd.path = p.path;
          if (p.why) cmd.why = p.why;
        }
        out.push(cmd);
        i = a.end - 1;
        continue;
      }
      const options = [...csvGlobal, ...own];
      const read = readOptionsOf(options, defaults('csvsimple'));
      if (star && AUTO.has(name)) read.header = false;
      const p = pathOf(a.text);
      const cmd: DataFileCommand = {
        package: 'csvsimple', command: `\\${name}${star ? '*' : ''}`, from: i, to: a.end, line: lineOf(i), path: p.path, read, options, whole: AUTO.has(name),
      };
      if (p.why) cmd.why = p.why;
      let end = a.end;
      if (name === 'csvreader') {
        const as = mandatory(s, a.end);
        const tp = as ? mandatory(s, as.end) : null;
        if (!as || !tp) continue;
        cmd.assignments = as.text;
        cmd.template = tp.text;
        end = tp.end;
        cmd.whole = own.some((x) => /^(?:centered )?(?:tabular|longtable|tabbing|tabularray|long tabularray)$/.test(x.key) || /^(?:centered )?tabular\*?$/.test(x.key));
      } else if (name === 'csvautotabularray' || name === 'csvautolongtabularray') {
        // their optional table options after the file
        end = optionals(s, a.end, 2).end;
      }
      cmd.to = end;
      out.push(cmd);
      i = end - 1;
      continue;
    }
    i = after - 1;
  }
  return out;
}

// ---------------------------------------------------------------- reading the files

export interface DataTable {
  /** The header's cells, when there is a header. */
  header: string[] | null;
  rows: string[][];
  columns: number;
}

/** Logical lines of a csvsimple file: physical lines joined while braces are open, `%` comments cut (unless respected), blank lines skipped. */
function texLines(text: string, comments: boolean, braces: boolean, L: ReadLimits): IoResult<string[]> {
  const out: string[] = [];
  const physical = text.split(/\r\n|\r|\n/);
  let pending = '';
  let depth = 0;
  const clock = deadline(L.timeLimitMs);
  for (let n = 0; n < physical.length; n++) {
    if ((n & 4095) === 0 && clock.over()) return fail('the file took too long to read');
    let line = physical[n]!;
    if (comments) {
      for (let k = 0; k < line.length; k++) {
        if (line[k] === '\\') k++;
        else if (line[k] === '%') {
          line = line.slice(0, k);
          break;
        }
      }
    }
    if (braces)
      for (let k = 0; k < line.length; k++) {
        const c = line[k];
        if (c === '\\') k++;
        else if (c === '{') depth++;
        else if (c === '}') depth = Math.max(0, depth - 1);
      }
    pending = pending === '' ? line : `${pending} ${line}`;
    if (pending.length > L.maxCellLength * 4 + 1024) return fail(`a line is longer than the limit (${L.maxCellLength * 4 + 1024} characters)`);
    if (depth > 0) continue;
    if (pending.trim() !== '') {
      if (out.length >= L.maxRows + 1) return fail(`the file has more than ${L.maxRows} rows`);
      out.push(pending);
    }
    pending = '';
  }
  if (pending.trim() !== '') out.push(pending);
  return done(out);
}

/** A line's values: split at the separator outside braces (runs of blanks for `space`), each trimmed and one outer brace pair stripped (kept when it protects `&` or `\\`). */
function texFields(line: string, sep: DataSeparator, braces: boolean): string[] {
  const out: string[] = [];
  const ch = sep === 'comma' ? ',' : sep === 'semicolon' ? ';' : sep === 'pipe' ? '|' : sep === 'tab' ? '\t' : sep === 'colon' ? ':' : sep === 'ampersand' ? '&' : ' ';
  const clean = (v: string): string => {
    const t = v.trim();
    const inner = stripBraces(t);
    return inner !== t && !/(?<!\\)&/.test(inner) && !inner.includes('\\\\') ? inner.trim() : t;
  };
  if (sep === 'braces') {
    // every value is a {…} group; blanks between are skipped
    for (let i = 0; i < line.length; ) {
      if (line[i] === '{') {
        const e = groupEnd(line, i);
        if (e < 0) {
          out.push(line.slice(i + 1).trim());
          break;
        }
        out.push(line.slice(i + 1, e - 1).trim());
        i = e;
      } else i++;
    }
    return out;
  }
  let depth = 0;
  let from = 0;
  const space = sep === 'space';
  const t = space ? line.trim() : line;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (braces && c === '{') depth++;
    else if (braces && c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (space ? c === ' ' || c === '\t' : c === ch)) {
      out.push(clean(t.slice(from, i)));
      if (space) while (t[i + 1] === ' ' || t[i + 1] === '\t') i++;
      from = i + 1;
    }
  }
  out.push(clean(t.slice(from)));
  return out;
}

const pgfNumber = (v: string): boolean => isPlainNumber(v) || /^[-+]?(?:nan|inf)$/i.test(v.trim());

/** A data file's text read as its package reads it. */
export function readDataFile(text: string, read: DataReadOptions, limits: Partial<ReadLimits> = {}): IoResult<DataTable> {
  try {
    const L = limitsWith(limits);
    if (text.length > L.maxBytes) return fail(`the file is larger than ${L.maxBytes} bytes`);
    const notices: string[] = [];
    const braces = !(read.respect.includes('{') || read.respect.includes('}'));
    let records: string[][];
    if (read.package === 'csvsimple') {
      const lines = texLines(text, !read.respect.includes('%'), braces, L);
      if (!lines.ok) return lines;
      records = lines.value.map((l) => texFields(l, read.separator, braces));
    } else {
      let body = text;
      if (read.skipFirst > 0) body = body.split(/\r\n|\r|\n/).slice(read.skipFirst).join('\n');
      const raw = read.rowSepBackslash ? body.split(/\\\\/) : body.split(/\r\n|\r|\n/);
      if (raw.length > L.maxRows + 1 + 10_000) return fail(`the file has more than ${L.maxRows} rows`);
      const comment = new Set(['%', '#', ...read.commentChars]);
      records = [];
      for (let line of raw) {
        // a comment character cuts the rest of the line
        for (let k = 0; k < line.length; k++) {
          if (line[k] === '\\') k++;
          else if (comment.has(line[k]!)) {
            line = line.slice(0, k);
            break;
          }
        }
        if (line.trim() === '') continue;
        if (records.length >= L.maxRows + 1) return fail(`the file has more than ${L.maxRows} rows`);
        if (read.textIndicator) {
          const q = read.textIndicator;
          const ch = read.separator === 'comma' ? ',' : read.separator === 'semicolon' ? ';' : read.separator === 'tab' ? '\t' : read.separator === 'colon' ? ':' : read.separator === 'ampersand' ? '&' : ' ';
          records.push(splitIndicated(line, ch, q));
        } else records.push(texFields(line, read.separator, true));
      }
    }
    for (const r of records) {
      if (r.length > L.maxColumns) return fail(`a line has more than ${L.maxColumns} values`);
      for (const v of r) if (v.length > L.maxCellLength) return fail(`a value is longer than ${L.maxCellLength} characters`);
    }
    if (records.length === 0) return done({ header: null, rows: [], columns: 0 }, ['the file has no data']);
    let header: string[] | null = null;
    if (read.header === true) header = records.shift()!;
    else if (read.header === 'auto' && records[0]!.some((v) => !pgfNumber(v))) header = records.shift()!;
    let columns = read.columnCount || header?.length || records[0]?.length || 0;
    if (read.package === 'csvsimple') {
      // csvsimple leaves out lines with another number of values (silently, by default)
      const before = records.length;
      records = records.filter((r) => r.length === columns);
      if (records.length < before) notices.push(`${before - records.length} line${before - records.length === 1 ? '' : 's'} with other than ${columns} values left out, as csvsimple does`);
    } else {
      columns = Math.max(columns, ...records.map((r) => r.length));
      records = records.map((r) => (r.length < columns ? [...r, ...Array.from({ length: columns - r.length }, () => '')] : r));
      if (header && header.length < columns) header = [...header, ...Array.from({ length: columns - header.length }, (_, k) => String(header!.length + k))];
    }
    if ((records.length + 1) * columns > L.maxCells) return fail(`the table has more than ${L.maxCells} cells`);
    return done({ header, rows: records, columns }, notices);
  } catch (e) {
    return fail(`the file could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** pgfplotstable's text indicator: a cell starting with it runs to its next single occurrence, doubled ones standing for one. */
function splitIndicated(line: string, sep: string, q: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  const space = sep === ' ';
  while (i <= n) {
    if (space) while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
    if (i >= n) break;
    let v = '';
    if (line[i] === q) {
      let j = i + 1;
      for (;;) {
        const k = line.indexOf(q, j);
        if (k < 0) {
          v += line.slice(j);
          j = n;
          break;
        }
        if (line[k + 1] === q) {
          v += line.slice(j, k + 1);
          j = k + 2;
          continue;
        }
        v += line.slice(j, k);
        j = k + 1;
        break;
      }
      i = j;
      while (i < n && !(space ? line[i] === ' ' || line[i] === '\t' : line[i] === sep)) i++;
    } else {
      const from = i;
      while (i < n && !(space ? line[i] === ' ' || line[i] === '\t' : line[i] === sep)) i++;
      v = line.slice(from, i).trim();
    }
    out.push(v);
    i++;
  }
  return out;
}

// ---------------------------------------------------------------- inline tables

export interface ConvertOptions {
  /** One step of indentation (default two spaces). */
  indent?: string;
  limits?: Partial<ReadLimits>;
}

export interface Conversion {
  /** The replacement of the command's text in the paper. */
  from: number;
  to: number;
  insert: string;
  packages: LatexPackage[];
}

const TEX_ESCAPES: Readonly<Record<string, string>> = { '%': '\\%', '#': '\\#', $: '\\$', '&': '\\&', '\\': '\\textbackslash{}', _: '\\_', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '{': '\\{', '}': '\\}', '\t': ' ' };

/** A value as TeX in the table: as it stands, the respected characters escaped. */
function cellTex(v: string, respect: string): string {
  if (respect === '') return v;
  let out = '';
  for (const ch of v) out += respect.includes(ch) ? (TEX_ESCAPES[ch] ?? ch) : ch;
  return out;
}

const ROMAN: ReadonlyArray<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
const roman = (n: number): string => {
  let out = '';
  let k = n;
  for (const [v, r] of ROMAN)
    while (k >= v) {
      out += r;
      k -= v;
    }
  return out;
};
let romans: Map<string, number> | null = null;
/** csvsimple's column macros `\csvcoli`, `\csvcolii`, …: the lower-case roman numeral → 0-based column. */
const romanIndex = (): Map<string, number> => (romans ??= new Map(Array.from({ length: 1000 }, (_, k) => [roman(k + 1), k])));

const REFUSED_CSV_KEYS = /^(?:filter|full filter|range|preprocessor|preprocessed file|collect data|tabularray|centered tabularray|long tabularray|autotabularray|autolongtabularray)/;

/** csvsimple's `\csvreader` written out: its row template filled with each line's values. */
function convertReader(cmd: DataFileCommand, data: DataTable, unit: string): IoResult<{ text: string; packages: LatexPackage[] }> {
  const notices: string[] = [];
  const get = (key: string): string | null => {
    const hit = cmd.options.filter((x) => x.key === key).pop();
    return hit ? (hit.value ?? '') : null;
  };
  // the macros that stand for columns
  const macros = new Map<string, number>();
  const names = data.header ?? [];
  const assign = (list: string): IoResult<null> => {
    for (const { key, value } of keyValues(list)) {
      if (!value) continue;
      const m = /^\\([A-Za-z@]+)$/.exec(value.trim());
      if (!m) continue;
      const k = /^\d+$/.test(key) ? +key - 1 : names.indexOf(key);
      if (k < 0) return fail(`the column ${key} is not in the file\u2019s header`);
      macros.set(m[1]!, k);
    }
    return done(null);
  };
  for (const { key, value } of cmd.options) if (key === 'column names' && value) {
    const r = assign(value);
    if (!r.ok) return r;
  }
  const r = assign(cmd.assignments ?? '');
  if (!r.ok) return r;
  if (get('head to column names') !== null && get('head to column names') !== 'false') {
    const prefix = get('head to column names prefix') ?? '';
    names.forEach((n, k) => {
      if (/^[A-Za-z]+$/.test(`${prefix}${n}`)) macros.set(`${prefix}${n}`, k);
    });
  }
  const respect = cmd.read.respect;
  const fill = (tpl: string, values: string[], rowNo: number): IoResult<string> => {
    const out: string[] = [];
    for (let i = 0; i < tpl.length; ) {
      const c = tpl[i]!;
      if (c !== '\\') {
        let k = i + 1;
        while (k < tpl.length && tpl[k] !== '\\') k++;
        out.push(tpl.slice(i, k));
        i = k;
        continue;
      }
      const name = csAt(tpl, i);
      if (name === null) {
        out.push(c);
        i++;
        continue;
      }
      const after = csEnd(i, name);
      const col = name.startsWith('csvcol') ? (romanIndex().get(name.slice(6)) ?? -1) : (macros.get(name) ?? -1);
      if (col >= 0) {
        out.push(cellTex(values[col] ?? '', respect));
        i = after;
        // the control word ate the blanks after it, as TeX does (one is kept before `&` or `\\`,
        // where a cell's blanks are dropped anyway), and an empty group after it goes
        while (tpl[i] === ' ' || tpl[i] === '\t' || tpl[i] === '\n') i++;
        if (tpl.startsWith('{}', i)) i += 2;
        else if (i > after && (tpl[i] === '&' || tpl.startsWith('\\\\', i))) out.push(' ');
        continue;
      }
      if (name === 'csvlinetotablerow') {
        out.push(values.map((v) => cellTex(v, respect)).join(' & '));
        i = after;
        continue;
      }
      if (name === 'thecsvrow') {
        out.push(String(rowNo));
        i = after;
        continue;
      }
      if (name === 'ifcsvoddrow' || name === 'ifcsvstrcmp' || name === 'ifcsvnotstrcmp') {
        const n = name === 'ifcsvoddrow' ? 2 : 4;
        const args: string[] = [];
        let k = after;
        for (let a = 0; a < n; a++) {
          const m = mandatory(tpl, k);
          if (!m) return fail(`\\${name} without its arguments`);
          args.push(m.text);
          k = m.end;
        }
        let chosen: string;
        if (name === 'ifcsvoddrow') chosen = rowNo % 2 === 1 ? args[0]! : args[1]!;
        else {
          const a = fill(args[0]!, values, rowNo);
          const b = fill(args[1]!, values, rowNo);
          if (!a.ok) return a;
          if (!b.ok) return b;
          const same = a.value.trim() === b.value.trim();
          chosen = (name === 'ifcsvstrcmp') === same ? args[2]! : args[3]!;
        }
        const f = fill(chosen, values, rowNo);
        if (!f.ok) return f;
        out.push(f.value);
        i = k;
        continue;
      }
      if (/^(?:ifcsv|csvfilter|csvif|ifcsvfirstrow|csvdel|csvexpval|csvexpnot|csvcollectn|csvloop|csvreader)/.test(name)) return fail(`the row template uses \\${name}, which the conversion does not decide`);
      out.push(tpl.slice(i, after));
      i = after;
    }
    return done(out.join(''));
  };
  const tableKey = cmd.options.find((x) => /^(?:centered )?(?:tabular\*?|longtable|tabbing)$/.test(x.key));
  const env = tableKey ? (tableKey.key.endsWith('longtable') ? 'longtable' : tableKey.key.endsWith('tabbing') ? 'tabbing' : tableKey.key.replace(/^centered /, '')) : null;
  const centered = tableKey?.key.startsWith('centered ') || get('table centered') === '' || get('table centered') === 'true';
  const lateAfter = get('late after line') ?? (env ? '\\\\' : '');
  const lateFirst = get('late after first line');
  const lateLast = get('late after last line') ?? '';
  const beforeLine = get('before line') ?? '';
  const afterLine = get('after line') ?? '';
  const rows: string[] = [];
  for (let k = 0; k < data.rows.length; k++) {
    const f = fill(cmd.template ?? '', data.rows[k]!, k + 1);
    if (!f.ok) return f;
    rows.push(`${beforeLine}${f.value.trim()}${afterLine}`);
  }
  const lines: string[] = [];
  const inner = env ? unit : '';
  rows.forEach((row, k) => {
    const sep = k === rows.length - 1 ? lateLast : k === 0 && lateFirst !== null ? lateFirst : lateAfter;
    lines.push(`${inner}${row}${sep ? ` ${sep}` : ''}`.trimEnd());
  });
  if (!env) {
    if (get('table head') !== null || get('table foot') !== null) notices.push('table head and foot are kept only with a table option');
    return done({ text: lines.join('\n'), packages: [] }, notices);
  }
  const head = get('table head');
  const foot = get('table foot');
  const before = get('before table');
  const after = get('after table');
  const spec = tableKey!.value ?? '';
  const out: string[] = [];
  if (centered) out.push('\\begin{center}');
  if (before) out.push(before.trim());
  out.push(env === 'tabbing' ? '\\begin{tabbing}' : `\\begin{${env}}{${spec}}`);
  if (head) out.push(`${unit}${head.trim()}`);
  out.push(...lines);
  if (foot) out.push(`${unit}${foot.trim()}`);
  out.push(`\\end{${env}}`);
  if (after) out.push(after.trim());
  if (centered) out.push('\\end{center}');
  const packages: LatexPackage[] = [];
  if (env === 'longtable') packages.push({ name: 'longtable' });
  const all = out.join('\n');
  if (/\\(?:toprule|midrule|bottomrule)\b/.test(all)) packages.push({ name: 'booktabs' });
  return done({ text: all, packages }, notices);
}

/**
 * The replacement that writes a data-file command's table inline, given the file's text (or its
 * inline data). The whole-table commands become a table (in the command's own place); a
 * `\csvreader` inside a table becomes its rows.
 */
export function convertDataCommand(cmd: DataFileCommand, fileText: string | null, o: ConvertOptions = {}): IoResult<Conversion> {
  try {
    const unit = o.indent ?? '  ';
    const text = cmd.inline ?? fileText;
    if (text === null) return fail(cmd.why ?? 'the data file was not given');
    const notices: string[] = [];
    if (cmd.package === 'csvsimple') {
      const refused = cmd.options.find((x) => REFUSED_CSV_KEYS.test(x.key));
      if (refused) return fail(`the option \u201c${refused.key}\u201d cannot be carried into a written table`);
      if (cmd.command.startsWith('\\csvautotabularray') || cmd.command.startsWith('\\csvautolongtabularray')) return fail('a tabularray table: written tables of that kind come with stage 7');
    }
    const data = readDataFile(text, cmd.read, o.limits);
    if (!data.ok) return data;
    notices.push(...data.notices);
    const d = data.value;
    if (cmd.package === 'csvsimple' && cmd.command.startsWith('\\csvreader')) {
      const r = convertReader(cmd, d, unit);
      if (!r.ok) return r;
      return done({ from: cmd.from, to: cmd.to, insert: r.value.text, packages: r.value.packages }, [...notices, ...r.notices]);
    }
    // a whole table, written by the writer
    const respect = cmd.read.respect;
    let header = d.header;
    let rows = d.rows;
    let columns = d.columns;
    let align: Array<Align | null> = Array.from({ length: columns }, () => (cmd.package === 'csvsimple' ? 'l' : 'c'));
    let style: TableStyle = 'plain';
    let env: 'tabular' | 'longtable' = 'tabular';
    if (cmd.package === 'csvsimple') {
      const base = cmd.command.replace(/\*$/, '');
      style = base.includes('book') ? 'booktabs' : 'ruled';
      env = base.includes('longtable') ? 'longtable' : 'tabular';
    } else {
      // pgfplotstable: columns chosen, their names and types; booktabs when its rows say so
      const opts = cmd.options;
      const names = header ?? Array.from({ length: columns }, (_, k) => String(k));
      const pick = opts.filter((x) => x.key === 'columns').pop()?.value;
      let order = Array.from({ length: columns }, (_, k) => k);
      if (pick) {
        order = [];
        for (const { key: raw } of keyValues(pick)) {
          const key = stripBraces(raw);
          const m = /^\[index\]\s*(\d+)$/.exec(key);
          const k = m ? +m[1]! : names.indexOf(key) >= 0 ? names.indexOf(key) : /^\d+$/.test(key) && !header ? +key : -1;
          if (k < 0 || k >= columns) return fail(`the column ${key} is not in the table`);
          order.push(k);
        }
      }
      const colName = (k: number): string | null => {
        for (const { key, value } of opts) {
          if (key !== `columns/${names[k]}/.style` || !value) continue;
          const n = keyValues(value).filter((x) => x.key === 'column name').pop();
          if (n) return n.value ?? '';
        }
        return null;
      };
      const colType = (k: number): Align | null | 'other' => {
        let found: Align | null | 'other' = null;
        for (const { key, value } of opts) {
          if ((key !== `columns/${names[k]}/.style` && key !== 'column type') || !value) continue;
          const t = key === 'column type' ? value : keyValues(value).filter((x) => x.key === 'column type').pop()?.value;
          if (t === undefined || t === null) continue;
          const v = stripBraces(t.trim());
          found = v === 'l' || v === 'c' || v === 'r' ? v : 'other';
        }
        return found;
      };
      // what is not carried: column styles beyond name and type, row styles beyond booktabs' rules, fonts and number formats
      const carried = (x: { key: string; value: string | null }): boolean => {
        if (/^columns\/.*\/\.style$/.test(x.key)) return keyValues(x.value ?? '').every((k) => k.key === 'column name' || k.key === 'column type' || k.key === 'string type');
        if (/^every (?:head|last) row\/\.style$/.test(x.key)) return keyValues(x.value ?? '').every((k) => (k.key === 'before row' || k.key === 'after row') && /^\s*\\(?:toprule|midrule|bottomrule)\s*$/.test(k.value ?? ''));
        return !/^(?:every .*\/\.style|font|fixed|sci|precision|dec sep align|zerofill|int detect|numeric type|assign column name|display columns)/.test(x.key);
      };
      if (opts.some((x) => /^every (?:head|last) row\/\.style$/.test(x.key) && /\\(?:toprule|midrule|bottomrule)\b/.test(x.value ?? ''))) style = 'booktabs';
      header = header ? order.map((k) => colName(k) ?? names[k]!) : order.some((k) => colName(k) !== null) ? order.map((k) => colName(k) ?? String(k)) : header;
      rows = rows.map((r) => order.map((k) => r[k] ?? ''));
      align = order.map((k) => {
        const t = colType(k);
        if (t === 'other') notices.push(`the column type of ${names[k]} is written as c`);
        return t === null || t === 'other' ? 'c' : t;
      });
      columns = order.length;
      if (rows.some((r) => r.some((v) => pgfNumber(v)))) notices.push('pgfplotstable formats numbers (\\pgfmathprintnumber); the written table has them as the file does');
      const lost = opts.filter((x) => !carried(x)).map((x) => x.key);
      if (lost.length > 0) notices.push(`not carried: ${[...new Set(lost)].join(', ')}`);
    }
    const all = header ? [header, ...rows] : rows;
    const grid: DataGrid = {
      rows: all.map((r) => r.map((v) => cellTex(v, respect))),
      columns,
      spans: [],
      header: header ? 1 : 0,
      align,
      kinds: columnKinds(all, columns, header ? 1 : 0),
    };
    if (grid.rows.length === 0) return fail('the file has no rows to write');
    const t = latexTable(grid, { style, env, cells: 'tex', indent: unit });
    if (cmd.via) notices.push('the \\pgfplotstableread that read the table stays; it may no longer be needed');
    return done({ from: cmd.from, to: cmd.to, insert: t.text, packages: t.packages }, notices);
  } catch (e) {
    return fail(`the table could not be written (${e instanceof Error ? e.message : String(e)})`);
  }
}
