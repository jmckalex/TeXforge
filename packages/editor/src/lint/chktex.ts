/**
 * ChkTeX's warnings in the editor (docs/09 §7 "Lint"): where each one is in the text, and the
 * fixes that are certain. Pure: no DOM, no state; lint/watch.ts runs the checks and draws them.
 *
 * ChkTeX reports a line (1-based), a column (1-based) and a length, both counted in bytes of the
 * line as it read it: UTF-8, with each tab expanded to the next multiple of `TabSize` (8 unless a
 * .chktexrc sets another). `rangeOfWarning` turns that into offsets in the editor's text.
 *
 * Fixes are offered only where the edit cannot be wrong, and each is worked out again from the
 * text at the moment it is applied (`fixAt`): when the text there is no longer what the warning
 * was about, there is no fix.
 */

import type { Text } from '@codemirror/state';

/** One warning as ChkTeX printed it (main/assist/chktex-run.ts parses its output). */
export interface LintWarning {
  /** ChkTeX's number for it (1–49), what `% chktex N` and the settings name. */
  code: number;
  kind: 'warning' | 'error' | 'message';
  line: number;
  /** 1-based, in bytes of the line with its tabs expanded. */
  column: number;
  /** In the same bytes. */
  length: number;
  message: string;
}

/** What the window asks main to check: the file's text as the editor holds it. */
export interface LintRequest {
  file: string;
  text: string;
}

/**
 * Main's answer. `ok`: the warnings (and ChkTeX's own complaints, about a .chktexrc it cannot
 * read); `off`: the setting is off; `unavailable`: no ChkTeX among the resources; `timeout` and
 * `error`: this check failed (the message says why); `superseded`: a newer check of the file
 * replaced this one before it ran.
 */
export type LintReply =
  | { status: 'ok'; warnings: LintWarning[]; notes: string[]; tabSize: number; ms: number }
  | { status: 'off' | 'unavailable' | 'superseded' }
  | { status: 'timeout' | 'error'; message: string };

/** A fix: its button's words, and the edit, as offsets in the text it was worked out for. */
export interface LintFix {
  id: string;
  title: string;
  changes: Array<{ from: number; to: number; insert: string }>;
}

const utf8Length = (cp: number): number => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);

/**
 * The offset in `line` of ChkTeX's 0-based byte column `target` (tabs expanded to `tabSize`); the
 * line's end when beyond it. A column inside a character's bytes or a tab's spaces is that
 * character's start, or with `after` its end (a range's end).
 */
export function offsetOfColumn(line: string, target: number, tabSize = 8, after = false): number {
  let col = 0;
  let i = 0;
  const tab = tabSize > 0 ? tabSize : 8;
  while (i < line.length) {
    if (col >= target) return i;
    const cp = line.codePointAt(i)!;
    const next = col + (cp === 9 ? tab - (col % tab) : utf8Length(cp));
    const len = cp > 0xffff ? 2 : 1;
    if (target < next) return after ? i + len : i;
    col = next;
    i += len;
  }
  return line.length;
}

/** Where a warning is in `doc`: offsets, clamped to its line; null when its line is not there. */
export function rangeOfWarning(doc: Text, w: LintWarning, tabSize = 8): { from: number; to: number } | null {
  if (w.line < 1 || w.line > doc.lines) return null;
  const line = doc.line(w.line);
  const start = Math.max(0, w.column - 1);
  const from = line.from + offsetOfColumn(line.text, start, tabSize);
  const to = line.from + offsetOfColumn(line.text, start + Math.max(0, w.length), tabSize, true);
  return { from, to: Math.max(from, to) };
}

const isBlank = (s: string): boolean => /^[ \t]+$/.test(s);

