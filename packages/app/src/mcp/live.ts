/**
 * The MCP server's link to the open window (docs/23-mcp.md §8, stage B): when TeXforge is running
 * with the user's setting on, it listens on a socket (a named pipe on Windows) and says where, with
 * a key, in `<dataDir>/assistant/endpoint.json` (main/assistant/socket.ts). The server reads that
 * file (only if it is private to the user), connects, and both ends prove they hold the key
 * (main/assistant/auth.ts) before anything else is said: an impostor in TeXforge's place gets
 * nothing but a random nonce. Then the server says which project it works on and what the
 * assistant calls itself, and main answers once the project's question has been answered. Then
 * the tools read the window's buffers and typesetting, and edit the buffers, through it; without
 * it they work on the files on disk as in stage A, and `project_info` says why.
 *
 * The link is made when a tool first needs it, and again later if it could not be made (TeXforge
 * started, the setting turned on), but never again in this process once the user pressed
 * Disconnect (which also withdraws the project's answer) or withdrew the project's answer.
 */

import net from 'node:net';
import os from 'node:os';

import { assemblePage, ResourceStore, type PdfObjectsOutput } from '@texforge/preview';
import type { PdfObject } from '@texforge/protocol';

import { LIVE_MAX_OUT, LIVE_PROTOCOL, liveParse, liveStringify, type LiveOp } from '../shared/assistant-api.ts';
import { AUTH_MAX_BYTES, AUTH_MS, checkChallenge, clientProof, newNonce } from '../main/assistant/auth.ts';
import { readEndpoint, type Endpoint } from '../main/assistant/socket.ts';
import { LineReader } from './jsonrpc.ts';

/** How long a tool waits for the link to be made, the user's answer included (ms). */
export const CONNECT_WAIT_MS = 60_000;

export class LiveError extends Error {}

export interface LiveOptions {
  /** TeXforge's data folder, where main writes its endpoint file. */
  dataDir: string;
  /** The project folder (real path). */
  root: string;
  log(line: string): void;
  platform?: NodeJS.Platform;
  /** The user's profile (Windows); os.homedir() if not given. */
  home?: string;
  /** The AI side bar's server only: the ticket main gave it (docs/23 §9), sent with the project message. */
  ticket?: string | null;
}

const NOT_LISTENING = 'TeXforge is not running, or its setting “Let an AI assistant connect to the window” is off';

type Pending = { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> };

export class LiveLink {
  readonly #o: LiveOptions;
  #socket: net.Socket | null = null;
  #state: 'idle' | 'connecting' | 'live' | 'closed' = 'idle';
  #connecting: Promise<boolean> | null = null;
  /** Not connected: why, for project_info and the tools' errors. */
  #why = 'not connected yet';
  /** The user let this server go (Disconnect, or the answer withdrawn): no more links in this process. */
  #done = false;
  #client = { name: 'An AI assistant', version: '' };
  #project = '';
  #review = false;
  #next = 0;
  readonly #pending = new Map<number, Pending>();

  constructor(o: LiveOptions) {
    this.#o = o;
  }

  get live(): boolean {
    return this.#state === 'live';
  }

  get why(): string {
    return this.#why;
  }

  get review(): boolean {
    return this.#review;
  }

  get project(): string {
    return this.#project;
  }

  /** What the assistant calls itself (MCP clientInfo), for the question and the indicator. */
  setClient(name: string, version: string): void {
    this.#client = { name: name.slice(0, 200), version: version.slice(0, 100) };
  }

