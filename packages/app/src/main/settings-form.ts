/**
 * The Settings window's form (main/settings-window.ts), made from the settings themselves: every
 * entry of `defaultUserSettings()`, described by its entry in the help's SETTINGS_DOC (label, help
 * text, and the `check` that test/help.test.ts holds to what main/settings.ts accepts). A setting
 * added with its entry there appears here with a control for its type, in the section its path
 * names. Left out: what TeXforge keeps for itself (`internal`), the keys of commands (the Keyboard
 * Shortcuts page changes them), and `tree.choice`, which nothing reads yet.
 *
 * A value from the window is checked by `sanitizeUserSettings`, as the file is when it is read;
 * a value it refuses is not written, and the window says why (`settingMessage`).
 */

import { SETTINGS_DOC, type SettingDoc } from '../help/settings-doc.ts';
import { switchView } from './assist/commands.ts';
import { AI_PART_FIELDS, type AiEntryField, type AiPartField, type Choice, type FormControl, type FormField, type FormModel, type FormSection, type HelpPiece, type SetResult } from '../shared/settings-window-api.ts';
import type { AiBackendEntry, AiBackendId } from '../shared/ai-api.ts';
import { AI_NAME_MAX } from '../shared/ai-backends.ts';
import { checkAddress } from './ai/address.ts';
import { keyPatternMessage, keyPatternNote } from './bib-key-settings.ts';
import { AI_ADDRESS_MAX, AI_MODEL_MAX, defaultUserSettings, sanitizeUserSettings, type UserSettings } from './settings.ts';

/**
 * Settings the form leaves out: changed elsewhere (the colour theme in the Themes part, the AI
 * side bar's list and choices in the AI Side Bar part, the panels' places by moving the panels), or
 * read by nothing yet.
 */
export const NOT_IN_WINDOW: ReadonlySet<string> = new Set(['keys', 'tree.choice', 'ui.colorTheme', 'ui.panelPlaces', ...Object.keys(defaultUserSettings().ai).map((k) => `ai.${k}`)]);

/** Sections in the window's order, by the start of a setting's path: the longest that fits; `''` takes the rest. */
const SECTIONS: ReadonlyArray<{ prefix: string; id: string; title: string }> = [
  { prefix: 'editor.', id: 'editor', title: 'Editor' },
  { prefix: 'editor.wrap.', id: 'wrap', title: 'Wrapping' },
  { prefix: 'ui.', id: 'window', title: 'Window' },
  { prefix: 'snippets.', id: 'snippets', title: 'Snippets and Scripts' },
  { prefix: 'notes.', id: 'notes', title: 'Notes' },
  { prefix: 'bib.', id: 'bib', title: 'Bibliography Files' },
  { prefix: 'lint.', id: 'lint', title: 'Lint (ChkTeX)' },
  { prefix: 'savedTypesetting.', id: 'saved', title: 'Saved Typesetting' },
  { prefix: 'assistant.', id: 'assistant', title: 'AI Assistant' },
  { prefix: '', id: 'general', title: 'General' },
];

/** A setting that is not kept beside the one it is listed with: it stands directly below that one, in its section. */
const BELOW: Readonly<Record<string, string>> = { 'editor.wrapToWindow': 'editor.wrap.column', 'editor.scaleText': 'editor.wrapToWindow' };

const sectionOf = (path: string): string =>
  BELOW[path] !== undefined ? sectionOf(BELOW[path]) : SECTIONS.filter((s) => path.startsWith(s.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0]!.id;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function valueAt(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), o);
}

/** `{ a: { b: value } }` for `a.b`. */
export function objectWith(path: string, value: unknown): Obj {
  const out: Obj = {};
  let o = out;
  const parts = path.split('.');
  for (const k of parts.slice(0, -1)) o = o[k] = {} as Obj;
  o[parts.at(-1)!] = value;
  return out;
}

/** The settings' paths, as the help's test walks them: a documented path, else each leaf. */
function settingPaths(): string[] {
  const documented = new Set(SETTINGS_DOC.map((d) => d.path));
  const out: string[] = [];
  const walk = (o: Obj, prefix: string): void => {
    for (const [k, v] of Object.entries(o)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (!documented.has(p) && isObj(v) && Object.keys(v).length > 0) walk(v, p);
      else out.push(p);
    }
  };
  walk(defaultUserSettings() as unknown as Obj, '');
  // (in the order of BELOW, so that a chain of them keeps its order)
  for (const [path, anchor] of Object.entries(BELOW)) {
    out.splice(out.indexOf(path), 1);
    out.splice(out.indexOf(anchor) + 1, 0, path);
  }
  return out;
}

