// User settings (JSON, per-project trust) and project settings (.texforge.toml).

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { effectiveBuild, parseProjectToml } from '../src/main/project-settings.ts';
import { appearanceOf, applyRendererPatch, defaultUserSettings, rendererView, sanitizeUserSettings, setColorThemeKinds, UserSettingsStore } from '../src/main/settings.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-settings-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('user settings', () => {
  it('start from defaults when there is no file', async () => {
    const s = await UserSettingsStore.load(dir);
    expect(s.get()).toEqual(defaultUserSettings());
    expect(s.loadProblems).toEqual([]);
  });

  it('are written atomically and read back', async () => {
    const s = await UserSettingsStore.load(dir);
    await s.update((x) => {
      x.editor.fontSize = 15;
      x.ui.split = 0.4;
    });
    await s.addRecent('/work/thesis');
    const again = await UserSettingsStore.load(dir);
    expect(again.get().editor.fontSize).toBe(15);
    expect(again.get().ui.split).toBe(0.4);
    expect(again.get().recentProjects).toEqual(['/work/thesis']);
    expect((await readdir(dir)).filter((f) => f.endsWith('.tf-save'))).toEqual([]);
  });

  it('serialise concurrent updates', async () => {
    const s = await UserSettingsStore.load(dir);
    await Promise.all(Array.from({ length: 20 }, (_, i) => s.addRecent(`/p/${i}`)));
    const again = await UserSettingsStore.load(dir);
    expect(again.get().recentProjects[0]).toBe('/p/19');
    expect(again.get().recentProjects).toHaveLength(12);
  });

  it('ignore invalid fields, keeping the valid ones', () => {
    const { settings, problems } = sanitizeUserSettings({
      editor: { fontSize: 'big', keymap: 'vim' },
      ui: { split: 3, swapped: true },
      recentProjects: ['relative/path', '/abs/path', 7],
      trust: { 'not-absolute': { shellEscapeFull: true }, '/ok': { shellEscapeFull: 'yes', absolutePaths: true } },
    });
    expect(settings.editor).toEqual({ ...defaultUserSettings().editor, keymap: 'vim' });
    expect(settings.ui.split).toBe(0.5);
    expect(settings.ui.swapped).toBe(true);
    expect(settings.recentProjects).toEqual(['/abs/path']);
    // rights are no longer kept here: an old absolute-paths grant is dropped (asked again, path by path)
    expect(settings.trust).toEqual({});
    expect(problems).toEqual(expect.arrayContaining(['editor.fontSize', 'ui.split']));
  });

  it('set a corrupt file aside instead of overwriting it', async () => {
    await writeFile(path.join(dir, 'settings.json'), '{ not json');
    const s = await UserSettingsStore.load(dir);
    expect(s.get()).toEqual(defaultUserSettings());
    expect(s.loadProblems[0]).toMatch(/not valid JSON/);
    const files = await readdir(dir);
    const aside = files.find((f) => f.startsWith('settings.json.corrupt-'));
    expect(aside).toBeDefined();
    expect(await readFile(path.join(dir, aside!), 'utf8')).toBe('{ not json');
  });

  // The owner asked for a way, under Settings, to turn off the marks for lines changed since the
  // last commit. The switch was there (View ▸ Show Changes from Git, `ui.gitMarks`), but the file
  // that Settings… opens never listed it.
  it('list ui.gitMarks, on by default, so that settings.json shows it; false turns the marks off', async () => {
    expect(defaultUserSettings().ui.gitMarks).toBe(true);
    const s = await UserSettingsStore.load(dir);
    await s.update(() => undefined);
    expect(JSON.parse(await readFile(s.file, 'utf8')).ui.gitMarks).toBe(true);
    await writeFile(s.file, JSON.stringify({ version: 1, ui: { gitMarks: false } }));
    expect((await UserSettingsStore.load(dir)).get().ui.gitMarks).toBe(false);
    expect(rendererView((await UserSettingsStore.load(dir)).get()).ui.gitMarks).toBe(false);
  });

  it('complete an older file with the settings added since, keeping what it holds; a file with a mistake is left alone', async () => {
    // a file as 0.1.0-beta.5 wrote it: no ui.gitMarks
    const old = defaultUserSettings() as unknown as { ui: Record<string, unknown>; editor: Record<string, unknown> };
    delete old.ui.gitMarks;
    old.editor.fontSize = 17;
    old.ui.theme = 'dark';
    const file = path.join(dir, 'settings.json');
    await writeFile(file, JSON.stringify(old, null, 2) + '\n');
    const s = await UserSettingsStore.load(dir);
    expect(await s.complete()).toBe(true);
    const now = JSON.parse(await readFile(file, 'utf8'));
    expect(now.ui.gitMarks).toBe(true);
    expect(now.editor.fontSize).toBe(17);
    expect(now.ui.theme).toBe('dark');
    // complete already: not written again
    expect(await s.complete()).toBe(false);
    // a mistake by hand stays for its writer to mend
    const wrong = JSON.stringify({ version: 1, ui: { theme: 'purple' } });
    await writeFile(file, wrong);
    const t = await UserSettingsStore.load(dir);
    expect(t.loadProblems).toEqual(['invalid setting ignored: ui.theme']);
    expect(await t.complete()).toBe(false);
    expect(await readFile(file, 'utf8')).toBe(wrong);
  });

  it('keep the side bar width within its bounds, whole pixels', () => {
    expect(defaultUserSettings().ui.sidebarWidth).toBe(230);
    expect(sanitizeUserSettings({ ui: { sidebarWidth: 312.4 } }).settings.ui.sidebarWidth).toBe(312);
    for (const bad of [100, 900, '300', Number.NaN]) {
      const { settings, problems } = sanitizeUserSettings({ ui: { sidebarWidth: bad } });
      expect(settings.ui.sidebarWidth).toBe(230);
      expect(problems).toContain('ui.sidebarWidth');
    }
  });

  it('let the renderer change only its own part', () => {
    const s = defaultUserSettings();
    const patch = { ui: { split: 0.3 }, trust: { '/x': { shellEscapeFull: true } }, recentProjects: ['/evil'] };
    applyRendererPatch(s, patch as never);
    expect(s.ui.split).toBe(0.3);
    expect(s.trust).toEqual({});
    expect(s.recentProjects).toEqual([]);
    // `keys`: the user's key bindings (docs/11 §5a), which the Keyboard Shortcuts page edits;
    // `snippets`: what the window's snippets do (docs/18 §3.1); `notes`: what the Notes panel lists;
    // `bib`: the checks of .bib files, writing in them, the patterns of new citation keys (docs/09 §7);
    // `lint`: ChkTeX on, and the warnings changed (docs/09 §7 "Lint");
    // `ai`: the AI side bar's model, without the server's address and the program (docs/27)
    expect(Object.keys(rendererView(s)).sort()).toEqual(['ai', 'bib', 'editor', 'keys', 'lint', 'notes', 'snippets', 'ui']);
  });

  it('take the lint on or off, and its warnings as ChkTeX’s numbers with - or +', () => {
    expect(defaultUserSettings().lint).toEqual({ chktex: true, warnings: '' });
    const ok = sanitizeUserSettings({ version: 1, lint: { chktex: false, warnings: ' -24, +46 ' } });
    expect(ok.problems).toEqual([]);
    expect(ok.settings.lint).toEqual({ chktex: false, warnings: '-24, +46' });
    for (const bad of ['24', '-50', 'Menlo', 7]) expect(sanitizeUserSettings({ version: 1, lint: { warnings: bad } }).problems, String(bad)).toEqual(['lint.warnings']);
    expect(sanitizeUserSettings({ version: 1, lint: { chktex: 'yes' } }).problems).toEqual(['lint.chktex']);
  });

  it('take the Notes panel’s tags and commands as lists of names, and refuse anything else', () => {
    const s = defaultUserSettings();
    expect(s.notes).toEqual({ tags: 'TODO, FIXME, FIX, XXX', commands: 'todo, missingfigure' });
    expect(applyRendererPatch(s, { notes: { commands: ' todo, missingfigure, \\rec ' } })).toEqual([]);
    expect(s.notes).toEqual({ tags: 'TODO, FIXME, FIX, XXX', commands: 'todo, missingfigure, \\rec' });
    expect(applyRendererPatch(s, { notes: { tags: '' } })).toEqual([]);
    expect(s.notes!.tags).toBe('');
    expect(applyRendererPatch(s, { notes: { tags: 'TODO {x}', commands: 42 } } as never)).toEqual(['notes.tags', 'notes.commands']);
    expect(sanitizeUserSettings({ notes: 'TODO' }).problems).toEqual(['notes']);
    expect(rendererView(s).notes).toEqual({ tags: '', commands: 'todo, missingfigure, \\rec' });
  });

  it('take the .bib checks and their hints as switches, on by default', () => {
    const s = defaultUserSettings();
    expect(s.bib).toEqual({ checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '', treatLinkedAsProject: false });
    expect(applyRendererPatch(s, { bib: { hints: false } })).toEqual([]);
    expect(rendererView(s).bib).toEqual({ checks: true, hints: false, fieldOrder: '', layOutPastes: true, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '' });
    expect(applyRendererPatch(s, { bib: { checks: 'no' } } as never)).toEqual(['bib.checks']);
    expect(sanitizeUserSettings({ bib: true }).problems).toEqual(['bib']);
  });

  it('take patterns for citation keys that make keys, and refuse anything else', () => {
    const s = defaultUserSettings();
    expect(s.bib).toEqual({ checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '', treatLinkedAsProject: false });
    expect(applyRendererPatch(s, { bib: { keyPattern: ' %A:%y ', keyPatternManyAuthors: '%A/etal:%y' } })).toEqual([]);
    expect(s.bib).toEqual({ checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: '%A:%y', keyPatternTwoAuthors: '', keyPatternManyAuthors: '%A/etal:%y', treatLinkedAsProject: false });
    expect(applyRendererPatch(s, { bib: { keyPattern: '%A %y', keyPatternTwoAuthors: '%q', keyPatternManyAuthors: 7 } } as never)).toEqual(['bib.keyPattern', 'bib.keyPatternTwoAuthors', 'bib.keyPatternManyAuthors']);
    expect(s.bib!.keyPattern).toBe('%A:%y');
    expect(sanitizeUserSettings({ bib: '%A' }).problems).toEqual(['bib']);
    expect(rendererView(s).bib).toEqual({ checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: '%A:%y', keyPatternTwoAuthors: '', keyPatternManyAuthors: '%A/etal:%y' });
  });

  it('leave snippets off until they are turned on, and tell the window', async () => {
    expect(defaultUserSettings().snippets).toEqual({ enabled: false, autoExpand: true, builtin: true, project: true });
    expect(rendererView(defaultUserSettings()).snippets?.enabled).toBe(false);
    const s = await UserSettingsStore.load(dir);
    expect(rendererView(s.get()).snippets?.enabled).toBe(false);
    await writeFile(s.file, JSON.stringify({ version: 1, snippets: { enabled: true } }));
    const on = (await UserSettingsStore.load(dir)).get();
    expect(rendererView(on).snippets).toEqual({ enabled: true, autoExpand: true, builtin: true, project: true });
    const patched = defaultUserSettings();
    applyRendererPatch(patched, { snippets: { enabled: true } });
    expect(rendererView(patched).snippets?.enabled).toBe(true);
  });

  it('wrapping, one choice: fill, sentence or soft; "off" read as soft; editor.softWrap ignored and left in the file', async () => {
    expect(defaultUserSettings().editor.wrap.mode).toBe('fill');
    expect(sanitizeUserSettings({ editor: { wrap: { mode: 'soft' } } })).toMatchObject({ settings: { editor: { wrap: { mode: 'soft' } } }, problems: [] });
    expect(sanitizeUserSettings({ editor: { wrap: { mode: 'off' } } })).toMatchObject({ settings: { editor: { wrap: { mode: 'soft' } } }, problems: [] });
    expect(sanitizeUserSettings({ editor: { wrap: { mode: 'none' } } }).problems).toEqual(['editor.wrap.mode']);
    // the switch of earlier versions: no problem reported, nothing read, kept in the file as written
    const old = sanitizeUserSettings({ editor: { softWrap: false, wrap: { mode: 'fill' } } });
    expect(old.problems).toEqual([]);
    expect('softWrap' in rendererView(old.settings).editor).toBe(false);
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ version: 1, editor: { softWrap: false, wrap: { mode: 'off', column: 72 } } }));
    const s = await UserSettingsStore.load(dir);
    expect(s.get().editor.wrap).toMatchObject({ mode: 'soft', column: 72 });
    expect(await s.complete(), 'a file that only lacks settings is completed').toBe(true);
    const written = JSON.parse(await readFile(s.file, 'utf8'));
    expect(written.editor.softWrap).toBe(false);
    expect(written.editor.wrap.mode, '"off" is not rewritten while the mode is soft').toBe('off');
    await s.update((x) => (x.editor.wrap = { ...x.editor.wrap, mode: 'fill' }));
    expect(JSON.parse(await readFile(s.file, 'utf8')).editor.wrap.mode).toBe('fill');
  });

  it('the first-wrap question’s outcome: internal, absent by default, and "set" once the user changes the mode', async () => {
    expect(defaultUserSettings().editor.wrapChoice).toBeUndefined();
    expect(sanitizeUserSettings({ editor: { wrapChoice: 'hard' } }).settings.editor.wrapChoice).toBe('hard');
    expect(sanitizeUserSettings({ editor: { wrapChoice: 'maybe' } }).problems).toEqual(['editor.wrapChoice']);
    const patched = defaultUserSettings();
    expect(applyRendererPatch(patched, { editor: { wrap: { mode: 'soft' }, wrapChoice: 'soft' } })).toEqual([]);
    expect(rendererView(patched).editor).toMatchObject({ wrap: { mode: 'soft' }, wrapChoice: 'soft' });
    const s = await UserSettingsStore.load(dir);
    await s.update((x) => (x.editor.fontSize = 14));
    expect(s.get().editor.wrapChoice, 'another change: still not asked').toBeUndefined();
    await s.update((x) => (x.editor.wrap = { ...x.editor.wrap, mode: 'sentence' }));
    expect(s.get().editor.wrapChoice).toBe('set');
    await s.update((x) => {
      x.editor.wrap = { ...x.editor.wrap, mode: 'fill' };
    });
    expect(s.get().editor.wrapChoice, 'an answer is kept').toBe('set');
    expect(JSON.parse(await readFile(s.file, 'utf8')).editor.wrapChoice).toBe('set');
  });

  it('writing in .bib files: field order (names only) and pasted entries laid out; the window sees them', () => {
    expect(defaultUserSettings().bib).toEqual({ checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '', treatLinkedAsProject: false });
    expect(rendererView(defaultUserSettings()).bib).toEqual({ checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '' });
    const ok = sanitizeUserSettings({ bib: { fieldOrder: ' author, title; year ', layOutPastes: false } });
    expect(ok.problems).toEqual([]);
    expect(ok.settings.bib).toEqual({ checks: true, hints: true, fieldOrder: 'author, title; year', layOutPastes: false, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '', treatLinkedAsProject: false });
    const bad = sanitizeUserSettings({ bib: { fieldOrder: 'author = {x}', layOutPastes: 'no' } });
    expect(bad.problems).toEqual(['bib.fieldOrder', 'bib.layOutPastes']);
    expect(bad.settings.bib).toEqual({ checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '', treatLinkedAsProject: false });
    expect(sanitizeUserSettings({ bib: 'x' }).problems).toEqual(['bib']);
    const patched = defaultUserSettings();
    expect(applyRendererPatch(patched, { bib: { fieldOrder: 'year, author' } })).toEqual([]);
    expect(rendererView(patched).bib).toEqual({ checks: true, hints: true, fieldOrder: 'year, author', layOutPastes: true, keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: '' });
  });

  it('formatted text pasted as LaTeX: on by default, a boolean, and the window sees it', () => {
    expect(defaultUserSettings().editor.pasteRichText).toBe(true);
    expect(rendererView(defaultUserSettings()).editor.pasteRichText).toBe(true);
    const bad = sanitizeUserSettings({ editor: { pasteRichText: 'yes' } });
    expect(bad.settings.editor.pasteRichText).toBe(true);
    expect(bad.problems).toEqual(['editor.pasteRichText']);
    expect(sanitizeUserSettings({ editor: { pasteRichText: false } }).settings.editor.pasteRichText).toBe(false);
    const patched = defaultUserSettings();
    expect(applyRendererPatch(patched, { editor: { pasteRichText: false } })).toEqual([]);
    expect(rendererView(patched).editor.pasteRichText).toBe(false);
  });

  it('reference previews: on by default, a boolean, listed in the file, and the window sees it', async () => {
    expect(defaultUserSettings().editor.referencePreviews).toBe(true);
    expect(rendererView(defaultUserSettings()).editor.referencePreviews).toBe(true);
    const bad = sanitizeUserSettings({ editor: { referencePreviews: 'no' } });
    expect(bad.settings.editor.referencePreviews).toBe(true);
    expect(bad.problems).toEqual(['editor.referencePreviews']);
    const s = await UserSettingsStore.load(dir);
    await s.update(() => undefined);
    expect(JSON.parse(await readFile(s.file, 'utf8')).editor.referencePreviews).toBe(true);
    await writeFile(s.file, JSON.stringify({ version: 1, editor: { referencePreviews: false } }));
    expect(rendererView((await UserSettingsStore.load(dir)).get()).editor.referencePreviews).toBe(false);
    const patched = defaultUserSettings();
    expect(applyRendererPatch(patched, { editor: { referencePreviews: false } })).toEqual([]);
    expect(rendererView(patched).editor.referencePreviews).toBe(false);
  });
});

