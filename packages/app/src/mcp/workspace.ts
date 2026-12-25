/**
 * The project the MCP server works on (docs/23-mcp.md §3): one folder, given on the command line
 * and never changed. What it may read is confined to that folder by real path; what the project is
 * allowed (files outside it, programs) is read from the user's TeXforge settings and grants as
 * the window reads them, and never written. The documents are typeset by sessions of their own
 * (doc-session.ts), one per document asked about, and a snippet session for `render_snippet`.
 *
 * Nothing here writes into the project: TikZ's figures stay in memory, the session's outputs stay
 * in its virtual file system, the snippet is a buffer that never reaches the disk, and no program
 * installed on the computer is started (native shell escape and the installed biber are off,
 * whatever the grants say).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { SessionResources } from '@texforge/core';
import type { BuildSettings, DocumentEngine, FileId } from '@texforge/protocol';
import { FileGrantStore, findTexLive, nodeHost, projectKey } from '@texforge/texdist';

import type { FileEntry, ProjectInfo } from '../shared/api.ts';
import { engineForFile, texFacts } from '../shared/standalone.ts';
import { engineScanner } from '../main/engine-scan.ts';
import { listProjectFiles } from '../main/files.ts';
import { withNeeds } from '../main/main-file.ts';
import { PathRefused, resolveInside, resolveRoot, setLinkPolicy, toFileId } from '../main/paths.ts';
import { loadProject } from '../main/project.ts';
import { DocSession, abortable, docKey, type Outcome } from './doc-session.ts';

/** Documents kept typeset at once (each holds an engine); the least recently used goes first. */
export const MAX_DOCS = 3;
/** The most files listed, and the depth walked. */
export const LIST_LIMIT = 5000;
/** The largest file read whole (bytes). */
export const READ_LIMIT = 4 << 20;

export interface WorkspaceOptions {
  /** The project folder as given (resolved to its real path). */
  root: string;
  /** TeXforge's user settings folder (settings.json, the grants, the windows' view): read only. Null: none. */
  userData: string | null;
  /** TeXforge's data folder (formats, font caches), shared with the app through its preparation locks. */
  dataDir: string;
  resources: SessionResources;
  log(line: string): void;
}

/** What the user's settings and grants allow this project, as the window would open it. */
export interface Allowed {
  /** BuildSettings.outside: anything (`outsideFiles: allow`) or the granted paths (`ask`). */
  outside: string[] | 'any';
  /** The user has allowed the project to run programs (reported; the server never runs them). */
  programs: boolean;
  /** The lint's settings (`lint` in settings.json). */
  lint: { chktex: boolean; warnings: string };
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The document the window showed last in the project at `root` (settings.json `projectMain`, main/settings.ts), if any. */
function rememberedMain(userData: string | null, root: string): FileId | undefined {
  const main = userData ? (readJson(path.join(userData, 'settings.json'))?.projectMain as Record<string, unknown> | undefined)?.[root] : undefined;
  return typeof main === 'string' ? main : undefined;
}

/** The settings and grants of `userData` for the project at `root` (read only; main/outside.ts and programs.ts write them). */
export function readAllowed(userData: string | null, root: string): Allowed {
  if (!userData) return { outside: 'any', programs: false, lint: { chktex: true, warnings: '' } };
  const settings = readJson(path.join(userData, 'settings.json')) ?? {};
  const lint = (settings.lint ?? {}) as Record<string, unknown>;
  return {
    outside: settings.outsideFiles === 'ask' ? grantedOutside(userData, root) : 'any',
    programs: new FileGrantStore(userData).isGranted(root),
    lint: { chktex: lint.chktex !== false, warnings: typeof lint.warnings === 'string' ? lint.warnings : '' },
  };
}

/** The files and folders outside the project the user has allowed it, whatever `outsideFiles` says (none without `userData`). */
export function grantedOutside(userData: string | null, root: string): string[] {
  const grants = userData ? readJson(path.join(userData, 'outside-grants.json')) : null;
  const list = (grants?.projects as Record<string, unknown> | undefined)?.[projectKey(root)];
  const paths = new Set<string>();
  if (Array.isArray(list)) {
    for (const g of list as Array<Record<string, unknown>>) {
      if (!g || typeof g.path !== 'string' || !path.isAbsolute(g.path) || (g.kind !== 'file' && g.kind !== 'folder')) continue;
      paths.add(g.path);
      if (typeof g.real === 'string' && path.isAbsolute(g.real)) paths.add(g.real);
    }
  }
  return [...paths];
}

/**
 * The build settings the server typesets with: the window's (effectiveBuild), less what would
 * write into the project or start a program: figures in memory, shell escape at most `restricted`,
 * TeXforge's own biber, no native programs. Notes say what was changed.
 */
export function serverBuild(build: BuildSettings): { build: BuildSettings; notes: string[] } {
  const notes: string[] = [];
  const out: BuildSettings = { ...build, figures: 'memory', nativePrograms: false };
  if (out.shellEscape === 'full') {
    out.shellEscape = 'restricted';
    notes.push('The project asks for full shell escape; the MCP server never starts programs installed on the computer, so it typesets with restricted shell escape (TeX Live’s list, run inside TeXforge).');
  }
  if (out.biber === 'native') {
    delete out.biber;
    notes.push('The project asks for the biber installed on the computer; the MCP server uses TeXforge’s own biber.');
  }
  return { build: out, notes };
}

interface Docs {
  doc: DocSession;
  /** The files as last told to this session: path → size and time. */
  stamps: Map<FileId, string>;
  used: number;
}

export class Workspace {
  readonly root: string;
  readonly options: WorkspaceOptions;
  readonly #docs = new Map<string, Docs>();
  readonly cacheDir: string;
  #closed = false;

