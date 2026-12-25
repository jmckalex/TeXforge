/**
 * The AI side bar's conversation (docs/27-ai-side-bar.md), without the DOM: what was asked and
 * answered, the events of the running turn, its tool calls and the lines that show them (main
 * carries the calls out), stopping, errors and new conversations; and what else the side bar
 * decides, about its model menu and its favorites, its keys, the lines above the input and
 * scrolling. side-bar.ts draws it.
 */

import type { AiApi, AiBackendId, AiBackendView, AiContext, AiEvent, AiKind, AiLimit, AiModel, AiState, AiToolCall, AiToolResult } from '../../shared/ai-api.ts';
import { groupName, hasModel, runsAt } from '../../shared/ai-backends.ts';
import type { SideBarAccess } from '../../shared/assistant-api.ts';
import { effortChoices, effortInForce, type AiEffort } from '../../shared/ai-effort.ts';
import { toggleFavorite, type AiFavorite } from '../../shared/ai-favorites.ts';
import { parseMarkdown, plainText } from './markdown.ts';

export interface ToolPart {
  kind: 'tool';
  call: AiToolCall;
  /** null while main carries it out. */
  result: AiToolResult | null;
  /** The file its edit was shown in for review; `waiting` while the user has not decided. */
  review?: { file: string; waiting: boolean };
}

/** A piece of an answer: the text before and after a tool call are pieces of their own; a note is main's. */
export type Part = { kind: 'text'; text: string } | { kind: 'note'; text: string } | ToolPart;

export type Outcome = { how: 'done' | 'stopped' | 'limit' } | { how: 'error'; message: string; command?: string };

/** One message and its answer. */
export interface Exchange {
  readonly turn: string;
  readonly words: string;
  readonly parts: Part[];
  /** At the start, after a tool call, and whenever the model says it is thinking, until a word. */
  thinking: boolean;
  /** When the thinking shown began (ms): at the start, at a tool call, or again after words. */
  since: number;
  /** null while the answer runs. */
  outcome: Outcome | null;
}

/** The model in use; an empty `model` is Claude Code's own choice, or no model for a server. */
export interface Choice {
  /** The entry of Settings' list that answers, and its kind; '' and null while nobody does. */
  backend: AiBackendId;
  kind: AiKind | null;
  model: string;
  label: string;
  /** For Claude Code and a Claude endpoint: the effort chosen ('': the model's own), and the levels the model takes, once they are known. */
  effort?: AiEffort | '';
  efforts?: readonly AiEffort[] | undefined;
}

export interface ConversationDeps {
  ai: AiApi;
  context(): AiContext;
  hold(turn: string): void;
  /** Take away an edit of the side bar's that waits for the user: at a Stop or an error of its answer (`turn`), and with a new conversation. */
  withdraw?(turn?: string): void;
  choice(): Choice;
  apa7(): boolean;
  /** Turn and conversation IDs: crypto.randomUUID(), unless a test says otherwise. */
  newId?: (() => string) | undefined;
}

export interface ConversationView {
  /** An exchange is new or has changed. */
  changed(exchange: Exchange): void;
  /** A new conversation has begun: every exchange is gone. */
  cleared(): void;
  /** An answer is complete, however it ended: what to announce, once for each. */
  finished(words: string): void;
  /** The warning about a limit of the plan (`limit`) may have changed. */
  limited?(): void;
}

/** What became of a message: `busy`, an answer is still running. */
export type Sent = 'sent' | 'empty' | 'busy' | 'no-model';

/** What main says of a call that Stop ended (main/ai/prompt.ts). */
const STOPPED = 'Stopped by the user.';
/** Of a call still running when the answer ended otherwise. */
const UNFINISHED = 'The answer ended before this was done.';