  /** Connected, connecting if it can (waiting up to `waitMs` for main's answer). */
  async ensure(waitMs = CONNECT_WAIT_MS): Promise<boolean> {
    if (this.#state === 'live') return true;
    if (this.#done) return false;
    if (!this.#connecting) {
      const e = readEndpoint(this.#o.dataDir, this.#o.platform ?? process.platform, this.#o.home ?? os.homedir());
      if (!e.ok) {
        this.#why = e.missing ? NOT_LISTENING : `TeXforge’s connection file is not used: ${e.why}`;
        return false;
      }
      this.#connecting = this.#connect(e.endpoint).finally(() => (this.#connecting = null));
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const r = await Promise.race([this.#connecting, new Promise<null>((res) => (timer = setTimeout(() => res(null), waitMs)))]);
    if (timer) clearTimeout(timer);
    if (r === null) {
      this.#why = 'TeXforge is asking the user whether to allow an assistant in this project; try again once they have answered';
      return false;
    }
    return r;
  }

  #connect(e: Endpoint): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.#state = 'connecting';
      const key = Buffer.from(e.key, 'hex');
      const clientNonce = newNonce();
      // the handshake (main/assistant/auth.ts): nothing about the project is said before it passes
      let auth: 'challenge' | 'authenticated' | 'done' = 'challenge';
      let early = 0;
      const socket = net.connect(e.endpoint);
      let settled = false;
      const settle = (v: boolean): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(v);
        }
      };
      const impostor = (): void => {
        this.#why = 'what answered at TeXforge’s address could not prove it is TeXforge; not connected';
        this.#o.log(this.#why);
        socket.destroy();
      };
      const timer = setTimeout(() => {
        if (auth !== 'done') {
          this.#why = 'TeXforge did not answer the handshake in time';
          socket.destroy();
        }
      }, AUTH_MS * 2);
      const reader = new LineReader(
        (line) => {
          let m: Record<string, unknown>;
          try {
            m = (auth === 'done' ? liveParse(line) : JSON.parse(line)) as Record<string, unknown>;
          } catch {
            if (auth !== 'done') impostor();
            return;
          }
          if (auth === 'challenge') {
            const serverNonce = checkChallenge(m, key, clientNonce);
            if (!serverNonce) return impostor();
            auth = 'authenticated';
            socket.write(`${JSON.stringify({ type: 'proof', proof: clientProof(key, serverNonce, clientNonce).toString('hex') })}\n`);
            return;
          }
          if (auth === 'authenticated') {
            if (!m || typeof m !== 'object' || m.type !== 'authenticated' || Object.keys(m).length !== 1) return impostor();
            auth = 'done';
            socket.write(`${JSON.stringify({ type: 'project', root: this.#o.root, client: this.#client, ...(this.#o.ticket ? { ticket: this.#o.ticket } : {}) })}\n`);
            return;
          }
          if (!m || typeof m !== 'object') return;
          if (m.type === 'welcome' && m.protocol === LIVE_PROTOCOL) {
            this.#state = 'live';
            this.#socket = socket;
            this.#project = typeof m.project === 'string' ? m.project : '';
            this.#review = m.review === true;
            this.#why = '';
            this.#o.log(`connected to TeXforge’s window for ${this.#project}`);
            settle(true);
          } else if (m.type === 'refused') {
            this.#why = typeof m.message === 'string' ? m.message : 'TeXforge refused the connection';
            if (this.#state === 'connecting') this.#state = 'idle';
            settle(false);
            socket.destroy();
          } else if (m.type === 'bye') {
            this.#why = typeof m.message === 'string' ? m.message : 'TeXforge closed the connection';
            if (m.reason === 'disconnected' || m.reason === 'withdrawn') this.#done = true;
            this.#o.log(`TeXforge’s window let go: ${this.#why}`);
          } else if (m.type === 'answer' && typeof m.id === 'number') {
            const p = this.#pending.get(m.id);
            if (!p) return;
            this.#pending.delete(m.id);
            clearTimeout(p.timer);
            if (m.ok === true) p.resolve(m.result);
            else p.reject(new LiveError(typeof m.error === 'string' ? m.error : 'The window refused.'));
          }
        },
        () => (auth !== 'done' ? impostor() : undefined),
        LIVE_MAX_OUT,
      );
      socket.on('connect', () => {
        socket.write(`${JSON.stringify({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: clientNonce.toString('hex') })}\n`);
      });
      socket.on('data', (chunk: Buffer) => {
        if (auth !== 'done' && (early += chunk.length) > AUTH_MAX_BYTES) return impostor();
        reader.push(chunk);
      });
      const gone = (err?: Error): void => {
        if (!settled) {
          // never welcomed: TeXforge is not there, closed before answering, or was not TeXforge
          if (err && auth === 'challenge' && early === 0) this.#why = NOT_LISTENING;
          else if (!this.#why || this.#why === 'not connected yet') this.#why = auth === 'done' ? 'TeXforge closed the connection before answering' : 'TeXforge closed the connection during the handshake';
          if (this.#state === 'connecting') this.#state = 'idle';
          settle(false);
          return;
        }
        if (this.#socket !== socket) return; // an earlier link, already done with
        this.#socket = null;
        if (this.#state !== 'closed') this.#state = 'idle';
        if (!this.#why) this.#why = 'the connection to TeXforge’s window ended';
        for (const p of this.#pending.values()) {
          clearTimeout(p.timer);
          p.reject(new LiveError(`The connection to TeXforge’s window ended: ${this.#why}.`));
        }
        this.#pending.clear();
      };
      socket.on('error', gone);
      socket.on('close', () => gone());
    });
  }

  /** One request to the window; its result, or a LiveError with the window's words. */
  request(op: LiveOp, signal?: AbortSignal, waitMs = 30_000): Promise<unknown> {
    // a call cancelled while its tool was still finding its file sends nothing: the window would
    // take it for the next answer's
    if (signal?.aborted) return Promise.reject(new LiveError('Cancelled.'));
    const socket = this.#socket;
    if (this.#state !== 'live' || !socket) return Promise.reject(new LiveError(`Not connected to TeXforge’s window: ${this.#why}.`));
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new LiveError('TeXforge’s window did not answer in time.'));
      }, waitMs + 20_000);
      this.#pending.set(id, { resolve, reject, timer });
      signal?.addEventListener('abort', () => {
        if (this.#pending.delete(id)) {
          clearTimeout(timer);
          reject(new LiveError('Cancelled.'));
        }
      }, { once: true });
      socket.write(`${liveStringify({ type: 'request', id, ...op })}\n`);
    });
  }

  close(): void {
    this.#state = 'closed';
    this.#socket?.end();
    this.#socket = null;
  }
}

/** A page from the window (`page`'s answer) as a PDF of its own, assembled as stage A assembles its own pages. */
export function livePagePdf(p: unknown): { pdf: Uint8Array; pageInFile: number; label: string } {
  const x = p as { label?: unknown; epoch?: unknown; output?: { kind?: unknown; bytes?: unknown; pageInFile?: unknown }; resources?: unknown };
  const label = typeof x?.label === 'string' ? x.label : '';
  const o = x?.output;
  if (o?.kind === 'pdf-file' && o.bytes instanceof Uint8Array && typeof o.pageInFile === 'number') return { pdf: o.bytes, pageInFile: o.pageInFile, label };
  if (o?.kind !== 'pdf-objects' || typeof x.epoch !== 'number' || !Array.isArray(x.resources)) throw new Error('the window sent a page that cannot be drawn');
  const store = new ResourceStore();
  for (const r of x.resources as Array<{ epoch: number; objects: PdfObject[] }>) {
    if (typeof r?.epoch === 'number' && Array.isArray(r.objects)) store.add(r.epoch, r.objects.filter((ob) => typeof ob?.num === 'number' && ob.bytes instanceof Uint8Array));
  }
  const epoch = x.epoch;
  return { pdf: assemblePage(o as unknown as PdfObjectsOutput, (n) => store.resolve(n, epoch)).bytes, pageInFile: 0, label };
}
