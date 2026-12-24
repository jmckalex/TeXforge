import type { AiBackendId, AiLimit, AiState } from '../../shared/ai-api.ts';
import type { AiToolAnswer, AiToolSpec } from '../../shared/ai-tool-set.ts';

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
  /** The tools this turn may use; none while the AI may not work in the project. */
  tools: readonly AiToolSpec[];
  tool(name: string, args: Record<string, unknown>): Promise<AiToolAnswer>;
  /** Something the user should know about this answer, in one sentence. */
  onNote?(note: string): void;
  onText(text: string): void;
  onThinking(): void;
  /** Claude Code's word on the plan's limits (main/ai/claude-code.ts); also after a stop. */
  onLimit?(limit: AiLimit | null): void;
}

export interface AiBackend {
  readonly id: AiBackendId;
  state(): Promise<AiState>;
  /** Resolves when the answer is complete, rejects with an AiError. Ends soon after `signal` aborts. */
  run(turn: AiTurn): Promise<'done' | 'limit'>;
  forget(conversation: string): void;
  dispose(): void;
}

/** The most characters of one answer, its thinking and the arguments of its tools among them. */
export const MAX_ANSWER_CHARS = 4_000_000;
export const tooLong = (): AiError => new AiError('The answer was too long, so TeXforge ended it.');

/** A failure in words for the user, with a Terminal command if one helps. */
export class AiError extends Error {
  readonly command: string | undefined;
  constructor(message: string, command?: string) {
    super(message);
    this.command = command;
  }
}
