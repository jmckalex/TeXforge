/**
 * The MCP server's protocol layer (docs/23-mcp.md §2): requests in, responses out, tools called.
 * It speaks both eras of the protocol, as a "dual-era" server:
 *
 * - the current revision, 2026-07-28: no handshake; every request names its protocol version and
 *   the client's capabilities in `params._meta` (`io.modelcontextprotocol/protocolVersion`,
 *   `…/clientCapabilities`), `server/discover` says what the server is, results carry
 *   `resultType` and the server's identity;
 * - the handshake revisions (2025-11-25, 2025-06-18, 2025-03-26): `initialize`, then
 *   `notifications/initialized`, then `tools/list` and `tools/call`.
 *
 * `ping` is answered in either. Every request is checked strictly: an unknown method, params of
 * the wrong shape, an unknown tool or a version it does not speak get JSON-RPC errors; arguments
 * that break a tool's schema get a tool error (`isError`), which the model can act on, as the
 * specification asks. Nothing but protocol is written (`write`); logs go to `log` (stderr).
 */

import { classify, errorMessage, INTERNAL_ERROR, INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND, resultMessage, RpcError, UNSUPPORTED_PROTOCOL_VERSION, type Id, type Notification, type Request } from './jsonrpc.ts';
import { validate, type Schema } from './schema.ts';

export const MODERN_VERSIONS = ['2026-07-28'] as const;
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const META_SERVER = 'io.modelcontextprotocol/serverInfo';

/** Requests worked on at once; more are refused until one finishes. */
export const MAX_IN_FLIGHT = 16;
/** The largest response written (bytes of JSON). */
export const MAX_RESPONSE_BYTES = 24 << 20;

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' };

export interface ToolResult {
  content: Content[];
  isError?: boolean;
}

