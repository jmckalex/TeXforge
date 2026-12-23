/**
 * The AI side bar (docs/24-ai-side-bar.md): what a window and main say to each other. The window
 * has the text, the cursor and the editor, so it runs the tools; main talks to the model.
 */
export type AiBackendId = 'openai' | 'claude-code';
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
  edit?: { file: string; fromLine: number; toLine: number };
}

export type AiEvent =
  | { type: 'text'; turn: string; text: string }
  | { type: 'thinking'; turn: string }
  | { type: 'tool'; turn: string; call: AiToolCall }
  | { type: 'end'; turn: string; how: 'done' | 'stopped' | 'limit' }
  | { type: 'error'; turn: string; message: string; command?: string };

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
}
