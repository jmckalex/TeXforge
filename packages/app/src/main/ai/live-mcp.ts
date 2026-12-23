/**
 * The socket that TeXforge's five tools are offered on to Claude Code (docs/24-ai-side-bar.md): a
 * Unix socket in a new folder that only the user can read. It takes one connection (TeXforge
 * started with --connect by Claude Code, main/mcp-mode.ts) and then stops listening; on that
 * connection runs TeXforge's own MCP server (mcp/server.ts) with the tools of shared/ai-tools.ts.
 * The folder is removed as soon as the connection has come, which needs the path no longer, so
 * that none is left behind however the relay, Claude Code or TeXforge ends.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { LineReader } from '../../mcp/jsonrpc.ts';
import { McpServer, toolError, type ToolDef } from '../../mcp/server.ts';
import type { AiToolName, AiToolResult } from '../../shared/ai-api.ts';
import { AI_TOOLS } from '../../shared/ai-tools.ts';

export interface LiveMcp {
  /** The socket's path, which is there until the one connection has come. */
  socket: string;
  /** Whether the one connection has come and is still open. */
  readonly connected: boolean;
  /** Ends the connection, and removes the folder if it is still there. */
  close(): void;
}

/** The longest path of a Unix socket on a Mac, in bytes. */
const MAX_SOCKET_PATH = 103;
const SOCKET = 'mcp.sock';

/** A new folder, which mkdtemp makes readable by the user only; under /tmp if a socket in it would have too long a path. */
function ownFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-ai-'));
  if (Buffer.byteLength(path.join(dir, SOCKET)) <= MAX_SOCKET_PATH) return dir;
  fs.rmdirSync(dir);
  return fs.mkdtempSync('/tmp/texforge-ai-');
}

/**
 * Claude Code writes a successful result longer than 50 000 characters to a file, which it cannot
 * read without tools of its own, and read_file returns up to 60 000. A tool can raise that limit
 * in the list of tools, to 500 000 at most; a ToolDef has no _meta, so it is added to the line.
 */
const RESULT_CHARS = 500_000;

function withResultLimit(line: string): string {
  if (!line.includes('"tools":[')) return line; // in the text of a result the quotes are escaped
  const message = JSON.parse(line) as { result: { tools: object[] } };
  message.result.tools = message.result.tools.map((t) => ({ ...t, _meta: { 'anthropic/maxResultSizeChars': RESULT_CHARS } }));
  return JSON.stringify(message);
}

export async function openLiveMcp(o: {
  version: string;
  run: (name: AiToolName, args: Record<string, unknown>) => Promise<AiToolResult>;
  log(line: string): void;
}): Promise<LiveMcp> {
  const tools: ToolDef[] = AI_TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.schema,
    annotations: { readOnlyHint: t.readOnly, destructiveHint: false, idempotentHint: t.readOnly, openWorldHint: false },
    async run(args) {
      const r = await o.run(t.name, args);
      return r.ok ? { content: [{ type: 'text', text: r.text }] } : toolError(r.text);
    },
  }));
  const dir = ownFolder();
  const socket = path.join(dir, SOCKET);
  const removeFolder = (): void => fs.rmSync(dir, { recursive: true, force: true });
  let connection: net.Socket | null = null;
  const server = net.createServer((s) => {
    if (connection) return void s.destroy();
    connection = s;
    server.close(); // no second connection
    removeFolder();
    const mcp = new McpServer({
      info: { name: 'texforge', title: 'TeXforge', version: o.version },
      instructions: 'The project open in TeXforge. Paths are relative to the project folder.',
      tools,
      write: (line) => {
        if (s.writable) s.write(`${withResultLimit(line)}\n`);
      },
      log: o.log,
    });
    const reader = new LineReader(
      (line) => mcp.receive(line),
      () => mcp.oversize(),
    );
    s.on('data', (chunk: Buffer) => reader.push(chunk));
    s.on('error', (e) => o.log(`the tools' connection: ${e.message}`));
    s.on('close', () => mcp.close());
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
  } catch (e) {
    removeFolder();
    throw e;
  }
  server.on('error', (e) => o.log(`the tools' socket: ${e.message}`));
  return {
    socket,
    get connected() {
      return connection !== null && connection.readable && connection.writable;
    },
    close() {
      if (server.listening) server.close();
      connection?.destroy();
      removeFolder();
    },
  };
}
