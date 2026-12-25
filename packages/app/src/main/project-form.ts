/**
 * The Project Settings window's form (main/project-settings-window.ts), made from PROJECT_KEYS
 * (project-settings.ts): a control for each key TeXforge reads in `.texforge.toml`, showing what
 * the file says, and a value checked by the same readers that read the file (`parseProjectToml`,
 * the wrap package's `settingsFromWrapTable`) before toml-edit.ts writes it into the file, one key
 * at a time, every other byte as it was. "Not set" removes the key; the file is made only when a
 * value is first set.
 *
 * Nothing written here lets the project run programs or read more than it does: the file may ask
 * for full shell escape (`build.shell-escape`), but the permission to run programs is the user's,
 * kept by main outside the project (programs.ts) and given only in its own question, and files
 * outside the project are the user's own setting. The window shows both as lines; the one about
 * programs, and full shell escape without the permission, have a button that runs main's own
 * command (Allow Programs…, which asks; Stop Allowing Programs). Only the keys of PROJECT_KEYS can
 * be set, and a value only from their readers' lists.
 *
 * The Document section also has a row for a document's own engine (`[engines]`, keyed by the
 * document's path; ids `engines:<path>`): a row for each document of the project when there are
 * at most `ROW_PER_DOCUMENT`; past that, a row for each document `[engines]` names and each one
 * chosen in *Add a file…* (`engines-add`; main keeps those while the window is open), so that the
 * window stays short. *As the project* takes the entry out.
 */

import { parse } from 'smol-toml';
import { DEFAULT_SETTINGS, settingsFromWrapTable } from '@texforge/wrap';

import type { ProjectInfo } from '../shared/api.ts';
import type { FormAction, FormField, FormModel, FormSection, HelpPiece } from '../shared/settings-window-api.ts';
import { engineKey, pathKey } from '../shared/standalone.ts';
import { defaultProjectSettings, ENGINES, engineEntries, type EngineEntry, parseProjectToml, PROJECT_FILE, PROJECT_KEYS, type ProjectKey } from './project-settings.ts';
import type { UserSettings } from './settings.ts';
import { helpPieces } from './settings-form.ts';
import { setTomlValue, TomlEditRefused, tomlValue, type TomlValue } from './toml-edit.ts';

const TITLES: Record<ProjectKey['table'], string> = { project: 'Document', wrap: 'Wrapping', build: 'Typesetting', notes: 'Notes' };
const MAX_LIST = 200;
const MAX_WORD = 200;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ProjectFormInput {
  /** `.texforge.toml`, or null if there is none. */
  text: string | null;
  /** The project's documents of their own (main-file.ts `projectDocuments`). */
  documents: readonly string[];
  /** The project as it is now (what applies: its document, engine and build settings). */
  info: Pick<ProjectInfo, 'main' | 'build'>;
  user: Pick<UserSettings, 'editor'>;
  /** Documents given a row with *Add a file…* while the window is open (`ADD_FILE_ENGINE`). */
  added?: readonly string[];
  /**
   * AI assistants (docs/23 §8): whether the user's settings let one connect to a window
   * (`assistantConnects`), whether MCP support is on at all, and this project's answer (null: not
   * asked yet).
   */
  assistant?: { setting: boolean; mcp?: boolean; answer: 'allow' | 'deny' | null };
}

/** A document's own engine: `engines:<its path>`. */
export const FILE_ENGINE = 'engines:';
/** *Add a file…*: a document to give a row of its own (no entry until an engine is chosen). */
export const ADD_FILE_ENGINE = 'engines-add';
/** Up to this many documents, each has a row for its engine; past it, only those named or added. */
export const ROW_PER_DOCUMENT = 6;

const idOf = (k: ProjectKey): string => `${k.table}.${k.key}`;
const ALLOW: FormAction = { id: 'allow-programs', label: 'Allow Programs…' };
const STOP: FormAction = { id: 'stop-programs', label: 'Stop Allowing Programs' };
const FORGET_ASSISTANT: FormAction = { id: 'forget-assistant', label: 'Forget the Answer' };
const labelOf = (k: ProjectKey, v: string): string => k.labels?.[v] ?? v;

