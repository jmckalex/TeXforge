/**
 * The project window's side of a connected AI assistant (docs/23-mcp.md §8; main/assistant/
 * server.ts checks every request before it comes here, and asked the project's consent).
 *
 * - The indicator: while an assistant is connected, the status bar says so, with Disconnect (which
 *   also makes main forget the project's Allow: the next assistant is asked again).
 * - Reading: the open tabs, the one in front, the cursor and the selection, a buffer's text
 *   (unsaved changes included) with its version.
 * - Editing: replacements of a buffer's text, an insertion at the cursor, the selection replaced:
 *   resolved against the buffer as it is now (editor assistant-edit.ts) and refused when the text
 *   they replace changed since the assistant read it; made as one Undo step and highlighted a
 *   moment (outside-edit.ts, the path a picture window's Apply takes), or, with "review first",
 *   shown as a suggestion to accept or reject. Never a save, a close or a new file.
 * - The AI side bar's own server, while Settings say the side bar's tools are its own, reads and
 *   edits by the side bar's rules instead (ai/own-edits.ts, docs/27 §3).
 * - The window's own typesetting: the shown document's status, diagnostics and structure, a
 *   page's PDF objects (the MCP server draws the page), and SyncTeX through the window's session.
 */

import {
  ASSISTANT_EDIT_EVENT, cursorInsert, outsideEditSpec, outsideSuggestion, resolveReplacements, selectionReplace,
  type BufferNow, type OutsideChange, type Resolved,
} from '@texforge/editor';
import type { TransactionSpec } from '@codemirror/state';
import type { ClientMessage, Diagnostic, FileId, Page, PdfObject, SessionMessage, Status, Structure } from '@texforge/protocol';

import type { FileRead, TexforgeApi } from '../shared/api.ts';
import { SIDE_BAR_NAME, type AssistantAnswer, type AssistantRequest, type AssistantState } from '../shared/assistant-api.ts';
import { isOwnRequest, ownRequest, type Decision, type OwnRequest, type OwnSide, type Proposal } from './ai/own-edits.ts';
import { h } from './dom.ts';
import { fileBytes } from './edits.ts';
import type { Notice } from './notices.ts';

/** What the editor pane gives (TexEditorPane). */
export interface AssistantEditor {
  readonly active: FileId | null;
  tabs(): FileId[];
  buffers(): Array<{ file: FileId; version: number; dirty: boolean }>;
  outsideState(file: FileId): (Omit<BufferNow, 'lineNow'> & { dirty: boolean; lineNow(line: number, version: number): number | null }) | null;
  applyOutside(file: FileId, spec: TransactionSpec, flash?: ReadonlyArray<{ from: number; to: number }>): boolean;
  suggest(file: FileId, s: { id: number; changes: ReadonlyArray<{ from: number; to: number; insert: string; before?: true }> } | null, quietly?: boolean): boolean;
  offsetOfLine(file: FileId, line: number): number | null;
  lineNow(file: FileId, line: number, version: number | undefined): number;
  readOnlyShown?(): { key: string; name: string; shown: string } | null;
  /** The keyboard into the editor. */
  focus?(): void;
}

export interface AssistantHost {
  api: TexforgeApi;
  editor(): Partial<AssistantEditor> | null;
  /** The status bar, where the indicator goes. */
  bar: HTMLElement;
  notice(n: Notice): void;
  closeNotice(id: string): void;
  /** The shown document's session's messages, compacted (document-sessions.ts `snapshot`). */
  snapshot(): { doc: { main: FileId; engine: string }; messages: SessionMessage[] } | null;
  /** The diagnostics as the window shows them. */
  diagnostics(): readonly Diagnostic[];
  /** To the shown document's session. */
  send(m: ClientMessage): void;
  /** A request id of the shell's own. */
  nextId(): number;
  /** The newest epoch when the buffers last changed (shell `#epochAtChange`). */
  changeEpoch(): number;
  readFile(file: FileId): Promise<FileRead>;
  /** The AI side bar's part in the requests of its own server (ai/dock.ts); null while there is no side bar. */
  sideBar?(): OwnSide | null;
}

