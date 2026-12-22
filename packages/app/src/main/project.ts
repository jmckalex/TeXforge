/**
 * Opening a project folder: resolve the root, read `.texforge.toml`, find the main file and the
 * engine, and work out the effective build settings under the user's grants.
 */

import path from 'node:path';
import { stat } from 'node:fs/promises';

import type { FileId } from '@texforge/protocol';
import type { ProjectInfo, RunSwitch } from '../shared/api.ts';
import { listProjectFiles, readHead, readWhole } from './files.ts';
import { engineScanner } from './engine-scan.ts';
import { detectMainAndEngine } from './main-file.ts';
import { resolveInside, resolveRoot } from './paths.ts';
import { pathKey } from '../shared/standalone.ts';
import { askedEnginesOf, effectiveBuild, parseProjectToml, PROJECT_FILE } from './project-settings.ts';
export interface OpenOptions {
  /** Whether the user has allowed this project (by its real path) to run programs: main's grant store, never the project. */
  programs: (root: string) => boolean;
  /** What the user has allowed this project to read outside its folder: main's store (outside.ts), never the project. */
  outside?: (root: string) => string[] | 'any';
  /** The user setting `tikzFigures`: TikZ's figures saved into the project folder (docs/19 §7). Absent: true. */
  figures?: () => boolean;
  /** The document the window showed last time in this root, if any (main-file.ts). */
  remembered?: (root: string) => FileId | undefined;
  /** Engines earlier runs of its documents asked for (run-engines.ts): the app's memory, not the project's. */
  runEngines?: (root: string) => Readonly<Record<FileId, RunSwitch>>;
}

export async function loadProject(folder: string, options: OpenOptions): Promise<ProjectInfo> {
  const root = await resolveRoot(folder);
  const name = path.basename(root);
  const warnings: string[] = [];

  const tomlText = await readWhole(root, PROJECT_FILE);
  const { settings, warnings: tomlWarnings } = tomlText === null ? parseProjectToml('') : parseProjectToml(tomlText);
  warnings.push(...tomlWarnings);

  const files = await listProjectFiles(root);
  const detection = await detectMainAndEngine({
    folderName: name,
    files,
    settings,
    read: (rel, max) => readHead(root, rel, max),
    exists: async (rel) => {
      try {
        return (await stat(await resolveInside(root, rel))).isFile();
      } catch {
        return false;
      }
    },
    remembered: options.remembered?.(root),
    needs: (doc, loads) => engineScanner.needs(root, doc, loads),
  });
  warnings.push(...detection.warnings);
  // a document named in [engines] that is not there: a typing mistake, or a file renamed by hand
  const present = new Set(files.map((f) => pathKey(f.path)));
  for (const f of Object.keys(settings.engines)) {
    if (!present.has(pathKey(f))) warnings.push(`${PROJECT_FILE}: [engines] names ${JSON.stringify(f)}, which is not a file in the project`);
  }

  const { build, warnings: buildWarnings, wantsPrograms } = effectiveBuild(settings, options.programs(root) === true, options.outside?.(root) ?? [], options.figures?.() ?? true);
  warnings.push(...buildWarnings);

  const runEngines = options.runEngines?.(root) ?? {};

  return {
    root,
    name,
    main: detection.main,
    mainSource: detection.mainSource,
    engine: detection.engine,
    engineSource: detection.engineSource,
    ...(detection.engineFound ? { engineFound: detection.engineFound } : {}),
    askedEngines: askedEnginesOf(settings),
    ...(Object.keys(runEngines).length > 0 ? { runEngines } : {}),
    build,
    wrap: settings.wrap,
    ...(settings.notes.tags.length + settings.notes.commands.length > 0 ? { notes: { tags: [...settings.notes.tags], commands: [...settings.notes.commands] } } : {}),
    warnings,
    ...(wantsPrograms ? { wantsPrograms } : {}),
  };
}