  private constructor(root: string, o: WorkspaceOptions) {
    this.root = root;
    this.options = o;
    // the sessions' cache folder: TeXforge's own, per process, removed at the end (never the project)
    this.cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-mcp-'));
  }

  static async open(o: WorkspaceOptions): Promise<Workspace> {
    // Path arguments, and the listing, stay inside the folder by real path: a link out of it is
    // neither listed nor followed (the window's `outsideFiles: ask`). The session's own reads
    // follow the project's settings (BuildSettings.outside), as in the window.
    setLinkPolicy('confine');
    const root = await resolveRoot(path.resolve(o.root));
    engineScanner.configure({ dataDir: o.dataDir });
    return new Workspace(root, o);
  }

  allowed(): Allowed {
    return readAllowed(this.options.userData, this.root);
  }

  /** The project as the window would open it now (re-read every time: `.texforge.toml` may have changed). */
  async project(): Promise<ProjectInfo> {
    const allowed = this.allowed();
    // (with the document the window showed last: a tool that names none then works on that one)
    return loadProject(this.root, { programs: () => allowed.programs, outside: () => allowed.outside, figures: () => false, remembered: (root) => rememberedMain(this.options.userData, root) });
  }

  /** The project's files: the window's file list (dot folders left out; links that lead out not listed). */
  async files(limit = LIST_LIMIT): Promise<FileEntry[]> {
    return listProjectFiles(this.root, limit);
  }

