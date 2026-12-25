/**
 * The Settings window's AI Side Bar part without a page (ai-part.ts draws it): the list of
 * backends, one entry unfolded at a time, what each control shows, what is typed until main has it,
 * Check and its answer, Add and Remove, and the keys, which are handed to main once and kept
 * nowhere here. Main checks and writes everything (main/settings-window.ts). What is typed is
 * written when the field is left or Return pressed, not while typing: half an address can be
 * another server's. Pure but for one timer, so that the tests reach it.
 */

import type { AiBackendId, AiKind, AiModel, AiState, AiToolsChoice } from '../shared/ai-api.ts';
import { canAdd, hasModel, isSetUp, sentTo, type AiAddKind } from '../shared/ai-backends.ts';
import { effortChoices, effortInForce } from '../shared/ai-effort.ts';
import type { AiEntryField, AiPartEntry, AiPartField, AiPartState, AiSetResult, Choice, SettingsWindowApi } from '../shared/settings-window-api.ts';

export type AiPartModelApi = Pick<SettingsWindowApi, 'ai' | 'setAi' | 'setAiEntry' | 'addAi' | 'removeAi' | 'setAiKey' | 'checkAi' | 'copyAiCommand'>;

/** The fields of an entry that are typed into. */
export type AiTextField = 'name' | 'address' | 'path' | 'model';

/** What the button Add offers, in its menu's order. */
const ADD_CHOICES: ReadonlyArray<{ kind: AiAddKind; label: string }> = [
  { kind: 'claude-code', label: 'Claude Code on This Computer' },
  { kind: 'omlx', label: 'oMLX on This Mac' },
  { kind: 'openai', label: 'OpenAI Endpoint' },
  { kind: 'claude', label: 'Claude Endpoint' },
];
/** How long Copy Command says Copied. */
const COPIED_MS = 1500;

/** What came of something, in words. */
export interface AiReport {
  text: string;
  error: boolean;
}

/** A field typed into: what it shows, and why main refused what was typed. */
export interface AiText {
  value: string;
  error: string | null;
}

/** An entry's row in the list. */
export interface AiRow {
  id: AiBackendId;
  title: string;
  on: boolean;
  /** Where its text goes, or why it goes nowhere yet. */
  where: string;
  /** What the last Check of it said. */
  report: AiReport | null;
  /** It is the one that answers now. */
  inUse: boolean;
  open: boolean;
}

/** The settings of the unfolded entry; a part that its kind does not have is null. */
export interface AiDetails {
  id: AiBackendId;
  kind: AiKind;
  omlx: boolean;
  name: AiText | null;
  address: AiText | null;
  /** Claude Code's program. */
  path: AiText | null;
  /** `list`: Claude Code's models, or those the last Check of the server brought. */
  model: AiText & { list: Choice[] };
  /** The levels the model takes, and the one it works at. */
  effort: { value: string; list: Choice[] } | null;
  /** oMLX's: the address its settings name, or that it is not set up. */
  found: { text: string; warning: boolean } | null;
  key: { usable: boolean; saved: boolean; status: string; report: AiReport | null } | null;
  check: { running: boolean; report: AiReport | null; command: string | null; copied: boolean };
}

export interface AiPartView {
  /** Main has said what is set: until then nothing can be changed. */
  known: boolean;
  entries: AiRow[];
  details: AiDetails | null;
  add: Array<{ kind: AiAddKind; label: string; disabled: boolean }>;
  tools: AiToolsChoice;
  apa7Switch: boolean;
  /** Why the last Add or Remove did not happen. */
  report: AiReport | null;
}

/** What is typed and not yet written; `sending` while main answers. */
interface Draft {
  text: string;
  sending: Promise<boolean> | null;
}

interface Check {
  running: boolean;
  answer: AiState | null;
  /** The number of the question whose answer is wanted. */
  wanted: number;
}

const CHECKING: AiReport = { text: 'Checking…', error: false };
const unasked = (): Check => ({ running: false, answer: null, wanted: 0 });
/** A field of an entry, as the drafts are kept; IDs have no slash. */
const place = (id: AiBackendId, field: AiTextField): string => `${id}/${field}`;

