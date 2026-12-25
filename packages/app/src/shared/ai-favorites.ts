/**
 * The favorite models of the AI side bar (docs/27-ai-side-bar.md §7): what settings.json keeps of
 * each in `ai.favorites`, and how the list is read and changed. A kind of model is an ID here and
 * nothing else: which kinds there are, and which names each takes, the settings say (`fits`).
 */

import type { AiBackendId } from './ai-api.ts';

export interface AiFavorite {
  backend: AiBackendId;
  /** The model's name, as the kind takes it; '': the kind's own choice. */
  model: string;
  /** Its name for the user when it was made a favorite, shown until its list is there. */
  label: string;
  /** Only as a window is told it: its entry is on and has no address yet. Never saved. */
  noAddress?: true;
}

export const MAX_FAVORITES = 50;

/** A kind's ID, a model's name (main/settings.ts `AI_MODEL_MAX`) and a label: printable, at most 200 characters. */
const printable = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(v);

/** Whether the list has this model of this kind. */
export const isFavorite = (list: readonly AiFavorite[], backend: AiBackendId, model: string): boolean => list.some((f) => f.backend === backend && f.model === model);

/** One entry, or null where something in it is wrong. */
function readFavorite(raw: unknown): AiFavorite | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { backend, model, label } = raw as Record<string, unknown>;
  if (!printable(backend) || !backend || !printable(model) || !printable(label)) return null;
  return { backend: backend as AiBackendId, model: model.trim(), label: label.trim() };
}

/**
 * Checked entry by entry: a wrong one is left out, the second of two that name one model too.
 * `fits`: what else an entry has to be, for its kind.
 */
export function readFavorites(raw: unknown, fits: (one: AiFavorite) => boolean = () => true): AiFavorite[] {
  const list: AiFavorite[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (list.length === MAX_FAVORITES) break;
    const one = readFavorite(entry);
    if (one && fits(one) && !isFavorite(list, one.backend, one.model)) list.push(one);
  }
  return list;
}

/** Without it if it is one, else with it at the end; a full list takes no more. */
export function toggleFavorite(list: readonly AiFavorite[], one: AiFavorite): AiFavorite[] {
  if (isFavorite(list, one.backend, one.model)) return list.filter((f) => f.backend !== one.backend || f.model !== one.model);
  return list.length < MAX_FAVORITES ? [...list, one] : [...list];
}
