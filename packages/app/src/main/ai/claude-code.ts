/**
 * The Claude Code backend of the AI side bar (docs/27-ai-side-bar.md). It runs the installed,
 * unmodified `claude` program: one process for each conversation, started at its first message in
 * an empty folder of TeXforge's own, so that no project file can configure it, and without the
 * user's own instruction files. One JSON line goes in for each message and the answer comes out
 * as lines (claude-stream.ts); a new process is first given the conversation so far, which main
 * keeps. The tools of the answer (TeXforge's MCP server's, side-bar-tools.ts), on a private socket
 * (live-mcp.ts, which also says what the program starts to reach it), are the only tools it has;
 * with none, it starts without a server. Another list of tools needs another process.
 * Signing in happens in Terminal, through Claude Code's own sign-in: nothing here reads, stores or
 * passes on a Claude token. Only the user's Claude plan pays: no start gets a key or another
 * provider from TeXforge's environment (startEnv), and a sign-in that is billed as API use is
 * refused (signIn, and the first line of an answer).
 */
import { spawn as nodeSpawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LineReader } from '../../mcp/jsonrpc.ts';
import type { AiLimit, AiState } from '../../shared/ai-api.ts';
import type { AiToolAnswer, AiToolSpec } from '../../shared/ai-tool-set.ts';
import { isWithin } from '../paths.ts';
import { AiError, MAX_ANSWER_CHARS, tooLong, type AiBackend, type AiTurn } from './backend.ts';
import { keepModels, knownRows, readModelList, type ClaudeModel } from './claude-models.ts';
import { callsServer, deltaLength, paidByKey, readClaudeLine, resultText, serverFailed } from './claude-stream.ts';
import { openLiveMcp, type LiveMcp, type McpLink } from './live-mcp.ts';
import { SYSTEM_PROMPT } from './prompt.ts';

/**
 * What makes the program list its models, without a message to a model (state): the options, all
 * of which keep it closed and are ones a conversation uses too (claudeArgs), and the one line.
 */
const MODEL_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--restricted', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', '', '--disable-slash-commands', '--no-session-persistence'];
const INITIALIZE = '{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}\n';
/** The longest it may take to list them; it takes 0.8 s. */
const MODELS_MS = 5000;

/**
 * Added to the environment of a conversation's process. The user's CLAUDE.md files and Claude
 * Code's auto memory are written for other work, and both kinds of model are to get the same
 * prompt. An AGENTS.md is read from the folder the program runs in and those above it, so those
 * are kept out by where workDir lies. And an @path in a message, which may be the document's own
 * text, is not to attach a file: CLAUDE_CODE_DISABLE_FILE_MENTIONS needs Claude Code 2.1.299,
 * and an older one still attaches nothing from outside workDir, because it runs with --restricted.
 */
const WITHOUT_INSTRUCTIONS = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1' };

/**
 * Added too, for the tools. A call can take long (an edit that waits for the user's review), so it
 * is not to be moved to the background. And a page's picture is large: pictures count against
 * MAX_MCP_OUTPUT_TOKENS, while a tool's words have a limit of their own (live-mcp.ts).
 */
