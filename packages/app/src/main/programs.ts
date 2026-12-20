/**
 * Allowing a project to run programs on this computer (docs/03 "Programs outside the sandbox",
 * docs/10 §6). The engines, BibTeX, TeXforge's own biber and makeindex are WebAssembly and need
 * nothing; the biber installed with TeX Live (a project's choice, `[build] biber = "native"`) and
 * `full` shell escape are native programs steered by the project's files, so a project that may
 * start them may run anything. One grant covers both, one question to the user.
 *
 * The grant is kept here, in main, in texdist's `FileGrantStore` (the store the shell-escape
 * design uses): a file in the user's settings directory, keyed by the project folder's real path
 * (symbolic links resolved), which refuses to live inside the project it grants. A moved or
 * copied project is another path and is not allowed. Nothing in a project can create a grant,
 * and the renderer can only ask main to ask the user (ipc.ts `project:request-trust`).
 */

import path from 'node:path';

import { FileGrantStore, nativeProgramsUnavailable, projectKey, type GrantStore } from '@texforge/texdist';
import type { BrowserWindow } from 'electron';

import { ask } from './prompt.ts';

export { projectKey };

/** The store, in the directory of the user settings file. */
export function programGrants(settingsFile: string): GrantStore {
  return new FileGrantStore(path.dirname(settingsFile));
}

/** What the confirmation says (the brief: plainly, and the default button is Don't Allow). */
export function programsQuestion(name: string, root: string): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
  return {
    message: `Allow “${name}” to run programs on this computer?`,
    detail:
      `Allowing lets this project’s files run programs on this computer with your own permissions: the biber installed on this computer, if the project is set to use it, ` +
      `and any command if it asks for full shell escape. Only allow projects whose source you trust.\n\n` +
      `${root}\n\n` +
      `TeXforge remembers this for this folder only, outside the project: a copy or a moved folder is not allowed. ` +
      `You can stop allowing it in the Project menu.`,
    buttons: ['Allow', 'Don’t Allow'],
    defaultId: 1,
    cancelId: 1,
  };
}

/**
 * What is said instead of the question where TeXforge starts no program installed on the computer
 * (Windows: texdist `nativeProgramsUnavailable`), or null where the question is asked.
 */
export function programsUnavailableNotice(platform: NodeJS.Platform = process.platform): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } | null {
  if (!nativeProgramsUnavailable(platform)) return null;
  return {
    message: 'TeXforge does not run programs installed on the computer on Windows yet.',
    detail:
      'The biber installed with TeX Live and the programs of full shell escape are not started on Windows, whatever a project is allowed. ' +
      'BibTeX, biber, makeindex, kpsewhich, latexminted and TikZ’s figures work: TeXforge runs them itself.',
    buttons: ['OK'],
    defaultId: 0,
    cancelId: 0,
  };
}

/** Ask, and on Allow store the grant. True if the project may now run programs. */
export async function askToAllowPrograms(grants: GrantStore, headless: boolean, win: BrowserWindow | null, project: { name: string; root: string }): Promise<boolean> {
  const unavailable = programsUnavailableNotice();
  if (unavailable) {
    await ask(headless, 'trust-programs', win, { type: 'info', ...unavailable });
    return false;
  }
  if (grants.isGranted(project.root)) return true;
  const answer = await ask(headless, 'trust-programs', win, { type: 'warning', ...programsQuestion(project.name, projectKey(project.root)) });
  if (answer !== 0) return false;
  grants.grant(project.root);
  return grants.isGranted(project.root);
}
