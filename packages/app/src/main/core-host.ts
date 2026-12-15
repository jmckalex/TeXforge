/**
 * The core process, seen from main: start it as a utility process, give each window a
 * MessagePort to it, and restart it when it dies, giving every window a new port so that it
 * reopens its project (docs/11 §2). Main never touches a message on those ports.
 */

import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';

import { EVENT, type CorePortMessage, type CoreState } from '../shared/api.ts';
import { CORE_SERVICE_NAME, type CoreControl, type CoreReport } from '../shared/core-control.ts';

interface Client {
  root: string;
  contents: WebContents;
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
}

export class CoreHost {
  readonly #o: CoreHostOptions;
  #child: UtilityProcess | null = null;
  #generation = 0;
  #portGeneration = 0;
  #stopping = false;
  #crashes: number[] = [];
  #restartTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #clients = new Map<number, Client>();
  #state: CoreState = { state: 'starting', generation: 0 };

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
    });
    child.on('exit', (code) => this.#exited(child, generation, code));
    // A window registered before the (re)start gets its port now.
    for (const [id, client] of this.#clients) this.#connect(id, client, generation > 1 ? 'restart' : 'connect');
  }

  /** A window with a project wants a port (on load, and after a reload). */
  connect(id: number, root: string, contents: WebContents): void {
    const client = { root, contents };
    this.#clients.set(id, client);
    if (this.#child) this.#connect(id, client, 'connect');
    // Otherwise the core is restarting; `start` will connect it.
  }

  disconnect(id: number): void {
    if (!this.#clients.delete(id)) return;
    this.#post({ type: 'disconnect', id });
  }

  /** Stop for good (the app is quitting). */
  stop(): void {
    this.#stopping = true;
    if (this.#restartTimer) clearTimeout(this.#restartTimer);
    this.#child?.kill();
    this.#child = null;
  }

  #connect(id: number, client: Client, reason: CorePortMessage['reason']): void {
    if (client.contents.isDestroyed()) {
      this.#clients.delete(id);
      return;
    }
    const { port1, port2 } = new MessageChannelMain();
    this.#post({ type: 'connect', id, root: client.root }, [port1]);
    const message: Omit<CorePortMessage, 'type'> = { generation: ++this.#portGeneration, core: this.#generation, reason };
    client.contents.postMessage(EVENT.corePort, message, [port2]);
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
