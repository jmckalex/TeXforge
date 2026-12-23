/**
 * Reading a TeX log for the Log panel (docs/11 §5c): what each line is (an error and its
 * context, a warning, a bad box, TeXforge's own note), and which lines point at a source
 * position: `l.123` after an error, `./chapter.tex:45: …` (file:line:error style), `on input line
 * 45`, `in paragraph at lines 12--14`. The file of `l.123` and the others is the innermost file
 * TeX had open there, from the parentheses TeX writes around each file it reads.
 *
 * Pure: no DOM.
 */

export type LineKind = 'error' | 'warning' | 'box' | 'info' | 'note';

export interface LogLine {
  text: string;
  kind: LineKind;
  /** A project file and 1-based line this log line points at. */
  link?: { file: string; line: number };
}

/**
 * A path as TeX printed it, as a project file (relative to the root), or null when outside.
 * `folder`: that of a document typeset from a subfolder (docs/03), which TeX's names are from.
 */
export function projectFile(name: string, root: string | undefined, folder = ''): string | null {
  let n = name.replace(/^"|"$/g, '');
  if (n.startsWith('./')) n = n.slice(2);
  if (n.startsWith('/')) {
    if (!root) return null;
    const r = root.endsWith('/') ? root : `${root}/`;
    if (!n.startsWith(r)) return null;
    n = n.slice(r.length);
  } else if (folder && n) {
    const parts = folder.split('/');
    for (const s of n.split('/')) {
      if (s !== '..') parts.push(s);
      else if (parts.pop() === undefined) return null;
    }
    n = parts.join('/');
  }
  if (!n || n.split('/').includes('..')) return null;
  return n;
}

/** File names TeX opens: `(./main.tex`, `(/usr/…/article.cls`. */
const OPEN = /\((?:"([^"]+)"|((?:\.{0,2}\/|[A-Za-z]:\/)?[^()\s]+\.(?:tex|ltx|sty|cls|clo|cfg|def|fd|aux|toc|lof|lot|bbl|ind|out|nav|snm|vrb|w18|ldf|dtx|bib|map|enc)))/g;

/**
 * TeX's file stack through the log: for each line, the innermost file open at its start. A
 * parenthesis not around a file name still counts (TeX's own are balanced); error context lines
 * quote source text, whose parentheses are not TeX's.
 */
function filesByLine(lines: readonly string[]): Array<string | null> {
  const stack: string[] = [];
  const out: Array<string | null> = [];
  for (const line of lines) {
    out.push([...stack].reverse().find((s) => s !== '') ?? null);
    if (/^l\.\d+ /.test(line) || line.startsWith('! ')) continue;
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      if (ch === '(') {
        OPEN.lastIndex = i;
        const m = OPEN.exec(line);
        if (m && m.index === i) {
          stack.push(m[1] ?? m[2]!);
          i += m[0].length;
          continue;
        }
        stack.push('');
      } else if (ch === ')') stack.pop();
      i++;
    }
  }
  return out;
}

export function parseLog(text: string, root?: string, folder = ''): LogLine[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const files = filesByLine(lines);
  const out: LogLine[] = [];
  let block: LineKind | null = null;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!;
    let kind: LineKind = 'info';
    let link: LogLine['link'];
    const here = files[i];
    const fl = /^((?:\.\/|\/)?[^\s:()]+\.(?:tex|ltx|sty|cls|bib)):(\d+): /.exec(t);
    if (t.startsWith('[TeXforge')) kind = 'note';
    else if (fl) {
      kind = 'error';
      block = 'error';
      const f = projectFile(fl[1]!, root, folder);
      if (f) link = { file: f, line: Number(fl[2]) };
    } else if (t.startsWith('! ') || /^!\s*(pdfTeX|LuaTeX|XeTeX) error/.test(t) || /^(LaTeX|Package \S+|Class \S+) Error/.test(t)) {
      kind = 'error';
      block = 'error';
    } else if (/^(LaTeX|Package \S+|Class \S+)( Font)? Warning/.test(t) || /^(pdfTeX|LuaTeX) warning/.test(t)) {
      kind = 'warning';
      block = 'warning';
    } else if (/^(Over|Under)full \\[hv]box/.test(t)) {
      kind = 'box';
      block = 'box';
    } else if (t.trim() === '') {
      block = null;
    } else if (block === 'error' && (/^l\.\d+/.test(t) || /^[ ]/.test(t) || /^[^()[\]]/.test(t))) {
      kind = 'error';
    } else if (block === 'warning' && /^\(\S+\)\s/.test(t)) {
      kind = 'warning';
    } else if (block === 'box' && !/^[([<]/.test(t)) {
      kind = 'box';
    } else block = null;

    if (!link) {
      const l = /^l\.(\d+)\b/.exec(t);
      const onLine = /on input line (\d+)/.exec(t);
      const atLines = /at lines? (\d+)(?:--\d+)?/.exec(t);
      const n = l ? Number(l[1]) : onLine ? Number(onLine[1]) : atLines ? Number(atLines[1]) : 0;
      if (n > 0 && here) {
        const f = projectFile(here, root, folder);
        if (f) link = { file: f, line: n };
      }
    }
    out.push(link ? { text: t, kind, link } : { text: t, kind });
  }
  return out;
}

export type LogFilter = 'all' | 'errors' | 'warnings' | 'boxes';

export function passes(kind: LineKind, filter: LogFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'errors') return kind === 'error' || kind === 'note';
  if (filter === 'warnings') return kind === 'warning';
  return kind === 'box';
}

/** The lines of an error's context from a 1-based log line: up to the blank line after it. */
export function contextAt(text: string, line: number, max = 8): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = line - 1; i < lines.length && out.length < max; i++) {
    const l = lines[i]!;
    if (i > line - 1 && l.trim() === '') break;
    out.push(l);
  }
  return out;
}
