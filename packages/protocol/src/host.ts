/**
 * The seam between a typesetting session and whatever hosts it: the app's core process (one
 * session per window, over a MessagePort), `tf watch --serve` (standard streams), a test.
 * Specification: docs/11-app-shell.md §2. Types only; no code.
 *
 * The host owns the transport; the session sees only messages. The first implementation is a
 * stub in `packages/app/src/core/stub-session.ts`; `@texforge/core`'s session replaces it by
 * providing a `SessionFactory`.
 */

import type { ClientMessage, SessionMessage } from './session.ts';

/** What a session gets from its host. */
export interface SessionContext {
  /**
   * Deliver one message to the client, in order. `transfer` names buffers the session gives up;
   * a host may copy them instead (Electron's MessagePortMain can only transfer ports, so the
   * app's core process copies every byte array).
   */
  emit(message: SessionMessage, transfer?: ArrayBuffer[]): void;
  /** Per-user directory the session may use for its cache (docs/10 §8, `cache/`). */
  cacheDir: string;
}

/** One session: one client, one document (docs/03). */
export interface SessionHost {
  /**
   * A message from the client. Must return quickly (within one slice); the work it causes is
   * done asynchronously and reported through `SessionContext.emit`. The host has already
   * checked that an `open` names the project root the client was granted.
   */
  receive(message: ClientMessage): void;
  /** The client has gone. Stop all work, release everything; emit nothing after this. */
  dispose(): void | Promise<void>;
  /**
   * What the session holds now, for a host that limits the memory of the sessions it keeps
   * (docs/11 §2, "Memory"). Cheap: called every few seconds. Optional; a session without it is
   * not counted.
   */
  memory?(): SessionMemory;
}

/** The two large parts of a session's memory, in bytes. Its pages, objects and files are not counted. */
export interface SessionMemory {
  /** The engine's linear memory (a WebAssembly memory only grows). */
  engine: number;
  /** Its checkpoints: the slabs the store has taken, used or not, and the compressed ones. */
  checkpoints: number;
}

export type SessionFactory = (context: SessionContext) => SessionHost;
