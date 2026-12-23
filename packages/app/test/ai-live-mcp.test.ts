// The link between Claude Code and an open window (docs/24-ai-side-bar.md): TeXforge started with
// --connect only passes lines on (main/mcp-mode.ts) to a private socket that serves TeXforge's
// five tools (main/ai/live-mcp.ts). Electron is stood in for: the relay runs in the test.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, test, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  app: {
    getPath: vi.fn((_name: string) => '/home/u/TeXforge'),
    setPath: vi.fn((_name: string, _folder: string) => undefined),
    disableHardwareAcceleration: vi.fn(),
    setActivationPolicy: vi.fn(),
    exit: vi.fn(),
    whenReady: vi.fn((): Promise<void> => Promise.resolve()),
  },
}));
vi.mock('electron', () => electron);

const { relayTarget, startMcpMode, startRelay } = await import('../src/main/mcp-mode.ts');
const { openLiveMcp } = await import('../src/main/ai/live-mcp.ts');
const { AI_TOOLS } = await import('../src/shared/ai-tools.ts');

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  vi.clearAllMocks();
});

/** A socket server in a folder of its own. */
async function listen(onConnection: (s: net.Socket) => void): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-relay-'));
  const socket = path.join(dir, 's');
  const server = net.createServer(onConnection);
  await new Promise<void>((r) => server.listen(socket, r));
  cleanups.push(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return socket;
}

/** A process's standard streams, with what it wrote. */
function streams() {
  const io = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() };
  const wrote = { out: '', err: '' };
  io.stdout.on('data', (d) => (wrote.out += String(d)));
  io.stderr.on('data', (d) => (wrote.err += String(d)));
  return { io, wrote };
}

/** Runs `startMcpMode` as if the process had these arguments. */
function startWith(args: string[], io = streams().io): void {
  const argv = process.argv;
  process.argv = ['TeXforge', ...args];
  try {
    startMcpMode(null, io);
  } finally {
    process.argv = argv;
  }
}

describe('relayTarget', () => {
  test('the absolute path after --connect, or null', () => {
    expect(relayTarget(['/Applications/TeXforge.app/Contents/MacOS/TeXforge', '--connect', '/tmp/x/mcp.sock'])).toBe('/tmp/x/mcp.sock');
    expect(relayTarget(['electron', '/repo/packages/app', '--connect', '/tmp/s'])).toBe('/tmp/s');
    expect(relayTarget(['app'])).toBeNull();
    expect(relayTarget(['app', '--connect'])).toBeNull();
    expect(relayTarget(['app', '--connect', ''])).toBeNull();
    expect(relayTarget(['app', '--connect', 'relative/mcp.sock'])).toBeNull();
    expect(relayTarget(['app', '--project', '/p'])).toBeNull();
  });
});

/** Unix sockets: not on Windows. */
const onUnix = process.platform !== 'win32';

describe.runIf(onUnix)('the relay', () => {
  test('passes lines both ways, and ends when its input closes', async () => {
    const socket = await listen((s) => s.on('data', (d) => s.write(`re ${String(d)}`)));
    const { io, wrote } = streams();
    const end = vi.fn();
    startRelay(socket, end, io);
    io.stdin.write('one\n');
    await vi.waitFor(() => expect(wrote.out).toBe('re one\n'));
    expect(end).not.toHaveBeenCalled();
    io.stdin.end();
    await vi.waitFor(() => expect(end).toHaveBeenCalled());
    expect(end.mock.calls).toEqual([[0]]);
  });

  test('ends when the window closes the connection', async () => {
    const socket = await listen((s) => s.end());
    const end = vi.fn();
    startRelay(socket, end, streams().io);
    await vi.waitFor(() => expect(end.mock.calls).toEqual([[0]]));
  });

  test('no socket: it says so and ends with 1, once', async () => {
    const { io, wrote } = streams();
    const end = vi.fn();
    startRelay(path.join(os.tmpdir(), 'tf-relay-none', 's'), end, io);
    await vi.waitFor(() => expect(end).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(end.mock.calls).toEqual([[1]]);
    expect(wrote.err).toMatch(/^texforge-mcp: .*ENOENT/);
  });

  test('a reader that has gone ends it, with no uncaught error', async () => {
    const socket = await listen(() => undefined);
    const { io } = streams();
    const end = vi.fn();
    startRelay(socket, end, io);
    io.stdout.destroy(new Error('write EPIPE'));
    await vi.waitFor(() => expect(end.mock.calls).toEqual([[0]]));
  });
});

/** Speaks MCP on a connection, as Claude Code does. */
function mcpClient(input: NodeJS.ReadableStream, output: NodeJS.WritableStream) {
  const waiting = new Map<number, (m: Record<string, any>) => void>();
  let buffer = '';
  let id = 0;
  input.on('data', (d) => {
    buffer += String(d);
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const m = JSON.parse(buffer.slice(0, i)) as Record<string, any>;
      buffer = buffer.slice(i + 1);
      waiting.get(m.id)?.(m);
    }
  });
  const send = (m: Record<string, unknown>): void => void output.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const request = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> =>
    new Promise((done) => {
      waiting.set(++id, done);
      send({ id, method, params });
    });
  return {
    request,
    async initialize() {
      const answer = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      send({ method: 'notifications/initialized' });
      return answer;
    },
    call: async (name: string, args: Record<string, unknown>) => (await request('tools/call', { name, arguments: args })).result,
  };
}

