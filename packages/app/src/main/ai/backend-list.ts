/**
 * The AI side bar's list of backends on main's side (docs/27-ai-side-bar.md §8): each entry of
 * `ai.backends` checked as it is read, a settings file from before the list made into one, who
 * answers and the choices for each entry checked against the list, where an entry's text and key
 * go, and what a window is told of it. settings.ts reads and writes the file. No electron.
 */

import path from 'node:path';

import type { AiBackendEntry, AiBackendId, AiBackendView, AiKind } from '../../shared/ai-api.ts';
import { AI_BACKENDS_MAX, AI_NAME_MAX, entryName, hasModel, isSetUp, newEntry } from '../../shared/ai-backends.ts';
import { AI_EFFORTS, type AiEffort } from '../../shared/ai-effort.ts';
import { readFavorites, type AiFavorite } from '../../shared/ai-favorites.ts';
import type { AiEntryField, AiPartEntry } from '../../shared/settings-window-api.ts';
import { checkAddress, placeOf } from './address.ts';
import { knownRows } from './claude-models.ts';

/** A model's name, a server's address and a program's path, in characters at most. */
export const AI_MODEL_MAX = 200;
export const AI_ADDRESS_MAX = 500;
export const AI_PATH_MAX = 1024;

/** Where a Claude endpoint without an address is (anthropic.ts ANTHROPIC_ADDRESS), as its key is kept by. */
const ANTHROPIC_SERVER = 'https://api.anthropic.com/v1';
/** The IDs there are: no other word could name a property of every object. */
const ID = /^(?:claude-code|omlx|openai(?:-[1-9]\d{0,3})?|claude-[1-9]\d{0,3})$/;
const KINDS: readonly unknown[] = ['claude-code', 'openai', 'claude'] satisfies AiKind[];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** At most `max` characters, all of them printable. */
const printable = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
export const modelName = (v: unknown): v is string => printable(v, AI_MODEL_MAX);

/** A server's address as it is kept: '' or what checkAddress() makes of it; null when refused. */
export function aiAddress(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > AI_ADDRESS_MAX) return null;
  if (v.trim() === '') return '';
  const checked = checkAddress(v);
  return checked.ok && checked.address.length <= AI_ADDRESS_MAX ? checked.address : null;
}

/** Claude Code's program: '' (TeXforge looks for it) or a full path. */
export function programPath(v: unknown): v is string {
  return typeof v === 'string' && v.length <= AI_PATH_MAX && !/\p{Cc}/u.test(v) && (v.trim() === '' || path.isAbsolute(v.trim()));
}

// ---------------------------------------------------------------- the list

/** The list of a new user: Claude Code, on, and oMLX, off. Nobody answers until a model is chosen. */
export function defaultBackends(): AiBackendEntry[] {
  return [newEntry('claude-code', []), { ...newEntry('omlx', []), on: false }];
}

/**
 * One entry of `ai.backends`, or null where it is none: with a wrong ID, kind or address the text
 * could go elsewhere than meant, so the whole entry is left out. Another wrong field has its
 * default, and `wrong` is told its name. `others`: the entries before it.
 */
export function readEntry(raw: unknown, others: readonly AiBackendEntry[], wrong: (field: string) => void): AiBackendEntry | null {
  if (!isObj(raw)) return null;
  const { id, kind, omlx = false } = raw;
  if (typeof id !== 'string' || !ID.test(id) || !KINDS.includes(kind) || others.some((b) => b.id === id)) return null;
  // Claude Code is there once, by its ID
  if ((kind === 'claude-code') !== (id === 'claude-code')) return null;
  const openai = kind === 'openai';
  if (openai && (typeof omlx !== 'boolean' || (omlx && others.some((b) => b.omlx)))) return null;
  const address = kind === 'claude-code' ? '' : aiAddress(raw.address ?? '');
  if (address === null) return null;
  // off unless it says on: nothing goes anywhere by a slip
  const entry: AiBackendEntry = { id, kind: kind as AiKind, on: false, name: '', address, omlx: openai && omlx === true, path: '' };
  if (raw.on !== undefined) typeof raw.on === 'boolean' ? (entry.on = raw.on) : wrong('on');
  if (raw.name !== undefined && kind !== 'claude-code' && !entry.omlx) printable(raw.name, AI_NAME_MAX) ? (entry.name = raw.name.trim()) : wrong('name');
  if (raw.path !== undefined && kind === 'claude-code') programPath(raw.path) ? (entry.path = raw.path.trim()) : wrong('path');
  return entry;
}

/** `ai.backends`, each entry checked, AI_BACKENDS_MAX at most; null where it is no list. */
export function readBackends(raw: unknown, problems: string[]): AiBackendEntry[] | null {
  if (!Array.isArray(raw)) {
    problems.push('ai.backends');
    return null;
  }
  const list: AiBackendEntry[] = [];
  for (const [i, one] of (raw as unknown[]).entries()) {
    if (list.length === AI_BACKENDS_MAX) {
      problems.push('ai.backends');
      break;
    }
    const at = `ai.backends[${i}]`;
    const entry = readEntry(one, list, (field) => problems.push(`${at}.${field}`));
    if (entry) list.push(entry);
    else problems.push(at);
  }
  return list;
}

