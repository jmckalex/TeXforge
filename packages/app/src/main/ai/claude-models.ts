/**
 * The versions of Claude Code's models (docs/24-ai-side-bar.md §5). The program lists them itself
 * in its answer to `initialize` (claude-code.ts asks); here the list is read from that answer and
 * made into the rows of the model menu and of Settings: Claude Code's own choice, each version of
 * the families offered, the newest first, and the saved model if it is none of them. No version is
 * written down here.
 *
 * The answer also names the user's account. Of the whole of it, only each model's value, the
 * model it stands for, its name and the levels of effort it takes are taken.
 */
import type { AiModel } from '../../shared/ai-api.ts';
import { AI_EFFORTS, type AiEffort } from '../../shared/ai-effort.ts';

export interface ClaudeModel {
  /** What `--model` takes. */
  value: string;
  /** The model it stands for. */
  resolved: string;
  /** What the list calls it; null if that is no name. */
  name: string | null;
  /** The levels `--effort` has for it, the least first. */
  efforts: AiEffort[];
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
const efforts = (v: unknown): AiEffort[] => (Array.isArray(v) ? AI_EFFORTS.filter((level) => v.includes(level)) : []);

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
  const models = listed.slice(0, MOST).flatMap((m: { value?: unknown; resolvedModel?: unknown; displayName?: unknown; supportedEffortLevels?: unknown } | null): ClaudeModel[] => {
    const own = value(m?.value);
    return own === null ? [] : [{ value: own, resolved: value(m?.resolvedModel) ?? own, name: name(m?.displayName), efforts: efforts(m?.supportedEffortLevels) }];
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

/** The list's models of a family, each version once, the newest first. */
function versionsOf(models: readonly ClaudeModel[], family: string): Array<{ model: ClaudeModel; version: Version }> {
  const found = models.flatMap((model) => {
    const version = model.value === 'default' ? null : versionOf(model.resolved);
    return version?.family === family ? [{ model, version }] : [];
  });
  found.sort((a, b) => b.version.major - a.version.major || b.version.minor - a.version.minor);
  return found.filter(({ version }, i) => version.name !== found[i - 1]?.version.name);
}

interface Row {
  id: string;
  label: string;
  model: string;
  /** Undefined while they are not known. */
  efforts: AiEffort[] | undefined;
}

/**
 * The rows for Claude Code, `saved` being the model in the settings ('': its own choice): one of
 * them always has that value, so that the choice made is never changed, and no two name the same
 * model. `models`: what the program told; null: nothing yet, and the rows have their plain names.
 * A version is chosen by its full name, so that the choice stays with it: a short name such as
 * `opus` moves on to the next version with the program. A row from the list says every name of its
 * model where its `id` is not all of them (`names`), so that a favorite is found again.
 */
export function claudeRows(models: readonly ClaudeModel[] | null, saved: string): AiModel[] {
  const list = models ?? [];
  const standard = list.find((m) => m.value === 'default');
  // its own name is "Default (recommended)": the model it stands for says the version
  const standing = standard ? (versionOf(standard.resolved)?.name ?? list.find((m) => m !== standard && m.resolved === standard.resolved)?.name) : null;
  const rows: Row[] = [
    { id: '', label: standing ? `${CHOICE} (${standing})` : CHOICE, model: '', efforts: standard?.efforts },
    ...FAMILIES.flatMap((family): Row[] => {
      const listed = versionsOf(list, family);
      if (!listed.length) return [{ id: family, label: capital(family), model: family, efforts: undefined }];
      return listed.map(({ model, version }) => ({ id: model.resolved, label: version.name, model: model.resolved, efforts: model.efforts }));
    }),
  ];
  /** The full name first, then the others; undefined where `id` is the only one. */
  const names = (r: Row): string[] | undefined => {
    // Claude Code's own choice is saved as '', also where the settings name it `default`
    if (r === rows[0]) return r.id === '' ? undefined : [''];
    const all = list.filter((m) => m.value !== 'default' && m.resolved === r.model).map((m) => m.value);
    const found = all.length ? [...new Set([r.model, ...all])] : [];
    return found.some((n) => n !== r.id) ? found : undefined;
  };
  const done = (): AiModel[] =>
    rows.map((r) => {
      const all = names(r);
      return { id: r.id, label: r.label, ...(r.efforts ? { efforts: r.efforts } : {}), ...(all ? { names: all } : {}) };
    });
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
    rows.push({ id: saved, label: (known && nameOf(known)) ?? version?.name ?? short, model, efforts: known?.efforts });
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