function serverReport(answer: AiState | null): AiReport | null {
  if (!answer) return null;
  if (!answer.ready) return { text: answer.message, error: true };
  const n = answer.models.length;
  return { text: n === 0 ? 'No chat models.' : n === 1 ? '1 model.' : `${n} models.`, error: false };
}

function claudeReport(answer: AiState | null): AiReport | null {
  if (!answer) return null;
  return answer.ready ? { text: 'Claude Code is installed and signed in.', error: false } : { text: answer.message, error: true };
}

export class AiPartModel {
  readonly #api: AiPartModelApi;
  readonly #changed: () => void;
  #state: AiPartState | null = null;
  /** The entry that is unfolded. */
  #open: AiBackendId | null = null;
  readonly #drafts = new Map<string, Draft>();
  /** Why main refused what is typed, by entry and field. */
  readonly #errors = new Map<string, string>();
  readonly #checks = new Map<AiBackendId, Check>();
  readonly #keyReports = new Map<AiBackendId, AiReport>();
  #report: AiReport | null = null;
  #copied: ReturnType<typeof setTimeout> | null = null;

  constructor(api: AiPartModelApi, changed: () => void) {
    this.#api = api;
    this.#changed = changed;
  }

  /** What main has now. What Check found for what was set before is forgotten. */
  setState(state: AiPartState): void {
    const was = this.#state;
    this.#state = state;
    for (const old of was?.entries ?? []) {
      const now = this.#entry(old.id);
      if (!now) {
        this.#drop(old.id);
        continue;
      }
      if (old.server !== now.server) this.#keyReports.delete(old.id);
      const other = old.kind === 'claude-code' ? old.path !== now.path : old.server !== now.server || old.keySaved !== now.keySaved || (old.omlx && was!.omlxAddress !== state.omlxAddress);
      if (other) this.#forget(old.id);
    }
    if (this.#open !== null && !this.#entry(this.#open)) this.#open = null;
    this.#changed();
  }

  /** Who answers, the tools or the APA 7th switch: written at once. */
  async set(field: AiPartField, value: string | boolean): Promise<void> {
    // refused: the control is drawn again as what is set
    if (!(await this.#write(() => this.#api.setAi(field, value))).ok) this.#changed();
  }

  /** A switch or a popup of an entry: written at once. */
  async setEntry(id: AiBackendId, field: AiEntryField, value: string | boolean): Promise<void> {
    if (!(await this.#write(() => this.#api.setAiEntry(id, field, value))).ok) this.#changed();
  }

  /** The field holds `text` now. */
  type(id: AiBackendId, field: AiTextField, text: string): void {
    this.#drafts.set(place(id, field), { text, sending: null });
  }

  /** The field is left, or Return: what is typed is written. False if it was not (refused, or typed on). */
  commit(id: AiBackendId, field: AiTextField): Promise<boolean> {
    const at = place(id, field);
    const draft = this.#drafts.get(at);
    if (!draft) return Promise.resolve(true);
    if (draft.sending) return draft.sending;
    if (draft.text === this.#entry(id)?.[field] && !this.#errors.has(at)) {
      this.#drafts.delete(at);
      this.#changed();
      return Promise.resolve(true);
    }
    draft.sending = this.#hand(id, field, draft);
    return draft.sending;
  }

  /** Escape: back to what is set. */
  revert(id: AiBackendId, field: AiTextField): void {
    this.#drafts.delete(place(id, field));
    this.#errors.delete(place(id, field));
    this.#changed();
  }

  /** A model chosen from the list. */
  pick(id: AiBackendId, model: string): Promise<boolean> {
    this.type(id, 'model', model);
    return this.commit(id, 'model');
  }

  /** Unfold an entry, or fold it again. One is open at a time. */
  unfold(id: AiBackendId): void {
    this.#open = this.#open === id ? null : id;
    this.#changed();
  }

  /** Add: the new entry is unfolded. Its ID, or null where main added none. */
  async add(kind: AiAddKind): Promise<AiBackendId | null> {
    const r = await this.#write(() => this.#api.addAi(kind), 'Could not add it.');
    this.#report = r.ok ? null : { text: r.message, error: true };
    if (r.ok) this.#open = r.added ?? null;
    this.#changed();
    return r.ok ? this.#open : null;
  }

  /** Remove: main asks first. */
  async remove(id: AiBackendId): Promise<void> {
    const r = await this.#write(() => this.#api.removeAi(id), 'Could not remove it.');
    this.#report = r.ok ? null : { text: r.message, error: true };
    this.#changed();
  }

  /** Check. What is typed about the server, or the program, is written first: it is what is checked. */
  async check(id: AiBackendId): Promise<void> {
    const entry = this.#entry(id);
    if (!entry) return;
    let check = this.#checks.get(id);
    if (!check) this.#checks.set(id, (check = unasked()));
    if (check.running) return;
    this.#start(check);
    const field: AiTextField | null = entry.kind === 'claude-code' ? 'path' : entry.omlx ? null : 'address';
    if (field && !(await this.commit(id, field))) {
      check.running = false;
      this.#changed();
      return;
    }
    // what main reads beside the settings may have changed, oMLX's address above all
    const read = await this.#api.ai().catch(() => null);
    if (read) this.setState(read);
    this.#start(check); // writing or reading may have changed the server, which forgot the check just begun
    const wanted = ++check.wanted;
    let answer: AiState;
    try {
      answer = await this.#api.checkAi(id);
    } catch {
      answer = { backend: id, ready: false, message: 'The check failed.' };
    }
    if (wanted !== check.wanted) return;
    check.running = false;
    check.answer = answer;
    this.#changed();
  }

  /** Save the key typed; true when main has it, so that the field can be emptied. */
  async saveKey(id: AiBackendId, key: string): Promise<boolean> {
    const clean = key.trim();
    return clean !== '' && this.#key(id, clean, 'Key saved.', 'Could not save the key.');
  }

  async removeKey(id: AiBackendId): Promise<void> {
    await this.#key(id, '', 'Key removed.', 'Could not remove the key.');
  }

  /** Copy Command: main copies the command its last check gave. */
  async copyCommand(): Promise<void> {
    if (!(await this.#api.copyAiCommand().catch(() => false))) return;
    if (this.#copied !== null) clearTimeout(this.#copied);
    this.#copied = setTimeout(() => {
      this.#copied = null;
      this.#changed();
    }, COPIED_MS);
    this.#changed();
  }

  view(): AiPartView {
    const s = this.#state;
    const entries = s?.entries ?? [];
    const open = entries.find((e) => e.id === this.#open);
    return {
      known: s !== null,
      entries: entries.map((e) => this.#row(e)),
      details: open ? this.#details(open) : null,
      add: ADD_CHOICES.map((c) => ({ ...c, disabled: !s || !canAdd(c.kind, entries) })),
      tools: s?.tools ?? 'own',
      apa7Switch: s?.apa7Switch ?? true,
      report: this.#report,
    };
  }

  #entry(id: AiBackendId): AiPartEntry | undefined {
    return this.#state?.entries.find((e) => e.id === id);
  }

  #row(e: AiPartEntry): AiRow {
    // the one that would take the next message, as the side bar's button has it: with a server
    // (one without is not in its menu) and with a model where it needs one
    const answers = this.#state?.backend === e.id && e.on && isSetUp(e) && hasModel(e);
    return {
      id: e.id,
      title: e.title,
      on: e.on,
      where: sentTo(e.where) || (e.omlx ? 'Not set up on this Mac.' : 'No address yet.'),
      report: this.#checkReport(e),
      inUse: answers,
      open: this.#open === e.id,
    };
  }

  #checkReport(e: AiPartEntry): AiReport | null {
    const check = this.#checks.get(e.id);
    if (!check) return null;
    if (check.running) return CHECKING;
    return e.kind === 'claude-code' ? claudeReport(check.answer) : serverReport(check.answer);
  }

  #details(e: AiPartEntry): AiDetails {
    const s = this.#state!;
    const typed = (field: AiTextField): AiText => ({ value: this.#drafts.get(place(e.id, field))?.text ?? e[field], error: this.#errors.get(place(e.id, field)) ?? null });
    /** An endpoint with an address and a key of its own. */
    const server = e.kind === 'claude' || (e.kind === 'openai' && !e.omlx);
    const check = this.#checks.get(e.id);
    const answer = check?.answer;
    const listed: readonly AiModel[] = e.kind === 'claude-code' ? s.claudeModels : answer?.ready ? answer.models : [];
    const levels = listed.find((m) => m.id === e.model)?.efforts;
    const address = server ? typed('address') : null;
    return {
      id: e.id,
      kind: e.kind,
      omlx: e.omlx,
      name: server ? typed('name') : null,
      address,
      path: e.kind === 'claude-code' ? typed('path') : null,
      model: { ...typed('model'), list: listed.map((m) => ({ value: m.id, label: m.loaded ? `${m.label} (loaded)` : m.label })) },
      // as the side bar's menu has them (main works Claude Code's out, with the one set among them)
      effort: e.kind === 'openai' ? null : { value: effortInForce(e.effort, levels), list: effortChoices(levels).map(({ id, label }) => ({ value: id, label })) },
      found: !e.omlx ? null : s.omlxAddress ? { text: `Address found: ${s.omlxAddress}`, warning: false } : { text: 'oMLX is not set up on this Mac.', warning: e.on },
      key: !server
        ? null
        : {
            // (a refused address is no server to save a key for: Save would save nothing)
            usable: !!e.server && address!.error === null,
            saved: e.keySaved,
            status: !e.server ? 'Enter the server’s address first.' : e.keySaved ? 'A key is saved for this server.' : 'No key is saved for this server.',
            report: this.#keyReports.get(e.id) ?? null,
          },
      check: {
        running: check?.running ?? false,
        report: this.#checkReport(e),
        command: e.kind === 'claude-code' && answer && !answer.ready ? (answer.command ?? null) : null,
        copied: e.kind === 'claude-code' && this.#copied !== null,
      },
    };
  }

  #start(check: Check): void {
    check.running = true;
    check.answer = null;
    this.#changed();
  }

  #forget(id: AiBackendId): void {
    const check = this.#checks.get(id);
    if (!check) return;
    check.wanted++;
    check.running = false;
    check.answer = null;
  }

  /** An entry that is gone: what was typed or asked of it goes too. */
  #drop(id: AiBackendId): void {
    for (const at of [...this.#drafts.keys(), ...this.#errors.keys()]) {
      if (!at.startsWith(`${id}/`)) continue;
      this.#drafts.delete(at);
      this.#errors.delete(at);
    }
    this.#forget(id);
    this.#checks.delete(id);
    this.#keyReports.delete(id);
  }

  async #hand(id: AiBackendId, field: AiTextField, draft: Draft): Promise<boolean> {
    const at = place(id, field);
    const r = await this.#write(() => this.#api.setAiEntry(id, field, draft.text));
    if (this.#drafts.get(at) !== draft) return false; // typed on since: written in its turn
    if (r.ok) {
      this.#drafts.delete(at);
      this.#errors.delete(at);
    } else {
      draft.sending = null;
      this.#errors.set(at, r.message);
    }
    this.#changed();
    return r.ok;
  }

  async #write(call: () => Promise<AiSetResult>, failed = 'Could not save the setting.'): Promise<AiSetResult> {
    let r: AiSetResult;
    try {
      r = await call();
    } catch {
      return { ok: false, message: failed };
    }
    if (r.ok) this.setState(r.state);
    return r;
  }

  async #key(id: AiBackendId, key: string, done: string, failed: string): Promise<boolean> {
    const entry = this.#entry(id);
    if (!entry || entry.kind === 'claude-code' || entry.omlx) return false;
    // the key is for the server typed, which is written first
    if (!(await this.commit(id, 'address'))) return false;
    const server = this.#entry(id)?.server;
    if (!server) return false;
    const r = await this.#write(() => this.#api.setAiKey(id, server, key), failed);
    if (r.ok) this.#forget(id); // also when one key replaced another
    this.#keyReports.set(id, r.ok ? { text: done, error: false } : { text: r.message, error: true });
    this.#changed();
    return r.ok;
  }
}