// ---------------------------------------------------------------- a file from before the list

/** The fields of `ai` from before the list: read into it, and not written any more. */
export const OLD_AI_FIELDS = ['omlx', 'address', 'model', 'claudeModel', 'claudeEffort', 'claudePath'] as const;

/**
 * The `ai` of a file from before the list (no `backends`), with a list: Claude Code, on, with its
 * path; then the server that was set up, on, with the ID 'openai', so that favorites and
 * conversations keep it, or else the ready-made oMLX, off (with that ID too, where the file has a
 * model or favorites of a server that is not set up any more). Models, effort, who answers and
 * favorites stay what they were. An old field that is wrong is named in `problems`.
 */
export function upgradeAi(old: Obj, problems: string[]): Obj {
  const { omlx: oldOmlx, address: oldAddress, model, claudeModel, claudeEffort, claudePath, backend, favorites, ...rest } = old;
  let omlx = false;
  if (oldOmlx !== undefined) typeof oldOmlx === 'boolean' ? (omlx = oldOmlx) : problems.push('ai.omlx');
  let address = '';
  if (oldAddress !== undefined) {
    const read = aiAddress(oldAddress);
    if (read === null) problems.push('ai.address');
    else address = read;
  }
  const claude = newEntry('claude-code', []);
  if (claudePath !== undefined) programPath(claudePath) ? (claude.path = claudePath.trim()) : problems.push('ai.claudePath');
  let serverModel = '';
  if (model !== undefined) modelName(model) ? (serverModel = model.trim()) : problems.push('ai.model');
  const setUp = omlx || address !== '';
  const held = setUp || serverModel !== '' || (Array.isArray(favorites) && favorites.some((f) => isObj(f) && f.backend === 'openai'));
  // (an address typed before oMLX was turned on is kept, though oMLX's own counts)
  const server: AiBackendEntry = setUp ? { ...newEntry('omlx', []), id: 'openai', omlx, address } : { ...newEntry('omlx', []), ...(held ? { id: 'openai' } : {}), on: false };
  const models: Record<AiBackendId, string> = {};
  const efforts: Record<AiBackendId, string> = {};
  if (serverModel) models['openai'] = serverModel;
  if (claudeModel !== undefined) {
    if (!modelName(claudeModel) || claudeModel.trim().startsWith('-')) problems.push('ai.claudeModel');
    else if (claudeModel.trim()) models['claude-code'] = claudeModel.trim();
  }
  if (claudeEffort !== undefined && claudeEffort !== '') {
    if ((AI_EFFORTS as readonly unknown[]).includes(claudeEffort)) efforts['claude-code'] = claudeEffort as AiEffort;
    else problems.push('ai.claudeEffort');
  }
  // the old default was a server, which may not have been set up: then nobody answers
  if (backend !== undefined && backend !== 'openai' && backend !== 'claude-code') problems.push('ai.backend');
  return {
    ...rest,
    backends: [claude, server],
    backend: backend === 'claude-code' ? 'claude-code' : held ? 'openai' : '',
    models,
    efforts,
    ...(favorites === undefined ? {} : { favorites }),
  };
}

// ---------------------------------------------------------------- who answers, and with what

/** The part of `ai` that a window may change, and the list it is checked against. */
export interface AiChoices {
  backends: AiBackendEntry[];
  backend: AiBackendId;
  models: Record<AiBackendId, string>;
  efforts: Record<AiBackendId, AiEffort>;
  favorites: AiFavorite[];
}

/**
 * Who answers, and the models, efforts and favorites of the entries, from a file or a window's
 * patch: only for entries of the list, each name checked as its kind takes it. Of models and
 * efforts only those named change, '' taking one back; the favorites are replaced, the good ones
 * kept.
 */
export function mergeChoices(dst: AiChoices, src: Obj, problems: string[]): void {
  const entry = (id: unknown): AiBackendEntry | undefined => dst.backends.find((b) => b.id === id);
  if (src['backend'] !== undefined) src['backend'] === '' || entry(src['backend']) ? (dst.backend = src['backend'] as AiBackendId) : problems.push('ai.backend');

  /** `held` with each good choice of `raw`; `fits` gives the value to keep, or null. */
  const choices = <T extends string>(held: Record<AiBackendId, T>, raw: unknown, name: string, fits: (kind: AiKind, v: unknown) => string | null): Record<AiBackendId, T> => {
    if (!isObj(raw)) {
      problems.push(name);
      return held;
    }
    const out = { ...held };
    let wrong = false;
    for (const [id, value] of Object.entries(raw)) {
      const found = entry(id);
      const good = found ? fits(found.kind, value) : null;
      if (good === null) wrong = true;
      else if (good === '') delete out[id];
      else out[id] = good as T;
    }
    if (wrong) problems.push(name);
    return out;
  };
  // Claude Code would read a name that begins with "-" as an option of its own
  if (src['models'] !== undefined) dst.models = choices(dst.models, src['models'], 'ai.models', (kind, v) => (modelName(v) && !(kind === 'claude-code' && v.trim().startsWith('-')) ? v.trim() : null));
  if (src['efforts'] !== undefined) dst.efforts = choices(dst.efforts, src['efforts'], 'ai.efforts', (kind, v) => (v === '' || (kind !== 'openai' && (AI_EFFORTS as readonly unknown[]).includes(v)) ? (v as string) : null));

  const favorites = src['favorites'];
  if (favorites === undefined) return;
  // a server's model needs a name; Claude Code's '' is its own choice
  const good = readFavorites(favorites, ({ backend, model }) => {
    const found = entry(backend);
    return found !== undefined && (found.kind === 'claude-code' ? !model.startsWith('-') : model !== '');
  });
  // of a list with something wrong in it, the good entries are kept
  if (Array.isArray(favorites)) dst.favorites = good;
  if (!Array.isArray(favorites) || good.length < favorites.length) problems.push('ai.favorites');
}