export interface ToolContext {
  /** Aborted when the client cancels the request or the server closes. */
  signal: AbortSignal;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  /** All of TeXforge's tools only read (none writes a project file); `open_in_app` asks the app to show a file. */
  annotations: { readOnlyHint: boolean; destructiveHint: false; idempotentHint: boolean; openWorldHint: false };
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export interface ServerInfo {
  name: string;
  title: string;
  version: string;
}

export interface ServerOptions {
  info: ServerInfo;
  /** What the model is told about the server (initialize's and server/discover's `instructions`). */
  instructions: string;
  tools: readonly ToolDef[];
  /** One line of protocol, without its newline. */
  write(line: string): void;
  log(line: string): void;
  /** The client named itself in the handshake (what TeXforge's question and indicator call it). */
  onClient?(name: string, version: string): void;
  /**
   * Asked before each tools/list and tools/call: why no tool may be used now (MCP support turned
   * off in TeXforge's settings, enabled.ts), or null. While it says why, the list is empty and
   * every call is refused with that text.
   */
  refusal?(): string | null;
}

type Era = 'modern' | 'legacy';

/** A tool error: what went wrong, for the model. */
export function toolError(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

export class McpServer {
  readonly #o: ServerOptions;
  readonly #tools: Map<string, ToolDef>;
  /** The handshake's version, once `initialize` has been answered. */
  #legacy: string | null = null;
  #initializedNoted = false;
  readonly #inFlight = new Map<Id, AbortController>();
  #closed = false;

  constructor(o: ServerOptions) {
    this.#o = o;
    this.#tools = new Map(o.tools.map((t) => [t.name, t]));
  }

  /** The handshake's protocol version, or null (none yet, or modern requests only). */
  get legacyVersion(): string | null {
    return this.#legacy;
  }

  /** One line from the client. */
  receive(line: string): void {
    if (this.#closed) return;
    const m = classify(line);
    switch (m.kind) {
      case 'invalid':
        this.#o.write(errorMessage(m.id, m.code, m.message));
        return;
      case 'ignore':
        return;
      case 'notification':
        this.#notification(m.notification);
        return;
      case 'request':
        void this.#request(m.request);
        return;
    }
  }

  /** A line longer than the reader takes: answered without an id (it could not be read). */
  oversize(): void {
    if (!this.#closed) this.#o.write(errorMessage(null, INVALID_REQUEST, 'Invalid Request: the message is too long'));
  }

  /** The client has gone: every request in flight is abandoned. */
  close(): void {
    this.#closed = true;
    for (const c of this.#inFlight.values()) c.abort();
    this.#inFlight.clear();
  }

  #notification(n: Notification): void {
    switch (n.method) {
      case 'notifications/initialized':
        this.#initializedNoted = true;
        return;
      case 'notifications/cancelled': {
        const id = n.params?.requestId;
        if ((typeof id === 'string' || typeof id === 'number') && this.#inFlight.has(id)) {
          this.#inFlight.get(id)!.abort();
          // no response is sent for it (the specification forbids one)
          this.#inFlight.delete(id);
        }
        return;
      }
      default:
        // other notifications (progress, roots…) mean nothing to this server
        return;
    }
  }

  async #request(r: Request): Promise<void> {
    if (this.#inFlight.has(r.id)) {
      this.#o.write(errorMessage(r.id, INVALID_REQUEST, 'Invalid Request: a request with this id is still in progress'));
      return;
    }
    if (this.#inFlight.size >= MAX_IN_FLIGHT) {
      this.#o.write(errorMessage(r.id, INVALID_REQUEST, `Invalid Request: more than ${MAX_IN_FLIGHT} requests at once`));
      return;
    }
    const controller = new AbortController();
    this.#inFlight.set(r.id, controller);
    let out: string;
    try {
      const { era, result } = await this.#dispatch(r, controller.signal);
      const body = era === 'modern' ? { resultType: 'complete', ...(result as object), _meta: { [META_SERVER]: { name: this.#o.info.name, version: this.#o.info.version } } } : result;
      out = resultMessage(r.id, body);
      if (out.length > MAX_RESPONSE_BYTES) out = errorMessage(r.id, INTERNAL_ERROR, 'Internal error: the answer is too large');
    } catch (e) {
      if (e instanceof RpcError) out = errorMessage(r.id, e.code, e.message, e.data);
      else {
        this.#o.log(`internal error in ${r.method}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
        out = errorMessage(r.id, INTERNAL_ERROR, 'Internal error');
      }
    }
    // cancelled meanwhile, or the server closed: nothing is sent
    if (this.#inFlight.get(r.id) !== controller || this.#closed) return;
    this.#inFlight.delete(r.id);
    this.#o.write(out);
  }

  /** Which era a request belongs to, from its `_meta`; throws the errors the specification names. */
  #era(r: Request): Era {
    const meta = r.params?._meta;
    if (meta !== undefined && (meta === null || typeof meta !== 'object' || Array.isArray(meta))) throw new RpcError(INVALID_PARAMS, 'Invalid params: _meta must be an object');
    const m = meta as Record<string, unknown> | undefined;
    if (m && META_VERSION in m) {
      const v = m[META_VERSION];
      if (typeof v !== 'string') throw new RpcError(INVALID_PARAMS, `Invalid params: _meta["${META_VERSION}"] must be a string`);
      if (!(MODERN_VERSIONS as readonly string[]).includes(v)) {
        throw new RpcError(UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', { supported: [...SUPPORTED_VERSIONS], requested: v.slice(0, 64) });
      }
      const caps = m[META_CAPABILITIES];
      if (caps === null || typeof caps !== 'object' || Array.isArray(caps)) throw new RpcError(INVALID_PARAMS, `Invalid params: _meta["${META_CAPABILITIES}"] is required`);
      return 'modern';
    }
    return 'legacy';
  }

  async #dispatch(r: Request, signal: AbortSignal): Promise<{ era: Era; result: unknown }> {
    const era = r.method === 'initialize' ? 'legacy' : this.#era(r);
    if (era === 'legacy') {
      if (r.method === 'initialize') return { era, result: this.#initialize(r) };
      if (r.method === 'ping') return { era, result: {} };
      if (this.#legacy === null) {
        if (r.method === 'server/discover') throw new RpcError(INVALID_PARAMS, `Invalid params: server/discover needs _meta["${META_VERSION}"] and _meta["${META_CAPABILITIES}"]`);
        throw new RpcError(INVALID_REQUEST, `Invalid Request: send initialize first, or name the protocol version in _meta["${META_VERSION}"] (supported: ${SUPPORTED_VERSIONS.join(', ')})`);
      }
    }
    switch (r.method) {
      case 'ping':
        return { era, result: {} };
      case 'server/discover':
        if (era !== 'modern') break;
        noParams(r, []);
        return { era, result: { supportedVersions: [...SUPPORTED_VERSIONS], capabilities: { tools: {} }, instructions: this.#o.instructions } };
      case 'tools/list':
        return { era, result: this.#list(r) };
      case 'tools/call':
        return { era, result: await this.#call(r, signal) };
      case 'initialize':
        break;
    }
    throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${r.method.slice(0, 64)}`);
  }

  #initialize(r: Request): unknown {
    if (this.#legacy !== null) throw new RpcError(INVALID_REQUEST, 'Invalid Request: already initialized');
    const p = r.params ?? {};
    if (typeof p.protocolVersion !== 'string' || p.protocolVersion.length > 64) throw new RpcError(INVALID_PARAMS, 'Invalid params: protocolVersion must be a string');
    if (p.capabilities === null || typeof p.capabilities !== 'object' || Array.isArray(p.capabilities)) throw new RpcError(INVALID_PARAMS, 'Invalid params: capabilities must be an object');
    const info = p.clientInfo as Record<string, unknown> | undefined;
    if (info === null || typeof info !== 'object' || typeof info.name !== 'string' || typeof info.version !== 'string') throw new RpcError(INVALID_PARAMS, 'Invalid params: clientInfo must have a name and a version');
    // the client's version if it is one of the handshake revisions, else the newest of them
    const version = (LEGACY_VERSIONS as readonly string[]).includes(p.protocolVersion) ? p.protocolVersion : LEGACY_VERSIONS[0];
    this.#legacy = version;
    this.#o.log(`initialize: ${String(info.name).slice(0, 80)} ${String(info.version).slice(0, 40)}, protocol ${version}`);
    this.#o.onClient?.(info.name, info.version);
    return {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { ...this.#o.info },
      instructions: this.#o.instructions,
    };
  }

  #list(r: Request): unknown {
    noParams(r, ['cursor']);
    if (r.params?.cursor !== undefined) throw new RpcError(INVALID_PARAMS, 'Invalid params: unknown cursor (the list has one page)');
    if (this.#o.refusal?.()) return { tools: [] };
    return {
      tools: [...this.#tools.values()].map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } })),
    };
  }

  async #call(r: Request, signal: AbortSignal): Promise<ToolResult> {
    noParams(r, ['name', 'arguments']);
    const name = r.params?.name;
    if (typeof name !== 'string') throw new RpcError(INVALID_PARAMS, 'Invalid params: name must be a string');
    const refused = this.#o.refusal?.();
    if (refused) return toolError(refused);
    const tool = this.#tools.get(name);
    if (!tool) throw new RpcError(INVALID_PARAMS, `Unknown tool: ${name.slice(0, 64)}`);
    const args = r.params?.arguments ?? {};
    if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new RpcError(INVALID_PARAMS, 'Invalid params: arguments must be an object');
    const problem = validate(tool.inputSchema, args);
    if (problem) return toolError(`Invalid arguments: ${problem}.`);
    try {
      return await tool.run(args as Record<string, unknown>, { signal });
    } catch (e) {
      if (e instanceof RpcError) throw e;
      if (signal.aborted) return toolError('Cancelled.');
      this.#o.log(`${name} failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      return toolError(`${tool.title} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Params may hold only these keys (and `_meta`). */
function noParams(r: Request, allowed: readonly string[]): void {
  for (const k of Object.keys(r.params ?? {})) {
    if (k !== '_meta' && !allowed.includes(k)) throw new RpcError(INVALID_PARAMS, `Invalid params: unknown parameter ${JSON.stringify(k.slice(0, 64))}`);
  }
}
