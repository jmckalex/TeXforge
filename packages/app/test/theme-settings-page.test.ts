// The Settings window's Themes part, without a page (src/settings/themes-model.ts): the search
// waits for a pause in typing and is not sent twice, one install at a time, an extension installed
// already is used rather than downloaded, every outcome is said in words. Also its place in the
// side bar (sections.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withExtraSections } from '../src/settings/sections.ts';
import { installsText, ThemesModel, type ThemesModelApi } from '../src/settings/themes-model.ts';
import type { ThemeFound, ThemeResult, ThemeSearchResult, ThemesState } from '../src/shared/settings-window-api.ts';

const DRACULA = { id: 'dracula-theme.theme-dracula/dracula-theme', name: 'Dracula Theme', kind: 'dark' as const, source: 'dracula-theme.theme-dracula 2.25.1' };
const SOFT = { id: 'dracula-theme.theme-dracula/dracula-theme-soft', name: 'Dracula Theme Soft', kind: 'dark' as const, source: 'dracula-theme.theme-dracula 2.25.1' };
const DAY = { id: 'file/day', name: 'Day', kind: 'light' as const, source: 'day-color-theme.json' };
const OFFICIAL: ThemeFound = { extensionId: 'dracula-theme.theme-dracula', name: 'Dracula Theme Official', publisher: 'Dracula Theme', installs: 9_100_000 };
const NORD: ThemeFound = { extensionId: 'arcticicestudio.nord-visual-studio-code', name: 'Nord', publisher: 'arcticicestudio', installs: 0 };

const state = (inUse: string, ...installed: ThemesState['installed']): ThemesState => ({ installed, inUse });

function fakeApi() {
  return {
    searchThemes: vi.fn<(q: string) => Promise<ThemeSearchResult>>(async () => ({ ok: true, found: [OFFICIAL, NORD] })),
    installTheme: vi.fn<(id: string) => Promise<ThemeResult>>(async () => ({ ok: true, message: 'Installed “Dracula Theme”.' })),
    installThemeFile: vi.fn<() => Promise<ThemeResult>>(async () => ({ ok: true })),
    useTheme: vi.fn<(id: string) => Promise<ThemeResult>>(async () => ({ ok: true })),
    removeTheme: vi.fn<(id: string) => Promise<ThemeResult>>(async () => ({ ok: true, message: 'Removed “Day”.' })),
  } satisfies ThemesModelApi;
}

let api: ReturnType<typeof fakeApi>;
let model: ThemesModel;
let changes: number;
beforeEach(() => {
  vi.useFakeTimers();
  api = fakeApi();
  changes = 0;
  model = new ThemesModel(api, () => changes++);
});
afterEach(() => vi.useRealTimers());

const pause = (ms = 300): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const search = async (words: string): Promise<void> => {
  model.type(words);
  await pause();
};

describe('the installed themes', () => {
  it('lists them, the one in use marked, TeXforge’s own colours when none is', () => {
    expect(model.view()).toMatchObject({ installed: [], ownInUse: true, noInstalled: null });
    model.setState(state('', DAY, DRACULA));
    expect(model.view().ownInUse).toBe(true);
    expect(model.view().installed.map((t) => [t.name, t.inUse, t.detail])).toEqual([
      ['Day', false, 'Light · day-color-theme.json'],
      ['Dracula Theme', false, 'Dark · dracula-theme.theme-dracula 2.25.1'],
    ]);
    model.setState(state(DRACULA.id, DAY, DRACULA));
    expect(model.view().ownInUse).toBe(false);
    expect(model.view().installed.map((t) => t.inUse)).toEqual([false, true]);
    expect(changes).toBe(2);
  });

  it('says when there is none, and when the themes could not be loaded', () => {
    model.setState(state(''));
    expect(model.view().noInstalled).toBe('No themes installed yet.');
    model.setState({ installed: [], inUse: '', unavailable: 'TeXforge could not load its themes.' });
    expect(model.view().unavailable).toBe('TeXforge could not load its themes.');
  });

  it('is filtered by the words searched', () => {
    model.setState(state('', DAY, DRACULA));
    model.type(' dRaC ');
    expect(model.view().installed.map((t) => t.name)).toEqual(['Dracula Theme']);
    expect(model.view().noInstalled).toBeNull();
    model.type('nord');
    expect(model.view().installed).toEqual([]);
    expect(model.view().noInstalled).toBe('No installed themes match “nord”.');
  });
});