describe('Tab re-indents', () => {
  it('on by default, a boolean, listed in the file, and the window sees it', async () => {
    expect(defaultUserSettings().editor.tabReindents).toBe(true);
    expect(rendererView(defaultUserSettings()).editor.tabReindents).toBe(true);
    const bad = sanitizeUserSettings({ editor: { tabReindents: 1 } });
    expect(bad.settings.editor.tabReindents).toBe(true);
    expect(bad.problems).toEqual(['editor.tabReindents']);
    const s = await UserSettingsStore.load(dir);
    await s.update(() => undefined);
    expect(JSON.parse(await readFile(s.file, 'utf8')).editor.tabReindents).toBe(true);
    await writeFile(s.file, JSON.stringify({ version: 1, editor: { tabReindents: false } }));
    expect(rendererView((await UserSettingsStore.load(dir)).get()).editor.tabReindents).toBe(false);
    const patched = defaultUserSettings();
    expect(applyRendererPatch(patched, { editor: { tabReindents: false } })).toEqual([]);
    expect(rendererView(patched).editor.tabReindents).toBe(false);
  });
});

describe('the colour theme (ui.colorTheme)', () => {
  // main/themes/apply.ts says which themes are installed, and their kinds
  afterEach(() => setColorThemeKinds(() => null));

  it('is empty by default, an ID of 200 characters at most, and listed in the file', async () => {
    expect(defaultUserSettings().ui.colorTheme).toBe('');
    for (const id of ['', 'dracula-theme.theme-dracula/dracula-theme-soft', 'file/my_theme.2', 'x'.repeat(200)]) {
      const r = sanitizeUserSettings({ ui: { colorTheme: id } });
      expect(r.problems, id).toEqual([]);
      expect(r.settings.ui.colorTheme).toBe(id);
    }
    for (const bad of ['Dracula', 'a b', 'a;b', 'a"b', 'a\\b', 'x'.repeat(201), 7, null]) {
      const r = sanitizeUserSettings({ ui: { colorTheme: bad } });
      expect(r.problems, String(bad)).toEqual(['ui.colorTheme']);
      expect(r.settings.ui.colorTheme).toBe('');
    }
    const s = await UserSettingsStore.load(dir);
    await s.update(() => undefined);
    expect(JSON.parse(await readFile(s.file, 'utf8')).ui.colorTheme).toBe('');
  });

  it('keeps an ID that is not installed, and TeXforge on ui.theme', async () => {
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ version: 1, ui: { theme: 'light', colorTheme: 'file/gone' } }));
    const s = await UserSettingsStore.load(dir);
    setColorThemeKinds((id) => (id === 'file/here' ? 'dark' : null));
    expect(appearanceOf(s.get())).toBe('light');
    expect(rendererView(s.get()).ui.theme).toBe('light');
    await s.update((x) => (x.editor.fontSize = 14));
    expect(JSON.parse(await readFile(s.file, 'utf8')).ui.colorTheme).toBe('file/gone');
  });

  it('gives the windows the theme’s light or dark, and not its ID; without a theme, ui.theme', () => {
    const s = defaultUserSettings();
    setColorThemeKinds((id) => (id === 'file/night' ? 'dark' : id === 'file/day' ? 'light' : null));
    for (const theme of ['system', 'light', 'dark'] as const) {
      s.ui.theme = theme;
      s.ui.colorTheme = '';
      expect(appearanceOf(s)).toBe(theme);
      expect(rendererView(s).ui.theme).toBe(theme);
      s.ui.colorTheme = 'file/night';
      expect(appearanceOf(s)).toBe('dark');
      expect(rendererView(s).ui.theme).toBe('dark');
      s.ui.colorTheme = 'file/day';
      expect(rendererView(s).ui.theme).toBe('light');
    }
    expect('colorTheme' in rendererView(s).ui).toBe(false);
    expect(s.ui.theme, 'the setting itself is not changed').toBe('dark');
  });

  it('lets a window change neither the colour theme nor, while one is in use, ui.theme', () => {
    const s = defaultUserSettings();
    setColorThemeKinds((id) => (id === 'file/night' ? 'dark' : null));
    s.ui.colorTheme = 'file/night';
    // a window saves the `ui` it was given, the theme's kind as ui.theme (renderer/shell.ts)
    expect(applyRendererPatch(s, { ui: { ...rendererView(s).ui, split: 0.3 } })).toEqual([]);
    expect(s.ui).toMatchObject({ theme: 'system', colorTheme: 'file/night', split: 0.3 });
    applyRendererPatch(s, { ui: { colorTheme: 'file/other' } } as never);
    expect(s.ui.colorTheme).toBe('file/night');
    s.ui.colorTheme = '';
    applyRendererPatch(s, { ui: { theme: 'dark' } });
    expect(s.ui.theme).toBe('dark');
  });
});

