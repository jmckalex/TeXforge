/**
 * Typeset → Engine: the engine of the document a window typesets, chosen from the menu (the
 * registry's `typeset.engine-*` commands, shared/commands/typeset.ts). One radio item, *Automatic*,
 * for a document without an entry of its own in `.texforge.toml`'s `[engines]` table; then one for
 * each engine the table takes, named as Project Settings names them (`ENGINE_LABELS`). Choosing an
 * engine writes the document's entry, *Automatic* takes it out (main/project-settings-window.ts
 * `setDocumentEngine`, through the same TOML editor as the form).
 *
 * The window tells main what it typesets (`DocEngine`): the engine and why, as its status bar
 * shows them, and what the engine would be without the document's own entry, which is what
 * *Automatic*'s label shows ("Automatic: XeLaTeX, from % !TeX program"). Pure: main's menu and the
 * window both use it.
 */

import type { DocumentEngine as EngineName } from '@texforge/protocol';
import type { AskedEngines, EngineSource, ProjectInfo } from './api.ts';
import { ENGINE_LIST, engineFor, engineInfo, type TexFacts } from './standalone.ts';

/** An item of Typeset → Engine: `'automatic'`, or the engine the document's own entry names. */
export type EngineMenuChoice = 'automatic' | EngineName;
export const ENGINE_CHOICES: readonly EngineMenuChoice[] = ['automatic', ...ENGINE_LIST];

/** The engine of a document and why, as ProjectInfo says it. */
export type EngineFields = Pick<ProjectInfo, 'engine' | 'engineSource' | 'engineFound'>;

/** What a window typesets, for Typeset → Engine (renderer/shell.ts tells main; main/registry-menu.ts keeps it). */
export interface DocEngine extends EngineFields {
  /** The document, a path in the project. */
  file: string;
  /** The engine without the document's own `[engines]` entry: what *Automatic* gives it. */
  automatic: EngineFields;
}

/** Engines as the status bar names them. */
export const ENGINE_NAMES: Readonly<Record<EngineName, string>> = { pdflatex: 'pdfLaTeX', lualatex: 'LuaLaTeX', pdftex: 'pdfTeX', luatex: 'LuaTeX', xelatex: 'XeLaTeX', xetex: 'XeTeX', latex: 'LaTeX (dvips)', context: 'ConTeXt' };

/**
 * What *Automatic* gives the document whose engine is `shown`: that engine, when it does not come
 * from the document's own entry; else the project's engine; else what `facts` say (a `% !TeX
 * program` line, what the preamble needs, the default). Null when that needs `facts` and there are none.
 */
export function automaticEngine(shown: EngineFields, asked: AskedEngines, facts: TexFacts | null): EngineFields | null {
  if (shown.engineSource !== 'toml-file') return { engine: shown.engine, engineSource: shown.engineSource, ...(shown.engineFound ? { engineFound: shown.engineFound } : {}) };
  if (asked.project) return { engine: asked.project, engineSource: 'toml' };
  return facts === null ? null : engineInfo(engineFor(facts, undefined));
}

/** The item checked for the document: its own entry's engine, else *Automatic*; null without a document. */
export function engineChecked(d: DocEngine | undefined): EngineMenuChoice | null {
  if (!d) return null;
  return d.engineSource === 'toml-file' ? d.engine : 'automatic';
}

/** *Automatic*'s label: the engine it gives the document, and why when the reason is not the default. */
export function automaticLabel(d: DocEngine | undefined): string {
  if (!d) return 'Automatic';
  const a = d.automatic;
  const name = ENGINE_NAMES[a.engine];
  const why: Record<EngineSource, string | null> = {
    toml: 'the project’s engine',
    magic: 'from % !TeX program',
    plain: a.engineFound ? `for plain TeX with ${a.engineFound}` : 'for plain TeX',
    context: 'for a ConTeXt document',
    package: `for ${a.engineFound ?? 'a package in the preamble'}`,
    pstricks: `for ${a.engineFound ?? 'PSTricks'}`,
    run: `for ${a.engineFound ?? 'what the last run needed'}, from the last run`,
    default: null,
    // not a reason Automatic has (the entry is what it takes out); kept for completeness
    'toml-file': null,
  };
  const reason = why[a.engineSource];
  return reason ? `Automatic: ${name}, ${reason}` : `Automatic: ${name}`;
}

const SOURCES: ReadonlySet<string> = new Set<EngineSource>(['toml-file', 'toml', 'magic', 'plain', 'context', 'package', 'pstricks', 'run', 'default']);
const FOUND = /^[\\A-Za-z0-9@._-]{1,80}$/;

function fieldsOf(raw: unknown, automatic: boolean): EngineFields | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!(ENGINE_LIST as readonly unknown[]).includes(r.engine) || typeof r.engineSource !== 'string' || !SOURCES.has(r.engineSource)) return null;
  if (automatic && r.engineSource === 'toml-file') return null;
  if (r.engineFound !== undefined && (typeof r.engineFound !== 'string' || !FOUND.test(r.engineFound))) return null;
  return { engine: r.engine as EngineName, engineSource: r.engineSource as EngineSource, ...(typeof r.engineFound === 'string' ? { engineFound: r.engineFound } : {}) };
}

/** A `DocEngine` from a window, checked (main shows it in the menu); null if it is not one. */
export function docEngineOf(raw: unknown): DocEngine | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.file !== 'string' || r.file.length === 0 || r.file.length > 4096) return null;
  const shown = fieldsOf(r, false);
  const automatic = fieldsOf(r.automatic, true);
  return shown && automatic ? { file: r.file, ...shown, automatic } : null;
}
