/**
 * Which file is the document, and which engine typesets it (docs/01 §4):
 *
 * main:   `.texforge.toml` [project] main → the file a `% !TeX root = …` line points to → the only
 *         file with `\documentclass` and `\begin{document}` → (plain TeX) the only .tex file →
 *         asked when there is a choice.
 * engine: `.texforge.toml` [project] engine → `% !TeX program = …` in the main file → pdfLaTeX.
 */

import path from 'node:path';

import type { EngineName, FileId } from '@texforge/protocol';
import type { EngineSource, FileEntry, MainSource } from '../shared/api.ts';
import { ENGINES, PROJECT_FILE, type ProjectFileSettings } from './project-settings.ts';

const HEAD_BYTES = 4096;
const BODY_BYTES = 256 * 1024;
const MAX_SCANNED = 300;

export function magicRoot(text: string): string | null {
  const m = /^[ \t]*%[ \t]*!\s*TeX\s+root\s*=\s*(.+?)\s*$/im.exec(text);
  return m ? m[1]! : null;
}

export function magicProgram(text: string): string | null {
  const m = /^[ \t]*%[ \t]*!\s*TeX\s+(?:TS-)?program\s*=\s*(\S+)/im.exec(text);
  return m ? m[1]!.toLowerCase() : null;
}

export function isLatexMain(text: string): boolean {
  return /^[^%\n]*\\documentclass\b/m.test(text) && /^[^%\n]*\\begin\s*\{document\}/m.test(text);
}

export function looksLikePlainTex(text: string): boolean {
  return !/^[^%\n]*\\documentclass\b/m.test(text) && /^[^%\n]*\\bye\b/m.test(text);
}

/** Prefer, among several candidates: the file named after the folder, main.tex, the shallowest, the first. */
export function preferCandidate(candidates: FileId[], folderName: string): FileId {
  const score = (f: FileId): number[] => {
    const base = path.posix.basename(f, '.tex').toLowerCase();
    return [base === folderName.toLowerCase() ? 0 : 1, base === 'main' ? 0 : 1, f.split('/').length];
  };
  return [...candidates].sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i]! - sb[i]!;
    return a.localeCompare(b);
  })[0]!;
}

export interface DetectInput {
  folderName: string;
  files: FileEntry[];
  settings: ProjectFileSettings;
  /** Read the start of a project file as text; null if it cannot be read. */
  read(rel: FileId, maxBytes: number): Promise<string | null>;
  /** The path is a file inside the project. */
  exists(rel: string): Promise<boolean>;
  /** Ask the user to choose; absent or null: choose by preference. */
  ask?: (candidates: FileId[]) => Promise<FileId | null>;
  /** The user's earlier answer for this project (asked once, then remembered). */
  remembered?: FileId;
}

export interface Detection {
  main: FileId | null;
  mainSource: MainSource;
  engine: EngineName;
  engineSource: EngineSource;
  warnings: string[];
}

export async function detectMainAndEngine(input: DetectInput): Promise<Detection> {
  const warnings: string[] = [];
  const texFiles = input.files.filter((f) => /\.tex$/i.test(f.path)).map((f) => f.path);
  let main: FileId | null = null;
  let mainSource: MainSource = 'none';

  // 1. The project file.
  if (input.settings.main !== undefined) {
    const m = path.posix.normalize(input.settings.main);
    if (await input.exists(m)) {
      main = m;
      mainSource = 'toml';
    } else warnings.push(`${PROJECT_FILE} names main = ${JSON.stringify(input.settings.main)}, which is not a file in the project`);
  }

  // 2. `% !TeX root = …`, the target most files point to.
  if (main === null) {
    const votes = new Map<FileId, number>();
    for (const f of texFiles.slice(0, MAX_SCANNED)) {
      const head = await input.read(f, HEAD_BYTES);
      const target = head === null ? null : magicRoot(head);
      if (target === null) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(f), target));
      if (resolved.startsWith('../') || path.posix.isAbsolute(target) || !(await input.exists(resolved))) {
        warnings.push(`${f}: "% !TeX root = ${target}" does not name a file in the project`);
        continue;
      }
      votes.set(resolved, (votes.get(resolved) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (best) {
      main = best[0];
      mainSource = 'magic-root';
      if (votes.size > 1) warnings.push(`files name different roots with "% !TeX root"; using ${main}`);
    }
  }

  // 3. LaTeX documents; 4. plain TeX: the only .tex file. Ask when there is a choice.
  if (main === null) {
    const latex: FileId[] = [];
    for (const f of texFiles.slice(0, MAX_SCANNED)) {
      const body = await input.read(f, BODY_BYTES);
      if (body !== null && isLatexMain(body)) latex.push(f);
    }
    const choose = async (candidates: FileId[], single: MainSource): Promise<void> => {
      if (candidates.length === 1) {
        main = candidates[0]!;
        mainSource = single;
        return;
      }
      if (input.remembered !== undefined && candidates.includes(input.remembered)) {
        main = input.remembered;
        mainSource = 'remembered';
        return;
      }
      const asked = input.ask ? await input.ask(candidates) : null;
      if (asked !== null && candidates.includes(asked)) {
        main = asked;
        mainSource = 'asked';
      } else {
        main = preferCandidate(candidates, input.folderName);
        mainSource = 'guess';
        warnings.push(`several files could be the main file (${candidates.slice(0, 5).join(', ')}${candidates.length > 5 ? ', …' : ''}); using ${main}. Set [project] main in ${PROJECT_FILE}.`);
      }
    };
    if (latex.length > 0) await choose(latex, 'documentclass');
    else if (texFiles.length > 0) await choose(texFiles, 'only-tex');
    else warnings.push('no .tex file found in the project');
  }

  // Engine.
  let engine: EngineName = 'pdflatex';
  let engineSource: EngineSource = 'default';
  if (input.settings.engine !== undefined) {
    engine = input.settings.engine;
    engineSource = 'toml';
  } else if (main !== null) {
    const head = await input.read(main, HEAD_BYTES);
    const prog = head === null ? null : magicProgram(head);
    if (prog !== null) {
      if ((ENGINES as readonly string[]).includes(prog)) {
        engine = prog as EngineName;
        engineSource = 'magic';
      } else warnings.push(`${main}: "% !TeX program = ${prog}" is not supported (${ENGINES.join(', ')}); using pdflatex`);
    }
    if (engineSource === 'default') {
      const body = await input.read(main, BODY_BYTES);
      if (body !== null && looksLikePlainTex(body)) {
        warnings.push(`${main} looks like plain TeX; set engine = "pdftex" in ${PROJECT_FILE} if pdfLaTeX is not wanted`);
      }
    }
  }
  return { main, mainSource, engine, engineSource, warnings };
}
