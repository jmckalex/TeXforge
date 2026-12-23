/**
 * The Settings window's Themes part without a page (themes-part.ts draws it): what is listed, the
 * search of the VS Code Marketplace, and installing, using and removing. Main does all of it
 * (main/settings-window.ts); this asks, and keeps what the page shows. Pure but for its timer, so
 * that the tests reach it.
 *
 * In behaviour and wording it follows Hermes Agent's desktop app: the search waits 300 ms after
 * the typing stops and keeps an answer for five minutes, an extension installed already is used
 * rather than downloaded again, and one install runs at a time. Adapted from it, under the MIT
 * License: Copyright (c) 2025 Nous Research. Permission is hereby granted, free of charge, to any
 * person obtaining a copy of this software and associated documentation files (the "Software"), to
 * deal in the Software without restriction, including without limitation the rights to use, copy,
 * modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
 * persons to whom the Software is furnished to do so, subject to the following conditions: The
 * above copyright notice and this permission notice shall be included in all copies or substantial
 * portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 * PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
 * LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
 * IN THE SOFTWARE.
 */

import type { SettingsWindowApi, ThemeFound, ThemeResult, ThemeRow, ThemesState } from '../shared/settings-window-api.ts';

export type ThemesModelApi = Pick<SettingsWindowApi, 'searchThemes' | 'installTheme' | 'installThemeFile' | 'useTheme' | 'removeTheme'>;

const PAUSE_MS = 300;
const KEPT_MS = 5 * 60_000;

/** An installed theme's row. */
export interface InstalledRow {
  id: string;
  name: string;
  detail: string;
  inUse: boolean;
}
/** A row of the Marketplace's answer. */
export interface FoundRow {
  extensionId: string;
  name: string;
  detail: string;
  action: 'install' | 'installing' | 'installed' | 'in-use';
}

export interface ThemesView {
  /** Why no theme can be installed or used, if so. */
  unavailable: string | null;
  /** TeXforge's own colours are in use. */
  ownInUse: boolean;
  /** The installed themes the words searched match (all of them with none). */
  installed: InstalledRow[];
  /** Why the list is empty, in words. */
  noInstalled: string | null;
  /** The Marketplace's part, while something is searched for. */
  market: { message: string | null; error: boolean; found: FoundRow[] } | null;
  /** What came of the last thing done, in words. */
  report: { text: string; error: boolean } | null;
  /** The install under way: 'choosing' a file, 'file', or an extension's ID. */
  busy: string | null;
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** `9.1M installs`; '' for none. */
export function installsText(n: number): string {
  return n > 0 ? `${compact.format(n)} ${n === 1 ? 'install' : 'installs'}` : '';
}

type Search = { status: 'loading' } | { status: 'done'; found: ThemeFound[] } | { status: 'failed'; message: string };

export class ThemesModel {
  readonly #api: ThemesModelApi;
  readonly #changed: () => void;
  #state: ThemesState = { installed: [], inUse: '' };
  /** The state has come from main: until it has, nothing is said of the list. */
  #known = false;
  #query = '';
  #timer: ReturnType<typeof setTimeout> | null = null;
  #search: Search | null = null;
  /** The number of the search whose answer is wanted. */
  #wanted = 0;
  readonly #kept = new Map<string, { at: number; found: ThemeFound[] }>();
  #busy: string | null = null;
  #report: ThemesView['report'] = null;

  constructor(api: ThemesModelApi, changed: () => void) {
    this.#api = api;
    this.#changed = changed;
  }

  setState(state: ThemesState): void {
    this.#state = state;
    this.#known = true;
    this.#changed();
  }

