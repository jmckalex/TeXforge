/**
 * JSON-RPC 2.0 over MCP's stdio framing (docs/23-mcp.md §2): one message per line, UTF-8, no
 * embedded newlines. Only the server's side: requests and notifications come in, responses go
 * out. Batches (a JSON array) are refused: MCP has not allowed them since 2025-06-18.
 *
 * Nothing here knows MCP's methods; server.ts does.
 */

/** The longest line read (bytes). A longer one is dropped whole and answered with an error. */
export const MAX_LINE_BYTES = 1 << 20;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
/** MCP 2026-07-28: the request's `_meta` names a protocol version this server does not speak. */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

export type Id = string | number;

export interface Request {
  id: Id;
  method: string;
  params: Record<string, unknown> | undefined;
}

export interface Notification {
  method: string;
  params: Record<string, unknown> | undefined;
}

export type Incoming = { kind: 'request'; request: Request } | { kind: 'notification'; notification: Notification } | { kind: 'ignore' } | { kind: 'invalid'; id: Id | null; code: number; message: string };

/** A JSON-RPC error with its code, thrown by a handler and sent as the response. */
export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

const isId = (v: unknown): v is Id => (typeof v === 'string' && v.length <= 256) || (typeof v === 'number' && Number.isSafeInteger(v));

/** One line, classified. Never throws. */
export function classify(line: string): Incoming {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return { kind: 'invalid', id: null, code: PARSE_ERROR, message: 'Parse error: the line is not JSON' };
  }
  if (Array.isArray(msg)) return { kind: 'invalid', id: null, code: INVALID_REQUEST, message: 'Invalid Request: batches are not supported' };
  if (msg === null || typeof msg !== 'object') return { kind: 'invalid', id: null, code: INVALID_REQUEST, message: 'Invalid Request: not an object' };
  const m = msg as Record<string, unknown>;
  const id = 'id' in m ? m.id : undefined;
  const replyId = isId(id) ? id : null;
  if (m.jsonrpc !== '2.0') return { kind: 'invalid', id: replyId, code: INVALID_REQUEST, message: 'Invalid Request: jsonrpc must be "2.0"' };
  // A response (to a request the server never sends): ignored.
  if (!('method' in m) && ('result' in m || 'error' in m)) return { kind: 'ignore' };
  if (typeof m.method !== 'string' || m.method.length === 0 || m.method.length > 256) return { kind: 'invalid', id: replyId, code: INVALID_REQUEST, message: 'Invalid Request: method must be a string' };
  const params = m.params;
  if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
    // MCP's params are always an object; by position they are not.
    // (a notification is never answered, not even with an error)
    return id === undefined ? { kind: 'ignore' } : { kind: 'invalid', id: replyId, code: INVALID_PARAMS, message: 'Invalid params: params must be an object' };
  }
  if (id === undefined) return { kind: 'notification', notification: { method: m.method, params: params as Record<string, unknown> | undefined } };
  if (!isId(id)) return { kind: 'invalid', id: null, code: INVALID_REQUEST, message: 'Invalid Request: id must be a string or an integer (not null)' };
  return { kind: 'request', request: { id, method: m.method, params: params as Record<string, unknown> | undefined } };
}

export function resultMessage(id: Id, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

export function errorMessage(id: Id | null, code: number, message: string, data?: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } });
}

/**
 * Splits a byte stream into lines. A line longer than `max` bytes is dropped up to its newline
 * and reported once (`onOversize`), so that one bad message never takes the stream down.
 */
export class LineReader {
  readonly #max: number;
  readonly #onLine: (line: string) => void;
  readonly #onOversize: () => void;
  #parts: Buffer[] = [];
  #size = 0;
  #skipping = false;
  readonly #decoder = new TextDecoder('utf-8', { fatal: false });

  constructor(onLine: (line: string) => void, onOversize: () => void, max = MAX_LINE_BYTES) {
    this.#onLine = onLine;
    this.#onOversize = onOversize;
    this.#max = max;
  }

  push(chunk: Buffer): void {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, start);
      const end = nl < 0 ? chunk.length : nl;
      if (!this.#skipping) {
        const piece = chunk.subarray(start, end);
        if (this.#size + piece.length > this.#max) {
          this.#skipping = true;
          this.#parts = [];
          this.#size = 0;
          this.#onOversize();
        } else if (piece.length > 0) {
          // a piece that ends a line is used before this returns; one kept for the next chunk is
          // copied (the stream may reuse its buffers), once: never the whole line again
          this.#parts.push(nl < 0 ? Buffer.from(piece) : piece);
          this.#size += piece.length;
        }
      }
      if (nl < 0) break;
      if (!this.#skipping) this.#emit();
      this.#skipping = false;
      this.#parts = [];
      this.#size = 0;
      start = nl + 1;
    }
  }

  /** The stream ended: a last line without a newline still counts. */
  end(): void {
    if (!this.#skipping && this.#size > 0) this.#emit();
    this.#parts = [];
    this.#size = 0;
  }

  #emit(): void {
    const line = this.#decoder.decode(Buffer.concat(this.#parts)).replace(/\r$/, '');
    if (line.trim() !== '') this.#onLine(line);
  }
}
