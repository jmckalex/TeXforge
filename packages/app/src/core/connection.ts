/**
 * One client connection in the core process: a channel to a window's renderer and the session
 * serving it. The connection enforces what main granted: a session may be opened only on the
 * project root main named when it created the channel, so a renderer cannot point the core at
 * another folder.
 */

import type { ClientMessage, SessionFactory, SessionHost, SessionMemory, SessionMessage } from '@texforge/protocol';
import { errorText } from '@texforge/core';

/** The transport, as the connection sees it. */
export interface Channel {
  send(message: SessionMessage, transfer?: ArrayBuffer[]): void;
  close(): void;
}

export interface Grant {
  /** The project root (symbolic links resolved) this connection may open. */
  root: string;
  cacheDir: string;
}

const CLIENT_TYPES = new Set(['open', 'files', 'disk', 'view', 'settle', 'forward', 'inverse', 'export', 'resource', 'clear-cache', 'definition']);

export class Connection {
  readonly grant: Grant;
  #channel: Channel;
  #session: SessionHost;
  #closed = false;

  constructor(channel: Channel, grant: Grant, factory: SessionFactory) {
    this.#channel = channel;
    this.grant = grant;
    this.#session = factory({
      cacheDir: grant.cacheDir,
      emit: (message, transfer) => {
        if (this.#closed) return;
        try {
          this.#channel.send(message, transfer);
        } catch {
          // The port has gone; the connection will be closed by its 'close' event.
        }
      },
    });
  }

  /** A message from the client, as received (not yet trusted). */
  receive(data: unknown): void {
    if (this.#closed) return;
    if (typeof data !== 'object' || data === null || !CLIENT_TYPES.has((data as { type?: unknown }).type as string)) {
      this.#fail(`unknown message from the client: ${JSON.stringify(data)?.slice(0, 120)}`, false);
      return;
    }
    const message = data as ClientMessage;
    if (message.type === 'open' && message.root !== this.grant.root) {
      this.#fail(`open refused: ${JSON.stringify(message.root)} is not the project this window opened`, true);
      return;
    }
    try {
      this.#session.receive(message);
    } catch (err) {
      this.#fail(`session error: ${errorText(err)}`, true);
    }
  }

  #fail(message: string, fatal: boolean): void {
    if (this.#closed) return;
    const send = (m: SessionMessage): void => {
      try {
        this.#channel.send(m);
      } catch {
        /* gone */
      }
    };
    send({ type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'error', kind: 'internal', message, ...(fatal ? { fatal: true as const } : {}) }] });
    if (fatal) send({ type: 'status', phase: 'failed', epoch: 0, current: 0, detail: message.split('\n')[0] });
  }

  /** What the session holds (docs/11 §2, "Memory"); null if it does not say. */
  memory(): SessionMemory | null {
    if (this.#closed || !this.#session.memory) return null;
    try {
      return this.#session.memory();
    } catch {
      return null;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.#session.dispose();
    } finally {
      this.#channel.close();
    }
  }
}