/** `autosaveDelayMs` → `Autosave delay ms`, for a setting with no label of its own. */
function labelFrom(path: string): string {
  const words = path.split('.').at(-1)!.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const decimals = (n: number): number => (Number.isInteger(n) ? 0 : String(n).split('.')[1]?.length ?? 0);

function controlFor(doc: SettingDoc | undefined, def: unknown): FormControl | null {
  const c = doc?.check;
  if (c && 'range' in c) {
    const [min, max] = c.range;
    const places = Math.max(decimals(min), decimals(max));
    return { kind: 'number', min, max, step: c.integer || places === 0 ? 1 : 10 ** -places, integer: c.integer === true };
  }
  if (c && 'oneOf' in c) return { kind: 'choice', choices: c.oneOf.map((v): Choice => ({ value: v, label: doc?.choices?.[v] ?? labelFrom(v) })) };
  if (c && 'boolean' in c) return { kind: 'toggle' };
  if (c && 'text' in c) return { kind: 'text', maxLength: c.maxLength };
  // undocumented, or documented without a check: by the default's type
  if (typeof def === 'boolean') return { kind: 'toggle' };
  if (typeof def === 'number') return { kind: 'number', step: Number.isInteger(def) ? 1 : 0.01, integer: false };
  if (typeof def === 'string') return { kind: 'text' };
  return null;
}

/** The help's inline Markdown as pieces the page draws: words, `code`, [[menu paths]], [links](#anchor). */
export function helpPieces(md: string): HelpPiece[] {
  const out: HelpPiece[] = [];
  const re = /`([^`]+)`|\[\[([^\]]+)\]\]|\[([^\]]+)\]\(#([a-z0-9-]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0;
  const text = (t: string): void => {
    if (!t) return;
    const prev = out.at(-1);
    if (prev?.t === 'text') prev.text += t;
    else out.push({ t: 'text', text: t });
  };
  for (const m of md.matchAll(re)) {
    text(md.slice(last, m.index));
    if (m[1] !== undefined) out.push({ t: 'code', text: m[1] });
    else if (m[2] !== undefined) out.push({ t: 'menu', text: m[2] });
    else if (m[3] !== undefined) out.push({ t: 'link', text: m[3], anchor: m[4]! });
    else text(m[5] ?? m[6] ?? '');
    last = m.index + m[0].length;
  }
  text(md.slice(last));
  return out;
}

/** The fields of the window, without values. */
export function settingFields(): Array<Omit<FormField, 'value'> & { section: string }> {
  const docs = new Map(SETTINGS_DOC.map((d) => [d.path, d]));
  const defaults = defaultUserSettings();
  const out: Array<Omit<FormField, 'value'> & { section: string }> = [];
  for (const path of settingPaths()) {
    const doc = docs.get(path);
    if (doc?.internal || NOT_IN_WINDOW.has(path)) continue;
    const control = controlFor(doc, valueAt(defaults, path));
    if (!control) continue;
    out.push({
      id: path,
      label: doc?.label ?? labelFrom(path),
      help: helpPieces(doc?.what ?? ''),
      ...(control.kind === 'number' && doc ? { hint: plain(doc.values) } : {}),
      control,
      section: sectionOf(path),
    });
  }
  return out;
}

const plain = (md: string): string => md.replace(/`([^`]*)`/g, '$1');

/** What the window says beside the settings, from elsewhere than the file. */
export interface FormFacts {
  /** Bytes saved typesetting takes now (null: not known). */
  savedBytes?: number | null;
  /** The name of the colour theme in use (main/themes/), if one is. */
  themeInUse?: string | null;
  /** The connection to an AI assistant now, in words (main/assistant/server.ts). */
  assistant?: string;
}

/** `1.4 GB`, `230 MB`, for the window. */
export function sizeWords(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return bytes > 0 ? 'under 1 MB' : 'nothing';
}

/** The window's form for these settings. */
export function settingsForm(s: Readonly<UserSettings>, facts: FormFacts = {}): FormModel {
  const sections: FormSection[] = SECTIONS.map((x) => ({ id: x.id, title: x.title, fields: [] }));
  for (const f of settingFields()) {
    const { section, ...field } = f;
    const v = valueAt(s, f.id);
    const value = typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string' ? v : '';
    // a colour theme in use decides light or dark: Appearance says so (and choosing here ends it, applySetting)
    const notice = f.id === 'ui.theme' && facts.themeInUse ? `The colour theme “${facts.themeInUse}” is in use and decides light or dark. Choosing another value here stops using it.` : null;
    sections.find((x) => x.id === section)!.fields.push({ ...field, value, ...(notice ? { notice } : {}) });
  }
  // Saved typesetting: what it takes now, and the button that clears it.
  const saved = sections.find((x) => x.id === 'saved');
  if (saved && saved.fields.length > 0) {
    const b = facts.savedBytes;
    saved.notes = [
      {
        id: 'saved-typesetting-size',
        label: 'In use',
        text: b === undefined || b === null ? 'TeXforge’s data folder.' : `${sizeWords(b)}, in TeXforge’s data folder.`,
        help: helpPieces('Clear removes every document’s saved typesetting; each is typeset from the beginning when it next opens. Documents open now are saved again when they change.'),
        action: { id: 'clear-saved-typesetting', label: 'Clear' },
      },
    ];
  }
  // AI Assistant: whether the window is listening now, and how an assistant connects; with MCP
  // support off, the window's settings say that they do nothing until it is on again
  const assistant = sections.find((x) => x.id === 'assistant');
  if (assistant && !s.assistant.mcp) {
    for (const f of assistant.fields) if (f.id !== 'assistant.mcp') f.notice = 'This does nothing while MCP support is off.';
  }
  if (assistant && assistant.fields.length > 0 && facts.assistant !== undefined) {
    assistant.notes = [
      {
        id: 'assistant-status',
        label: 'Connection',
        text: facts.assistant,
        help: helpPieces('The assistant connects through TeXforge’s MCP server, set up as [Setting it up](#ai-assistant-setup) says, while TeXforge has the project open. Each project asks you once; Disconnect in the window, or [[Project → Project Settings…]], withdraws the answer.'),
      },
    ];
  }
  // Bibliography files: the keys the patterns make, as they stand
  const bib = sections.find((x) => x.id === 'bib');
  if (bib?.fields.some((f) => f.id.startsWith('bib.keyPattern'))) bib.notes = [...(bib.notes ?? []), keyPatternNote(s.bib)];
  return { sections: sections.filter((x) => x.fields.length > 0) };
}

/** Why `value` is refused for `field`, in words for the window. */
export function settingMessage(field: Pick<FormField, 'control'>, value: unknown): string {
  const c = field.control;
  const fmt = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  switch (c.kind) {
    case 'number': {
      const what = c.integer ? 'a whole number' : 'a number';
      if (c.min !== undefined && c.max !== undefined) return `Enter ${what} from ${fmt(c.min)} to ${fmt(c.max)}.`;
      return `Enter ${what}.`;
    }
    case 'choice':
      return `Choose one of: ${c.choices.map((x) => x.label).join(', ')}.`;
    case 'toggle':
      return 'This is on or off.';
    case 'text':
    case 'list': {
      if (typeof value !== 'string') return 'Enter text.';
      if (c.kind === 'text' && c.maxLength !== undefined && value.length > c.maxLength) return `Enter at most ${c.maxLength} characters.`;
      const refused = [...new Set(value.match(/[;{}<>\\]/g) ?? [])];
      if (refused.length > 0) return `This cannot contain ${refused.join(' ')}.`;
      return 'TeXforge cannot use this value.';
    }
  }
}

/** Why `lint.warnings` refused a value (within its length): its form. */
function lintWarningsMessage(id: string, value: unknown): string | null {
  if (id !== 'lint.warnings' || typeof value !== 'string' || value.length > 300) return null;
  return 'Write ChkTeX’s warning numbers, 1 to 49, each after - (left out) or + (turned on), such as -24 -36 +46.';
}

/** A number as typed in the window: what it says, or NaN. */
function numberFrom(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string' || !/^\s*[-+]?(\d+(\.\d*)?|\.\d+)\s*$/.test(v)) return Number.NaN;
  return Number(v);
}

/**
 * Check a value from the window for the setting `id` as settings.json is checked when read: the
 * value to write, or why not. Only settings the window shows may be set.
 */
export function checkSetting(id: string, raw: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  const field = settingFields().find((f) => f.id === id);
  if (!field) return { ok: false, message: 'This setting is not changed here.' };
  const value = field.control.kind === 'number' ? numberFrom(raw) : raw;
  if (field.control.kind === 'number' && Number.isNaN(value)) return { ok: false, message: settingMessage(field, raw) };
  const { settings, problems } = sanitizeUserSettings(objectWith(id, value));
  if (problems.some((p) => p === id || p.startsWith(`${id}.`))) return { ok: false, message: keyPatternMessage(id, value) ?? lintWarningsMessage(id, value) ?? settingMessage(field, value) };
  return { ok: true, value: valueAt(settings, id) };
}

/** Why a value the AI Side Bar part sends is refused, in words for it. */
function aiMessage(field: AiPartField | AiEntryField, value: unknown, claudeCode = false): string {
  switch (field) {
    case 'backend':
      return 'Choose a backend that is in the list.';
    case 'on':
    case 'apa7Switch':
      return 'This is on or off.';
    case 'name':
      return `A name can have at most ${AI_NAME_MAX} characters, all of them printable.`;
    case 'address': {
      if (typeof value !== 'string') return 'Enter the server’s address as text.';
      const checked = checkAddress(value);
      return checked.ok ? `An address can have at most ${AI_ADDRESS_MAX} characters.` : checked.message;
    }
    case 'model':
      return claudeCode ? `A model’s name can have at most ${AI_MODEL_MAX} printable characters, and cannot begin with “-”.` : `A model’s name can have at most ${AI_MODEL_MAX} characters, all of them printable.`;
    case 'effort':
      return 'Choose one of the levels, or Default.';
    case 'path':
      return 'Give the program’s full path, such as /opt/homebrew/bin/claude, or leave this empty.';
    case 'tools':
      return 'Choose the side bar’s own tools or TeXforge’s MCP server.';
  }
}

/**
 * Check a value from the AI Side Bar part for `ai.<field>` as settings.json is checked when read,
 * against the settings as they are (`ai`): the setting and the value to write, or why not.
 */
export function checkAiSetting(field: unknown, value: unknown, ai: UserSettings['ai']): { ok: true; id: string; value: unknown } | { ok: false; message: string } {
  if (!(AI_PART_FIELDS as readonly unknown[]).includes(field)) return { ok: false, message: 'This setting is not changed here.' };
  const name = field as AiPartField;
  const id = `ai.${name}`;
  const { settings, problems } = sanitizeUserSettings({ ai: { ...ai, [name]: value } });
  // no value at all is not checked by reading it: it would be the default's
  if (value === undefined || problems.includes(id)) return { ok: false, message: aiMessage(name, value) };
  return { ok: true, id, value: valueAt(settings, id) };
}

/** The fields of an entry that the part changes, by the entry's kind (oMLX names its own address). */
const fieldsOfEntry = ({ kind, omlx }: AiBackendEntry): readonly AiEntryField[] =>
  kind === 'claude-code' ? ['on', 'path', 'model', 'effort'] : omlx ? ['on', 'model'] : kind === 'claude' ? ['on', 'name', 'address', 'model', 'effort'] : ['on', 'name', 'address', 'model'];

/**
 * Check a value from the AI Side Bar part for a field of the entry `id` of `ai.backends`, or for
 * the model or effort chosen for it, as settings.json is checked when read: what to write, or why
 * not.
 */
export function checkAiEntry(ai: UserSettings['ai'], id: unknown, field: unknown, value: unknown): { ok: true; id: AiBackendId; field: AiEntryField; value: string | boolean } | { ok: false; message: string } {
  const entry = ai.backends.find((b) => b.id === id);
  if (!entry) return { ok: false, message: 'This backend is not in the list any more.' };
  if (!(fieldsOfEntry(entry) as readonly unknown[]).includes(field)) return { ok: false, message: 'This setting is not changed here.' };
  const name = field as AiEntryField;
  // the setting as a file would have it with this value, the rest as it is
  const choice = name === 'model' ? 'models' : name === 'effort' ? 'efforts' : null;
  const changed = choice ? { ...ai, [choice]: { ...ai[choice], [entry.id]: value } } : { ...ai, backends: ai.backends.map((b) => (b === entry ? { ...b, [name]: value } : b)) };
  const { settings, problems } = sanitizeUserSettings({ ai: changed });
  const i = ai.backends.indexOf(entry);
  if (value === undefined || value === null || problems.includes(choice ? `ai.${choice}` : `ai.backends[${i}]`) || problems.includes(`ai.backends[${i}].${name}`)) {
    return { ok: false, message: aiMessage(name, value, entry.kind === 'claude-code') };
  }
  const read = choice ? (settings.ai[choice][entry.id] ?? '') : settings.ai.backends.find((b) => b.id === entry.id)![name as 'on' | 'name' | 'address' | 'path'];
  return { ok: true, id: entry.id, field: name, value: read };
}

/** Apply a checked value to the settings (a store's `update`). */
export function applySetting(s: UserSettings, id: string, value: unknown): void {
  const parts = id.split('.');
  let o = s as unknown as Obj;
  for (const k of parts.slice(0, -1)) {
    if (!isObj(o[k])) o[k] = {};
    o = o[k] as Obj;
  }
  o[parts.at(-1)!] = value;
  // as View → Appearance does: choosing light, dark or the system's ends a colour theme
  if (id === 'ui.theme') s.ui.colorTheme = '';
  // as the View menu does: Wrap to Window Width and Scale Text switch each other off
  if (value === true && (id === 'editor.wrapToWindow' || id === 'editor.scaleText')) switchView(s.editor, id === 'editor.scaleText' ? 'scaleText' : 'wrapToWindow', true);
}

export type { SetResult };