/** The most characters of a selection said in the state. */
const SELECTION_TEXT = 20_000;
/** A run at rest this long after the request, with no status since, counts as settled (ms): a change no run needed. */
const IDLE_MS = 1500;
const MAX_DIAGNOSTICS = 500;

type Answer = AssistantAnswer;
const ok = (result: unknown): Answer => ({ ok: true, result });
const no = (error: string): Answer => ({ ok: false, error });

/** How a suggestion ends; `stopped`: the side bar's, taken away; `closed`: its file was closed. */
type Ended = 'accepted' | 'rejected' | 'changed' | 'replaced' | 'closed' | 'stopped';

/** Why Accept changed nothing, as the user is told. */
const NO_LONGER = (file: FileId): string => `Nothing was changed: the text in ${file} is no longer as it was when the AI suggested its edit.`;
const PROGRAM_NOW = 'Nothing was changed: with what is there now, the edit would add a command that runs a program.';

/** The suggestion shown, waiting for Accept or Reject. */
interface Pending {
  id: number;
  /** The file it stands in, which Save As or a rename may change. */
  file: FileId;
  expects: string[];
  /** The answer of the AI side bar it is of; undefined: another assistant's. */
  turn: string | undefined;
  decide(d: Ended): void;
  /** Its file has another name now. */
  moved(file: FileId): void;
}

export class AssistantLink {
  readonly #h: AssistantHost;
  readonly #indicator: HTMLElement;
  readonly #label: HTMLElement;
  #clients: string[] = [];
  /** The newest status the shown session sent, and when. */
  #status: Status | null = null;
  #statusAt = 0;
  readonly #statusWaiters = new Set<() => void>();
  readonly #replies = new Map<number, (m: SessionMessage) => void>();
  readonly #resourceWaiters = new Set<(m: Extract<SessionMessage, { type: 'resources' }>) => void>();
  #suggestionId = 0;
  #pending: Pending | null = null;

