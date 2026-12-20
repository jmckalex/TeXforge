/**
 * What a tool's transcript says, as one-line diagnostics for the session (docs/05 §7: "a `.blg`'s
 * warnings, a failure"). BibTeX's `.blg`, makeindex's `.ilg`, biber's `.blg`.
 */

export interface ToolMessage {
  severity: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
}

export function formatMessage(m: ToolMessage): string {
  const where = m.file ? `${m.file}${m.line ? `:${m.line}` : ''}: ` : '';
  return `${m.severity}: ${where}${m.message}`;
}

/**
 * BibTeX: `Warning--…`, possibly followed by `--line N of file F`; an error is a line ending in
 * `---line N of file F`, `---while reading file F` or `---entry "x"` (the message may be on the
 * line before).
 */
export function parseBibtexLog(blg: string): ToolMessage[] {
  const out: ToolMessage[] = [];
  const lines = blg.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const w = /^Warning--(.*)$/.exec(l);
    if (w) {
      const m: ToolMessage = { severity: 'warning', message: w[1]! };
      const at = /^--line (\d+) of file (.+)$/.exec(lines[i + 1] ?? '');
      if (at) {
        m.line = Number(at[1]);
        m.file = at[2]!;
        i++;
      }
      out.push(m);
      continue;
    }
    // A capacity exceeded (`Sorry---you've exceeded BibTeX's function-call depth 100000`): fatal.
    const sorry = /^Sorry---(.*)$/.exec(l);
    if (sorry) {
      out.push({ severity: 'error', message: sorry[1]! });
      continue;
    }
    const e = /^(.*?)---(?:line (\d+) of file (.+)|while reading file (.+)|entry "([^"]*)")$/.exec(l);
    if (!e) continue;
    let message = e[1] || (lines[i - 1] ?? '');
    if (e[5] !== undefined) message = `${message} (entry "${e[5]}")`;
    const m: ToolMessage = { severity: 'error', message };
    if (e[2]) {
      m.line = Number(e[2]);
      m.file = e[3]!;
    } else if (e[4]) m.file = e[4];
    out.push(m);
  }
  return out;
}

/** makeindex: `!! Input index error (file = F, line = N):` or `## Warning (input = F, line = N; …):`, then `   -- message`. */
export function parseMakeindexLog(ilg: string): ToolMessage[] {
  const out: ToolMessage[] = [];
  const lines = ilg.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(!!|##) (.*?) \((?:file|input) = ([^,;]+), line = (\d+)[;)]/.exec(lines[i]!);
    if (!m) continue;
    const text = /^\s*-- (.*)$/.exec(lines[i + 1] ?? '');
    if (text) i++;
    out.push({ severity: m[1] === '!!' ? 'error' : 'warning', message: text ? text[1]! : m[2]!, file: m[3]!, line: Number(m[4]) });
  }
  return out;
}

/** biber: `[n] Module.pm:line> WARN - …` and `ERROR - …`. */
export function parseBiberLog(blg: string): ToolMessage[] {
  const out: ToolMessage[] = [];
  for (const l of blg.split(/\r?\n/)) {
    const m = /^\[\d+\] [^>]*> (WARN|ERROR) - (.*)$/.exec(l);
    if (m) out.push({ severity: m[1] === 'ERROR' ? 'error' : 'warning', message: m[2]! });
  }
  return out;
}