/** The tools that change a file. */
const EDITS: ReadonlySet<string> = new Set(['edit_buffer', 'insert_at_cursor', 'replace_selection']);

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class Conversation {
  readonly #deps: ConversationDeps;
  readonly #view: ConversationView;
  readonly #newId: () => string;
  #id: string;
  #exchanges: Exchange[] = [];
  #running: Exchange | null = null;
  /** What Claude Code last said about the plan's limits. It is about the account, not a conversation. */
  #limit: AiLimit | null = null;
  /** Whether the running turn went to a server or an endpoint, whose answer ends that warning. */
  #toServer = false;

  constructor(deps: ConversationDeps, view: ConversationView) {
    this.#deps = deps;
    this.#view = view;
    this.#newId = deps.newId ?? (() => crypto.randomUUID());
    this.#id = this.#newId();
  }

  get exchanges(): readonly Exchange[] {
    return this.#exchanges;
  }

  get running(): boolean {
    return this.#running !== null;
  }

  get limit(): AiLimit | null {
    return this.#limit;
  }

  #warn(limit: AiLimit | null): void {
    if (limit === this.#limit) return;
    this.#limit = limit;
    this.#view.limited?.();
  }

  /** The file of the last edit this conversation made, or null. */
  get lastEditedFile(): string | null {
    const files = this.#exchanges.flatMap((x) => x.parts.flatMap((p) => (p.kind === 'tool' && p.result?.edit ? [p.result.edit.file] : [])));
    return files.at(-1) ?? null;
  }

  send(words: string): Sent {
    // the indentation of the first line is part of what was written; blank lines around are not
    const text = words.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
    if (!text) return 'empty';
    if (this.#running) return 'busy';
    if (!hasModel(this.#deps.choice())) return 'no-model';
    const turn = this.#newId();
    const exchange: Exchange = { turn, words: text, parts: [], thinking: true, since: Date.now(), outcome: null };
    this.#toServer = this.#deps.choice().kind !== 'claude-code';
    this.#exchanges.push(exchange);
    this.#running = exchange;
    this.#view.changed(exchange);
    const failed = (e: unknown): void => {
      if (this.#running === exchange) this.#finish(exchange, { how: 'error', message: why(e) });
    };
    try {
      const context = this.#deps.context();
      this.#deps.hold(turn);
      void this.#deps.ai.send({ turn, conversation: this.#id, text, context, style: this.#deps.apa7() ? 'apa7' : null }).catch(failed);
    } catch (e) {
      failed(e);
    }
    return 'sent';
  }

  /** Try Again is offered under the last answer, if it ended in an error. */
  canRetry(exchange: Exchange): boolean {
    return !this.#running && exchange === this.#exchanges.at(-1) && exchange.outcome?.how === 'error';
  }

  retry(): Sent {
    const last = this.#exchanges.at(-1);
    if (this.#running) return 'busy';
    return last && this.canRetry(last) ? this.send(last.words) : 'empty';
  }

  stop(): void {
    const running = this.#running;
    if (!running) return;
    this.#finish(running, { how: 'stopped' });
    this.#deps.ai.stop(running.turn);
  }

  /** New Conversation, or another project. */
  reset(): void {
    this.#abandon();
    this.#id = this.#newId();
    this.#view.cleared();
  }

  dispose(): void {
    this.#abandon();
  }

  /** Stops a running answer, has main forget the conversation, and drops it here. */
  #abandon(): void {
    this.#deps.withdraw?.();
    const running = this.#running;
    this.#running = null;
    this.#exchanges = [];
    if (running) this.#deps.ai.stop(running.turn);
    this.#deps.ai.forget(this.#id);
  }

  /** Whether the answer `turn` runs: once it does not, nothing is edited for it. */
  runs(turn: string): boolean {
    return this.#running?.turn === turn;
  }

  /** An edit of the answer `turn` is shown in `file` for the user to accept or reject, or no longer is (null). */
  reviewing(turn: string, file: string | null): void {
    const x = this.#exchanges.find((e) => e.turn === turn);
    // the call it is of: the last one that edits and is not over
    const part = x?.parts.findLast((p): p is ToolPart => p.kind === 'tool' && p.result === null && EDITS.has(p.call.name));
    if (!x || !part) return;
    if (file !== null) part.review = { file, waiting: true };
    else if (part.review) part.review = { ...part.review, waiting: false };
    // while it waits, it is the user's turn and not the model's: no Thinking…
    if (x === this.#running) {
      x.thinking = file === null;
      if (x.thinking) x.since = Date.now();
    }
    this.#view.changed(x);
  }

  receive(event: AiEvent): void {
    if (event.type === 'limit') return this.#warn(event.limit);
    // also of an answer that has ended: an edit may have been made just before Stop
    if (event.type === 'tool-result') return this.#result(event.turn, event.id, event.result);
    const running = this.#running;
    if (!running || event.turn !== running.turn) return;
    if (this.#toServer && event.type !== 'end' && event.type !== 'error') this.#warn(null);
    if (event.type === 'end') return this.#finish(running, { how: event.how });
    if (event.type === 'error') return this.#finish(running, { how: 'error', message: event.message, ...(event.command ? { command: event.command } : {}) });
    if (event.type === 'thinking') {
      if (running.thinking) return;
      running.thinking = true;
      running.since = Date.now();
    } else if (event.type === 'text') {
      if (!event.text) return;
      const last = running.parts.at(-1);
      if (last?.kind === 'text') last.text += event.text;
      else running.parts.push({ kind: 'text', text: event.text });
      if (/\S/.test(event.text)) running.thinking = false;
    } else if (event.type === 'note') {
      // once in an answer
      if (!event.text || running.parts.some((p) => p.kind === 'note' && p.text === event.text)) return;
      running.parts.push({ kind: 'note', text: event.text });
    } else {
      running.parts.push({ kind: 'tool', call: event.call, result: null });
      running.thinking = true;
      running.since = Date.now();
    }
    this.#view.changed(running);
  }

  /** A call is over, as main tells it. */
  #result(turn: string, id: string, result: AiToolResult): void {
    const x = this.#exchanges.find((e) => e.turn === turn);
    // (a server may number its calls anew in each step of one answer)
    const of = (p: Part): p is ToolPart => p.kind === 'tool' && p.call.id === id;
    const part = x?.parts.findLast((p): p is ToolPart => of(p) && p.result === null) ?? x?.parts.findLast(of);
    if (!x || !part) return;
    part.result = result;
    if (part.review) part.review = { ...part.review, waiting: false };
    this.#view.changed(x);
  }

  #finish(exchange: Exchange, outcome: Outcome): void {
    // whoever stopped it, or an error ended it: an edit of it that waits goes too. One of an answer
    // that ended normally, or at its limit, stays
    if (outcome.how === 'stopped' || outcome.how === 'error') this.#deps.withdraw?.(exchange.turn);
    exchange.outcome = outcome;
    exchange.thinking = false;
    // a call that is still running is over with its answer, until main says otherwise
    const left: AiToolResult = { ok: false, text: outcome.how === 'stopped' ? STOPPED : UNFINISHED };
    for (const p of exchange.parts) if (p.kind === 'tool' && !p.result) p.result = left;
    this.#running = null;
    this.#view.changed(exchange);
    this.#view.finished(announcement(exchange));
  }
}

/** What VoiceOver is told when an answer is complete. */
function announcement({ parts, outcome }: Exchange): string {
  const said = parts.map((p) => {
    if (p.kind === 'text') return plainText(parseMarkdown(p.text));
    if (p.kind === 'note') return p.text;
    return p.result ? `${toolLine(p.call, p.result, p.review).text}.` : '';
  });
  const note = outcome && endNote(outcome);
  const command = outcome?.how === 'error' && outcome.command ? `Command: ${outcome.command}` : '';
  return [...said, note, command].filter(Boolean).join('\n') || 'The answer is complete.';
}

// ---------------------------------------------------------------------------- what is shown

export interface ToolLine {
  text: string;
  /** Why it was refused, or failed. */
  title: string | null;
  /** What the button Show shows. */
  show: NonNullable<AiToolResult['edit']> | null;
}

export const lineRange = (fromLine: number, toLine: number): string => (fromLine === toLine ? `line ${fromLine}` : `lines ${fromLine} to ${toLine}`);

/** What a call's line says while it runs, when it is done and when it failed: for each tool of TeXforge's MCP server (mcp/tools.ts). */
function wordsOf(name: string, args: Record<string, unknown>): [running: string, done: string, failed: string] {
  const text = (key: string): string => (typeof args[key] === 'string' ? (args[key] as string) : '');
  const number = (key: string): number | null => (Number.isInteger(Number(args[key])) && Number(args[key]) > 0 ? Number(args[key]) : null);
  const looking = (what: string): [string, string, string] => [`Looking at ${what}…`, `Looked at ${what}`, `Could not look at ${what}`];
  const editing = (running: string, done: string): [string, string, string] => [running, done, 'An edit was refused'];
  switch (name) {
    case 'project_info':
      return looking('the project');
    case 'list_files':
      return looking(text('folder') ? `the files in ${text('folder')}` : 'the project’s files');
    case 'read_file':
    case 'read_buffer': {
      const file = text('path') || text('tex_file') || text('file') || (name === 'read_file' ? 'a file' : 'the file in front');
      return [`Reading ${file}…`, `Read ${file}`, `Could not read ${file}`];
    }
    case 'typeset':
      return ['Typesetting…', 'Typeset the document', 'Could not typeset the document'];
    case 'diagnostics':
      return looking('the errors and warnings');
    case 'page_image':
      return looking(number('page') === null ? 'a page' : `page ${number('page')}`);
    case 'source_to_page': {
      const [file, line] = [text('file'), number('line')];
      const what = file && line !== null ? `line ${line} of ${file}` : file || 'a line';
      return [`Finding ${what} on the pages…`, `Found ${what} on the pages`, `Could not find ${what} on the pages`];
    }
    case 'page_to_source': {
      const what = `the source of a place on ${number('page') === null ? 'a page' : `page ${number('page')}`}`;
      return [`Finding ${what}…`, `Found ${what}`, `Could not find ${what}`];
    }
    case 'outline':
      return looking('the headings');
    case 'labels':
      return looking('the labels');
    case 'citations':
      return looking('the citations');
    case 'render_snippet':
      return ['Trying out a piece of LaTeX…', 'Tried out a piece of LaTeX', 'Could not try out a piece of LaTeX'];
    case 'package_docs': {
      const what = text('package') ? `the package ${text('package')}` : 'a package';
      return [`Looking up ${what}…`, `Looked up ${what}`, `Could not look up ${what}`];
    }
    case 'list_tabs':
      return looking('the open tabs');
    case 'open_in_app': {
      const file = text('file') || 'a file';
      return [`Opening ${file}…`, `Opened ${file}`, `Could not open ${file}`];
    }
    case 'editor_state':
      return looking('the editor');
    case 'edit_buffer':
      return editing(text('file') ? `Editing ${text('file')}…` : 'Editing…', text('file') ? `Edited ${text('file')}` : 'Edited the file');
    case 'insert_at_cursor':
      return editing('Inserting at the cursor…', 'Inserted at the cursor');
    case 'replace_selection':
      return editing('Replacing the selection…', 'Replaced the selection');
    default:
      return [`${name}…`, name, `${name} failed`];
  }
}

export function toolLine(call: AiToolCall, result: AiToolResult | null, review?: ToolPart['review']): ToolLine {
  const [running, done, failed] = wordsOf(call.name, call.args);
  const line = (text: string, title: string | null = null): ToolLine => ({ text, title, show: null });
  const edits = EDITS.has(call.name);
  if (!result) return line(edits && review?.waiting ? `Waiting for you to accept or reject an edit in ${review.file}` : running);
  if (!result.ok) return result.text === STOPPED ? line(`${running.replace(/…$/, '')}: stopped`) : line(failed, result.text);
  const { edit } = result;
  if (edit) return { text: `Edited ${edit.file}, ${lineRange(edit.fromLine, edit.toLine)}`, title: null, show: edit };
  // what became of an edit that changed nothing, as the window's answer words it (assistant-link.ts)
  const file = review?.file ?? (typeof call.args['file'] === 'string' ? call.args['file'] : '');
  const inFile = file ? ` in ${file}` : '';
  if (edits && result.text.startsWith('rejected')) return line(`You rejected an edit${inFile}`);
  if (edits && result.text.startsWith('still waiting')) return line(`Suggested an edit${inFile}`, 'It was still waiting for you when the answer went on.');
  if (edits && result.text.startsWith('withdrawn: the user closed')) return line(`An edit${inFile} was withdrawn`);
  if (edits && result.text.startsWith('withdrawn')) return line(`An edit${inFile} was replaced by a newer one`);
  return line(done);
}

/** After this long the seconds are counted behind Thinking… (ms). */
const THINKING_COUNTS_MS = 5000;

/** What stands behind Thinking…, which has stood for `ms`: its seconds, after a while. */
export const thinkingSeconds = (ms: number): string => (ms < THINKING_COUNTS_MS ? '' : ` ${Math.floor(ms / 1000)} s`);

/** What stands under an answer that did not simply finish. */
export function endNote(outcome: Outcome): string | null {
  if (outcome.how === 'error') return outcome.message || 'The answer failed.';
  if (outcome.how === 'limit') return 'The answer was cut off at its limit.';
  return outcome.how === 'stopped' ? 'Stopped.' : null;
}

const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'long' });
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long' });
const clock = (at: Date): string => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

/** The limits, as the line above the input names them. */
const LIMIT_NAMES: Record<AiLimit['of'], string> = {
  '': 'Claude limit',
  session: 'Claude session limit',
  weekly: 'weekly Claude limit',
  'weekly Opus': 'weekly Claude limit for Opus',
  'weekly Sonnet': 'weekly Claude limit for Sonnet',
};

/** The line above the input about a limit of the plan, or null: none to warn of, or it has started again. */
export function limitText(limit: AiLimit | null, now: number): string | null {
  if (!limit || (limit.resets !== null && limit.resets <= now)) return null;
  const name = LIMIT_NAMES[limit.of];
  const used = limit.percent === null ? `Your ${name} is nearly used up.` : `${limit.percent}% of your ${name} is used.`;
  if (limit.resets === null) return used;
  const at = new Date(limit.resets);
  const day = at.toDateString() === new Date(now).toDateString() ? 'today' : `on ${WEEKDAY.format(at)}, ${at.getDate()} ${MONTH.format(at)},`;
  return `${used} It resets ${day} at ${clock(at)}.`;
}

/** When the words of that line change next: at midnight ('today'), or when the limit starts again. */
export function limitChanges(limit: AiLimit | null, now: number): number | null {
  if (!limit?.resets || limit.resets <= now) return null;
  const today = new Date(now);
  return Math.min(limit.resets, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime());
}

export function placeText({ file, line, selection }: { file: string | null; line: number; selection: { fromLine: number; toLine: number; words: number } | null }): string {
  if (file === null) return 'No file open';
  if (!selection) return `${file}, line ${line}`;
  const { fromLine, toLine, words } = selection;
  if (fromLine !== toLine) return `${file}, ${lineRange(fromLine, toLine)} selected`;
  if (words === 0) return `${file}, line ${fromLine}, text selected`;
  return `${file}, line ${fromLine}, ${words} ${words === 1 ? 'word' : 'words'} selected`;
}

// ---------------------------------------------------------------------------- the model

/** Whether a message can go: the rule that Settings and main go by too (shared/ai-backends.ts). */
export { hasModel };

/** How Claude Code's own choice is named where no version stands with it. */
const CHOICE = 'Claude Code’s choice';

/** The button that opens the model menu: what it shows, and its name for VoiceOver. */
export function modelButton(choice: Choice): { text: string; name: string } {
  if (!hasModel(choice)) return { text: 'Choose a Model', name: 'Choose a Model' };
  const text = choice.label || choice.model || CHOICE;
  return { text, name: `Model: ${text}` };
}

/** The level at which the model works, with the choice made. */
const effortNow = (choice: Choice): AiEffort | '' => effortInForce(choice.effort ?? '', choice.efforts);

/**
 * The button of the effort: what it shows, and its name for VoiceOver; null with a server, and with
 * a model that takes no level. A Claude endpoint's levels are known once the menu has listed its
 * models: until then it has the button only with a level chosen.
 */
export function effortButton(choice: Choice): { text: string; name: string } | null {
  if (!hasModel(choice) || choice.kind === 'openai' || choice.efforts?.length === 0) return null;
  if (choice.kind === 'claude' && !choice.efforts && !choice.effort) return null;
  const now = effortNow(choice);
  const text = effortChoices(choice.efforts).find((c) => c.id === now)!.label;
  return { text, name: `Effort: ${text}` };
}

/** The rows of its menu, the level at which the model works marked. */
export const effortRows = (choice: Choice): Array<{ id: AiEffort | ''; label: string; current: boolean }> => effortChoices(choice.efforts).map((c) => ({ ...c, current: c.id === effortNow(choice) }));

/** What stands in the conversation before the first message; reading and editing are promised only while the model may (`access`). */
export function emptyText(chosen: boolean, access: SideBarAccess | null): string {
  if (!chosen) return 'Choose a model in the menu above, or set up a server in Settings.';
  if (access?.ok) return 'Ask about the document, or say what to change. The model sees the lines around the cursor and can read and edit the project’s files.';
  // not yet known, or main is still to ask
  if (!access || access.why === 'not-asked') return 'Ask about the document, or say what to change.';
  return 'Ask a question. The model answers from your words alone, without seeing your project.';
}

/** The line above the input while the model may not work in the project: main's words and one button. */
export interface AccessLine {
  words: string;
  button: { label: 'Open Settings' | 'Allow…' | 'Ask Again…'; does: 'settings' | 'allow' } | null;
}

export function accessLine(access: SideBarAccess | null): AccessLine | null {
  if (!access || access.ok) return null;
  const { words } = access;
  switch (access.why) {
    case 'mcp-off':
    case 'connect-off':
      return { words, button: { label: 'Open Settings', does: 'settings' } };
    case 'not-asked':
      return { words, button: { label: 'Allow…', does: 'allow' } };
    case 'denied':
      return { words, button: { label: 'Ask Again…', does: 'allow' } };
    case 'unavailable':
      return { words, button: null };
  }
}

/** So long a group waits for those above it, whose rows would push its own away from the pointer. */
const HOLD_MS = 1500;

/** The answers to the model menu's questions: each entry of Settings' list that is on is asked on its own. */
export class ModelMenu {
  readonly #ai: Pick<AiApi, 'state'>;
  readonly #changed: (backend: AiBackendId) => void;
  readonly #states = new Map<AiBackendId, AiState>();
  /** The question whose answer is wanted. */
  readonly #asked = new Map<AiBackendId, Promise<AiState>>();
  /** What the last list of each entry said of its models, also after the menu closes. */
  readonly #lists = new Map<AiBackendId, readonly AiModel[]>();
  /** The entries of the open menu, in its order. */
  #order: readonly AiBackendId[] = [];
  /** Runs while a group may have to wait. */
  #hold: ReturnType<typeof setTimeout> | undefined;

  constructor(ai: Pick<AiApi, 'state'>, changed: (backend: AiBackendId) => void) {
    this.#ai = ai;
    this.#changed = changed;
  }

  open(backends: readonly AiBackendId[]): void {
    this.#order = backends;
    this.#hold = setTimeout(() => this.#release(), HOLD_MS);
    for (const backend of backends) this.check(backend);
  }

  check(backend: AiBackendId): void {
    const question = new Promise<AiState>((resolve) => resolve(this.#ai.state(backend)));
    this.#asked.set(backend, question);
    this.#states.delete(backend);
    this.#changed(backend);
    void question
      .catch((e: unknown): AiState => ({ backend, ready: false, message: why(e) }))
      .then((state) => {
        if (this.#asked.get(backend) !== question) return;
        this.#states.set(backend, state);
        if (state.ready) this.#lists.set(backend, state.models);
        this.#changed(backend);
        if (this.#hold === undefined) return;
        // those below may have waited for this one only
        for (const below of this.#order.slice(this.#order.indexOf(backend) + 1)) this.#changed(below);
        if (this.#order.every((b) => this.#states.has(b))) this.#stopHold();
      });
  }

  #stopHold(): void {
    clearTimeout(this.#hold);
    this.#hold = undefined;
  }

  #release(): void {
    if (this.#hold === undefined) return;
    this.#stopHold();
    for (const backend of this.#order) this.#changed(backend);
  }

  /** The menu is closed: answers still to come are not wanted. */
  close(): void {
    this.#stopHold();
    this.#asked.clear();
    this.#states.clear();
  }

  /** null: no answer yet, or a group above waits for one, for HOLD_MS at the most. */
  state(backend: AiBackendId): AiState | null {
    const above = this.#order.slice(0, Math.max(0, this.#order.indexOf(backend)));
    if (this.#hold !== undefined && above.some((b) => !this.#states.has(b))) return null;
    return this.#states.get(backend) ?? null;
  }

  /** What the last list said of an entry's model. */
  listed(backend: AiBackendId, model: string): AiModel | undefined {
    return this.#lists.get(backend)?.find((m) => m.id === model);
  }
}

export interface MenuGroup {
  /** The group's title and what stands beside it (shared/ai-backends.ts). */
  title: string;
  where: string | null;
  /** 'Looking…', or why there is nothing to choose. */
  note: string | null;
  command: string | null;
  models: Array<{ id: string; label: string; loaded: boolean; current: boolean; names?: string[] }>;
  checkAgain: boolean;
}

/**
 * The group of an entry that is on. Claude Code's rows are those main names now (`view.models`),
 * with their versions once the program has told them: they stand for those of the check, which may
 * have come before. `named`: the model that Settings name for the entry, offered where its server
 * has no list of models.
 */
export function menuGroup(view: AiBackendView, state: AiState | null, choice: { backend: AiBackendId; model: string }, named = ''): MenuGroup {
  const { title, beside } = groupName(view);
  const group: MenuGroup = { title, where: beside, note: null, command: null, models: [], checkAgain: false };
  const rows = (listed: readonly AiModel[]): MenuGroup['models'] =>
    listed.map((m) => ({ id: m.id, label: m.label, loaded: m.loaded === true, current: choice.backend === view.id && choice.model === m.id, ...(m.names ? { names: m.names } : {}) }));
  const own = named ? [{ id: named, label: named }] : [];
  if (!state) return { ...group, note: 'Looking…' };
  // a server without a list: an OpenAI one is not ready then (openai.ts), an endpoint is (anthropic.ts)
  if (!state.ready) return { ...group, note: state.message, command: state.command ?? null, checkAgain: true, models: state.noList ? rows(own) : [] };
  let listed: readonly AiModel[] = view.kind === 'claude-code' && view.models.length ? view.models : state.models;
  if (!listed.length && view.kind === 'claude') listed = own;
  if (!listed.length) return { ...group, note: 'No chat models.', checkAgain: true };
  return { ...group, models: rows(listed) };
}

// ---------------------------------------------------------------------------- the favorites

/** The favorites that are this row's model, saved by its `id` or any other name of the model. */
export function favoritesOf(favorites: readonly AiFavorite[], backend: AiBackendId, row: Pick<AiModel, 'id' | 'names'>): AiFavorite[] {
  const names = [row.id, ...(row.names ?? [])];
  return favorites.filter((f) => f.backend === backend && names.includes(f.model));
}

/**
 * The favorites after a click on a row's star: without the model if it is one, else with it at
 * the end, by its full name where that is known, Claude Code's own choice without a version.
 */
export function toggleRow(favorites: readonly AiFavorite[], backend: AiBackendId, row: Pick<AiModel, 'id' | 'label' | 'names'>): AiFavorite[] {
  const held = favoritesOf(favorites, backend, row);
  if (held.length) return held.reduce((list, one) => toggleFavorite(list, one), [...favorites]);
  const model = row.names?.[0] ?? row.id;
  return toggleFavorite(favorites, { backend, model, label: model === '' ? CHOICE : row.label });
}

/** A row of the Favorites group: a favorite, as its own group shows it now. */
export interface FavoriteRow {
  favorite: AiFavorite;
  /** What choosing it takes: its row's in its own group, else the name saved. */
  id: string;
  label: string;
  /** Where it runs: its entry's name, or that it is off. */
  where: string;
  loaded: boolean;
  current: boolean;
  /** Why it cannot be chosen now; null: it can. */
  why: string | null;
}

/**
 * The rows of the Favorites group, there at once and in the favorites' order: until an entry has
 * answered, its favorites have the names saved with them and can be chosen. `backends`: the entries
 * that are on; a favorite of another, which is off or has no address yet, stays, and cannot be chosen.
 */
export function favoriteRows(favorites: readonly AiFavorite[], state: (backend: AiBackendId) => AiState | null, choice: { backend: AiBackendId; model: string }, backends: readonly AiBackendView[]): FavoriteRow[] {
  return favorites.map((favorite) => {
    const { backend, model } = favorite;
    const saved = favorite.label || model || CHOICE;
    const view = backends.find((b) => b.id === backend);
    if (!view) {
      const why = favorite.noAddress ? 'It has no address in Settings yet.' : 'Turned off in Settings.';
      return { favorite, id: model, label: saved, where: favorite.noAddress ? 'No address' : 'Off', loaded: false, current: false, why };
    }
    const server = view.kind !== 'claude-code';
    const answer = state(backend);
    const listed: readonly AiModel[] = !server && view.models.length ? view.models : answer?.ready ? answer.models : [];
    const found = listed.find((m) => m.id === model) ?? listed.find((m) => m.names?.includes(model));
    // Claude Code's rows are a list once the program has said what they are; until then they are
    // plain names, which leave out nothing that it takes; an endpoint without a list has none either
    const known = server ? answer?.ready === true && !(view.kind === 'claude' && listed.length === 0) : listed.some((m) => m.efforts !== undefined);
    let why: string | null = null;
    if (answer && !answer.ready) why = answer.message;
    else if (answer && known && !found) why = `Not in ${server ? 'the server’s' : 'Claude Code’s'} list now.`;
    return {
      favorite,
      id: found?.id ?? model,
      label: (known ? found?.label : undefined) ?? saved,
      where: runsAt(view),
      loaded: found?.loaded === true,
      current: choice.backend === backend && (choice.model === model || choice.model === found?.id),
      why,
    };
  });
}

// ---------------------------------------------------------------------------- keys and scrolling

export interface KeyPress {
  key: string;
  code: string;
  keyCode: number;
  isComposing: boolean;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** The key Z as the menus take it: the letter, or on a keyboard that types no Latin letters (Korean) its place. */
const isZ = (e: KeyPress): boolean => (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === 'z' : e.code === 'KeyZ');

/**
 * What a key in the side bar does; null: it is left to the element it was typed in. `empty`:
 * nothing is typed in the input; `mac`: the platform, for ⌘ or Ctrl.
 */
export function keyAction(e: KeyPress, at: { input: boolean; running: boolean; empty: boolean; mac: boolean }): 'send' | 'stop' | 'editor' | 'undo' | 'redo' | null {
  // while an input method composes (Korean, Japanese, …), Return, Escape and the rest are its own
  if (e.isComposing || e.keyCode === 229) return null;
  // ⌘Z and ⇧⌘Z (Ctrl elsewhere) with nothing typed in the bar are the editor's: an edit of the
  // answer is taken back without a click into the editor
  const command = at.mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (at.empty && command && !e.altKey && isZ(e)) return e.shiftKey ? 'redo' : 'undo';
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.key === 'Enter') return at.input ? 'send' : null;
  if (e.key === 'Escape') return at.running ? 'stop' : 'editor';
  return null;
}

/** Whether the conversation is scrolled to its end: only then does it scroll along. */
export const atEnd = (box: { scrollTop: number; clientHeight: number; scrollHeight: number }): boolean => box.scrollHeight - box.scrollTop - box.clientHeight <= 4;
