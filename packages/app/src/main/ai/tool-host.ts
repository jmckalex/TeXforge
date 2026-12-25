/**
 * The AI side bar's tools are the original's (docs/23-mcp.md §9): main starts TeXforge's own MCP
 * server for one project, as Contents/Resources/bin/texforge-mcp does (the app's own program with
 * TEXFORGE_MCP=1), asks it for its tools, gives them to whatever model answers, and passes each
 * call on. The server reaches the open window through the original's link (main/assistant/), so
 * that the project's question, the review of edits, the status bar's line and Disconnect are the
 * original's. Nothing of Electron here, so that the unit tests use it as main does.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { LineReader, MAX_LINE_BYTES } from '../../mcp/jsonrpc.ts';
import { checkSchema, type Schema } from '../../mcp/schema.ts';
import { MAX_RESPONSE_BYTES } from '../../mcp/server.ts';
import type { AiToolAnswer, AiToolContent, AiToolSpec } from '../../shared/ai-tool-set.ts';
import { SIDE_BAR_OWN_ENV, SIDE_BAR_TICKET_ENV } from '../../shared/assistant-api.ts';
import { isWithin } from '../paths.ts';

// ---------------------------------------------------------------- what starts the server

/**
 * The names of TeXforge's environment that the server gets, in capitals (Windows does not tell
 * the case apart), besides the LC_ names. TeXforge may have been started from a shell that holds
 * a model's key: nothing that is not named here reaches the server, or a program it starts.
 */
const KEPT = new Set([
  'HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'SHELL',
  // TeXforge's own: where its settings, data and resources are, and how it runs
  'TEXFORGE_USER_DATA', 'TEXFORGE_DATA_DIR', 'TEXFORGE_CONFIG_DIR', 'TEXFORGE_RESOURCES_DIR', 'TEXFORGE_HEADLESS', 'TEXFORGE_GPU_RASTER',
  // what mcp-mode and the sessions read besides: development's own TeX trees, engines and tools
  // (core's host/resources.ts), which a packaged TeXforge has taken out already
  'MPTIKZ_DIR', 'TEXFORGE_ENGINE_DIR', 'TEXFORGE_TEXDIST_DIR', 'TEXFORGE_CHKTEX_DIR', 'TEXFORGE_BIBLIFY', 'TEXFORGE_BIBTEX', 'TEXFORGE_TEXMF', 'TEXFORGE_TREE', 'TEXFORGE_MIKTEX', 'TEXFORGE_LUATEX_VAR', 'TEXFORGE_LUALATEX_BUILD', 'TEXFORGE_DVIPS_PDF', 'TEXFORGE_DOC_TREE',
  // Linux: the data and settings folders, and the display Electron does not start without
  'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY',
  // Windows: what a program needs to start, and to find its folders
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
]);

/** A folder with its links followed, or as it is written if it is not there. */
function real(folder: string): string {
  try {
    return fs.realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
}

/** PATH without what is relative or lies in the project, whose files may be anyone's (as for Claude Code). */
function safePath(value: string, root: string): string {
  const project = real(root);
  return value.split(path.delimiter).filter((d) => path.isAbsolute(d) && !isWithin(project, real(d))).join(path.delimiter);
}

/**
 * What starts the app's own MCP server on a project: the packaged app, or in development the app's
 * folder. `own`: the side bar's own reading rules hold, which the server keeps for a snippet.
 */
export function serverCommand(o: { app: { command: string; args: string[] }; root: string; ticket: string; env: NodeJS.ProcessEnv; own?: boolean }): { command: string; args: string[]; env: Record<string, string> } {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(o.env)) {
    const upper = name.toUpperCase();
    if (value === undefined || !(KEPT.has(upper) || upper.startsWith('LC_'))) continue;
    env[name] = upper === 'PATH' ? safePath(value, o.root) : value;
  }
  env.TEXFORGE_MCP = '1';
  env[SIDE_BAR_TICKET_ENV] = o.ticket;
  if (o.own) env[SIDE_BAR_OWN_ENV] = '1';
  return { command: o.app.command, args: [...o.app.args, '--project', o.root], env };
}

// ---------------------------------------------------------------- the host

export interface ToolHost {
  /** The server's tools; starts it if it does not run. Rejects with an Error in words for the user if it cannot be started. */
  tools(signal?: AbortSignal): Promise<readonly AiToolSpec[]>;
  /** One call; an answer that is no success is ok: false. After an abort the server is told, and the promise rejects at once. */
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolAnswer>;
  /** Ends the server: its input is closed, then SIGTERM after 2 s, then SIGKILL after 5 s. */
  close(): void;
  /** Whether a process of it still runs, and when none does any more (for quitting). */
  busy(): boolean;
  ended(): Promise<void>;
}