async function connect(socket: string): Promise<net.Socket> {
  const s = net.connect(socket);
  cleanups.push(() => s.destroy());
  await new Promise<void>((done, failed) => {
    s.once('connect', done);
    s.once('error', failed);
  });
  return s;
}

describe.runIf(onUnix)('openLiveMcp', () => {
  const run = vi.fn(async (name: string, _args: Record<string, unknown>) => ({ ok: true, text: `ran ${name}` }));
  const open = async () => {
    const live = await openLiveMcp({ version: '1.2.3', run, log: () => undefined });
    cleanups.push(() => live.close());
    return live;
  };

  test('a new folder that only the user can read, with a socket short enough for a Mac', async () => {
    const live = await open();
    const other = await open();
    const dir = path.dirname(live.socket);
    expect(path.dirname(other.socket)).not.toBe(dir);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(live.socket).isSocket()).toBe(true);
    expect(Buffer.byteLength(live.socket)).toBeLessThanOrEqual(103);
  });

  test('a temporary folder with a long path: the socket goes under /tmp', async () => {
    const long = fs.mkdtempSync(path.join(os.tmpdir(), `tf-long-${'x'.repeat(100)}`));
    const was = process.env.TMPDIR;
    process.env.TMPDIR = long;
    try {
      const live = await open();
      expect(live.socket.startsWith('/tmp/')).toBe(true);
      expect(fs.statSync(live.socket).isSocket()).toBe(true);
      expect(fs.readdirSync(long)).toEqual([]);
    } finally {
      process.env.TMPDIR = was;
      fs.rmSync(long, { recursive: true, force: true });
    }
  });

  test("offers TeXforge's five tools, each marked as read only or not", async () => {
    const live = await open();
    const s = await connect(live.socket);
    const client = mcpClient(s, s);
    expect((await client.initialize()).result.serverInfo).toEqual({ name: 'texforge', title: 'TeXforge', version: '1.2.3' });
    const { tools } = (await client.request('tools/list')).result;
    expect(tools.map((t: any) => t.name)).toEqual(['read_file', 'list_files', 'edit_file', 'insert_at_cursor', 'problems']);
    for (const [i, t] of AI_TOOLS.entries()) {
      expect(tools[i]).toMatchObject({ title: t.title, description: t.description, inputSchema: t.schema, annotations: { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false } });
    }
    // Claude Code writes a longer result to a file, which it cannot read without tools of its own
    for (const t of tools) expect(t._meta).toEqual({ 'anthropic/maxResultSizeChars': 500_000 });
  });

  test('a call is run; ok false is a tool error with the same text; a bad argument is not run', async () => {
    const live = await open();
    const s = await connect(live.socket);
    const client = mcpClient(s, s);
    await client.initialize();
    run.mockClear();
    expect(await client.call('read_file', { path: 'main.tex', from_line: 2 })).toEqual({ content: [{ type: 'text', text: 'ran read_file' }] });
    expect(run).toHaveBeenLastCalledWith('read_file', { path: 'main.tex', from_line: 2 });
    run.mockResolvedValueOnce({ ok: false, text: 'old_text is not in main.tex.' });
    expect(await client.call('edit_file', { path: 'main.tex', old_text: 'a', new_text: 'b' })).toEqual({ content: [{ type: 'text', text: 'old_text is not in main.tex.' }], isError: true });
    run.mockClear();
    expect((await client.call('edit_file', { path: 'main.tex' })).isError).toBe(true);
    expect(run).not.toHaveBeenCalled();
    // only these five tools are there
    expect((await client.request('tools/call', { name: 'write_file', arguments: {} })).error.message).toMatch(/Unknown tool/);
  });

  test('takes one connection, then no other', async () => {
    const live = await open();
    expect(live.connected).toBe(false);
    const first = await connect(live.socket);
    const client = mcpClient(first, first);
    await client.initialize();
    expect(live.connected).toBe(true);
    await expect(connect(live.socket)).rejects.toMatchObject({ code: expect.stringMatching(/ENOENT|ECONNREFUSED/) });
    expect((await client.request('ping')).result).toEqual({});
    first.end();
    await vi.waitFor(() => expect(live.connected).toBe(false));
  });

  test('close() ends the connection and removes the folder', async () => {
    const live = await open();
    const s = await connect(live.socket);
    s.resume();
    await vi.waitFor(() => expect(live.connected).toBe(true));
    const closed = new Promise((done) => s.once('close', done));
    live.close();
    await closed;
    expect(live.connected).toBe(false);
    expect(fs.existsSync(path.dirname(live.socket))).toBe(false);
    live.close(); // once more does nothing
    const unused = await open();
    unused.close();
    expect(fs.existsSync(path.dirname(unused.socket))).toBe(false);
  });

  test('once the one connection has come the folder is gone, and the connection stays', async () => {
    const live = await open();
    const s = await connect(live.socket);
    await vi.waitFor(() => expect(live.connected).toBe(true));
    // so nothing is left however TeXforge, Claude Code or the relay ends from here on
    expect(fs.existsSync(path.dirname(live.socket))).toBe(false);
    const client = mcpClient(s, s);
    await client.initialize();
    expect((await client.request('ping')).result).toEqual({});
    s.destroy();
    await vi.waitFor(() => expect(live.connected).toBe(false));
    live.close();
  });

  test('through the relay, as Claude Code reaches it', async () => {
    const live = await open();
    const { io } = streams();
    const end = vi.fn();
    startRelay(live.socket, end, io);
    const client = mcpClient(io.stdout, io.stdin);
    await client.initialize();
    expect(await client.call('problems', {})).toEqual({ content: [{ type: 'text', text: 'ran problems' }] });
    live.close();
    await vi.waitFor(() => expect(end.mock.calls).toEqual([[0]]));
  });
});

