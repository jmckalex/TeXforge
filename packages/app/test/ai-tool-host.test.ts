/**
 * The AI side bar's tools from TeXforge's own MCP server (main/ai/tool-host.ts, docs/23-mcp.md
 * §9): what starts the server and in what environment; the host against a stand-in server, well
 * behaved and not.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createToolHost, serverCommand, type ToolHost } from '../src/main/ai/tool-host.ts';
import { takeSideBarOwn } from '../src/mcp/index.ts';

const TICKET = 'a1'.repeat(32);

let tmp = '';
/** The stand-in server's file. */
let standIn = '';

/**
 * A server that says what the test wants: `node server.mjs <mode> <record>`. Every line it is sent
 * goes into <record>. Its tools misbehave by their names.
 */
const STAND_IN = String.raw`
import fs from 'node:fs';
const [mode, record] = process.argv.slice(2);
// so that the test can end any that outlive it, and none outlives the run for long
fs.appendFileSync(record.replace(/[^/\\]*$/, 'pids'), process.pid + '\n');
setTimeout(() => process.exit(9), 60_000).unref();
const note = (line) => fs.appendFileSync(record, line + '\n');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const text = (s) => ({ content: [{ type: 'text', text: s }] });
const S = { type: 'string', maxLength: 100 };
const tool = (name, properties = {}, extra = {}) => ({ name, title: name.toUpperCase(), description: 'The ' + name + ' tool.', inputSchema: { type: 'object', properties, additionalProperties: false }, annotations: { readOnlyHint: true }, ...extra });
const TOOLS = [tool('echo', { text: S }), tool('env'), tool('slow')];
// some that a host must leave out, and one whose texts are longer than it takes
const ODD = [
  tool('good', { q: S }),
  tool('two words'),
  tool('good'),
  tool('no_bound', { q: { type: 'string' } }),
  tool('open_object', {}, { inputSchema: { type: 'object', properties: {} } }),
  tool('ref', {}, { inputSchema: { type: 'object', properties: { q: { $ref: '#/x' } }, additionalProperties: false } }),
  tool('not_an_object', {}, { inputSchema: { type: 'string', maxLength: 9 } }),
  tool('no_schema', {}, { inputSchema: undefined }),
  tool('odd_type', {}, { inputSchema: { type: 'object', properties: { q: { type: 'any' } }, additionalProperties: false } }),
  { name: 42, inputSchema: { type: 'object', additionalProperties: false } },
  null,
  tool('long', {}, { title: '긴'.repeat(500), description: '설명 '.repeat(5000), annotations: {} }),
];

// ends before the handshake, saying why as the real server does
if (mode === 'crash') {
  process.stderr.write('texforge-mcp: cannot open the project\n');
  process.exitCode = 2;
} else start();

function handle(line) {
  note(line);
  const m = JSON.parse(line);
  if (mode === 'silent') return;
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1' } } });
  if (m.method === 'ping') return send({ id: m.id, result: {} });
  if (m.method === 'tools/list') return send({ id: m.id, result: { tools: mode === 'no-tools' ? [] : mode === 'odd-tools' ? ODD : TOOLS } });
  if (m.method !== 'tools/call') return;
  const { name, arguments: args } = m.params;
  switch (name) {
    case 'echo': return send({ id: m.id, result: text(args.text) });
    case 'env': return send({ id: m.id, result: text(JSON.stringify(process.env)) });
    case 'slow': return;
    case 'notify': send({ method: 'notifications/message', params: { level: 'info', data: 'hello' } }); return send({ id: m.id, result: text('noted') });
    case 'fail': return send({ id: m.id, result: { ...text('Refused: no.'), isError: true } });
    case 'refused': return send({ id: m.id, error: { code: -32602, message: 'Unknown tool: refused' } });
    case 'picture': return send({ id: m.id, result: { content: [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }, { type: 'audio', data: 'x', mimeType: 'audio/wav' }, { type: 'text', text: '{}' }] } });
    case 'die': process.stderr.write('texforge-mcp: boom\n', () => process.exit(3)); return;
    case 'unknown_id': return send({ id: 999, result: text('?') });
    case 'garbage': return process.stdout.write('this is not the protocol\n');
    case 'huge': return process.stdout.write('x'.repeat((24 << 20) + 4096));
    case 'stuck': for (;;) {}
  }
}

function start() {
  if (mode === 'flood') for (let i = 0; i < 5000; i++) process.stderr.write('line ' + i + ' ' + 'x'.repeat(2000) + '\n');
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      handle(line);
    }
  });
  // without process.exit, so that what is still being written gets out before it ends
  process.stdin.on('end', () => {});
  // two that go on after their input has closed, one of them after SIGTERM too
  if (mode === 'deaf' || mode === 'stubborn') setInterval(() => {}, 1000);
  if (mode === 'stubborn') process.on('SIGTERM', () => note('{"sigterm":true}'));
}
`;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tfh-')));
  standIn = path.join(tmp, 'server.mjs');
  fs.writeFileSync(standIn, STAND_IN);
});
afterAll(() => {
  // a stand-in a failed test left behind
  const pids = fs.existsSync(path.join(tmp, 'pids')) ? fs.readFileSync(path.join(tmp, 'pids'), 'utf8').split('\n').filter(Boolean).map(Number) : [];
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ended, as it should have
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const open: ToolHost[] = [];
// every host a test makes is closed, and its processes ended, however the test goes
afterEach(async () => {
  for (const h of open) h.close();
  await Promise.all(open.splice(0).map((h) => h.ended()));
});

let records = 0;
/** A host of the stand-in in `mode`: how often it was started, what it was sent, and the log. */
function standInHost(mode: string, o: { answerMs?: number; env?: NodeJS.ProcessEnv } = {}) {
  const record = path.join(tmp, `${mode}-${records++}.log`);
  fs.writeFileSync(record, '');
  let starts = 0;
  const log: string[] = [];
  const h = createToolHost({
    command: () => {
      starts++;
      return serverCommand({ app: { command: process.execPath, args: [standIn, mode, record] }, root: tmp, ticket: TICKET, env: o.env ?? process.env });
    },
    client: { name: 'AI side bar', version: '1.2.3' },
    log: (line) => log.push(line),
    ...(o.answerMs ? { answerMs: o.answerMs } : {}),
  });
  open.push(h);
  const sent = (): Array<Record<string, unknown>> => fs.readFileSync(record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  return { h, log, sent, starts: () => starts };
}

const until = async (what: string, f: () => boolean, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('what starts the side bar’s server', () => {
  const env: NodeJS.ProcessEnv = {
    HOME: '/Users/ann', PATH: '/usr/bin:/bin', USER: 'ann', LOGNAME: 'ann', LANG: 'ko_KR.UTF-8', LC_ALL: '', LC_CTYPE: 'ko_KR.UTF-8', TMPDIR: '/tmp/x', SHELL: '/bin/zsh',
    TEXFORGE_USER_DATA: '/u', TEXFORGE_DATA_DIR: '/d', TEXFORGE_RESOURCES_DIR: '/r', TEXFORGE_HEADLESS: '1',
    ANTHROPIC_API_KEY: 'sk-ant-1', ANTHROPIC_AUTH_TOKEN: 't', OPENAI_API_KEY: 'sk-2', CLAUDE_CODE_OAUTH_TOKEN: 'o', GEMINI_API_KEY: 'g', AWS_SECRET_ACCESS_KEY: 'a', GITHUB_TOKEN: 'gh', HF_TOKEN: 'hf', TEXFORGE_API_KEY: 'k',
    NODE_OPTIONS: '--require /x.js', ELECTRON_RUN_AS_NODE: '1', DYLD_INSERT_LIBRARIES: '/x.dylib', TEXFORGE_SIDE_BAR: 'an old one', TEXFORGE_MCP_APP: '["/bin/sh"]', GONE: undefined,
  };

  it('is TeXforge with the project, in an environment that holds what the server needs and no key', () => {
    const c = serverCommand({ app: { command: '/Applications/TeXforge.app/Contents/MacOS/TeXforge', args: [] }, root: '/Users/ann/논문 초안', ticket: TICKET, env });
    expect(c.command).toBe('/Applications/TeXforge.app/Contents/MacOS/TeXforge');
    expect(c.args).toEqual(['--project', '/Users/ann/논문 초안']);
    expect(c.env).toEqual({
      HOME: '/Users/ann', PATH: '/usr/bin:/bin', USER: 'ann', LOGNAME: 'ann', LANG: 'ko_KR.UTF-8', LC_ALL: '', LC_CTYPE: 'ko_KR.UTF-8', TMPDIR: '/tmp/x', SHELL: '/bin/zsh',
      TEXFORGE_USER_DATA: '/u', TEXFORGE_DATA_DIR: '/d', TEXFORGE_RESOURCES_DIR: '/r', TEXFORGE_HEADLESS: '1',
      TEXFORGE_MCP: '1', TEXFORGE_SIDE_BAR: TICKET,
    });
  });

  it('says that the side bar’s own reading rules hold only when they do, whatever TeXforge’s environment says', () => {
    const app = { command: '/x/TeXforge', args: [] };
    const before = { HOME: '/Users/ann', TEXFORGE_SIDE_BAR_OWN: '1' };
    expect(serverCommand({ app, root: tmp, ticket: TICKET, env: before }).env.TEXFORGE_SIDE_BAR_OWN).toBeUndefined();
    expect(serverCommand({ app, root: tmp, ticket: TICKET, env: before, own: false }).env.TEXFORGE_SIDE_BAR_OWN).toBeUndefined();
    const own = serverCommand({ app, root: tmp, ticket: TICKET, env: { HOME: '/Users/ann' }, own: true }).env;
    expect(own.TEXFORGE_SIDE_BAR_OWN).toBe('1');
    // the server reads it once and takes it out of its environment, as the ticket
    expect(takeSideBarOwn(own)).toBe(true);
    expect([own.TEXFORGE_SIDE_BAR_OWN, takeSideBarOwn(own)]).toEqual([undefined, false]);
    expect(takeSideBarOwn({})).toBe(false);
  });

  it('in development is the app’s folder before the project, and no folder of PATH that is relative or in the project', () => {
    const root = path.join(tmp, 'paper');
    const c = serverCommand({ app: { command: '/x/Electron', args: ['/repo/packages/app'] }, root, ticket: TICKET, env: { PATH: ['bin', '.', path.join(root, 'tools'), root, '/usr/bin', `${root}-other/bin`, ''].join(path.delimiter) } });
    expect(c.args).toEqual(['/repo/packages/app', '--project', root]);
    expect(c.env.PATH).toBe(['/usr/bin', `${root}-other/bin`].join(path.delimiter));
  });

  it('keeps what a program needs to start on Windows, whatever the case of its name', () => {
    const c = serverCommand({ app: { command: 'C:\\TeXforge\\TeXforge.exe', args: [] }, root: '/p', ticket: TICKET, env: { Path: '/usr/bin', SystemRoot: 'C:\\Windows', UserProfile: 'C:\\Users\\Ann', AppData: 'A', LocalAppData: 'L', Temp: 'T', ComSpec: 'cmd', Anthropic_Api_Key: 'x' } });
    expect(c.env).toEqual({ Path: '/usr/bin', SystemRoot: 'C:\\Windows', UserProfile: 'C:\\Users\\Ann', AppData: 'A', LocalAppData: 'L', Temp: 'T', ComSpec: 'cmd', TEXFORGE_MCP: '1', TEXFORGE_SIDE_BAR: TICKET });
  });
});

describe('the host, with a stand-in server', () => {
  it('starts the server at the first use, shakes hands as a 2025-11-25 client, and lists its tools', async () => {
    const s = standInHost('ok');
    expect(s.h.busy()).toBe(false);
    expect(s.starts()).toBe(0);
    const tools = await s.h.tools();
    expect(tools.map((t) => t.name)).toEqual(['echo', 'env', 'slow']);
    expect(tools[0]).toEqual({ name: 'echo', title: 'ECHO', description: 'The echo tool.', schema: { type: 'object', properties: { text: { type: 'string', maxLength: 100 } }, additionalProperties: false }, readOnly: true });
    expect(s.starts()).toBe(1);
    expect(s.h.busy()).toBe(true);
    expect(s.sent().map((m) => m.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    expect(s.sent()[0]!.params).toEqual({ protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'AI side bar', version: '1.2.3' } });
  });

  it('gives back what a call gives: a refusal and an error as no success, a picture whole', async () => {
    const s = standInHost('ok');
    const korean = '가나다라 — Ünïcode\n두 번째 줄';
    expect(await s.h.call('echo', { text: korean })).toEqual({ ok: true, content: [{ type: 'text', text: korean }] });
    expect(await s.h.call('fail', {})).toEqual({ ok: false, content: [{ type: 'text', text: 'Refused: no.' }] });
    expect(await s.h.call('refused', {})).toEqual({ ok: false, content: [{ type: 'text', text: 'Unknown tool: refused' }] });
    expect(await s.h.call('picture', {})).toEqual({ ok: true, content: [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }, { type: 'text', text: '{}' }] });
    // a notification of the server's is none of the host's business
    expect((await s.h.call('notify', {})).ok).toBe(true);
    expect(s.starts()).toBe(1);
  });

  it('starts one server for callers who come at once', async () => {
    const s = standInHost('ok');
    const [a, b, c] = await Promise.all([s.h.tools(), s.h.call('echo', { text: 'x' }), s.h.tools()]);
    expect(a).toHaveLength(3);
    expect(b.ok).toBe(true);
    expect(c).toHaveLength(3);
    expect(s.starts()).toBe(1);
  });

  it('gives the server an environment without the keys in TeXforge’s own', async () => {
    const env = { ...process.env, ANTHROPIC_API_KEY: 'sk-ant-secret', OPENAI_API_KEY: 'sk-secret', CLAUDE_CODE_OAUTH_TOKEN: 'secret', NODE_OPTIONS: '--no-warnings' };
    const s = standInHost('ok', { env });
    const got = JSON.parse(((await s.h.call('env', {})).content[0] as { text: string }).text) as Record<string, string>;
    expect(Object.keys(got).filter((k) => /KEY|TOKEN|SECRET|ANTHROPIC|OPENAI|CLAUDE|NODE_OPTIONS/i.test(k))).toEqual([]);
    expect(Object.values(got).join('\n')).not.toMatch(/secret/);
    expect(got.TEXFORGE_MCP).toBe('1');
    expect(got.TEXFORGE_SIDE_BAR).toBe(TICKET);
    expect(got.HOME).toBe(process.env.HOME);
  });

  it('rejects an aborted call at once, telling the server, and goes on serving', async () => {
    const s = standInHost('ok');
    const c = new AbortController();
    const slow = s.h.call('slow', {}, c.signal);
    slow.catch(() => undefined);
    await until('the call to be sent', () => s.sent().some((m) => (m.params as { name?: string } | undefined)?.name === 'slow'));
    const t0 = Date.now();
    c.abort();
    await expect(slow).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - t0).toBeLessThan(500);
    const sent = s.sent();
    const id = sent.find((m) => (m.params as { name?: string } | undefined)?.name === 'slow')!.id;
    await until('the server to be told', () => s.sent().some((m) => m.method === 'notifications/cancelled'));
    expect(s.sent().find((m) => m.method === 'notifications/cancelled')!.params).toMatchObject({ requestId: id });
    expect((await s.h.call('echo', { text: 'still here' })).content).toEqual([{ type: 'text', text: 'still here' }]);
    expect(s.starts()).toBe(1);
  });

  it('asks nothing for a signal aborted already, and does not wait for a start when aborted', async () => {
    const s = standInHost('ok');
    await expect(s.h.call('echo', { text: 'x' }, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    await expect(s.h.tools(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.starts()).toBe(0);
    const silent = standInHost('silent');
    const c = new AbortController();
    const p = silent.h.tools(c.signal);
    setTimeout(() => c.abort(), 50);
    const t0 = Date.now();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('sends no call whose arguments the server could not read', async () => {
    const s = standInHost('ok');
    await s.h.tools();
    const a = await s.h.call('echo', { text: '한'.repeat(400_000) });
    expect(a.ok).toBe(false);
    expect((a.content[0] as { text: string }).text).toMatch(/too long/);
    expect((await s.h.call('echo', { text: 'short' })).ok).toBe(true);
    expect(s.sent().filter((m) => m.method === 'tools/call')).toHaveLength(1);
    expect(s.starts()).toBe(1);
  });

  it('ends the server by closing its input, and starts another at the next use', async () => {
    const s = standInHost('ok');
    await s.h.tools();
    const slow = s.h.call('slow', {});
    const gone = expect(slow).rejects.toThrow(/TeXforge ended them|were stopped/);
    await until('the call to be sent', () => s.sent().some((m) => (m.params as { name?: string } | undefined)?.name === 'slow'));
    const t0 = Date.now();
    s.h.close();
    await gone;
    await s.h.ended();
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(s.h.busy()).toBe(false);
    expect(await s.h.tools()).toHaveLength(3);
    expect(s.starts()).toBe(2);
  });

  it('sends SIGTERM to a server that goes on after its input has closed, and SIGKILL after that', async () => {
    const deaf = standInHost('deaf');
    const stubborn = standInHost('stubborn');
    await Promise.all([deaf.h.tools(), stubborn.h.tools()]);
    const t0 = Date.now();
    deaf.h.close();
    stubborn.h.close();
    await deaf.h.ended();
    const afterTerm = Date.now() - t0;
    expect(afterTerm).toBeGreaterThanOrEqual(1900);
    expect(afterTerm).toBeLessThan(4500);
    await stubborn.h.ended();
    const afterKill = Date.now() - t0;
    expect(afterKill).toBeGreaterThanOrEqual(6900);
    expect(afterKill).toBeLessThan(10_000);
    expect(stubborn.sent().some((m) => m.sigterm === true)).toBe(true);
    expect(deaf.h.busy() || stubborn.h.busy()).toBe(false);
  }, 30_000);
});

describe('the host, with TeXforge’s own server (tf mcp)', () => {
  const TF = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
  const TOOLS = [
    'project_info', 'list_files', 'read_file', 'typeset', 'diagnostics', 'page_image', 'source_to_page', 'page_to_source', 'outline', 'labels', 'citations', 'render_snippet', 'package_docs', 'list_tabs', 'open_in_app',
    'editor_state', 'read_buffer', 'edit_buffer', 'insert_at_cursor', 'replace_selection',
  ];
  const doc = (body: string): string => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
  let proj = '';
  let userData = '';
  let starts = 0;
  const log: string[] = [];
  let h: ToolHost;
  /** The server's processes: its command line names the project. */
  const running = (): number[] => spawnSync('pgrep', ['-f', proj], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);
  const write = (body: string): void => fs.writeFileSync(path.join(proj, 'main.tex'), doc(body));

  beforeAll(() => {
    // a made-up paper, in a folder whose name has a space and Korean letters
    proj = path.join(tmp, '논문 초안');
    userData = path.join(tmp, 'user-data');
    fs.mkdirSync(proj);
    fs.mkdirSync(userData);
    write('\\section{Start}\nThe first page of a made-up paper. % 첫 쪽\n\\newpage\nThe second page.');
    h = createToolHost({
      command: () => {
        starts++;
        return serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root: proj, ticket: TICKET, env: { ...process.env, TEXFORGE_USER_DATA: userData } });
      },
      client: { name: 'AI side bar', version: 'test' },
      log: (line) => log.push(line),
    });
  });
  afterAll(async () => {
    h?.close();
    await h?.ended();
    for (const pid of running()) process.kill(pid, 'SIGKILL');
  });

  it('gives the twenty tools whole, and a page as a picture whole; an argument the schema refuses is no success', async () => {
    const tools = await h.tools();
    expect(tools.map((t) => t.name)).toEqual(TOOLS);
    for (const t of tools) {
      expect(t.title.length, t.name).toBeLessThan(200);
      expect(t.description.length, t.name).toBeGreaterThan(20);
      expect(t.description.length, t.name).toBeLessThan(4000);
      expect(t.schema.type, t.name).toBe('object');
    }
    expect(tools.find((t) => t.name === 'read_file')!.readOnly).toBe(true);
    expect(tools.find((t) => t.name === 'edit_buffer')!.readOnly).toBe(false);
    expect(log.filter((l) => /left out/.test(l))).toEqual([]);
    const info = await h.call('project_info', {});
    expect(info.ok).toBe(true);
    expect(JSON.stringify(info.content)).toContain('논문 초안');
    const page = await h.call('page_image', { page: 2 });
    expect(page.ok).toBe(true);
    const image = page.content.find((c) => c.type === 'image');
    expect(image).toMatchObject({ mimeType: 'image/png' });
    const png = Buffer.from((image as { data: string }).data, 'base64');
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.subarray(-8).toString('hex')).toBe('49454e44ae426082'); // IEND: the end is there
    const refused = await h.call('page_image', { page: 1, dpi: 1000 });
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused.content)).toMatch(/dpi/);
    expect(starts).toBe(1);
  }, 120_000);

  it('rejects a call aborted while TeX runs, goes on serving, and replaces a server killed from outside', async () => {
    const before = running();
    expect(before).toHaveLength(1);
    const c = new AbortController();
    // TeX counts to three million before it sets a word: long enough to be stopped in it
    const slow = h.call('render_snippet', { latex: '\\newcount\\n \\loop\\advance\\n by 1 \\ifnum\\n<3000000 \\repeat Done.' }, c.signal);
    slow.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    const t0 = Date.now();
    c.abort();
    await expect(slow).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - t0).toBeLessThan(500);
    expect((await h.call('project_info', {})).ok).toBe(true);
    expect(running()).toEqual(before);
    process.kill(before[0]!, 'SIGKILL');
    await until('the killed server to be noticed', () => !h.busy());
    expect((await h.call('project_info', {})).ok).toBe(true);
    expect(starts).toBe(2);
    expect(running()).not.toEqual(before);
    expect(log.join('\n')).toMatch(/SIGKILL/);
  }, 120_000);

  it('ends it on close while it typesets, and leaves nothing behind', async () => {
    const files = fs.readdirSync(proj).sort();
    // a run that never ends
    write('\\loop\\iftrue\\repeat');
    const run = h.call('typeset', {});
    run.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1500));
    expect(running()).toHaveLength(1);
    const t0 = Date.now();
    h.close();
    await expect(run).rejects.toThrow(/were stopped/);
    await h.ended();
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(running()).toEqual([]);
    expect(fs.readdirSync(proj).sort()).toEqual(files);
  }, 120_000);
});

