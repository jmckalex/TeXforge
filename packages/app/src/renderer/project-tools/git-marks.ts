/**
 * Change marks from git (handover/project-tools.md; docs/11 §3 and §5): the active buffer's text
 * compared with HEAD's copy of the file, which main reads from the repository's objects itself
 * (main/project-tools/git/; no `git` is run). The line diff runs in the tools worker; its result
 * is mapped over the edits made meanwhile (packages/editor project-tools/changes.ts), so marks
 * move with the text and are replaced in place, never cleared first.
 *
 * HEAD is asked again every few seconds while the window has the focus, when it gets it, and
 * when files change on disk, with the blob already held: main answers `same` cheaply, or the new
 * copy after a commit or a checkout made elsewhere.
 */

import { projectTools as edit } from '@texforge/editor';

import type { TexforgeApi } from '../../shared/api.ts';
import type { GitHeadReply } from '../../shared/project-tools-api.ts';
import type { ToolsEditor } from './editor-access.ts';
import type { ToolsClient } from './tools-client.ts';

const DIFF_DELAY_MS = 180;
const POLL_MS = 2500;

type Base = { kind: 'text'; blob: string; commit: string; text: string } | { kind: 'none'; reason: string };

export class GitMarks {
  readonly #api: TexforgeApi;
  readonly #client: ToolsClient;
  readonly #editor: () => ToolsEditor | null;
  #enabled = true;
  #bases = new Map<string, Base>();
  #snapshot = 0;
  #diffTimer: ReturnType<typeof setTimeout> | null = null;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #asking = new Set<string>();
  /** Files whose buffers show marks (so that a `none` answer clears them). */
  #marked = new Set<string>();
  /** For tests: the last answer for each file, and diffs done. */
  readonly debug = { answers: new Map<string, string>(), diffs: 0, last: null as null | { file: string; hunks: number; base: number; text: number; dispatched: boolean } };

  constructor(api: TexforgeApi, client: ToolsClient, editor: () => ToolsEditor | null) {
    this.#api = api;
    this.#client = client;
    this.#editor = editor;
    window.addEventListener('focus', () => this.refresh());
    this.#pollTimer = setInterval(() => {
      if (document.hasFocus() && !document.hidden) this.refresh();
    }, POLL_MS);
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  /** View → Show Changes from Git. The gutter itself is added and removed by the controller. */
  setEnabled(on: boolean): void {
    if (on === this.#enabled) return;
    this.#enabled = on;
    this.#bases.clear();
    this.#marked.clear();
    if (on) this.refresh();
  }

  /** A new project: nothing held is valid any more. */
  reset(): void {
    this.#bases.clear();
    this.#marked.clear();
  }

  /** The active buffer changed (switched to, or opened). */
  activeChanged(): void {
    this.refresh();
  }

  /** The active buffer's text changed. */
  textChanged(): void {
    if (!this.#enabled) return;
    if (this.#diffTimer) clearTimeout(this.#diffTimer);
    this.#diffTimer = setTimeout(() => {
      this.#diffTimer = null;
      const file = this.#editor()?.active;
      if (file) void this.#diff(file);
    }, DIFF_DELAY_MS);
  }

  /** Ask main for HEAD's copy of the active file again (cheap when it has not changed). */
  refresh(): void {
    const file = this.#editor()?.active;
    if (!this.#enabled || !file || this.#asking.has(file)) return;
    void this.#ask(file);
  }

  dispose(): void {
    if (this.#pollTimer) clearInterval(this.#pollTimer);
    if (this.#diffTimer) clearTimeout(this.#diffTimer);
  }

  async #ask(file: string): Promise<void> {
    this.#asking.add(file);
    let reply: GitHeadReply;
    const held = this.#bases.get(file);
    try {
      reply = await this.#api.projectTools.gitHead(file, held?.kind === 'text' ? held.blob : undefined);
    } catch {
      reply = { kind: 'none', reason: 'error' };
    } finally {
      this.#asking.delete(file);
    }
    if (!this.#enabled) return;
    this.debug.answers.set(file, reply.kind === 'none' ? `none:${reply.reason}` : reply.kind);
    if (reply.kind === 'same') {
      // the first diff after the buffer was opened, if none ran yet
      if (!this.#marked.has(file)) void this.#diff(file);
      return;
    }
    if (reply.kind === 'none') {
      this.#bases.set(file, { kind: 'none', reason: reply.reason });
      if (this.#marked.delete(file)) this.#editor()?.dispatchTo(file, { effects: edit.clearChangeHunks.of(null) });
      return;
    }
    this.#bases.set(file, { kind: 'text', blob: reply.blob, commit: reply.commit, text: reply.text });
    await this.#diff(file);
  }

  async #diff(file: string): Promise<void> {
    const base = this.#bases.get(file);
    const editor = this.#editor();
    if (!editor || base?.kind !== 'text') return;
    const text = editor.textOf(file);
    if (text === null) return;
    const snapshot = ++this.#snapshot;
    editor.dispatchTo(file, { effects: edit.changeSnapshot.of(snapshot) });
    let hunks: edit.ChangeHunk[];
    try {
      hunks = await this.#client.diff(`${file}\0${base.blob}`, base.text, text);
    } catch {
      return;
    }
    if (!this.#enabled || this.#bases.get(file) !== base) return;
    this.debug.diffs++;
    this.#marked.add(file);
    const dispatched = this.#editor()?.dispatchTo(file, { effects: edit.setChangeHunks.of({ snapshot, hunks }) }) ?? false;
    this.debug.last = { file, hunks: hunks.length, base: base.text.length, text: text.length, dispatched };
  }
}
