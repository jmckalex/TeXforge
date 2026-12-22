/**
 * A project's linked bibliography outside the project (the user setting `bib.treatLinkedAsProject`,
 * off by default; docs/11 §3): a `.bib` file in the project tree that is a symbolic link, or a
 * chain of them, to a regular `.bib` file outside the project. With the setting on, the .bib tools
 * treat such a file as one of the project's own: Find in Project's search lists it as a project
 * file (so Rename and Add Entry from DOI or arXiv… find it there), main's replace in a closed file
 * writes its target, and Rename's bibliographies call it inside the project.
 *
 * Opening and saving such a file through the link is the link rule's (paths.ts, `outsideFiles:
 * allow`), with this setting on or off.
 *
 * Every decision is made here, in main, from real paths resolved when it is asked: a link that now
 * leads elsewhere, to a file that is not a `.bib` file, or into the project, is judged as what it
 * is now. Not covered: a path the document names outside the project (`\bibliography{../refs}`, a
 * full path) unless it is the target of such a link in the project, a link to a folder, a `.bib`
 * file reached through a linked folder, any other kind of file, and everything in `outsideFiles:
 * ask` mode (links out of the project are then not followed at all).
 */

import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import type { ProjectLink } from './files.ts';
import { checkRelative, isWithin, linkPolicy } from './paths.ts';

const BIB = /\.bib$/i;

/**
 * The real path of the `.bib` file `rel` leads to, if `rel` is such a link in the project; else
 * null. `rootReal` must come from `resolveRoot`.
 */
export async function linkedOutsideBib(rootReal: string, rel: unknown): Promise<string | null> {
  if (linkPolicy() !== 'follow') return null;
  let parts: string[];
  try {
    parts = checkRelative(rel);
  } catch {
    return null;
  }
  const lexical = path.resolve(rootReal, ...parts);
  if (!isWithin(rootReal, lexical) || lexical === rootReal || !BIB.test(lexical)) return null;
  try {
    // the name itself is the link: its folders are the project's own (not reached through a link out)
    if (!(await lstat(lexical)).isSymbolicLink()) return null;
    const dir = await realpath(path.dirname(lexical));
    if (!isWithin(rootReal, dir)) return null;
    const real = await realpath(lexical);
    if (isWithin(rootReal, real) || !BIB.test(real)) return null;
    if (!(await stat(real)).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * The project's linked bibliographies outside it, by real path → project path, from the links the
 * listing found (files.ts `projectLinks`), each checked again here.
 */
export async function linkedOutsideBibs(rootReal: string, links: readonly ProjectLink[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const l of links) {
    if (l.dir || !BIB.test(l.rel)) continue;
    const real = await linkedOutsideBib(rootReal, l.rel);
    if (real !== null && !out.has(real)) out.set(real, l.rel);
  }
  return out;
}