describe('the Marketplace search', () => {
  it('waits for a pause in typing, and says that it is searching', async () => {
    let answer!: (r: ThemeSearchResult) => void;
    api.searchThemes.mockReturnValueOnce(new Promise((r) => (answer = r)));
    model.type('dra');
    await pause(200);
    model.type('dracula');
    await pause(299);
    expect(api.searchThemes).not.toHaveBeenCalled();
    expect(model.view().market).toBeNull();
    await pause(1);
    expect(api.searchThemes.mock.calls).toEqual([['dracula']]);
    expect(model.view().market).toEqual({ message: 'Searching the Marketplace…', error: false, found: [] });
    answer({ ok: true, found: [OFFICIAL, NORD] });
    await pause(0);
    expect(model.view().market).toEqual({
      message: '2 themes found.',
      error: false,
      found: [
        { extensionId: OFFICIAL.extensionId, name: OFFICIAL.name, detail: 'Dracula Theme · 9.1M installs', action: 'install' },
        { extensionId: NORD.extensionId, name: NORD.name, detail: 'arcticicestudio', action: 'install' },
      ],
    });
  });

  it('says how many were found', async () => {
    api.searchThemes.mockResolvedValueOnce({ ok: true, found: [NORD] });
    await search('nord');
    expect(model.view().market!.message).toBe('1 theme found.');
  });

  it('is sent at once for Return, and not at all for an empty field', async () => {
    model.type('nord');
    model.searchNow();
    await pause(0);
    expect(api.searchThemes.mock.calls).toEqual([['nord']]);
    await pause();
    expect(api.searchThemes).toHaveBeenCalledTimes(1);
    await search('   ');
    model.searchNow();
    await pause();
    expect(api.searchThemes).toHaveBeenCalledTimes(1);
    expect(model.view().market).toBeNull();
  });

  it('keeps an answer for five minutes, and ignores one that comes too late', async () => {
    await search('dracula');
    await search('');
    await search('dracula');
    expect(api.searchThemes).toHaveBeenCalledTimes(1);
    expect(model.view().market!.found).toHaveLength(2);
    await pause(5 * 60_000);
    await search('');
    await search('dracula');
    expect(api.searchThemes).toHaveBeenCalledTimes(2);

    let late!: (r: ThemeSearchResult) => void;
    api.searchThemes.mockReturnValueOnce(new Promise((r) => (late = r))).mockResolvedValueOnce({ ok: true, found: [NORD] });
    await search('slow');
    await search('nord');
    late({ ok: true, found: [OFFICIAL] });
    await pause(0);
    expect(model.view().market!.found.map((f) => f.name)).toEqual(['Nord']);
  });

  it('says that nothing matches, or why it failed, and asks again after a failure', async () => {
    api.searchThemes.mockResolvedValueOnce({ ok: true, found: [] });
    await search('zzz');
    expect(model.view().market).toEqual({ message: 'No matching themes.', error: false, found: [] });
    api.searchThemes.mockResolvedValueOnce({ ok: false, message: 'The VS Code Marketplace is busy.' });
    await search('nord');
    expect(model.view().market).toEqual({ message: 'The VS Code Marketplace is busy.', error: true, found: [] });
    await search('');
    await search('nord');
    expect(api.searchThemes).toHaveBeenCalledTimes(3);
    api.searchThemes.mockRejectedValueOnce(new Error('refused'));
    await search('solar');
    expect(model.view().market).toEqual({ message: 'Could not reach the Marketplace.', error: true, found: [] });
    // Return asks again for what failed, and not for what was answered
    model.searchNow();
    await pause(0);
    expect(api.searchThemes).toHaveBeenCalledTimes(5);
    expect(model.view().market!.found).toHaveLength(2);
    model.searchNow();
    await pause();
    expect(api.searchThemes).toHaveBeenCalledTimes(5);
  });
});

