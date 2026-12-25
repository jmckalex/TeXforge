/**
 * The AI side bar (docs/27-ai-side-bar.md): what a window and main say to each other. Main talks
 * to the model and passes its calls to TeXforge's MCP server (main/ai/side-bar-tools.ts), which
 * reaches the window's text, cursor and editor through the connection for assistants
 * (shared/assistant-api.ts).
 */
import type { AiEffort } from './ai-effort.ts';
import type { SideBarAccess } from './assistant-api.ts';

/** The kinds of model that can answer: Claude Code, a server that speaks OpenAI's API, one that speaks Anthropic's. */
export type AiKind = 'claude-code' | 'openai' | 'claude';
/** One entry of Settings' list of backends, by an ID that is its own for good ('claude-code', 'omlx', 'openai-1', …). */
export type AiBackendId = string;
/** An entry of that list, as settings.json holds it (`ai.backends`). */
export interface AiBackendEntry {
  id: AiBackendId;
  kind: AiKind;
  on: boolean;
  /** The user's own name for it; '': one worked out from the entry. */
  name: string;
  /** A server's address; '': Anthropic's own for a Claude endpoint, none yet for an OpenAI one. */
  address: string;
  /** An OpenAI entry whose address and key come from oMLX's own settings. */
  omlx: boolean;
  /** Claude Code's program; '': TeXforge looks for it. */
  path: string;
}
/** What a window is told of an entry that is on and set up: no address, path or key. */
export interface AiBackendView {
  id: AiBackendId;
  kind: AiKind;
  /** The user's name for it; else 'Claude Code', 'oMLX', or the server's host. */
  name: string;
  /** Where its text goes: 'On this Mac', a host name, or 'Anthropic, through Claude Code'. */
  where: string;
  /** Claude Code's rows as main names them now; empty for a server, which the menu asks. */
  models: AiModel[];
}
/** Whose rules the tools of the side bar's AI follow: the side bar's own on top of the original's ('own'), or those of TeXforge's MCP server as other assistants have it ('mcp'). */
export type AiToolsChoice = 'own' | 'mcp';

/** Read in the window at the moment a message is sent (renderer/ai/context.ts). */
export interface AiContext {
  /** The file on screen, by its path in the project; null if none is. */
  file: string | null;
  /** The cursor, both from 1. */
  line: number;
  column: number;
  selection: { fromLine: number; toLine: number; text: string } | null;
  /** Numbered lines around the cursor, with `<cursor>` at its place. */
  around: string;
  section: string | null;
  openFiles: string[];
  mainFile: string | null;
  engine: string;
  errors: number;
}

export interface AiModel {
  id: string;
  label: string;
  loaded?: boolean;
  /** Of a model of Claude Code's: the levels of effort it takes; missing while they are not known. */
  efforts?: AiEffort[];
  /** Whether it reads pictures, where the server says so. */
  pictures?: boolean;
  /**
   * Of a model of Claude Code's, once the program has listed it: every name it takes for this
   * row's model, its full name first ('' for Claude Code's own choice), where `id` alone is not
   * all of them. A favorite is saved by the first and known by any.
   */
  names?: string[];
}

export type AiState =
  | { backend: AiBackendId; ready: true; models: AiModel[]; where: string }
  /** `noList`: the server has no list of models. */
  | { backend: AiBackendId; ready: false; message: string; command?: string; noList?: boolean };

export interface AiToolCall {
  id: string;
  /** The tool's name, as the tools' server has it. */
  name: string;
  /** Its arguments, for the side bar's line only: texts longer than 300 characters are cut. */
  args: Record<string, unknown>;
}

export interface AiToolResult {
  ok: boolean;
  /**
   * Why not, in the model's words, at most 2000 characters; if ok, '' or, for an edit, what became
   * of it ('applied', 'accepted by the user', 'rejected by the user: nothing was changed', …: the
   * outcome of renderer/assistant-link.ts).
   */
  text: string;
  edit?: { file: string; fromLine: number; toLine: number; version?: number };
}

/** A limit of the user's Claude plan that is nearly reached, as Claude Code warns of it. */
export interface AiLimit {
  /** Which limit; '' if the program did not say. */
  of: '' | 'session' | 'weekly' | 'weekly Opus' | 'weekly Sonnet';
  /** The percent of it that is used; null if it did not say. */
  percent: number | null;
  /** When it starts again, in milliseconds since 1970; null if it did not say. */
  resets: number | null;
}

export type AiEvent =
  | { type: 'text'; turn: string; text: string }
  | { type: 'thinking'; turn: string }
  /** A call of a tool begins. */
  | { type: 'tool'; turn: string; call: AiToolCall }
  /** The call `id` is over. */
  | { type: 'tool-result'; turn: string; id: string; result: AiToolResult }
  /** A sentence the user should know about this answer. */
  | { type: 'note'; turn: string; text: string }
  | { type: 'end'; turn: string; how: 'done' | 'stopped' | 'limit' }
  | { type: 'error'; turn: string; message: string; command?: string }
  /**
   * What Claude Code says about the plan's limits with its answers: a warning, or null for none.
   * It is about the account, not the turn, so it also comes after a stop or a failed answer.
   */
  | { type: 'limit'; turn: string; limit: AiLimit | null };

export interface AiMessage {
  turn: string;
  conversation: string;
  text: string;
  context: AiContext;
  /** The APA 7th switch of the side bar. */
  style: 'apa7' | null;
}

/**
 * `window.texforge.ai`. Events come as the app event `ai`; whether the model may work in the
 * window's project comes as the app event `ai-access` when it changes.
 */
export interface AiApi {
  state(backend: AiBackendId): Promise<AiState>;
  send(message: AiMessage): Promise<void>;
  stop(turn: string): void;
  forget(conversation: string): void;
  /** Whether the model may work in this window's project now, and if not, why. Asks nobody. */
  access(): Promise<SideBarAccess>;
  /** The button in the side bar's line: main asks the project's question, also after a Don't Allow. */
  allow(): Promise<SideBarAccess>;
  /** The Settings window, at its AI Side Bar part, or at AI Assistant. */
  openSettings(part?: 'assistant'): void;
  /**
   * The side bar is shown with Claude Code: main has the program name its models' versions, once
   * for each program and quietly (docs/27 §5). Nothing with a model server.
   */
  look(): void;
}

/** The most main takes from a window (main/ai/service.ts); renderer/ai/context.ts cuts to these. */
export const AI_LIMITS = {
  /** The user's message, in characters. */
  message: 200_000,
  around: 12_000,
  selection: 20_000,
  section: 500,
  openFiles: 200,
  /** A file's path, and the engine's name. */
  path: 1024,
} as const;

/** `ipcRenderer.invoke` channels. */
export const AI_INVOKE = { state: 'ai:state', send: 'ai:send', access: 'ai:access', allow: 'ai:allow' } as const;

/** `ipcRenderer.send` channels (no reply). */
export const AI_SEND = { stop: 'ai:stop', forget: 'ai:forget', openSettings: 'ai:open-settings', look: 'ai:look' } as const;
