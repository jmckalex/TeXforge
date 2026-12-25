#!/usr/bin/env node
// A stand-in for Claude Code in the tests of the AI side bar (ai-claude.test.ts, ai-live-mcp.test.ts,
// smoke/ai.e2e.ts). It answers --help, --version, `auth status`, `initialize` and -p as 2.1.308 does, reads --mcp-config and
// speaks MCP itself to the socket named there, so that the unit tests need no Electron, or (as the
// real program does) starts the server named there. It sends nothing anywhere.
//
// Environment variables choose how the program behaves:
//   FAKE_CLAUDE_LOG      a file that gets a JSON line for each start, message, signal and tool result
//   FAKE_CLAUDE_WITHOUT  an option that --help does not list (an older Claude Code)
//   FAKE_CLAUDE_HELP     a file whose text --help prints instead
//   FAKE_CLAUDE_BROKEN   what it writes to its error output before it ends with 127
//   FAKE_CLAUDE_AUTH     'out': signed out; JSON: what `auth status` says; 'fail': it fails with
//                        an error; 'silent': it says nothing
//   FAKE_CLAUDE_KEY_SOURCE  the key that the first line of an answer names (else 'none')
//   FAKE_CLAUDE_LIMIT    what its rate_limit_event lines say, as JSON (else status 'allowed')
//   FAKE_CLAUDE_MCP      'failed': says the server could not be started; 'never': does not connect;
//                        'spawn': starts the server of --mcp-config and talks to it on its streams
//   FAKE_CLAUDE_OPEN     'initialize': opens the tools' server as before protocol 2026-07-28
//                        (else with server/discover, as the real program does)
//   FAKE_CLAUDE_IGNORE   signals it ignores, such as 'SIGINT,SIGTERM'
//   FAKE_CLAUDE_SIGINT   'stays': it goes on after an answer that was interrupted; else it ends
//                        with 0, 0.4 s after the result line, as the real program does
//   FAKE_CLAUDE_HANG     'help' or 'auth': that command never answers
//   FAKE_CLAUDE_FLOOD    'help' or 'auth': that command writes without end
//   FAKE_CLAUDE_MODELS   what it answers to `initialize`: 'slow' or 'slow:<ms>' (late), 'never' (runs
//                        on), 'none' (ends without answering), 'error', 'empty', or a list as JSON
// and a word at the end of a message what that one answer does: !edit, !read, !insert, !slow,
// !crash, !signout, !fail, !late, !deaf (ends before it says anything), !whole (answers without
// deltas), !flood, !ponder, !scrawl (text, thinking, a tool's input without end), !noend (a line
// without end), !long (3.9 million characters, which is within the limit), !warn (a warning about
// the weekly limit), !limit (that limit is reached).
// Started with --relay instead, it stands in for TeXforge started with --connect (main/mcp-mode.ts).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import readline from 'node:readline';

const args = process.argv.slice(2);
const env = process.env;
const ignored = (env.FAKE_CLAUDE_IGNORE ?? '').split(',');

