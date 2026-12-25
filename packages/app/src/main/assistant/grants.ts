/**
 * Each project's answer to "Allow an AI assistant to work in this project?" (docs/23 §8): asked
 * once, in main's own dialog, the first time an assistant connects to the project's window; kept
 * here, in `assistant-grants.json` beside the user settings, keyed by the project folder's real
 * path (a moved or copied project is asked again). Only main writes it, only after the user's
 * answer. Project Settings can make TeXforge forget an answer (withdrawing an Allow), never give one.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { projectKey } from '@texforge/texdist';
import type { BrowserWindow } from 'electron';

import { ask } from '../prompt.ts';

export const ASSISTANT_GRANTS_FILE = 'assistant-grants.json';

export type AssistantAnswer = 'allow' | 'deny';

interface Entry {
  answer: AssistantAnswer;
  at: string;
  /** What the assistant called itself when the question was asked. */
  client?: string;
}

const within = (p: string, dir: string): boolean => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export class AssistantGrants {
  readonly file: string;
  readonly #changed = new Set<() => void>();

  constructor(dir: string) {
    this.file = path.join(dir, ASSISTANT_GRANTS_FILE);
  }

  #read(): Record<string, Entry> {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { projects?: Record<string, unknown> };
      const out: Record<string, Entry> = {};
      for (const [root, e] of Object.entries(raw.projects ?? {})) {
        const x = e as Partial<Entry> | null;
        if (!path.isAbsolute(root) || !x || (x.answer !== 'allow' && x.answer !== 'deny')) continue;
        out[root] = { answer: x.answer, at: typeof x.at === 'string' ? x.at : '', ...(typeof x.client === 'string' ? { client: x.client.slice(0, 60) } : {}) };
      }
      return out;
    } catch {
      return {};
    }
  }

  #write(all: Record<string, Entry>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // a new file of a name not known before, made here and nowhere else: never one already there,
    // and never through a link put in its place
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const c = fs.constants;
    const fd = fs.openSync(tmp, c.O_WRONLY | c.O_CREAT | c.O_EXCL | (c.O_NOFOLLOW ?? 0), 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ version: 1, projects: all }, null, 1) + '\n');
    } catch (e) {
      fs.closeSync(fd);
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    fs.closeSync(fd);
    try {
      fs.renameSync(tmp, this.file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    for (const f of this.#changed) f();
  }

  onChange(f: () => void): void {
    this.#changed.add(f);
  }

  /** The project's answer, or null if it was never asked (or the answer was forgotten). */
  answer(root: string): AssistantAnswer | null {
    return this.#read()[projectKey(root)]?.answer ?? null;
  }

  /** Main only, after the user answered main's question. */
  set(root: string, answer: AssistantAnswer, client: string): void {
    const key = projectKey(root);
    // a grants file inside the project would be the project's to write: never. Both sides in the
    // key's canonical form (links resolved; lower case on Windows), or a link or a letter's case
    // would hide it
    if (within(projectKey(path.resolve(this.file)), key)) throw new Error('refusing to keep an answer inside the project it is for');
    const all = this.#read();
    all[key] = { answer, at: new Date().toISOString(), client: client.slice(0, 60) };
    this.#write(all);
  }

  /** Forget the project's answer: the next assistant is asked again. True if there was one. */
  forget(root: string): boolean {
    const all = this.#read();
    const key = projectKey(root);
    if (!all[key]) return false;
    delete all[key];
    this.#write(all);
    return true;
  }
}

/**
 * What main asks (the default button is Don't Allow). For the AI side bar (docs/23 §9) the
 * question says what is true for it; the answer is the project's, for it and for others.
 */
export function consentQuestion(project: string, client: string, review: boolean, sideBar = false): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
  const rest =
    `${review ? 'Each edit is shown as a suggestion for you to accept or reject.' : 'Each edit appears at once and is one step of Edit → Undo.'} ` +
    `It cannot save, close, rename, delete or create files, or change settings or permissions. While it is connected the window says so, with Disconnect.\n\n`;
  return {
    message: sideBar ? `Allow the AI side bar to work in “${project}”?` : `Allow an AI assistant to work in “${project}”?`,
    detail: sideBar
      ? `If you allow it, the AI side bar can read the files of this project and those open in this window, including changes you have not saved, and what its documents read when they are typeset, see where the cursor and the selection are, ` +
        `typeset the project and look at its pages, and edit the text in the editor. What it reads goes to the model chosen in the side bar, and with it to whoever runs that model.\n\n` +
        rest +
        `TeXforge remembers your answer for this project folder, and it also counts for other AI assistants that connect to this window. You can withdraw it in Project Settings.`
      : `An assistant that calls itself “${client}” is asking to connect to this window through TeXforge’s MCP server.\n\n` +
        `If you allow it, it can read the files open in this window, including changes you have not saved, see where the cursor and the selection are, ` +
        `typeset with the window, and edit the text in the editor. ` +
        rest +
        `TeXforge remembers your answer for this project folder. You can withdraw it in Project Settings.`,
    buttons: ['Allow', 'Don’t Allow'],
    defaultId: 1,
    cancelId: 1,
  };
}

/**
 * Ask the user; their answer, or null if the window closed while the question was up (no answer:
 * nothing is to be kept, and the next assistant is asked again).
 */
export async function askConsent(headless: boolean, win: BrowserWindow, project: string, client: string, review: boolean, sideBar = false): Promise<AssistantAnswer | null> {
  const n = await ask(headless, 'assistant', win, { type: 'question', ...consentQuestion(project, client, review, sideBar) });
  if (win.isDestroyed()) return null;
  return n === 0 ? 'allow' : 'deny';
}
