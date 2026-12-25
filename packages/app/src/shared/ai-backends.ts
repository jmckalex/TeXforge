/**
 * The AI side bar's list of backends (docs/27-ai-side-bar.md §8), as far as main, the window and
 * the Settings window share it: its limits, a new entry's ID, and what an entry is called in the
 * model menu. Pure.
 */

import type { AiBackendEntry, AiBackendView, AiKind } from './ai-api.ts';

/** The most entries the list has. */
export const AI_BACKENDS_MAX = 20;
/** The most characters of the user's name for an entry. */
export const AI_NAME_MAX = 100;

/** What the button Add offers. */
export type AiAddKind = 'claude-code' | 'omlx' | 'openai' | 'claude';

/** Whether an entry names a server: an OpenAI endpoint without an address does not, and is not in the model menu. */
export const isSetUp = ({ kind, address, omlx }: Pick<AiBackendEntry, 'kind' | 'address' | 'omlx'>): boolean => kind !== 'openai' || omlx || address !== '';

/** Whether a message can go with this model: Claude Code has a choice of its own, a server's model needs a name; `kind` null: nobody. */
export const hasModel = (choice: { kind: AiKind | null; model: string }): boolean => choice.kind === 'claude-code' || (choice.kind !== null && choice.model !== '');

/** `openai-1`, `claude-1`, …: the lowest number that no entry has. */
export function freeId(kind: 'openai' | 'claude', list: ReadonlyArray<Pick<AiBackendEntry, 'id'>>): string {
  const taken = new Set(list.map((b) => b.id));
  let n = 1;
  while (taken.has(`${kind}-${n}`)) n++;
  return `${kind}-${n}`;
}

/** Whether the list takes one more of `kind`: Claude Code and oMLX are there once. */
export function canAdd(kind: AiAddKind, list: ReadonlyArray<Pick<AiBackendEntry, 'id' | 'kind' | 'omlx'>>): boolean {
  if (list.length >= AI_BACKENDS_MAX) return false;
  if (kind === 'claude-code') return !list.some((b) => b.kind === 'claude-code');
  // (a file written by hand may give another entry the ID)
  return kind !== 'omlx' || !list.some((b) => b.omlx || b.id === 'omlx');
}

/** The entry that Add makes: on, with nothing filled in. */
export function newEntry(kind: AiAddKind, list: ReadonlyArray<Pick<AiBackendEntry, 'id'>>): AiBackendEntry {
  const entry = { on: true, name: '', address: '', omlx: false, path: '' };
  if (kind === 'claude-code') return { ...entry, id: 'claude-code', kind };
  if (kind === 'omlx') return { ...entry, id: 'omlx', kind: 'openai', omlx: true };
  return { ...entry, id: freeId(kind, list), kind };
}

/** Anthropic's own server has Claude Code's models too: there they are paid for by use, not by the plan. */
const ANTHROPIC_HOST = 'api.anthropic.com';
const BILLED = 'billed as API use';

/** What an entry is called: the user's name for it, else Claude Code, oMLX, or its server's host. */
export function entryName({ kind, name, address, omlx }: AiBackendEntry): string {
  if (kind === 'claude-code') return 'Claude Code';
  if (omlx) return 'oMLX';
  if (name) return name;
  if (address) return new URL(address).host;
  return kind === 'claude' ? ANTHROPIC_HOST : 'OpenAI Endpoint';
}

/** The title of an entry's group in the model menu, and what stands beside it. */
export function groupName({ kind, name, where }: AiBackendView): { title: string; beside: string | null } {
  if (kind === 'claude-code') return { title: 'Runs the Claude Code program', beside: null };
  // a server without a name is called by its host, which is not said twice
  const place = name === where || name.startsWith(`${where}:`) ? [] : [where];
  const beside = [...place, ...(where === ANTHROPIC_HOST ? [BILLED] : [])].join(', ');
  return { title: name, beside: beside || null };
}

/** Where a favorite of the entry runs, as its row in Favorites says it. */
export const runsAt = ({ name, where }: AiBackendView): string => (where === ANTHROPIC_HOST ? `${name}, ${BILLED}` : name);

/** Where the text goes, as the line under the side bar's model button says it. */
export const sentTo = (where: string): string => (where === ANTHROPIC_HOST ? `${where}, ${BILLED}` : where);
