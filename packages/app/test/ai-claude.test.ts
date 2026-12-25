// The AI side bar's Claude Code backend (docs/27-ai-side-bar.md): the lines of the program's
// output, then the backend against a stand-in program (fixtures/fake-claude.mjs). The real Claude
// Code is never started: the backend's spawn refuses anything outside a test's own folder.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { AiError, type AiTurn } from '../src/main/ai/backend.ts';
import { claudeArgs, createClaudeBackend } from '../src/main/ai/claude-code.ts';
import { keepModels, knownRows } from '../src/main/ai/claude-models.ts';
import { callsServer, readClaudeLine, serverFailed } from '../src/main/ai/claude-stream.ts';
import { linkToWindow } from '../src/main/ai/live-mcp.ts';
import { SYSTEM_PROMPT, withContext } from '../src/main/ai/prompt.ts';
import { makeTools } from '../src/mcp/tools.ts';
import type { Workspace } from '../src/mcp/workspace.ts';
import type { AiContext, AiLimit, AiState } from '../src/shared/ai-api.ts';
import type { AiToolAnswer, AiToolSpec } from '../src/shared/ai-tool-set.ts';
import { AI_TOOLS } from './fixtures/five-tools.ts';

const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
/** The tests with the real /usr/bin/nc run on Macs only. */
const onMac = process.platform === 'darwin' && fs.existsSync('/usr/bin/nc');

// What Claude Code 2.1.308 wrote when signed out, without the fields nothing here reads.
const INIT = '{"type":"system","subtype":"init","cwd":"/w","session_id":"39e97974","tools":[],"mcp_servers":[],"model":"claude-opus-5-5","permissionMode":"default","apiKeySource":"none","claude_code_version":"2.1.308"}';
const STATUS = '{"type":"system","subtype":"status","status":"requesting","session_id":"39e97974"}';
const SIGNED_OUT_ASSISTANT = '{"type":"assistant","message":{"id":"02dc3d37","model":"<synthetic>","role":"assistant","stop_reason":"stop_sequence","type":"message","content":[{"type":"text","text":"Not logged in · Please run /login"}]},"parent_tool_use_id":null,"session_id":"39e97974","error":"authentication_failed","is_api_error_message":true}';
const SIGNED_OUT_RESULT = '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","num_turns":1,"result":"Not logged in · Please run /login","session_id":"39e97974"}';

const line = (o: unknown): string => JSON.stringify(o);
const delta = (d: Record<string, unknown>): string => line({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: d }, parent_tool_use_id: null });

describe('a line of output', () => {
  test('text and thinking arrive as deltas of a stream_event', () => {
    expect(readClaudeLine(delta({ type: 'text_delta', text: 'Hello ' }))).toEqual({ kind: 'text', text: 'Hello ' });
    expect(readClaudeLine(delta({ type: 'thinking_delta', thinking: 'hmm' }))).toEqual({ kind: 'thinking' });
  });

  test('a result line ends the answer, or fails it with its text', () => {
    expect(readClaudeLine(line({ type: 'result', subtype: 'success', is_error: false, result: 'Done.' }))).toEqual({ kind: 'end' });
    expect(readClaudeLine(line({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 Overloaded' }))).toEqual({ kind: 'failed', message: 'API Error: 529 Overloaded', signedOut: false });
    expect(readClaudeLine(line({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['first', 'second'] }))).toEqual({ kind: 'failed', message: 'first second', signedOut: false });
    const bare = readClaudeLine(line({ type: 'result', subtype: 'error_max_turns', is_error: true }));
    expect(bare).toMatchObject({ kind: 'failed', signedOut: false });
    expect(bare.kind === 'failed' && bare.message).toContain('error_max_turns');
  });

  test('a rate_limit_event: the warning for the window, checked, and whether usage credits pay', () => {
    const read = (info: unknown) => readClaudeLine(line({ type: 'rate_limit_event', rate_limit_info: info }));
    const warned = { status: 'allowed_warning', resetsAt: 1798383600, rateLimitType: 'seven_day', utilization: 0.82, isUsingOverage: false };
    expect(read(warned)).toEqual({ kind: 'limit', limit: { of: 'weekly', percent: 82, resets: 1798383600000 }, credits: false });
    const of = (rateLimitType: unknown) => read({ ...warned, rateLimitType });
    for (const [type, word] of [['five_hour', 'session'], ['seven_day_opus', 'weekly Opus'], ['seven_day_sonnet', 'weekly Sonnet'], ['overage', ''], ['toString', ''], [7, ''], [undefined, '']]) {
      expect(of(type), String(type)).toMatchObject({ limit: { of: word } });
    }
    // what is not sound is left out: the values come from outside
    expect(read({ status: 'allowed_warning', resetsAt: '1798383600', utilization: 7 })).toEqual({ kind: 'limit', limit: { of: '', percent: null, resets: null }, credits: false });
    expect(read({ ...warned, resetsAt: 1e300, utilization: -1 })).toMatchObject({ limit: { percent: null, resets: null } });
    for (const status of ['allowed', 'rejected', undefined]) expect(read({ ...warned, status })).toMatchObject({ limit: null });
    expect(read(undefined)).toEqual({ kind: 'limit', limit: null, credits: false });
    expect(read({ status: 'allowed', isUsingOverage: true })).toEqual({ kind: 'limit', limit: null, credits: true });
  });

  test('the lines of a signed-out run', () => {
    expect(readClaudeLine(INIT)).toEqual({ kind: 'other' });
    expect(readClaudeLine(STATUS)).toEqual({ kind: 'other' });
    expect(readClaudeLine(SIGNED_OUT_ASSISTANT)).toEqual({ kind: 'failed', message: 'Not logged in · Please run /login', signedOut: true });
    expect(readClaudeLine(SIGNED_OUT_RESULT)).toEqual({ kind: 'failed', message: 'Not logged in · Please run /login', signedOut: true });
  });

  test('everything else is other', () => {
    for (const l of [
      '',
      'not JSON',
      '42',
      'null',
      '[1,2]',
      '"result"',
      line({ type: 'stream_event', event: { type: 'message_start', message: {} } }),
      line({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }),
      delta({ type: 'input_json_delta', partial_json: '{"path"' }),
      delta({ type: 'signature_delta', signature: 'x' }),
      line({ type: 'stream_event' }),
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'the whole answer again' }] }, parent_tool_use_id: null }),
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'API Error' }] }, error: 'rate_limit' }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'authentication_failed' }] } }),
      line({ type: 'system', subtype: 'api_retry', error: 'authentication_failed' }),
    ]) {
      expect(readClaudeLine(l), l).toEqual({ kind: 'other' });
    }
  });
});

describe("the tools' server in the output", () => {
  const init = (mcp: Record<string, unknown>): string => line({ type: 'system', subtype: 'init', tools: [], ...mcp });

  test('the first line says whether it could be started', () => {
    expect(serverFailed(init({ mcp_servers: [{ name: 'texforge', status: 'connected' }] }), 'texforge')).toBe(false);
    expect(serverFailed(init({ mcp_servers: [{ name: 'texforge', status: 'pending' }] }), 'texforge')).toBe(false);
    expect(serverFailed(init({ mcp_servers: [{ name: 'texforge', status: 'failed' }] }), 'texforge')).toBe(true);
    expect(serverFailed(init({ mcp_servers: [] }), 'texforge')).toBe(true);
    expect(serverFailed(init({ mcp_servers: [], mcp_server_errors: [{ name: 'texforge', type: 'invalid_config', message: 'no' }] }), 'texforge')).toBe(true);
    // not the first line, or one that says nothing about servers
    expect(serverFailed(STATUS, 'texforge')).toBe(false);
    expect(serverFailed(init({}), 'texforge')).toBe(false);
    expect(serverFailed('not JSON', 'texforge')).toBe(false);
  });

  test("an assistant line with a call of one of its tools", () => {
    const call = (name: string): string => line({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name, input: {} }] }, parent_tool_use_id: null });
    expect(callsServer(call('mcp__texforge__read_file'), 'texforge')).toBe(true);
    expect(callsServer(call('mcp__other__read_file'), 'texforge')).toBe(false);
    expect(callsServer(SIGNED_OUT_ASSISTANT, 'texforge')).toBe(false);
    expect(callsServer('not JSON', 'texforge')).toBe(false);
  });
});

// ---------------------------------------------------------------------------- the backend

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const c of cleanups.splice(0).reverse()) await c();
  vi.restoreAllMocks();
});

const gone = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null;
const ended = (child: ChildProcess): Promise<void> => vi.waitFor(() => expect(gone(child)).toBe(true), { timeout: 10_000 });
/** Waits without timers, for tests that fake them. */
const until = async (done: () => boolean): Promise<void> => {
  while (!done()) await new Promise((r) => setImmediate(r));
};

/** A line the stand-in wrote to its log. */
interface Note {
  pid: number;
  args?: string[];
  cwd?: string;
  marker?: string;
  memoryOff?: Array<string | null>;
  message?: { message: { content: Array<{ text: string }> } };
  server?: unknown;
  signal?: string;
  unread?: string;
  tool?: string;
  tools?: string[];
  answer?: unknown;
  late?: unknown;
  /** The process ID of the server it started from --mcp-config. */
  relay?: number;
  /** How it opened the tools' server. */
  opened?: string;
  /** The server it started ended before it had answered. */
  serverGone?: unknown;
  /** A request that is no message: `initialize`. */
  control?: unknown;
}

/** What the program is told to start to reach the tools' socket (service.ts has live-mcp.ts's). */
type Link = Parameters<typeof createClaudeBackend>[0]['link'];
const PROGRAM = '/Applications/TeXforge.app/Contents/MacOS/TeXforge';
const link: Link = (socket) => ({ command: PROGRAM, args: ['--an-argument', '--connect', socket], env: { TEXFORGE_USER_DATA: '/u' } });

