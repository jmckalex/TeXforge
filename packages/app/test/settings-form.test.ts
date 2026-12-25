// The Settings window's form, made from the settings themselves (main/settings-form.ts), its
// checks and messages, and the store keeping what it does not know when it writes.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SETTINGS_DOC } from '../src/help/settings-doc.ts';
import { applySetting, checkAiEntry, checkAiSetting, checkSetting, helpPieces, NOT_IN_WINDOW, settingFields, settingMessage, settingsForm } from '../src/main/settings-form.ts';
import { defaultUserSettings, settingsToWrite, UserSettingsStore } from '../src/main/settings.ts';
import type { FormField } from '../src/shared/settings-window-api.ts';

const fieldsOf = (m: ReturnType<typeof settingsForm>): FormField[] => m.sections.flatMap((s) => s.fields);

describe('the Settings window’s form', () => {
  it('has every documented setting but those TeXforge keeps, the keys of commands and tree.choice', () => {
    const ids = settingFields().map((f) => f.id);
    const expected = SETTINGS_DOC.filter((d) => !d.internal && !NOT_IN_WINDOW.has(d.path)).map((d) => d.path);
    expect([...ids].sort()).toEqual([...expected].sort());
    expect(ids).not.toContain('tree.choice');
    expect(ids).not.toContain('keys');
    expect(ids).not.toContain('trust');
    expect(ids).not.toContain('recentProjects');
  });

  it('groups them by section, with a control for each type: switch, number with its range, choice, text', () => {
    const s = defaultUserSettings();
    s.editor.fontSize = 15;
    s.ui.theme = 'dark';
    const model = settingsForm(s);
    expect(model.sections.map((x) => x.title)).toEqual(['Editor', 'Wrapping', 'Window', 'Snippets and Scripts', 'Notes', 'Bibliography Files', 'Lint (ChkTeX)', 'Saved Typesetting', 'AI Assistant', 'General']);
    const by = new Map(fieldsOf(model).map((f) => [f.id, f]));
    expect(by.get('editor.fontSize')).toMatchObject({ label: 'Font size', value: 15, control: { kind: 'number', min: 6, max: 72, step: 1, integer: false }, hint: 'a number from 6 to 72' });
    expect(by.get('editor.wrap.column')?.control).toEqual({ kind: 'number', min: 10, max: 1000, step: 1, integer: true });
    expect(by.get('ui.split')?.control).toMatchObject({ kind: 'number', step: 0.01 });
    expect(by.get('ui.theme')).toMatchObject({ value: 'dark', control: { kind: 'choice', choices: [{ value: 'system', label: 'Follow the system' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }] } });
    expect(by.get('ui.gitMarks')).toMatchObject({ value: true, control: { kind: 'toggle' } });
    expect(by.get('editor.fontFamily')).toMatchObject({ value: '', control: { kind: 'text', maxLength: 200 } });
    expect(model.sections.find((x) => x.id === 'wrap')!.fields.map((f) => f.id)).toEqual(['editor.wrap.mode', 'editor.wrap.column', 'editor.wrapToWindow', 'editor.scaleText', 'editor.wrap.keepBreaks', 'editor.wrap.braceIndent', 'editor.wrap.itemIndent']);
    expect(by.get('editor.wrap.braceIndent')).toMatchObject({ value: true, control: { kind: 'toggle' } });
    expect(by.get('editor.wrap.itemIndent')).toMatchObject({ value: 'hanging', control: { kind: 'choice' } });
    // wrapping is one choice, in Wrapping: no soft wrap switch in Editor, Tab's re-indenting last there
    expect(by.get('editor.wrap.mode')).toMatchObject({ label: 'Wrapping', value: 'fill', control: { kind: 'choice' } });
    const modes = by.get('editor.wrap.mode')!.control;
    expect(modes.kind === 'choice' && modes.choices.map((c) => c.value)).toEqual(['fill', 'sentence', 'soft']);
    expect(by.has('editor.softWrap')).toBe(false);
    expect(by.has('editor.wrapChoice'), 'internal').toBe(false);
    const editor = model.sections.find((x) => x.id === 'editor')!.fields;
    expect(editor.at(-1)).toMatchObject({ id: 'editor.tabReindents', label: 'Tab re-indents the line (as AUCTeX)', value: true, control: { kind: 'toggle' } });
    expect(model.sections.find((x) => x.id === 'general')!.fields.map((f) => f.id)).toEqual(['outsideFiles', 'tikzFigures', 'checkForUpdates']);
    expect(by.get('editor.referencePreviews')).toMatchObject({ label: 'Reference previews', value: true, control: { kind: 'toggle' } });
    expect(by.get('editor.pasteRichText')).toMatchObject({ label: 'Paste formatted text as LaTeX', value: true, control: { kind: 'toggle' } });
    // saved typesetting: on, 2 GB, and a line with what it takes and the Clear button
    const saved = model.sections.find((x) => x.id === 'saved')!;
    expect(saved.fields.map((f) => f.id)).toEqual(['savedTypesetting.enabled', 'savedTypesetting.sizeLimitMB']);
    expect(by.get('savedTypesetting.enabled')).toMatchObject({ value: true, control: { kind: 'toggle' } });
    expect(by.get('savedTypesetting.sizeLimitMB')).toMatchObject({ value: 2048, control: { kind: 'number', min: 256, max: 102400, step: 1, integer: true } });
    expect(saved.notes).toEqual([expect.objectContaining({ id: 'saved-typesetting-size', action: { id: 'clear-saved-typesetting', label: 'Clear' } })]);
    // AI assistants: the MCP server allowed, the window's connection off, review not asked, and a
    // line saying whether TeXforge listens
    const assistant = model.sections.find((x) => x.id === 'assistant')!;
    expect(assistant.fields.map((f) => f.id)).toEqual(['assistant.mcp', 'assistant.connect', 'assistant.reviewEdits']);
    expect(by.get('assistant.mcp')).toMatchObject({ value: true, control: { kind: 'toggle' }, label: 'Let AI assistants use TeXforge’s MCP server' });
    expect(by.get('assistant.connect')).toMatchObject({ value: false, control: { kind: 'toggle' } });
    expect(assistant.fields.filter((f) => f.notice)).toEqual([]);
    // MCP support off: the window's two settings say they do nothing
    const offModel = settingsForm({ ...s, assistant: { ...s.assistant, mcp: false, connect: true } });
    const off = offModel.sections.find((x) => x.id === 'assistant')!.fields;
    expect(off.map((f) => [f.id, f.notice ?? null])).toEqual([
      ['assistant.mcp', null],
      ['assistant.connect', 'This does nothing while MCP support is off.'],
      ['assistant.reviewEdits', 'This does nothing while MCP support is off.'],
    ]);
    expect(checkSetting('assistant.mcp', false)).toEqual({ ok: true, value: false });
    expect(checkSetting('assistant.mcp', 'off').ok).toBe(false);
    expect(settingsForm(s, { assistant: 'Off: an assistant works on the files on disk only.' }).sections.find((x) => x.id === 'assistant')!.notes![0]).toMatchObject({ id: 'assistant-status', text: 'Off: an assistant works on the files on disk only.' });
    expect(settingsForm(s, { savedBytes: 1.25e9 }).sections.find((x) => x.id === 'saved')!.notes![0]!.text).toBe('1.3 GB, in TeXforge’s data folder.');
    expect(settingsForm(s, { savedBytes: 0 }).sections.find((x) => x.id === 'saved')!.notes![0]!.text).toBe('nothing, in TeXforge’s data folder.');
  });

  it('gives each setting its help, with menu paths and links into the help', () => {
    expect(helpPieces('Set by [[View → Typewriter Mode]], see [Hard wrap](#hard-wrap) and `"delay"`.')).toEqual([
      { t: 'text', text: 'Set by ' },
      { t: 'menu', text: 'View → Typewriter Mode' },
      { t: 'text', text: ', see ' },
      { t: 'link', text: 'Hard wrap', anchor: 'hard-wrap' },
      { t: 'text', text: ' and ' },
      { t: 'code', text: '"delay"' },
      { t: 'text', text: '.' },
    ]);
    for (const f of settingFields()) expect(f.help.length, f.id).toBeGreaterThan(0);
  });

  it('checks a value as settings.json is checked, and says why one is refused', () => {
    expect(checkSetting('editor.fontSize', '14')).toEqual({ ok: true, value: 14 });
    expect(checkSetting('editor.fontSize', 14.5)).toEqual({ ok: true, value: 14.5 });
    expect(checkSetting('editor.fontSize', '99')).toEqual({ ok: false, message: 'Enter a number from 6 to 72.' });
    expect(checkSetting('editor.fontSize', 'big')).toEqual({ ok: false, message: 'Enter a number from 6 to 72.' });
    expect(checkSetting('editor.fontSize', '')).toEqual({ ok: false, message: 'Enter a number from 6 to 72.' });
    expect(checkSetting('editor.wrap.column', '72.5')).toEqual({ ok: false, message: 'Enter a whole number from 10 to 1,000.' });
    expect(checkSetting('editor.autosaveDelayMs', '700000')).toEqual({ ok: false, message: 'Enter a number from 100 to 600,000.' });
    expect(checkSetting('ui.split', '0.9')).toEqual({ ok: false, message: 'Enter a number from 0.15 to 0.85.' });
    expect(checkSetting('ui.theme', 'purple')).toEqual({ ok: false, message: 'Choose one of: Follow the system, Light, Dark.' });
    expect(checkSetting('ui.toolbar', 'yes')).toEqual({ ok: false, message: 'This is on or off.' });
    expect(checkSetting('editor.tabReindents', 'yes')).toEqual({ ok: false, message: 'This is on or off.' });
    expect(checkSetting('editor.tabReindents', false)).toEqual({ ok: true, value: false });
    expect(checkSetting('editor.wrap.mode', 'soft')).toEqual({ ok: true, value: 'soft' });
    expect(checkSetting('editor.referencePreviews', 'on')).toEqual({ ok: false, message: 'This is on or off.' });
    expect(checkSetting('editor.fontFamily', '"Menlo"; color: red')).toEqual({ ok: false, message: 'This cannot contain ;.' });
    expect(checkSetting('editor.fontFamily', 'x'.repeat(201))).toEqual({ ok: false, message: 'Enter at most 200 characters.' });
    expect(checkSetting('editor.fontFamily', '  "Menlo", monospace ')).toEqual({ ok: true, value: '"Menlo", monospace' });
    expect(checkSetting('outsideFiles', 'ask')).toEqual({ ok: true, value: 'ask' });
    expect(checkSetting('savedTypesetting.sizeLimitMB', '4096')).toEqual({ ok: true, value: 4096 });
    expect(checkSetting('savedTypesetting.sizeLimitMB', '100')).toEqual({ ok: false, message: 'Enter a whole number from 256 to 102,400.' });
    expect(checkSetting('savedTypesetting.sizeLimitMB', '1000.5')).toEqual({ ok: false, message: 'Enter a whole number from 256 to 102,400.' });
    expect(checkSetting('savedTypesetting.enabled', false)).toEqual({ ok: true, value: false });
  });

  it('citation keys: three patterns, the keys they make for made-up entries, a pattern refused in plain words', () => {
    const s = defaultUserSettings();
    const bib = settingsForm(s).sections.find((x) => x.id === 'bib')!;
    expect(bib.fields.filter((f) => f.id.startsWith('bib.keyPattern')).map((f) => [f.id, f.label, f.value])).toEqual([
      ['bib.keyPattern', 'Citation keys', '%a%y%t'],
      ['bib.keyPatternTwoAuthors', 'Keys for two authors', ''],
      ['bib.keyPatternManyAuthors', 'Keys for three or more authors', ''],
    ]);
    const examples = (): string => settingsForm(s).sections.find((x) => x.id === 'bib')!.notes!.find((n) => n.id === 'bib-key-examples')!.text;
    expect(examples()).toBe('quill2019theory, ortiz2021grammar, vandijk2023shared');
    s.bib = { keyPattern: '%A:%y', keyPatternTwoAuthors: '%A/%B:%y', keyPatternManyAuthors: '%A/etal:%y' };
    expect(examples()).toBe('Quill:2019, Ortiz/Lind:2021, VanDijk/etal:2023');
    s.bib = { keyPattern: '%N[-]%y' };
    expect(examples()).toBe('Quill2019, Ortiz-Lind2021, VanDijk-Sato-Moss2023');
    expect(checkSetting('bib.keyPattern', '%A/etal:%y')).toEqual({ ok: true, value: '%A/etal:%y' });
    expect(checkSetting('bib.keyPatternTwoAuthors', '')).toEqual({ ok: true, value: '' });
    expect(checkSetting('bib.keyPattern', '%A %y')).toEqual({ ok: false, message: 'A key cannot hold a space.' });
    expect(checkSetting('bib.keyPatternManyAuthors', '%A/%e:%y')).toEqual({ ok: false, message: '%e is not a variable. The variables are %a, %A, %b, %B, %c, %C, %n, %N, %y, %t or %T.' });
  });

  it('leaves the colour theme to the Themes part; choosing light, dark or the system’s ends it, as the menu does', () => {
    expect(settingFields().map((f) => f.id)).not.toContain('ui.colorTheme');
    expect(checkSetting('ui.colorTheme', 'file/night')).toEqual({ ok: false, message: 'This setting is not changed here.' });
    const s = defaultUserSettings();
    s.ui.colorTheme = 'file/night';
    applySetting(s, 'editor.fontSize', 15);
    expect(s.ui.colorTheme).toBe('file/night');
    applySetting(s, 'ui.theme', 'dark');
    expect(s.ui).toMatchObject({ theme: 'dark', colorTheme: '' });
    // the Appearance setting says when a theme decides light or dark
    const appearance = (name?: string): FormField => fieldsOf(settingsForm(s, name ? { themeInUse: name } : {})).find((f) => f.id === 'ui.theme')!;
    expect(appearance().notice).toBeUndefined();
    expect(appearance('Dracula Theme').notice).toBe('The colour theme “Dracula Theme” is in use and decides light or dark. Choosing another value here stops using it.');
    expect(appearance('Dracula Theme').value).toBe('dark');
  });

  it('refuses what the window does not show', () => {
    for (const id of ['tree.choice', 'keys', 'trust', 'recentProjects', 'window.width', 'projectMain', 'version', 'nonsense']) {
      expect(checkSetting(id, 'auto'), id).toEqual({ ok: false, message: 'This setting is not changed here.' });
    }
  });

  it('words its messages from the control alone', () => {
    expect(settingMessage({ control: { kind: 'number', step: 1, integer: true } }, 'x')).toBe('Enter a whole number.');
    expect(settingMessage({ control: { kind: 'text' } }, 'a{b}')).toBe('This cannot contain { }.');
    expect(settingMessage({ control: { kind: 'text' } }, 3)).toBe('Enter text.');
  });
});