/** The run of spaces and tabs around [from, to) on its line, when [from, to) is blank. */
function blankRun(doc: Text, from: number, to: number): { from: number; to: number } | null {
  if (to <= from || !isBlank(doc.sliceString(from, to))) return null;
  const line = doc.lineAt(from);
  let a = from;
  let b = to;
  while (a > line.from && /[ \t]/.test(doc.sliceString(a - 1, a))) a--;
  while (b < line.to && /[ \t]/.test(doc.sliceString(b, b + 1))) b++;
  return { from: a, to: b };
}

/** The warnings with a fix (the others never get one). */
export const FIXABLE = new Set([2, 8, 11, 24, 26]);

/**
 * The fix for warning `code` (its message `message`) found at [from, to) of `doc` as it is now,
 * or null when the text there is not what such a warning is about:
 *
 *   2   a space before `\cite`, `\ref` and the like → `~`;
 *   8   a hyphen between two digits (a range: `1-5`) → `--` (other dashes may be meant);
 *   11  `...` → the command ChkTeX names (`\ldots`, `\cdots`), with `{}` when a letter, a space or
 *       the line's end follows, so that the space after it is not lost;
 *   24  a space before `\label`, `\index` and the like → nothing;
 *   26  spaces in front of punctuation → nothing.
 */
export function fixAt(doc: Text, code: number, message: string, from: number, to: number): LintFix | null {
  if (from < 0 || to > doc.length || to < from) return null;
  switch (code) {
    case 2: {
      const run = blankRun(doc, from, to);
      if (!run) return null;
      const after = doc.sliceString(run.to, run.to + 1);
      if (after !== '\\') return null;
      return { id: 'chktex-2', title: 'Replace the space with ~', changes: [{ ...run, insert: '~' }] };
    }
    case 8: {
      if (doc.sliceString(from, to) !== '-') return null;
      const before = doc.sliceString(from - 1, from);
      const after = doc.sliceString(to, to + 1);
      if (!/[0-9]/.test(before) || !/[0-9]/.test(after)) return null;
      return { id: 'chktex-8', title: 'Use -- for the range', changes: [{ from, to, insert: '--' }] };
    }
    case 11: {
      if (doc.sliceString(from, to) !== '...') return null;
      const cmd = /use (\\[a-zA-Z]+) to achieve an ellipsis/.exec(message)?.[1];
      if (!cmd) return null;
      const next = doc.sliceString(to, to + 1);
      const braces = next === '' || /[A-Za-z \t\n]/.test(next) ? '{}' : '';
      return { id: 'chktex-11', title: `Replace ... with ${cmd}`, changes: [{ from, to, insert: cmd + braces }] };
    }
    case 24:
    case 26: {
      const run = blankRun(doc, from, to);
      if (!run) return null;
      const line = doc.lineAt(run.from);
      if (run.from === line.from) return null;
      return { id: `chktex-${code}`, title: 'Delete the space', changes: [{ ...run, insert: '' }] };
    }
    default:
      return null;
  }
}

/** The message as Problems and the mark show it: ChkTeX's words and its number (what `% chktex N` takes). */
export function lintMessage(w: LintWarning): string {
  return `${w.message} (ChkTeX ${w.code})`;
}

/** Parse the settings' warnings (`lint.warnings`): `-N` leaves warning N out, `+N` turns on one ChkTeX leaves off. */
export function parseWarningList(s: string): { off: number[]; on: number[] } | null {
  const off: number[] = [];
  const on: number[] = [];
  const t = s.trim();
  if (t === '') return { off, on };
  for (const item of t.split(/[\s,]+/)) {
    if (item === '') continue;
    const m = /^([+-])(\d{1,2})$/.exec(item);
    if (!m) return null;
    const n = Number(m[2]);
    if (n < 1 || n > CHKTEX_LAST_WARNING) return null;
    (m[1] === '-' ? off : on).push(n);
  }
  return { off, on };
}

/** ChkTeX 1.7.9's last warning number (FindErrs.h: 49 messages after emMinFault). */
export const CHKTEX_LAST_WARNING = 49;