describe('writes under way (a quit waits for them, main.ts)', () => {
  it('are under way from update() until the last write has ended', async () => {
    const s = await UserSettingsStore.load(dir);
    expect(s.isWriting()).toBe(false);
    const first = s.update((x) => void (x.editor.fontSize = 15));
    expect(s.isWriting()).toBe(true);
    const second = s.update((x) => void (x.editor.fontSize = 16));
    await first;
    expect(s.isWriting()).toBe(true);
    await s.writesEnded();
    expect(s.isWriting()).toBe(false);
    expect(JSON.parse(await readFile(s.file, 'utf8')).editor.fontSize).toBe(16);
    await second;
  });

  it('are over when a write fails, too', async () => {
    const s = await UserSettingsStore.load(path.join(dir, 'sub'));
    await writeFile(path.join(dir, 'sub'), ''); // a file where the folder should be
    const failed = s.update((x) => void (x.editor.fontSize = 15));
    expect(s.isWriting()).toBe(true);
    await s.writesEnded(); // never rejects
    expect(s.isWriting()).toBe(false);
    await expect(failed).rejects.toThrow();
  });

  it('go on after one that failed, and only the failed one rejects', async () => {
    const sub = path.join(dir, 'sub');
    const s = await UserSettingsStore.load(sub);
    await writeFile(sub, ''); // a file where the folder should be
    await expect(s.update((x) => void (x.editor.fontSize = 15))).rejects.toThrow();
    await expect(s.complete()).resolves.toBe(false); // nothing to read, and no old failure in the way
    await rm(sub);
    await expect(s.update((x) => void (x.editor.keymap = 'vim'))).resolves.toBeUndefined();
    expect((await UserSettingsStore.load(sub)).get().editor).toMatchObject({ fontSize: 15, keymap: 'vim' });
  });
});