  constructor(host: AssistantHost) {
    this.#h = host;
    this.#label = h('span', { class: 'assistant-label' });
    const disconnect = h('button', { type: 'button', class: 'assistant-disconnect', 'data-testid': 'assistant-disconnect', title: 'Disconnect and forget: let every assistant connected to this window go, and forget this project’s Allow, so that TeXforge asks again the next time an assistant connects' }, 'Disconnect');
    disconnect.addEventListener('click', () => host.api.assistant.disconnect());
    this.#indicator = h('span', { class: 'sf sf-assistant', 'data-testid': 'assistant-indicator', role: 'status' }, h('span', { class: 'assistant-dot', 'aria-hidden': 'true' }), this.#label, disconnect);
    this.#indicator.hidden = true;
    host.bar.append(this.#indicator);
    host.api.on('assistant-state', (s) => this.#state(s));
    host.api.on('assistant-request', (r) => void this.#answer(r));
    // Disconnect, a withdrawn answer, a switch off: the AI may not work in the project any more,
    // so the side bar's suggestion goes too
    host.api.on('ai-access', (access) => {
      if (!access.ok && this.#pending?.turn !== undefined) this.#pending.decide('rejected');
    });
  }

  #state(s: AssistantState): void {
    this.#clients = s.clients;
    const n = s.clients.length;
    this.#indicator.hidden = n === 0;
    this.#indicator.setAttribute('data-clients', String(n));
    this.#label.textContent = n === 0 ? '' : n === 1 ? `${s.clients[0]} connected` : `${n} assistants connected`;
    const who = n === 1 && s.clients[0] === SIDE_BAR_NAME ? `The ${SIDE_BAR_NAME} is connected to this window` : `An AI assistant is connected to this window (${s.clients.join(', ')})`;
    this.#indicator.title = n === 0 ? '' : `${who}: it can read the open files and edit them. Each edit is one step of Edit → Undo.`;
    // (the side bar's stays: its server ends when it is idle, and Accept needs none)
    if (n === 0 && this.#pending && this.#pending.turn === undefined) this.#pending.decide('rejected');
  }

  /**
   * Take away a suggestion of the side bar's that waits: at a new conversation and another project,
   * and, of the answer `turn` only, when that answer is stopped or ends with an error.
   */
  withdraw(turn?: string): void {
    const p = this.#pending;
    if (p?.turn !== undefined && (turn === undefined || p.turn === turn)) p.decide('stopped');
  }

  /** A tab was closed, or its file renamed: a suggestion there goes with it, or goes on under the new name. */
  tabsChanged(): void {
    const p = this.#pending;
    const ed = p && this.#editor();
    if (!p || !ed || ed.outsideState(p.file)) return;
    const now = ed.tabs().find((f) => ed.outsideState(f)?.state.field(outsideSuggestion, false)?.id === p.id);
    if (now === undefined) p.decide('closed');
    else p.moved(now);
  }

  /**
   * A newer suggestion takes the place of the one that waits. If that was the side bar's, the user
   * is told: its line in the conversation may be long gone by, and says only that it was suggested.
   */
  #makeRoom(): void {
    const p = this.#pending;
    if (!p) return;
    p.decide('replaced');
    if (p.turn !== undefined) this.#h.notice({ id: 'assistant-replaced', tone: 'info', text: `A newer suggestion has replaced the one in ${p.file}. Nothing was changed there.`, timeoutMs: 15_000 });
  }

  /** Accept changed nothing: the user is told why, in a notice that goes by itself. */
  #notMade(text: string): void {
    this.#h.notice({ id: 'assistant-not-made', tone: 'warning', text, timeoutMs: 15_000 });
  }

  /** A session message (before the panes see it). True when it was the answer to a question of this link's own. */
  receive(m: SessionMessage): boolean {
    if (m.type === 'status') {
      this.#status = m;
      this.#statusAt = performance.now();
      for (const w of [...this.#statusWaiters]) w();
    } else if (m.type === 'resources') {
      for (const w of [...this.#resourceWaiters]) w(m);
    } else if ((m.type === 'forward' || m.type === 'inverse') && this.#replies.has(m.id)) {
      const r = this.#replies.get(m.id)!;
      this.#replies.delete(m.id);
      r(m);
      return true;
    }
    return false;
  }

  /** The shown document was switched: its status is another's. */
  documentSwitched(): void {
    this.#status = null;
  }

  async #answer(r: AssistantRequest): Promise<void> {
    let a: Answer;
    try {
      a = await this.#run(r);
    } catch (e) {
      a = no(`The window could not do it: ${(e as Error).message}`);
    }
    this.#h.api.assistant.answer(r.nonce, a);
  }

  #editor(): AssistantEditor | null {
    const ed = this.#h.editor();
    return ed && ed.outsideState && ed.applyOutside && ed.suggest && ed.buffers && ed.tabs ? (ed as AssistantEditor) : null;
  }

  async #run(r: AssistantRequest): Promise<Answer> {
    const ed = this.#editor();
    if (!ed) return no('The window’s editor is not ready.');
    // the side bar's own rules, while Settings say its tools are its own
    if (r.sideBar?.own && isOwnRequest(r)) return this.#own(ed, r, r.sideBar.turn);
    switch (r.op) {
      case 'state':
        return ok(this.#stateOf(ed, r.review));
      case 'read': {
        const file = r.file ?? ed.active;
        if (!file) return no('No file is in front in the window.');
        const b = ed.outsideState(file);
        if (!b) return no(`${file} is not open in the window.`);
        return ok({ file, version: b.version, unsaved: b.dirty, shown: file === ed.active, text: b.state.doc.toString(), lines: b.state.doc.lines });
      }
      case 'edit': {
        const b = ed.outsideState(r.file);
        if (!b) return no(`${r.file} is not open in TeXforge’s window: open it first (open_in_app), then read it.`);
        return this.#edit(ed, r.file, b, resolveReplacements(b, r.version, r.edits), r.review, r.timeoutMs, r.sideBar?.turn);
      }
      case 'insert':
      case 'replace-selection': {
        const file = ed.active;
        if (!file) return no('No file is in front in the window, so there is no cursor.');
        if (r.file !== undefined && r.file !== file) return no(`The cursor is in ${file}, not ${r.file}.`);
        const b = ed.outsideState(file);
        if (!b) return no('No file is in front in the window.');
        const res = r.op === 'insert' ? cursorInsert(b, r.text, r.version) : selectionReplace(b, r.text, r.expected, r.version);
        return this.#edit(ed, file, b, res, r.review, r.timeoutMs, r.sideBar?.turn);
      }
      case 'doc':
        return this.#doc(r.wait === true, r.timeoutMs ?? 120_000);
      case 'page':
        return this.#page(r.index);
      case 'forward':
        return this.#forward(ed, r.file, r.line);
      case 'inverse':
        return this.#inverse(r.page, r.x, r.y);
      case 'open':
        return no('Opening a file is main’s.');
    }
  }

  #stateOf(ed: AssistantEditor, review: boolean): unknown {
    const bufs = new Map(ed.buffers().map((b) => [b.file, b]));
    const front = ed.active;
    const tabs = ed.tabs().map((file) => {
      const b = bufs.get(file);
      return { file, shown: file === front, unsaved: b?.dirty ?? false, version: b?.version ?? 0 };
    });
    const out: Record<string, unknown> = { tabs, front };
    const ro = ed.readOnlyShown?.() ?? null;
    if (ro) out.front_read_only = `${ro.shown} (a file of the TeX installation, read-only)`;
    if (front) {
      const b = ed.outsideState(front);
      if (b) {
        const sel = b.state.selection.main;
        const where = (pos: number): { line: number; column: number } => {
          const l = b.state.doc.lineAt(pos);
          return { line: l.number, column: pos - l.from + 1 };
        };
        out.cursor = { file: front, ...where(sel.head) };
        if (!sel.empty) {
          const t = b.state.sliceDoc(sel.from, sel.to);
          out.selection = { file: front, from: where(sel.from), to: where(sel.to), text: t.length > SELECTION_TEXT ? t.slice(0, SELECTION_TEXT) : t, ...(t.length > SELECTION_TEXT ? { characters: t.length, text_cut: true } : {}) };
        } else out.selection = null;
        out.front_version = b.version;
      }
    }
    const snap = this.#h.snapshot();
    if (snap) out.document = { main: snap.doc.main, engine: snap.doc.engine };
    out.review_first = review;
    return out;
  }

  /** The side bar's own request, by its rules (ai/own-edits.ts); its reviews are shown here. */
  async #own(ed: AssistantEditor, r: OwnRequest, turn: string): Promise<Answer> {
    const side = this.#h.sideBar?.();
    if (!side) return no('Stopped by the user.');
    return ownRequest(side.host(turn), r, turn, (p, timeoutMs) => this.#propose(ed, side, turn, p, timeoutMs));
  }

  /** Make an edit, or show it for review; the answer says what happened, in words for the assistant. `turn`: the side bar's answer it is of. */
  async #edit(ed: AssistantEditor, file: FileId, b: NonNullable<ReturnType<AssistantEditor['outsideState']>>, res: Resolved, review: boolean, timeoutMs: number | undefined, turn: string | undefined): Promise<Answer> {
    if (!res.ok) return no(`Refused: ${res.reason}`);
    if (review) return this.#review(ed, file, res.changes, timeoutMs ?? 300_000, turn);
    const out = outsideEditSpec(b.state, res.changes, ASSISTANT_EDIT_EVENT);
    if (!out.ok) return no('Refused: the text changed while the edit was being made; read the buffer again.');
    if (!ed.applyOutside(file, out.spec, out.ranges)) return no(`${file} is no longer open.`);
    return ok(this.#made(ed, file, out.ranges, 'applied'));
  }

  #made(ed: AssistantEditor, file: FileId, ranges: ReadonlyArray<{ from: number; to: number }>, outcome: string): unknown {
    const now = ed.outsideState(file);
    if (!now) return { file, outcome };
    const doc = now.state.doc;
    const lines = ranges.map((g) => ({ from: doc.lineAt(Math.min(g.from, doc.length)).number, to: doc.lineAt(Math.min(g.to, doc.length)).number }));
    return { file, outcome, version: now.version, unsaved: now.dirty, lines };
  }

  /** "Review first": the edit shown as a suggestion; made only on Accept, and only if the text it replaces is still there. */
  async #review(ed: AssistantEditor, file: FileId, changes: OutsideChange[], timeoutMs: number, turn: string | undefined): Promise<Answer> {
    this.#makeRoom();
    const id = ++this.#suggestionId;
    // for the side bar, whose line in the conversation says that the edit waits
    const tell = (waits: FileId | null): void => {
      if (turn !== undefined) this.#h.sideBar?.()?.reviewing(turn, waits);
    };
    const expects = changes.map((c) => c.expect ?? (ed.outsideState(file)?.state.sliceDoc(c.from, c.to) ?? ''));
    // the first text of a file that had none (an empty old): made only while it still has none
    const fills = changes[0]?.expect?.trim() === '' && changes[0].from === 0 && changes[0].to === ed.outsideState(file)?.state.doc.length;
    // where it stands, which Save As may change
    let now = file;
    let waiting = true;
    const shown = () => {
      const s = ed.outsideState(now)?.state.field(outsideSuggestion, false);
      return s?.id === id ? s : null;
    };
    const decision = new Promise<Ended>((resolve) => {
      this.#pending = {
        id, file, expects, turn,
        decide: (d) => {
          if (this.#pending?.id !== id) return;
          this.#pending = null;
          ed.suggest(now, null);
          this.#h.closeNotice('assistant-suggestion');
          resolve(d);
        },
        moved: (to) => {
          now = to;
          this.#pending!.file = to;
          if (waiting) tell(to);
          ask();
        },
      };
    });
    ed.suggest(file, { id, changes: changes.map((c) => ({ from: c.from, to: c.to, insert: c.insert })) });
    tell(file);
    let made: Array<{ from: number; to: number }> = [];
    const accept = (hadKeyboard?: boolean): void => {
      const p = this.#pending;
      if (!p || p.id !== id) return;
      const st = ed.outsideState(now);
      const s = shown();
      const there = st && s && !(fills && st.state.doc.toString().trim() !== '');
      const out = there ? outsideEditSpec(st.state, s.changes.map((c, i) => ({ ...c, expect: p.expects[i] })), ASSISTANT_EDIT_EVENT) : null;
      if (!out?.ok) {
        this.#notMade(NO_LONGER(now));
        p.decide('changed');
      } else {
        ed.suggest(now, null);
        ed.applyOutside(now, out.spec, out.ranges);
        made = out.ranges;
        p.decide('accepted');
      }
      if (hadKeyboard) ed.focus?.();
    };
    const reject = (hadKeyboard?: boolean): void => {
      if (this.#pending?.id !== id) return;
      this.#pending.decide('rejected');
      if (hadKeyboard) ed.focus?.();
    };
    // (shown anew, its file comes to the front, scrolled to it)
    const show = (): void => {
      const s = shown();
      if (s) ed.suggest(now, s);
    };
    const ask = (): void => this.#askAbout(turn !== undefined, now, accept, reject, turn === undefined ? undefined : show);
    ask();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const d = await Promise.race([decision, new Promise<'waiting'>((r) => (timer = setTimeout(() => r('waiting'), timeoutMs)))]);
    if (timer) clearTimeout(timer);
    waiting = false;
    tell(null);
    if (d === 'accepted') return ok({ ...(this.#made(ed, now, made, 'accepted by the user') as object) });
    if (d === 'waiting') return ok({ file: now, outcome: 'still waiting for the user: the suggestion is shown in the editor; read the buffer later to see whether it was accepted' });
    if (d === 'changed') return no('The user accepted, but the text the edit replaces had changed meanwhile, so nothing was made; read the buffer again.');
    if (d === 'replaced') return ok({ file: now, outcome: 'withdrawn: a newer suggestion took its place' });
    if (d === 'closed') return ok({ file: now, outcome: 'withdrawn: the user closed the file' });
    return ok({ file: now, outcome: 'rejected by the user: nothing was changed' });
  }

  /**
   * The side bar's own edit shown for review (ai/own-edits.ts `Proposal`): made on Accept, in the
   * side bar's way. The file on screen stays; Show brings the suggestion's.
   */
  #propose(ed: AssistantEditor, side: OwnSide, turn: string, p: Proposal, timeoutMs: number): Promise<Decision> {
    this.#makeRoom();
    const id = ++this.#suggestionId;
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // where it stands, which Save As may change
      let file = p.file;
      let waiting = true;
      const answer = (d: Decision): void => {
        clearTimeout(timer);
        waiting = false;
        side.reviewing(turn, null);
        resolve(d);
      };
      const end = (d: Decision): void => {
        if (this.#pending?.id !== id) return;
        this.#pending = null;
        ed.suggest(file, null);
        this.#h.closeNotice('assistant-suggestion');
        p.release();
        answer(d);
      };
      this.#pending = {
        id, file, expects: [], turn,
        decide: (how) => {
          if (how !== 'accepted') end({ how });
        },
        moved: (to) => {
          file = to;
          this.#pending!.file = to;
          if (waiting) side.reviewing(turn, to);
          ask();
        },
      };
      // where its changes are now: typing moves them
      const shown = () => {
        const s = ed.outsideState(file)?.state.field(outsideSuggestion, false);
        return s?.id === id ? s : null;
      };
      const accept = (hadKeyboard?: boolean): void => {
        if (this.#pending?.id !== id) return;
        const made = shown() ? p.accept() : 'changed';
        // (the editor cannot take them now: the suggestion stays for another try)
        if (made === 'busy') return;
        if (made === 'changed') {
          this.#notMade(NO_LONGER(file));
          end({ how: 'changed' });
        } else if ('refused' in made) {
          this.#notMade(PROGRAM_NOW);
          end({ how: 'refused', words: made.refused });
        } else end({ how: 'accepted', made });
        if (hadKeyboard) ed.focus?.();
      };
      const reject = (hadKeyboard?: boolean): void => {
        if (this.#pending?.id !== id) return;
        end({ how: 'rejected' });
        if (hadKeyboard) ed.focus?.();
      };
      const show = (): void => {
        const s = shown();
        // (shown anew, its file comes to the front, scrolled to it)
        if (s) ed.suggest(file, s);
      };
      const ask = (): void => this.#askAbout(true, file, accept, reject, show);
      if (!ed.suggest(file, { id, changes: p.changes }, true)) return end({ how: 'changed' });
      side.reviewing(turn, file);
      ask();
      // not decided in time, the request is answered and the suggestion stays
      timer = setTimeout(() => answer({ how: 'waiting' }), timeoutMs);
    });
  }

  /**
   * The notice of a suggestion: Accept, Reject, and for the side bar's `show`, which brings its file
   * to the front. Accept or Reject pressed with a key or by VoiceOver puts the keyboard into the
   * editor, since the button goes with the notice; a click leaves it where the user is writing.
   */
  #askAbout(sideBar: boolean, file: FileId, accept: (hadKeyboard?: boolean) => void, reject: (hadKeyboard?: boolean) => void, show?: () => void): void {
    // (a request that is not the side bar's is another assistant's)
    const who = sideBar ? `The ${SIDE_BAR_NAME}` : (this.#clients.find((c) => c !== SIDE_BAR_NAME) ?? 'The assistant');
    this.#h.notice({
      id: 'assistant-suggestion',
      tone: 'info',
      text: `${who} suggests an edit in ${file}.`,
      detail: 'Shown in the editor: struck-through text goes, the green text comes in.',
      sticky: true,
      actions: [
        { label: 'Accept', run: accept, closes: false, keepsKeyboard: true, testId: 'assistant-accept' },
        { label: 'Reject', run: reject, closes: false, keepsKeyboard: true, testId: 'assistant-reject' },
        ...(show ? [{ label: 'Show', run: show, closes: false, keepsKeyboard: true, testId: 'assistant-show' }] : []),
      ],
    });
  }

  // ---------------------------------------------------------------- the window's typesetting

  /** Until a run of the buffers as they are now has ended (or nothing needed one), or the time limit. */
  async #settle(timeoutMs: number): Promise<'settled' | 'failed' | 'timeout'> {
    const t0 = performance.now();
    const done = (): 'settled' | 'failed' | null => {
      const s = this.#status;
      if (!s || (s.phase !== 'settled' && s.phase !== 'failed')) return null;
      if (s.epoch > this.#h.changeEpoch()) return s.phase;
      // at rest, and no run came: the change needed none (a file the document does not read)
      const now = performance.now();
      return now - this.#statusAt > IDLE_MS && now - t0 > IDLE_MS ? s.phase : null;
    };
    const first = done();
    if (first) return first;
    return new Promise((resolve) => {
      const finish = (v: 'settled' | 'failed' | 'timeout'): void => {
        clearTimeout(limit);
        clearInterval(tick);
        this.#statusWaiters.delete(check);
        resolve(v);
      };
      const check = (): void => {
        const d = done();
        if (d) finish(d);
      };
      const limit = setTimeout(() => finish('timeout'), timeoutMs);
      const tick = setInterval(check, 250);
      this.#statusWaiters.add(check);
    });
  }

  async #doc(wait: boolean, timeoutMs: number): Promise<Answer> {
    const t0 = performance.now();
    const outcome = wait ? await this.#settle(timeoutMs) : this.#status?.phase === 'failed' ? 'failed' : this.#status?.phase === 'settled' ? 'settled' : 'busy';
    const snap = this.#h.snapshot();
    if (!snap) return wait ? no('The window has no document typeset yet.') : ok({ document: null, outcome });
    let structure: Structure | null = null;
    let status: Status | null = null;
    let total: number | null = null;
    let pages = 0;
    for (const m of snap.messages) {
      if (m.type === 'structure') structure = m;
      else if (m.type === 'status') status = m;
      else if (m.type === 'invalidated' && m.total !== undefined) total = m.total;
      else if (m.type === 'page') pages = Math.max(pages, m.index + 1);
    }
    if (status?.phase === 'settled' && status.total !== undefined) total = status.total;
    const ed = this.#editor();
    const diagnostics = this.#h.diagnostics().slice(0, MAX_DIAGNOSTICS).map((d) => (d.file && d.line !== undefined && ed ? { ...d, line: ed.lineNow(d.file, d.line, d.version) } : d));
    // A paper in a subfolder: the typesetting takes no unsaved change of a file outside its folder
    // but reads that one as saved (core session/paper-folder.ts); which of those it read have one.
    // (A name the document writes is in composed letters, the file list's may be in pieces.)
    const folder = snap.doc.main.slice(0, snap.doc.main.lastIndexOf('/') + 1).normalize('NFC');
    const read = new Set(structure?.inputs.map((f) => f.normalize('NFC')));
    const asSaved = folder ? (ed?.buffers() ?? []).filter((b) => b.dirty && read.has(b.file.normalize('NFC')) && !b.file.normalize('NFC').startsWith(folder)).map((b) => b.file) : [];
    return ok({
      document: snap.doc.main,
      engine: snap.doc.engine,
      outcome,
      ms: Math.round(performance.now() - t0),
      ...(status?.detail ? { detail: status.detail } : {}),
      phase: (this.#status ?? status)?.phase ?? null,
      pages: total ?? pages,
      diagnostics,
      ...(this.#h.diagnostics().length > MAX_DIAGNOSTICS ? { diagnostics_left_out: this.#h.diagnostics().length - MAX_DIAGNOSTICS } : {}),
      structure: structure ? { outline: structure.outline.slice(0, 1000), labels: structure.labels.slice(0, 3000), citations: structure.citations.slice(0, 3000), inputs: structure.inputs.slice(0, 1000) } : null,
      ...(asSaved.length > 0 ? { as_saved: asSaved } : {}),
    });
  }

  /** A page as its session sent it, and the shared objects it needs (by the epoch each came in); the MCP server draws it. */
  async #page(index: number): Promise<Answer> {
    const snap = this.#h.snapshot();
    if (!snap) return no('The window has no document typeset yet.');
    let page: Page | null = null;
    const resources: Array<{ epoch: number; objects: PdfObject[] }> = [];
    for (const m of snap.messages) {
      if (m.type === 'page' && m.index === index) page = m;
      else if (m.type === 'resources') resources.push({ epoch: m.epoch, objects: m.objects.filter((o) => o.num >= 0) });
    }
    if (!page) return no(`Page ${index + 1} is not typeset in the window.`);
    const o = page.output;
    const head = { index, label: page.label, epoch: page.epoch, box: page.box };
    if (o.kind === 'pdf-file') return ok({ ...head, output: o, resources: [] });
    if (o.kind !== 'pdf-objects') return no(`Page ${index + 1} is not a PDF page (a graphics file’s preview).`);
    const want = new Set(o.needs);
    const kept = resources.map((r) => ({ epoch: r.epoch, objects: r.objects.filter((x) => want.has(x.num)) })).filter((r) => r.objects.length > 0);
    const have = new Set(kept.flatMap((r) => r.objects.filter((x) => r.epoch <= page!.epoch).map((x) => x.num)));
    const missing = o.needs.filter((n) => !have.has(n));
    if (missing.length > 0) kept.push(...(await this.#fetch(missing)));
    return ok({ ...head, output: o, resources: kept });
  }

  /** Shared objects asked of the session (the preview asks the same way), up to 5 s. */
  async #fetch(nums: number[]): Promise<Array<{ epoch: number; objects: PdfObject[] }>> {
    const want = new Set(nums);
    const got: Array<{ epoch: number; objects: PdfObject[] }> = [];
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, 5000);
      function finish(): void {
        clearTimeout(timer);
        resolve();
      }
      const w = (m: Extract<SessionMessage, { type: 'resources' }>): void => {
        const objects = m.objects.filter((x) => want.delete(x.num));
        if (objects.length > 0) got.push({ epoch: m.epoch, objects });
        if (want.size === 0) {
          this.#resourceWaiters.delete(w);
          finish();
        }
      };
      this.#resourceWaiters.add(w);
      this.#h.send({ type: 'resource', objects: nums });
    });
    return got;
  }

