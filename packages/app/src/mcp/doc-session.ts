/**
 * One document typeset for the MCP server (docs/23-mcp.md §3): a core session on the project
 * folder, without a window, and what a client keeps of its messages: the pages and their shared
 * objects, the sync records, the diagnostics, the status, the structure. The session reads the
 * project from disk; the server tells it which files to look at again before each answer
 * (`Session.diskChanged`; a snippet's session looks again at what it read, `lookAgain`), so that
 * an answer is about the files as they are now.
 */

import { createSession, PaperSession, sync as syncSearch, type Session, type SessionResources, type vfs } from '@texforge/core';
import { assemblePage, MissingObjectError, ResourceStore, type PdfObjectsOutput } from '@texforge/preview';
import type { BuildSettings, Diagnostic, DocumentEngine, FileId, Page, PdfObject, SessionMessage, Status, Structure } from '@texforge/protocol';

export interface DocOptions {
  root: string;
  main: FileId;
  engine: DocumentEngine;
  build: BuildSettings;
  resources: SessionResources;
  /** The session's cache folder: TeXforge's own (never the project). */
  cacheDir: string;
  /** What this session may read, when it is more than the build settings say (own-reading.ts). */
  outsideAccess?: typeof vfs.OutsideAccess;
  log?: (line: string) => void;
}

export type Outcome = 'settled' | 'failed' | 'timeout' | 'cancelled';

interface SyncPage {
  epoch: number;
  records: Float32Array;
  files: FileId[];
}

export const abortable = (signal: AbortSignal): Promise<'cancelled'> => new Promise((r) => (signal.aborted ? r('cancelled') : signal.addEventListener('abort', () => r('cancelled'), { once: true })));

/** How long a run's end is watched for another run beginning at once (ms). */
export const REST_GRACE_MS = 250;

/** A status after which no run comes: the session could not be opened, or its loop failed (core session.ts `#fail`, `#crash`). */
const noMore = (s: Status): boolean => s.phase === 'failed' && (s.epoch === 0 || s.detail === 'internal error');

/** What LaTeX, its packages and the tools write under the job's name, and write anew in each run. */
const JOB_FILE = /^(\.(aux|toc|lof|lot|lol|loa|loe|out|log|nav|snm|vrb|tdo|idx|ilg|ind|glo|glg|gls|ist|acn|acr|alg|nlo|nls|bcf|run\.xml|blg|bbl|brf|synctex|synctex\.gz|fls|fdb_latexmk|pdf|dvi|xdv|ps)|-blx\.bib|-figure\d+\.\w+)$/;

export class DocSession {
  readonly options: DocOptions;
  /** The session; for a document in a subfolder of the project, rooted there (core session/paper-folder.ts). */
  readonly session: PaperSession<Session>;
  readonly pages = new Map<number, Page>();
  readonly syncs = new Map<number, SyncPage>();
  readonly #objects = new ResourceStore();
  epoch = 0;
  total: number | undefined;
  status: Status | null = null;
  diagnostics: Diagnostic[] = [];
  structure: Structure | null = null;
  /** A run has ended (settled or failed) at least once. */
  ended = false;
  readonly opened = performance.now();
  #statusWaiters: Array<(s: Status) => void> = [];
  #resourceWaiters: Array<(objects: PdfObject[]) => void> = [];
  #disposed = false;

