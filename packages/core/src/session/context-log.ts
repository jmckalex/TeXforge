/**
 * ConTeXt LMTX's log as diagnostics (docs/20-context.md §4). ConTeXt writes `category > message`
 * lines, and reports an error with the place it found it:
 *
 *   ! Undefined control sequence
 *   tex error       > tex error on line 5 in file ./doc.tex:
 *   <blank>
 *   <line 3.5>            TeX's context, then the source around the line:
 *    4     A second paragraph
 *    5 >>  \undefinedthing here.
 *   The control sequence at the end of the top line …    (TeX's help)
 *
 *   lua error       > lua error on line 4 in file ./doc.tex:
 *   <blank>
 *   token call, execute: [ctxlua]:2: attempt to perform arithmetic on a nil value
 *   stack traceback: …
 *
 * and, at the end of a run, `(\end occurred inside a group at level N)` and the like, which have no
 * place. ConTeXt stops at its first error, so a run has at most one error with a place.
 *
 * File names are as the engine opened them: relative to the working directory (`./doc.tex`), or
 * under /p, or the project folder's host path. A file in the TeX trees is not the project's: such
 * a diagnostic has no file.
 */
import type { Diagnostic, FileId } from '@texforge/protocol';

/** The project's FileId for a name ConTeXt printed, or null for a file outside the project. */
export function contextFileId(name: string, root: string | null): FileId | null {
  let p = name.trim().replace(/^"(.*)"$/, '$1');
  if (p.startsWith('/p/')) p = p.slice(3);
  else if (root && (p === root || p.startsWith(root.endsWith('/') ? root : root + '/'))) p = p.slice(root.length).replace(/^\/+/, '');
  else if (p.startsWith('/')) return null;
  const parts: string[] = [];
  for (const s of p.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(s);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

const CATEGORY = /^(\S.*?)\s+>\s(.*)$/;
const PLACE = /^(tex|lua|mp|metapost)\s+error\s+on\s+line\s+(\d+)\s+in\s+file\s+(.+?):\s*(.*)$/;
const LISTING = /^\s*\d+\s+(>>\s)?/;

/**
 * The diagnostics in a ConTeXt log (latin-1 or UTF-8 text). `root` is the project folder's host
 * path when the engine ran there (files outside the project), else null.
 */
export function contextDiagnostics(log: string, root: string | null = null): Diagnostic[] {
  const lines = log.split(/\r?\n/);
  const out: Diagnostic[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const c = CATEGORY.exec(line);
    const place = c && /error$/.test(c[1]!.trim()) ? PLACE.exec(c[2]!.trim()) : null;
    if (place) {
      const kind = place[1]!;
      // TeX's message is the `! …` line before; Lua's the first line after the blank.
      let message = place[4]!.trim();
      if (kind === 'tex') {
        for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
          const m = /^!\s*(.*)$/.exec(lines[k]!);
          if (m) {
            message = m[1]!.trim() + (message ? ` ${message}` : '');
            break;
          }
        }
      }
      let j = i + 1;
      while (j < lines.length && lines[j]!.trim() === '') j++;
      const context: string[] = [];
      const help: string[] = [];
      if (kind !== 'tex') {
        const first = lines[j]?.trim() ?? '';
        if (first && !message) message = first;
        else if (first) message = `${message} ${first}`.trim();
        j++;
      }
      // what follows: TeX's context, the listing, TeX's help (until a blank line or the next category line)
      let listed = false;
      for (; j < lines.length; j++) {
        const t = lines[j]!;
        if (CATEGORY.test(t) || /^!\s/.test(t)) break;
        if (LISTING.test(t) && /^\s*\d+\s/.test(t)) {
          listed = true;
          continue;
        }
        if (listed) {
          if (t.trim() === '') {
            if (help.length > 0) break;
            continue;
          }
          help.push(t.trim());
        } else if (t.trim() !== '' && !/^stack traceback:|^\s+\[/.test(t)) context.push(t.trim());
      }
      const file = contextFileId(place[3]!, root);
      const d: Diagnostic = {
        severity: 'error',
        kind: kind === 'tex' ? 'tex' : 'tool',
        message: kind === 'lua' ? `Lua error: ${message || 'see the log'}` : kind === 'tex' ? message || 'TeX error' : `MetaPost error: ${message || 'see the log'}`,
        fatal: true,
      };
      if (help.length > 0) d.help = help.join(' ');
      if (file) {
        d.file = file;
        d.line = Number(place[2]);
      }
      out.push(d);
      i = j - 1;
      continue;
    }
    const grp = /^\((\\end occurred .*)\)$/.exec(line.trim());
    if (grp) {
      out.push({ severity: 'warning', kind: 'tex', message: grp[1]!, help: 'A group or environment was opened and not closed before the end of the document: a missing } or \\stop….' });
      continue;
    }
    // Box warnings, as ConTeXt passes TeX's on: `Overfull \hbox (1.2pt too wide) in paragraph at lines 3--5`.
    // (TeX names the lines, not the file: no place is given.)
    const box = /^(Overfull|Underfull) \\([hv])box \((.*?)\)/.exec(line);
    if (box) out.push({ severity: 'warning', kind: 'box', message: `${box[1]} \\${box[2]}box (${box[3]})` });
  }
  return out;
}

/** The last lines of a run's terminal, for a diagnostic's `terminal` (Problems' details). */
export function terminalTail(lines: readonly string[], n = 12): string {
  return lines.slice(-n).join('\n');
}
