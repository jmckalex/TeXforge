/**
 * The versions of Claude Code's models (docs/24-ai-side-bar.md §5). The program lists them itself
 * in its answer to `initialize` (claude-code.ts asks); here the list is read from that answer and
 * made into the rows of the model menu and of Settings: Claude Code's own choice, the newest of
 * each family, and the saved model if it is none of them. No version is written down here.
 *
 * The answer also names the user's account. Of the whole of it, only each model's value, the
 * model it stands for and its name are taken.
 */
import type { AiModel } from '../../shared/ai-api.ts';

export interface ClaudeModel {
  /** What `--model` takes. */
  value: string;
  /** The model it stands for. */
  resolved: string;
  /** What the list calls it; null if that is no name. */
  name: string | null;
}

/** The families offered, in the menu's order. */
const FAMILIES = ['fable', 'opus', 'sonnet'];
const CHOICE = 'Claude Code’s choice';
/** More of a list than this is not read. */
const MOST = 100;

/** The list is text from outside: what a model's value, and its name, may look like. */
const VALUE = /^[A-Za-z0-9][\w.:/@[\]-]{0,199}$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,()+·-]{0,39}$/u;

const value = (v: unknown): string | null => (typeof v === 'string' && VALUE.test(v) ? v : null);
const name = (v: unknown): string | null => (typeof v === 'string' && NAME.test(v.trim()) ? v.trim() : null);

/**
 * The models of the answer to `initialize` (request "1"), if `line` is that answer: null if it is
 * an error or lists none. Undefined: another line. Nothing is logged here, and an error of the
 * reading is dropped, as its words would quote the line.
 */
export function readModelList(line: string): ClaudeModel[] | null | undefined {
  let message: { type?: unknown; response?: { subtype?: unknown; request_id?: unknown; response?: { models?: unknown } } } | null;
  try {
    message = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (message?.type !== 'control_response' || message.response?.request_id !== '1') return undefined;
  const listed = message.response.subtype === 'success' ? message.response.response?.models : null;
  if (!Array.isArray(listed)) return null;
  const models = listed.slice(0, MOST).flatMap((m: { value?: unknown; resolvedModel?: unknown; displayName?: unknown } | null): ClaudeModel[] => {
    const own = value(m?.value);
    return own === null ? [] : [{ value: own, resolved: value(m?.resolvedModel) ?? own, name: name(m?.displayName) }];
  });
  return models.length ? models : null;
}

interface Version {
  family: string;
  major: number;
  minor: number;
  /** 'Opus 5.5' */
  name: string;
}

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** What a model's full name says (claude-opus-5-5, claude-haiku-4-5-20251001); null for another. */
function versionOf(model: string): Version | null {
  const m = /^claude-([a-z]{2,20})-(\d{1,3})(?:-(\d{1,3}))?(?:-\d{8})?$/.exec(model);
  if (!m) return null;
  const [, family, major, minor] = m as unknown as [string, string, string, string?];
  return { family, major: Number(major), minor: Number(minor ?? 0), name: `${capital(family)} ${major}${minor === undefined ? '' : `.${minor}`}` };
}

const nameOf = (m: ClaudeModel): string | null => versionOf(m.resolved)?.name ?? m.name;

/** The newest model of a family in the list; of two of one version, the first. */
function newest(models: readonly ClaudeModel[], family: string): ClaudeModel | null {
  let best: { model: ClaudeModel; version: Version } | null = null;
  for (const model of models) {
    const version = model.value === 'default' ? null : versionOf(model.resolved);
    if (version?.family !== family) continue;
    if (!best || version.major > best.version.major || (version.major === best.version.major && version.minor > best.version.minor)) best = { model, version };
  }
  return best?.model ?? null;
}

/**
 * The rows for Claude Code, `saved` being the model in the settings ('': its own choice): one of
 * them always has that value, so that the choice made is never changed, and no two name the same
 * model. `models`: what the program told; null: nothing yet, and the rows have their plain names.
 */
export function claudeRows(models: readonly ClaudeModel[] | null, saved: string): AiModel[] {
  const list = models ?? [];
  const standard = list.find((m) => m.value === 'default');
  // its own name is "Default (recommended)": the model it stands for says the version
  const standing = standard ? (versionOf(standard.resolved)?.name ?? list.find((m) => m !== standard && m.resolved === standard.resolved)?.name) : null;
  const rows = [
    { id: '', label: standing ? `${CHOICE} (${standing})` : CHOICE, model: '' },
    ...FAMILIES.map((family) => {
      const m = newest(list, family);
      return m ? { id: m.value, label: nameOf(m)!, model: m.resolved } : { id: family, label: capital(family), model: family };
    }),
  ];
  const done = (): AiModel[] => rows.map(({ id, label }) => ({ id, label }));
  if (rows.some((r) => r.id === saved)) return done();
  if (saved === 'default') {
    rows[0]!.id = saved;
    return done();
  }
  const known = list.find((m) => m.value === saved) ?? list.find((m) => m.resolved === saved);
  const model = known?.resolved ?? saved;
  const version = versionOf(model);
  // the row of the same model takes the saved value; before the list is there, the row of its family
  const same = rows.slice(1).find((r) => r.model === model || (!models && r.model === version?.family));
  if (same) {
    same.id = saved;
    if (!models && version) same.label = version.name;
  } else {
    const short = FAMILIES.includes(saved) || saved === 'haiku' ? capital(saved) : saved;
    rows.push({ id: saved, label: (known && nameOf(known)) ?? version?.name ?? short, model });
  }
  return done();
}

// ---------------------------------------------------------------------------- what the app knows

/** What Claude Code last told of its models while the app runs; never written anywhere. */
let told: readonly ClaudeModel[] | null = null;

/** Keeps what the program told (null: it did not). True if the names have changed with it. */
export function keepModels(models: readonly ClaudeModel[] | null): boolean {
  if (JSON.stringify(models) === JSON.stringify(told)) return false;
  told = models;
  return true;
}

/** The rows as the app knows them now. */
export const knownRows = (saved: string): AiModel[] => claudeRows(told, saved);