  constructor(o: DocOptions) {
    this.options = o;
    this.session = new PaperSession<Session>(
      { emit: (m) => this.#receive(m), cacheDir: o.cacheDir },
      // TikZ's figures are made before the run goes on, as `tf` does: a settled page has its pictures.
      (context, paper) => createSession(context, { resources: o.resources, figureMode: 'wait', diskGather: { quietMs: 10, waitMs: 100 }, ...(paper ? { paper } : {}), ...(o.outsideAccess ? { outsideAccess: o.outsideAccess } : {}) }),
    );
    this.session.receive({ type: 'open', root: o.root, main: o.main, engine: o.engine, settings: o.build });
  }

  get key(): string {
    return docKey(this.options.main, this.options.engine, this.options.build);
  }

  #receive(m: SessionMessage): void {
    if (this.#disposed) return;
    switch (m.type) {
      case 'page':
        this.pages.set(m.index, m);
        break;
      case 'resources': {
        const pdf = m.objects.filter((o) => o.num >= 0);
        if (pdf.length > 0) this.#objects.add(m.epoch, pdf);
        for (const w of this.#resourceWaiters.splice(0)) w(m.objects);
        break;
      }
      case 'invalidated':
        this.epoch = Math.max(this.epoch, m.epoch);
        if (m.total !== undefined) this.#truncate(m.total);
        break;
      case 'sync':
        this.syncs.set(m.index, { epoch: m.epoch, records: m.records, files: m.files });
        break;
      case 'diagnostics':
        // `from`: every diagnostic at or after this position in run order is replaced (0: all)
        this.diagnostics = m.from === 0 ? [...m.items] : [...this.diagnostics.filter((d) => d.order !== undefined && d.order < m.from), ...m.items];
        break;
      case 'status':
        this.status = m;
        this.epoch = Math.max(this.epoch, m.epoch);
        if (m.total !== undefined && (m.phase === 'settled' || m.phase === 'failed')) this.#truncate(m.total);
        if (m.phase === 'settled' || m.phase === 'failed') this.ended = true;
        for (const w of this.#statusWaiters.splice(0)) w(m);
        break;
      case 'structure':
        this.structure = m;
        break;
      default:
        break;
    }
  }

  #truncate(total: number): void {
    this.total = total;
    for (const i of [...this.pages.keys()]) if (i >= total) this.pages.delete(i);
    for (const i of [...this.syncs.keys()]) if (i >= total) this.syncs.delete(i);
  }

  /** Project files that may have changed on disk: those the document read are looked at again. How many differed. */
  filesChanged(files: readonly FileId[]): number {
    if (this.#disposed || files.length === 0) return 0;
    try {
      return this.session.diskChanged(files);
    } catch (e) {
      this.options.log?.(`diskChanged: ${(e as Error).message}`);
      return 0;
    }
  }

  /** A change the session has received and not taken up: its status is of a run without it. */
  get #queued(): boolean {
    return !this.broken && (this.session.session?.conductor?.pendingChanges ?? 0) > 0;
  }

  /** The phase now: still working, or at rest after a run. */
  get busy(): boolean {
    const p = this.status?.phase;
    return this.#queued || !this.ended || p === undefined || p === 'booting' || p === 'typesetting' || p === 'settling' || p === 'installing';
  }

  /** Nothing more will come from it: it could not be opened, or its loop failed. */
  get broken(): boolean {
    return this.#disposed || (this.status !== null && noMore(this.status));
  }

  /**
   * Waits until a run has ended: the next `settled` or `failed` when `changed` (a change was just
   * made) or the session is busy, else at once.
   *
   * `since`, with `changed`: the epoch the session was at when the change was made. Only the end of
   * a run of a later one counts then, and one that came before this was asked counts too: a warm
   * session typesets a change in less time than a look at the disk can take, and an end that was
   * not listened for does not come again.
   */
  async rest(changed: boolean, timeoutMs: number, signal: AbortSignal, since?: number): Promise<Outcome> {
    if (!changed && !this.busy) return this.status?.phase === 'failed' ? 'failed' : 'settled';
    const after = changed ? since : undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let grace: ReturnType<typeof setTimeout> | null = null;
    // the end that the grace waits on
    let over: Outcome | null = null;
    let waiter: ((s: Status) => void) | null = null;
    const ended = new Promise<Outcome>((resolve) => {
      // A run that ends may be one begun before the change reached the session (a change sent
      // while the session was still preparing): if another run starts at once, wait for it too.
      const heard = (s: Status): void => {
        if (grace) clearTimeout(grace);
        grace = null;
        over = null;
        if ((s.phase !== 'settled' && s.phase !== 'failed') || (after !== undefined && s.epoch <= after && !noMore(s))) return;
        const end = s.phase;
        over = end;
        // (not the end while a change is still queued: a new session's first run can be over
        // before it has taken up the text it was sent, and the next begins when it has)
        const settle = (): void => {
          if (this.#queued) grace = setTimeout(settle, REST_GRACE_MS);
          else resolve(end);
        };
        grace = setTimeout(settle, REST_GRACE_MS);
      };
      waiter = (s: Status) => {
        this.#statusWaiters.push(waiter!);
        heard(s);
      };
      this.#statusWaiters.push(waiter);
      if (after !== undefined && this.status) heard(this.status);
    });
    const timeout = new Promise<Outcome>((r) => (timer = setTimeout(() => r(this.#queued ? 'timeout' : (over ?? 'timeout')), timeoutMs)));
    try {
      return await Promise.race([ended, timeout, abortable(signal)]);
    } finally {
      if (timer) clearTimeout(timer);
      if (grace) clearTimeout(grace);
      this.#statusWaiters = this.#statusWaiters.filter((w) => w !== waiter);
    }
  }

  /**
   * Looks again at everything the runs have read of the opened folder, and has the session take
   * what differs now: for a session that no listing of the project tells of the disk
   * (render_snippet's). It costs what the document read, not what the folder holds, and sees the
   * files a listing leaves out too (past its limit, hidden ones). How many differed.
   */
  lookAgain(): number {
    const session = this.session.session;
    const host = session?.host;
    if (this.#disposed || !session || !host) return 0;
    try {
      // the files of the folder it is typeset in, then those outside it (in the opened folder, a
      // paper's, core session/paper-folder.ts; or beyond it)
      const paths = new Set(host.vfs.diskPaths([...host.vfs.project.disk.lookedPaths()]));
      for (const w of host.vfs.watched()) paths.add(w.path);
      return session.outsideChanged([...paths]);
    } catch (e) {
      this.options.log?.(`lookAgain: ${(e as Error).message}`);
      return 0;
    }
  }

  /**
   * Whether its runs have written files of their own, which a later run would find there: LaTeX
   * does not write a `filecontents` file a second time, so a session that holds one is not one for
   * another text.
   */
  get holdsWrittenFiles(): boolean {
    const host = this.session.session?.host;
    if (!host) return false;
    const job = `/p/${host.jobname}`;
    return [...host.vfs.generation.heldPaths()].some((p) => !p.endsWith('.aux') && !(p.startsWith(job) && JOB_FILE.test(p.slice(job.length))));
  }

  /**
   * How many of the pages held are of the text the session was given after epoch `after` (-1: the
   * text it has): all of a settled run's, those a run that failed or still goes has reached. The
   * others are what an earlier text left. null: no run has told of that text yet.
   */
  madeSince(after: number): number | null {
    const s = this.status;
    if (!s || (s.epoch <= after && !noMore(s))) return null;
    return s.phase === 'settled' ? this.pageCount : s.current;
  }

  /** The page count now: the session's total, else the pages held. */
  get pageCount(): number {
    return this.total ?? this.status?.total ?? this.pages.size;
  }

  /** Page `index` (0-based) as a PDF of its own, or as the PDF the session sent whole. */
  async pagePdf(index: number): Promise<{ pdf: Uint8Array; pageInFile: number; page: Page }> {
    const page = this.pages.get(index);
    if (!page) throw new Error(`page ${index + 1} is not typeset (the document has ${this.pageCount} pages)`);
    const o = page.output;
    if (o.kind === 'pdf-file') return { pdf: o.bytes, pageInFile: o.pageInFile, page };
    if (o.kind !== 'pdf-objects') throw new Error(`page ${index + 1} is not a PDF page`);
    const out = o as PdfObjectsOutput;
    const missing = out.needs.filter((n) => !this.#objects.resolve(n, page.epoch));
    if (missing.length > 0) await this.#fetch(missing, page.epoch);
    try {
      return { pdf: assemblePage(out, (n) => this.#objects.resolve(n, page.epoch)).bytes, pageInFile: 0, page };
    } catch (e) {
      if (e instanceof MissingObjectError) throw new Error(`page ${index + 1} cannot be drawn yet (an object it needs has not come); typeset again`);
      throw e;
    }
  }

  /** Asks the session for objects (shared PDF objects, or logs below zero) and waits for them, up to 5 s. */
  async #fetch(nums: number[], epoch: number | null): Promise<PdfObject[]> {
    const want = new Set(nums);
    const got: PdfObject[] = [];
    const done = new Promise<void>((resolve) => {
      const w = (objects: PdfObject[]): void => {
        for (const o of objects) if (want.delete(o.num)) got.push(o);
        // a number the session does not know is left out of its reply: one reply answers all it can
        if (want.size === 0 || epoch === null || nums.every((n) => !want.has(n) || this.#objects.resolve(n, epoch))) resolve();
        else this.#resourceWaiters.push(w);
      };
      this.#resourceWaiters.push(w);
    });
    this.session.receive({ type: 'resource', objects: nums });
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([done, new Promise<void>((r) => (timer = setTimeout(r, 5000)))]);
    if (timer) clearTimeout(timer);
    return got;
  }

  /** A log by its number (core session/logs.ts): -1 the index, -2 the terminal, -3 the engine log. */
  async log(num: number): Promise<string | null> {
    const got = await this.#fetch([num], null);
    const o = got.find((x) => x.num === num);
    return o ? new TextDecoder().decode(o.bytes) : null;
  }

  /** Where a source line was typeset: SyncTeX forward search over the pages held. */
  forward(file: FileId, line: number): Array<{ page: number; rect: [number, number, number, number] }> {
    const pages = [...this.syncs].filter(([i]) => i < this.pageCount).sort((a, b) => a[0] - b[0]).map(([index, s]) => ({ index, records: s.records, files: s.files }));
    return syncSearch.forwardSearch(pages, file, line).map((h) => ({ page: h.page, rect: h.rect }));
  }

  /** The source line typeset at a point of a page: SyncTeX inverse search. */
  inverse(page: number, x: number, y: number): { file: string; line: number } | null {
    const s = this.syncs.get(page);
    if (!s) return null;
    return syncSearch.inverseSearch({ index: page, records: s.records, files: s.files }, x, y);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const w of this.#resourceWaiters.splice(0)) w([]);
    try {
      this.session.dispose();
    } catch {
      // gone already
    }
  }
}

/** What makes a document's session the same one: its file, engine and build settings. */
export function docKey(main: FileId, engine: DocumentEngine, build: BuildSettings): string {
  return JSON.stringify([main, engine, build]);
}
