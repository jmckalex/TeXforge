/**
 * Wrap to Window Width (⌥Z), Fit Editor to Fill Column and Scale Text to Editor Width: the
 * settings, the commands, who switches off whom, and the key in the window.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAIN_COMMANDS, type MainCommandContext } from '../src/main/commands.ts';
import { applySetting, settingsForm } from '../src/main/settings-form.ts';
import { defaultUserSettings, sanitizeUserSettings } from '../src/main/settings.ts';
import { CommandRunner } from '../src/renderer/commands/runner.ts';
import { COMMANDS, commandById, resolveKeys } from '../src/shared/commands/index.ts';

describe('the settings', () => {
  it('are off at first, take true and false, and report anything else', () => {
    expect(defaultUserSettings().editor).toMatchObject({ wrapToWindow: false, scaleText: false });
    const set = sanitizeUserSettings({ version: 1, editor: { wrapToWindow: true, scaleText: true } });
    expect([set.settings.editor.wrapToWindow, set.settings.editor.scaleText, set.problems]).toEqual([true, true, []]);
    const bad = sanitizeUserSettings({ version: 1, editor: { wrapToWindow: 'yes', scaleText: 1 } });
    expect([bad.settings.editor.wrapToWindow, bad.settings.editor.scaleText, bad.problems]).toEqual([false, false, ['editor.wrapToWindow', 'editor.scaleText']]);
  });

  it('stand in Wrapping, directly below the fill column', () => {
    const wrapping = settingsForm(defaultUserSettings()).sections.find((s) => s.id === 'wrap')!.fields;
    expect(wrapping.map((f) => f.id).slice(1, 4)).toEqual(['editor.wrap.column', 'editor.wrapToWindow', 'editor.scaleText']);
    expect(wrapping.slice(2, 4).map((f) => f.label)).toEqual(['Wrap to window width', 'Scale text to the editor’s width']);
  });

  it('switch each other off: the last chosen counts', () => {
    const s = defaultUserSettings();
    applySetting(s, 'editor.wrapToWindow', true);
    applySetting(s, 'editor.scaleText', true);
    expect([s.editor.wrapToWindow, s.editor.scaleText]).toEqual([false, true]);
    applySetting(s, 'editor.wrapToWindow', true);
    expect([s.editor.wrapToWindow, s.editor.scaleText]).toEqual([true, false]);
    applySetting(s, 'editor.wrapToWindow', false);
    expect([s.editor.wrapToWindow, s.editor.scaleText]).toEqual([false, false]);
  });
});

describe('the commands', () => {
  it('stand in the View menu above Typewriter Mode, the two switches with a check mark, Option-Z on the first', () => {
    const ids = COMMANDS.filter((c) => c.menu?.group === 'typewriter').map((c) => c.id);
    expect(ids).toEqual(['edit.recenter', 'view.wrap-to-window', 'view.fit-editor', 'view.scale-text', 'view.typewriter']);
    expect(commandById('view.wrap-to-window')).toMatchObject({ title: 'Wrap to Window Width', run: 'main', checked: 'editor.wrapToWindow', project: false, key: 'Alt-z' });
    expect(commandById('view.fit-editor')).toMatchObject({ title: 'Fit Editor to Fill Column', run: 'window', project: false });
    expect(commandById('view.fit-editor')!.checked).toBeUndefined();
    expect(commandById('view.scale-text')).toMatchObject({ title: 'Scale Text to Editor Width', run: 'main', checked: 'editor.scaleText', project: false });
    expect(resolveKeys(undefined, 'mac').byId.get('view.wrap-to-window')).toMatchObject({ display: '⌥Z', accelerator: 'Alt+Z' });
    expect(resolveKeys(undefined, 'other').byId.get('view.wrap-to-window')).toMatchObject({ display: 'Alt+Z' });
    for (const platform of ['mac', 'other'] as const) expect(resolveKeys(undefined, platform).problems).toEqual([]);
  });

  it('leave M-z to nothing in the Emacs keys', async () => {
    type Handler = { findCommand(key: unknown): unknown };
    const { EmacsHandler } = (await import('@replit/codemirror-emacs')) as unknown as { EmacsHandler: { new (view: unknown): Handler; getKey(e: unknown): unknown } };
    const bound = (code: string) => new EmacsHandler({}).findCommand(EmacsHandler.getKey({ code, key: 'Ω', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }));
    expect(bound('KeyZ')).toBeUndefined();
    // (the check can fail: M-w is bound)
    expect(bound('KeyW')).toBeDefined();
  });

  it('switch the settings, each the other off', async () => {
    const s = defaultUserSettings();
    const ctx = { settings: { get: () => s, update: async (fn: (x: typeof s) => void) => fn(s) } } as unknown as MainCommandContext;
    const run = async (id: string) => {
      await MAIN_COMMANDS[id]!(ctx, null);
      return [s.editor.wrapToWindow, s.editor.scaleText];
    };
    expect(await run('view.wrap-to-window')).toEqual([true, false]);
    expect(await run('view.scale-text')).toEqual([false, true]);
    expect(await run('view.wrap-to-window')).toEqual([true, false]);
    expect(await run('view.wrap-to-window')).toEqual([false, false]);
  });
});

describe('Option-Z in the window', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A runner on a window of this platform, and the key as Chromium reports it. */
  function window(platform: string) {
    const listeners: Array<(e: unknown) => void> = [];
    vi.stubGlobal('navigator', { platform });
    vi.stubGlobal('window', { addEventListener: (_type: string, fn: (e: unknown) => void) => listeners.push(fn) });
    const ran: string[] = [];
    const runner = new CommandRunner({ editor: null, hasProject: () => true, insert: () => {}, window: (c) => (ran.push(c.id), true), main: async (id) => (ran.push(id), true) });
    const press = (over: Record<string, unknown> = {}): boolean => {
      let taken = false;
      const e = { code: 'KeyZ', key: 'Ω', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, preventDefault: () => (taken = true), ...over };
      for (const fn of listeners) fn(e);
      return taken;
    };
    return { runner, ran, press };
  }

  it('switches once and types nothing, whatever the input source says the key types, wherever the focus is', () => {
    const w = window('MacIntel');
    expect(w.press()).toBe(true);
    expect(w.press({ key: 'ㅋ' })).toBe(true);
    expect(w.ran).toEqual(['view.wrap-to-window', 'view.wrap-to-window']);
  });

  it('is left alone while a syllable is composed, with Shift, and with Command', () => {
    const w = window('MacIntel');
    for (const over of [{ isComposing: true, key: 'Process' }, { shiftKey: true }, { metaKey: true }]) expect(w.press(over)).toBe(false);
    expect(w.ran).toEqual([]);
  });

  it('is Alt-Z on Windows and Linux', () => {
    const w = window('Win32');
    expect(w.press({ key: 'z' })).toBe(true);
    expect(w.ran).toEqual(['view.wrap-to-window']);
  });

  it('switches once for a key that is held, and types nothing with its repeats', () => {
    const w = window('MacIntel');
    expect(w.press()).toBe(true);
    for (let i = 0; i < 5; i++) expect(w.press({ repeat: true })).toBe(true);
    expect(w.ran).toEqual(['view.wrap-to-window']);
    // the next press switches again
    w.press();
    expect(w.ran).toEqual(['view.wrap-to-window', 'view.wrap-to-window']);
  });

  it('leaves the repeats to a command without a check mark', () => {
    const w = window('MacIntel');
    const next = { code: 'BracketRight', key: '}', altKey: false, metaKey: true, shiftKey: true };
    expect(w.press(next)).toBe(true);
    expect(w.press({ ...next, repeat: true })).toBe(true);
    expect(w.ran).toEqual(['view.next-tab', 'view.next-tab']);
  });
});