  #ask<T extends SessionMessage>(m: ClientMessage & { id: number }): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#replies.delete(m.id);
        resolve(null);
      }, 5000);
      this.#replies.set(m.id, (reply) => {
        clearTimeout(timer);
        resolve(reply as T);
      });
      this.#h.send(m);
    });
  }

  async #forward(ed: AssistantEditor, file: FileId, line: number): Promise<Answer> {
    let offset = ed.offsetOfLine(file, line);
    if (offset === null) {
      // not open: the session reads it from disk, so the offset is the disk's
      const read = await this.#h.readFile(file).catch(() => null);
      if (!read) return no(`${file} cannot be read.`);
      const lines = read.text.split('\n');
      const before = lines.slice(0, Math.min(line, lines.length) - 1).join('\n');
      offset = fileBytes(line > 1 ? `${before}\n` : '', read.format).length;
    }
    const reply = await this.#ask<Extract<SessionMessage, { type: 'forward' }>>({ type: 'forward', file, offset, id: this.#h.nextId() });
    if (!reply) return no('The window’s session did not answer.');
    return ok({ hits: reply.hits.slice(0, 20) });
  }

  async #inverse(page: number, x: number, y: number): Promise<Answer> {
    const reply = await this.#ask<Extract<SessionMessage, { type: 'inverse' }>>({ type: 'inverse', page, x, y, id: this.#h.nextId() });
    if (!reply) return no('The window’s session did not answer.');
    return ok({ file: reply.file, line: reply.line, ...(reply.column !== undefined ? { column: reply.column } : {}), ...(reply.elsewhere ? { elsewhere: reply.elsewhere } : {}) });
  }
}
