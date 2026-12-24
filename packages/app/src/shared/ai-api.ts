/**
 * The AI side bar (docs/27-ai-side-bar.md): what a window and main say to each other. The window
 * has the text, the cursor and the editor, so it runs the tools; main talks to the model.
 */
import type { AiEffort } from './ai-effort.ts';

export type AiBackendId = 'openai' | 'claude-code' | 'claude';
/** Whose rules the tools of the side bar's AI follow: the side bar's own on top of the original's ('own'), or those of TeXforge's MCP server as other assistants have it ('mcp'). */
export type AiToolsChoice = 'own' | 'mcp';
export type AiToolName = 'read_file' | 'list_files' | 'edit_file' | 'insert_at_cursor' | 'problems';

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
  | { backend: AiBackendId; ready: false; message: string; command?: string };

export interface AiToolCall {
  id: string;
  name: AiToolName;
  args: Record<string, unknown>;
}

export interface AiToolResult {
  ok: boolean;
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
  | { type: 'tool'; turn: string; call: AiToolCall }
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

/** `window.texforge.ai`. Events come as the app event `ai`. */
export interface AiApi {
  state(backend: AiBackendId): Promise<AiState>;
  send(message: AiMessage): Promise<void>;
  toolResult(turn: string, callId: string, result: AiToolResult): void;
  stop(turn: string): void;
  forget(conversation: string): void;
  /** The Settings window, at its AI Side Bar part. */
  openSettings(): void;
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
  /** A tool's answer; the longest is a list of 500 files with long paths. */
  result: 600_000,
} as const;

/** `ipcRenderer.invoke` channels. */
export const AI_INVOKE = { state: 'ai:state', send: 'ai:send' } as const;

/** `ipcRenderer.send` channels (no reply). */
export const AI_SEND = { toolResult: 'ai:tool-result', stop: 'ai:stop', forget: 'ai:forget', openSettings: 'ai:open-settings', look: 'ai:look' } as const;
