/**
 * The renderer's end of one session: a MessagePort to the core, handed over by the preload
 * script with `window.postMessage` (a port cannot cross the context bridge). A window has one
 * link per slot, a session for each document it keeps (document-sessions.ts). When the core is
 * restarted, a new port arrives and replaces the old one; the session is then opened again.
 *
 * Epochs. A new session counts epochs from zero again. So that the panes can rely on epochs
 * only ever increasing (docs/03 §4–5), the link shifts every epoch of a new session past the
 * highest one seen before. The new session's first `invalidated` (from page 0) then marks every
 * page of the old session stale, which is exactly what they are until replaced.
 */

import type { ClientMessage, SessionMessage } from '@texforge/protocol';
import { CORE_PORT_MESSAGE, type CorePortMessage } from '../shared/api.ts';
import type { LinkMessage } from '../shared/dedup-link.ts';
import { ReceiveDedup } from './dedup-receive.ts';

export type LinkEvent =
  | { kind: 'connected'; reason: CorePortMessage['reason']; generation: number }
  | { kind: 'message'; message: SessionMessage };

export class SessionLink {
  #port: MessagePort | null = null;
  #generation = -1;
  #core = -1;
  #epochBase = 0;
  #maxEpoch = -1;
  #sessions = 0;
  #listeners = new Set<(e: LinkEvent) => void>();
  /** Messages sent while there was no port (dropped; the shell resynchronises on reconnect). */
  dropped = 0;

  /** Which of the window's sessions this link carries (`CorePortMessage.slot`). */
  readonly slot: number;

  constructor(target: Window = window, slot = 0) {
    this.slot = slot;
    target.addEventListener('message', (ev: MessageEvent) => {
      if (ev.source !== target || ev.origin !== target.location.origin) return;
      const data = ev.data as Partial<CorePortMessage> | null;
      if (!data || data.type !== CORE_PORT_MESSAGE || ev.ports.length !== 1) return;
      if ((data.slot ?? 0) !== slot) return;
      this.adopt(ev.ports[0]!, data as CorePortMessage);
    });
  }

  get connected(): boolean {
    return this.#port !== null;
  }

  on(listener: (e: LinkEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  send(message: ClientMessage): boolean {
    if (!this.#port) {
      this.dropped++;
      return false;
    }
    this.#port.postMessage(message);
    return true;
  }

  /** The lowest epoch a message from the current session, or from the next one, can carry. */
  get base(): number {
    if (this.#port) return this.#epochBase;
    return this.#sessions === 0 ? 0 : this.#maxEpoch + 1;
  }

  /** Nothing more from the current port: its session is being replaced (another document). */
  close(): void {
    this.#port?.close();
    this.#port = null;
  }

  /**
   * Core process `core` went away (main told us): stop sending until a new port arrives. A
   * port to a newer core, already adopted, is kept.
   */
  lost(core: number): void {
    if (this.#core > core) return;
    this.#port?.close();
    this.#port = null;
  }

  adopt(port: MessagePort, info: CorePortMessage): void {
    if (info.generation <= this.#generation) {
      port.close();
      return;
    }
    this.#generation = info.generation;
    this.#core = info.core;
    this.#port?.close();
    this.#port = port;
    if (this.#sessions++ > 0) this.#epochBase = this.#maxEpoch + 1;
    // The core sends a page or Sync the window already holds as a marker (core/dedup.ts): one
    // instance per port, as on the other side; before the epoch shift, which it does not see.
    const dedup = new ReceiveDedup();
    port.onmessage = (ev: MessageEvent) => {
      if (this.#port !== port) return;
      const m = dedup.incoming(ev.data as LinkMessage);
      if (m) this.#emit({ kind: 'message', message: this.#renumber(m) });
    };
    port.start();
    this.#emit({ kind: 'connected', reason: info.reason, generation: info.generation });
  }

  #renumber(m: SessionMessage): SessionMessage {
    if (!('epoch' in m)) return m;
    const epoch = m.epoch + this.#epochBase;
    if (epoch > this.#maxEpoch) this.#maxEpoch = epoch;
    return this.#epochBase === 0 ? m : { ...m, epoch };
  }

  #emit(e: LinkEvent): void {
    for (const l of this.#listeners) {
      try {
        l(e);
      } catch (err) {
        console.error(err);
      }
    }
  }
}
