/**
 * MetaPost's terminal output read for its errors (graphics/session.ts): where each one is (the file
 * open when it happened, by the parentheses MetaPost prints, and the `l.N` line of its context),
 * its message, what MetaPost showed just before it (`>> …`), and its help text.
 *
 * The files are named as the worker's module opened them (`/job/p/…` for the project's,
 * `/job/t/…` for the trees', `/job/o/…` outside), which `fileOf` turns back into the session's
 * names. Parentheses inside an error's context and help are the source's, not files: they are
 * skipped until the blank line that ends the help.
 */

export interface MpError {
  message: string;
  /** What MetaPost showed before the error (`>> foo.bar`), and its help text. */
  detail: string;
  /** The module's path of the file being read, if any. */
  path: string | null;
  line: number | null;
  /** The text of the line up to the error, as the context showed it. */
  before: string | null;
  severity: 'error' | 'warning';
}

/** A name MetaPost printed after `(`: a path, up to a space or a bracket. */
const OPENED = /^\(([^\s()[\]{}]+)/;

export function parseMpTerminal(text: string): MpError[] {
  const lines = text.split(/\r?\n/);
  const files: string[] = [];
  const out: MpError[] = [];
  let shown: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('! ')) {
      const message = line.slice(2).replace(/\.$/, '');
      let at: number | null = null;
      let before: string | null = null;
      let j = i + 1;
      // the context, down to the line of the file (l.N), if MetaPost shows one
      for (; j < lines.length && lines[j] !== ''; j++) {
        const m = /^l\.(\d+) (.*)$/.exec(lines[j]!);
        if (m) {
          at = Number(m[1]);
          before = m[2]!.replace(/^\.\.\./, '');
          j += 2;
          break;
        }
      }
      // the help, up to a blank line
      const help: string[] = [];
      for (; j < lines.length && lines[j] !== ''; j++) help.push(lines[j]!.trim());
      const detail = [...shown, ...(help.length ? [help.join(' ')] : [])].join('\n');
      out.push({ message, detail, path: files.at(-1) ?? null, line: at, before, severity: 'error' });
      shown = [];
      i = j;
      continue;
    }
    if (line.startsWith('>> ')) {
      shown.push(line.slice(3));
      continue;
    }
    shown = [];
    const warn = /^(?:Warning|MetaPost warning): (.*)$/.exec(line);
    if (warn) out.push({ message: warn[1]!, detail: '', path: files.at(-1) ?? null, line: null, before: null, severity: 'warning' });
    for (let k = 0; k < line.length; k++) {
      const c = line[k];
      if (c === '(') {
        const m = OPENED.exec(line.slice(k));
        if (m) {
          files.push(m[1]!);
          k += m[0].length - 1;
        } else files.push('');
      } else if (c === ')') files.pop();
    }
  }
  return out;
}

/** Where a module path is: a project file (`figs/a.mp`), a tree file, or a file outside the project. */
export function fileOf(path: string | null): { project: string } | { other: string } | null {
  if (!path) return null;
  if (path.startsWith('/job/p/')) return { project: path.slice('/job/p/'.length) };
  if (path.startsWith('/job/t/')) return { other: path.slice(path.indexOf('/', '/job/t/'.length) + 1) };
  if (path.startsWith('/job/o/')) return { other: path.slice('/job/o'.length) };
  return { other: path };
}
