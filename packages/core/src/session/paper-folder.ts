/**
 * A document in a subfolder of the opened folder is typeset from its own folder, as latexmk -cd,
 * Overleaf and an editor that opened that folder typeset it (docs/03 "A document in a
 * subfolder"): the session's project folder is the main file's folder and its main file the name
 * in it, so that every name the document gives relative to itself is found, by the engine and by
 * BibTeX, biber and makeindex alike. The client keeps the folder it opened.
 *
 * This is the edge between the two: the names in each message are translated on the way in and
 * on the way out, so that neither side sees the other's.
 *
 *   the client's name          the session's name
 *   papers/one/part.tex        part.tex
 *   papers/one/figures/a.png   figures/a.png
 *   shared/refs.bib            ../../shared/refs.bib   (a file outside the project, read with leave)
 *
 * The opened folder is also the second place searched (`searchEnv`), so that a document which
 * names its files from there (`\input{papers/one/part}`) still finds them.
 *
 * A main file at the top of the opened folder is not a case of this: every message goes through
 * as it is.
 */
import * as nodePath from 'node:path';
import type { ClientMessage, Diagnostic, FileChange, FileId, OpenProject, PictureClientMessage, PictureDiagnostic, PictureSessionMessage, SessionContext, SessionHost, SessionMemory, SessionMessage, Structure, TableClientMessage, TableSessionMessage, View } from '@texforge/protocol';
import { realNearest } from '../vfs/outside.ts';

export interface PaperFolder {
  /** The opened folder as the client gave it, and with its links resolved. */
  top: string;
  realTop: string;
  /** The main file's folder within it, '/'-separated. */
  dir: string;
  /** The folder the document is typeset in. */
  root: string;
}

/** The folder of `main` in the opened folder `root`, or null when that folder is the opened one. */
export function paperFolder(root: string, main: FileId): PaperFolder | null {
  if (!nodePath.isAbsolute(root) || nodePath.posix.isAbsolute(main)) return null;
  const dir = nodePath.posix.dirname(nodePath.posix.normalize(main));
  if (dir === '.' || dir === '..' || dir.startsWith('../')) return null;
  return { top: root, realTop: realNearest(root), dir, root: nodePath.join(root, ...dir.split('/')) };
}

const slashed = (p: string): string => p.split(nodePath.sep).join('/');

/** `abs` as a name from the opened folder ('' for the folder), or null when it is not in it. */
function fromTop(p: PaperFolder, abs: string): string | null {
  for (const top of [p.top, p.realTop]) {
    const rel = nodePath.relative(top, abs);
    if (rel !== '..' && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel)) return slashed(rel);
  }
  return null;
}

/** The session's name for a file in the opened folder: from the paper's folder, climbing with `..` to reach the others. */
const fromRoot = (p: PaperFolder, rel: string): FileId => slashed(nodePath.relative(p.root, nodePath.join(p.top, rel)));

/** The client's name for what the session calls `name` (a name from its folder, or a full path). */
export function clientName(p: PaperFolder, name: FileId): FileId {
  if (name === '') return name;
  const abs = nodePath.resolve(p.root, name);
  const rel = fromTop(p, abs);
  if (rel !== null) return rel;
  // outside the opened folder: a full path stays one, a climbing name climbs from the opened folder
  return nodePath.isAbsolute(name) ? name : slashed(nodePath.relative(p.top, abs));
}

/** The session's name for what the client calls `file`. */
export function sessionName(p: PaperFolder, file: FileId): FileId {
  if (file === '') return file;
  const abs = nodePath.resolve(p.top, file);
  const rel = fromTop(p, abs);
  if (rel !== null) return fromRoot(p, rel);
  return nodePath.isAbsolute(file) ? file : slashed(nodePath.relative(p.root, abs));
}

/** The session's name ('../…') for a file outside the paper's folder and inside the opened one, by its full path; else null. */
export function outsideName(p: PaperFolder, path: string): FileId | null {
  const rel = nodePath.isAbsolute(path) ? fromTop(p, path) : null;
  if (rel === null) return null;
  const name = fromRoot(p, rel);
  return name.startsWith('../') ? name : null;
}

/** Whether a session's name is a file that is not in the paper's folder. */
export const isElsewhere = (name: FileId): boolean => name === '..' || name.startsWith('../') || nodePath.isAbsolute(name);