describe('installing, using and removing', () => {
  it('installs one extension at a time, and says what came of it', async () => {
    let answer!: (r: ThemeResult) => void;
    api.installTheme.mockReturnValueOnce(new Promise((r) => (answer = r)));
    await search('dracula');
    void model.install(OFFICIAL.extensionId);
    expect(model.view().busy).toBe(OFFICIAL.extensionId);
    expect(model.view().market!.found.map((f) => f.action)).toEqual(['installing', 'install']);
    expect(model.view().report).toEqual({ text: 'Installing “Dracula Theme Official”…', error: false });
    void model.install(NORD.extensionId);
    void model.installFile();
    expect(api.installTheme.mock.calls).toEqual([[OFFICIAL.extensionId]]);
    expect(api.installThemeFile).not.toHaveBeenCalled();
    model.setState(state(DRACULA.id, DRACULA, SOFT));
    answer({ ok: true, message: 'Installed 2 themes; “Dracula Theme” is in use.' });
    await pause(0);
    expect(model.view().busy).toBeNull();
    expect(model.view().report).toEqual({ text: 'Installed 2 themes; “Dracula Theme” is in use.', error: false });
    expect(model.view().market!.found.map((f) => f.action)).toEqual(['in-use', 'install']);
  });

  it('says In use for the extension whose theme is in use, and Installed once it is not', async () => {
    await search('dracula');
    model.setState(state(SOFT.id, DAY, DRACULA, SOFT));
    expect(model.view().market!.found.map((f) => f.action)).toEqual(['in-use', 'install']);
    model.setState(state(DAY.id, DAY, DRACULA, SOFT));
    expect(model.view().market!.found.map((f) => f.action)).toEqual(['installed', 'install']);
  });

  it('says why an install failed', async () => {
    api.installTheme.mockResolvedValueOnce({ ok: false, message: 'The package has no colour themes.' });
    await search('nord');
    await model.install(NORD.extensionId);
    expect(model.view().report).toEqual({ text: 'The package has no colour themes.', error: true });
    expect(model.view().busy).toBeNull();
    api.installTheme.mockRejectedValueOnce(new Error('Error invoking remote method'));
    await model.install(NORD.extensionId);
    expect(model.view().report).toEqual({ text: 'Could not install that theme.', error: true });
  });

  it('uses an extension installed already, without downloading it again', async () => {
    model.setState(state('', DAY, DRACULA, SOFT));
    await model.install('Dracula-Theme.theme-dracula');
    expect(api.installTheme).not.toHaveBeenCalled();
    expect(api.useTheme.mock.calls).toEqual([[DRACULA.id]]);
    // one of its themes is in use: nothing to change
    model.setState(state(SOFT.id, DAY, DRACULA, SOFT));
    await model.install(OFFICIAL.extensionId);
    expect(api.useTheme).toHaveBeenCalledTimes(1);
  });

  it('says that it installs from a file only once one is chosen', async () => {
    let answer!: (r: ThemeResult) => void;
    api.installThemeFile.mockReturnValueOnce(new Promise((r) => (answer = r)));
    void model.installFile();
    // main's dialog is open: nothing is being installed, and nothing else can start
    expect(model.view()).toMatchObject({ busy: 'choosing', report: null });
    void model.installFile();
    expect(api.installThemeFile).toHaveBeenCalledTimes(1);
    model.fileChosen();
    expect(model.view()).toMatchObject({ busy: 'file', report: { text: 'Installing from file…', error: false } });
    answer({ ok: true, message: 'Installed “Day”.' });
    await pause(0);
    model.fileChosen(); // late: nothing is being chosen
    expect(model.view()).toMatchObject({ busy: null, report: { text: 'Installed “Day”.', error: false } });
  });

  it('installs from a file, and says nothing when no file is chosen', async () => {
    const done = model.installFile();
    expect(model.view().busy).toBe('choosing');
    await done;
    expect(model.view()).toMatchObject({ busy: null, report: null });
    api.installThemeFile.mockResolvedValueOnce({ ok: true, message: 'Installed “Day”.' });
    await model.installFile();
    expect(model.view().report).toEqual({ text: 'Installed “Day”.', error: false });
    api.installThemeFile.mockResolvedValueOnce({ ok: false, message: 'The theme file is not valid JSON with comments.' });
    await model.installFile();
    expect(model.view().report).toEqual({ text: 'The theme file is not valid JSON with comments.', error: true });
  });

  it('uses and removes, saying what came of it', async () => {
    model.setState(state('', DAY));
    await model.use(DAY.id);
    expect(api.useTheme.mock.calls).toEqual([[DAY.id]]);
    expect(model.view().report).toBeNull();
    await model.remove(DAY.id);
    expect(api.removeTheme.mock.calls).toEqual([[DAY.id]]);
    expect(model.view().report).toEqual({ text: 'Removed “Day”.', error: false });
    api.useTheme.mockResolvedValueOnce({ ok: false, message: 'That theme is not installed.' });
    await model.use(DAY.id);
    expect(model.view().report).toEqual({ text: 'That theme is not installed.', error: true });
  });
});

describe('the number of installs', () => {
  it('is short, as Hermes writes it, and left out when there is none', () => {
    expect([0, 1, 999, 1234, 9_100_000].map(installsText)).toEqual(['', '1 install', '999 installs', '1.2K installs', '9.1M installs']);
  });
});

describe('the side bar', () => {
  it('puts a page’s own section after the one it names, or at the end', () => {
    const form = [{ id: 'editor' }, { id: 'window' }, { id: 'notes' }];
    const themes = { id: 'themes', after: 'window' };
    expect(withExtraSections(form, [themes]).map((s) => s.id)).toEqual(['editor', 'window', 'themes', 'notes']);
    expect(withExtraSections([{ id: 'editor' }], [themes]).map((s) => s.id)).toEqual(['editor', 'themes']);
    expect(withExtraSections(form, [])).toEqual(form);
  });
});