describe('the AI side bar’s settings in the window', () => {
  const AI_PATHS = ['ai.backends', 'ai.backend', 'ai.models', 'ai.efforts', 'ai.favorites', 'ai.tools', 'ai.apa7Switch', 'ai.omlx', 'ai.address', 'ai.model', 'ai.claudeModel', 'ai.claudeEffort', 'ai.claudePath'];
  /** Settings with a list of Claude Code, oMLX and a server. */
  const ai = () => {
    const s = defaultUserSettings();
    s.ai.backends.push({ id: 'openai-1', kind: 'openai', on: true, name: '', address: '', omlx: false, path: '' });
    return s.ai;
  };

  it('has the side bar’s switch and width in Window, and leaves the rest to the AI Side Bar part', () => {
    const model = settingsForm(defaultUserSettings());
    const window = model.sections.find((x) => x.id === 'window')!.fields.map((f) => f.id);
    expect(window.slice(window.indexOf('ui.sidebarWidth') + 1, window.indexOf('ui.sidebarWidth') + 3)).toEqual(['ui.aiBar', 'ui.aiBarWidth']);
    expect(fieldsOf(model).find((f) => f.id === 'ui.aiBarWidth')).toMatchObject({ value: 340, control: { kind: 'number', min: 240, max: 700 }, hint: 'pixels, from 240 to 700' });
    expect(fieldsOf(model).filter((f) => f.id.startsWith('ai.'))).toEqual([]);
    for (const id of AI_PATHS) expect(checkSetting(id, ''), id).toEqual({ ok: false, message: 'This setting is not changed here.' });
    expect(checkSetting('ui.aiBarWidth', '800')).toEqual({ ok: false, message: 'Enter a number from 240 to 700.' });
  });

  it('checks who answers, the tools and the APA 7th switch as settings.json is checked', () => {
    expect(checkAiSetting('backend', 'openai-1', ai())).toEqual({ ok: true, id: 'ai.backend', value: 'openai-1' });
    expect(checkAiSetting('backend', '', ai())).toEqual({ ok: true, id: 'ai.backend', value: '' });
    expect(checkAiSetting('tools', 'mcp', ai())).toEqual({ ok: true, id: 'ai.tools', value: 'mcp' });
    expect(checkAiSetting('apa7Switch', false, ai())).toEqual({ ok: true, id: 'ai.apa7Switch', value: false });
    const why = (field: string, value: unknown): string => {
      const r = checkAiSetting(field, value, ai());
      return r.ok ? `taken: ${String(r.value)}` : r.message;
    };
    expect(why('backend', 'openai-2')).toBe('Choose a backend that is in the list.');
    expect(why('tools', 'theirs')).toBe('Choose the side bar’s own tools or TeXforge’s MCP server.');
    expect(why('apa7Switch', 'yes')).toBe('This is on or off.');
    for (const field of ['backend', 'tools', 'apa7Switch']) expect(checkAiSetting(field, undefined, ai()).ok, field).toBe(false);
    for (const field of ['ai.backend', 'backends', 'models', 'address', 'ui.theme', 'keys', '__proto__', 'constructor', 7, null]) {
      expect(checkAiSetting(field, 'x', ai()), String(field)).toEqual({ ok: false, message: 'This setting is not changed here.' });
    }
  });

  it('checks a field of an entry of the list likewise, and says why a value is refused', () => {
    const list = ai();
    const before = structuredClone(list);
    expect(checkAiEntry(list, 'openai-1', 'address', ' http://127.0.0.1:8002 ')).toEqual({ ok: true, id: 'openai-1', field: 'address', value: 'http://127.0.0.1:8002/v1' });
    expect(checkAiEntry(list, 'openai-1', 'name', ' 집 ')).toEqual({ ok: true, id: 'openai-1', field: 'name', value: '집' });
    expect(checkAiEntry(list, 'openai-1', 'model', ' -q ')).toEqual({ ok: true, id: 'openai-1', field: 'model', value: '-q' });
    expect(checkAiEntry(list, 'claude-code', 'path', ' /opt/homebrew/bin/claude ')).toEqual({ ok: true, id: 'claude-code', field: 'path', value: '/opt/homebrew/bin/claude' });
    expect(checkAiEntry(list, 'claude-code', 'effort', 'xhigh')).toEqual({ ok: true, id: 'claude-code', field: 'effort', value: 'xhigh' });
    expect(checkAiEntry(list, 'omlx', 'on', true)).toEqual({ ok: true, id: 'omlx', field: 'on', value: true });
    expect(list).toEqual(before); // nothing changes until it is written
    const why = (id: string, field: string, value: unknown): string => {
      const r = checkAiEntry(list, id, field, value);
      return r.ok ? `taken: ${String(r.value)}` : r.message;
    };
    // the address: checkAddress()'s own sentence
    expect(why('openai-1', 'address', 'http://example.com/v1')).toBe('Use https:// for example.com: plain http:// is only for this Mac, private networks and Tailscale.');
    expect(why('openai-1', 'address', 'not an address')).toBe('That is not a server address; one looks like http://127.0.0.1:8002/v1.');
    expect(why('openai-1', 'address', `https://example.com/${'a'.repeat(500)}`)).toBe('An address can have at most 500 characters.');
    expect(why('openai-1', 'address', null)).toBe('Enter the server’s address as text.');
    expect(why('openai-1', 'name', 'n'.repeat(101))).toBe('A name can have at most 100 characters, all of them printable.');
    expect(why('openai-1', 'model', 'a'.repeat(201))).toBe('A model’s name can have at most 200 characters, all of them printable.');
    expect(why('claude-code', 'model', '-p')).toBe('A model’s name can have at most 200 printable characters, and cannot begin with “-”.');
    expect(why('claude-code', 'effort', 'ultra')).toBe('Choose one of the levels, or Default.');
    expect(why('claude-code', 'path', 'claude')).toBe('Give the program’s full path, such as /opt/homebrew/bin/claude, or leave this empty.');
    expect(why('claude-code', 'on', 1)).toBe('This is on or off.');
    expect(why('openai-9', 'on', true)).toBe('This backend is not in the list any more.');
    expect(why('openai-1', 'effort', 'low')).toBe('This setting is not changed here.');
  });
});