/**
 * kpathsea's variables with the opened folder behind the paper's own (`.`) and before the TeX
 * trees (the empty last element). Nothing for a folder whose path kpathsea would read as more
 * than a name (a `:` separates, `$` and braces are expanded).
 */
export function searchEnv(p: PaperFolder): Record<string, string> {
  if (/[$:{}]/.test(p.top)) return {};
  const path = `.:${p.top}:`;
  return { TEXINPUTS: path, BIBINPUTS: path, BSTINPUTS: path, INDEXSTYLE: path };
}

/** The `open` for the paper's folder: the opened folder may always be read (the user opened it). */
export function openInPaperFolder(p: PaperFolder, m: OpenProject): OpenProject {
  const outside = m.settings.outside;
  return { ...m, root: p.root, main: nodePath.posix.basename(m.main), settings: { ...m.settings, outside: outside === 'any' ? 'any' : [...(outside ?? []), p.top] } };
}

// ---------------------------------------------------------------- where the names are

/** What a field holds: no file name, one, a list of them, a record keyed by them, or fields of its own. */
type Rule = 'keep' | 'name' | 'names' | 'keys' | Table;
type Table = { readonly [field: string]: Rule };
/**
 * Every field of a message, listed: a field or a message added to the protocol does not compile
 * until it is said here whether it names a file.
 */
type Rules<T> = { readonly [K in keyof Required<T>]: Rule };

const DIAGNOSTIC: Rules<Diagnostic> = { severity: 'keep', kind: 'keep', message: 'keep', help: 'keep', terminal: 'keep', file: 'name', treeFile: 'keep', line: 'keep', lineTo: 'keep', version: 'keep', page: 'keep', order: 'keep', fatal: 'keep', needs: 'keep', path: 'keep', package: 'keep', context: 'keep' };
const OUTLINE: Rules<Structure['outline'][number]> = { level: 'keep', title: 'keep', page: 'keep', file: 'name', line: 'keep', elsewhere: 'keep' };
const CURSOR: Rules<NonNullable<View['cursor']>> = { file: 'name', offset: 'keep' };

const TO_SESSION: { readonly [T in ClientMessage['type']]: Rules<Extract<ClientMessage, { type: T }>> } = {
  // `open` and `files` are more than names (openInPaperFolder, toSession)
  open: { type: 'keep', root: 'keep', main: 'keep', engine: 'keep', settings: 'keep' },
  files: { type: 'keep', changes: 'keep' },
  disk: { type: 'keep', files: 'names' },
  view: { type: 'keep', pages: 'keep', cursor: CURSOR, follow: 'keep' },
  settle: { type: 'keep' },
  forward: { type: 'keep', file: 'name', offset: 'keep', id: 'keep' },
  inverse: { type: 'keep', page: 'keep', x: 'keep', y: 'keep', id: 'keep' },
  export: { type: 'keep', to: 'keep', engine: 'keep', id: 'keep' },
  resource: { type: 'keep', objects: 'keep' },
  'clear-cache': { type: 'keep' },
  definition: { type: 'keep', name: 'keep', id: 'keep' },
};

const TO_CLIENT: { readonly [T in SessionMessage['type']]: Rules<Extract<SessionMessage, { type: T }>> } = {
  page: { type: 'keep', index: 'keep', epoch: 'keep', label: 'keep', box: 'keep', output: 'keep', versions: 'keys', provisional: 'keep' },
  // (the bibliography's files among them keep the job's names, as its .aux names them)
  resources: { type: 'keep', epoch: 'keep', objects: 'keep' },
  invalidated: { type: 'keep', epoch: 'keep', from: 'keep', total: 'keep' },
  sync: { type: 'keep', index: 'keep', epoch: 'keep', records: 'keep', files: 'names' },
  diagnostics: { type: 'keep', epoch: 'keep', from: 'keep', items: DIAGNOSTIC },
  status: { type: 'keep', phase: 'keep', epoch: 'keep', current: 'keep', total: 'keep', detail: 'keep', ms: 'keep' },
  structure: { type: 'keep', outline: OUTLINE, labels: 'keep', citations: 'keep', inputs: 'names' },
  destinations: { type: 'keep', epoch: 'keep', names: 'keep' },
  names: { type: 'keep', engine: 'keep', names: 'keep', internal: 'keep' },
  forward: { type: 'keep', id: 'keep', hits: 'keep' },
  inverse: { type: 'keep', id: 'keep', file: 'name', line: 'keep', column: 'keep', version: 'keep', elsewhere: 'keep' },
  export: { type: 'keep', id: 'keep', ok: 'keep', path: 'keep', diagnostics: DIAGNOSTIC },
  definition: { type: 'keep', id: 'keep', name: 'keep', definition: 'keep' },
};

