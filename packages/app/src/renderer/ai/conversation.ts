/**
 * The AI side bar's conversation (docs/27-ai-side-bar.md), without the DOM: what was asked and
 * answered, the events of the running turn, its tool calls and the lines that show them,
 * stopping, errors and new conversations; and what else the side bar decides, about its model
 * menu and its favorites, its keys, the line above the input and scrolling. side-bar.ts draws it.
 */

import type { AiApi, AiBackendId, AiContext, AiEvent, AiLimit, AiModel, AiState, AiToolCall, AiToolName, AiToolResult } from '../../shared/ai-api.ts';
import { effortChoices, effortInForce, type AiEffort } from '../../shared/ai-effort.ts';
import { toggleFavorite, type AiFavorite } from '../../shared/ai-favorites.ts';
import { parseMarkdown, plainText } from './markdown.ts';

export interface ToolPart {
  kind: 'tool';
  call: AiToolCall;
  /** null while it is carried out. */
  result: AiToolResult | null;
}

/** A piece of an answer: the text before and after a tool call are pieces of their own. */
export type Part = { kind: 'text'; text: string } | ToolPart;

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
  backend: AiBackendId;
  model: string;
  label: string;
  /** For Claude Code: the effort chosen ('': the model's own), and the levels the model takes, once they are known. */
  effort?: AiEffort | '';
  efforts?: readonly AiEffort[] | undefined;
}

export interface ConversationDeps {
  ai: AiApi;
  context(): AiContext;
  hold(turn: string): void;
  /** Carry out a call; `stopped`: whether the turn is over by now, after which nothing is edited. */
  run(call: AiToolCall, turn: string, stopped: () => boolean): Promise<AiToolResult>;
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

const STOPPED: AiToolResult = { ok: false, text: 'Stopped by the user.' };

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
  /** Whether the running turn went to a server, whose answer ends that warning. */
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
    this.#toServer = this.#deps.choice().backend === 'openai';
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
    const running = this.#running;
    this.#running = null;
    this.#exchanges = [];
    if (running) this.#deps.ai.stop(running.turn);
    this.#deps.ai.forget(this.#id);
  }

  receive(event: AiEvent): void {
    if (event.type === 'limit') return this.#warn(event.limit);
    const running = this.#running;
    if (!running || event.turn !== running.turn) {
      // main waits for a result, so it gets one; the call is not carried out
      if (event.type === 'tool') this.#deps.ai.toolResult(event.turn, event.call.id, STOPPED);
      return;
    }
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
    } else {
      const part: ToolPart = { kind: 'tool', call: event.call, result: null };
      running.parts.push(part);
      running.thinking = true;
      running.since = Date.now();
      this.#carryOut(running, part);
    }
    this.#view.changed(running);
  }

  /** A call once begun is finished and recorded, also if the answer is stopped meanwhile. */
  #carryOut(exchange: Exchange, part: ToolPart): void {
    let run: Promise<AiToolResult>;
    try {
      run = this.#deps.run(part.call, exchange.turn, () => this.#running !== exchange);
    } catch (e) {
      run = Promise.reject(e);
    }
    void run
      .catch((e: unknown): AiToolResult => ({ ok: false, text: why(e) }))
      .then((result) => {
        part.result = result;
        this.#deps.ai.toolResult(exchange.turn, part.call.id, result);
        if (this.#exchanges.includes(exchange)) this.#view.changed(exchange);
      });
  }

  #finish(exchange: Exchange, outcome: Outcome): void {
    exchange.outcome = outcome;
    exchange.thinking = false;
    this.#running = null;
    this.#view.changed(exchange);
    this.#view.finished(announcement(exchange));
  }
}

