/**
 * Engines a run asked for (shared/engine-fallback.ts), remembered per project and document, so
 * that a document pdfTeX stopped on, its engine chosen automatically, starts with the engine it
 * asked for in the next window too, instead of failing and switching again each time (docs/11
 * §5). The app's own state, `run-engines.json` beside the user settings, keyed by the project
 * folder's real path: nothing is written into the project, whose `.texforge.toml` is the user's.
 *
 * The window decides when one is used and when it is forgotten (renderer/shell.ts `#afterRuns`):
 * used while the engine would otherwise be chosen automatically as pdfTeX and the document's
 * preamble is as it was (`RunSwitch.preamble`); forgotten when the user names an engine for the
 * document, or the preamble has changed. A rename in the file list moves an entry, a move to the
 * Trash drops it (windows.ts `#followMove`).
 */

import fs from 'node:fs';
import path from 'node:path';

import { projectKey } from '@texforge/texdist';

import type { FileId } from '@texforge/protocol';
import type { RunSwitch } from '../shared/api.ts';
import { isUnder, movedPath } from '../shared/file-names.ts';
import { engineKey, pathKey } from '../shared/standalone.ts';

export const RUN_ENGINES_FILE = 'run-engines.json';
const MAX_PROJECTS = 200;
const MAX_FILES = 200;

type Files = Record<FileId, RunSwitch>;
interface Stored {
  version: 1;
  projects: Record<string, { at: number; files: Files }>;
}

/** A `RunSwitch` from the window or the file, checked; null if it is not one. */
export function runSwitchOf(raw: unknown): RunSwitch | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.engine !== 'lualatex' && r.engine !== 'xelatex') return null;
  if (typeof r.found !== 'string' || r.found.length === 0 || r.found.length > 80 || /[\u0000-\u001f\u007f]/.test(r.found)) return null;
  if (typeof r.preamble !== 'string' || !/^[0-9a-f]{8,32}$/.test(r.preamble)) return null;
  return { engine: r.engine, found: r.found, preamble: r.preamble };
}

/** A document's path as a key: an `[engines]` key's rules (a `.tex` file in the project, `./` out); null if it is not one. */
export function runFileOf(raw: unknown): FileId | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) return null;
  const k = engineKey(raw);
  return k.ok ? k.file : null;
}

export class RunEngineStore {
  readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, RUN_ENGINES_FILE);
  }

  #read(): Stored {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Stored>;
      const projects: Stored['projects'] = {};
      for (const [root, p] of Object.entries(raw.projects ?? {})) {
        if (!path.isAbsolute(root) || !p || typeof p !== 'object') continue;
        const files: Files = {};
        for (const [f, s] of Object.entries((p as { files?: unknown }).files ?? {})) {
          const file = runFileOf(f);
          const sw = runSwitchOf(s);
          if (file && sw) files[file] = sw;
        }
        if (Object.keys(files).length > 0) projects[root] = { at: typeof p.at === 'number' ? p.at : 0, files };
      }
      return { version: 1, projects };
    } catch {
      return { version: 1, projects: {} };
    }
  }

  #write(s: Stored): void {
    // the most recently changed projects only
    const keys = Object.keys(s.projects).sort((a, b) => s.projects[b]!.at - s.projects[a]!.at);
    for (const k of keys.slice(MAX_PROJECTS)) delete s.projects[k];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** The project's remembered switches, by document. */
  get(root: string): Files {
    return { ...this.#read().projects[projectKey(root)]?.files };
  }

  /** Remember `run` for the document `file`, or forget it (null). The project's switches now. */
  set(root: string, file: FileId, run: RunSwitch | null): Files {
    return this.#change(root, (files) => {
      const k = pathKey(file);
      for (const f of Object.keys(files)) if (pathKey(f) === k) delete files[f];
      if (run) files[file] = run;
    });
  }

  /** The entry `from` was renamed `to` in the file list: switches of documents in it follow. */
  move(root: string, from: FileId, to: FileId): Files {
    return this.#change(root, (files) => {
      for (const f of Object.keys(files)) {
        const next = movedPath(f, from, to);
        if (next === null || next === f) continue;
        files[next] = files[f]!;
        delete files[f];
      }
    });
  }

  /** The entry was moved to the Trash: switches of documents in it go. */
  drop(root: string, entry: FileId): Files {
    return this.#change(root, (files) => {
      for (const f of Object.keys(files)) if (isUnder(f, entry)) delete files[f];
    });
  }

  #change(root: string, change: (files: Files) => void): Files {
    const s = this.#read();
    const key = projectKey(root);
    const files: Files = { ...s.projects[key]?.files };
    const before = JSON.stringify(files);
    change(files);
    if (JSON.stringify(files) === before) return files;
    const names = Object.keys(files);
    for (const f of names.slice(0, Math.max(0, names.length - MAX_FILES))) delete files[f];
    if (Object.keys(files).length === 0) delete s.projects[key];
    else s.projects[key] = { at: Date.now(), files };
    this.#write(s);
    return files;
  }
}