/** `value` with its file names changed by `name`; `value` itself when it has none. */
function renamed<T>(value: T, rules: Table, name: (file: FileId) => FileId): T {
  let out: Record<string, unknown> | null = null;
  for (const [field, rule] of Object.entries(rules)) {
    const v = (value as Record<string, unknown>)[field];
    if (rule === 'keep' || v === undefined || v === null) continue;
    out ??= { ...(value as Record<string, unknown>) };
    if (rule === 'name') out[field] = name(v as FileId);
    else if (rule === 'names') out[field] = (v as FileId[]).map(name);
    else if (rule === 'keys') out[field] = Object.fromEntries(Object.entries(v as Record<FileId, unknown>).map(([file, x]) => [name(file), x]));
    else out[field] = Array.isArray(v) ? v.map((each) => renamed(each, rule, name)) : renamed(v, rule, name);
  }
  return (out ?? value) as T;
}

/** A client's message as the session gets it. */
export function toSession(p: PaperFolder, m: ClientMessage): ClientMessage[] {
  if (m.type === 'open') return [openInPaperFolder(p, m)];
  if (m.type === 'files') {
    const own: FileChange[] = [];
    const elsewhere: FileId[] = [];
    for (const c of m.changes) {
      const file = sessionName(p, c.file);
      if (isElsewhere(file)) elsewhere.push(file);
      else own.push({ ...c, file });
    }
    const out: ClientMessage[] = [];
    if (own.length > 0) out.push({ ...m, changes: own });
    // A file outside the paper's folder is read as it is saved: what the client holds of it is
    // not applied (the client saves as the user types), only looked at again.
    if (elsewhere.length > 0) out.push({ type: 'disk', files: elsewhere });
    return out;
  }
  return [renamed(m, TO_SESSION[m.type], (file) => sessionName(p, file))];
}

/** A session's message as the client gets it. */
export function toClient(p: PaperFolder, m: SessionMessage): SessionMessage {
  return renamed(m, TO_CLIENT[m.type], (file) => clientName(p, file));
}

// ---------------------------------------------------------------- sessions derived from it

type FromWindow = PictureClientMessage | TableClientMessage;
type ToWindow = PictureSessionMessage | TableSessionMessage;

/** A picture's or a table's diagnostic (`at`: in the window's text or in the paper). */
const PLACED: Rules<PictureDiagnostic> = { ...DIAGNOSTIC, at: 'keep' };

const FROM_WINDOW: { readonly [T in FromWindow['type']]: Rules<Extract<FromWindow, { type: T }>> } = {
  'picture-open': { type: 'keep', file: 'name', version: 'keep', from: 'keep', to: 'keep', at: 'keep', slide: 'keep' },
  'picture-text': { type: 'keep', id: 'keep', text: 'keep', slide: 'keep', files: { file: 'name', text: 'keep' }, preamble: 'keep' },
  'picture-view': { type: 'keep', visible: 'keep' },
  'table-open': { type: 'keep', file: 'name', version: 'keep', from: 'keep', to: 'keep' },
  'table-text': { type: 'keep', id: 'keep', text: 'keep', table: 'keep', packages: 'keep' },
  'table-view': { type: 'keep', visible: 'keep' },
  resource: { type: 'keep', objects: 'keep' },
};

