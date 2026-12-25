/**
 * The names of the project that the side bar's own rules keep back (`ai.tools` is `own`, docs/27
 * §3). One rule, asked in two places: own-rules.ts before a call goes on to TeXforge's MCP server,
 * and that server for every file the TeX of a snippet opens (mcp/own-reading.ts). It answers at
 * once, as a disk source has to, and brings neither Electron nor the engine.
 */

import fs from 'node:fs';
import path from 'node:path';

import { isWithin } from '../paths.ts';

const BIB = /\.bib$/i;

export const partsOf = (p: string): string[] => p.split('/').filter((part) => part !== '' && part !== '.');

/** Whether a name begins with a dot, passing over the characters that some file systems pass over. */
export const isHidden = (name: string): boolean => name.replace(/\p{Default_Ignorable_Code_Point}/gu, '').startsWith('.');

/** What stands in the way of reading a path. */
export type Barred = 'dots' | 'hidden' | 'linked';

/** What stands in the way of reading `asked`, a name from the project folder at `rootReal` (its real path); null: nothing. */
export function barred(rootReal: string, asked: string): Barred | null {
  const parts = partsOf(asked);
  if (parts.includes('..')) return 'dots';
  if (parts.some(isHidden)) return 'hidden';
  // each link on the way is followed, and where it leads is judged: a linked folder may hold links
  let at = rootReal;
  for (const part of parts) {
    at = path.join(at, part);
    try {
      if (!fs.lstatSync(at).isSymbolicLink()) continue;
    } catch {
      return null; // not there: whoever reads says so
    }
    try {
      at = fs.realpathSync.native(at);
    } catch {
      return 'linked'; // a link that leads nowhere, or round
    }
    if (!isWithin(rootReal, at) || path.relative(rootReal, at).split(path.sep).some(isHidden)) return 'linked';
  }
  return null;
}

/**
 * The bibliography outside the project that `asked` leads to through a link, by its real path, or
 * null: the one thing beyond the project that the rules let be read by a name of the project.
 * Whether links may lead out at all (the user's “Files outside the project”) is the caller's to ask.
 */
export function outsideBib(rootReal: string, asked: string): string | null {
  const parts = partsOf(asked);
  if (!BIB.test(parts[parts.length - 1] ?? '') || parts.includes('..')) return null;
  try {
    const file = fs.realpathSync.native(path.join(rootReal, ...parts));
    return !isWithin(rootReal, file) && BIB.test(file) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}