describe('the AI side bar’s settings (ai, ui.aiBar, ui.aiBarWidth)', () => {
  const entry = (id: string, kind: string, more: object = {}) => ({ id, kind, on: true, name: '', address: '', omlx: false, path: '', ...more });
  const CLAUDE_CODE = entry('claude-code', 'claude-code');
  const SERVER = entry('openai', 'openai', { address: 'http://127.0.0.1:1234/v1' });
  const NONE = { backends: [CLAUDE_CODE, entry('omlx', 'openai', { on: false, omlx: true })], backend: '', models: {}, efforts: {}, favorites: [], tools: 'own', apa7Switch: true };
  /** Settings with a list of Claude Code and a server. */
  const listed = (ai: object = {}) => sanitizeUserSettings({ ai: { backends: [CLAUDE_CODE, SERVER], ...ai } });

  it('are off and empty by default, and listed in the file', async () => {
    expect(defaultUserSettings().ai).toEqual(NONE);
    expect(defaultUserSettings().ui).toMatchObject({ aiBar: false, aiBarWidth: 340 });
    const s = await UserSettingsStore.load(dir);
    await s.update(() => undefined);
    const written = JSON.parse(await readFile(s.file, 'utf8'));
    expect(written.ai).toEqual(NONE);
    expect(written.ui).toMatchObject({ aiBar: false, aiBarWidth: 340 });
  });

  it('keep the side bar’s width within its bounds, whole pixels', () => {
    for (const [given, kept] of [[240, 240], [700, 700], [412.6, 413]]) expect(sanitizeUserSettings({ ui: { aiBarWidth: given } }).settings.ui.aiBarWidth).toBe(kept);
    for (const bad of [239, 701, '300', Number.NaN]) {
      const { settings, problems } = sanitizeUserSettings({ ui: { aiBarWidth: bad } });
      expect(settings.ui.aiBarWidth, String(bad)).toBe(340);
      expect(problems, String(bad)).toEqual(['ui.aiBarWidth']);
    }
    expect(sanitizeUserSettings({ ui: { aiBar: 'yes' } }).problems).toEqual(['ui.aiBar']);
  });

  it('take who answers, and models of 200 printable characters at most and efforts for its entries', () => {
    const ok = listed({ backend: 'claude-code', models: { openai: ' Qwen3-Coder-30B ', 'claude-code': 'claude-opus-4-1' } });
    expect(ok.problems).toEqual([]);
    expect(ok.settings.ai).toEqual({ ...NONE, backends: [CLAUDE_CODE, SERVER], backend: 'claude-code', models: { openai: 'Qwen3-Coder-30B', 'claude-code': 'claude-opus-4-1' } });
    const long = 'm'.repeat(200);
    expect(listed({ models: { openai: long, 'claude-code': long } }).settings.ai.models).toEqual({ openai: long, 'claude-code': long });
    for (const bad of ['m'.repeat(201), 'a\nb', 'a\u0000b', 'a\u2028b', 'a\u202eb', 7, null]) {
      expect(listed({ models: { openai: bad, 'claude-code': bad } }).problems, JSON.stringify(bad)).toEqual(['ai.models']);
    }
    // Claude Code would read it as an option of its own
    expect(listed({ models: { 'claude-code': ' --dangerously-skip-permissions' } }).problems).toEqual(['ai.models']);
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) expect(listed({ efforts: { 'claude-code': level } })).toMatchObject({ settings: { ai: { efforts: { 'claude-code': level } } }, problems: [] });
    expect(listed({ efforts: { 'claude-code': '' } })).toMatchObject({ settings: { ai: { efforts: {} } }, problems: [] });
    for (const bad of ['ultra', 'High', ' low', '--model', 7, null]) expect(listed({ efforts: { 'claude-code': bad } }), String(bad)).toMatchObject({ settings: { ai: { efforts: {} } }, problems: ['ai.efforts'] });
    expect(listed({ backend: 'codex', tools: 'theirs', apa7Switch: 1 }).problems).toEqual(['ai.backend', 'ai.tools', 'ai.apa7Switch']);
    // as a file from before the list has them
    expect(sanitizeUserSettings({ ai: { backend: 'codex', omlx: 1 } }).problems).toEqual(['ai.omlx', 'ai.backend']);
    expect(sanitizeUserSettings({ ai: 'openai' }).problems).toEqual(['ai']);
  });

  it('keep an address as checkAddress() gives it, and refuse what it refuses', () => {
    const at = (address: unknown) => sanitizeUserSettings({ ai: { backends: [{ ...SERVER, address }] } });
    expect(at(' http://LocalHost:1234 ').settings.ai.backends[0]!.address).toBe('http://localhost:1234/v1');
    expect(at('http://127.0.0.1:8002/v1/chat/completions').settings.ai.backends[0]!.address).toBe('http://127.0.0.1:8002/v1');
    expect(at('  ')).toMatchObject({ settings: { ai: { backends: [{ address: '' }] } }, problems: [] });
    const longest = `https://example.com/${'a'.repeat(480)}`;
    expect(at(longest).settings.ai.backends[0]!.address).toBe(longest);
    for (const bad of ['example.com', 'http://example.com/v1', 'https://me:secret@example.com/v1', 'https://example.com/v1?key=x', `${longest}a`, 7]) {
      const { settings, problems } = at(bad);
      expect(settings.ai.backends, String(bad)).toEqual([]);
      expect(problems, String(bad)).toEqual(['ai.backends[0]']);
    }
    // as a file from before the list has it
    expect(sanitizeUserSettings({ ai: { address: 'example.com' } }).problems).toEqual(['ai.address']);
  });

  it('take the program’s path only as a full one', () => {
    const at = (path: unknown) => sanitizeUserSettings({ ai: { backends: [{ ...CLAUDE_CODE, path }] } });
    expect(at(' /opt/homebrew/bin/claude ').settings.ai.backends[0]!.path).toBe('/opt/homebrew/bin/claude');
    expect(at(`/${'a'.repeat(1023)}`).problems).toEqual([]);
    for (const bad of ['claude', './claude', '~/bin/claude', '/usr/bin/claude\nrm', `/${'a'.repeat(1024)}`, 7, null]) {
      const { settings, problems } = at(bad);
      expect(settings.ai.backends[0]!.path, String(bad)).toBe('');
      expect(problems, String(bad)).toEqual(['ai.backends[0].path']);
    }
  });

  it('let a project window open the bar and choose who answers, the model and the effort, and nothing else of ai', () => {
    const s = listed().settings;
    const patch = {
      ui: { aiBar: true, aiBarWidth: 500 },
      ai: { backend: 'claude-code', models: { openai: 'x', 'claude-code': 'opus' }, efforts: { 'claude-code': 'high' }, backends: [], tools: 'mcp', apa7Switch: false, omlx: true, address: 'https://elsewhere.example/v1', claudePath: '/tmp/other' },
    };
    expect(applyRendererPatch(s, patch as never)).toEqual([]);
    expect(s.ui).toMatchObject({ aiBar: true, aiBarWidth: 500 });
    expect(s.ai).toEqual({ ...NONE, backends: [CLAUDE_CODE, SERVER], backend: 'claude-code', models: { openai: 'x', 'claude-code': 'opus' }, efforts: { 'claude-code': 'high' } });
    // what a window is given and saves back changes nothing that is main's
    const mine = sanitizeUserSettings({ ai: { omlx: true, address: 'http://127.0.0.1:8002/v1', claudePath: '/usr/local/bin/claude' } }).settings;
    const before = structuredClone(mine.ai);
    applyRendererPatch(mine, { ai: rendererView(mine).ai } as never);
    expect(mine.ai).toEqual(before);
    expect(applyRendererPatch(s, { ai: { backend: 'other', models: { openai: 'a\nb' }, efforts: { 'claude-code': 'ultra' } } } as never)).toEqual(['ai.backend', 'ai.models', 'ai.efforts']);
  });

  it('tell the windows where each server’s text goes, and nothing of its address, its key or the program', () => {
    const view = (ai: object) => rendererView(sanitizeUserSettings({ ai }).settings).ai;
    // Claude Code's rows under their plain names: the program has told nothing here
    const models = [{ id: '', label: 'Claude Code’s choice' }, { id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }];
    expect(view({})).toEqual({ backend: '', backends: [{ id: 'claude-code', kind: 'claude-code', name: 'Claude Code', where: 'Anthropic, through Claude Code', models }], models: {}, efforts: {}, favorites: [], apa7Switch: true });
    expect(view({ claudeModel: 'claude-opus-4-1' }).backends[0]!.models[2]).toEqual({ id: 'claude-opus-4-1', label: 'Opus 4.1' });
    const where = (address: string): string => view({ backends: [{ ...SERVER, address }] }).backends[0]!.where;
    expect(where('http://127.0.0.1:8002/v1')).toBe('On this Mac');
    expect(where('http://localhost:1234')).toBe('On this Mac');
    expect(where('https://api.example.com/v1')).toBe('api.example.com');
    expect(where('http://studio.tail1234.ts.net:8002')).toBe('studio.tail1234.ts.net');
    // oMLX is on this Mac, whatever was typed before it was turned on; its own file is not read for this
    expect(view({ omlx: true, address: 'https://api.example.com/v1' }).backends[1]).toMatchObject({ name: 'oMLX', where: 'On this Mac' });
    const s = sanitizeUserSettings({ ai: { omlx: true, address: 'http://127.0.0.1:8002/v1', claudePath: '/usr/local/bin/claude' } }).settings;
    expect(JSON.stringify(rendererView(s))).not.toMatch(/8002|usr\/local/);
  });

  it('complete a file that lacks one of them, and keep what ai does not know', async () => {
    const file = path.join(dir, 'settings.json');
    const old = defaultUserSettings() as unknown as { ai: Record<string, unknown> };
    delete old.ai.tools;
    old.ai.temperature = 0.2;
    await writeFile(file, JSON.stringify(old, null, 2) + '\n');
    const s = await UserSettingsStore.load(dir);
    expect(await s.complete()).toBe(true);
    expect(JSON.parse(await readFile(file, 'utf8')).ai).toEqual({ ...NONE, temperature: 0.2 });
  });
});