// ---------------------------------------------------------------- where an entry goes

/** The address whose saved key an entry uses, '' for none: oMLX keeps its own key, Claude Code has none. */
export function serverAddress({ kind, address, omlx }: AiBackendEntry): string {
  if (kind === 'claude-code' || omlx) return '';
  return kind === 'claude' ? address || ANTHROPIC_SERVER : address;
}

/** What a window is told of the entries that are on and set up. `models`: the model chosen for each. */
export function backendViews(backends: readonly AiBackendEntry[], models: Readonly<Record<AiBackendId, string>>): AiBackendView[] {
  return backends
    .filter((b) => b.on && isSetUp(b))
    .map((b): AiBackendView => {
      const { id, kind } = b;
      const name = entryName(b);
      if (kind === 'claude-code') return { id, kind, name, where: 'Anthropic, through Claude Code', models: knownRows(models[id] ?? '') };
      return { id, kind, name, where: b.omlx ? 'On this Mac' : placeOf(serverAddress(b)), models: [] };
    });
}

// ---------------------------------------------------------------- the Settings window's list

/**
 * The list as the Settings window's part shows it (main/settings-window.ts): every entry, on or
 * off, with its words and choices, where its text goes and the server whose key it sends. `omlx`:
 * oMLX's address, null where it is not set up. No key.
 */
export function partEntries(ai: AiChoices, omlx: string | null, hasKey: (server: string) => boolean): AiPartEntry[] {
  return ai.backends.map((b) => {
    const { id, kind, on, name, address, path } = b;
    const server = serverAddress(b);
    const where = kind === 'claude-code' ? 'Anthropic, through Claude Code' : placeOf(b.omlx ? (omlx ?? '') : server);
    return { id, kind, omlx: b.omlx, on, name, title: entryName(b), address, path, model: ai.models[id] ?? '', effort: ai.efforts[id] ?? '', where, server, keySaved: server !== '' && hasKey(server) };
  });
}

/** What goes with an entry that is removed: the key of its server if no other entry sends it, and its favorites. */
export function whatGoes(ai: AiChoices, id: AiBackendId, hasKey: (server: string) => boolean): { key: string; favorites: number } {
  const entry = ai.backends.find((b) => b.id === id);
  const server = entry ? serverAddress(entry) : '';
  const shared = ai.backends.some((b) => b.id !== id && serverAddress(b) === server);
  return { key: server !== '' && !shared && hasKey(server) ? server : '', favorites: ai.favorites.filter((f) => f.backend === id).length };
}

/** The entry goes, with what was chosen for it; where it answered, nobody does now. */
export function removeEntry(ai: AiChoices, id: AiBackendId): void {
  ai.backends = ai.backends.filter((b) => b.id !== id);
  delete ai.models[id];
  delete ai.efforts[id];
  ai.favorites = ai.favorites.filter((f) => f.backend !== id);
  if (ai.backend === id) ai.backend = '';
}

/** Who answers the next message, '' for nobody: the chosen entry, on, with a server, and with a model where it needs one. */
function answering({ backends, backend, models }: AiChoices): AiBackendId {
  const entry = backends.find((b) => b.id === backend);
  return entry?.on && isSetUp(entry) && hasModel({ kind: entry.kind, model: models[entry.id] ?? '' }) ? entry.id : '';
}

/**
 * A field of an entry changes, as checkAiEntry() (settings-form.ts) made its value. A model chosen
 * while nobody answers makes its entry the one that does, if it is on.
 */
export function setEntry(ai: AiChoices, id: AiBackendId, field: AiEntryField, value: string | boolean): void {
  if (field === 'model') {
    const nobody = !answering(ai);
    mergeChoices(ai, { models: { [id]: value } }, []);
    const entry = ai.backends.find((b) => b.id === id);
    if (nobody && entry?.on && hasModel({ kind: entry.kind, model: ai.models[id] ?? '' })) ai.backend = id;
  } else if (field === 'effort') mergeChoices(ai, { efforts: { [id]: value } }, []);
  else ai.backends = ai.backends.map((b) => (b.id === id ? { ...b, [field]: value } : b));
}
