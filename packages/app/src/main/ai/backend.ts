import type { AiBackendId, AiState, AiToolName, AiToolResult } from '../../shared/ai-api.ts';

export interface AiTurn {
  conversation: string;
  /** The user's words with the editor's state, and the style's rules, in front (prompt.ts). */
  text: string;
  /** Whether the APA 7th rules go with this message. */
  style: 'apa7' | null;
  /**
   * The words of the conversation before this message, as an <earlier> block ('' if there are
   * none): for a model that has not heard them.
   */
  earlier: string;
  /** The model's ID, or '' for the backend's own choice. */
  model: string;
  signal: AbortSignal;
  tool(name: AiToolName, args: Record<string, unknown>): Promise<AiToolResult>;
  onText(text: string): void;
  onThinking(): void;
}

export interface AiBackend {
  readonly id: AiBackendId;
  state(): Promise<AiState>;
  /** Resolves when the answer is complete, rejects with an AiError. Ends soon after `signal` aborts. */
  run(turn: AiTurn): Promise<'done' | 'limit'>;
  forget(conversation: string): void;
  dispose(): void;
}

/** A failure in words for the user, with a Terminal command if one helps. */
export class AiError extends Error {
  readonly command: string | undefined;
  constructor(message: string, command?: string) {
    super(message);
    this.command = command;
  }
}
