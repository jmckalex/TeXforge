/**
 * Opening a project folder: resolve the root, read `.texforge.toml`, find the main file and the
 * engine, and work out the effective build settings under the user's grants.
 */

import path from 'node:path';
import { stat } from 'node:fs/promises';

import type { FileId } from '@texforge/protocol';
import type { ProjectInfo } from '../shared/api.ts';
import { listProjectFiles, readHead, readWhole } from './files.ts';
import { detectMainAndEngine } from './main-file.ts';
import { resolveInside, resolveRoot } from './paths.ts';
import { effectiveBuild, parseProjectToml, PROJECT_FILE } from './project-settings.ts';
export interface OpenOptions {
  /** Whether the user has allowed this project (by its real path) to run programs: main's grant store, never the project. */
  programs: (root: string) => boolean;
  /** What the user has allowed this project to read outside its folder: main's store (outside.ts), never the project. */
  outside?: (root: string) => string[] | 'any';
  ask?: (candidates: FileId[]) => Promise<FileId | null>;
  /** The main file the user chose for this root before, if any. */
  remembered?: (root: string) => FileId | undefined;
  /** The user chose a main file among several: remember it for next time. */
  remember?: (root: string, main: FileId) => void | Promise<void>;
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
    ask: options.ask,
    remembered: options.remembered?.(root),
  });
  warnings.push(...detection.warnings);
  if (detection.mainSource === 'asked' && detection.main !== null) await options.remember?.(root, detection.main);

  const { build, warnings: buildWarnings } = effectiveBuild(settings, options.programs(root) === true, options.outside?.(root) ?? []);
  warnings.push(...buildWarnings);

  return {
    root,
    name,
    main: detection.main,
    mainSource: detection.mainSource,
    engine: detection.engine,
    engineSource: detection.engineSource,
    build,
    wrap: settings.wrap,
    warnings,
  };
}
