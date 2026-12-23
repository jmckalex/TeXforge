/**
 * The core process, seen from main: start it as a utility process, give each window a
 * MessagePort to it for each of its sessions (a slot per document the window keeps), and restart
 * it when it dies, giving every slot a new port so that the window reopens its documents
 * (docs/11 §2). Main never touches a message on those ports.
 *
 * It also keeps the sessions within a memory budget (session-memory.ts): while some window has a
 * hidden session, it asks the core every few seconds what each holds, and asks a window to let a
 * hidden session go when the total is over.
 *
 * Saved typesetting (docs/06 §7): it tells the core the user's settings as it starts and when they
 * change, asks it to clear the cache (Settings), and, as the app quits, to close every session so
 * that each saves its typesetting (`flush`), before it stops the core.
 */

import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';

import { EVENT, type CorePortMessage, type CoreState } from '../shared/api.ts';
import { CORE_SERVICE_NAME, type CoreControl, type CoreReport, type SessionMemoryReport } from '../shared/core-control.ts';
import { MEMORY_POLL_MS, overBudget, type KeptSession } from './session-memory.ts';

interface Client {
  /** The window (`WindowRecord.id`) and its slot; for a picture window, minus its number and 0. */
  window: number;
  slot: number;
  root: string;
  contents: WebContents;
  /** `#ids`' key for it: `window:slot`, or `picture:n`. */
  key: string;
  /** A picture (or table) window's: the key of the session its session is derived from, and the one file it may open. */
  parent?: { key: string; file: string; kind?: 'table' };
}

/** Delay before restart number n (within the crash window): immediately, then backing off. */
const BACKOFF_MS = [0, 250, 1000, 3000, 10000];
const CRASH_WINDOW_MS = 60_000;

export interface CoreHostOptions {
  modulePath: string;
  dataDir: string;
  /** Tell every window how the core is doing (status bar). */
  broadcast: (state: CoreState) => void;
  log?: (line: string) => void;
  /** The memory budget of all sessions together, in bytes (session-memory.ts); none: no limit. */
  budget?: number;
  pollMs?: number;
  /** Saved typesetting as the user's settings have it, read as the core starts and on `savedTypesettingChanged`. */
  savedTypesetting?: () => { enabled: boolean; capBytes: number };
}

/** The last `memory` report, for tests and logs. */
export interface MemoryState {
  budget: number;
  total: number;
  sessions: KeptSession[];
}

export class CoreHost {
  readonly #o: CoreHostOptions;
  #child: UtilityProcess | null = null;
  #generation = 0;
  #portGeneration = 0;
  #stopping = false;
  #crashes: number[] = [];
  #restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** By connection id: the core's name for one session, unique for the life of main. */
  readonly #clients = new Map<number, Client>();
  /** `window:slot` → connection id. */
  readonly #ids = new Map<string, number>();
  #nextId = 1;
  #state: CoreState = { state: 'starting', generation: 0 };
  /** By window: the slot of the document it shows (from `show`). */
  readonly #shown = new Map<number, number>();
  /** `window:slot` → when its document was last shown (a count). */
  readonly #shownAt = new Map<string, number>();
  #clock = 0;
  /** Connections a window has been asked to let go, not asked again until shown or replaced. */
  readonly #released = new Set<number>();
  /** By window: whether main allows its project to run programs (told to the core with each connection). */
  readonly #programs = new Map<number, boolean>();
  #poll: ReturnType<typeof setInterval> | null = null;
  #memory: MemoryState | null = null;
  /** What the core was last told of saved typesetting (JSON). */
  #savedSent = '';
  /** Answers the core owes: `saved-typesetting-cleared`, `flushed`. */
  readonly #waiting = new Map<'saved-typesetting-cleared' | 'flushed', Array<() => void>>();

  constructor(options: CoreHostOptions) {
    this.#o = options;
  }

  /** The last state broadcast, for a window that has just loaded. */
  get state(): CoreState {
    return this.#state;
  }

  #broadcast(state: CoreState): void {
    this.#state = state;
    this.#o.broadcast(state);
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  get generation(): number {
    return this.#generation;
  }

