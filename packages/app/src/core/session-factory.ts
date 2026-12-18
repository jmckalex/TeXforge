/**
 * The one place that names the session implementation: `@texforge/core`'s session (the
 * WebAssembly pdfTeX in preview mode), given the core process's resources: where the engine, the
 * wasm tools, texdist's data, the built-in tree and the per-user data are
 * (handover/session-beta.md, "Resources"). The stub (`stub-session.ts`) stays for tests that want
 * a session without an engine.
 *
 *   TEXFORGE_RESOURCES_DIR  a packaged layout: engine/, tools/, texdist/, texmf/ (core's resourcesIn)
 *   TEXFORGE_DATA_DIR       the per-user data directory (main sets it to the app's data directory)
 *   neither                 the development layout (core's developmentResources)
 *
 * When the core process loads this module it warms itself up (core's `warmUp`: one session on a
 * two-line document, dropped), so that the first project opened finds the engine's code compiled
 * and the tree read: 160 ms to the first page with TeX Live instead of 220. The first real session
 * cancels it. TEXFORGE_WARM_UP=0 turns it off.
 *
 * Some time later it prepares XeTeX's font list in the background (prepare-fonts.ts), if it is not
 * made yet for this TeX installation and the computer's fonts.
 */

import { createSession, defaultDataDirOf, developmentResources, prepareXeTeXFonts, resourcesIn, warmUp } from '@texforge/core';
import type { SessionResources, WarmUp } from '@texforge/core';
import type { SessionFactory } from '@texforge/protocol';
import { fontPreparation } from './prepare-fonts.ts';

/** The resources of this core process, from its environment. */
export function coreResources(env: Readonly<Record<string, string | undefined>> = process.env): SessionResources {
  if (env.TEXFORGE_RESOURCES_DIR) return resourcesIn(env.TEXFORGE_RESOURCES_DIR, defaultDataDirOf(env));
  return developmentResources(env);
}

let resources: SessionResources | null = null;
let warming: WarmUp | null = null;
let opened = false;

if (process.env.TEXFORGE_WARM_UP !== '0') {
  setImmediate(() => {
    if (!opened) warming = warmUp({ resources: (resources ??= coreResources()) });
  });
}

const preparing = fontPreparation(process.env);
if (preparing) {
  const timer = setTimeout(() => {
    resources ??= coreResources();
    prepareXeTeXFonts({ resources }).then(
      (r) => console.log(`texforge core: XeTeX's font list ${r === 'ready' ? 'was ready' : r.ok ? `made in ${r.ms} ms` : `not made: ${r.error ?? 'no reason given'}`}`),
      (e: unknown) => console.log(`texforge core: XeTeX's font list not made: ${e instanceof Error ? e.message : String(e)}`),
    );
  }, preparing.delayMs);
  timer.unref?.();
}

export const sessionFactory: SessionFactory = (context) => {
  opened = true;
  warming?.cancel();
  warming = null;
  resources ??= coreResources();
  return createSession(context, { resources });
};
