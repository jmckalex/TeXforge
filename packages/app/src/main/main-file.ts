/**
 * Which document a project opens with, and which engine typesets it (docs/01 §4). A project may
 * hold several documents; the window typesets the one whose tab is shown (renderer/shell.ts), and
 * this is only where it starts:
 *
 * main:   `.texforge.toml` [project] main → the document shown last time → the file most
 *         `% !TeX root = …` lines point to → a file that is a document of its own (shared/
 *         standalone.ts), preferring one named after the folder, then main.tex, then the shallowest
 *         → failing those, a .tex file by the same preference. Nothing is asked.
 * engine: the document's own entry in `.texforge.toml` [engines] → [project] engine → `% !TeX
 *         program = …` in the document → what it needs: pdfTeX for plain TeX (LuaTeX for plain
 *         TeX using it), XeLaTeX or LuaLaTeX for a preamble that needs a Unicode engine
 *         (fontspec), or whose class or packages need one (engine-scan.ts reads them), `latex` for
 *         PSTricks → pdfLaTeX (standalone.ts `engineFor`).
 */

import path from 'node:path';

import type { FileId } from '@texforge/protocol';
import type { AskedEngines, FileEntry, MainSource, ProjectInfo } from '../shared/api.ts';
import { graphicsFileKind } from '../shared/graphics.ts';
import { ASKED_ENGINES, engineForFile, engineInfo, fileEngine, isTexSource, magicProgram, magicRoot, resolveRoot, texFacts, wantsDeep, type TexFacts } from '../shared/standalone.ts';
import { askedEnginesOf, PROJECT_FILE, type ProjectFileSettings } from './project-settings.ts';

export { magicProgram, magicRoot };

const HEAD_BYTES = 4096;
const BODY_BYTES = 256 * 1024;
const MAX_SCANNED = 300;

export function isLatexMain(text: string): boolean {
  return texFacts(text).kind === 'latex';
}