const note = (entry) => {
  if (env.FAKE_CLAUDE_LOG) fs.appendFileSync(env.FAKE_CLAUDE_LOG, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
};
const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const never = () => setInterval(() => undefined, 1000);
/** Ends once what was written has gone. */
const quit = (code) => process.stdout.write('', () => process.exit(code));

/** Writes `chunk` `times` times, far more than should be taken, and then nothing; never returns. */
function flood(chunk, times) {
  let left = times;
  const more = () => {
    while (left > 0) {
      left--;
      if (!process.stdout.write(chunk)) return void process.stdout.once('drain', more);
    }
  };
  more();
  return new Promise(() => never());
}

process.stdout.on('error', () => process.exit(0));
if (args[0] !== '--relay') note({ args, cwd: process.cwd(), marker: env.FAKE_CLAUDE_MARKER, memoryOff: [env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, env.CLAUDE_CODE_DISABLE_AUTO_MEMORY] });

/** As the relay: the lines of its standard streams pass to the socket named after --connect, and back. */
function relay() {
  const socket = net.connect(args[args.indexOf('--connect') + 1]);
  socket.on('error', () => process.exit(1));
  socket.on('close', () => process.exit(0));
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
}

// ---------------------------------------------------------------------------- --help

const OPTIONS = [
  ['--add-dir <directories...>', 'Additional directories to allow tool access to'],
  ['--allowedTools, --allowed-tools <tools...>', 'Comma or space-separated list of tool names to allow'],
  ['--disable-slash-commands', 'Disable all skills and commands'],
  ['--effort <level>', 'Effort level for the current session\n(low, medium, high, xhigh, max)'],
  ['--include-partial-messages', 'Include partial message chunks as they arrive'],
  ['--input-format <format>', 'Input format (only works with --print)'],
  ['--mcp-config <configs...>', 'Load MCP servers from JSON files or strings'],
  ['--model <model>', 'Model for the current session.'],
  ['--no-session-persistence', 'Disable session persistence'],
  ['--output-format <format>', 'Output format (only works with --print)'],
  ['--permission-prompts <target>', 'Who answers permission prompts with --print'],
  ['-p, --print', 'Print response and exit'],
  ['--restricted', 'Restricted mode: ignores user, project and local\nsettings files (add --strict-mcp-config to skip MCP\nservers too).'],
  ['--safe-mode', 'Start with all customizations disabled (see also\n--restricted and --verbose).'],
  ['--strict-mcp-config', 'Only use MCP servers from --mcp-config'],
  ['--system-prompt <prompt>', 'System prompt to use for the session'],
  ['--system-prompt-snapshot <on|off>', 'Record the system prompt once per conversation'],
  ['--tools <tools...>', 'Specify the list of available tools'],
  ['--verbose', 'Override verbose mode setting from config'],
  ['-v, --version', 'Output the version number'],
];

function help() {
  if (env.FAKE_CLAUDE_HELP) return fs.readFileSync(env.FAKE_CLAUDE_HELP, 'utf8');
  const lines = OPTIONS.filter(([spec]) => !spec.split(/[ ,]+/).includes(env.FAKE_CLAUDE_WITHOUT)).map(([spec, what]) => {
    const text = what.replaceAll('\n', `\n${' '.repeat(40)}`);
    return spec.length < 38 ? `  ${spec.padEnd(38)}${text}` : `  ${spec}\n      ${text}`;
  });
  return `Usage: claude [options] [command] [prompt]\n\nOptions:\n${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------- the tools' server

/** What every request of protocol 2026-07-28 names (there is no initialize in it). */
const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'claude-code', version: '2.1.308' },
  'io.modelcontextprotocol/clientCapabilities': { roots: {} },
};

/** An MCP client on a pair of streams: enough to open, list and call. */
function client(input, output, end) {
  const waiting = new Map();
  let id = 0;
  let meta = null;
  readline.createInterface({ input }).on('line', (line) => {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      note({ stray: line }); // nothing but MCP may come
      return;
    }
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  return {
    /** From now on every request names its protocol version. */
    modern: () => (meta = META),
    request: (method, params) =>
      new Promise((done) => {
        waiting.set(++id, done);
        output.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: meta ? { ...params, _meta: meta } : params })}\n`);
      }),
    notify: (method) => output.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`),
    end,
  };
}

/** The socket that --mcp-config names (its server's last argument), without starting that server. */
function connectTo(socketPath) {
  return new Promise((resolve, reject) => {
    const s = net.connect(socketPath);
    s.once('error', reject);
    s.once('connect', () => {
      s.off('error', reject);
      s.on('error', () => undefined);
      resolve(client(s, s, () => s.end()));
    });
  });
}

/**
 * The server of --mcp-config, started as Claude Code starts it and spoken to on its standard
 * streams. It gets only the variables the MCP SDK hands on, those of its entry, and two that keep
 * a test's app out of sight and its temporary files in the test's folder.
 */
function startServer({ command, args: options, env: own }) {
  const handed = ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER', 'TMPDIR', 'TEXFORGE_HEADLESS'];
  const given = Object.fromEntries(handed.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]));
  const child = spawn(command, options, { env: { ...given, ...own }, stdio: ['pipe', 'pipe', 'pipe'] });
  note({ relay: child.pid });
  child.stdin.on('error', () => undefined);
  child.stderr.on('data', (chunk) => note({ relayErrors: String(chunk) }));
  child.on('error', (e) => note({ relayFailed: e.message }));
  /** Settles when the server has ended, or could not be started. */
  const gone = new Promise((done) => child.once('close', (code) => done({ code })));
  return { ...client(child.stdout, child.stdin, () => child.stdin.end()), gone };
}

// ---------------------------------------------------------------------------- -p

const session_id = 'fake-session';
const stream = (event) => ({ type: 'stream_event', event, session_id, parent_tool_use_id: null });
const result = (is_error, text, subtype = 'success') => ({ type: 'result', subtype, is_error, result: text, session_id });

let mcp = null;
/** The tools the server has named. */
let offered = [];
/** The server of --mcp-config ended before it answered. */
let unstarted = false;
let interrupt = null;
let calls = 0;

/** What the answer being written says about the plan's limits. */
let limits = null;
const ALLOWED = { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 4102444800, overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false };
/** 82% of the week, to reset in four days. */
const warning = () => ({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.82, resetsAt: Math.floor(Date.now() / 1000) + 4 * 86_400, isUsingOverage: false });
const limit = () => ({ type: 'rate_limit_event', rate_limit_info: limits, uuid: 'fake', session_id });

/** The content block being streamed ('thinking', 'text' or a call's ID), or none. */
let block = null;

function begin(key, content_block) {
  if (block === key) return;
  endBlock();
  block = key;
  emit(stream({ type: 'content_block_start', index: 0, content_block }));
}

function endBlock() {
  if (!block) return;
  if (block === 'thinking') emit(stream({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'stand-in' } }));
  emit(stream({ type: 'content_block_stop', index: 0 }));
  block = null;
}

/** The end of a message of the model, after which the program says where the limits stand. */
function endMessage(stop_reason = 'end_turn') {
  endBlock();
  emit(stream({ type: 'message_delta', delta: { stop_reason }, usage: {} }));
  emit(stream({ type: 'message_stop' }));
  emit(limit());
}

/** One text delta, its line written in two pieces. */
async function say(text) {
  begin('text', { type: 'text', text: '' });
  const line = `${JSON.stringify(stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }))}\n`;
  process.stdout.write(line.slice(0, 25));
  await sleep(2);
  process.stdout.write(line.slice(25));
}

/** What the model gets of a result: its content, and whether it is an error. */
const plain = ({ content, isError }) => ({ content, ...(isError ? { isError } : {}) });

async function callTool(name, input) {
  const id = `toolu_${++calls}`;
  const full = `mcp__texforge__${name}`;
  begin(id, { type: 'tool_use', id, name: full, input: {} });
  emit(stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }));
  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: full, input }] }, session_id, parent_tool_use_id: null });
  endMessage('tool_use');
  const answer = mcp ? plain((await mcp.request('tools/call', { name, arguments: input })).result) : { isError: true, content: [{ type: 'text', text: 'No such tool' }] };
  note({ tool: name, answer });
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: answer.content }] }, session_id, parent_tool_use_id: null });
  emit(stream({ type: 'message_start', message: { role: 'assistant' } }));
  await say(`${answer.isError ? 'Refused' : 'Done'}: ${answer.content[0].text}`);
}

function signedOut() {
  const text = 'Not logged in · Please run /login';
  emit({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] }, session_id, parent_tool_use_id: null, error: 'authentication_failed', is_api_error_message: true });
  emit(result(true, text));
  quit(1);
}

/** The first line of an answer, as far as the real program's goes. */
const init = () => ({
  type: 'system',
  subtype: 'init',
  cwd: process.cwd(),
  session_id,
  tools: ['read_file', 'list_files', 'edit_file', 'insert_at_cursor', 'problems'].map((name) => `mcp__texforge__${name}`),
  mcp_servers: [{ name: 'texforge', status: unstarted || env.FAKE_CLAUDE_MCP === 'failed' ? 'failed' : 'connected' }],
  model: 'claude-stand-in',
  permissionMode: 'default',
  apiKeySource: env.FAKE_CLAUDE_KEY_SOURCE ?? 'none',
  claude_code_version: '2.1.308',
  output_style: 'default',
  agents: [],
  skills: [],
  slash_commands: [],
  plugins: [],
  capabilities: [],
});

async function answer(text) {
  const does = /!(\w+)\s*$/.exec(text)?.[1];
  if (does === 'deaf' && !fs.readFileSync(env.FAKE_CLAUDE_LOG, 'utf8').includes('"deaf":true')) {
    note({ deaf: true }); // only the first time
    process.exit(1);
  }
  limits = does === 'warn' ? warning() : env.FAKE_CLAUDE_LIMIT ? JSON.parse(env.FAKE_CLAUDE_LIMIT) : ALLOWED;
  emit(init());
  emit({ type: 'system', subtype: 'status', status: 'requesting', session_id });
  if (env.FAKE_CLAUDE_AUTH === 'out' || does === 'signout') return signedOut();
  emit(stream({ type: 'message_start', message: { role: 'assistant' } }));
  begin('thinking', { type: 'thinking', thinking: '', signature: '' });
  emit({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, session_id });
  emit(stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me see.' } }));
  switch (does) {
    case 'slow': {
      await say('Working on it');
      const busy = never();
      await new Promise((done) => (interrupt = done));
      clearInterval(busy);
      interrupt = null;
      endBlock();
      emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, session_id, parent_tool_use_id: null });
      emit(limit());
      emit(result(true, undefined, 'error_during_execution'));
      if (env.FAKE_CLAUDE_SIGINT === 'stays') return;
      // as the real program: it ends soon after, and answers nothing more; what still reaches it is noted
      process.stdin.on('data', (chunk) => note({ unread: String(chunk) }));
      await sleep(400);
      return new Promise(() => quit(0));
    }
    case 'crash':
      await say('Half an ans');
      process.stderr.write(`START${'x'.repeat(8000)}\nfatal: the stand-in gave up\n`, () => quit(3));
      return new Promise(() => never());
    case 'whole': {
      // Claude Code's fallback after a broken stream: no deltas, the whole message and the result
      const whole = 'All at once.';
      emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: whole }] }, session_id, parent_tool_use_id: null });
      emit(limit());
      emit(result(false, whole));
      return;
    }
    case 'fail':
      emit(limit());
      emit(result(true, 'API Error: 529 Overloaded'));
      return;
    case 'limit': {
      const reached = "You've hit your weekly limit · resets Mon 12:00am";
      emit({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: reached }] }, session_id, parent_tool_use_id: null, error: 'rate_limit', is_api_error_message: true });
      limits = { status: 'rejected', rateLimitType: 'seven_day', isUsingOverage: false };
      emit(limit());
      emit(result(true, reached));
      return;
    }
    case 'flood':
    case 'ponder':
    case 'scrawl': {
      const much = 'x'.repeat(100_000);
      const piece = { flood: { type: 'text_delta', text: much }, ponder: { type: 'thinking_delta', thinking: much }, scrawl: { type: 'input_json_delta', partial_json: much } }[does];
      return flood(`${JSON.stringify(stream({ type: 'content_block_delta', index: 1, delta: piece }))}\n`, 100);
    }
    case 'noend':
      process.stdout.write('{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"');
      return flood('x'.repeat(100_000), 400);
    case 'long':
      for (let i = 0; i < 39; i++) emit(stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'x'.repeat(100_000) } }));
      break;
    case 'edit':
      await say('Editing. ');
      // TeXforge's server's edit, or that of the five tools the unit tests give
      if (offered.includes('edit_buffer')) await callTool('edit_buffer', { file: 'main.tex', version: 0, edits: [{ old: 'teh', new: 'the' }] });
      else await callTool('edit_file', { path: 'main.tex', old_text: 'teh', new_text: 'the' });
      break;
    case 'read':
      await callTool('read_file', { path: 'main.tex' });
      break;
    case 'insert':
      await callTool('insert_at_cursor', { text: 'STANDIN ' });
      break;
    default:
      await say('Hello ');
      await say('wörld.');
  }
  endMessage();
  emit(result(false, 'done'));
  // a call that comes after its answer
  if (does === 'late') setTimeout(async () => note({ late: plain((await mcp.request('tools/call', { name: 'list_files', arguments: {} })).result) }), 30);
}

/**
 * Opens as 2.1.308 does: with server/discover, and only if no result has come after 3 s with
 * initialize, as the older revisions do (FAKE_CLAUDE_OPEN='initialize': at once). Gives the
 * answer, or how the server ended before it answered.
 */
async function open() {
  const gone = mcp.gone ? [mcp.gone] : [];
  if (env.FAKE_CLAUDE_OPEN !== 'initialize') {
    note({ opened: 'server/discover' });
    const found = await Promise.race([mcp.request('server/discover', { _meta: META }), ...gone, new Promise((done) => setTimeout(done, 3000, {}).unref())]);
    if (found.result) mcp.modern();
    if (found.result || 'code' in found) return found;
  }
  note({ opened: 'initialize' });
  const hello = await Promise.race([mcp.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.308' } }), ...gone]);
  if (hello.result) mcp.notify('notifications/initialized');
  return hello;
}

async function print() {
  process.on('SIGINT', () => {
    note({ signal: 'SIGINT' });
    if (!ignored.includes('SIGINT')) interrupt?.();
  });
  process.on('SIGTERM', () => {
    note({ signal: 'SIGTERM' });
    if (!ignored.includes('SIGTERM')) process.exit(143);
  });
  const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.texforge;
  if (config) note({ server: config });
  if (config && env.FAKE_CLAUDE_MCP !== 'failed' && env.FAKE_CLAUDE_MCP !== 'never') {
    mcp = env.FAKE_CLAUDE_MCP === 'spawn' ? startServer(config) : await connectTo(config.args.at(-1));
    const answered = await open();
    if (answered.result) {
      offered = (await mcp.request('tools/list', {})).result.tools.map((t) => t.name);
      note({ tools: offered });
    } else {
      // a server that ended before it answered: the first line of an answer says it failed
      note({ serverGone: answered });
      mcp = null;
      unstarted = true;
    }
  }
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (message.type === 'control_request') {
      await control(message);
      continue;
    }
    note({ message });
    await answer(message.message.content[0].text);
  }
  mcp?.end();
}

// ---------------------------------------------------------------------------- initialize

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Models as 2.1.310 lists them, without what nothing reads; descriptions and account made up. */
const MODELS = [
  ['default', 'claude-opus-5-5', 'Default (recommended)'],
  ['opus', 'claude-opus-5-5', 'Opus 5.5'],
  ['claude-fable-5-2', 'claude-fable-5-2', 'Fable 5.2'],
  ['sonnet', 'claude-sonnet-5-5', 'Sonnet 5.5'],
  ['haiku', 'claude-haiku-5-5', 'Haiku 5.5'],
  ['fable', 'claude-fable-5-1', 'Fable 5.1'],
  ['claude-opus-4-8', 'claude-opus-4-8', 'Opus 4.8'],
  ['claude-opus-4-6', 'claude-opus-4-6', 'Opus 4.6', LEVELS.filter((level) => level !== 'xhigh')],
].map(([value, resolvedModel, displayName, levels = LEVELS]) => ({ value, resolvedModel, displayName, description: `account-marker in the words on ${value}`, supportsEffort: true, supportedEffortLevels: levels }));
/** Stands for what the real answer says of the user's account, which nothing may take. */
const ACCOUNT = { email: 'account-marker-email', organization: 'account-marker-organization', subscriptionType: 'account-marker-plan' };

async function control({ request_id, request }) {
  note({ control: { type: 'control_request', request_id, request } });
  const how = env.FAKE_CLAUDE_MODELS ?? '';
  const respond = (response) => emit({ type: 'control_response', response: { request_id, ...response } });
  if (request?.subtype !== 'initialize') return respond({ subtype: 'error', error: 'Unsupported control request' });
  if (how === 'never') return void never(); // runs until it is ended
  if (how === 'none') return; // as a program that does not know the request: it ends with its input
  if (how.startsWith('slow')) await sleep(Number(how.split(':')[1] ?? 1500));
  if (how === 'error') return respond({ subtype: 'error', error: 'account-marker: no models today' });
  const models = how === 'empty' ? [] : how.startsWith('[') ? JSON.parse(how) : MODELS;
  emit({ type: 'system', subtype: 'status', account: ACCOUNT });
  respond({ subtype: 'success', response: { commands: [], models, account: ACCOUNT, claude_code_version: '2.1.308' } });
}

// ----------------------------------------------------------------------------

if (env.FAKE_CLAUDE_BROKEN) {
  // an install that does not start at all, such as a script whose interpreter is not there
  process.stderr.write(`${env.FAKE_CLAUDE_BROKEN}\n`);
  process.exitCode = 127;
} else if (args[0] === '--relay') {
  relay();
} else if (args[0] === '--version') {
  process.stdout.write('2.1.308 (stand-in)\n');
} else if (args.includes('--help')) {
  if (env.FAKE_CLAUDE_HANG === 'help') never();
  else if (env.FAKE_CLAUDE_FLOOD === 'help') void flood('  --more  Help without end\n'.repeat(1000), 150);
  else process.stdout.write(help());
} else if (args[0] === 'auth' && args[1] === 'status') {
  const out = env.FAKE_CLAUDE_AUTH === 'out';
  if (env.FAKE_CLAUDE_HANG === 'auth') never();
  else if (env.FAKE_CLAUDE_FLOOD === 'auth') void flood('{"loggedIn": true}\n'.repeat(1000), 200);
  else if (env.FAKE_CLAUDE_AUTH === 'fail') {
    process.stderr.write('error: the settings file cannot be read\n');
    process.exitCode = 2;
  } else if (env.FAKE_CLAUDE_AUTH !== 'silent') {
    const usual = { loggedIn: !out, authMethod: out ? 'none' : 'claude.ai', apiProvider: 'firstParty', ...(out ? {} : { subscriptionType: 'max' }) };
    process.stdout.write(`${/^[[{]/.test(env.FAKE_CLAUDE_AUTH ?? '') ? env.FAKE_CLAUDE_AUTH : JSON.stringify(usual, null, 2)}\n`);
    process.exitCode = out ? 1 : 0;
  }
} else {
  await print();
}