/** The socket a process was told to connect to: the last argument of its server. */
const socketOf = (args: string[]): string => (JSON.parse(args[args.indexOf('--mcp-config') + 1]!) as { mcpServers: { texforge: { args: string[] } } }).mcpServers.texforge.args.at(-1)!;

/** A backend on the stand-in, in folders of the test's own. */
function setup(extra: Record<string, string> = {}, config: { path?: string; model?: string; effort?: string } = {}, projects: () => string[] = () => [], reach: Link = link) {
  const made = vi.spyOn(fs, 'mkdtempSync');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-claude-'));
  const folder = (name: string): string => {
    const d = path.join(dir, name);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const claude = path.join(folder('bin'), 'claude');
  fs.symlinkSync(FAKE, claude);
  // node for the stand-in's first line, without the folder that holds it (Homebrew's holds claude too)
  fs.symlinkSync(process.execPath, path.join(folder('node'), 'node'));
  const log = path.join(dir, 'log.jsonl');
  const env: NodeJS.ProcessEnv = { PATH: [path.dirname(claude), path.join(dir, 'node')].join(path.delimiter), HOME: dir, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MARKER: 'handed on', ...extra };
  const started: Array<{ command: string; args: string[]; options: SpawnOptions; child: ChildProcess }> = [];
  /** Run before each start, for a test that changes something just then. */
  const hooks = { start: (_args: string[]): void => undefined };
  const spawn = ((command: string, args: string[], options: SpawnOptions) => {
    if (!command.startsWith(dir + path.sep)) throw new Error(`the test would have started ${command}`);
    hooks.start(args);
    const child = nodeSpawn(command, args, options);
    started.push({ command, args, options, child });
    return child;
  }) as typeof nodeSpawn;
  const settings = { path: claude, model: '', effort: '', ...config };
  const workDir = path.join(dir, 'user-data', 'claude');
  let changed = 0;
  const backend = createClaudeBackend({ link: reach, workDir, version: '9.9.9', config: () => settings, projects, env, spawn, modelsChanged: () => void changed++ });
  /** The folders of the sockets that were opened. */
  const sockets = (): string[] => made.mock.results.map((r) => String(r.value)).filter((d) => path.basename(d).startsWith('texforge-ai-'));
  const notes = (): Note[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Note) : []);
  cleanups.push(async () => {
    backend.dispose();
    for (const s of started) if (!gone(s.child)) s.child.kill('SIGKILL');
    await Promise.all(started.map((s) => ended(s.child)));
    keepModels(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    claude,
    env,
    settings,
    workDir,
    backend,
    hooks,
    started,
    sockets,
    notes,
    /** The processes of conversations. */
    sessions: () => started.filter((s) => s.args.includes('--system-prompt')),
    /** Those that only ask the program which models it has. */
    asked: () => started.filter((s) => s.args.includes('-p') && !s.args.includes('--system-prompt')),
    /** How often the names of the models have changed. */
    changes: () => changed,
    /** What the stand-in was sent, message by message. */
    messages: (): string[] => notes().flatMap((n) => (n.message ? [n.message.message.content[0]!.text] : [])),
  };
}

/** A tool's answer in words. */
const answered = (text: string, ok = true): AiToolAnswer => ({ ok, content: [{ type: 'text', text }] });

/** A turn that keeps what it was told; `edit_file` succeeds. */
function turn(text: string, over: Partial<AiTurn> = {}) {
  const controller = new AbortController();
  const got = { text: '', thinking: 0, calls: [] as Array<[string, Record<string, unknown>]>, limits: [] as Array<AiLimit | null> };
  return {
    conversation: 'one',
    text,
    style: null,
    earlier: '',
    model: '',
    signal: controller.signal,
    tools: AI_TOOLS,
    tool: async (name: string, args: Record<string, unknown>): Promise<AiToolAnswer> => {
      got.calls.push([name, args]);
      return answered(name === 'read_file' ? '     1| teh' : 'Replaced in main.tex.');
    },
    onText: (s: string) => void (got.text += s),
    onThinking: () => void got.thinking++,
    onLimit: (limit: AiLimit | null) => void got.limits.push(limit),
    ...over,
    got,
    stop: () => controller.abort(),
  };
}

/** The lines of `claude --help` (2.1.308) that define the options used, and a few around them. */
const REAL_HELP = `Usage: claude [options] [command] [prompt]

Options:
  --allowedTools, --allowed-tools <tools...>
      Comma or space-separated list of tool names to allow (e.g. "Bash(git *)
      Edit")
  --disable-slash-commands              Disable all skills and commands
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --include-partial-messages            Include partial message chunks as they
                                        arrive (only works with --print and
                                        --output-format=stream-json)
  --input-format <format>               Input format (only works with --print):
                                        "text" (default), or "stream-json"
                                        (realtime streaming input) (choices:
                                        "text", "stream-json")
  --mcp-config <configs...>             Load MCP servers from JSON files or
                                        strings (space-separated)
  --model <model>                       Model for the current session. Provide
                                        an alias for the latest model (e.g.
  --no-session-persistence              Disable session persistence - sessions
  --output-format <format>              Output format (only works with --print):
  --permission-prompts <target>         Who answers permission prompts with
                                        --print: "host" (the SDK host or
  -p, --print                           Print response and exit (useful for
  --restricted                          Restricted mode: removes the built-in
                                        tools that run commands or code (Bash,
  --strict-mcp-config                   Only use MCP servers from --mcp-config,
  --system-prompt <prompt>              System prompt to use for the session
  --tools <tools...>                    Specify the list of available tools from
  --verbose                             Override verbose mode setting from
                                        config
`;

/** A message as main sends it: the editor's state, then the user's words. */
const CONTEXT: AiContext = { file: 'main.tex', line: 2, column: 1, selection: null, around: '     2| <cursor>teh end', section: null, openFiles: [], mainFile: null, engine: 'pdflatex', errors: 0 };
const message = (words: string): string => withContext(words, CONTEXT, null);
/** The words of a conversation, as main hands them to a backend (prompt.ts). */
const SO_FAR = '<earlier>\nUser: Say hello.\nAssistant: Hello wörld.\n</earlier>\n';

/** A turn whose answer has begun and does not end by itself. */
async function begun(t: ReturnType<typeof setup>, over: Partial<AiTurn> = {}) {
  const one = turn('Think !slow', over);
  const run = t.backend.run(one);
  run.catch(() => undefined);
  await vi.waitFor(() => expect(one.got.text).toBe('Working on it'), { timeout: 10_000 });
  return { one, run, child: t.sessions().at(-1)!.child };
}

/** The stand-in starts by its first line and the tools are on a Unix socket: neither on Windows. */
const unix = describe.skipIf(process.platform === 'win32');

/** The arguments of the run that asks the program for its models: the options that keep it closed. */
const ASKS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--restricted', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', '', '--disable-slash-commands', '--no-session-persistence'];

unix('the versions of its models', () => {
  const NAMES = ['Claude Code’s choice', 'Fable', 'Opus', 'Sonnet'];
  const VERSIONS = ['Claude Code’s choice (Opus 5.5)', 'Fable 5.2', 'Fable 5.1', 'Opus 5.5', 'Opus 4.8', 'Opus 4.6', 'Sonnet 5.5'];
  const labels = (): string[] => knownRows('').map((r) => r.label);
  const offered = (state: AiState): string[] => (state.ready ? state.models.map((m) => m.label) : []);

  test('asked with one line when the menu checks, which waits for them; each comes with its levels of effort', async () => {
    const t = setup({ FAKE_CLAUDE_MODELS: 'slow:700' });
    const state = await t.backend.state();
    expect(offered(state)).toEqual(VERSIONS);
    expect(state.ready && state.models.map((m) => m.efforts?.length)).toEqual([5, 5, 5, 5, 5, 4, 5]);
    expect(t.changes()).toBe(1);
    expect(labels()).toEqual(VERSIONS);
    expect(t.asked().map((s) => s.args)).toEqual([ASKS]);
    expect(t.notes().flatMap((n) => (n.control ? [n.control] : []))).toEqual([{ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } }]);
    expect(t.messages()).toEqual([]);
    // started as the check is: in the same folder, with the same environment
    const checked = t.started.find((s) => s.args[0] === 'auth')!;
    expect(t.asked()[0]!.options.cwd).toBe(t.workDir);
    expect(t.asked()[0]!.options.env).toEqual(checked.options.env);
    await ended(t.asked()[0]!.child);
    expect(t.asked()[0]!.child.exitCode).toBe(0);
    expect(offered(await t.backend.state())).toEqual(VERSIONS);
    expect(t.asked()).toHaveLength(1);
  });

  test('once for each program: again when its file has changed, or another is named', async () => {
    const t = setup();
    // a program of its own, so that its time can be changed
    const program = path.join(t.dir, 'program.mjs');
    fs.copyFileSync(FAKE, program);
    fs.chmodSync(program, 0o755);
    t.settings.path = program;
    await t.backend.state();
    await t.backend.state();
    expect(t.asked()).toHaveLength(1);
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(program, later, later);
    await t.backend.state();
    expect(t.asked()).toHaveLength(2);
    fs.appendFileSync(program, '\n// a longer file at the same time\n');
    fs.utimesSync(program, later, later);
    await t.backend.state();
    expect(t.asked()).toHaveLength(3);
    t.settings.path = t.claude;
    await t.backend.state();
    expect(t.asked()).toHaveLength(4);
    await t.backend.state();
    expect(t.asked()).toHaveLength(4);
  });

  test('neither a message nor a sign-in that is no plan asks', async () => {
    const t = setup();
    await t.backend.run(turn('Hi'));
    for (const status of ['out', JSON.stringify({ loggedIn: true, authMethod: 'api_key' })]) {
      t.env.FAKE_CLAUDE_AUTH = status;
      expect(await t.backend.state()).toMatchObject({ ready: false });
    }
    expect(t.asked()).toEqual([]);
    expect(labels()).toEqual(NAMES);
  });

  test.each(['error', 'empty', 'none'])('an answer of "%s": the names as before, no message; asked again at the next check, not at the next look', async (how) => {
    const t = setup({ FAKE_CLAUDE_MODELS: how });
    await t.backend.look();
    await t.backend.look();
    expect(t.asked()).toHaveLength(1);
    expect(labels()).toEqual(NAMES);
    const state = await t.backend.state();
    expect(state).toMatchObject({ ready: true });
    expect(offered(state)).toEqual(NAMES);
    expect(t.asked()).toHaveLength(2);
    expect(t.changes()).toBe(0);
    t.env.FAKE_CLAUDE_MODELS = '';
    expect(offered(await t.backend.state())).toEqual(VERSIONS);
    expect(offered(await t.backend.state())).toEqual(VERSIONS);
    expect(t.asked()).toHaveLength(3);
    expect(t.changes()).toBe(1);
  });

  test('two checks at once ask once', async () => {
    const t = setup({ FAKE_CLAUDE_MODELS: 'slow:300' });
    expect((await Promise.all([t.backend.state(), t.backend.state()])).map(offered)).toEqual([VERSIONS, VERSIONS]);
    expect(t.asked()).toHaveLength(1);
    expect(t.changes()).toBe(1);
  });

  test('a program that does not answer within five seconds is ended, and the names stay', async () => {
    const t = setup({ FAKE_CLAUDE_MODELS: 'never' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const state = t.backend.state();
    await until(() => t.asked().length === 1);
    const [asked] = t.asked();
    await vi.advanceTimersByTimeAsync(4999);
    expect(gone(asked!.child)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    await ended(asked!.child);
    expect(asked!.child.signalCode).toBe('SIGKILL');
    const answer = await state;
    expect(answer).toMatchObject({ ready: true });
    expect(offered(answer)).toEqual(NAMES);
    expect(labels()).toEqual(NAMES);
  });

  test('dispose ends the asking too', async () => {
    const t = setup({ FAKE_CLAUDE_MODELS: 'never' });
    const state = t.backend.state();
    await until(() => t.asked().length === 1);
    expect(t.backend.busy()).toBe(true);
    t.backend.dispose();
    await t.backend.ended();
    expect(t.asked()[0]!.child.signalCode).toBe('SIGKILL');
    await state; // which does not stay open
  });

  test.each(['', 'error'])('nothing of the account comes out of it (FAKE_CLAUDE_MODELS=%s)', async (how) => {
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) => vi.spyOn(console, level));
    const t = setup({ FAKE_CLAUDE_MODELS: how });
    const first = await t.backend.state();
    await ended(t.asked()[0]!.child);
    await new Promise((r) => setTimeout(r, 50));
    const second = await t.backend.state();
    const rows = ['', 'fable', 'claude-opus-4-8', 'claude-opus-4-1'].map(knownRows);
    expect(labels()).toEqual(how === '' ? VERSIONS : NAMES);
    expect(JSON.stringify([first, second, rows, spies.flatMap((s) => s.mock.calls.map(String))])).not.toContain('account-marker');
    expect(fs.readdirSync(t.workDir)).toEqual([]);
  });

  // the side bar or the Settings part shows Claude Code: asked as the menu's check asks, unasked
  test('a look checks and asks as the menu does, once for each program; a later look starts nothing', async () => {
    const t = setup();
    await t.backend.look();
    await vi.waitFor(() => expect(t.changes()).toBe(1), { timeout: 10_000 });
    expect(labels()).toEqual(VERSIONS);
    expect(t.started.map((s) => s.args[0])).toEqual(['--help', 'auth', '-p']);
    expect(t.asked().map((s) => s.args)).toEqual([ASKS]);
    expect(t.messages()).toEqual([]);
    await t.backend.look();
    await t.backend.look();
    expect(t.started).toHaveLength(3);
    // the menu's check still asks whether it is signed in, and no more
    expect(offered(await t.backend.state())).toEqual(VERSIONS);
    expect(t.started.map((s) => s.args[0])).toEqual(['--help', 'auth', '-p', 'auth']);
  });

  test('a look after a check starts nothing, and names the models of the program now set', async () => {
    const t = setup();
    await t.backend.state();
    await vi.waitFor(() => expect(t.changes()).toBe(1), { timeout: 10_000 });
    const other = path.join(t.dir, 'program.mjs');
    fs.copyFileSync(FAKE, other);
    fs.chmodSync(other, 0o755);
    t.settings.path = other;
    t.env.FAKE_CLAUDE_MODELS = JSON.stringify([{ value: 'opus', resolvedModel: 'claude-opus-9', displayName: 'Opus 9' }]);
    await t.backend.look();
    await vi.waitFor(() => expect(t.changes()).toBe(2), { timeout: 10_000 });
    expect(labels()).toContain('Opus 9');
    const before = t.started.length;
    t.settings.path = t.claude;
    await t.backend.look();
    await vi.waitFor(() => expect(labels()).toEqual(VERSIONS));
    expect(t.started).toHaveLength(before);
  });

  test.each<[string, Record<string, string>]>([
    ['signed out', { FAKE_CLAUDE_AUTH: 'out' }],
    ['signed in with a key', { FAKE_CLAUDE_AUTH: JSON.stringify({ loggedIn: true, authMethod: 'api_key' }) }],
    ['too old', { FAKE_CLAUDE_WITHOUT: '--restricted' }],
    ['broken', { FAKE_CLAUDE_BROKEN: 'boom' }],
  ])('a look at a program that is %s says nothing, asks for no models and is not taken again', async (_how, env) => {
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) => vi.spyOn(console, level));
    const t = setup(env);
    await expect(t.backend.look()).resolves.toBeUndefined();
    const started = t.started.length;
    await t.backend.look();
    expect(t.started).toHaveLength(started);
    expect(t.asked()).toEqual([]);
    expect(labels()).toEqual(NAMES);
    expect(spies.flatMap((s) => s.mock.calls)).toEqual([]);
    // the menu still says why
    expect(await t.backend.state()).toMatchObject({ ready: false, message: expect.any(String) });
  });

  test('a look with no program to be found starts nothing and says nothing', async () => {
    const t = setup({}, { path: path.join(os.tmpdir(), 'no-such-claude') });
    await expect(t.backend.look()).resolves.toBeUndefined();
    expect(t.started).toEqual([]);
    expect(fs.existsSync(t.workDir)).toBe(false);
  });

  test('a look at a program that does not answer ends quietly after ten seconds; dispose ends one that runs', async () => {
    const t = setup({ FAKE_CLAUDE_HANG: 'auth' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const look = t.backend.look();
    await until(() => t.started.length === 2);
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    await expect(look).resolves.toBeUndefined();
    expect(t.asked()).toEqual([]);
    const other = setup({ FAKE_CLAUDE_HANG: 'help' });
    const running = other.backend.look();
    await until(() => other.started.length === 1);
    expect(other.backend.busy()).toBe(true);
    other.backend.dispose();
    await expect(running).resolves.toBeUndefined();
    await other.backend.ended();
    expect(other.backend.busy()).toBe(false);
  });
});

unix('finding and checking Claude Code', () => {
  test('ready: the models and where the text goes, checked in an empty folder of its own', async () => {
    const t = setup();
    expect(t.backend.id).toBe('claude-code');
    expect(t.started).toEqual([]);
    const state = await t.backend.state();
    expect(state).toEqual({ backend: 'claude-code', ready: true, where: 'Anthropic, through Claude Code', models: knownRows('') });
    // each version by its full name, which stays with it
    expect(state.ready && state.models.map((m) => m.id)).toEqual(['', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-4-8', 'claude-opus-4-6', 'claude-sonnet-5-5']);
    expect(t.started.map((s) => s.args)).toEqual([['--help'], ['auth', 'status'], ASKS]); // the last: which models there are
    for (const s of t.started) {
      expect(s.options.cwd).toBe(t.workDir);
      // the environment as it is, here: the program's folder already comes first in PATH
      expect(s.options.env).toEqual(t.env);
    }
    expect(fs.readdirSync(t.workDir)).toEqual([]);
    expect(t.sockets()).toEqual([]);
  });

  test('not installed: a message, and nothing is started', async () => {
    const t = setup({}, { path: '/nonexistent/claude' });
    const state = await t.backend.state();
    expect(state).toMatchObject({ backend: 'claude-code', ready: false, message: expect.stringContaining('was not found') });
    expect(state).not.toHaveProperty('command');
    await expect(t.backend.run(turn('Hi'))).rejects.toThrow(/was not found/);
    expect(t.started).toEqual([]);
  });

  test('only an absolute path of an executable file is taken', async () => {
    const t = setup();
    const plain = path.join(t.dir, 'plain');
    fs.writeFileSync(plain, '#!/bin/sh\n');
    for (const p of ['claude', path.relative(process.cwd(), t.claude), plain, t.dir]) {
      t.settings.path = p;
      expect(await t.backend.state(), p).toMatchObject({ ready: false, message: expect.stringContaining('was not found') });
    }
    expect(t.started).toEqual([]);
  });

  test('without a path in Settings: each folder of PATH, then ~/.local/bin; no relative folder', async () => {
    const t = setup({}, { path: '' });
    expect(await t.backend.state()).toMatchObject({ ready: true });
    expect(t.started[0]!.command).toBe(t.claude);
    const local = path.join(t.dir, '.local', 'bin');
    fs.mkdirSync(local, { recursive: true });
    fs.symlinkSync(FAKE, path.join(local, 'claude'));
    t.env.PATH = [path.relative(process.cwd(), path.dirname(t.claude)), '', path.join(t.dir, 'node')].join(path.delimiter);
    const before = t.started.length;
    expect(await t.backend.state()).toMatchObject({ ready: true });
    expect(t.started[before]!.command).toBe(path.join(local, 'claude'));
    expect(t.started[before]!.options.env!.PATH).toBe([local, path.join(t.dir, 'node')].join(path.delimiter));
  });

  test('an npm-installed claude finds the node that stands only beside it: its folder comes first in PATH', async () => {
    const t = setup();
    const npm = path.join(t.dir, 'npm', 'bin');
    fs.mkdirSync(npm, { recursive: true });
    fs.symlinkSync(FAKE, path.join(npm, 'claude')); // a link: the folder of the link counts, not its target's
    fs.symlinkSync(process.execPath, path.join(npm, 'node'));
    t.settings.path = path.join(npm, 'claude');
    const system = path.join(t.dir, 'system'); // as from the Finder: no node in any folder of PATH
    t.env.PATH = system;
    expect(await t.backend.state()).toMatchObject({ ready: true });
    expect(await t.backend.run(turn('Hi'))).toBe('done');
    expect(t.started.map((s) => s.options.env!.PATH)).toEqual(t.started.map(() => [npm, system].join(path.delimiter)));
  });

  test('no start gets a folder of PATH that is relative or lies in an open project', async () => {
    const open: string[] = [];
    const t = setup({}, {}, () => open);
    const paper = path.join(t.dir, 'paper');
    const link = path.join(t.dir, 'linked-paper');
    fs.mkdirSync(path.join(paper, 'bin'), { recursive: true });
    fs.symlinkSync(paper, link);
    open.push(paper);
    const node = path.join(t.dir, 'node');
    t.env.PATH = ['bin', '.', '', path.join(paper, 'bin'), paper, path.join(link, 'bin'), node].join(path.delimiter);
    expect(await t.backend.state()).toMatchObject({ ready: true });
    await t.backend.run(turn('Hi'));
    expect(t.started.map((s) => s.args[0])).toEqual(['--help', 'auth', '-p', 'auth', '-p']); // the first -p asks for the models
    expect(t.started.map((s) => s.options.env!.PATH)).toEqual(t.started.map(() => [path.dirname(t.claude), node].join(path.delimiter)));
  });

  test('a folder of PATH in an open project is passed over; the program set in Settings is not', async () => {
    const open: string[] = [];
    const t = setup({}, { path: '' }, () => open);
    const paper = path.join(t.dir, 'paper');
    const tools = path.join(paper, 'tools');
    const link = path.join(t.dir, 'linked-tools');
    fs.mkdirSync(tools, { recursive: true });
    fs.symlinkSync(FAKE, path.join(tools, 'claude'));
    fs.symlinkSync(FAKE, path.join(paper, 'claude'));
    fs.symlinkSync(tools, link); // the same folder under another name
    t.env.PATH = [paper, tools, link, path.dirname(t.claude), path.join(t.dir, 'node')].join(path.delimiter);
    const found = async (): Promise<string> => {
      const before = t.started.length;
      expect(await t.backend.state()).toMatchObject({ ready: true });
      return t.started[before]!.command;
    };
    expect(await found()).toBe(path.join(paper, 'claude')); // no project is open
    open.push(path.join(t.dir, 'another'), paper);
    expect(await found()).toBe(t.claude);
    t.settings.path = path.join(tools, 'claude'); // the user's own choice
    expect(await found()).toBe(path.join(tools, 'claude'));
  });

  test.each(['--restricted', '--system-prompt', '-p'])('too old: --help does not list %s', async (option) => {
    const t = setup({ FAKE_CLAUDE_WITHOUT: option });
    const old = { message: 'This Claude Code is too old.', command: 'claude update' };
    expect(await t.backend.state()).toEqual({ backend: 'claude-code', ready: false, ...old });
    await expect(t.backend.run(turn('Hi'))).rejects.toMatchObject(old);
    expect(t.started.map((s) => s.args[0])).toEqual(['--help', '--help']);
    expect(t.sockets()).toEqual([]);
  });

  test('reads --help as Claude Code 2.1.308 writes it', async () => {
    const t = setup();
    t.env.FAKE_CLAUDE_HELP = path.join(t.dir, 'help.txt');
    fs.writeFileSync(t.env.FAKE_CLAUDE_HELP, REAL_HELP);
    expect(await t.backend.state()).toMatchObject({ ready: true });
  });

  test('a program that does not run: the message has what it said', async () => {
    const t = setup({ FAKE_CLAUDE_BROKEN: 'env: node: No such file or directory' });
    expect(await t.backend.state()).toEqual({ backend: 'claude-code', ready: false, message: 'Claude Code could not be run: claude --help ended with exit code 127.\nenv: node: No such file or directory' });
  });

  test('signed out: the command to sign in', async () => {
    const t = setup({ FAKE_CLAUDE_AUTH: 'out' });
    const out = { message: 'Claude Code is signed out.', command: 'claude auth login' };
    expect(await t.backend.state()).toEqual({ backend: 'claude-code', ready: false, ...out });
    await expect(t.backend.run(turn('Hi'))).rejects.toMatchObject(out);
    expect(t.sessions()).toEqual([]); // at once, before any conversation is started
    expect(t.sockets()).toEqual([]);
  });

  test('a passed --help check is remembered for the same file, until it changes', async () => {
    const t = setup();
    const program = path.join(t.dir, 'program.mjs');
    fs.copyFileSync(FAKE, program);
    fs.chmodSync(program, 0o755);
    t.settings.path = path.join(t.dir, 'linked');
    fs.symlinkSync(program, t.settings.path);
    const helps = (): number => t.started.filter((s) => s.args[0] === '--help').length;
    await t.backend.state();
    await t.backend.state();
    expect(helps()).toBe(1);
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(program, later, later);
    await t.backend.state();
    expect(helps()).toBe(2);
  });

  test.each([
    ['help', 1],
    ['auth', 2],
  ])('%s that does not answer is ended after ten seconds', async (hangs, processes) => {
    const t = setup({ FAKE_CLAUDE_HANG: hangs });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const state = t.backend.state();
    await until(() => t.started.length === processes);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await state).toMatchObject({ ready: false, message: expect.stringContaining('did not answer') });
    vi.useRealTimers();
    await ended(t.started.at(-1)!.child);
  });
});

unix('an answer', () => {
  test('text and thinking are passed on, and the result line ends it', async () => {
    const t = setup();
    const one = turn(message('Hello?'));
    expect(await t.backend.run(one)).toBe('done');
    expect(one.got.text).toBe('Hello wörld.');
    expect(one.got.thinking).toBe(1);
    expect(one.got.calls).toEqual([]);
  });

  test('the program is started in the empty folder with exactly these options, and one message line', async () => {
    const t = setup();
    await t.backend.run(turn(message('Hello?')));
    const [session] = t.sessions();
    expect(session!.command).toBe(t.claude);
    expect(session!.args).toEqual([
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--restricted', '--strict-mcp-config', '--mcp-config', expect.any(String),
      '--tools', '', '--allowedTools', 'mcp__texforge__read_file,mcp__texforge__list_files,mcp__texforge__edit_file,mcp__texforge__insert_at_cursor,mcp__texforge__problems',
      '--permission-prompts', 'none', '--disable-slash-commands', '--no-session-persistence',
      '--system-prompt', SYSTEM_PROMPT,
    ]);
    expect(session!.options.cwd).toBe(t.workDir);
    const notes = t.notes();
    expect(notes.find((n) => n.args?.includes('-p'))).toMatchObject({ cwd: fs.realpathSync(t.workDir), marker: 'handed on' });
    // alwaysLoad: with input as stream-json, this is what makes the first turn wait for the tools;
    // timeout: a call may wait for the user's review
    expect(notes.find((n) => n.server)!.server).toEqual({ ...link(socketOf(session!.args)), alwaysLoad: true, timeout: 1_800_000 });
    expect(path.basename(path.dirname(socketOf(session!.args)))).toMatch(/^texforge-ai-/);
    expect(notes.find((n) => n.tools)!.tools).toEqual(['read_file', 'list_files', 'edit_file', 'insert_at_cursor', 'problems']);
    expect(notes.flatMap((n) => n.opened ?? [])).toEqual(['server/discover']); // as the real program opens
    expect(notes.find((n) => n.message)!.message).toEqual({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: message('Hello?') }] }, parent_tool_use_id: null });
  });

  test('a program that opens with initialize, as before protocol 2026-07-28, gets the tools and calls them', async () => {
    const t = setup({ FAKE_CLAUDE_OPEN: 'initialize' });
    const one = turn('Mend it !edit');
    expect(await t.backend.run(one)).toBe('done');
    expect(t.notes().flatMap((n) => n.opened ?? [])).toEqual(['initialize']);
    expect(t.notes().find((n) => n.tools)!.tools).toEqual(['read_file', 'list_files', 'edit_file', 'insert_at_cursor', 'problems']);
    expect(one.got.calls).toEqual([['edit_file', { path: 'main.tex', old_text: 'teh', new_text: 'the' }]]);
  });

  test("the user's instruction files, auto memory and @-mentions are off; the rest of the environment arrives as it is", async () => {
    const t = setup({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' }); // a user who has auto memory forced on
    const before = { ...t.env };
    await t.backend.run(turn('Hi'));
    // CLAUDE_CODE_DISABLE_FILE_MENTIONS: an @path in the document is no file to attach; the two of the
    // tools: a page's picture is not too much, and a call that takes long stays in the answer
    expect(t.sessions()[0]!.options.env).toEqual({ ...before, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1', MAX_MCP_OUTPUT_TOKENS: '200000', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' });
    expect(t.notes().find((n) => n.args?.includes('-p'))!.memoryOff).toEqual(['1', '1']);
    // a check is no conversation and gets no such flags, and TeXforge's own environment stays
    for (const s of t.started) if (!s.args.includes('--system-prompt')) expect(s.options.env).toEqual(before);
    expect(t.env).toEqual(before);
  });

  test("the turn's model is named, else the one of Settings", async () => {
    const t = setup({}, { model: 'fable' });
    await t.backend.run(turn('Hi', { conversation: 'a', model: 'opus' }));
    await t.backend.run(turn('Hi', { conversation: 'b' }));
    expect(t.sessions().map((s) => s.args.slice(-2))).toEqual([['--model', 'opus'], ['--model', 'fable']]);
  });

  test('the effort chosen counts, also before one named in the environment, which counts when none is chosen', async () => {
    const t = setup({ CLAUDE_CODE_EFFORT_LEVEL: 'low' }, { model: 'fable', effort: 'max' });
    await t.backend.run(turn('Hi', { conversation: 'a' }));
    t.settings.effort = '';
    await t.backend.run(turn('Hi', { conversation: 'b' }));
    expect(t.sessions().map((s) => s.args.slice(-2))).toEqual([['--effort', 'max'], ['--model', 'fable']]);
    expect(t.sessions().map((s) => s.options.env!['CLAUDE_CODE_EFFORT_LEVEL'])).toEqual([undefined, 'low']);
  });

  test('claudeArgs: the model and the effort only when one is chosen, and tools only when there are some', () => {
    const some = { mcpConfig: '{"mcpServers":{}}', systemPrompt: 'Be brief.', model: '', effort: '', tools: ['read_file'] };
    const none = claudeArgs(some);
    expect(none.slice(9, 11)).toEqual(['--mcp-config', '{"mcpServers":{}}']);
    expect(none.slice(-2)).toEqual(['--system-prompt', 'Be brief.']);
    expect(none[none.indexOf('--allowedTools') + 1]).toBe('mcp__texforge__read_file');
    expect(claudeArgs({ ...some, tools: [] })).not.toContain('--allowedTools');
    expect(claudeArgs({ ...some, tools: [] })).toEqual(none.filter((a) => a !== '--allowedTools' && a !== 'mcp__texforge__read_file'));
    expect(claudeArgs({ ...some, model: 'sonnet' })).toEqual([...none, '--model', 'sonnet']);
    expect(claudeArgs({ ...some, effort: 'xhigh' })).toEqual([...none, '--effort', 'xhigh']);
    expect(claudeArgs({ ...some, model: 'sonnet', effort: 'low' })).toEqual([...none, '--model', 'sonnet', '--effort', 'low']);
  });

  test('an edit goes through the socket to the running turn, and its result back', async () => {
    const t = setup();
    const one = turn(message('Fix the typo. !edit'));
    expect(await t.backend.run(one)).toBe('done');
    expect(one.got.calls).toEqual([['edit_file', { path: 'main.tex', old_text: 'teh', new_text: 'the' }]]);
    expect(t.notes().find((n) => n.tool)!.answer).toEqual({ content: [{ type: 'text', text: 'Replaced in main.tex.' }] });
    expect(one.got.text).toBe('Editing. Done: Replaced in main.tex.');
  });

  test('a refusal reaches the model as a tool error with its words', async () => {
    const t = setup();
    const one = turn('Fix it. !edit', { tool: async () => answered('old_text is not in main.tex.', false) });
    await t.backend.run(one);
    expect(one.got.text).toContain('Refused: old_text is not in main.tex.');
  });

  test('a call without a running turn gets a tool error', async () => {
    const t = setup();
    const one = turn('Answer, then call a tool. !late');
    await t.backend.run(one);
    await vi.waitFor(() => expect(t.notes().some((n) => n.late)).toBe(true), { timeout: 10_000 });
    expect(t.notes().find((n) => n.late)!.late).toEqual({ isError: true, content: [{ type: 'text', text: expect.stringContaining('No answer is running') }] });
    expect(one.got.calls).toEqual([]);
  });

  test('a second message goes to the same process, as it is', async () => {
    const t = setup();
    await t.backend.run(turn(message('One')));
    const two = turn(message('Two'));
    await t.backend.run(two);
    expect(two.got.text).toBe('Hello wörld.');
    expect(t.sessions()).toHaveLength(1);
    expect(t.messages()).toEqual([message('One'), message('Two')]);
  });

  test('conversations have a process each, and their tools reach their own turn', async () => {
    const t = setup();
    const a = turn('!edit', { conversation: 'a' });
    const b = turn('!read', { conversation: 'b' });
    await Promise.all([t.backend.run(a), t.backend.run(b)]);
    expect(t.sessions()).toHaveLength(2);
    expect(a.got.calls.map((c) => c[0])).toEqual(['edit_file']);
    expect(b.got.calls.map((c) => c[0])).toEqual(['read_file']);
  });

  test('a new message ends the answer before it, as with the other servers', async () => {
    const t = setup();
    const { one, run } = await begun(t);
    const next = turn('Instead');
    expect(await t.backend.run(next)).toBe('done');
    await expect(run).rejects.toThrow('Stopped.');
    expect(one.got.text).toBe('Working on it');
    expect(next.got.text).toBe('Hello wörld.');
    expect(t.notes().flatMap((n) => n.signal ?? [])).toContain('SIGINT');
    expect(t.sessions()).toHaveLength(2); // never into a process that was told to stop
  });

  test('an answer that was not streamed is taken from the result line', async () => {
    const t = setup();
    const one = turn('!whole');
    expect(await t.backend.run(one)).toBe('done');
    expect(one.got.text).toBe('All at once.');
  });

  test('a failed result is an error with its text, and the process goes on', async () => {
    const t = setup();
    const failed = t.backend.run(turn('!fail'));
    await expect(failed).rejects.toBeInstanceOf(AiError);
    await expect(failed).rejects.toMatchObject({ message: 'API Error: 529 Overloaded', command: undefined });
    expect(await t.backend.run(turn('Again'))).toBe('done');
    expect(t.sessions()).toHaveLength(1);
  });

  test('signed out in mid-conversation: the command to sign in, and a new process afterwards', async () => {
    const t = setup();
    await t.backend.run(turn('Hi'));
    await expect(t.backend.run(turn('And now? !signout'))).rejects.toMatchObject({ message: 'Claude Code is signed out.', command: 'claude auth login' });
    await ended(t.sessions()[0]!.child);
    expect(await t.backend.run(turn('Signed in again'))).toBe('done');
    expect(t.sessions()).toHaveLength(2);
  });

  test.each([
    ['failed', 'Hi'],
    ['never', 'Read it. !read'],
  ])("the tools' server %s: one sentence, and the process ends", async (mode, words) => {
    const t = setup({ FAKE_CLAUDE_MCP: mode });
    const one = turn(words);
    await expect(t.backend.run(one)).rejects.toMatchObject({ message: "Claude Code could not start TeXforge's tools." });
    expect(one.got.calls).toEqual([]);
    const [session] = t.sessions();
    await ended(session!.child);
    expect(fs.existsSync(path.dirname(socketOf(session!.args)))).toBe(false);
  });
});

/** What the user reads where a use of Claude Code would be billed as API use. */
const NO_PLAN = 'Claude Code is not signed in with a Claude plan. Any other sign-in is billed as API use, which the side bar refuses. Sign in with your plan. If this message stays, remove the API key, key helper or profile that is set up for Claude Code.';
const USAGE_CREDITS = "Your plan's limit is used up, and Claude Code went on with usage credits, which are billed separately. The answer was stopped. To rule this out, turn usage credits off in your Claude account.";

unix('only the plan, never an API key', () => {
  const refused = { message: NO_PLAN, command: 'claude auth login' };

  test('no start gets a key, a token or an address of the API, or another provider of it', async () => {
    const billed = { ANTHROPIC_API_KEY: 'stand-in', ANTHROPIC_AUTH_TOKEN: 'stand-in', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', CLAUDE_CODE_USE_BEDROCK: '1' };
    const kept = { CLAUDE_CODE_OAUTH_TOKEN: 'stand-in', CLAUDE_CONFIG_DIR: '/nowhere/claude' };
    const t = setup({ ...billed, ...kept });
    await t.backend.run(turn('Hi'));
    expect(t.started.map((s) => s.args[0])).toEqual(['--help', 'auth', '-p']);
    for (const { options } of t.started) {
      expect(Object.keys(options.env!).filter((name) => name in billed)).toEqual([]);
      expect(options.env).toMatchObject(kept);
    }
    expect(t.env).toMatchObject(billed); // TeXforge's own environment stays
  });

  test.each([
    ['a key', { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' }],
    ['the Console', { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' }],
    ['a key helper', { loggedIn: true, authMethod: 'api_key_helper' }],
    ['another provider', { loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' }],
    ['a key beside a plan', { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', apiKeySource: '/login managed key' }],
    ['another provider beside a token', { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'vertex' }],
    // a sign-in with the Claude Console without a key (a profile) is reported as a token
    ['a Console profile', { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }],
    ['nothing more said', { loggedIn: true }],
    ['a way unknown so far', { loggedIn: true, authMethod: 'gateway', apiProvider: 'firstParty' }],
  ])('not a plan (%s): not ready, and no conversation is started', async (_what, status) => {
    const t = setup({ FAKE_CLAUDE_AUTH: JSON.stringify(status) });
    expect(await t.backend.state()).toEqual({ backend: 'claude-code', ready: false, ...refused });
    await expect(t.backend.run(turn('Hi'))).rejects.toMatchObject(refused);
    expect(t.sessions()).toEqual([]); // nothing was sent
    expect(t.sockets()).toEqual([]);
  });

  test('a token of no plan: an empty CLAUDE_CODE_OAUTH_TOKEN does not make it one', async () => {
    const status = { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' };
    const t = setup({ FAKE_CLAUDE_AUTH: JSON.stringify(status), CLAUDE_CODE_OAUTH_TOKEN: '' });
    await expect(t.backend.run(turn('Hi'))).rejects.toMatchObject(refused);
    expect(t.sessions()).toEqual([]);
  });

  test.each([
    ['a plan', { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', apiKeySource: 'none', subscriptionType: 'max' }, {}],
    ['a plan, the fields null', { loggedIn: true, authMethod: 'claude.ai', apiProvider: null, apiKeySource: null }, {}],
    ['a plan, the fields missing', { loggedIn: true, authMethod: 'claude.ai' }, {}],
    ['a token of claude setup-token', { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }, { CLAUDE_CODE_OAUTH_TOKEN: 'stand-in' }],
  ])('signed in with %s: ready, and answered', async (_what, status, env) => {
    const t = setup({ FAKE_CLAUDE_AUTH: JSON.stringify(status), ...env });
    expect(await t.backend.state()).toMatchObject({ ready: true });
    expect(await t.backend.run(turn('Hi'))).toBe('done');
  });

  test('auth status is asked before every message; once it is no plan, the process is ended and nothing is sent', async () => {
    const t = setup();
    await t.backend.run(turn('One'));
    await t.backend.run(turn('Two'));
    expect(t.started.map((s) => s.args[0])).toEqual(['--help', 'auth', '-p', 'auth']);
    t.env.FAKE_CLAUDE_AUTH = JSON.stringify({ loggedIn: true, authMethod: 'api_key' }); // changed meanwhile
    await expect(t.backend.run(turn('Three'))).rejects.toMatchObject(refused);
    const [session] = t.sessions();
    await ended(session!.child);
    expect(t.sessions()).toHaveLength(1);
    expect(t.messages()).toEqual(['One', 'Two']);
  });

  test('a Stop during the check of a later message sends nothing, and keeps the process', async () => {
    const t = setup();
    await t.backend.run(turn('One'));
    t.env.FAKE_CLAUDE_HANG = 'auth';
    const two = turn('Two');
    const run = t.backend.run(two);
    run.catch(() => undefined);
    await until(() => t.started.length === 4);
    two.stop();
    await expect(run).rejects.toThrow('Stopped.');
    delete t.env.FAKE_CLAUDE_HANG;
    expect(await t.backend.run(turn('Three'))).toBe('done');
    expect(t.sessions()).toHaveLength(1);
    expect(t.messages()).toEqual(['One', 'Three']);
  });

  test.each([
    ['fails', 'fail', 'Claude Code could not be run: claude auth status ended with exit code 2.\nerror: the settings file cannot be read'],
    ['says nothing', 'silent', 'Claude Code could not be run: claude auth status ended with exit code 0.'],
    ['says no object', '[true]', 'Claude Code could not be run: claude auth status ended with exit code 0.'],
    ['does not say whether it is signed in', '{"loggedIn":"yes"}', 'Claude Code could not be run: claude auth status ended with exit code 0.'],
  ])('auth status that %s is not taken for signed out', async (_what, answer, words) => {
    const t = setup({ FAKE_CLAUDE_AUTH: answer });
    expect(await t.backend.state()).toEqual({ backend: 'claude-code', ready: false, message: words });
    await expect(t.backend.run(turn('Hi'))).rejects.toMatchObject({ message: words, command: undefined });
    expect(t.sessions()).toEqual([]);
  });

  test('another program in Settings: a new process of it, and nothing more to the old one', async () => {
    const t = setup();
    await t.backend.run(turn('One'));
    const other = path.join(t.dir, 'bin', 'claude-2');
    fs.symlinkSync(FAKE, other);
    t.settings.path = other;
    await t.backend.run(turn('Two'));
    expect(t.sessions().map((s) => s.command)).toEqual([t.claude, other]);
  });

  test('stopped while it asks how the program is signed in: no conversation is started', async () => {
    const t = setup();
    const one = turn('Hi');
    const run = t.backend.run(one);
    run.catch(() => undefined);
    await until(() => t.started.length === 2);
    one.stop();
    await expect(run).rejects.toThrow('Stopped.');
    await ended(t.started[1]!.child);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.sessions()).toEqual([]);
    expect(t.sockets()).toEqual([]);
  });

  test.each(['ANTHROPIC_API_KEY', 'apiKeyHelper', '/login managed key', 'user'])('the first line names a key (%s): the process is ended, with the same sentence', async (source) => {
    const t = setup({ FAKE_CLAUDE_KEY_SOURCE: source });
    const one = turn('Hi');
    await expect(t.backend.run(one)).rejects.toMatchObject(refused);
    expect(one.got.text).toBe('');
    const [session] = t.sessions();
    await ended(session!.child);
    expect(fs.existsSync(path.dirname(socketOf(session!.args)))).toBe(false);
  });
});

unix("the plan's limits", () => {
  const warned = { status: 'allowed_warning', resetsAt: 1798383600, rateLimitType: 'seven_day', utilization: 0.82, isUsingOverage: false };
  const limit = { of: 'weekly', percent: 82, resets: 1798383600000 };

  test('a warning is passed on with an answer, one that was stopped or failed too', async () => {
    const t = setup({ FAKE_CLAUDE_LIMIT: JSON.stringify(warned) });
    const done = turn('Hi');
    await t.backend.run(done);
    const failed = turn('!fail');
    await expect(t.backend.run(failed)).rejects.toThrow('529');
    const { one, run } = await begun(t);
    one.stop();
    await expect(run).rejects.toThrow('Stopped.');
    await vi.waitFor(() => expect(one.got.limits).toHaveLength(1), { timeout: 10_000 });
    expect([done.got.limits, failed.got.limits, one.got.limits]).toEqual([[limit], [limit], [limit]]);
  });

  test('a limit that is reached: the error in the words of the program, with no command, and no warning', async () => {
    const t = setup();
    const one = turn('!limit');
    await expect(t.backend.run(one)).rejects.toMatchObject({ message: "You've hit your weekly limit · resets Mon 12:00am", command: undefined });
    expect(one.got.limits).toEqual([null]);
  });

  test('usage credits pay, as a limit event says: the process is ended at once, with its sentence', async () => {
    const t = setup({ FAKE_CLAUDE_LIMIT: JSON.stringify({ status: 'allowed', rateLimitType: 'five_hour', overageStatus: 'allowed', isUsingOverage: true }) });
    await expect(t.backend.run(turn('Hi'))).rejects.toMatchObject({ message: USAGE_CREDITS, command: undefined });
    const [session] = t.sessions();
    await ended(session!.child);
    expect(fs.existsSync(path.dirname(socketOf(session!.args)))).toBe(false);
  });
});

unix('stopping', () => {
  test('already stopped: nothing is started', async () => {
    const t = setup();
    const one = turn('Hi');
    one.stop();
    await expect(t.backend.run(one)).rejects.toThrow('Stopped.');
    expect(t.started).toEqual([]);
  });

  test('stopped while the program is being checked: no conversation is started', async () => {
    const t = setup();
    const one = turn('Hi');
    const run = t.backend.run(one);
    run.catch(() => undefined);
    await until(() => t.started.length === 1);
    one.stop();
    await expect(run).rejects.toBeInstanceOf(AiError);
    await expect(run).rejects.toThrow('Stopped.');
    await ended(t.started[0]!.child);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.started).toHaveLength(1);
    expect(t.sockets()).toEqual([]);
  });

  test('SIGINT ends the answer; a message right after Stop goes to a new process, and the old one gets nothing', async () => {
    const t = setup();
    const { one, run } = await begun(t);
    const since = Date.now();
    one.stop();
    const next = turn('And now?', { earlier: SO_FAR });
    const answered = t.backend.run(next);
    await expect(run).rejects.toThrow('Stopped.');
    expect(Date.now() - since).toBeLessThan(1000);
    expect(await answered).toBe('done');
    expect(next.got.text).toBe('Hello wörld.');
    const [old, fresh] = t.sessions();
    const heard = t.notes().flatMap((n) => (n.message ? [[n.pid, n.message.message.content[0]!.text]] : []));
    expect(heard).toEqual([[old!.child.pid, 'Think !slow'], [fresh!.child.pid, `${SO_FAR}And now?`]]);
    expect(t.notes().flatMap((n) => n.signal ?? [])).toContain('SIGINT');
    await ended(old!.child);
    expect(t.notes().flatMap((n) => n.unread ?? [])).toEqual([]); // nothing was written to the old one
    expect(one.got.text).toBe('Working on it');
  });

  test('after several stops in a conversation only the last process runs, with its socket', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      const { one, run } = await begun(t);
      one.stop();
      await expect(run).rejects.toThrow('Stopped.');
    }
    expect(await t.backend.run(turn('Again'))).toBe('done');
    const before = t.sessions().slice(0, -1);
    expect(before).toHaveLength(3);
    for (const { child } of before) await ended(child);
    expect(before.map(({ args }) => fs.existsSync(path.dirname(socketOf(args))))).toEqual([false, false, false]);
    expect(gone(t.sessions().at(-1)!.child)).toBe(false);
  });

  test('a program that stays after an interrupted answer is ended, and the next message starts another', async () => {
    const t = setup({ FAKE_CLAUDE_SIGINT: 'stays' });
    const { one, run, child } = await begun(t);
    one.stop();
    await expect(run).rejects.toThrow('Stopped.');
    const next = turn('And now?', { earlier: SO_FAR });
    expect(await t.backend.run(next)).toBe('done');
    await ended(child);
    expect(t.sessions()).toHaveLength(2);
    expect(t.messages().at(-1)).toBe(`${SO_FAR}And now?`);
  });

  test('a program that ignores SIGINT gets SIGTERM after two seconds', async () => {
    const t = setup({ FAKE_CLAUDE_IGNORE: 'SIGINT' });
    const { one, run, child } = await begun(t);
    const since = Date.now();
    one.stop();
    await expect(run).rejects.toThrow('Stopped.');
    expect(Date.now() - since).toBeLessThan(1000);
    await ended(child);
    expect(Date.now() - since).toBeGreaterThanOrEqual(1900);
    expect(t.notes().flatMap((n) => n.signal ?? [])).toEqual(['SIGINT', 'SIGTERM']);
    expect(await t.backend.run(turn('Again'))).toBe('done');
    expect(t.sessions()).toHaveLength(2);
  });

  test('one that ignores SIGTERM too is killed five seconds later; the next message does not wait for that', async () => {
    const t = setup({ FAKE_CLAUDE_IGNORE: 'SIGINT,SIGTERM' });
    const { one, run, child } = await begun(t);
    const since = Date.now();
    one.stop();
    await expect(run).rejects.toThrow('Stopped.');
    expect(await t.backend.run(turn('Again'))).toBe('done');
    expect(Date.now() - since).toBeLessThan(6000);
    expect(gone(child)).toBe(false);
    await ended(child);
    expect(child.signalCode).toBe('SIGKILL');
    expect(Date.now() - since).toBeGreaterThanOrEqual(6900);
  });
});

unix('when the process ends', () => {
  test('in mid-answer: an error with the end of its error output', async () => {
    const t = setup();
    const one = turn('!crash');
    const error = (await t.backend.run(one).catch((e: unknown) => e)) as AiError;
    expect(error).toBeInstanceOf(AiError);
    expect(error.message).toContain('Claude Code ended unexpectedly (exit code 3)');
    expect(error.message).toContain('fatal: the stand-in gave up');
    expect(error.message).not.toContain('START');
    expect(error.message.length).toBeGreaterThan(4000);
    expect(error.message.length).toBeLessThan(4200);
    expect(one.got.text).toBe('Half an ans');
    expect(fs.existsSync(path.dirname(socketOf(t.sessions()[0]!.args)))).toBe(false);
  });

  test('a new process is given the conversation so far; one that has heard it is not', async () => {
    const t = setup();
    const send = (words: string) => t.backend.run(turn(message(words), { earlier: SO_FAR }));
    await send('One');
    await send('Two');
    await expect(send('Think hard. !crash')).rejects.toThrow(/ended unexpectedly/);
    await send('Still there?');
    await send('More');
    expect(t.sessions()).toHaveLength(2);
    expect(t.messages()).toEqual([SO_FAR + message('One'), message('Two'), message('Think hard. !crash'), SO_FAR + message('Still there?'), message('More')]);
  });

  test('another model starts a new process, given the conversation so far, and so does another effort', async () => {
    const t = setup();
    await t.backend.run(turn(message('One')));
    await t.backend.run(turn(message('Two'), { model: 'sonnet', earlier: SO_FAR }));
    const [first, second] = t.sessions();
    expect(second!.args.slice(-2)).toEqual(['--model', 'sonnet']);
    await ended(first!.child);
    expect(fs.existsSync(path.dirname(socketOf(first!.args)))).toBe(false);
    expect(t.messages().at(-1)).toBe(SO_FAR + message('Two'));
    t.settings.effort = 'high';
    await t.backend.run(turn(message('Three'), { model: 'sonnet', earlier: SO_FAR }));
    await t.backend.run(turn(message('Four'), { model: 'sonnet', earlier: SO_FAR }));
    expect(t.sessions()).toHaveLength(3);
    expect(t.sessions()[2]!.args.slice(-4)).toEqual(['--model', 'sonnet', '--effort', 'high']);
    await ended(second!.child);
    expect(t.messages().slice(-2)).toEqual([SO_FAR + message('Three'), message('Four')]);
  });

  test('APA 7th switched off: a new process, which has been told of no style', async () => {
    const t = setup();
    const styled = (words: string) => turn(withContext(words, CONTEXT, 'apa7'), { style: 'apa7', earlier: SO_FAR });
    const plain = (words: string) => turn(message(words), { earlier: SO_FAR });
    await t.backend.run(plain('One'));
    await t.backend.run(styled('Two'));
    await t.backend.run(styled('Three'));
    expect(t.sessions()).toHaveLength(1); // switched on, the process stays
    await t.backend.run(plain('Four'));
    expect(t.sessions()).toHaveLength(2);
    await ended(t.sessions()[0]!.child);
    expect(t.messages().at(-1)).toBe(SO_FAR + message('Four'));
    await t.backend.run(plain('Five'));
    await t.backend.run(styled('Six'));
    expect(t.sessions()).toHaveLength(2);
    expect(t.messages().at(-2)).toBe(message('Five'));
  });

  test('one that had ended before it answered: the message goes to a new one', async () => {
    const t = setup();
    await t.backend.run(turn('One'));
    const two = turn('Two !deaf', { earlier: SO_FAR });
    expect(await t.backend.run(two)).toBe('done');
    expect(two.got.text).toBe('Hello wörld.');
    expect(t.sessions()).toHaveLength(2);
    expect(t.messages().at(-1)).toBe(`${SO_FAR}Two !deaf`);
  });

  test('a new one that ends without a word is an error: no second try', async () => {
    const t = setup();
    await expect(t.backend.run(turn('!deaf'))).rejects.toThrow('Claude Code ended unexpectedly (exit code 1).');
    expect(t.sessions()).toHaveLength(1);
  });

  test('a program that cannot be started: the error says so, and its socket is removed', async () => {
    const t = setup();
    const program = path.join(t.dir, 'program.mjs');
    const then = new Date(2026, 0, 1);
    fs.copyFileSync(FAKE, program);
    fs.chmodSync(program, 0o755);
    fs.utimesSync(program, then, then);
    t.settings.path = program;
    expect(await t.backend.state()).toMatchObject({ ready: true });
    // the same path and time, so --help is not asked again; without its interpreter from the
    // start of the conversation on
    t.hooks.start = (args) => {
      if (!args.includes('-p')) return;
      fs.writeFileSync(program, '#!/nonexistent/interpreter\n');
      fs.utimesSync(program, then, then);
    };
    await expect(t.backend.run(turn('Hi'))).rejects.toThrow(/Claude Code could not be started/);
    expect(t.sockets()).toHaveLength(1);
    expect(fs.existsSync(t.sockets()[0]!)).toBe(false);
  });
});

unix('the end of a process', () => {
  test('after ten idle minutes; the conversation is kept', async () => {
    const t = setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await t.backend.run(turn('One'));
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await t.backend.run(turn('Two'));
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    const [session] = t.sessions();
    expect(session!.child.stdin!.writableEnded).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    expect(session!.child.stdin!.writableEnded).toBe(true);
    await ended(session!.child);
    expect(fs.existsSync(path.dirname(socketOf(session!.args)))).toBe(false);
    await t.backend.run(turn('Three', { earlier: SO_FAR }));
    expect(t.sessions()).toHaveLength(2);
    expect(t.messages().at(-1)).toBe(`${SO_FAR}Three`);
  });

  test.each([
    ['text', '!flood'],
    ['thinking', '!ponder'],
    ["a tool's input", '!scrawl'],
    ['one line', '!noend'],
  ])('%s without an end: the answer is ended, and the program with it', async (_what, word) => {
    const t = setup();
    const one = turn(`Go on ${word}`);
    await expect(t.backend.run(one)).rejects.toThrow('The answer was too long, so TeXforge ended it.');
    expect(one.got.text.length).toBeLessThanOrEqual(4_000_000);
    await ended(t.sessions()[0]!.child);
    expect(await t.backend.run(turn('Next'))).toBe('done');
    expect(t.sessions()).toHaveLength(2);
  });

  test('3.9 million characters are within the limit', async () => {
    const t = setup();
    const one = turn('Go on !long');
    expect(await t.backend.run(one)).toBe('done');
    expect(one.got.text).toHaveLength(3_900_000);
  });

  test.each([
    ['help', '--help'],
    ['auth', 'auth status'],
  ])('%s that writes without end is ended after 1 MB, and has failed', async (flooded, command) => {
    const t = setup({ FAKE_CLAUDE_FLOOD: flooded });
    expect(await t.backend.state()).toEqual({ backend: 'claude-code', ready: false, message: `Claude Code could not be run: claude ${command} wrote more than 1 MB.` });
    await ended(t.started.at(-1)!.child);
  });

  test.each(['SIGTERM', 'SIGKILL'] as const)('a program ended by %s leaves no folder, between two answers or in one, connected or not', async (signal) => {
    const unconnected: Record<string, string> = { FAKE_CLAUDE_MCP: 'never' };
    for (const extra of [{}, unconnected]) {
      const t = setup(extra);
      await t.backend.run(turn('One'));
      for (const step of ['between', 'in'] as const) {
        const busy = step === 'in' ? await begun(t) : null;
        const session = t.sessions().at(-1)!;
        session.child.kill(signal);
        if (busy) await expect(busy.run).rejects.toThrow(/ended unexpectedly/);
        await ended(session.child);
        await vi.waitFor(() => expect(fs.existsSync(path.dirname(socketOf(session.args)))).toBe(false));
      }
    }
  });

  /** The links that start a process of their own: the stand-in as TeXforge with --connect, and on a Mac the real nc. */
  const links: Array<[string, Link]> = [
    ['the app’s relay', (socket) => ({ command: process.execPath, args: [FAKE, '--relay', '--connect', socket], env: { TEXFORGE_USER_DATA: '/u' } })],
    ...(onMac ? ([['nc', linkToWindow({ platform: 'darwin', app: { command: PROGRAM, args: [] } })]] as Array<[string, Link]>) : []),
  ];

  describe.each(links)('the link to the window: %s', (_name, reach) => {
    test.each(['SIGTERM', 'SIGKILL'] as const)('ended by %s it leaves no folder, and the next message starts anew', async (signal) => {
      // the stand-in starts the server of --mcp-config and speaks MCP with it, as Claude Code does
      const t = setup({ FAKE_CLAUDE_MCP: 'spawn' }, {}, () => [], reach);
      expect(await t.backend.run(turn('One !read'))).toBe('done');
      const pid = t.notes().find((n) => n.relay)!.relay!;
      process.kill(pid, signal);
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 });
      expect(fs.existsSync(path.dirname(socketOf(t.sessions()[0]!.args)))).toBe(false);
      await new Promise((r) => setTimeout(r, 200)); // the end of the connection arrives
      expect(await t.backend.run(turn('Two'))).toBe('done');
      expect(t.sessions()).toHaveLength(2);
    });
  });

  test.runIf(onMac)('on a Mac the program starts nc, and a call comes through it', async () => {
    const t = setup({ FAKE_CLAUDE_MCP: 'spawn' }, {}, () => [], linkToWindow({ platform: 'darwin', app: { command: PROGRAM, args: [] } }));
    const one = turn('Mend it !edit');
    expect(await t.backend.run(one)).toBe('done');
    expect(one.got.calls).toEqual([['edit_file', { path: 'main.tex', old_text: 'teh', new_text: 'the' }]]);
    const socket = socketOf(t.sessions()[0]!.args);
    expect(t.notes().find((n) => n.server)!.server).toEqual({ command: '/usr/bin/nc', args: ['-U', socket], env: {}, alwaysLoad: true, timeout: 1_800_000 });
    const pid = t.notes().find((n) => n.relay)!.relay!;
    expect(process.kill(pid, 0)).toBe(true);
    t.backend.forget('one');
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 });
  });

  // the stand-in reports a server that ends before it has answered as failed, as the real program does
  test.runIf(onMac)('nc at a socket that is not there: the same sentence, and the process ends', async () => {
    const nc = linkToWindow({ platform: 'darwin', app: { command: PROGRAM, args: [] } });
    const t = setup({ FAKE_CLAUDE_MCP: 'spawn' }, {}, () => [], (socket) => nc(`${socket}.gone`));
    const one = turn('Hi');
    await expect(t.backend.run(one)).rejects.toMatchObject({ message: "Claude Code could not start TeXforge's tools." });
    expect(t.notes().some((n) => n.serverGone)).toBe(true);
    const [session] = t.sessions();
    await ended(session!.child);
    expect(fs.existsSync(path.dirname(socketOf(session!.args)))).toBe(false);
  });

  test('forget() ends the process, removes its socket and forgets the conversation', async () => {
    const t = setup();
    await t.backend.run(turn('One'));
    const [session] = t.sessions();
    t.backend.forget('one');
    await ended(session!.child);
    expect(fs.existsSync(path.dirname(socketOf(session!.args)))).toBe(false);
    await t.backend.run(turn('Two'));
    expect(t.messages().at(-1)).toBe('Two');
    t.backend.forget('no such conversation');
  });

  test('forget() in mid-answer stops it', async () => {
    const t = setup();
    const { run, child } = await begun(t);
    t.backend.forget('one');
    await expect(run).rejects.toThrow('Stopped.');
    await ended(child);
    for (const d of t.sockets()) expect(fs.existsSync(d)).toBe(false);
  });

  test('dispose() leaves no process, socket or folder behind, also in mid-answer', async () => {
    const t = setup();
    await t.backend.run(turn('One', { conversation: 'a' }));
    const { run } = await begun(t, { conversation: 'b' });
    const starting = t.backend.run(turn('Three', { conversation: 'c' }));
    starting.catch(() => undefined);
    expect(t.sockets()).toHaveLength(2);
    t.backend.dispose();
    await expect(run).rejects.toThrow('Stopped.');
    await expect(starting).rejects.toThrow('Stopped.');
    await expect(t.backend.run(turn('Four'))).rejects.toThrow('Stopped.');
    await new Promise((r) => setTimeout(r, 300));
    for (const s of t.started) await ended(s.child);
    for (const d of t.sockets()) expect(fs.existsSync(d)).toBe(false);
    expect(t.sessions()).toHaveLength(2);
  });

  test('after dispose() a check starts nothing', async () => {
    const t = setup();
    t.backend.dispose();
    expect(await t.backend.state()).toMatchObject({ ready: false });
    expect(t.started).toEqual([]);
  });
});

unix('the tools of the answer', () => {
  /** The twenty tools as TeXforge's MCP server lists them. */
  const served: AiToolSpec[] = makeTools({} as Workspace, { appCommand: null, chktex: { dir: null, workerFile: null } }).map((t) => ({ name: t.name, title: t.title, description: t.description, schema: t.inputSchema, readOnly: t.annotations.readOnlyHint }));

  test('all of them are offered and allowed, with time for a review and room for a page’s picture', async () => {
    const t = setup();
    await t.backend.run(turn('Hello', { tools: served }));
    const [session] = t.sessions();
    const names = served.map((s) => s.name);
    expect(names).toHaveLength(20);
    expect(session!.args[session!.args.indexOf('--allowedTools') + 1]).toBe(names.map((n) => `mcp__texforge__${n}`).join(','));
    expect(t.notes().find((n) => n.tools)!.tools).toEqual(names);
    expect(t.notes().find((n) => n.server)!.server).toMatchObject({ alwaysLoad: true, timeout: 1_800_000 });
    expect(session!.options.env).toMatchObject({ MAX_MCP_OUTPUT_TOKENS: '200000', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' });
  });

  test('none: the program starts without a server, a socket or an allowed tool, and keeps its process', async () => {
    const t = setup();
    const one = turn('Answer from my words.', { tools: [] });
    expect(await t.backend.run(one)).toBe('done');
    const [session] = t.sessions();
    expect(session!.args).not.toContain('--allowedTools');
    expect(session!.args[session!.args.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}');
    expect(session!.args[session!.args.indexOf('--tools') + 1]).toBe('');
    expect(t.sockets()).toEqual([]);
    expect(one.got.text).toBe('Hello wörld.');
    await t.backend.run(turn('Once more.', { tools: [] }));
    expect(t.sessions()).toHaveLength(1);
  });

  test('a call the model makes up where it has none does not end the answer', async () => {
    const t = setup();
    const one = turn('Read it anyway. !read', { tools: [] });
    expect(await t.backend.run(one)).toBe('done');
    expect(one.got.text).toBe('Refused: No such tool');
    expect(one.got.calls).toEqual([]);
  });

  test('another list, or none, needs a new process that is told what was said; the same list keeps it', async () => {
    const t = setup();
    const say = (words: string, tools: readonly AiToolSpec[]) => t.backend.run(turn(words, { tools, earlier: SO_FAR }));
    await say('One', served);
    await say('Two', served.map((s) => ({ ...s })));
    expect(t.sessions()).toHaveLength(1);
    // the side bar's own notes leave the descriptions when the setting is changed to TeXforge's MCP server
    await say('Three', served.map((s) => (s.name === 'edit_buffer' ? { ...s, description: `${s.description} A note.` } : s)));
    await say('Four', []);
    await say('Five', served.slice(0, 2));
    expect(t.sessions()).toHaveLength(4);
    expect(t.messages()).toEqual([SO_FAR + 'One', 'Two', `${SO_FAR}Three`, `${SO_FAR}Four`, `${SO_FAR}Five`]);
    for (const s of t.sessions().slice(0, -1)) await ended(s.child);
  });

  test('a picture a tool draws goes on to the program as a picture', async () => {
    const t = setup();
    const content: AiToolAnswer['content'] = [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }, { type: 'text', text: '2쪽, 100 dpi' }];
    await t.backend.run(turn('Look at it. !read', { tool: async () => ({ ok: true, content }) }));
    expect(t.notes().find((n) => n.tool)!.answer).toEqual({ content });
  });
});

unix('what quitting waits for (service.ts)', () => {
  test('busy while a process runs; ended() waits for every one of them', async () => {
    const t = setup();
    expect(t.backend.busy()).toBe(false);
    await t.backend.state();
    await t.backend.ended(); // the asking for the models goes on behind the check
    expect(t.backend.busy()).toBe(false);
    await t.backend.run(turn('Hello'));
    expect(t.backend.busy()).toBe(true);
    t.backend.dispose();
    await t.backend.ended();
    expect(t.backend.busy()).toBe(false);
    for (const s of t.started) expect(gone(s.child)).toBe(true);
    await t.backend.ended(); // none left: at once
  });

  test('also one that ignores the signals, until it is killed', async () => {
    const t = setup({ FAKE_CLAUDE_IGNORE: 'SIGINT,SIGTERM' });
    const { child } = await begun(t);
    const since = Date.now();
    t.backend.dispose();
    await t.backend.ended();
    expect(child.signalCode).toBe('SIGKILL');
    expect(Date.now() - since).toBeGreaterThanOrEqual(4900);
  }, 15_000);
});