/** Prefer, among several candidates: the file named after the folder, main.tex, the shallowest, the first. */
export function preferCandidate(candidates: FileId[], folderName: string): FileId {
  const score = (f: FileId): number[] => {
    const base = path.posix.basename(f).replace(/\.(?:tex|ltx)$/i, '').toLowerCase();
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
  /** The document the window showed last time in this project (renderer/shell.ts tells main). */
  remembered?: FileId;
  /** What the class and packages of a document's preamble need (engine-scan.ts); none read without it. */
  needs?: PreambleNeeds;
}

/** What the files a document's preamble loads (`TexFacts.loads`) need of the engine: `TexFacts.deep`. */
export type PreambleNeeds = (doc: FileId, loads: readonly string[]) => Promise<TexFacts['deep']>;

export type Detection = Pick<ProjectInfo, 'main' | 'mainSource' | 'engine' | 'engineSource' | 'engineFound'> & { warnings: string[] };

/** A document of its own: not a part, and not pointing at another file with `% !TeX root`. */
async function isDocument(f: FileId, read: DetectInput['read']): Promise<boolean> {
  const body = await read(f, BODY_BYTES);
  if (body === null) return false;
  const facts = texFacts(body);
  if (facts.root !== null && resolveRoot(f, facts.root) !== f) return false;
  return facts.kind !== 'part';
}

/** The project's documents of their own, among which a main file is found (Project Settings… offers them). */
export async function projectDocuments(files: readonly FileEntry[], read: DetectInput['read']): Promise<FileId[]> {
  const out: FileId[] = [];
  for (const f of files.filter((x) => isTexSource(x.path)).slice(0, MAX_SCANNED)) if (await isDocument(f.path, read)) out.push(f.path);
  return out.sort((a, b) => a.localeCompare(b));
}

export async function detectMainAndEngine(input: DetectInput): Promise<Detection> {
  const warnings: string[] = [];
  const texFiles = input.files.filter((f) => isTexSource(f.path)).map((f) => f.path);
  let main: FileId | null = null;
  let mainSource: MainSource = 'none';
  const standalone = (f: FileId): Promise<boolean> => isDocument(f, input.read);

  // 1. The project file.
  if (input.settings.main !== undefined) {
    const m = path.posix.normalize(input.settings.main);
    if (await input.exists(m)) {
      main = m;
      mainSource = 'toml';
    } else warnings.push(`${PROJECT_FILE} names main = ${JSON.stringify(input.settings.main)}, which is not a file in the project`);
  }

  // 2. The document shown last time, while it is still one.
  if (main === null && input.remembered !== undefined && isTexSource(input.remembered) && (await input.exists(input.remembered)) && (await standalone(input.remembered))) {
    main = input.remembered;
    mainSource = 'remembered';
  }

  // 3. `% !TeX root = …`, the target most files point to.
  if (main === null) {
    const votes = new Map<FileId, number>();
    for (const f of texFiles.slice(0, MAX_SCANNED)) {
      const head = await input.read(f, HEAD_BYTES);
      const target = head === null ? null : magicRoot(head);
      if (target === null) continue;
      const resolved = resolveRoot(f, target);
      if (resolved === null || !(await input.exists(resolved))) {
        warnings.push(`${f}: "% !TeX root = ${target}" does not name a file in the project`);
        continue;
      }
      if (resolved === f) continue;
      votes.set(resolved, (votes.get(resolved) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (best) {
      main = best[0];
      mainSource = 'magic-root';
      if (votes.size > 1) warnings.push(`files name different roots with "% !TeX root"; using ${main}`);
    }
  }

  // 4. A document of its own (LaTeX or plain TeX), by preference when there are several;
  // 5. failing that, a .tex file.
  if (main === null) {
    const documents: FileId[] = [];
    for (const f of texFiles.slice(0, MAX_SCANNED)) if (await standalone(f)) documents.push(f);
    if (documents.length > 0) {
      main = preferCandidate(documents, input.folderName);
      mainSource = documents.length === 1 ? 'documentclass' : 'guess';
    } else if (texFiles.length > 0) {
      main = preferCandidate(texFiles, input.folderName);
      mainSource = 'only-tex';
      if (texFiles.length > 1) warnings.push(`no file looks like a document of its own (one with \\documentclass and \\begin{document}, or plain TeX ending in \\bye); using ${main}`);
    } else {
      // 6. No .tex file at all: a graphics file (docs/21), drawn rather than typeset: the one shown
      // last time, else a MetaPost file, else a Metafont file, else a PostScript file.
      const graphics = input.files.map((f) => f.path).filter((f) => graphicsFileKind(f) !== null);
      const mp = graphics.filter((f) => graphicsFileKind(f) === 'metapost');
      const mf = graphics.filter((f) => graphicsFileKind(f) === 'metafont');
      if (input.remembered !== undefined && graphics.includes(input.remembered)) {
        main = input.remembered;
        mainSource = 'remembered';
      } else if (graphics.length > 0) {
        main = preferCandidate(mp.length > 0 ? mp : mf.length > 0 ? mf : graphics, input.folderName);
        mainSource = 'guess';
      } else warnings.push('no .tex file found in the project');
    }
  }

  const engine = await documentEngine(main, askedEnginesOf(input.settings), input.read, input.needs);
  return { main, mainSource, ...engine, warnings: [...warnings, ...engine.warnings] };
}

/**
 * The engine for the document `main`: what `.texforge.toml` asks for, else from the document
 * (`engineFor`), with what its class and packages need when `needs` can say.
 */
export async function documentEngine(
  main: FileId | null,
  asked: AskedEngines,
  read: DetectInput['read'],
  needs?: PreambleNeeds,
): Promise<Pick<ProjectInfo, 'engine' | 'engineSource' | 'engineFound'> & { warnings: string[] }> {
  const fromToml = asked.project !== undefined || (main !== null && fileEngine(asked, main) !== undefined);
  const body = !fromToml && main !== null ? await read(main, BODY_BYTES) : null;
  const facts = await withNeeds(texFacts(body ?? ''), main, needs);
  const chosen = engineForFile(facts, asked, main);
  const warnings = chosen.unsupported !== null ? [`${main}: "% !TeX program = ${chosen.unsupported}" is not supported (${ASKED_ENGINES.join(', ')}); using ${chosen.engine}`] : [];
  return { ...engineInfo(chosen), warnings };
}

/** The facts with what the preamble's class and packages need (`TexFacts.deep`), when it can matter (`wantsDeep`). */
export async function withNeeds(facts: TexFacts, doc: FileId | null, needs: PreambleNeeds | undefined): Promise<TexFacts> {
  if (!needs || doc === null || !wantsDeep(facts)) return facts;
  return { ...facts, deep: await needs(doc, facts.loads).catch(() => null) };
}