describe('TeXforge started with TEXFORGE_MCP=1', () => {
  const own = (): string => electron.app.setPath.mock.calls.find((c) => c[0] === 'userData')![1];

  test.runIf(onUnix)('with --connect: quits a moment after the window has closed, so that Chromium writes nothing back into the removed folder', async () => {
    let connected: net.Socket | null = null;
    const socket = await listen((s) => (connected = s));
    startWith(['--connect', socket]);
    await vi.waitFor(() => expect(connected).not.toBeNull());
    const closed = Date.now();
    connected!.end();
    await vi.waitFor(() => expect(electron.app.exit).toHaveBeenCalledWith(0));
    expect(Date.now() - closed).toBeGreaterThanOrEqual(150);
  });

  test.runIf(onUnix)("with --connect: nothing is shown, TeXforge's folders are not read, and Chromium's is removed", async () => {
    let connected: net.Socket | null = null;
    const socket = await listen((s) => (connected = s));
    const data = process.env.TEXFORGE_DATA_DIR;
    startWith(['--connect', socket]);
    const folder = own();
    expect(fs.existsSync(folder)).toBe(true);
    expect(electron.app.setPath).toHaveBeenCalledWith('sessionData', folder);
    expect(electron.app.disableHardwareAcceleration).toHaveBeenCalled();
    if (process.platform === 'darwin') expect(electron.app.setActivationPolicy).toHaveBeenCalledWith('prohibited');
    await vi.waitFor(() => expect(connected).not.toBeNull());
    expect(electron.app.exit).not.toHaveBeenCalled();
    connected!.end();
    await vi.waitFor(() => expect(electron.app.exit).toHaveBeenCalledWith(0));
    expect(fs.existsSync(folder)).toBe(false);
    expect(electron.app.getPath).not.toHaveBeenCalled();
    expect(process.env.TEXFORGE_DATA_DIR).toBe(data);
  });

  test("without it, the server: TeXforge's settings folder is taken before Chromium gets its own", () => {
    const data = process.env.TEXFORGE_DATA_DIR;
    electron.app.whenReady.mockImplementationOnce(() => new Promise<void>(() => undefined));
    try {
      startWith(['--project', '/p']);
      cleanups.push(() => fs.rmSync(own(), { recursive: true, force: true }));
      expect(electron.app.getPath).toHaveBeenCalledWith('userData');
      expect(electron.app.getPath.mock.invocationCallOrder[0]!).toBeLessThan(electron.app.setPath.mock.invocationCallOrder[0]!);
    } finally {
      process.env.TEXFORGE_DATA_DIR = data;
    }
  });
});