const TO_WINDOW: { readonly [T in ToWindow['type']]: Rules<Extract<ToWindow, { type: T }>> } = {
  'picture-link': { type: 'keep', state: 'keep', file: 'name', version: 'keep', from: 'keep', to: 'keep', text: 'keep' },
  picture: { type: 'keep', id: 'keep', epoch: 'keep', outcome: 'keep', capture: 'keep', box: 'keep', diagnostics: PLACED, ms: 'keep', slides: 'keep' },
  'picture-slides': { type: 'keep', id: 'keep', epoch: 'keep', slides: 'keep' },
  'table-link': { type: 'keep', state: 'keep', file: 'name', version: 'keep', from: 'keep', to: 'keep', text: 'keep' },
  table: { type: 'keep', id: 'keep', epoch: 'keep', outcome: 'keep', pages: 'keep', long: 'keep', boxes: 'keep', sync: 'keep', tag: 'keep', line: 'keep', diagnostics: PLACED, format: 'keep', ms: 'keep' },
};

/** `m` with its file names changed by `name`; one of no known form as it is (the session refuses it). */
function translated(m: unknown, rules: Readonly<Record<string, Table>>, name: (file: FileId) => FileId): unknown {
  const type = (m as { type?: unknown } | null)?.type;
  if (typeof type !== 'string' || !Object.hasOwn(rules, type)) return m;
  try {
    return renamed(m, rules[type]!, name);
  } catch {
    return m;
  }
}

// ---------------------------------------------------------------- the session

/** What makes the session once `open` has named the main file; `paper`: its folder, or null for one at the top. */
export type PaperSessionMaker<S> = (context: SessionContext, paper: PaperFolder | null, open: OpenProject) => S;

/**
 * A session for one document of an opened folder, made at its `open`: what every host of sessions
 * uses (the application's core process, the MCP server, `tf`). Messages before `open` wait for it.
 */
export class PaperSession<S extends SessionHost & { diskChanged?(files: readonly FileId[]): number }> implements SessionHost {
  readonly #context: SessionContext;
  readonly #make: PaperSessionMaker<S>;
  readonly #waiting: ClientMessage[] = [];
  #session: S | null = null;
  #paper: PaperFolder | null = null;

  constructor(context: SessionContext, make: PaperSessionMaker<S>) {
    this.#context = context;
    this.#make = make;
  }

  /** The session made, once `open` has come (tests, `tf`). */
  get session(): S | null {
    return this.#session;
  }

  receive(m: ClientMessage): void {
    if (!this.#session) {
      if (m.type !== 'open') return void this.#waiting.push(m);
      const paper = paperFolder(m.root, m.main);
      const client = this.#context;
      this.#paper = paper;
      this.#session = this.#make(paper ? { cacheDir: client.cacheDir, emit: (x, transfer) => client.emit(toClient(paper, x), transfer) } : client, paper, m);
      this.#session.receive(paper ? openInPaperFolder(paper, m) : m);
      for (const w of this.#waiting.splice(0)) this.receive(w);
    } else if (this.#paper && m.type !== 'open') {
      for (const x of toSession(this.#paper, m)) this.#session.receive(x);
    } else this.#session.receive(m);
  }

  /** `Session.diskChanged`, by the client's names. */
  diskChanged(files: readonly FileId[]): number {
    const p = this.#paper;
    return this.#session?.diskChanged?.(p ? files.map((f) => sessionName(p, f)) : files) ?? 0;
  }

  /**
   * A session derived from the one made (a picture's or a table's, core picture/ and table/): it
   * names files as that one does, its window as the client does. `make` makes it with a context
   * that changes the names on the way out; what the window sends is changed on the way in. Null
   * before `open`.
   */
  derive(context: SessionContext, make: (context: SessionContext, session: S) => SessionHost): SessionHost | null {
    const session = this.#session;
    const p = this.#paper;
    if (!session) return null;
    if (!p) return make(context, session);
    const out: Readonly<Record<string, Table>> = { ...TO_CLIENT, ...TO_WINDOW };
    const inner = make({ cacheDir: context.cacheDir, emit: (m, transfer) => context.emit(translated(m, out, (f) => clientName(p, f)) as SessionMessage, transfer) }, session);
    return {
      receive: (m) => inner.receive(translated(m, FROM_WINDOW, (f) => sessionName(p, f)) as ClientMessage),
      dispose: () => inner.dispose(),
      memory: () => inner.memory?.() ?? { engine: 0, checkpoints: 0 },
    };
  }

  dispose(): void | Promise<void> {
    return this.#session?.dispose();
  }

  memory(): SessionMemory {
    return this.#session?.memory?.() ?? { engine: 0, checkpoints: 0 };
  }
}
