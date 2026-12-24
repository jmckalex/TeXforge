/**
 * The Settings window's AI Side Bar part without a page (ai-part.ts draws it): what each control
 * shows, what is typed until main has it, Check and its answer, and the key, which is handed to
 * main once and kept nowhere here. Main checks and writes everything (main/settings-window.ts).
 * What is typed is written when the field is left or Return pressed, not while typing: half an
 * address can be another server's. Pure but for one timer, so that the tests reach it.
 */

import type { AiBackendId, AiState } from '../shared/ai-api.ts';
import { effortChoices, effortInForce } from '../shared/ai-effort.ts';
import type { AiPartField, AiPartState, AiSetResult, Choice, SettingsWindowApi } from '../shared/settings-window-api.ts';

export type AiPartModelApi = Pick<SettingsWindowApi, 'ai' | 'setAi' | 'setAiKey' | 'checkAi' | 'copyAiCommand'>;

/** The fields typed into. */
export type AiTextField = 'address' | 'model' | 'claudePath';

export const WHO_ANSWERS: readonly Choice[] = [
  { value: 'openai', label: 'A model server' },
  { value: 'claude-code', label: 'Claude Code on this computer' },
];
/** How long Copy Command says Copied. */
const COPIED_MS = 1500;

/** What came of something, in words. */
export interface AiReport {
  text: string;
  error: boolean;
}

export interface AiPartView {
  /** Main has said what is set: until then nothing can be changed. */
  known: boolean;
  backend: AiBackendId;
  omlx: boolean;
  /** Under the oMLX switch: the address its settings name, or that it is not set up. */
  found: { text: string; warning: boolean };
  address: { value: string; error: string | null };
  /** `list`: the models the last check of the server brought. */
  model: { value: string; error: string | null; list: Choice[] };
  claudeModel: { value: string; list: Choice[] };
  /** The levels the model takes, and the one it works at. */
  claudeEffort: { value: string; list: Choice[] };
  claudePath: { value: string; error: string | null };
  key: { usable: boolean; saved: boolean; status: string; report: AiReport | null };
  server: { running: boolean; report: AiReport | null };
  claude: { running: boolean; report: AiReport | null; command: string | null; copied: boolean };
  /** Where the text goes, for the choice made. */
  where: string;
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
  readonly #drafts = new Map<AiTextField, Draft>();
  /** Why main refused what is typed, by field. */
  readonly #errors = new Map<AiTextField, string>();
  readonly #checks: Record<AiBackendId, Check> = { openai: unasked(), 'claude-code': unasked(), claude: unasked() };
  #keyReport: AiReport | null = null;
  #copied: ReturnType<typeof setTimeout> | null = null;

  constructor(api: AiPartModelApi, changed: () => void) {
    this.#api = api;
    this.#changed = changed;
  }

  /** What main has now. What Check found for what was set before is forgotten. */
  setState(state: AiPartState): void {
    const was = this.#state;
    this.#state = state;
    if (was) {
      if (was.address !== state.address) this.#keyReport = null;
      if (was.omlx !== state.omlx || was.address !== state.address || was.omlxAddress !== state.omlxAddress || was.keySaved !== state.keySaved) this.#forget('openai');
      if (was.claudePath !== state.claudePath) this.#forget('claude-code');
    }
    this.#changed();
  }

