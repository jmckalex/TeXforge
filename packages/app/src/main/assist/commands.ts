/**
 * The registry's main commands of editing assistance (shared/commands/assist.ts; main/commands.ts
 * spreads them in): the switches of typewriter mode, soft wrap and spell checking, which are user
 * settings.
 * Nothing from Electron here, so that the registry's tests can load it.
 */

import type { MainCommandFn } from '../commands.ts';

/** `editor.spellcheck` as set, or the platform's default (on on a Mac, off elsewhere). */
export function spellcheckSetting(s: { editor: { spellcheck?: boolean } }): boolean {
  return s.editor.spellcheck ?? process.platform === 'darwin';
}

export const ASSIST_MAIN_COMMANDS: Record<string, MainCommandFn> = {
  'view.typewriter': async (ctx) => {
    await ctx.settings.update((x) => {
      x.editor.typewriter = !(x.editor.typewriter ?? false);
    });
  },
  'view.soft-wrap': async (ctx) => {
    await ctx.settings.update((x) => {
      x.editor.softWrap = x.editor.softWrap === false;
    });
  },
  'spelling.toggle': async (ctx) => {
    await ctx.settings.update((x) => {
      x.editor.spellcheck = !spellcheckSetting(x);
    });
  },
};