  /** A project-relative path, confined to the project by real path: its real path and FileId. Throws a refusal in words. */
  async resolve(rel: string, options: { allowMissing?: boolean } = {}): Promise<{ abs: string; id: FileId }> {
    try {
      const abs = await resolveInside(this.root, rel.replace(/^\.\//, ''), { links: 'confine', ...(options.allowMissing ? { allowMissing: true } : {}) });
      return { abs, id: toFileId(this.root, abs) };
    } catch (e) {
      if (e instanceof PathRefused) {
        const why: Record<string, string> = {
          invalid: 'is not a path TeXforge accepts',
          absolute: 'is absolute: give a path inside the project, relative to its folder',
          escapes: 'leads out of the project folder',
          symlink: 'leads out of the project folder through a symbolic link',
          missing: 'does not exist',
        };
        throw new Error(`${JSON.stringify(rel.slice(0, 200))} ${why[e.reason] ?? 'was refused'}.`);
      }
      throw e;
    }
  }

  /** The TeX installation the sessions would use, in words, found without running anything. */
  installation(): string {
    try {
      const d = findTexLive(nodeHost({ allowRun: false }));
      if (d.kind === 'texlive') return `TeX Live at ${d.texlive.root}`;
      if (d.kind === 'miktex') return `MiKTeX at ${d.miktex.installRoot}`;
      if (d.kind === 'settings-tree') return `the tree named in TeXforge’s settings (${d.path})`;
      return 'none found: TeXforge’s own small tree';
    } catch (e) {
      return `not found (${(e as Error).message})`;
    }
  }

  /**
   * The document to work on: `document` (a project file that is a document of its own), else the
   * project's main document. Its session is made if there is none for its engine and settings.
   */
  async document(document?: string): Promise<{ doc: DocSession; info: ProjectInfo; main: FileId; engine: DocumentEngine; engineSource: string; notes: string[] }> {
    if (this.#closed) throw new Error('the server is closing');
    const info = await this.project();
    let main: FileId;
    let engine: DocumentEngine;
    let engineSource: string;
    if (document !== undefined) {
      const { abs, id } = await this.resolve(document);
      if (!/\.(tex|ltx|latex|dtx)$/i.test(id)) throw new Error(`${id} is not a TeX document (.tex).`);
      const text = (await fs.promises.readFile(abs)).subarray(0, 512 * 1024).toString('utf8');
      const facts = texFacts(text);
      if (facts.kind === 'part') throw new Error(`${id} is not a document of its own (no \\documentclass … \\begin{document}, \\bye or ConTeXt's \\starttext)${facts.root ? `; its % !TeX root names ${facts.root}` : ''}. Typeset the document that includes it.`);
      if (id === info.main) {
        main = id;
        engine = info.engine;
        engineSource = info.engineSource;
      } else {
        // (with what its class and packages need, read from its own folder, as for the main one)
        const read = await withNeeds(facts, id, (doc, loads) => engineScanner.needs(this.root, doc, loads));
        const choice = engineForFile(read, info.askedEngines, id);
        main = id;
        engine = facts.kind === 'context' ? 'context' : choice.engine;
        engineSource = facts.kind === 'context' ? 'context' : choice.source;
      }
    } else {
      if (!info.main) throw new Error(`The project has no main document TeXforge can find${info.warnings.length ? ` (${info.warnings.join('; ')})` : ''}. Name one with "document", or set [project] main in .texforge.toml.`);
      main = info.main;
      engine = info.engine;
      engineSource = info.engineSource;
    }
    const { build, notes } = serverBuild(info.build);
    const key = docKey(main, engine, build);
    let d = this.#docs.get(key);
    if (!d) {
      // the same document with other settings or engine: the old session goes
      for (const [k, x] of this.#docs) {
        if (x.doc.options.main === main) {
          x.doc.dispose();
          this.#docs.delete(k);
        }
      }
      while (this.#docs.size >= MAX_DOCS) {
        const [k, x] = [...this.#docs].sort((a, b) => a[1].used - b[1].used)[0]!;
        x.doc.dispose();
        this.#docs.delete(k);
      }
      const stamps = await this.#stamps();
      d = { doc: new DocSession({ root: this.root, main, engine, build, resources: this.options.resources, cacheDir: this.cacheDir, log: this.options.log }), stamps, used: 0 };
      this.#docs.set(key, d);
    }
    d.used = performance.now();
    return { doc: d.doc, info, main, engine, engineSource, notes: [...notes, ...info.warnings] };
  }

  async #stamps(): Promise<Map<FileId, string>> {
    const out = new Map<FileId, string>();
    for (const f of await this.files()) {
      try {
        const st = await fs.promises.stat(path.join(this.root, ...f.path.split('/')));
        out.set(f.path, `${st.size}:${st.mtimeMs}:${st.ino}`);
      } catch {
        // gone meanwhile
      }
    }
    return out;
  }

  /** Tells a document's session which files changed on disk since it was last told. How many it found changed. */
  async sync(doc: DocSession): Promise<number> {
    const d = [...this.#docs.values()].find((x) => x.doc === doc);
    if (!d) return 0;
    const now = await this.#stamps();
    const changed: FileId[] = [];
    for (const [f, s] of now) if (d.stamps.get(f) !== s) changed.push(f);
    for (const f of d.stamps.keys()) if (!now.has(f)) changed.push(f);
    d.stamps = now;
    return doc.filesChanged(changed);
  }

  /** Brings a document up to date with the disk and waits for its run to end (or the time limit). */
  async current(doc: DocSession, timeoutMs: number, signal: AbortSignal): Promise<{ outcome: Outcome; changed: number; ms: number }> {
    const t0 = performance.now();
    const changed = await this.sync(doc);
    const outcome = await doc.rest(changed > 0, timeoutMs, signal);
    return { outcome, changed, ms: performance.now() - t0 };
  }

  /** The session that is not a document of the project (render_snippet's), and what it was made for. */
  #extra: { key: string; doc: DocSession } | null = null;

  /**
   * A session of the workspace's own (render_snippet): the one there is when it was made for `key`
   * and `fits`, else one made by `make`, the one before it gone. `sync` does not tell it of the
   * disk: its caller has it look again at what it read (`DocSession.lookAgain`).
   */
  extra(key: string, make: () => DocSession, fits: (doc: DocSession) => boolean): DocSession {
    if (this.#closed) throw new Error('the server is closing');
    const held = this.#extra;
    if (held && held.key === key && !held.doc.broken && fits(held.doc)) return held.doc;
    held?.doc.dispose();
    this.#extra = null;
    const doc = make();
    this.#extra = { key, doc };
    return doc;
  }

  /** The end of the turn of the last `inTurn` call. */
  #turn: Promise<void> = Promise.resolve();

  /**
   * Runs `use` after those asked for before it (render_snippet: its session holds one text at a
   * time, and each answer is to be about its own). null: `signal` stopped the call while it
   * waited, and `use` was not run.
   */
  async inTurn<T>(signal: AbortSignal, use: () => Promise<T>): Promise<T | null> {
    const before = this.#turn;
    let done!: () => void;
    this.#turn = new Promise<void>((resolve) => (done = resolve));
    await Promise.race([before, abortable(signal)]);
    if (signal.aborted) {
      // (the one after still waits for the one before)
      void before.then(done);
      return null;
    }
    try {
      return await use();
    } finally {
      done();
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const d of this.#docs.values()) d.doc.dispose();
    this.#docs.clear();
    this.#extra?.doc.dispose();
    this.#extra = null;
    fs.rmSync(this.cacheDir, { recursive: true, force: true });
  }
}