/** The protocol version asked of the server: a revision with the handshake (mcp/server.ts). */
const PROTOCOL = '2025-11-25';
/** After its input is closed, SIGTERM; after SIGTERM, SIGKILL (ms), as for Claude Code in the side bar. */
const TERM_MS = 2000;
const KILL_MS = 5000;
/** The longest the server may take to answer initialize, or a ping after a call was aborted (ms). */
const ANSWER_MS = 30_000;
/** A server that ended by itself is started again at most MAX_RESTARTS times in RESTART_MS. */
const MAX_RESTARTS = 3;
const RESTART_MS = 60_000;
/** Of the server's error output, so many lines a minute go to the log, each so long. */
const LOG_LINES = 100;
const LOG_CHARS = 1000;
/** Bounds on what the server says of a tool. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const TITLE_CHARS = 200;
const DESCRIPTION_CHARS = 4000;
const SCHEMA_CHARS = 16_000;

/** An answer of the server's: its result, or a JSON-RPC error. */
type Reply = { result?: unknown; error?: { message?: unknown } };

interface Waiting {
  method: string;
  resolve(reply: Reply): void;
  reject(error: Error): void;
}

/** One server process. */
interface Server {
  child: ChildProcessWithoutNullStreams;
  /** The requests not yet answered, by id. */
  waiting: Map<number, Waiting>;
  /** Requests cancelled: an answer may still be on its way. */
  cancelled: Set<number>;
  /** The last request's id. */
  id: number;
  /** The handshake, and that it is done. */
  ready: Promise<void>;
  up: boolean;
  /** Why no further request goes to it, in words; null while it serves. */
  gone: string | null;
  /** The last line it wrote to its error output. */
  said: string;
  /** A ping after an abort has no answer yet. */
  probing: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const words = (text: string): AiToolContent => ({ type: 'text', text });

/** What `p` gives, unless `signal` aborts first. */
function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = (): void => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void p.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** `text` cut to `max` characters, never through one that takes two. */
function bounded(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

const TYPES: ReadonlySet<unknown> = new Set(['object', 'string', 'integer', 'number', 'boolean', 'array']);
const NUMBERS = ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'];

/** Whether `v` has the shape of mcp/schema.ts's Schema, so that checkSchema can read it. */
function shaped(v: unknown, depth: number): boolean {
  return (
    isObj(v) && depth < 8 && TYPES.has(v.type) &&
    (v.properties === undefined || (isObj(v.properties) && Object.values(v.properties).every((p) => shaped(p, depth + 1)))) &&
    (v.items === undefined || shaped(v.items, depth + 1)) &&
    (v.required === undefined || (Array.isArray(v.required) && v.required.every((r) => typeof r === 'string'))) &&
    (v.enum === undefined || Array.isArray(v.enum)) &&
    (v.description === undefined || typeof v.description === 'string') &&
    (v.pattern === undefined || typeof v.pattern === 'string') &&
    NUMBERS.every((k) => v[k] === undefined || Number.isFinite(v[k]))
  );
}

/** `v` as a tool's arguments' schema of mcp/schema.ts's kind, or null. */
function argumentsSchema(v: unknown): Schema | null {
  if (!shaped(v, 0) || JSON.stringify(v).length > SCHEMA_CHARS) return null;
  const schema = v as Schema;
  return schema.type === 'object' && checkSchema(schema).length === 0 ? schema : null;
}

export function createToolHost(o: {
  /** What starts the server, its environment included (`serverCommand`); asked at each start, because a ticket is good for one. */
  command: () => { command: string; args: string[]; env: Record<string, string> };
  client: { name: string; version: string };
  log(line: string): void;
  /** For the tests: the longest the server may take to answer (ms). */
  answerMs?: number;
}): ToolHost {
  const answerMs = o.answerMs ?? ANSWER_MS;
  const silent = `it did not answer within ${answerMs / 1000} seconds`;
  let current: Server | null = null;
  /** The last server ended by itself: the next start is a restart, and these are when the last were. */
  let crashed = false;
  let restarts: number[] = [];
  /** Every process started and not yet ended, and who waits for there to be none. */
  const children = new Set<ChildProcessWithoutNullStreams>();
  const idle: Array<() => void> = [];

  function gone(child: ChildProcessWithoutNullStreams): void {
    children.delete(child);
    if (children.size === 0) for (const done of idle.splice(0)) done();
  }

  /** The server, started if none serves. One that keeps ending by itself is left alone for a while. */
  function server(): Server {
    if (current && current.gone === null) return current;
    if (crashed) {
      const now = Date.now();
      restarts = restarts.filter((t) => now - t < RESTART_MS);
      if (restarts.length >= MAX_RESTARTS) throw new Error('TeXforge’s tools stopped several times in a minute, so they were not started again. Try again in a minute.');
      restarts.push(now);
    }
    current = start();
    crashed = false;
    return current;
  }

  /** What the server writes to its error output goes to the log, bounded; its last line is kept. */
  function errorOutput(s: Server): { push(chunk: Buffer): void; end(): void } {
    let since = 0;
    let lines = 0;
    let left = 0;
    const tell = (): void => {
      if (left > 0) o.log(`tool server: ${left} more lines left out`);
      left = 0;
    };
    const reader = new LineReader(
      (line) => {
        s.said = bounded(line.replace(/^texforge-mcp: /, '').trim(), 300) || s.said;
        const now = Date.now();
        if (now - since >= 60_000) {
          tell();
          since = now;
          lines = 0;
        }
        if (lines++ < LOG_LINES) o.log(`tool server: ${bounded(line, LOG_CHARS)}`);
        else left++;
      },
      () => undefined,
      1 << 16,
    );
    return {
      push: (chunk) => reader.push(chunk),
      end: () => {
        reader.end();
        tell();
      },
    };
  }

  function start(): Server {
    const { command, args, env } = o.command();
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const s: Server = { child, waiting: new Map(), cancelled: new Set(), id: 0, ready: Promise.resolve(), up: false, gone: null, said: '', probing: false };
    children.add(child);
    const output = new LineReader((line) => receive(s, line), () => lose(s, 'it wrote a line that is too long'), MAX_RESPONSE_BYTES);
    const errors = errorOutput(s);
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
    child.stdin.on('error', () => undefined); // it has gone: 'close' says so
    child.on('error', (e) => {
      lose(s, e.message);
      if (child.pid === undefined) gone(child); // it never started
    });
    child.on('exit', () => {
      // a process that it started may hold its output open
      const held = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 1000);
      child.once('close', () => clearTimeout(held));
    });
    child.on('close', (code, signal) => {
      errors.end();
      // what it said last is why it ended only if it ended with an error of its own
      lose(s, signal ? `it ended (signal ${signal})` : `it ended (exit code ${code})${code && s.said ? ` and said “${s.said}”` : ''}`);
      gone(child);
    });
    s.ready = initialize(s);
    s.ready.catch(() => undefined); // whoever waits for it hears it
    return s;
  }

  async function initialize(s: Server): Promise<void> {
    const timer = setTimeout(() => lose(s, silent), answerMs);
    try {
      const reply = await request(s, 'initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: o.client });
      if (reply.error) {
        lose(s, `it refused the handshake (${String(reply.error.message)})`);
        throw new Error(s.gone ?? '');
      }
      s.up = true;
      write(s, { method: 'notifications/initialized' });
    } finally {
      clearTimeout(timer);
    }
  }

  function write(s: Server, message: object): void {
    if (s.child.stdin.writable) s.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  /** One request and its answer. After an abort the server is told, and the promise rejects at once. */
  function request(s: Server, method: string, params: object, signal?: AbortSignal): Promise<Reply> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (s.gone !== null) return Promise.reject(new Error(s.gone));
    const id = ++s.id;
    return new Promise((resolve, reject) => {
      const abort = (): void => {
        if (!s.waiting.delete(id)) return;
        s.cancelled.add(id);
        write(s, { method: 'notifications/cancelled', params: { requestId: id } });
        probe(s);
        reject(signal!.reason);
      };
      const done = (): void => signal?.removeEventListener('abort', abort);
      s.waiting.set(id, {
        method,
        resolve: (reply) => {
          done();
          resolve(reply);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      signal?.addEventListener('abort', abort, { once: true });
      write(s, { id, method, params });
    });
  }

  /** After an abort: a server that answers no ping any more is stuck (a TeX loop), and is ended. */
  function probe(s: Server): void {
    if (s.probing || !s.up) return;
    s.probing = true;
    const timer = setTimeout(() => lose(s, silent), answerMs);
    const over = (): void => {
      clearTimeout(timer);
      s.probing = false;
    };
    request(s, 'ping', {}).then(over, over);
  }

  function receive(s: Server, line: string): void {
    if (s.gone !== null) return;
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch {
      m = null;
    }
    // a notification is none of ours, and this server sends no request
    if (isObj(m) && m.jsonrpc === '2.0' && typeof m.method === 'string') return;
    if (!isObj(m) || m.jsonrpc !== '2.0' || !('result' in m || 'error' in m)) return lose(s, 'it wrote what is not the protocol');
    const id = typeof m.id === 'number' ? m.id : NaN;
    const w = s.waiting.get(id);
    if (w) {
      s.waiting.delete(id);
      w.resolve(m as Reply);
    } else if (!s.cancelled.delete(id)) lose(s, 'it answered a request that was not made');
  }

  /** The server is lost by no wish of the host's: it is ended, and the next use starts another. */
  function lose(s: Server, why: string): void {
    if (s.gone !== null) return;
    crashed = true;
    o.log(`tool server: ${why}`);
    drop(s, s.up ? `TeXforge’s tools stopped: ${why}.` : `TeXforge’s tools could not be started: ${why}.`);
  }

  /** No further request goes to this server, each that waits is told why, and the process ends. */
  function drop(s: Server, why: string): void {
    s.gone = why;
    for (const w of s.waiting.values()) w.reject(new Error(w.method === 'tools/call' ? `${why} It is not known whether the call was done.` : why));
    s.waiting.clear();
    stop(s.child);
  }

  /** Closes the server's input; SIGTERM if it goes on for TERM_MS, and SIGKILL KILL_MS after that. */
  function stop(child: ChildProcessWithoutNullStreams): void {
    child.stdin.end();
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    let kill: ReturnType<typeof setTimeout> | undefined;
    const term = setTimeout(() => {
      child.kill('SIGTERM');
      kill = setTimeout(() => child.kill('SIGKILL'), KILL_MS);
    }, TERM_MS);
    child.once('exit', () => {
      clearTimeout(term);
      clearTimeout(kill);
    });
  }

  /** Ends a server the host no longer wants. */
  function end(s: Server): void {
    if (s === current) current = null;
    if (s.gone === null) drop(s, 'TeXforge’s tools were stopped.');
  }

  /** The tools as the server lists them, its words bounded; one that cannot be taken is left out. */
  function take(list: unknown[]): AiToolSpec[] {
    const taken = new Map<string, AiToolSpec>();
    for (const t of list) {
      const name = isObj(t) && typeof t.name === 'string' ? t.name : '';
      const schema = isObj(t) ? argumentsSchema(t.inputSchema) : null;
      if (!isObj(t) || !TOOL_NAME.test(name) || taken.has(name) || !schema) {
        o.log(`tool server: the tool ${JSON.stringify(bounded(name, 64))} is left out: its name or its schema cannot be taken`);
        continue;
      }
      taken.set(name, {
        name,
        title: bounded(typeof t.title === 'string' ? t.title : name, TITLE_CHARS),
        description: bounded(typeof t.description === 'string' ? t.description : '', DESCRIPTION_CHARS),
        schema,
        readOnly: isObj(t.annotations) && t.annotations.readOnlyHint === true,
      });
    }
    return [...taken.values()];
  }

  return {
    async tools(signal) {
      signal?.throwIfAborted();
      const s = server();
      await abortable(s.ready, signal);
      const reply = await request(s, 'tools/list', {}, signal);
      if (reply.error) throw new Error(`TeXforge’s tools could not be listed: ${String(reply.error.message)}.`);
      const list = isObj(reply.result) && Array.isArray(reply.result.tools) ? reply.result.tools : [];
      // the server lists none only while MCP support is off (mcp/enabled.ts); the next use asks anew
      if (list.length === 0) {
        end(s);
        throw new Error('TeXforge’s tools are not available: MCP support is turned off in Settings (AI Assistant, “Let AI assistants use TeXforge’s MCP server”).');
      }
      return take(list);
    },

    async call(name, args, signal) {
      signal?.throwIfAborted();
      const params = { name, arguments: args };
      // the server reads lines of at most MAX_LINE_BYTES, and answers a longer one without its id
      if (Buffer.byteLength(JSON.stringify(params)) > MAX_LINE_BYTES - 1024) {
        return { ok: false, content: [words('The arguments are too long for TeXforge’s tools (more than 1 MiB). Make the change in smaller parts.')] };
      }
      const s = server();
      await abortable(s.ready, signal);
      const reply = await request(s, 'tools/call', params, signal);
      if (reply.error) return { ok: false, content: [words(String(reply.error.message))] };
      const result = isObj(reply.result) ? reply.result : {};
      const content: AiToolContent[] = [];
      for (const c of Array.isArray(result.content) ? (result.content as unknown[]) : []) {
        if (isObj(c) && c.type === 'text' && typeof c.text === 'string') content.push(words(c.text));
        else if (isObj(c) && c.type === 'image' && typeof c.data === 'string' && typeof c.mimeType === 'string') content.push({ type: 'image', data: c.data, mimeType: c.mimeType });
      }
      return { ok: result.isError !== true, content };
    },

    close() {
      if (current) end(current);
    },
    busy: () => children.size > 0,
    ended: () => new Promise((resolve) => (children.size === 0 ? resolve() : void idle.push(resolve))),
  };
}