/** The warnings the readers give for `[table] key = value`: none if they take it. */
export function readerWarnings(k: ProjectKey, value: TomlValue): string[] {
  const r = parseProjectToml(`[${k.table}]\n${k.key} = ${tomlValue(value)}\n`);
  const warnings = [...r.warnings];
  if (k.table === 'wrap') warnings.push(...settingsFromWrapTable(r.settings.wrap.table).warnings);
  return warnings;
}

/** Why a value is refused for `k`, in words for the window. */
export function projectMessage(k: ProjectKey): string {
  switch (k.kind) {
    case 'file':
      return 'Choose a document of the project.';
    case 'choice':
      return `Choose one of: ${(k.values ?? []).map((v) => labelOf(k, v)).join(', ')}.`;
    case 'integer':
      return `Enter a whole number, ${k.min ?? 0} or more.`;
    case 'list':
      return `Enter words separated by commas, each at most ${MAX_WORD} characters.`;
    case 'boolean':
      return `Choose ${labelOf(k, 'true')} or ${labelOf(k, 'false')}.`;
    case 'text':
      return 'Enter a file name, such as house.ist, or a path inside the project’s folder with “/”.';
  }
}

/** What applies to `k` while the file does not set it. */
function unsetText(k: ProjectKey, input: ProjectFormInput): string {
  const id = idOf(k);
  if (id === 'project.main') return 'found by TeXforge';
  if (id === 'project.engine') return 'from the document';
  if (id === 'wrap.mode') return `your setting (${labelOf(k, input.user.editor.wrap.mode)})`;
  if (id === 'wrap.column') return `${input.user.editor.wrap.column}, your setting`;
  if (id === 'wrap.brace-indent') return `your setting (${labelOf(k, String(input.user.editor.wrap.braceIndent))})`;
  if (id === 'wrap.item-indent') return `your setting (${labelOf(k, input.user.editor.wrap.itemIndent)})`;
  if (id === 'build.index-style') return 'the document’s style, else none';
  if (k.table === 'notes') return 'none; each person’s own apply';
  if (k.table === 'wrap') {
    const d = (DEFAULT_SETTINGS as unknown as Obj)[k.key];
    if (Array.isArray(d)) return d.length === 0 ? 'none' : d.join(', ');
    return typeof d === 'string' ? labelOf(k, d) : String(d);
  }
  const d = (defaultProjectSettings().build as Obj)[k.key === 'shell-escape' ? 'shellEscape' : k.key];
  return typeof d === 'string' ? labelOf(k, d) : '';
}

