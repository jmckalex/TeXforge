/**
 * A TeX input for the word count (handover/project-tools.md; shared/project-tools-api.ts
 * `readInput`): a file named by `\input` or `\include` that the page's `fs.read` cannot give,
 * because it is outside the project (a full path, a `../` name, a link out of the project).
 *
 * The outside rule (docs/11 §3, outside.ts): by default the documents read outside the project,
 * and so does the word count; with the user's `outsideFiles: ask` only under the project's
 * grants, and otherwise the answer is `refused` (never a question: the word count says in its
 * table what it did not count). Read only, a regular file of at most 8 MB. Outside the project
 * only a TeX source by its name (`.tex`, `.sty`, `.bbl`…): the page cannot use this to read a key
 * or a password file that no TeX document would input.
 */

import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { READ_INPUT_MAX_BYTES, type ReadInputReply } from '../../shared/project-tools-api.ts';
import { decodeText } from '../../shared/text-format.ts';
import { isWithin } from '../paths.ts';

/** What TeX inputs as source text, by name: the only files read outside the project. */
export const INPUT_EXTENSIONS = /\.(tex|ltx|latex|sty|cls|clo|def|bbl|tikz|pgf)$/i;

export interface ReadInputRule {
  /** The project's real root. */
  root: string;
  /** The user's `outsideFiles` is `allow` (the default). */
  readsOutside: boolean;
  /** Whether the project's grants cover a path (outside.ts `OutsideGrants.covers`). */
  covers(p: string): boolean;
}

/** The name the page sent, checked: a relative (posix) name or a full path, as `resolveInclude` makes them. */
export function inputPath(root: string, raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096 || raw.includes('\0')) return null;
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, ...raw.split('/'));
}

export async function readInput(rule: ReadInputRule, raw: unknown): Promise<ReadInputReply> {
  const abs = inputPath(rule.root, raw);
  if (abs === null) throw new Error('refused: not a file name');
  // the rule before the disk: in ask mode a path outside without a grant is not even looked at
  const allowed = (p: string): boolean => rule.readsOutside || rule.covers(p);
  if (!isWithin(rule.root, abs) && !allowed(abs)) return { kind: 'refused', reason: 'outside' };
  let real: string;
  try {
    real = await realpath(abs);
  } catch {
    return { kind: 'missing' };
  }
  if (!isWithin(rule.root, real)) {
    if (!allowed(abs) && !allowed(real)) return { kind: 'refused', reason: 'outside' };
    if (!INPUT_EXTENSIONS.test(real) || !INPUT_EXTENSIONS.test(abs)) return { kind: 'refused', reason: 'not-text' };
  }
  const st = await stat(real).catch(() => null);
  if (!st) return { kind: 'missing' };
  if (!st.isFile()) return { kind: 'refused', reason: 'not-text' };
  if (st.size > READ_INPUT_MAX_BYTES) return { kind: 'refused', reason: 'too-large' };
  const bytes = await readFile(real).catch(() => null);
  if (!bytes) return { kind: 'missing' };
  if (bytes.includes(0)) return { kind: 'refused', reason: 'not-text' };
  return { kind: 'text', text: decodeText(bytes).text };
}
