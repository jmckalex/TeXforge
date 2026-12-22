/**
 * A request to open a file (at a line), passed to TeXforge on its command line: the MCP server's
 * `open_in_app` (mcp/app-link.ts) starts the app's executable with these switches; Electron's
 * single-instance mechanism hands them to the running TeXforge (main.ts `second-instance`), or
 * the new process becomes TeXforge and opens the file itself.
 */
import path from 'node:path';

export const OPEN_SWITCH = '--texforge-open';
export const LINE_SWITCH = '--texforge-line';
/** The project the file belongs to, opened if no window has it (else the file's folder is). */
export const PROJECT_SWITCH = '--texforge-project';

/** The file and line asked for, checked: an absolute path, and a line from 1 (or null). Null: no request. */
export function openRequestOf(argv: readonly string[]): { file: string; line: number | null; root: string | null } | null {
  let file: string | null = null;
  let line: number | null = null;
  let root: string | null = null;
  for (const a of argv) {
    if (a.startsWith(`${OPEN_SWITCH}=`)) file = a.slice(OPEN_SWITCH.length + 1);
    else if (a.startsWith(`${PROJECT_SWITCH}=`)) {
      const r = a.slice(PROJECT_SWITCH.length + 1);
      if (r.length <= 4096 && !r.includes('\0') && path.isAbsolute(r)) root = path.resolve(r);
    }
    else if (a.startsWith(`${LINE_SWITCH}=`)) {
      const n = Number(a.slice(LINE_SWITCH.length + 1));
      if (Number.isInteger(n) && n >= 1 && n <= 10_000_000) line = n;
    }
  }
  if (!file || file.length > 4096 || file.includes('\0') || !path.isAbsolute(file)) return null;
  return { file: path.resolve(file), line, root };
}