describe('the store writes what it does not know back as it was', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tf-settings-form-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps unknown entries, at the top and in the editor and ui objects, and the file’s version', async () => {
    const file = path.join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({ version: 2, note: 'mine', editor: { fontSize: 14, ligatures: true, wrap: { mode: 'off', future: 1 } }, ui: { theme: 'dark', density: 'compact' } }));
    const s = await UserSettingsStore.load(dir);
    await s.update((x) => (x.editor.fontSize = 16));
    const now = JSON.parse(await readFile(file, 'utf8'));
    expect(now.version).toBe(2);
    expect(now.note).toBe('mine');
    expect(now.editor).toMatchObject({ fontSize: 16, ligatures: true, wrap: { mode: 'off', future: 1, column: 80 } });
    expect(now.ui).toMatchObject({ theme: 'dark', density: 'compact', toolbar: true });
    // the settings' own maps are replaced whole: a key unbound or a project forgotten goes
    expect(settingsToWrite({ keys: { 'a.b': 'Mod-k' }, trust: { '/p': { shellEscapeFull: true } } }, defaultUserSettings())).toMatchObject({ keys: {}, trust: {} });
    // an invalid value of a known setting is replaced by the one in force
    await writeFile(file, JSON.stringify({ version: 1, ui: { theme: 'purple', extra: 3 } }));
    await s.reload();
    await s.update((x) => (x.editor.fontSize = 12));
    expect(JSON.parse(await readFile(file, 'utf8')).ui).toMatchObject({ theme: 'system', extra: 3 });
  });
});
