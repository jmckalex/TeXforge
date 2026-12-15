/**
 * Reading a TeX log written with `-file-line-error` and an unlimited `max_print_line`, as
 * `verify.ts` runs the native engines.
 */
import type { ExpectedError } from './manifest.ts';

export interface LogSummary {
  /** Pages in `Output written on … (N pages, …)`; 0 for "No pages of output." */
  pages: number | null;
  /** Every `file:line: message` error, in order, with the file made project-relative. */
  errors: ExpectedError[];
  /** TeX stopped with a fatal error (`Emergency stop`, `job aborted`, capacity exceeded). */
  fatal: boolean;
}

/** `./chapters/a.tex` → `chapters/a.tex`; an absolute path inside `root` likewise; others as they are. */
export function projectRelative(file: string, root?: string): string {
  if (root && file.startsWith(`${root}/`)) return file.slice(root.length + 1);
  return file.startsWith('./') ? file.slice(2) : file;
}

const ERROR_LINE = /^(.+?\.[A-Za-z0-9]+):(\d+): (.*)$/;
const OUTPUT_LINE = /^Output written on .*? \((\d+) pages?, \d+ bytes\)\.$/m;

export function summariseLog(log: string, root?: string): LogSummary {
  let pages: number | null = null;
  const out = OUTPUT_LINE.exec(log);
  if (out) pages = Number(out[1]);
  else if (/^No pages of output\.$/m.test(log) || /no output PDF file produced!$/m.test(log)) pages = 0;
  const errors: ExpectedError[] = [];
  for (const line of log.split(/\r?\n/)) {
    const m = ERROR_LINE.exec(line);
    if (!m) continue;
    const [, file, lineNo, message] = m as unknown as [string, string, string, string];
    // pdfTeX's closing notice after a fatal error is printed in the same form; it is not an error.
    if (message.trimStart().startsWith('==> Fatal error occurred')) continue;
    errors.push({ file: projectRelative(file, root), line: Number(lineNo), message: message.trimEnd() });
  }
  const fatal = /^\*\*\* \(/m.test(log) || /Emergency stop\.$/m.test(log) || /TeX capacity exceeded/.test(log);
  return { pages, errors, fatal };
}

export function formatError(e: ExpectedError): string {
  return `${e.file}:${e.line}: ${e.message}`;
}