describe('.texforge.toml', () => {
  it('reads the settings of docs/01 §4', () => {
    const { settings, warnings } = parseProjectToml(`
[project]
main   = "book.tex"
engine = "lualatex"          # pdflatex | lualatex | pdftex | luatex

[wrap]
mode   = "sentence"          # fill | sentence | off
column = 80
indent = 2

[build]
shell-escape = "restricted"  # off | restricted | full (asked once per project)
bibliography = "auto"        # auto | bibtex | biber | none
`);
    expect(warnings).toEqual([]);
    expect(settings).toEqual({
      main: 'book.tex',
      engine: 'lualatex',
      engines: {},
      wrap: { mode: 'sentence', column: 80, table: { mode: 'sentence', column: 80, indent: 2 } },
      build: { shellEscape: 'restricted', bibliography: 'auto', biber: 'builtin' },
      notes: { tags: [], commands: [] },
    });
  });

  it('reads [notes]: tags and commands added to each person’s own', () => {
    const ok = parseProjectToml('[notes]\ntags = ["CHECK", "todo:"]\ncommands = ["\\\\rec", "fix", "fix"]\n');
    expect(ok.warnings).toEqual([]);
    expect(ok.settings.notes).toEqual({ tags: ['CHECK', 'todo'], commands: ['rec', 'fix'] });
    const bad = parseProjectToml('[notes]\ntags = "CHECK"\ncommands = ["not a name"]\ncolour = "red"\n');
    expect(bad.settings.notes).toEqual({ tags: [], commands: [] });
    expect(bad.warnings).toEqual([
      '.texforge.toml: notes.tags = "CHECK" is not valid (expected a list of words, such as ["CHECK"]); ignored',
      '.texforge.toml: notes.commands = ["not a name"] is not valid (expected a list of command names, such as ["fix"]); ignored',
      '.texforge.toml: unknown key notes.colour ignored',
    ]);
  });

  it('warns about invalid values and unknown keys, and uses the defaults', () => {
    const { settings, warnings } = parseProjectToml(`
[project]
engine = "optex"
colour = "blue"
[wrap]
mode = "justify"
[build]
bibliography = "endnote"
[trust]
shell-escape = "full"
`);
    expect(settings.engine).toBeUndefined();
    expect(settings.wrap.mode).toBe('fill');
    expect(settings.build.bibliography).toBe('auto');
    expect(warnings).toHaveLength(5);
    expect(warnings.join('\n')).toMatch(/project\.engine.*optex/);
    expect(warnings.join('\n')).toMatch(/unknown table \[trust\]/);
  });

  it('takes XeLaTeX and XeTeX as written', () => {
    for (const engine of ['xelatex', 'xetex']) {
      const { settings, warnings } = parseProjectToml(`[project]\nengine = "${engine}"\n`);
      expect(settings.engine).toBe(engine);
      expect(warnings).toEqual([]);
    }
  });

  it('[build] index-style: a file name or a path inside the project, which reaches the session; anything else ignored, with why', () => {
    for (const v of ['house.ist', 'house', 'styles/house.ist']) {
      const { settings, warnings } = parseProjectToml(`[build]\nindex-style = "${v}"\n`);
      expect(warnings).toEqual([]);
      expect(settings.build.indexStyle).toBe(v);
      expect(effectiveBuild(settings, false).build.indexStyle).toBe(v);
    }
    expect(effectiveBuild(parseProjectToml('').settings, false).build).not.toHaveProperty('indexStyle');
    const cases: Array<[string, RegExp]> = [
      ['"/Users/me/house.ist"', /index-style = "\/Users\/me\/house\.ist" is an absolute path: name a file in the project or the TeX trees; ignored/],
      ['"../shared/house.ist"', /is a parent directory \(\.\.\)/],
      ['"~/house.ist"', /is a path in a home directory/],
      ['"styles\\\\house.ist"', /write the path with “\/”/],
      ['"-o"', /makeindex would read as an option/],
      ['""', /is not a file name/],
      ['3', /build\.index-style = 3 is not valid \(expected a file name/],
    ];
    for (const [v, why] of cases) {
      const { settings, warnings } = parseProjectToml(`[build]\nindex-style = ${v}\n`);
      expect(settings.build.indexStyle, v).toBeUndefined();
      expect(warnings, v).toHaveLength(1);
      expect(warnings[0], v).toMatch(why);
    }
  });

  it('reports a syntax error with its line, and carries on with defaults', () => {
    const { settings, warnings } = parseProjectToml('[project]\nmain = "a.tex"\nengine = \n');
    expect(warnings[0]).toMatch(/could not be read \(line 3\)/);
    expect(settings.main).toBeUndefined();
  });
});

describe('trust', () => {
  const full = parseProjectToml('[build]\nshell-escape = "full"\n').settings;

  it('a project asking for full shell escape gets restricted unless it may run programs', () => {
    const denied = effectiveBuild(full, false);
    expect(denied.build.shellEscape).toBe('restricted');
    expect(denied.build.nativePrograms).toBe(false);
    expect(denied.warnings[0]).toMatch(/allowed to run programs/);
    expect(denied.wantsPrograms).toMatch(/asks for full shell escape/);
    const allowed = effectiveBuild(full, true);
    expect(allowed.build.shellEscape).toBe('full');
    expect(allowed.build.nativePrograms).toBe(true);
    expect(allowed.wantsPrograms).toBeUndefined();
    expect(effectiveBuild(parseProjectToml('[build]\nshell-escape = "restricted"\n').settings, false).wantsPrograms).toBeUndefined();
  });

  it('Windows: full is restricted whatever the grant, with a reason, and no grant is asked for', () => {
    for (const programs of [false, true]) {
      const r = effectiveBuild(full, programs, [], true, 'win32');
      expect(r.build.shellEscape).toBe('restricted');
      expect(r.build.nativePrograms).toBe(false);
      expect(r.wantsPrograms).toBeUndefined();
      expect(r.warnings[0]).toMatch(/does not run such programs on Windows yet/);
    }
    // Linux is as macOS: the grant decides.
    expect(effectiveBuild(full, true, [], true, 'linux').build.shellEscape).toBe('full');
    expect(effectiveBuild(full, false, [], true, 'linux').wantsPrograms).toMatch(/asks for full shell escape/);
  });

  it('[build] biber: TeXforge’s own by default; the installed one when asked, which still needs the grant; on Windows, TeXforge’s own', () => {
    expect(parseProjectToml('').settings.build.biber).toBe('builtin');
    expect(effectiveBuild(parseProjectToml('').settings, true).build.biber).toBeUndefined();
    const native = parseProjectToml('[build]\nbiber = "native"\n');
    expect(native.warnings).toEqual([]);
    // Asking for the installed biber allows nothing: nativePrograms comes from the grant only.
    const denied = effectiveBuild(native.settings, false, [], true, 'darwin');
    expect(denied.build).toMatchObject({ biber: 'native', nativePrograms: false });
    expect(denied.warnings).toEqual([]);
    expect(effectiveBuild(native.settings, true, [], true, 'linux').build).toMatchObject({ biber: 'native', nativePrograms: true });
    const win = effectiveBuild(native.settings, true, [], true, 'win32');
    expect(win.build.biber).toBeUndefined();
    expect(win.warnings[0]).toMatch(/biber installed on this computer.*TeXforge’s own biber is used/);
    expect(parseProjectToml('[build]\nbiber = "perl"\n').warnings[0]).toMatch(/build\.biber/);
  });

  it('a grant does not raise what the project asks for', () => {
    const off = parseProjectToml('[build]\nshell-escape = "off"\n').settings;
    expect(effectiveBuild(off, true).build.shellEscape).toBe('off');
  });

  it('nothing in .texforge.toml can allow programs', () => {
    const { settings, warnings } = parseProjectToml(`
[project]
native-programs = true
[build]
native-programs = true
nativePrograms = true
trusted = true
shell-escape = "full"
[trust]
programs = true
`);
    const { build } = effectiveBuild(settings, false);
    expect(build.nativePrograms).toBe(false);
    expect(build.shellEscape).toBe('restricted');
    expect(warnings.filter((w) => /cannot allow itself/.test(w))).toHaveLength(3);
    expect(warnings.join('\n')).toMatch(/unknown table \[trust\]/);
  });

  it('an older shellEscapeFull or absolutePaths entry in settings.json grants nothing', () => {
    const { settings } = sanitizeUserSettings({ trust: { '/p': { shellEscapeFull: true, absolutePaths: true } } });
    expect(settings.trust).toEqual({});
  });

  it('nothing in .texforge.toml can allow reading files outside the project', () => {
    const { settings, warnings } = parseProjectToml(`
[project]
outside = ["/Users/someone/refs"]
[build]
outside = ["/Users/someone/refs/all.bib"]
read-paths = ["/etc"]
allow-outside = true
[outside]
files = ["/"]
`);
    const { build } = effectiveBuild(settings, false);
    expect(build.outside).toBeUndefined();
    expect(warnings.join('\n')).toMatch(/build\.outside ignored; a project cannot allow itself to read files outside its folder/);
    expect(warnings.join('\n')).toMatch(/unknown key project\.outside ignored/);
    expect(warnings.join('\n')).toMatch(/unknown table \[outside\] ignored/);
    // only main's store fills it
    expect(effectiveBuild(settings, false, ['/Users/someone/refs/all.bib']).build.outside).toEqual(['/Users/someone/refs/all.bib']);
  });
});