  /** The search field holds `text` now. */
  type(text: string): void {
    const query = text.trim();
    if (query === this.#query) return;
    this.#query = query;
    this.#stopWaiting();
    this.#wanted++; // an answer still on its way is for other words
    const kept = this.#keptFor(query);
    if (!query) this.#search = null;
    else if (kept) this.#search = { status: 'done', found: kept };
    else {
      if (this.#search?.status !== 'done') this.#search = null;
      this.#timer = setTimeout(() => void this.#run(query), PAUSE_MS);
    }
    this.#changed();
  }

  /** Return: search without waiting, or again after a failure. */
  searchNow(): void {
    if (this.#timer === null && this.#search?.status !== 'failed') return;
    this.#stopWaiting();
    void this.#run(this.#query);
  }

  /** Install an extension's themes, or use them when they are installed already. */
  async install(extensionId: string): Promise<void> {
    const own = this.#themesOf(extensionId);
    if (own.length > 0) {
      if (!own.some((t) => t.id === this.#state.inUse)) await this.use(own[0]!.id);
      return;
    }
    const name = (this.#search?.status === 'done' ? this.#search.found.find((f) => f.extensionId === extensionId)?.name : undefined) ?? extensionId;
    await this.#install(extensionId, `Installing “${name}”…`, () => this.#api.installTheme(extensionId));
  }

  /** Main's dialog is open ('choosing') until it says that a file was chosen (`fileChosen`). */
  async installFile(): Promise<void> {
    await this.#install('choosing', null, () => this.#api.installThemeFile());
  }

  fileChosen(): void {
    if (this.#busy !== 'choosing') return;
    this.#busy = 'file';
    this.#report = { text: 'Installing from file…', error: false };
    this.#changed();
  }

  async use(id: string): Promise<void> {
    this.#say(await this.#answer(() => this.#api.useTheme(id), 'Could not use that theme.'));
  }

  async remove(id: string): Promise<void> {
    this.#say(await this.#answer(() => this.#api.removeTheme(id), 'Could not remove that theme.'));
  }

  view(): ThemesView {
    const { installed, inUse, unavailable } = this.#state;
    const words = this.#query.toLowerCase();
    const shown = installed.filter((t) => `${t.name}\n${t.source}`.toLowerCase().includes(words));
    let noInstalled: string | null = null;
    if (this.#known && shown.length === 0) noInstalled = installed.length === 0 && !words ? 'No themes installed yet.' : `No installed themes match “${this.#query}”.`;
    return {
      unavailable: unavailable ?? null,
      ownInUse: inUse === '',
      installed: shown.map((t) => ({ id: t.id, name: t.name, detail: `${t.kind === 'dark' ? 'Dark' : 'Light'} · ${t.source}`, inUse: t.id === inUse })),
      noInstalled,
      market: this.#market(),
      report: this.#report,
      busy: this.#busy,
    };
  }

  #market(): ThemesView['market'] {
    const search = this.#search;
    if (!search) return null;
    if (search.status === 'loading') return { message: 'Searching the Marketplace…', error: false, found: [] };
    if (search.status === 'failed') return { message: search.message, error: true, found: [] };
    const count = search.found.length;
    return {
      message: count === 0 ? 'No matching themes.' : `${count} ${count === 1 ? 'theme' : 'themes'} found.`,
      error: false,
      found: search.found.map((f) => ({
        extensionId: f.extensionId,
        name: f.name,
        detail: [f.publisher, installsText(f.installs)].filter(Boolean).join(' · '),
        action: this.#action(f.extensionId),
      })),
    };
  }

  /** What an extension found offers: nothing is left to do for the one whose theme is in use. */
  #action(extensionId: string): FoundRow['action'] {
    if (this.#busy === extensionId) return 'installing';
    const own = this.#themesOf(extensionId);
    if (own.length === 0) return 'install';
    return own.some((t) => t.id === this.#state.inUse) ? 'in-use' : 'installed';
  }

  /** The installed themes of a Marketplace extension: their IDs begin with its ID, in lower case. */
  #themesOf(extensionId: string): ThemeRow[] {
    const prefix = `${extensionId.toLowerCase()}/`;
    return this.#state.installed.filter((t) => t.id.startsWith(prefix));
  }

  #keptFor(query: string): ThemeFound[] | null {
    const kept = this.#kept.get(query);
    return kept && Date.now() - kept.at < KEPT_MS ? kept.found : null;
  }

  #stopWaiting(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  async #run(query: string): Promise<void> {
    this.#timer = null;
    const mine = ++this.#wanted;
    this.#search = { status: 'loading' };
    this.#changed();
    let search: Search;
    try {
      const r = await this.#api.searchThemes(query);
      if (r.ok) this.#kept.set(query, { at: Date.now(), found: r.found });
      search = r.ok ? { status: 'done', found: r.found } : { status: 'failed', message: r.message };
    } catch {
      search = { status: 'failed', message: 'Could not reach the Marketplace.' };
    }
    if (mine !== this.#wanted) return;
    this.#search = search;
    this.#changed();
  }

  async #install(what: string, progress: string | null, ask: () => Promise<ThemeResult>): Promise<void> {
    if (this.#busy !== null) return;
    this.#busy = what;
    this.#report = progress === null ? null : { text: progress, error: false };
    this.#changed();
    const result = await this.#answer(ask, 'Could not install that theme.');
    this.#busy = null;
    this.#say(result);
  }

  /** Main's answer; a call that failed is an answer too. */
  async #answer(ask: () => Promise<ThemeResult>, otherwise: string): Promise<ThemeResult> {
    try {
      return await ask();
    } catch {
      return { ok: false, message: otherwise };
    }
  }

  #say(result: ThemeResult): void {
    this.#report = result.message ? { text: result.message, error: !result.ok } : null;
    this.#changed();
  }
}