function fieldFor(k: ProjectKey, raw: unknown, input: ProjectFormInput): FormField {
  const id = idOf(k);
  // "off", the earlier name of soft wrap, is still read (the file is left as it is)
  if (id === 'wrap.mode' && raw === 'off') raw = 'soft';
  const help = helpPieces(k.help);
  const unset = unsetText(k, input);
  let problem: string | undefined;
  if (raw !== undefined) {
    const ok = (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' || (Array.isArray(raw) && raw.every((x) => typeof x === 'string'))) && readerWarnings(k, raw as TomlValue).length === 0;
    if (!ok) {
      problem = `${PROJECT_FILE} has ${k.key} = ${JSON.stringify(raw)}, which is ignored. ${projectMessage(k)}`;
      raw = undefined;
    }
  }
  const base = { id, label: k.label, help, ...(problem ? { problem } : {}) };
  switch (k.kind) {
    case 'file': {
      const docs = [...input.documents];
      if (typeof raw === 'string' && !docs.includes(raw)) docs.push(raw);
      const choices = [{ value: '', label: `Not set: ${unset}` }, ...docs.map((d) => ({ value: d, label: input.documents.includes(d) ? d : `${d} (not a document of the project)` }))];
      return { ...base, control: { kind: 'choice', choices }, value: typeof raw === 'string' ? raw : '' };
    }
    case 'choice': {
      const choices = [{ value: '', label: `Not set: ${unset}` }, ...(k.values ?? []).map((v) => ({ value: v, label: labelOf(k, v) }))];
      // full shell escape and the installed biber are only asked for: without the permission the
      // project is typeset restricted, and the installed biber does not run
      const shell = id === 'build.shell-escape' && raw === 'full';
      const biber = id === 'build.biber' && raw === 'native';
      const waiting = (shell || biber) && !input.info.build.nativePrograms;
      const notice = waiting
        ? { notice: shell ? 'Programs stay restricted until you allow this project to run them.' : 'The installed biber runs only once you allow this project to run programs.', action: ALLOW }
        : {};
      return { ...base, ...notice, control: { kind: 'choice', choices }, value: typeof raw === 'string' ? raw : '' };
    }
    case 'integer':
      return {
        ...base,
        hint: `a whole number, ${k.min ?? 0} or more; empty: ${unset}`,
        control: { kind: 'number', min: k.min ?? 0, step: 1, integer: true, placeholder: unset },
        value: typeof raw === 'number' ? raw : '',
      };
    case 'list':
      return { ...base, control: { kind: 'list', placeholder: unset }, value: Array.isArray(raw) ? raw.join(', ') : '' };
    case 'boolean': {
      // a popup rather than a switch: "not set" (each person's own setting) is a value of its own
      const choices = [{ value: '', label: `Not set: ${unset}` }, ...['true', 'false'].map((v) => ({ value: v, label: labelOf(k, v) }))];
      return { ...base, control: { kind: 'choice', choices }, value: typeof raw === 'boolean' ? String(raw) : '' };
    }
    case 'text':
      return { ...base, control: { kind: 'text', maxLength: MAX_WORD, placeholder: unset }, value: typeof raw === 'string' ? raw : '' };
  }
}

const ENGINE_KEY = PROJECT_KEYS.find((k) => k.table === 'project' && k.key === 'engine')!;

/** The rows for documents' own engines (`[engines]`), and *Add a file…* when not every document has one. */
function engineRows(doc: Obj, input: ProjectFormInput): FormField[] {
  const entries = isObj(doc.engines) ? engineEntries(doc.engines) : [];
  const byFile = new Map<string, EngineEntry>();
  for (const e of entries) if (e.file !== undefined && !e.problem) byFile.set(pathKey(e.file), e);
  // a bad value still gets its row, with what is wrong
  for (const e of entries) if (e.file !== undefined && !byFile.has(pathKey(e.file))) byFile.set(pathKey(e.file), e);
  const project = isObj(doc.project) && (ENGINES as readonly unknown[]).includes(doc.project.engine) ? (doc.project.engine as string) : undefined;
  const asProject = `As the project: ${project ? labelOf(ENGINE_KEY, project) : 'from the document'}`;
  const added = new Set((input.added ?? []).map(pathKey));
  const every = input.documents.length <= ROW_PER_DOCUMENT;
  const rows: string[] = input.documents.filter((d) => every || byFile.has(pathKey(d)) || added.has(pathKey(d)));
  const isDocument = new Set(input.documents.map(pathKey));
  for (const e of byFile.values()) if (!isDocument.has(pathKey(e.file!))) rows.push(e.file!);
  const help = helpPieces('This document’s own engine (`[engines]`), before the project’s.');
  const choices = [{ value: '', label: asProject }, ...ENGINES.map((v) => ({ value: v, label: labelOf(ENGINE_KEY, v) }))];
  const fields: FormField[] = rows.map((file) => {
    const e = byFile.get(pathKey(file));
    const problem = e?.problem ? `${PROJECT_FILE} has ${e.problem}, which is ignored. ${projectMessage(ENGINE_KEY)}` : undefined;
    return {
      id: `${FILE_ENGINE}${file}`,
      label: isDocument.has(pathKey(file)) ? `Engine for ${file}` : `Engine for ${file} (not a document of the project)`,
      help,
      ...(problem ? { problem } : {}),
      control: { kind: 'choice', choices },
      value: e?.engine !== undefined && !e.problem ? e.engine : '',
    };
  });
  const others = input.documents.filter((d) => !rows.includes(d));
  if (!every && others.length > 0) {
    fields.push({
      id: ADD_FILE_ENGINE,
      label: 'Engine for another document',
      help: helpPieces('Choose a document to give it a row of its own.'),
      control: { kind: 'choice', choices: [{ value: '', label: 'Add a file…' }, ...others.map((d) => ({ value: d, label: d }))] },
      value: '',
    });
  }
  return fields;
}

/**
 * `.texforge.toml` with the document `file`'s own engine set to `raw` (`''`: its entry taken out),
 * through the TOML editor: an entry for it already there, as written, is changed in place (a
 * second one for the same document goes); else one is added to `[engines]`. Only for a document
 * of the project, or one the table already names.
 */
function engineSet(text: string | null, file: string, raw: unknown, documents: readonly string[]): { ok: true; text: string | null } | { ok: false; message: string } {
  if (typeof raw !== 'string' || (raw !== '' && !(ENGINES as readonly string[]).includes(raw))) return { ok: false, message: projectMessage(ENGINE_KEY) };
  let table: Obj = {};
  if (text !== null) {
    try {
      const d = parse(text) as Obj;
      if (isObj(d.engines)) table = d.engines;
    } catch (err) {
      return { ok: false, message: `${PROJECT_FILE} was not changed: it is not valid TOML (${(err as Error).message.split('\n')[0]}).` };
    }
  }
  const want = pathKey(file);
  const keys = Object.keys(table).filter((k) => {
    const e = engineKey(k);
    return e.ok && pathKey(e.file) === want;
  });
  const document = documents.find((d) => pathKey(d) === want);
  if (document === undefined && keys.length === 0) return { ok: false, message: 'Choose a document of the project.' };
  if (raw === '' && keys.length === 0) return { ok: true, text };
  try {
    let out = text ?? '';
    const [first, ...rest] = keys;
    if (raw !== '') out = setTomlValue(out, 'engines', first ?? document!, raw);
    for (const k of raw === '' ? keys : rest) out = setTomlValue(out, 'engines', k, undefined);
    return { ok: true, text: out };
  } catch (err) {
    if (err instanceof TomlEditRefused) return { ok: false, message: `${PROJECT_FILE} was not changed: ${err.message}.` };
    throw err;
  }
}

/** The lines the window shows and does not change here: programs, files outside. */
function permissionNotes(input: ProjectFormInput): NonNullable<FormSection['notes']> {
  const notes: NonNullable<FormSection['notes']> = [];
  const programs: HelpPiece[] = helpPieces(
    'Biber and full shell escape run programs. Only you can allow that, in TeXforge’s own question: Allow Programs…, [[Project → Allow Programs for This Project…]], or the notice that offers it when a document needs a program. The permission is kept by TeXforge, outside the project; nothing in the project can give it ([Programs](#programs)).',
  );
  const allowed = input.info.build.nativePrograms;
  notes.push({
    id: 'programs',
    label: 'Programs',
    text: allowed ? 'This project may run programs on your computer.' : 'This project may not run programs on your computer.',
    help: programs,
    action: allowed ? STOP : ALLOW,
  });
  notes.push({
    id: 'outside',
    label: 'Files outside the project',
    text: input.info.build.outside === 'any' ? 'It may read any file your account can read.' : 'It reads outside its folder only the files you have allowed.',
    help: helpPieces('Your own setting decides, in [[TeXforge → Settings…]]; a project cannot change it ([Files outside the project](#files-outside-the-project)).'),
  });
  const a = input.assistant;
  if (a) {
    notes.push({
      id: 'assistant',
      label: 'AI assistant',
      text:
        a.answer === 'allow'
          ? `An AI assistant may connect to this project’s window${a.setting ? '' : ' (when your setting lets assistants connect)'}.`
          : a.answer === 'deny'
            ? 'You chose Don’t Allow: no AI assistant may connect to this project’s window.'
            : a.setting
              ? 'TeXforge will ask you the first time an assistant connects to this project’s window.'
              : a.mcp === false
                ? 'Assistants cannot use TeXforge: MCP support is off in your settings.'
                : 'Assistants cannot connect to windows: your setting is off.',
      help: helpPieces('An assistant that uses TeXforge’s MCP server may connect to the window only if your setting lets it ([[TeXforge → Settings…]], AI Assistant) and you answer Allow to TeXforge’s question for this project. Forget the Answer withdraws the answer: an assistant connected now is disconnected, and TeXforge asks again next time ([An assistant in the window](#ai-assistant-window)). The AI side bar works by the same setting and the same answer.'),
      ...(a.answer !== null ? { action: FORGET_ASSISTANT } : {}),
    });
  }
  return notes;
}

/** The window's form for the project; `fileProblem` when `.texforge.toml` is not TOML. */
export function projectForm(input: ProjectFormInput): { model: FormModel; fileProblem?: string } {
  let doc: Obj = {};
  let fileProblem: string | undefined;
  if (input.text !== null) {
    try {
      doc = parse(input.text) as Obj;
    } catch (err) {
      fileProblem = `${PROJECT_FILE} could not be read: ${(err as Error).message.split('\n')[0]}. Mend it by hand (Open ${PROJECT_FILE}); until then it is not changed here.`;
    }
  }
  const sections: FormSection[] = [];
  for (const k of PROJECT_KEYS) {
    let s = sections.find((x) => x.id === k.table);
    if (!s) sections.push((s = { id: k.table, title: TITLES[k.table], fields: [] }));
    const table = doc[k.table];
    s.fields.push(fieldFor(k, isObj(table) ? table[k.key] : undefined, input));
  }
  sections.find((x) => x.id === 'project')?.fields.push(...engineRows(doc, input));
  sections.push({ id: 'permissions', title: 'Programs and Files', fields: [], notes: permissionNotes(input) });
  return { model: { sections }, ...(fileProblem ? { fileProblem } : {}) };
}

/**
 * `.texforge.toml` with the key `id` set to a value from the window (`''` or an empty list: not
 * set, the key removed), checked by the readers; null when there is no file and nothing to set.
 */
export function projectSet(text: string | null, id: string, raw: unknown, documents: readonly string[]): { ok: true; text: string | null } | { ok: false; message: string } {
  if (id.startsWith(FILE_ENGINE)) return engineSet(text, id.slice(FILE_ENGINE.length), raw, documents);
  const k = PROJECT_KEYS.find((x) => idOf(x) === id);
  if (!k) return { ok: false, message: 'This setting is not changed here.' };
  let value: TomlValue | undefined;
  const refuse = (): { ok: false; message: string } => ({ ok: false, message: projectMessage(k) });
  switch (k.kind) {
    case 'file':
    case 'choice':
      if (typeof raw !== 'string') return refuse();
      if (raw === '') value = undefined;
      else if (k.kind === 'file' ? documents.includes(raw) : (k.values ?? []).includes(raw)) value = raw;
      else return refuse();
      break;
    case 'integer': {
      const t = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : null;
      if (t === null) return refuse();
      if (t === '') value = undefined;
      else if (/^[-+]?\d{1,9}$/.test(t)) value = Number(t);
      else return refuse();
      break;
    }
    case 'list': {
      if (typeof raw !== 'string') return refuse();
      const words = raw.split(/[\s,]+/).filter((w) => w.length > 0);
      if (words.length > MAX_LIST || words.some((w) => w.length > MAX_WORD)) return refuse();
      value = words.length > 0 ? words : undefined;
      break;
    }
    case 'boolean':
      if (typeof raw === 'boolean') value = raw;
      else if (raw === '') value = undefined;
      else if (raw === 'true' || raw === 'false') value = raw === 'true';
      else return refuse();
      break;
    case 'text': {
      if (typeof raw !== 'string') return refuse();
      const t = raw.trim();
      value = t === '' ? undefined : t;
      break;
    }
  }
  if (value !== undefined && readerWarnings(k, value).length > 0) return refuse();
  if (text === null && value === undefined) return { ok: true, text: null };
  try {
    return { ok: true, text: setTomlValue(text ?? '', k.table, k.key, value) };
  } catch (err) {
    if (err instanceof TomlEditRefused) return { ok: false, message: `${PROJECT_FILE} was not changed: ${err.message}.` };
    throw err;
  }
}