  start(): void {
    if (this.#child || this.#stopping) return;
    const generation = ++this.#generation;
    this.#broadcast({ state: 'starting', generation });
    const child = utilityProcess.fork(this.#o.modulePath, [], {
      serviceName: CORE_SERVICE_NAME,
      stdio: 'inherit',
      env: { ...process.env, TEXFORGE_DATA_DIR: this.#o.dataDir },
    });
    this.#child = child;
    child.on('spawn', () => {
      this.#o.log?.(`core ${generation} started, pid ${child.pid}`);
    });
    child.on('message', (m: CoreReport) => {
      if (m.type === 'ready') this.#broadcast({ state: 'up', generation, pid: child.pid ?? m.pid });
      else if (m.type === 'connection-error') this.#o.log?.(`core: connection ${m.id}: ${m.message}`);
      else if (m.type === 'memory') this.#memoryReport(m.sessions);
      else if (m.type === 'saved-typesetting-cleared' || m.type === 'flushed') this.#answered(m.type);
    });
    child.on('exit', (code) => {
      // what it owed is not coming
      this.#answered('saved-typesetting-cleared');
      this.#answered('flushed');
      this.#exited(child, generation, code);
    });
    // before any session: the user's word on saved typesetting
    this.#savedSent = '';
    this.savedTypesettingChanged();
    // A window registered before the (re)start gets its port now; picture windows after the
    // sessions their own are derived from.
    const all = [...this.#clients].sort(([, a], [, b]) => Number(a.parent !== undefined) - Number(b.parent !== undefined));
    for (const [id, client] of all) this.#connect(id, client, generation > 1 ? 'restart' : 'connect');
  }

  /**
   * A window with a project wants a port for one of its sessions (on load, after a reload, for a
   * document it shows): a new session on that slot, replacing the slot's old one. `programs`:
   * whether main allows the project to run programs (its grant, not the window's word).
   */
  connect(window: number, root: string, contents: WebContents, slot = 0, programs = false): void {
    this.#programs.set(window, programs);
    const key = `${window}:${slot}`;
    let id = this.#ids.get(key);
    if (id === undefined) {
      id = this.#nextId++;
      this.#ids.set(key, id);
    }
    const client: Client = { window, slot, root, contents, key };
    this.#clients.set(id, client);
    this.#released.delete(id);
    if (this.#child) {
      this.#connect(id, client, 'connect');
      // picture sessions derived from the one this replaces start again from the new one
      for (const [pid, c] of this.#clients) if (c.parent?.key === key) this.#connect(pid, c, 'restart');
    }
    // Otherwise the core is restarting; `start` will connect it.
    this.#schedule();
  }

  /**
   * A picture window (main/picture-window.ts, docs/22 §3.2) wants a port to a picture session
   * derived from the session on `window`'s `slot`, which may open pictures of `file` only. Again
   * after a reload of its page: a new session, replacing the old.
   */
  connectPicture(picture: number, window: number, slot: number, file: string, contents: WebContents): void {
    const key = `picture:${picture}`;
    const parentKey = `${window}:${slot}`;
    const parent = this.#clients.get(this.#ids.get(parentKey) ?? -1);
    if (!parent) {
      this.#o.log?.(`core: picture ${picture}: window ${window} has no session on slot ${slot}`);
      return;
    }
    let id = this.#ids.get(key);
    if (id === undefined) {
      id = this.#nextId++;
      this.#ids.set(key, id);
    }
    const client: Client = { window: -picture, slot: 0, root: parent.root, contents, key, parent: { key: parentKey, file } };
    this.#clients.set(id, client);
    if (this.#child) this.#connect(id, client, 'connect');
  }

  /**
   * A table window (main/table-window.ts, docs/25 §5.1) wants a port to a table session derived
   * from the session on `window`'s `slot`, for tables of `file` only; again after a reload of its
   * page. As `connectPicture`.
   */
  connectTable(table: number, window: number, slot: number, file: string, contents: WebContents): void {
    const key = `table:${table}`;
    const parentKey = `${window}:${slot}`;
    const parent = this.#clients.get(this.#ids.get(parentKey) ?? -1);
    if (!parent) {
      this.#o.log?.(`core: table ${table}: window ${window} has no session on slot ${slot}`);
      return;
    }
    let id = this.#ids.get(key);
    if (id === undefined) {
      id = this.#nextId++;
      this.#ids.set(key, id);
    }
    // a window number of its own, below every picture window's
    const client: Client = { window: -1_000_000 - table, slot: 0, root: parent.root, contents, key, parent: { key: parentKey, file, kind: 'table' } };
    this.#clients.set(id, client);
    if (this.#child) this.#connect(id, client, 'connect');
  }

  /** A table window closed: its table session goes. */
  disconnectTable(table: number): void {
    const id = this.#ids.get(`table:${table}`);
    if (id !== undefined) this.#drop(id);
  }

  /**
   * The window's project may now run programs, or no longer (main's grant, as `refreshProject`
   * reads it): told to the core for each of its sessions before the window hears of it, so that
   * the session the window reopens with the new settings is opened with them.
   */
  allow(window: number, programs: boolean): void {
    if (this.#programs.get(window) === programs) return;
    this.#programs.set(window, programs);
    for (const [id, c] of this.#clients) if (c.window === window && !c.parent) this.#post({ type: 'grant', id, programs });
  }

  /** A picture window closed: its picture session goes, and its engine instance with it. */
  disconnectPicture(picture: number): void {
    const id = this.#ids.get(`picture:${picture}`);
    if (id !== undefined) this.#drop(id);
  }

  /** The window shows the document on `slot`: its session is not to go, and it is the most recent. */
  show(window: number, slot: number): void {
    this.#shown.set(window, slot);
    this.#shownAt.set(`${window}:${slot}`, ++this.#clock);
    const id = this.#ids.get(`${window}:${slot}`);
    if (id !== undefined) this.#released.delete(id);
    this.#schedule();
  }

  /** How many picture sessions are connected (tests). */
  get pictureSessions(): number {
    return [...this.#clients.values()].filter((c) => c.parent !== undefined && c.parent.kind !== 'table').length;
  }

  /** How many table sessions are connected (tests). */
  get tableSessions(): number {
    return [...this.#clients.values()].filter((c) => c.parent?.kind === 'table').length;
  }

  /** The last memory report (null before the first). */
  get memory(): MemoryState | null {
    return this.#memory;
  }

  /** The window is gone (or reloaded): every one of its sessions. */
  disconnect(window: number): void {
    for (const [id, c] of [...this.#clients]) if (c.window === window || c.parent?.key.startsWith(`${window}:`)) this.#drop(id);
    this.#shown.delete(window);
    this.#programs.delete(window);
    this.#schedule();
  }

  /** One of the window's sessions is no longer wanted. */
  disconnectSlot(window: number, slot: number): void {
    const id = this.#ids.get(`${window}:${slot}`);
    if (id !== undefined) this.#drop(id);
    this.#schedule();
  }

  #drop(id: number): void {
    const c = this.#clients.get(id);
    if (!c) return;
    this.#clients.delete(id);
    this.#ids.delete(c.key);
    this.#shownAt.delete(c.key);
    this.#released.delete(id);
    this.#post({ type: 'disconnect', id });
  }

  /** A window that has not said which document it shows keeps every session. */
  #isShown(c: Client): boolean {
    const slot = this.#shown.get(c.window);
    return slot === undefined || slot === c.slot;
  }

  /** Ask the core what the sessions hold every few seconds while some session is hidden. */
  #schedule(): void {
    if (this.#o.budget === undefined) return;
    let hidden = false;
    for (const c of this.#clients.values()) if (!this.#isShown(c)) hidden = true;
    if (hidden && !this.#poll && !this.#stopping) {
      this.#poll = setInterval(() => this.#post({ type: 'memory' }), this.#o.pollMs ?? MEMORY_POLL_MS);
    } else if (!hidden && this.#poll) {
      clearInterval(this.#poll);
      this.#poll = null;
    }
  }

  #memoryReport(reports: SessionMemoryReport[]): void {
    const budget = this.#o.budget;
    if (budget === undefined) return;
    const sessions: KeptSession[] = [];
    for (const r of reports) {
      const c = this.#clients.get(r.id);
      if (!c) continue;
      sessions.push({ id: r.id, window: c.window, slot: c.slot, bytes: r.engine + r.checkpoints, shown: this.#isShown(c), shownAt: this.#shownAt.get(`${c.window}:${c.slot}`) ?? 0 });
    }
    const total = sessions.reduce((n, s) => n + s.bytes, 0);
    this.#memory = { budget, total, sessions };
    const mb = (n: number): string => `${Math.round(n / 2 ** 20)} MB`;
    for (const s of overBudget(sessions, budget)) {
      if (this.#released.has(s.id)) continue;
      const c = this.#clients.get(s.id)!;
      if (c.contents.isDestroyed()) continue;
      this.#released.add(s.id);
      this.#o.log?.(`sessions hold ${mb(total)}, over ${mb(budget)}: window ${s.window} lets the session on slot ${s.slot} go (${mb(s.bytes)})`);
      // The window drops it as one beyond the count (renderer/document-sessions.ts `release`),
      // unless it shows that document by now.
      c.contents.send(EVENT.app, 'release-session', s.slot);
    }
  }

  /** The user's settings changed: the core is told if saved typesetting's did. */
  savedTypesettingChanged(): void {
    const s = this.#o.savedTypesetting?.();
    if (!s || !this.#child) return;
    const text = JSON.stringify(s);
    if (text === this.#savedSent) return;
    this.#savedSent = text;
    this.#post({ type: 'saved-typesetting', enabled: s.enabled, capBytes: s.capBytes });
  }

  /** Settings → Clear: the core removes every saved session; done when it says so (or `ms` at most). */
  clearSavedTypesetting(ms = 10_000): Promise<void> {
    return this.#ask({ type: 'clear-saved-typesetting' }, 'saved-typesetting-cleared', ms);
  }

  /** Quitting: the core closes every session, each saving its typesetting; done when it says so, or after `ms`. */
  flush(ms: number): Promise<void> {
    return this.#ask({ type: 'flush' }, 'flushed', ms);
  }

  #ask(control: CoreControl, answer: 'saved-typesetting-cleared' | 'flushed', ms: number): Promise<void> {
    if (!this.#child) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done(): void {
        clearTimeout(timer);
        resolve();
      }
      const list = this.#waiting.get(answer) ?? [];
      list.push(done);
      this.#waiting.set(answer, list);
      this.#post(control);
    });
  }

  #answered(answer: 'saved-typesetting-cleared' | 'flushed'): void {
    const list = this.#waiting.get(answer);
    this.#waiting.delete(answer);
    for (const f of list ?? []) f();
  }

  /** Stop for good (the app is quitting). */
  stop(): void {
    this.#stopping = true;
    if (this.#restartTimer) clearTimeout(this.#restartTimer);
    if (this.#poll) clearInterval(this.#poll);
    this.#poll = null;
    this.#child?.kill();
    this.#child = null;
  }

  #connect(id: number, client: Client, reason: CorePortMessage['reason']): void {
    if (client.contents.isDestroyed()) {
      this.#clients.delete(id);
      this.#ids.delete(client.key);
      return;
    }
    const parent = client.parent ? this.#ids.get(client.parent.key) : undefined;
    if (client.parent && parent === undefined) return;
    const { port1, port2 } = new MessageChannelMain();
    const message: Omit<CorePortMessage, 'type'> = { generation: ++this.#portGeneration, core: this.#generation, reason, slot: client.slot };
    // The window first, then the core. A window whose page is gone but which is not yet destroyed
    // (its renderer crashed or was killed, or it is closing) throws here: it is dropped like a
    // destroyed one, and asks again when a page loads in it. An exception from here would reach
    // the user as Electron's dialog (from a restart's timer, nothing else catches it).
    try {
      client.contents.postMessage(EVENT.corePort, message, [port2]);
    } catch (e) {
      this.#o.log?.(`core: window ${client.window} slot ${client.slot} has no page for its port (${(e as Error).message})`);
      port1.close();
      this.#clients.delete(id);
      this.#ids.delete(client.key);
      return;
    }
    if (client.parent) this.#post({ type: client.parent.kind === 'table' ? 'connect-table' : 'connect-picture', id, parent: parent!, file: client.parent.file }, [port1]);
    else this.#post({ type: 'connect', id, root: client.root, programs: this.#programs.get(client.window) === true }, [port1]);
  }

  #post(control: CoreControl, ports: Electron.MessagePortMain[] = []): void {
    this.#child?.postMessage(control, ports);
  }

  #exited(child: UtilityProcess, generation: number, code: number): void {
    if (this.#child !== child) return;
    this.#child = null;
    if (this.#stopping) return;
    const now = Date.now();
    this.#crashes = [...this.#crashes.filter((t) => now - t < CRASH_WINDOW_MS), now];
    const wait = BACKOFF_MS[Math.min(this.#crashes.length - 1, BACKOFF_MS.length - 1)]!;
    this.#o.log?.(`core ${generation} exited with code ${code}; restarting in ${wait} ms`);
    this.#broadcast({ state: 'down', generation, code, restartInMs: wait });
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = null;
      this.start();
    }, wait);
  }
}