/** What VoiceOver is told when an answer is complete. */
function announcement({ parts, outcome }: Exchange): string {
  const said = parts.map((p) => {
    if (p.kind === 'text') return plainText(parseMarkdown(p.text));
    return p.result ? `${toolLine(p.call, p.result).text}.` : '';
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

export function toolLine(call: AiToolCall, result: AiToolResult | null): ToolLine {
  const path = typeof call.args.path === 'string' ? call.args.path : '';
  const file = path || 'a file';
  const editing: [string, string, string] = [path ? `Editing ${path}…` : 'Editing…', path ? `Edited ${path}` : 'Edited the file', 'An edit was refused'];
  /** While it runs; done; not done. */
  const words: Record<AiToolName, [string, string, string]> = {
    read_file: [`Reading ${file}…`, `Read ${file}`, `Could not read ${file}`],
    list_files: ['Looking at the project’s files…', 'Looked at the project’s files', 'Could not look at the project’s files'],
    problems: ['Looking at the problems…', 'Looked at the problems', 'Could not look at the problems'],
    edit_file: editing,
    insert_at_cursor: editing,
  };
  const [running, done, failed] = words[call.name];
  if (!result) return { text: running, title: null, show: null };
  if (!result.ok) return { text: failed, title: result.text, show: null };
  const { edit } = result;
  if (!edit) return { text: done, title: null, show: null };
  return { text: `Edited ${edit.file}, ${lineRange(edit.fromLine, edit.toLine)}`, title: null, show: edit };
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

export const hasModel = (choice: { backend: AiBackendId; model: string }): boolean => choice.backend !== 'openai' || choice.model !== '';

/** How Claude Code's own choice is named where no version stands with it. */
const CHOICE = 'Claude Code’s choice';

/** The button that opens the model menu: what it shows, and its name for VoiceOver. */
export function modelButton(choice: Choice): { text: string; name: string } {
  if (!hasModel(choice)) return { text: 'Choose a Model', name: 'Choose a Model' };
  const text = choice.label || choice.model || CHOICE;
  return { text, name: `Model: ${text}` };
}

/** The level at which Claude Code's model works, with the choice made. */
const effortNow = (choice: Choice): AiEffort | '' => effortInForce(choice.effort ?? '', choice.efforts);

/** The button of Claude Code's effort: what it shows, and its name for VoiceOver; null with a server, and with a model that takes no level. */
export function effortButton(choice: Choice): { text: string; name: string } | null {
  if (choice.backend !== 'claude-code' || choice.efforts?.length === 0) return null;
  const now = effortNow(choice);
  const text = effortChoices(choice.efforts).find((c) => c.id === now)!.label;
  return { text, name: `Effort: ${text}` };
}

/** The rows of its menu, the level at which the model works marked. */
export const effortRows = (choice: Choice): Array<{ id: AiEffort | ''; label: string; current: boolean }> => effortChoices(choice.efforts).map((c) => ({ ...c, current: c.id === effortNow(choice) }));

/** What stands in the conversation before the first message. */
export const emptyText = (chosen: boolean): string =>
  chosen
    ? 'Ask about the document, or say what to change. The model sees the lines around the cursor and can read and edit the project’s files.'
    : 'Choose a model in the menu above, or set up a server in Settings.';

/** In the menu's order: Claude Code's models do not lie below a long list of the server's. */
export const BACKENDS: readonly AiBackendId[] = ['claude-code', 'openai'];
/** So long the kind below waits for the one above it, whose rows would push its own away from the pointer. */
const HOLD_MS = 1500;

/** The answers to the model menu's questions: each backend is asked on its own. */
export class ModelMenu {
  readonly #ai: Pick<AiApi, 'state'>;
  readonly #changed: (backend: AiBackendId) => void;
  readonly #states = new Map<AiBackendId, AiState>();
  /** The question whose answer is wanted. */
  readonly #asked = new Map<AiBackendId, Promise<AiState>>();
  /** Runs while the kind below waits. */
  #hold: ReturnType<typeof setTimeout> | undefined;

  constructor(ai: Pick<AiApi, 'state'>, changed: (backend: AiBackendId) => void) {
    this.#ai = ai;
    this.#changed = changed;
  }

  open(): void {
    this.#hold = setTimeout(() => this.#release(), HOLD_MS);
    for (const backend of BACKENDS) this.check(backend);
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
        this.#changed(backend);
        if (backend === BACKENDS[0]) this.#release();
      });
  }

  #release(): void {
    if (this.#hold === undefined) return;
    clearTimeout(this.#hold);
    this.#hold = undefined;
    for (const backend of BACKENDS.slice(1)) this.#changed(backend);
  }

  /** The menu is closed: answers still to come are not wanted. */
  close(): void {
    clearTimeout(this.#hold);
    this.#hold = undefined;
    this.#asked.clear();
    this.#states.clear();
  }

  /** null: no answer yet, or it waits for the kind above. */
  state(backend: AiBackendId): AiState | null {
    return this.#hold !== undefined && backend !== BACKENDS[0] ? null : (this.#states.get(backend) ?? null);
  }
}

export interface MenuGroup {
  title: 'Model server' | 'Runs the Claude Code program';
  /** Where a server's text goes. */
  where: string | null;
  /** 'Looking…', or why there is nothing to choose. */
  note: string | null;
  command: string | null;
  models: Array<{ id: string; label: string; loaded: boolean; current: boolean; names?: string[] }>;
  checkAgain: boolean;
}

/**
 * `claudeModels`: Claude Code's rows as main names them now, with their versions once the program
 * has told them; they stand for those of the check, which may have come before.
 */
export function menuGroup(backend: AiBackendId, state: AiState | null, choice: { backend: AiBackendId; model: string }, claudeModels: readonly AiModel[] = []): MenuGroup {
  const group: MenuGroup = { title: backend === 'openai' ? 'Model server' : 'Runs the Claude Code program', where: null, note: null, command: null, models: [], checkAgain: false };
  if (!state) return { ...group, note: 'Looking…' };
  if (!state.ready) return { ...group, note: state.message, command: state.command ?? null, checkAgain: true };
  if (backend === 'openai') group.where = state.where;
  const listed = backend === 'claude-code' && claudeModels.length ? claudeModels : state.models;
  if (!listed.length) return { ...group, note: 'No chat models.', checkAgain: true };
  const models = listed.map((m) => ({ id: m.id, label: m.label, loaded: m.loaded === true, current: choice.backend === backend && choice.model === m.id, ...(m.names ? { names: m.names } : {}) }));
  return { ...group, models };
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
  /** Where it runs: 'Claude Code', or what the server's group says. */
  where: string;
  loaded: boolean;
  current: boolean;
  /** Why it cannot be chosen now; null: it can. */
  why: string | null;
}

/**
 * The rows of the Favorites group, there at once and in the favorites' order: until a kind has
 * answered, its favorites have the names saved with them and can be chosen. `claudeModels`: as for
 * menuGroup(). `serverPlace`: where the model server's text goes, '' while none is set up.
 */
export function favoriteRows(favorites: readonly AiFavorite[], state: (backend: AiBackendId) => AiState | null, choice: { backend: AiBackendId; model: string }, claudeModels: readonly AiModel[], serverPlace: string): FavoriteRow[] {
  return favorites.map((favorite) => {
    const { backend, model } = favorite;
    const answer = state(backend);
    const listed: readonly AiModel[] = backend === 'claude-code' && claudeModels.length ? claudeModels : answer?.ready ? answer.models : [];
    const found = listed.find((m) => m.id === model) ?? listed.find((m) => m.names?.includes(model));
    // Claude Code's rows are a list once the program has said what they are; until then they are
    // plain names, which leave out nothing that it takes
    const known = backend === 'openai' ? answer?.ready === true : listed.some((m) => m.efforts !== undefined);
    let why: string | null = null;
    if (answer && !answer.ready) why = answer.message;
    else if (answer && known && !found) why = `Not in ${backend === 'openai' ? 'the server’s' : 'Claude Code’s'} list now.`;
    return {
      favorite,
      id: found?.id ?? model,
      label: (known ? found?.label : undefined) ?? (favorite.label || model || CHOICE),
      where: backend === 'claude-code' ? 'Claude Code' : (answer?.ready ? answer.where : serverPlace) || 'Model server',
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
