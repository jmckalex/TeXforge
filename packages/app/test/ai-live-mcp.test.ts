// The link between Claude Code and main (docs/27-ai-side-bar.md): a private socket that serves the
// tools of one answer (main/ai/live-mcp.ts), and what passes lines to it: on a Mac the
// real /usr/bin/nc (these tests run on Macs only), elsewhere TeXforge started with --connect
// (main/mcp-mode.ts). Electron is stood in for: the relay runs in the test. The five tools of
// fixtures/five-tools.ts stand for a list of tools.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test, vi } from 'vitest';

import type { AiToolAnswer, AiToolSpec } from '../src/shared/ai-tool-set.ts';

const electron = vi.hoisted(() => ({
  app: {
    getPath: vi.fn((_name: string) => '/home/u/TeXforge'),
    setPath: vi.fn((_name: string, _folder: string) => undefined),
    disableHardwareAcceleration: vi.fn(),
    setActivationPolicy: vi.fn(),
    exit: vi.fn(),
    on: vi.fn((_event: string, _listener: (e: { preventDefault(): void }) => void) => undefined),
    whenReady: vi.fn((): Promise<void> => Promise.resolve()),
  },
}));
vi.mock('electron', () => electron);

const { relayTarget, startMcpMode, startRelay } = await import('../src/main/mcp-mode.ts');
const { linkToWindow, openLiveMcp } = await import('../src/main/ai/live-mcp.ts');
const { AI_TOOLS } = await import('./fixtures/five-tools.ts');
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const HOLDER = fileURLToPath(new URL('./fixtures/hold-tools.mjs', import.meta.url));