const FOR_THE_TOOLS = { MAX_MCP_OUTPUT_TOKENS: '200000', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' };
/** The longest a call may take, as the server's entry says: the server waits up to 10 minutes for a review. */
const TOOL_CALL_MS = 30 * 60_000;

/** The longest each check of the program may take. */
const CHECK_MS = 10_000;
/** The most a check may write (bytes). */
const MAX_CHECK_BYTES = 1 << 20;
/**
 * The longest line of a conversation's output that is read (bytes): one line can carry a whole
 * answer, and MAX_ANSWER_CHARS characters take at most three times as many bytes.
 */
const LONGEST_LINE_BYTES = 16 << 20;
/** A conversation's process ends after this long without a message. */
const IDLE_MS = 10 * 60_000;
/** After SIGINT without a result line, SIGTERM; after SIGTERM, SIGKILL. */
const INTERRUPT_MS = 2000;
const KILL_MS = 5000;
/** What is kept of the program's error output, for the message if it ends unexpectedly (bytes). */
const ERROR_BYTES = 4096;

const NOT_ANSWERING: AiToolAnswer = { ok: false, content: [{ type: 'text', text: 'No answer is running, so nothing was done.' }] };

const stopped = (): AiError => new AiError('Stopped.');
const signedOut = (): AiError => new AiError('Claude Code is signed out.', 'claude auth login');
const noPlan = (): AiError =>
  new AiError(
    'Claude Code is not signed in with a Claude plan. Any other sign-in is billed as API use, which the side bar refuses. Sign in with your plan. If this message stays, remove the API key, key helper or profile that is set up for Claude Code.',
    'claude auth login',
  );
const usageCredits = (): AiError =>
  new AiError("Your plan's limit is used up, and Claude Code went on with usage credits, which are billed separately. The answer was stopped. To rule this out, turn usage credits off in your Claude account.");
const asAiError = (e: unknown): AiError => (e instanceof AiError ? e : new AiError(`Claude Code could not be run: ${(e as Error).message}`));

/** The process ended before it said anything about a message. */
class Unheard extends AiError {}

export function claudeArgs(o: { mcpConfig: string; systemPrompt: string; model: string; effort: string; tools: readonly string[] }): string[] {
  return [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--restricted', '--strict-mcp-config', '--mcp-config', o.mcpConfig,
    '--tools', '', ...(o.tools.length > 0 ? ['--allowedTools', o.tools.map((name) => `mcp__texforge__${name}`).join(',')] : []),
    '--permission-prompts', 'none', '--disable-slash-commands', '--no-session-persistence',
    '--system-prompt', o.systemPrompt,
    ...(o.model ? ['--model', o.model] : []),
    ...(o.effort ? ['--effort', o.effort] : []),
  ];
}

// ---------------------------------------------------------------------------- the program

/** Keeps the end of the program's error output. */
const tail = (kept: Buffer, more: Buffer): Buffer => Buffer.concat([kept, more]).subarray(-ERROR_BYTES);

/** That end, to go under a message; nothing if it said nothing. */
function said(errors: Buffer): string {
  const text = errors.toString('utf8').replace(/^\uFFFD+/, '').trim(); // the cut can halve a character
  return text ? `\n${text}` : '';
}

function isProgram(file: string): boolean {
  if (!path.isAbsolute(file)) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** A folder's path with its links followed, or as it is written if there is no such folder. */
function real(folder: string): string {
  try {
    return fs.realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
}

/**
 * The folders of PATH in which programs are looked for, and which every start of Claude Code gets:
 * the absolute ones that lie in no open project, whose files may be anyone's.
 */
function searched(env: NodeJS.ProcessEnv, projects: readonly string[]): string[] {
  const roots = projects.map(real);
  return (env.PATH ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d) && !roots.some((root) => isWithin(root, real(d))));
}

/** The path of Settings, else `claude` in one of `folders` (see `searched`) or a usual place; only absolute paths count. */
function findClaude(set: string, env: NodeJS.ProcessEnv, folders: readonly string[]): string | null {
  if (set) return isProgram(set) ? set : null;
  const places = [...folders, path.join(env.HOME || os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return places.map((d) => path.join(d, 'claude')).find(isProgram) ?? null;
}

/**
 * Variables that no start of the program gets: Claude Code takes a key or a token of Anthropic's,
 * or another provider, before the user's plan, and with -p without asking, so that a key set for
 * some other tool would be billed without a word (docs/27 §5). On Windows the case of a name does
 * not count.
 */
const BILLED = /^(ANTHROPIC_|CLAUDE_CODE_USE_)/i;

/**
 * The environment the program is started with: TeXforge's own, without the variables of BILLED.
 * PATH begins with the folder the program was found in: installed with npm it starts with
 * `#!/usr/bin/env node`, and opened from the Finder, TeXforge has only the system's folders in PATH,
 * which hold no node. The folders of `searched` follow.
 */
function startEnv(env: NodeJS.ProcessEnv, program: string, folders: readonly string[]): NodeJS.ProcessEnv {
  const own = path.dirname(program);
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !BILLED.test(name)));
  return { ...kept, PATH: [own, ...folders.filter((d) => d !== own)].join(path.delimiter) };
}

/** The options `--help` lists: the names at the start of its lines, not those a description mentions. */
function listedOptions(help: string): Set<string> {
  return new Set(help.split('\n').flatMap((line) => /^ {0,8}(-.*?)(?: {2}|$)/.exec(line)?.[1]?.match(/(?<![\w-])--?[A-Za-z][\w-]*/g) ?? []));
}

/**
 * How `auth status` says the program is signed in. A Claude plan is all that is accepted, and only
 * where it is known to be one: 'claude.ai', or 'oauth_token' with the token of `claude setup-token`
 * in the environment the program is started with; no key and no other provider beside it. Every
 * other sign-in is 'other' (a Console profile is 'oauth_token' too); null if the answer does not
 * say whether the program is signed in.
 */
function signIn(status: string, env: NodeJS.ProcessEnv): 'out' | 'plan' | 'other' | null {
  let s: { loggedIn?: unknown; authMethod?: unknown; apiKeySource?: unknown; apiProvider?: unknown } | null;
  try {
    s = JSON.parse(status);
  } catch {
    return null;
  }
  if (s?.loggedIn === false) return 'out';
  if (s?.loggedIn !== true) return null;
  const way = s.authMethod === 'claude.ai' || (s.authMethod === 'oauth_token' && !!env.CLAUDE_CODE_OAUTH_TOKEN);
  const unsaid = (v: unknown, plan: string): boolean => v === undefined || v === null || v === plan;
  return way && unsaid(s.apiKeySource, 'none') && unsaid(s.apiProvider, 'firstParty') ? 'plan' : 'other';
}

// ---------------------------------------------------------------------------- a process

/** What a process tells whoever waits for it. */
interface Listener {
  line(line: string): void;
  /** A line is longer than LONGEST_LINE_BYTES. */
  oversize(): void;
  tool(name: string, args: Record<string, unknown>): Promise<AiToolAnswer>;
  /** The process has ended: why, in words. */
  closed(why: string): void;
}

/** What a process is started with: its model and effort, and its tools (as JSON). */
interface Asked {
  model: string;
  effort: string;
  tools: string;
}

/** One `claude` process of a conversation, with the socket of its tools, if it has any. */
class Session {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #live: LiveMcp | null;
  readonly #asked: Asked;
  /** The program it was started from, as findClaude gave it. */
  readonly #program: string;
  /** The answer being written, or the stop being waited for. */
  listener: Listener | null = null;
  /** Settles when an interrupted answer is over. */
  stopping: Promise<void> | undefined;
  /** Whether it was told a style, which it would keep to. */
  styled = false;
  /** It was told to stop or to end: no further message goes to it. */
  #spent = false;
  #errors: Buffer = Buffer.alloc(0);
  #failure = '';

  constructor(child: ChildProcessWithoutNullStreams, live: LiveMcp | null, asked: Asked, program: string) {
    this.#child = child;
    this.#live = live;
    this.#asked = asked;
    this.#program = program;
    const reader = new LineReader(
      (line) => this.listener?.line(line),
      () => this.listener?.oversize(),
      LONGEST_LINE_BYTES,
    );
    child.stdout.on('data', (chunk: Buffer) => reader.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => (this.#errors = tail(this.#errors, chunk)));
    child.stdin.on('error', () => undefined); // it has gone: 'close' says why
    child.on('error', (e) => {
      if (child.pid === undefined) this.#failure = e.message;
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
      reader.end();
      this.#live?.close();
      const listener = this.listener;
      this.listener = null;
      listener?.closed(this.#why(code, signal));
    });
  }

  /** Whether it was started with tools. */
  get hasTools(): boolean {
    return this.#live !== null;
  }

  /** Whether the tools' server it was given is connected. */
  get connected(): boolean {
    return this.#live?.connected ?? false;
  }

  get #running(): boolean {
    return !this.#failure && this.#child.exitCode === null && this.#child.signalCode === null;
  }

  /** Whether the next message can go to this process: the same model, effort and tools, and the same program. */
  takes(asked: Asked, program: string): boolean {
    const same = this.#asked.model === asked.model && this.#asked.effort === asked.effort && this.#asked.tools === asked.tools;
    return !this.#spent && this.#running && same && this.#program === program && (!this.hasTools || this.connected);
  }

  write(text: string): void {
    this.#child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null })}\n`);
  }

  /**
   * Stops the answer: SIGINT; without a result line SIGTERM after 2 seconds, and SIGKILL 5 seconds
   * later. Claude Code ends soon after an interrupted answer, so no further message goes to it.
   * `limit` is told what it still says about the plan's limits.
   */
  interrupt(limit: (limit: AiLimit | null) => void): void {
    this.#spent = true;
    this.stopping = new Promise<void>((done) => {
      const over = (): void => {
        clearTimeout(timer);
        this.#child.off('close', over);
        this.listener = null;
        done();
      };
      const timer = setTimeout(() => {
        this.#terminate();
        over();
      }, INTERRUPT_MS);
      this.listener = {
        line: (line) => {
          const read = readClaudeLine(line);
          if (read.kind === 'limit') {
            limit(read.limit);
            if (read.credits) this.#terminate();
          } else if (read.kind === 'end' || read.kind === 'failed') over();
        },
        oversize: () => undefined,
        tool: async () => NOT_ANSWERING,
        closed: () => undefined,
      };
      this.#child.once('close', over);
      this.#child.kill('SIGINT');
    });
  }

  /** Ends the process and removes its socket. */
  end(): void {
    this.listener = null;
    this.#live?.close();
    this.#child.stdin.end();
    this.#terminate();
  }

  #terminate(): void {
    this.#spent = true;
    if (!this.#running) return;
    this.#child.kill('SIGTERM');
    const kill = setTimeout(() => this.#child.kill('SIGKILL'), KILL_MS);
    this.#child.once('close', () => clearTimeout(kill));
  }

  #why(code: number | null, signal: NodeJS.Signals | null): string {
    if (this.#failure) return `Claude Code could not be started: ${this.#failure}`;
    return `Claude Code ended unexpectedly (${signal ? `signal ${signal}` : `exit code ${code}`}).${said(this.#errors)}`;
  }
}

/** Writes one message to a process and waits for the end of its answer. */
function send(session: Session, text: string, turn: AiTurn, stop: AbortSignal): Promise<'done'> {
  return new Promise((resolve, reject) => {
    let heard = false;
    let spoke = false;
    /** The characters of the answer so far: its text, its thinking and the arguments of its tools. */
    let size = 0;
    const count = (characters: number): void => {
      size += characters;
      if (size > MAX_ANSWER_CHARS) throw tooLong();
    };
    const pass = (words: string): void => {
      spoke = true;
      turn.onText(words);
    };
    const settle = (): void => {
      session.listener = null;
      stop.removeEventListener('abort', abort);
    };
    const fail = (error: AiError, end: boolean): void => {
      settle();
      if (end) session.end();
      reject(error);
    };
    const abort = (): void => {
      settle();
      session.interrupt((limit) => turn.onLimit?.(limit));
      reject(stopped());
    };
    session.listener = {
      line(line) {
        heard = true;
        try {
          count(deltaLength(line));
          const read = readClaudeLine(line);
          if (read.kind === 'text') pass(read.text);
          else if (read.kind === 'thinking') turn.onThinking();
          else if (read.kind === 'end') {
            const whole = spoke ? '' : resultText(line); // nothing was streamed
            count(whole.length);
            if (whole) pass(whole);
            settle();
            resolve('done');
          } else if (read.kind === 'failed') fail(read.signedOut ? signedOut() : new AiError(read.message), read.signedOut);
          else if (read.kind === 'limit') {
            turn.onLimit?.(read.limit);
            // usage credits are billed: the process goes at once (docs/27 §5)
            if (read.credits) fail(usageCredits(), true);
          }
          // the first line names a key that would pay, though auth status named a plan
          else if (paidByKey(line)) fail(noPlan(), true);
          // the first line says whether the tools' server could be started, and a call of a tool needs
          // it (a process without tools has none, and a call that the model makes up goes nowhere)
          else if (serverFailed(line, 'texforge') || (session.hasTools && callsServer(line, 'texforge') && !session.connected)) fail(new AiError("Claude Code could not start TeXforge's tools."), true);
        } catch (e) {
          fail(asAiError(e), true);
        }
      },
      oversize: () => fail(tooLong(), true),
      async tool(name, args) {
        heard = true;
        return turn.tool(name, args);
      },
      closed: (why) => fail(heard ? new AiError(why) : new Unheard(why), false),
    };
    stop.addEventListener('abort', abort, { once: true });
    session.styled ||= turn.style !== null;
    session.write(text);
  });
}

// ---------------------------------------------------------------------------- the backend

/** The Claude Code backend: the quiet look for its models' names, and what quitting waits for (service.ts). */
export interface ClaudeBackend extends AiBackend {
  /** Has the names say the versions of the program's models, once for each program; says nothing. */
  look(): Promise<void>;
  /** Whether any process it started is still running. */
  busy(): boolean;
  /** Resolves when every process running now has ended. */
  ended(): Promise<void>;
}

interface Conversation {
  session: Session | null;
  /** Stops the answer that is running: the user's Stop, forget() or dispose(). */
  running: AbortController | null;
  idle?: NodeJS.Timeout;
}

export function createClaudeBackend(o: {
  /** What the program starts so that its lines reach the socket of its tools (live-mcp.ts, linkToWindow). */
  link: (socket: string) => McpLink;
  /**
   * An empty folder of TeXforge's own, in which the program runs. Main passes one in the user's
   * temporary folder, so that none of the user's instruction files lies above it.
   */
  workDir: string;
  version: string;
  config: () => { path: string; model: string; effort: string };
  /** The folders of the open projects, from which nothing is taken through PATH: not `claude`, nor what it starts with. */
  projects: () => readonly string[];
  env?: NodeJS.ProcessEnv;
  spawn?: typeof import('node:child_process').spawn;
  /** The program has listed its models, and their names are other than before (claude-models.ts). */
  modelsChanged?: () => void;
}): ClaudeBackend {
  const env = o.env ?? process.env;
  const start = o.spawn ?? nodeSpawn;
  const conversations = new Map<string, Conversation>();
  /** The checks now running, and the programs (path, size and change time) whose --help listed every option. */
  const checks = new Set<ChildProcess>();
  const passed = new Set<string>();
  /** What each program has listed, by the same: asked once while the app runs. */
  const listed = new Map<string, Promise<ClaudeModel[] | null>>();
  /** The programs looked at without a check being asked for, also those that said nothing (look). */
  const looked = new Set<string>();
  /** The program whose models are named. */
  let named = '';
  /** Every process started and not yet ended. */
  const processes = new Set<ChildProcess>();
  let disposed = false;

  function tracked<T extends ChildProcess>(child: T): T {
    processes.add(child);
    child.once('close', () => processes.delete(child));
    return child;
  }

  /** Runs the program once, for what it writes. */
  function ask(program: string, args: string[], childEnv: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; errors: Buffer }> {
    return new Promise((resolve, reject) => {
      if (disposed) return reject(stopped());
      const child = tracked(start(program, args, { cwd: o.workDir, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] }));
      checks.add(child);
      const out: Buffer[] = [];
      let errors: Buffer = Buffer.alloc(0);
      let written = 0;
      /** Ends a check that does not behave; nothing more of its output is read. */
      const end = (why: string): void => {
        clearTimeout(timer);
        child.kill('SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
        reject(new AiError(why));
      };
      const timer = setTimeout(() => end('Claude Code did not answer within ten seconds.'), CHECK_MS);
      const fits = (chunk: Buffer): boolean => {
        written += chunk.length;
        if (written <= MAX_CHECK_BYTES) return true;
        end(`Claude Code could not be run: claude ${args.join(' ')} wrote more than 1 MB.`);
        return false;
      };
      child.stdout.on('data', (chunk: Buffer) => void (fits(chunk) && out.push(chunk)));
      child.stderr.on('data', (chunk: Buffer) => void (fits(chunk) && (errors = tail(errors, chunk))));
      child.on('error', (e) => reject(new AiError(`Claude Code could not be run: ${e.message}`)));
      child.on('close', (code) => {
        clearTimeout(timer);
        checks.delete(child);
        resolve({ code, out: Buffer.concat(out).toString('utf8'), errors });
      });
    });
  }

  /**
   * The program as it is now, found without starting anything, and the environment to start it
   * with. `stamp`: what tells one program from another.
   */
  function locate(): { program: string; childEnv: NodeJS.ProcessEnv; stamp: string } {
    const folders = searched(env, o.projects());
    const program = findClaude(o.config().path.trim(), env, folders);
    if (!program) throw new AiError('Claude Code was not found. Install it, or give its path in Settings.');
    const childEnv = startEnv(env, program, folders);
    const { size, mtimeMs } = fs.statSync(program);
    return { program, childEnv, stamp: `${program}\0${size}\0${mtimeMs}` };
  }

  /**
   * The program, found and able to take the options of claudeArgs(), and the environment to start
   * it with; the folder it runs in is made.
   */
  async function prepare(): Promise<{ program: string; childEnv: NodeJS.ProcessEnv; stamp: string }> {
    const found = locate();
    const { program, childEnv, stamp } = found;
    fs.mkdirSync(o.workDir, { recursive: true });
    if (!passed.has(stamp)) {
      const help = await ask(program, ['--help'], childEnv);
      if (help.code !== 0) throw new AiError(`Claude Code could not be run: claude --help ended with exit code ${help.code}.${said(help.errors)}`);
      const listed = listedOptions(help.out);
      const needed = claudeArgs({ mcpConfig: '', systemPrompt: '', model: 'any', effort: 'any', tools: ['any'] }).filter((a) => a.startsWith('-'));
      if (!needed.every((a) => listed.has(a))) throw new AiError('This Claude Code is too old.', 'claude update');
      passed.add(stamp);
    }
    return found;
  }

  /** Throws unless the program is signed in with a Claude plan; nothing is sent before that. */
  async function checkSignIn(program: string, childEnv: NodeJS.ProcessEnv): Promise<void> {
    const { code, out, errors } = await ask(program, ['auth', 'status'], childEnv);
    const how = signIn(out, childEnv);
    if (how === 'out') throw signedOut();
    if (how === 'other') throw noPlan();
    if (how === null) throw new AiError(`Claude Code could not be run: claude auth status ended with exit code ${code}.${said(errors)}`);
  }

  /**
   * The models the program lists, asked for with one line that sends nothing to a model; null if
   * it lists none within MODELS_MS. Its answer also names the account: only the models are read
   * from it (claude-models.ts), nothing of it is logged, and its error output is not read at all.
   */
  function askModels(program: string, childEnv: NodeJS.ProcessEnv): Promise<ClaudeModel[] | null> {
    return new Promise((resolve) => {
      if (disposed) return resolve(null);
      const child = tracked(start(program, [...MODEL_ARGS], { cwd: o.workDir, env: childEnv, stdio: ['pipe', 'pipe', 'ignore'] }));
      checks.add(child);
      /** Ends a program that does not answer, or says too much; nothing more of it is read. */
      const end = (): void => {
        child.kill('SIGKILL');
        child.stdout!.destroy();
        resolve(null);
      };
      const timer = setTimeout(end, MODELS_MS);
      const lines = new LineReader(
        (line) => {
          const models = readModelList(line);
          if (models !== undefined) resolve(models);
        },
        end,
        MAX_CHECK_BYTES,
      );
      let read = 0;
      child.stdout!.on('data', (chunk: Buffer) => void ((read += chunk.length) > MAX_CHECK_BYTES ? end() : lines.push(chunk)));
      child.on('error', () => resolve(null));
      child.on('close', () => {
        clearTimeout(timer);
        checks.delete(child);
        resolve(null); // an answer that came has been given already
      });
      child.stdin!.on('error', () => undefined); // it may have ended
      child.stdin!.end(INITIALIZE);
    });
  }

  /**
   * Has the names say the versions of this program's models. It is asked once while the app runs;
   * one that did not give its list is asked again at the next check. Settles when that is known.
   */
  async function learnModels({ program, childEnv, stamp }: { program: string; childEnv: NodeJS.ProcessEnv; stamp: string }): Promise<void> {
    named = stamp;
    let models = listed.get(stamp);
    if (!models) listed.set(stamp, (models = askModels(program, childEnv).catch(() => null)));
    const list = await models;
    if (!list && listed.get(stamp) === models) listed.delete(stamp);
    if (named === stamp && keepModels(list)) o.modelsChanged?.();
  }

  /**
   * The side bar or the Settings part shows Claude Code: the program is checked and asked for its
   * models as the menu's check does it, once for each program while the app runs, and quietly. A
   * program that is missing, too old, signed out or slow leaves the names as they are. Why it is not
   * ready, the menu and Check say, and they ask again for a list that did not come.
   */
  async function look(): Promise<void> {
    try {
      const found = locate();
      // asked already, by a check or an earlier look: its names again, and nothing is started
      if (listed.has(found.stamp)) return await learnModels(found);
      if (looked.has(found.stamp)) return;
      looked.add(found.stamp);
      const ready = await prepare();
      await checkSignIn(ready.program, ready.childEnv);
      await learnModels(ready);
    } catch {
      // nothing is said
    }
  }

  async function state(): Promise<AiState> {
    try {
      const ready = await prepare();
      await checkSignIn(ready.program, ready.childEnv);
      // waited for, 0.7 s at the first check: the rows come once, with all versions, and do not
      // move under the pointer
      await learnModels(ready);
      return { backend: 'claude-code', ready: true, models: knownRows(o.config().model), where: 'Anthropic, through Claude Code' };
    } catch (e) {
      const { message, command } = asAiError(e);
      return { backend: 'claude-code', ready: false, message, ...(command ? { command } : {}) };
    }
  }

  /** A new process with the socket of its tools; if `stop` comes meanwhile, nothing is left of either. */
  async function open({ program, childEnv }: { program: string; childEnv: NodeJS.ProcessEnv }, asked: Asked, tools: readonly AiToolSpec[], stop: AbortSignal): Promise<Session> {
    let session: Session | null = null;
    // no tools: no socket, and the program starts without a server
    const live =
      tools.length === 0
        ? null
        : await openLiveMcp({
            version: o.version,
            tools,
            run: async (name, args) => session?.listener?.tool(name, args) ?? NOT_ANSWERING,
            log: (line) => {
              if (!line.startsWith('initialize: ')) console.warn(`texforge ai: ${line}`);
            },
          });
    try {
      if (stop.aborted) throw stopped();
      // alwaysLoad: the first turn waits until the tools are there
      const servers = live ? { texforge: { ...o.link(live.socket), alwaysLoad: true, timeout: TOOL_CALL_MS } } : {};
      const args = claudeArgs({ mcpConfig: JSON.stringify({ mcpServers: servers }), systemPrompt: SYSTEM_PROMPT, model: asked.model, effort: asked.effort, tools: tools.map((t) => t.name) });
      // a level named in the environment would count before the one chosen here
      const { CLAUDE_CODE_EFFORT_LEVEL: _level, ...rest } = childEnv;
      session = new Session(tracked(start(program, args, { cwd: o.workDir, env: { ...(asked.effort ? rest : childEnv), ...WITHOUT_INSTRUCTIONS, ...FOR_THE_TOOLS } })), live, asked, program);
      return session;
    } catch (e) {
      live?.close();
      throw e;
    }
  }

  /** Ends the process of a conversation. */
  function endSession(c: Conversation): void {
    c.session?.end();
    c.session = null;
  }

  /** The answer to a turn, from the conversation's process or a new one. */
  async function answer(c: Conversation, turn: AiTurn, stop: AbortSignal): Promise<'done'> {
    const { model, effort } = o.config();
    const asked = { model: turn.model || model, effort, tools: JSON.stringify(turn.tools) };
    for (let again = false; ; again = true) {
      await c.session?.stopping;
      if (stop.aborted) throw stopped();
      const ready = await prepare();
      if (stop.aborted) throw stopped();
      try {
        // before every message: a sign-in can change while a process runs for hours
        await checkSignIn(ready.program, ready.childEnv);
      } catch (e) {
        if (!stop.aborted) endSession(c);
        throw e;
      }
      if (stop.aborted) throw stopped();
      // another model, effort, program or list of tools than it was started with, or a style that
      // is off now: a new one. From here to send() nothing is awaited, so a process that has ended
      // by now is not taken.
      if (c.session && (!c.session.takes(asked, ready.program) || (c.session.styled && turn.style === null))) endSession(c);
      const used = c.session;
      const session = used ?? (await open(ready, asked, turn.tools, stop));
      c.session = session;
      try {
        // a new process is told what the conversation was
        return await send(session, used ? turn.text : turn.earlier + turn.text, turn, stop);
      } catch (e) {
        // it had ended between two messages, unnoticed: once more, with a new one
        if (!(e instanceof Unheard && used && !again)) throw e;
        endSession(c);
      }
    }
  }

  async function run(turn: AiTurn): Promise<'done'> {
    if (disposed || turn.signal.aborted) throw stopped();
    let found = conversations.get(turn.conversation);
    if (!found) conversations.set(turn.conversation, (found = { session: null, running: null }));
    const c = found;
    // a new message ends the answer before it, as with the other servers
    c.running?.abort();
    clearTimeout(c.idle);
    const stop = new AbortController();
    const abort = (): void => stop.abort();
    turn.signal.addEventListener('abort', abort, { once: true });
    c.running = stop;
    /** Once, as soon as the answer is over, however it ended. */
    const over = (): void => {
      if (c.running !== stop) return;
      c.running = null;
      c.idle = setTimeout(() => {
        c.session?.end();
        c.session = null;
      }, IDLE_MS);
      c.idle.unref();
    };
    // a stop is not kept waiting by a check or an earlier stop
    const cancelled = new Promise<never>((_, reject) => {
      stop.signal.addEventListener('abort', () => {
        over();
        reject(stopped());
      });
    });
    try {
      return await Promise.race([answer(c, turn, stop.signal), cancelled]);
    } catch (e) {
      throw asAiError(e);
    } finally {
      turn.signal.removeEventListener('abort', abort);
      over();
    }
  }

  function forget(conversation: string): void {
    const c = conversations.get(conversation);
    if (!c) return;
    conversations.delete(conversation);
    c.running?.abort();
    clearTimeout(c.idle);
    c.session?.end();
    c.session = null;
  }

  return {
    id: 'claude-code',
    state,
    look,
    run,
    forget,
    dispose() {
      disposed = true;
      for (const conversation of [...conversations.keys()]) forget(conversation);
      for (const child of checks) child.kill('SIGKILL');
    },
    busy: () => processes.size > 0,
    ended: async () => {
      await Promise.all([...processes].map((child) => new Promise<void>((done) => child.once('close', () => done()))));
    },
  };
}