describe('the host, with a server that misbehaves', () => {
  const sentCall = (s: ReturnType<typeof standInHost>, name: string): boolean => s.sent().some((m) => (m.params as { name?: string } | undefined)?.name === name);

  it('gives up on one that does not answer initialize, and says so', async () => {
    const s = standInHost('silent', { answerMs: 500 });
    await expect(s.h.tools()).rejects.toThrow(/^TeXforge’s tools could not be started: .*did not answer/);
    await s.h.ended();
    expect(s.h.busy()).toBe(false);
  });

  it('ends one that writes what is not the protocol, a line without an end, or an answer to nothing', async () => {
    for (const [tool, why] of [['garbage', /not the protocol/], ['huge', /too long/], ['unknown_id', /was not made/]] as const) {
      const s = standInHost('ok');
      await s.h.tools();
      await expect(s.h.call(tool, {}), tool).rejects.toThrow(why);
      await s.h.ended();
      expect(s.h.busy(), tool).toBe(false);
      expect((await s.h.call('echo', { text: 'again' })).ok, tool).toBe(true);
      expect(s.starts(), tool).toBe(2);
      expect(s.log.join('\n'), tool).toMatch(why);
    }
  });

  it('says why one ended in the middle of a call, and that it is not known whether it was done', async () => {
    const s = standInHost('ok');
    await s.h.tools();
    await expect(s.h.call('die', {})).rejects.toThrow(/exit code 3.*boom.*not known whether/s);
    expect((await s.h.call('echo', { text: 'again' })).ok).toBe(true);
    expect(s.log.join('\n')).toMatch(/boom/);
  });

  it('ends one that no longer answers anything once a call is aborted', async () => {
    const s = standInHost('ok', { answerMs: 1000 });
    await s.h.tools();
    const c = new AbortController();
    const stuck = s.h.call('stuck', {}, c.signal);
    stuck.catch(() => undefined);
    await until('the call to be sent', () => sentCall(s, 'stuck'));
    c.abort();
    await expect(stuck).rejects.toMatchObject({ name: 'AbortError' });
    await until('the stuck server to end', () => !s.h.busy());
    expect((await s.h.call('echo', { text: 'again' })).ok).toBe(true);
    expect(s.starts()).toBe(2);
  });

  it('keeps what the server writes to its error output within bounds', async () => {
    const s = standInHost('flood');
    expect(await s.h.tools()).toHaveLength(3);
    s.h.close();
    await s.h.ended();
    expect(s.log.length).toBeLessThanOrEqual(102);
    expect(Math.max(...s.log.map((l) => l.length))).toBeLessThanOrEqual(1100);
    expect(s.log.join('\n')).toMatch(/4900 more lines left out/);
  });

  it('starts one that ends by itself again, at most three times in a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const s = standInHost('crash');
      for (let i = 0; i < 4; i++) await expect(s.h.tools(), `start ${i + 1}`).rejects.toThrow(/could not be started: .*exit code 2.*cannot open the project/);
      expect(s.starts()).toBe(4);
      await expect(s.h.tools()).rejects.toThrow(/several times in a minute/);
      await expect(s.h.call('echo', { text: 'x' })).rejects.toThrow(/several times in a minute/);
      expect(s.starts()).toBe(4);
      vi.setSystemTime(Date.now() + 61_000);
      await expect(s.h.tools()).rejects.toThrow(/exit code 2/);
      expect(s.starts()).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves out a tool whose name or schema it cannot take, and bounds what is said of the others', async () => {
    const s = standInHost('odd-tools');
    const tools = await s.h.tools();
    expect(tools.map((t) => t.name)).toEqual(['good', 'long']);
    expect(tools[1]!.title.length).toBeLessThanOrEqual(200);
    expect(tools[1]!.description.length).toBeLessThanOrEqual(4000);
    expect(tools[1]!.readOnly).toBe(false);
    expect(s.log.filter((l) => /left out/.test(l))).toHaveLength(10);
  });

  it('says why a server without tools has none (MCP support off), and starts another next time', async () => {
    const s = standInHost('no-tools');
    await expect(s.h.tools()).rejects.toThrow(/MCP support is turned off/);
    await s.h.ended();
    await expect(s.h.tools()).rejects.toThrow(/MCP support is turned off/);
    expect(s.starts()).toBe(2);
  });

  it('says that what cannot be started cannot be', async () => {
    const make = (command: () => { command: string; args: string[]; env: Record<string, string> }): ToolHost => {
      const h = createToolHost({ command, client: { name: 'AI side bar', version: '1' }, log: () => undefined });
      open.push(h);
      return h;
    };
    const missing = make(() => ({ command: path.join(tmp, 'no-such-program'), args: [], env: {} }));
    await expect(missing.tools()).rejects.toThrow(/could not be started: .*ENOENT/);
    await missing.ended();
    expect(missing.busy()).toBe(false);
    const noProject = make(() => {
      throw new Error('This window has no project open.');
    });
    await expect(noProject.tools()).rejects.toThrow('This window has no project open.');
  });
});

