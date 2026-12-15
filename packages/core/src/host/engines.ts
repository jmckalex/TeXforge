/**
 * The engine a project names (OpenProject.engine), as what the session needs to run it: which
 * engine build, which format, its checkpoint budget and its writable cache tree. The one place
 * that knows them.
 *
 * LuaLaTeX runs on tfluatex with its own format and luaotfload's cache tree (luatex-var.ts).
 * Plain LuaTeX (`luatex`) is not connected: such a project gets one clear diagnostic instead of
 * a run, and is not typeset by another engine in its place.
 */
import type { EngineName } from '@texforge/protocol';
import type { EngineKind, FormatKind } from './tree.ts';

export interface EngineProfile {
  /** The protocol's name for it. */
  name: EngineName;
  /** The engine build: `tf<kind>.{mjs,wasm}` in SessionResources.engineDir. */
  kind: EngineKind;
  /** The format (format.ts `formatRecipe`). */
  format: FormatKind;
  /** The checkpoint store's cap in bytes (docs/06 §6); undefined: none. */
  checkpointBytes?: number;
  /**
   * The engine's writable cache tree `/v`: its place under the data directory (one directory per
   * engine build and trees below it, luatex-var.ts), or null when the engine writes none (pdfTeX).
   */
  cacheTree: string | null;
}

export type EngineChoice = { ok: true; profile: EngineProfile } | { ok: false; message: string };

const PROFILES: Partial<Record<EngineName, EngineProfile>> = {
  pdflatex: { name: 'pdflatex', kind: 'pdftex', format: 'latex', cacheTree: null },
  pdftex: { name: 'pdftex', kind: 'pdftex', format: 'plain', cacheTree: null },
  // An instance is 128 MiB with Latin Modern and up to 650 MiB with large OpenType families
  // (docs/04 §10): the checkpoints get 1 GiB, half pdfTeX's default, so that the live instance, a
  // spare for an export and the store stay within about 2.5 GiB.
  lualatex: { name: 'lualatex', kind: 'luatex', format: 'lualatex', checkpointBytes: 1024 ** 3, cacheTree: 'texmf-var/luatex' },
};

const NOT_YET: Record<string, string> = {
  luatex: 'plain LuaTeX',
};

/** What runs a project that names `name`, or why nothing does. */
export function engineFor(name: EngineName | string): EngineChoice {
  const profile = PROFILES[name as EngineName];
  if (profile) return { ok: true, profile };
  const what = NOT_YET[name];
  if (what) {
    return {
      ok: false,
      message: `This project is typeset with ${what}, which the preview cannot run yet. It is not typeset with another engine in its place, since the result would differ. Choose LuaLaTeX or pdfLaTeX for the project to preview it now.`,
    };
  }
  return { ok: false, message: `The engine ${JSON.stringify(name)} is not one TeXforge knows (pdflatex, pdftex, lualatex, luatex).` };
}