/** A tool's answer in words. */
const answered = (text: string, ok = true): AiToolAnswer => ({ ok, content: [{ type: 'text', text }] });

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
  const run = vi.fn(async (name: string, _args: Record<string, unknown>): Promise<AiToolAnswer> => answered(`ran ${name}`));
  const open = async () => {
    const live = await openLiveMcp({ version: '1.2.3', tools: AI_TOOLS, run, log: () => undefined });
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

  test('offers the tools it was given, each marked as read only or not', async () => {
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

  test('another list of tools is served as it is, and only it', async () => {
    const two: AiToolSpec[] = [
      { name: 'page_image', title: 'Page', description: '쪽을 그림으로 보여 줍니다.', schema: { type: 'object', properties: { page: { type: 'integer' } }, additionalProperties: false }, readOnly: true },
      { name: 'edit_buffer', title: 'Edit', description: 'Change a buffer.', schema: { type: 'object', properties: {}, additionalProperties: false }, readOnly: false },
    ];
    const live = await openLiveMcp({ version: '1.2.3', tools: two, run, log: () => undefined });
    cleanups.push(() => live.close());
    const s = await connect(live.socket);
    const client = mcpClient(s, s);
    await client.initialize();
    const { tools } = (await client.request('tools/list')).result;
    expect(tools.map((t: any) => [t.name, t.description, t.annotations.readOnlyHint])).toEqual([['page_image', '쪽을 그림으로 보여 줍니다.', true], ['edit_buffer', 'Change a buffer.', false]]);
    run.mockClear();
    await client.call('page_image', { page: 3 });
    expect(run).toHaveBeenCalledWith('page_image', { page: 3 });
    expect((await client.request('tools/call', { name: 'read_file', arguments: {} })).error.message).toMatch(/Unknown tool/);
  });

  test('a call is run; ok false is a tool error with the same text; a bad argument is not run', async () => {
    const live = await open();
    const s = await connect(live.socket);
    const client = mcpClient(s, s);
    await client.initialize();
    run.mockClear();
    expect(await client.call('read_file', { path: 'main.tex', from_line: 2 })).toEqual({ content: [{ type: 'text', text: 'ran read_file' }] });
    expect(run).toHaveBeenLastCalledWith('read_file', { path: 'main.tex', from_line: 2 });
    run.mockResolvedValueOnce(answered('old_text is not in main.tex.', false));
    expect(await client.call('edit_file', { path: 'main.tex', old_text: 'a', new_text: 'b' })).toEqual({ content: [{ type: 'text', text: 'old_text is not in main.tex.' }], isError: true });
    run.mockClear();
    expect((await client.call('edit_file', { path: 'main.tex' })).isError).toBe(true);
    expect(run).not.toHaveBeenCalled();
    // only these five tools are there
    expect((await client.request('tools/call', { name: 'write_file', arguments: {} })).error.message).toMatch(/Unknown tool/);
    // a picture goes on to the program as the answer has it
    const picture: AiToolAnswer['content'] = [{ type: 'text', text: 'page 2' }, { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }];
    run.mockResolvedValueOnce({ ok: true, content: picture });
    expect(await client.call('problems', {})).toEqual({ content: picture });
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

// ---------------------------------------------------------------- nc, the link on a Mac

/** The tests with the real /usr/bin/nc run on Macs only. */
const onMac = process.platform === 'darwin' && fs.existsSync('/usr/bin/nc');

/** A new folder, removed after the test. */
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-nc-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const unstarted = { command: '/Applications/TeXforge.app/Contents/MacOS/TeXforge', args: ['/the/app'] };

describe('what Claude Code starts to reach the window', () => {
  const socket = '/tmp/texforge-ai-x/mcp.sock';
  const itself = { command: unstarted.command, args: ['/the/app', '--connect', socket], env: { TEXFORGE_MCP: '1' } };

  /** A file of the mode `mode`, to stand for nc. */
  function file(mode: number): string {
    const f = path.join(folder(), 'nc');
    fs.writeFileSync(f, '#!/bin/sh\n', { mode });
    return f;
  }

  test.runIf(onUnix)('on a Mac, nc with -U and the socket, and no variables of ours', () => {
    const nc = file(0o755);
    expect(linkToWindow({ platform: 'darwin', app: unstarted, nc })(socket)).toEqual({ command: nc, args: ['-U', socket], env: {} });
  });

  test.runIf(onMac)('which is /usr/bin/nc', () => {
    expect(linkToWindow({ platform: 'darwin', app: unstarted })(socket)).toEqual({ command: '/usr/bin/nc', args: ['-U', socket], env: {} });
  });

  test.runIf(onUnix)('on a Mac where nc is missing or cannot be run, TeXforge itself', () => {
    const plain = file(0o644);
    for (const nc of [`${plain}-not-there`, plain, path.dirname(plain)]) {
      expect(linkToWindow({ platform: 'darwin', app: unstarted, nc })(socket), nc).toEqual(itself);
    }
  });

  test('on Linux and on Windows, TeXforge itself', () => {
    for (const platform of ['linux', 'win32'] as const) {
      expect(linkToWindow({ platform, app: unstarted, nc: process.execPath })(socket), platform).toEqual(itself);
    }
  });
});

describe.runIf(onMac)('nc between Claude Code and the window', () => {
  const run = vi.fn(async (name: string, _args: Record<string, unknown>): Promise<AiToolAnswer> => answered(`ran ${name}`));
  const open = async (answer: Parameters<typeof openLiveMcp>[0]['run'] = run) => {
    const live = await openLiveMcp({ version: '1.2.3', tools: AI_TOOLS, run: answer, log: () => undefined });
    cleanups.push(() => live.close());
    return live;
  };
  const linkOfAMac = linkToWindow({ platform: 'darwin', app: unstarted });

  /** nc, started as Claude Code starts it from the link of a Mac. */
  function startNc(socket: string) {
    const { command, args, env } = linkOfAMac(socket);
    expect(command).toBe('/usr/bin/nc');
    const child = spawn(command, args, { env: { PATH: '/usr/bin:/bin', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    cleanups.push(() => void child.kill('SIGKILL'));
    child.stdout.setEncoding('utf8');
    child.stdin.on('error', () => undefined);
    let errors = '';
    child.stderr.on('data', (d: Buffer) => (errors += d.toString()));
    const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => child.once('close', (code, signal) => done({ code, signal })));
    return { child, ended, errors: () => errors, client: mcpClient(child.stdout, child.stdin) };
  }

  /** How it ended, which it does within a second of `what`. */
  async function endsAfter(nc: ReturnType<typeof startNc>, what: () => void) {
    const t0 = performance.now();
    what();
    const end = await nc.ended;
    expect(performance.now() - t0).toBeLessThan(1000);
    return end;
  }

  const alive = (pid: number): boolean => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };

  test('a whole start: the first line is waiting when nc starts; then the tools, a call and its answer', async () => {
    const live = await open();
    const nc = startNc(live.socket);
    const initialized = nc.client.initialize(); // written before nc can have connected
    expect(live.connected).toBe(false);
    expect((await initialized).result.serverInfo).toEqual({ name: 'texforge', title: 'TeXforge', version: '1.2.3' });
    expect((await nc.client.request('tools/list')).result.tools.map((t: any) => t.name)).toEqual(AI_TOOLS.map((t) => t.name));
    run.mockClear();
    expect(await nc.client.call('read_file', { path: 'main.tex' })).toEqual({ content: [{ type: 'text', text: 'ran read_file' }] });
    expect(run.mock.calls).toEqual([['read_file', { path: 'main.tex' }]]);
    expect(nc.errors()).toBe('');
  });

  // the real program (2.1.308 and later) opens so, and says initialize only if no answer comes in 3 s
  test('a whole start as of protocol 2026-07-28: server/discover, the tools and a call, without initialize', async () => {
    const live = await open();
    const nc = startNc(live.socket);
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'claude-code', version: '2.1.308' },
      'io.modelcontextprotocol/clientCapabilities': { roots: {} },
    };
    const found = await nc.client.request('server/discover', { _meta });
    expect(found.result.supportedVersions).toContain('2026-07-28');
    const { tools } = (await nc.client.request('tools/list', { _meta })).result;
    expect(tools.map((t: any) => t.name)).toEqual(AI_TOOLS.map((t) => t.name));
    for (const t of tools) expect(t._meta).toEqual({ 'anthropic/maxResultSizeChars': 500_000 });
    run.mockClear();
    const called = await nc.client.request('tools/call', { _meta, name: 'read_file', arguments: { path: 'main.tex' } });
    expect(called.result.content).toEqual([{ type: 'text', text: 'ran read_file' }]);
    expect(run.mock.calls).toEqual([['read_file', { path: 'main.tex' }]]);
    expect(nc.errors()).toBe('');
  });

  /** About 500 KB of letters of two, three and four bytes, no two pieces alike; 199 490 UTF-16 units. */
  const long = (tag: string): string => Array.from({ length: 5_900 }, (_, i) => `${tag}${i} ${'한글'.repeat(12)}é𝔄`).join('');

  test('a line of 1 MB with letters outside ASCII, each way and both at once: nothing lost, doubled or stuck', { timeout: 30_000 }, async () => {
    // the answer is made of what arrived, so that it shows both ways
    const live = await open(async (_name, a) => answered(`${String(a['new_text'])}${String(a['old_text'])}`));
    const nc = startNc(live.socket);
    await nc.client.initialize();
    const calls = Array.from({ length: 4 }, (_, n) => ({ path: 'main.tex', old_text: long(`${n}a`), new_text: long(`${n}b`) }));
    expect(Buffer.byteLength(JSON.stringify(calls[0]))).toBeGreaterThan(1_000_000);
    let lines = 0;
    let unsent = -1; // what of the calls had not left for nc when the first of an answer came back
    nc.child.stdout.on('data', (d: string) => {
      if (unsent < 0) unsent = nc.child.stdin.writableLength;
      lines += d.split('\n').length - 1;
    });
    const answers = await Promise.all(calls.map((c) => nc.client.call('edit_file', c)));
    for (const [n, c] of calls.entries()) expect(answers[n].content[0].text === c.new_text + c.old_text, `the answer to call ${n}`).toBe(true);
    expect(lines).toBe(calls.length);
    expect(unsent).toBeGreaterThan(0); // both ways were under way together
  });

  test('ends within a second, with 0, when the window closes its side', async () => {
    const live = await open();
    const nc = startNc(live.socket);
    await nc.client.initialize();
    expect(await endsAfter(nc, () => live.close())).toEqual({ code: 0, signal: null });
  });

  test.each([false, true])('ends within a second, with 0, when its input closes (a call unanswered: %s), and the window sees the end', async (busy) => {
    const never = vi.fn(() => new Promise<never>(() => undefined));
    const live = await open(never);
    const nc = startNc(live.socket);
    await nc.client.initialize();
    await vi.waitFor(() => expect(live.connected).toBe(true));
    if (busy) {
      void nc.client.call('problems', {});
      await vi.waitFor(() => expect(never).toHaveBeenCalled());
    }
    expect(await endsAfter(nc, () => nc.child.stdin.end())).toEqual({ code: 0, signal: null });
    await vi.waitFor(() => expect(live.connected).toBe(false), { timeout: 1000 });
  });

  test('none is left after SIGKILL of the stand-in for Claude Code', async () => {
    const live = await open();
    const dir = folder();
    const log = path.join(dir, 'log.jsonl');
    // the stand-in starts the server of --mcp-config and speaks MCP with it, as Claude Code does
    const config = JSON.stringify({ mcpServers: { texforge: linkOfAMac(live.socket) } });
    const claude = spawn(process.execPath, [FAKE, '-p', '--mcp-config', config], { env: { PATH: '/usr/bin:/bin', HOME: dir, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MCP: 'spawn' }, stdio: ['pipe', 'pipe', 'pipe'] });
    cleanups.push(() => void claude.kill('SIGKILL'));
    const notes = (): Array<Record<string, any>> => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>) : []);
    await vi.waitFor(() => expect(notes().some((n) => n['tools'])).toBe(true), { timeout: 10_000 });
    const nc = notes().find((n) => n['relay'])!['relay'] as number;
    cleanups.push(() => void (alive(nc) && process.kill(nc, 'SIGKILL')));
    expect(alive(nc)).toBe(true);
    claude.kill('SIGKILL');
    await vi.waitFor(() => expect(alive(nc)).toBe(false), { timeout: 1000, interval: 20 });
    await vi.waitFor(() => expect(live.connected).toBe(false), { timeout: 1000 });
  });

  test('none is left after SIGKILL of the process that holds the window’s side', async () => {
    const holder = spawn(process.execPath, [HOLDER], { stdio: ['ignore', 'pipe', 'inherit'] });
    cleanups.push(() => void holder.kill('SIGKILL'));
    const socket = await new Promise<string>((done) => {
      let out = '';
      holder.stdout.on('data', (d: Buffer) => {
        out += d.toString();
        if (out.includes('\n')) done(out.slice(0, out.indexOf('\n')));
      });
    });
    cleanups.push(() => fs.rmSync(path.dirname(socket), { recursive: true, force: true }));
    const nc = startNc(socket);
    await nc.client.initialize();
    expect(await nc.client.call('problems', {})).toEqual({ content: [{ type: 'text', text: 'ran' }] });
    expect((await endsAfter(nc, () => holder.kill('SIGKILL'))).signal).toBeNull();
    expect(fs.existsSync(path.dirname(socket))).toBe(false);
  });

  test('a socket that is not there: it ends at once with 1, and makes no file', async () => {
    const dir = folder();
    const t0 = performance.now();
    const nc = startNc(path.join(dir, 'mcp.sock'));
    void nc.client.initialize();
    expect(await nc.ended).toEqual({ code: 1, signal: null }); // it says nothing: its exit code is the error
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test('the first line is at the window soon after nc starts', async () => {
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      let t0 = 0;
      let arrived = (_ms: number): void => undefined;
      const first = new Promise<number>((done) => (arrived = done));
      const socket = await listen((s) => s.once('data', () => arrived(performance.now() - t0)));
      t0 = performance.now();
      const nc = startNc(socket);
      void nc.client.initialize();
      times.push(await first);
      nc.child.stdin.end();
      await nc.ended;
    }
    console.log(`nc: the first line at the window ${times.map((ms) => ms.toFixed(1)).join(', ')} ms after its start`);
    expect(Math.max(...times)).toBeLessThan(1000);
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

  // Claude Code in print mode ends a server of its own with SIGINT, SIGTERM 100 ms later and SIGKILL
  // 400 ms after that; Electron takes each of the first two for a wish to quit
  test.runIf(onUnix)('with --connect: a quit that a signal asks for is held back, and it ends by its own way, once', async () => {
    let connected: net.Socket | null = null;
    const socket = await listen((s) => (connected = s));
    startWith(['--connect', socket]);
    const folder = own();
    await vi.waitFor(() => expect(connected).not.toBeNull());
    const listeners = electron.app.on.mock.calls.filter((c) => c[0] === 'before-quit');
    expect(listeners).toHaveLength(1);
    const quit = (): { preventDefault: ReturnType<typeof vi.fn> } => {
      const e = { preventDefault: vi.fn() };
      listeners[0]![1](e);
      return e;
    };
    const asked = Date.now();
    expect(quit().preventDefault).toHaveBeenCalled(); // SIGINT
    expect(quit().preventDefault).toHaveBeenCalled(); // SIGTERM
    connected!.end(); // and the window closes at the same moment
    await vi.waitFor(() => expect(electron.app.exit).toHaveBeenCalledWith(0));
    expect(Date.now() - asked).toBeGreaterThanOrEqual(150);
    expect(fs.existsSync(folder)).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(electron.app.exit).toHaveBeenCalledTimes(1);
  });

  test("without it, the server: TeXforge's settings folder is taken before Chromium gets its own", () => {
    const data = process.env.TEXFORGE_DATA_DIR;
    electron.app.whenReady.mockImplementationOnce(() => new Promise<void>(() => undefined));
    try {
      startWith(['--project', '/p']);
      cleanups.push(() => fs.rmSync(own(), { recursive: true, force: true }));
      expect(electron.app.getPath).toHaveBeenCalledWith('userData');
      expect(electron.app.getPath.mock.invocationCallOrder[0]!).toBeLessThan(electron.app.setPath.mock.invocationCallOrder[0]!);
      expect(electron.app.on).not.toHaveBeenCalled(); // a quit of the server is left as it was
    } finally {
      process.env.TEXFORGE_DATA_DIR = data;
    }
  });
});
