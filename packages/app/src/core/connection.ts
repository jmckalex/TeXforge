/**
 * One client connection in the core process: a channel to a window's renderer and the session
 * serving it. The connection enforces what main granted: a session may be opened only on the
 * project root main named when it created the channel, so a renderer cannot point the core at
 * another folder; and with `nativePrograms` only when main says the project may run programs
 * (`Grant.programs`), so a renderer cannot give itself that permission.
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
  /**
   * Whether main allows the project to run programs installed on the computer (control `connect`,
   * `grant`); absent: not. A picture connection shares its parent's grant object, so a change
   * reaches it too.
   */
  programs?: boolean;
}

const CLIENT_TYPES = new Set(['open', 'files', 'disk', 'view', 'settle', 'forward', 'inverse', 'export', 'resource', 'clear-cache', 'definition']);
/** What a picture window may send its picture session (protocol picture.ts); the session checks each further. */
export const PICTURE_CLIENT_TYPES = new Set(['picture-open', 'picture-text', 'picture-view', 'resource']);
/** What a table window may send its table session (protocol table.ts); the session checks each further. */
export const TABLE_CLIENT_TYPES = new Set(['table-open', 'table-text', 'table-view', 'resource']);

export interface ConnectionOptions {
  /** The message types the client may send. Default: a project window's. */
  types?: ReadonlySet<string>;
  /** A picture connection: the one file it may open pictures of. */
  pictureFile?: string;
  /** A table connection: the one file it may open tables of. */
  tableFile?: string;
}

export class Connection {
  readonly grant: Grant;
  #channel: Channel;
  #session: SessionHost;
  #closed = false;
  readonly #types: ReadonlySet<string>;
  readonly #pictureFile: string | undefined;
  readonly #tableFile: string | undefined;

  constructor(channel: Channel, grant: Grant, factory: SessionFactory, options: ConnectionOptions = {}) {
    this.#channel = channel;
    this.grant = grant;
    this.#types = options.types ?? CLIENT_TYPES;
    this.#pictureFile = options.pictureFile;
    this.#tableFile = options.tableFile;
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
    if (typeof data !== 'object' || data === null || !this.#types.has((data as { type?: unknown }).type as string)) {
      this.#fail(`unknown message from the client: ${JSON.stringify(data)?.slice(0, 120)}`, false);
      return;
    }
    let message = data as ClientMessage;
    if (message.type === 'open' && message.root !== this.grant.root) {
      this.#fail(`open refused: ${JSON.stringify(message.root)} is not the project this window opened`, true);
      return;
    }
    // programs installed on the computer only with main's word for it: otherwise opened without
    if (message.type === 'open' && message.settings?.nativePrograms === true && this.grant.programs !== true) {
      message = { ...message, settings: { ...message.settings, nativePrograms: false } };
    }
    const file = (data as { type: string; file?: unknown }).type === 'picture-open' ? (data as { file?: unknown }).file : undefined;
    if (file !== undefined && file !== this.#pictureFile) {
      this.#fail(`picture-open refused: ${JSON.stringify(file)?.slice(0, 120)} is not the file this picture window was opened on`, false);
      return;
    }
    const tableFile = (data as { type: string; file?: unknown }).type === 'table-open' ? (data as { file?: unknown }).file : undefined;
    if (tableFile !== undefined && tableFile !== this.#tableFile) {
      this.#fail(`table-open refused: ${JSON.stringify(tableFile)?.slice(0, 120)} is not the file this table window was opened on`, false);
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

  /** The session serving this connection (a picture connection's parent is found by it). */
  get session(): SessionHost {
    return this.#session;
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
