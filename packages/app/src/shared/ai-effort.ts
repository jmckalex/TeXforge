/**
 * How much effort Claude Code has a model make (its --effort): the levels, their names in the side
 * bar and in Settings, and the level a model works at (docs/27-ai-side-bar.md §5). Which of them a
 * model takes, the program says itself (main/ai/claude-models.ts).
 */

/** The levels, the least first, as `--effort` takes them. */
export const AI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];

const NAMES: Readonly<Record<AiEffort, string>> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' };

/** The choices for a model that takes `levels` (undefined: not known, so all); '' is the model's own. */
export function effortChoices(levels: readonly AiEffort[] | undefined): Array<{ id: AiEffort | ''; label: string }> {
  return [{ id: '', label: 'Default' }, ...AI_EFFORTS.filter((level) => !levels || levels.includes(level)).map((id) => ({ id, label: NAMES[id] }))];
}

/**
 * The level at which a model that takes `levels` works when `effort` is chosen: that level or, if it
 * does not take it, the next one below that it takes, as Claude Code does it; '' is the model's own.
 */
export function effortInForce(effort: AiEffort | '', levels: readonly AiEffort[] | undefined): AiEffort | '' {
  if (!effort || !levels) return effort;
  return AI_EFFORTS.slice(0, AI_EFFORTS.indexOf(effort) + 1).filter((level) => levels.includes(level)).at(-1) ?? '';
}
