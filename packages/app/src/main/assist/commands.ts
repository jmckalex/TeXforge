/**
 * The registry's main commands of editing assistance (shared/commands/assist.ts; main/commands.ts
 * spreads them in): the switches of typewriter mode and spell checking, which are user settings.
 * Nothing from Electron here, so that the registry's tests can load it.
 */

import type { MainCommandFn } from '../commands.ts';

/** `editor.spellcheck` as set, or the platform's default (on on a Mac, off elsewhere). */
export function spellcheckSetting(s: { editor: { spellcheck?: boolean } }): boolean {
  return s.editor.spellcheck ?? process.platform === 'darwin';
}

/** Switch Wrap to Window Width or Scale Text: the two contradict each other, so the one switched on switches the other off. */
export function switchView(editor: { wrapToWindow?: boolean; scaleText?: boolean }, name: 'wrapToWindow' | 'scaleText', on: boolean): void {
  editor[name] = on;
  if (on) editor[name === 'scaleText' ? 'wrapToWindow' : 'scaleText'] = false;
}

export const ASSIST_MAIN_COMMANDS: Record<string, MainCommandFn> = {
  'view.wrap-to-window': async (ctx) => {
    await ctx.settings.update((x) => switchView(x.editor, 'wrapToWindow', !(x.editor.wrapToWindow ?? false)));
  },
  'view.scale-text': async (ctx) => {
    await ctx.settings.update((x) => switchView(x.editor, 'scaleText', !(x.editor.scaleText ?? false)));
  },
  'view.typewriter': async (ctx) => {
    await ctx.settings.update((x) => {
      x.editor.typewriter = !(x.editor.typewriter ?? false);
    });
  },
  'spelling.toggle': async (ctx) => {
    await ctx.settings.update((x) => {
      x.editor.spellcheck = !spellcheckSetting(x);
    });
  },
};
