/**
 * Where the packaged app's core finds what it typesets with (handover/packaging.md, stage 2):
 * `Contents/Resources/tex/`, laid out as core's `resourcesIn()` expects (engine/, tools/,
 * texdist/; no texmf/ in this beta). Located from `process.resourcesPath` only.
 *
 * The core process inherits main's environment (core-host.ts), and the session reads its
 * resources from it (session-factory.ts: TEXFORGE_RESOURCES_DIR, else the development layout and
 * its overrides). In a signed app the environment must not be able to redirect that: the engine
 * and the tools are JavaScript and WebAssembly the core loads and runs, so a variable naming
 * another directory would make the signed app run other code. When packaged, main therefore
 * removes every override from its own environment before anything starts and sets
 * TEXFORGE_RESOURCES_DIR itself.
 */

import path from 'node:path';

/**
 * Every variable that moves a run-time lookup (handover/session-beta.md, "Resources"): the
 * packaged layout, each development override, and the TeX tree named by the environment.
 * TEXFORGE_DATA_DIR is not here: main sets it for the core to the app's data directory.
 */
export const RESOURCE_OVERRIDES = [
  'TEXFORGE_RESOURCES_DIR',
  'TEXFORGE_ENGINE_DIR',
  'TEXFORGE_TEXDIST_DIR',
  'MPTIKZ_DIR',
  'TEXFORGE_TEXMF',
  'TEXFORGE_LUATEX_VAR',
  // the dvips route's PDF step on the computer's Ghostscript, a stand-in for tests (core's dvips/)
  'TEXFORGE_DVIPS_PDF',
  // ChkTeX's folder for the lint in development (main reads it only when not packaged: assist/chktex-service.ts)
  'TEXFORGE_CHKTEX_DIR',
  // package documentation from a TeX Live root named for the tests (main/package-docs.ts)
  'TEXFORGE_DOC_TREE',
] as const;

/** Removes the overrides from `env` and points the core at `<resourcesPath>/tex`; returns that. */
export function lockResources(env: NodeJS.ProcessEnv, resourcesPath: string): string {
  for (const k of RESOURCE_OVERRIDES) delete env[k];
  const dir = path.join(resourcesPath, 'tex');
  env.TEXFORGE_RESOURCES_DIR = dir;
  return dir;
}