  /** A switch or a popup: written at once. */
  async set(field: 'backend' | 'omlx' | 'claudeModel' | 'claudeEffort', value: string | boolean): Promise<void> {
    // refused: the control is drawn again as what is set
    if (!(await this.#write(field, value)).ok) this.#changed();
  }

  /** The field holds `text` now. */
  type(field: AiTextField, text: string): void {
    this.#drafts.set(field, { text, sending: null });
  }

  /** The field is left, or Return: what is typed is written. False if it was not (refused, or typed on). */
  commit(field: AiTextField): Promise<boolean> {
    const draft = this.#drafts.get(field);
    if (!draft) return Promise.resolve(true);
    if (draft.sending) return draft.sending;
    if (draft.text === this.#state?.[field] && !this.#errors.has(field)) {
      this.#drafts.delete(field);
      this.#changed();
      return Promise.resolve(true);
    }
    draft.sending = this.#hand(field, draft);
    return draft.sending;
  }

  /** Escape: back to what is set. */
  revert(field: AiTextField): void {
    this.#drafts.delete(field);
    this.#errors.delete(field);
    this.#changed();
  }

  /** A model chosen from the list. */
  pick(model: string): Promise<boolean> {
    this.type('model', model);
    return this.commit('model');
  }

  /** Check. What is typed about the server, or the program, is written first: it is what is checked. */
  async check(backend: AiBackendId): Promise<void> {
    const check = this.#checks[backend];
    if (check.running) return;
    this.#start(check);
    const field: AiTextField | null = backend === 'claude-code' ? 'claudePath' : this.#state?.omlx ? null : 'address';
    if (field && !(await this.commit(field))) {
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
      answer = await this.#api.checkAi(backend);
    } catch {
      answer = { backend, ready: false, message: 'The check failed.' };
    }
    if (wanted !== check.wanted) return;
    check.running = false;
    check.answer = answer;
    this.#changed();
  }

  /** Save the key typed; true when main has it, so that the field can be emptied. */
  async saveKey(key: string): Promise<boolean> {
    const clean = key.trim();
    return clean !== '' && this.#key(clean, 'Key saved.', 'Could not save the key.');
  }

  async removeKey(): Promise<void> {
    await this.#key('', 'Key removed.', 'Could not remove the key.');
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
    const typed = (field: AiTextField): { value: string; error: string | null } => ({ value: this.#drafts.get(field)?.text ?? s?.[field] ?? '', error: this.#errors.get(field) ?? null });
    const server = this.#checks.openai;
    const claude = this.#checks['claude-code'];
    const claudeModel = s?.claudeModel ?? '';
    const levels = s?.claudeModels.find((m) => m.id === claudeModel)?.efforts;
    return {
      known: s !== null,
      backend: s?.backend ?? 'openai',
      omlx: s?.omlx ?? false,
      found: s?.omlxAddress ? { text: `Address found: ${s.omlxAddress}`, warning: false } : { text: 'oMLX is not set up on this Mac.', warning: s?.omlx === true },
      address: typed('address'),
      model: { ...typed('model'), list: server.answer?.ready ? server.answer.models.map((m) => ({ value: m.id, label: m.loaded ? `${m.label} (loaded)` : m.label })) : [] },
      // as the side bar's menu has them (main works them out, with the one set among them)
      claudeModel: { value: claudeModel, list: (s?.claudeModels ?? []).map((m) => ({ value: m.id, label: m.label })) },
      claudeEffort: { value: effortInForce(s?.claudeEffort ?? '', levels), list: effortChoices(levels).map(({ id, label }) => ({ value: id, label })) },
      claudePath: typed('claudePath'),
      key: {
        // (a refused address is no server to save a key for: Save would save nothing)
        usable: !!s?.address && !this.#errors.has('address'),
        saved: s?.keySaved ?? false,
        status: !s?.address ? 'Enter the server’s address first.' : s.keySaved ? 'A key is saved for this server.' : 'No key is saved for this server.',
        report: this.#keyReport,
      },
      server: { running: server.running, report: server.running ? CHECKING : serverReport(server.answer) },
      claude: {
        running: claude.running,
        report: claude.running ? CHECKING : claudeReport(claude.answer),
        command: claude.answer && !claude.answer.ready ? (claude.answer.command ?? null) : null,
        copied: this.#copied !== null,
      },
      where: s?.where || 'No server is set up yet.',
    };
  }

  #start(check: Check): void {
    check.running = true;
    check.answer = null;
    this.#changed();
  }

  #forget(backend: AiBackendId): void {
    const check = this.#checks[backend];
    check.wanted++;
    check.running = false;
    check.answer = null;
  }

  async #hand(field: AiTextField, draft: Draft): Promise<boolean> {
    const r = await this.#write(field, draft.text);
    if (this.#drafts.get(field) !== draft) return false; // typed on since: written in its turn
    if (r.ok) {
      this.#drafts.delete(field);
      this.#errors.delete(field);
    } else {
      draft.sending = null;
      this.#errors.set(field, r.message);
    }
    this.#changed();
    return r.ok;
  }

  async #write(field: AiPartField, value: string | boolean): Promise<AiSetResult> {
    let r: AiSetResult;
    try {
      r = await this.#api.setAi(field, value);
    } catch {
      return { ok: false, message: 'Could not save the setting.' };
    }
    if (r.ok) this.setState(r.state);
    return r;
  }

  async #key(key: string, done: string, failed: string): Promise<boolean> {
    // the key is for the server typed, which is written first
    if (!(await this.commit('address'))) return false;
    const address = this.#state?.address;
    if (!address) return false;
    let r: AiSetResult;
    try {
      r = await this.#api.setAiKey(address, key);
    } catch {
      r = { ok: false, message: failed };
    }
    if (r.ok) {
      this.setState(r.state);
      this.#forget('openai'); // also when one key replaced another
    }
    this.#keyReport = r.ok ? { text: done, error: false } : { text: r.message, error: true };
    this.#changed();
    return r.ok;
  }
}
