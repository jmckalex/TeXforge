/**
 * The AI side bar in the real app, headless (docs/27-ai-side-bar.md), with a small
 * OpenAI-compatible server and the stand-in for Claude Code (fixtures/fake-claude.mjs), which
 * starts what TeXforge names for its tools as the real program does (nc on a Mac, else TeXforge
 * with --connect). Nothing leaves this Mac, the real program is never started, and HOME is a folder
 * of the run's own. The tools are those of TeXforge's MCP server, which main starts for the window:
 * here the connection is on and the project is allowed (settings and launch below); what happens
 * without that is in ai-tools.e2e.ts.
 *
 *   before a message or the model menu no request goes out and no program runs; the menu command
 *   opens the bar; a message carries the editor's state, the system prompt and the server's tools,
 *   and the APA 7th block only with the switch on; an edit changes the source, is typeset and
 *   undone in one step; insert_at_cursor goes where the cursor was; Stop closes the connection and
 *   nothing is edited after it; the same edit through the stand-in program and the link; closing
 *   the window leaves no process, socket or folder; the width, the bar and the switch are kept.
 *
 *   npm run e2e:ai -w @texforge/app          (builds first)
 *
 * With TEXFORGE_AI_PICTURES naming a folder it takes pictures of the side bar instead, to be
 * looked at; with TEXFORGE_AI_PICTURES_THEME naming a .vsix, some in its theme too. With
 * TEXFORGE_AI_PICTURES_THEMES naming theme files (.vsix or a theme's .json, separated like PATH)
 * it takes instead the same scenes without a theme, light and dark, and in each of them, and
 * lists what the computed colours say cannot be read well. Build first, then
 *
 *   TEXFORGE_AI_PICTURES=dir node --test test/smoke/ai.e2e.ts
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import http, { type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { EditorProbe } from '@texforge/editor';
import { projectKey } from '@texforge/texdist';
import type { Locator, Page } from 'playwright-core';

import { SYSTEM_PROMPT } from '../../src/main/ai/prompt.ts';
import { alive, App, REPO, sleep, strays, waitUntil } from './harness.ts';

const PICTURES = process.env.TEXFORGE_AI_PICTURES ?? '';
/** TEXFORGE_AI_PICTURES_THEMES: theme files to take the pictures in instead, separated like PATH. */
const THEMES = (process.env.TEXFORGE_AI_PICTURES_THEMES ?? '').split(path.delimiter).filter(Boolean);
const FAKE = fileURLToPath(new URL('../fixtures/fake-claude.mjs', import.meta.url));
/** The tools of TeXforge's MCP server, in its order. */
const TOOL_NAMES = ['project_info', 'list_files', 'read_file', 'typeset', 'diagnostics', 'page_image', 'source_to_page', 'page_to_source', 'outline', 'labels', 'citations', 'render_snippet', 'package_docs', 'list_tabs', 'open_in_app', 'editor_state', 'read_buffer', 'edit_buffer', 'insert_at_cursor', 'replace_selection'];

const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Introduction}
The survey was sent to all members of teh club.
Most of them answered within a week.

\\section{Method}
We counted the answers by hand.
\\end{document}
`;

// ---------------------------------------------------------------- the model server

interface Asked {
  url: string;
  headers: IncomingHttpHeaders;
  body: any;
  /** Resolves when the connection of this request is over. */
  closed: Promise<void>;
  isClosed: boolean;
}

type Reply = (res: ServerResponse, asked: Asked) => void | Promise<void>;

/** One event of an answer, as OpenAI-compatible servers stream it. */
const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** An answer of words, in small pieces. */
const says = (words: string): Reply => (res) => {
  for (let i = 0; i < words.length; i += 7) res.write(chunk({ content: words.slice(i, i + 7) }));
  res.write(chunk({}, 'stop'));
  res.end('data: [DONE]\n\n');
};

/** A call of a tool, its arguments in two pieces, after some words. */
const calls = (name: string, args: object, words = ''): Reply => (res) => {
  if (words) res.write(chunk({ content: words }));
  const json = JSON.stringify(args);
  res.write(chunk({ tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: json.slice(0, 9) } }] }));
  res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: json.slice(9) } }] }));
  res.write(chunk({}, 'tool_calls'));
  res.end('data: [DONE]\n\n');
};

/** A call that replaces `old` once in `file`. */
const edit = (file: string, old: string, fresh: string, words = ''): Reply => calls('edit_buffer', { file, version: 0, edits: [{ old, new: fresh }] }, words);

class ModelServer {
  url = '';
  /** Every request made, in order. */
  readonly requests: Asked[] = [];
  /** What the next requests for an answer get, in order. */
  readonly replies: Reply[] = [];
  /** An origin every request is sent on to (302), when set. */
  redirect: string | null = null;
  models: Array<{ id: string; loaded: boolean }> = [
    { id: 'tiny-chat', loaded: true },
    { id: 'big-chat', loaded: false },
  ];
  readonly #server = http.createServer((req, res) => void this.#answer(req, res));

  async listen(): Promise<void> {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
    const address = this.#server.address() as { port: number };
    this.url = `http://127.0.0.1:${address.port}/v1`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((done) => this.#server.close(done));
  }

  /** The requests for an answer. */
  get chats(): Asked[] {
    return this.requests.filter((r) => r.url === '/v1/chat/completions');
  }

  async #answer(req: http.IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = '';
    req.setEncoding('utf8');
    for await (const piece of req) raw += piece as string;
    const asked: Asked = { url: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : null, closed: Promise.resolve(), isClosed: false };
    asked.closed = new Promise((done) =>
      res.on('close', () => {
        asked.isClosed = true;
        done();
      }),
    );
    this.requests.push(asked);
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (this.redirect) {
      res.writeHead(302, { location: `${this.redirect}${req.url}` });
      res.end();
      return;
    }
    if (req.url === '/v1/models') return json(200, { data: this.models.map((m) => ({ id: m.id })) });
    if (req.url === '/v1/models/status') return json(200, { models: this.models.map((m) => ({ id: m.id, loaded: m.loaded, model_type: 'llm' })) });
    if (req.url !== '/v1/chat/completions') return json(404, { error: { message: 'not here' } });
    const reply = this.replies.shift();
    if (!reply) return json(500, { error: { message: 'the test has nothing to answer' } });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.flushHeaders();
    await reply(res, asked);
  }
}

// ---------------------------------------------------------------- the run's folders, and the app

let tmp = '';
let bin = '';
let home = '';
let claudeLog = '';
const server = new ModelServer();
/** A server's entry without a name is called by its host, in the menu and in Favorites. */
const hostOf = (url = server.url): string => new URL(url).host;
/** The model menu's titles with Claude Code and the test's server. */
const titles = (): string[] => ['Runs the Claude Code program', `${hostOf()}On this Mac`];

before(async () => {
  // short names: a socket's path (the data folder's assistant/live.sock) has at most 103 bytes
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tfe-')));
  bin = path.join(tmp, 'bin');
  home = path.join(tmp, 'home');
  claudeLog = path.join(tmp, 'claude.jsonl');
  await mkdir(bin);
  await mkdir(home);
  // the stand-in, and node for its first line, without the folder that holds it (which may hold claude)
  await symlink(FAKE, path.join(bin, 'claude'));
  await symlink(process.execPath, path.join(bin, 'node'));
  await server.listen();
});

after(async () => {
  // a check that failed can leave the stand-in running: an app that did not quit was killed
  for (const e of await noted()) for (const pid of [e['pid'], e['relay']]) if (typeof pid === 'number' && alive(pid)) process.kill(pid, 'SIGKILL');
  await server.close();
  await rm(tmp, { recursive: true, force: true });
});

/** The settings the app starts with: the test's server, the stand-in as Claude Code, and assistants may connect to the window. */
const settings = (more: { ai?: Record<string, unknown>; ui?: Record<string, unknown> } = {}): Record<string, unknown> => ({
  editor: { autosave: 'off', spellcheck: false, wrap: { mode: 'off', column: 80 } },
  ui: { theme: 'light', ...more.ui },
  ai: { backend: 'openai', omlx: false, address: server.url, model: '', claudeModel: '', claudePath: path.join(bin, 'claude'), ...more.ai },
  assistant: { connect: true },
});

/** The app with PATH and HOME of the run's own, so that no other program and none of the user's files are found; the project's question is answered with Allow. */
async function launch(userData: string, start?: Record<string, unknown>, env: Record<string, string> = {}, args: string[] = []): Promise<App> {
  const app = await App.launch({
    userData,
    ...(start ? { settings: start } : {}),
    warmFormats: true,
    // (a key typed in Settings is kept without the Mac's keychain)
    args: ['--use-mock-keychain', ...args],
    env: { PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter), HOME: home, FAKE_CLAUDE_LOG: claudeLog, FAKE_CLAUDE_MCP: 'spawn', ...env },
  });
  await app.answer('assistant', 0);
  return app;
}

/**
 * Keep the user's Allow for `projects` in the data folder, as main does after its question
 * (assistant/grants.ts): the side bar works there without asking, and shows no line about access.
 */
async function allow(userData: string, ...projects: string[]): Promise<void> {
  await mkdir(userData, { recursive: true });
  const file = path.join(userData, 'assistant-grants.json');
  const kept = existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as { projects: Record<string, unknown> }).projects : {};
  for (const project of projects) kept[projectKey(project)] = { answer: 'allow', at: new Date().toISOString() };
  await writeFile(file, JSON.stringify({ version: 1, projects: kept }));
}

let folders = 0;
/** A data folder of its own where `project` is allowed; its name is short, for the socket's sake. */
async function dataFor(project: string): Promise<string> {
  const userData = path.join(tmp, `u${++folders}`);
  await allow(userData, project);
  return userData;
}

/** What the stand-in noted: a line for each start, message, signal and tool answer. */
async function noted(): Promise<Array<Record<string, any>>> {
  if (!existsSync(claudeLog)) return [];
  return (await readFile(claudeLog, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
}

// ---------------------------------------------------------------- the window

// the editor's probe: the function is this file's own, never data
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const text = (a: App): Promise<string> => probe(a.page, (ed) => ed.text());

async function openProject(a: App, folder: string, file = 'main.tex'): Promise<void> {
  await a.path('open-folder', folder);
  await a.clickMenu('open-folder');
  await waitUntil(`${file} in the editor`, async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === file, 60_000);
}

const phase = async (a: App): Promise<{ phase: string | null; epoch: number }> => {
  const status = a.page.getByTestId('status-phase');
  return { phase: await status.getAttribute('data-phase'), epoch: Number(await status.getAttribute('data-epoch')) };
};

/** The pages typeset after epoch `epoch` have settled. */
const settledAfter = (a: App, epoch: number): Promise<void> =>
  waitUntil(`typeset after epoch ${epoch}`, async () => {
    const now = await phase(a);
    return now.phase === 'settled' && now.epoch > epoch;
  }, 180_000);

/** Select `words` on line `line` of the file on screen. */
async function select(a: App, line: number, words: string): Promise<void> {
  const source = (await text(a)).split('\n')[line - 1]!;
  const column = source.indexOf(words) + 1;
  assert.ok(column > 0, `line ${line} has “${words}”`);
  await probe(a.page, (ed, x: number[]) => ed.select(ed.pos(x[0]!, x[1]!), ed.pos(x[0]!, x[1]! + x[2]!)), [line, column, words.length]);
}

const input = (a: App) => a.page.getByTestId('ai-input');
const send = (a: App) => a.page.getByTestId('ai-send');
const answer = (a: App) => a.page.getByTestId('ai-answer').last();
/** The test ID of the element with the keyboard, looked for in the editor's shadow root too. */
const focused = (a: App): Promise<string> =>
  a.page.evaluate(() => {
    let e = document.activeElement;
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
    return (e as HTMLElement | null)?.dataset['testid'] ?? e?.tagName ?? '';
  });

async function say(a: App, words: string): Promise<void> {
  await input(a).fill(words);
  await input(a).press('Enter');
}

/** The answer has `words` and is over. */
const answered = (a: App, words: string): Promise<void> =>
  waitUntil(`an answer with “${words}”`, async () => (await answer(a).textContent().catch(() => ''))!.includes(words) && (await send(a).textContent()) === 'Send', 60_000);

const saved = async (a: App, file: string, expected: string): Promise<void> => {
  await a.clickMenu('save-all');
  await waitUntil(`${path.basename(file)} saved`, async () => (await readFile(file, 'utf8')) === expected);
};

/** One Undo, in the editor. */
async function undo(a: App): Promise<void> {
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('ControlOrMeta+z');
}

/** Undo until the source is as it was at the start. */
async function undoAll(a: App): Promise<void> {
  for (let i = 0; i < 8 && (await text(a)) !== MAIN; i++) await undo(a);
  assert.equal(await text(a), MAIN);
}

/** The processes of the tools' servers for the project `dir`: TeXforge itself, run as its MCP server. */
function toolServers(dir: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', '--', `--project ${dir}`], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

/** Rename a file in the file list: `name` is typed over the part before the extension. */
async function rename(a: App, from: string, name: string, to: string): Promise<void> {
  await a.clickMenu('show-files');
  await a.page.locator(`.sb-entry[data-path="${from}"]`).focus();
  await a.page.keyboard.press('Enter');
  await a.page.getByTestId('sidebar-files').getByTestId('rename-input').waitFor();
  await a.page.keyboard.type(name);
  await a.page.keyboard.press('Enter');
  await waitUntil(`renamed to ${to}`, async () => (await a.page.locator(`.sb-entry[data-path="${to}"]`).count()) === 1);
}

// ---------------------------------------------------------------- the checks

describe('the AI side bar', { skip: PICTURES !== '' }, () => {
  let proj = '';
  let other = '';
  let userData = '';
  let main = '';
  let a: App | null = null;
  let tempBefore = new Set<string>();
  /** What View → AI Side Bar was before a project was open. */
  let welcome: { enabled: boolean; checked: boolean } | null = null;

  before(async () => {
    proj = path.join(tmp, 'proj');
    other = path.join(tmp, 'other');
    userData = path.join(tmp, 'ud');
    main = path.join(proj, 'main.tex');
    await mkdir(proj);
    await mkdir(other);
    await writeFile(main, MAIN);
    await writeFile(path.join(proj, 'notes.tex'), 'Notes on teh survey.\n');
    await writeFile(path.join(proj, 'table.tex'), '\\begin{tabular}{lr}\nA & 1 \\\\\nB & 2\n\\end{tabular}\n');
    await writeFile(path.join(other, 'main.tex'), MAIN);
    tempBefore = new Set(await readdir(os.tmpdir()));
    a = await launch(userData, settings());
    welcome = await a.menuItem('toggle-ai-bar');
    await openProject(a, proj);
    await settledAfter(a, -1);
  });

  after(async () => {
    await a?.close().catch(() => undefined);
  });

  test('before the first message and the model menu, nothing is asked and nothing runs', async () => {
    const app = a!;
    assert.deepEqual(welcome && { enabled: welcome.enabled, checked: welcome.checked }, { enabled: false, checked: false }, 'off without a project');
    assert.equal(await app.page.getByTestId('ai-side-bar').count(), 0, 'no side bar is made before it is opened');
    const item = await app.menuItem('toggle-ai-bar');
    assert.deepEqual(item, { label: 'AI Side Bar', enabled: true, checked: false, accelerator: process.platform === 'darwin' ? 'Ctrl+Cmd+Shift+I' : 'Ctrl+Alt+Shift+I' });

    await app.clickMenu('toggle-ai-bar');
    await app.page.getByTestId('ai-side-bar').waitFor();
    await waitUntil('the cursor in the input', async () => (await focused(app)) === 'ai-input');
    await waitUntil('the check mark', async () => (await app.menuItem('toggle-ai-bar'))!.checked);
    assert.equal(await app.page.getByTestId('ai-model').textContent(), 'Choose a Model▾');
    assert.match((await app.page.getByTestId('ai-where').textContent())!, /On this Mac$/);
    assert.match((await app.page.getByTestId('ai-empty').textContent())!, /Choose a model/);
    assert.equal(await app.page.getByTestId('ai-place').textContent(), 'main.tex, line 1');

    // typing without sending, Escape to the editor, and the menu again: still nothing
    await input(app).fill('Is this clear?');
    await input(app).press('Escape');
    await waitUntil('the editor again', async () => (await focused(app)) === 'editor-text');
    await app.clickMenu('toggle-ai-bar');
    await waitUntil('the bar hidden', async () => !(await app.page.getByTestId('ai-side-bar').isVisible()));
    await waitUntil('no check mark', async () => !(await app.menuItem('toggle-ai-bar'))!.checked);
    await app.clickMenu('toggle-ai-bar');
    await waitUntil('the cursor in the input', async () => (await focused(app)) === 'ai-input');
    assert.equal(await input(app).inputValue(), 'Is this clear?', 'what was typed is still there');

    // another setting changed just after opening it does not close it again
    await app.clickMenu('toggle-ai-bar');
    await waitUntil('the bar hidden', async () => !(await app.page.getByTestId('ai-side-bar').isVisible()));
    await app.clickMenu('toggle-ai-bar');
    await waitUntil('the bar', () => app.page.getByTestId('ai-side-bar').isVisible());
    await app.clickMenu('theme-dark');
    await sleep(800);
    assert.ok(await app.page.getByTestId('ai-side-bar').isVisible(), 'the bar is still open');
    assert.ok((await app.menuItem('toggle-ai-bar'))!.checked);
    await app.clickMenu('theme-light');
    await sleep(500);
    assert.deepEqual(server.requests, []);
    assert.equal(existsSync(claudeLog), false);
    // nobody has been asked about the project, and no server of the tools runs
    assert.deepEqual(await app.prompts(), []);
    assert.deepEqual(toolServers(proj), []);
  });

  test('the model menu asks the server and Claude Code, and the model chosen is kept', async () => {
    const app = a!;
    await app.page.getByTestId('ai-model').click();
    const rows = app.page.getByTestId('ai-menu-model');
    await waitUntil('the models, Claude Code’s with their versions', async () => (await rows.count()) === VERSIONS.length + 2 && !(await app.page.getByTestId('ai-menu').textContent())!.includes('Looking'));
    assert.deepEqual(await rows.allTextContents(), [...VERSIONS, 'tiny-chatloaded', 'big-chat']);
    assert.deepEqual(await app.page.locator('.ai-menu-title').allTextContents(), titles());
    assert.deepEqual(server.requests.map((r) => r.url).sort(), ['/v1/models', '/v1/models/status']);
    const runs = (await noted()).filter((e) => e['args']).map((e) => (e['args'] as string[]).join(' '));
    assert.deepEqual(runs, ['--help', 'auth status', '-p --input-format stream-json --output-format stream-json --verbose --restricted --strict-mcp-config --mcp-config {"mcpServers":{}} --tools  --disable-slash-commands --no-session-persistence']);
    // the last asks for the models: one line, and no message to a model
    assert.deepEqual((await noted()).filter((e) => e['control'] || e['message']).map((e) => e['control'] ?? e['message']), [{ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } }]);

    await rows.filter({ hasText: 'tiny-chat' }).click();
    await waitUntil('the button', async () => (await app.page.getByTestId('ai-model').textContent()) === 'tiny-chat▾');
    assert.equal(await app.page.getByTestId('ai-menu').count(), 0, 'the menu is closed');
    await waitUntil('the choice saved', async () => (await savedModel(userData, 'openai')) === 'tiny-chat');
    assert.match((await app.page.getByTestId('ai-empty').textContent())!, /Ask about the document/);
  });

  test('a long model name is cut on the button, whose title has all of it; Claude Code’s choice is named so', async () => {
    const app = a!;
    const long = 'NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp';
    const button = app.page.getByTestId('ai-model');
    const choose = async (row: string): Promise<void> => {
      await button.click();
      await app.page.getByTestId('ai-menu-model').filter({ hasText: row }).click();
      await waitUntil(`the button with ${row}`, async () => (await button.textContent()) === `${row}▾`);
    };
    server.models.push({ id: long, loaded: false });
    try {
      await choose(long);
      assert.equal(await button.getAttribute('title'), `Model: ${long}`);
      assert.ok(await app.page.locator('.ai-model-name').evaluate((el) => el.scrollWidth > el.clientWidth), 'the name is cut');
      await choose('Claude Code’s choice (Opus 5.5)');
    } finally {
      server.models.pop();
      await choose('tiny-chat');
    }
  });

  test('a message carries the editor’s state, the system prompt and the server’s tools; APA 7th only when on', async () => {
    const app = a!;
    await select(app, 4, 'all members');
    await waitUntil('the selection above the input', async () => (await app.page.getByTestId('ai-place').textContent()) === 'main.tex, line 4, 2 words selected');
    server.replies.push(says('It reads well.'));
    await say(app, 'Is this clear?');
    await answered(app, 'It reads well.');
    // the project’s question, before the first message, once
    assert.deepEqual((await app.prompts()).map((p) => [p.purpose, p.message]), [['assistant', 'Allow the AI side bar to work in “proj”?']]);
    const first = server.chats.at(-1)!;
    assert.equal(first.headers['authorization'], undefined, 'no key was saved');
    assert.equal(first.headers['cookie'], undefined);
    assert.equal(first.body.model, 'tiny-chat');
    assert.equal(first.body.stream, true);
    assert.deepEqual(first.body.tools.map((t: any) => t.function.name), TOOL_NAMES);
    assert.deepEqual(first.body.messages[0], { role: 'system', content: SYSTEM_PROMPT });
    const asked = first.body.messages[1];
    assert.equal(asked.role, 'user');
    assert.match(asked.content, /^<editor>\nfile: main\.tex \(open: main\.tex; main file: main\.tex; engine: pdflatex; errors: 0\)\ncursor: line 4, column \d+, under the heading \\section\{Introduction\}\n/);
    assert.ok(asked.content.includes('selected: only the text in <selection>, in line 4\n<selection>\nall members\n</selection>\n'), asked.content);
    assert.ok(asked.content.includes('     4| The survey was sent to all members<cursor> of teh club.\n'), asked.content);
    assert.ok(asked.content.endsWith('</editor>\n\nIs this clear?'), asked.content);
    assert.ok(!asked.content.includes('<style'));

    const apa = app.page.getByTestId('ai-apa7');
    assert.equal(await apa.getAttribute('aria-checked'), 'false');
    await apa.click();
    assert.equal(await apa.getAttribute('aria-checked'), 'true');
    server.replies.push(says('Yes, in APA style too.'));
    await say(app, 'And now?');
    await answered(app, 'APA style');
    const second = server.chats.at(-1)!.body.messages;
    assert.deepEqual(second.map((m: any) => m.role), ['system', 'user', 'assistant', 'user']);
    assert.equal(second[1].content, asked.content, 'the message before stays as it was sent');
    assert.match(second[3].content, /\n<\/editor>\n\n<style name="APA 7th">\n[\s\S]+\n<\/style>\n\nAnd now\?$/);
  });

  test('an edit changes the source, the pages are typeset again, and one Undo gives back the exact bytes', async () => {
    const app = a!;
    const bytes = await readFile(main);
    await app.page.getByTestId('ai-new').click();
    const before = (await phase(app)).epoch;
    server.replies.push(edit('main.tex', 'teh club', 'the club', 'Fixing it. '), says('I corrected the typo.'));
    await say(app, 'Fix the typo.');
    await answered(app, 'I corrected the typo.');
    assert.equal(await text(app), MAIN.replace('teh', 'the'));
    assert.equal((await app.page.getByTestId('ai-tool').textContent())!, 'Edited main.tex, line 4Show');
    const told = server.chats.at(-1)!.body.messages.find((m: any) => m.role === 'tool');
    assert.equal(told.tool_call_id, 'call_edit_buffer');
    const result = JSON.parse(told.content) as Record<string, unknown>;
    assert.deepEqual([result['file'], result['outcome'], result['unsaved'], result['lines']], ['main.tex', 'applied', true, [{ from: 4, to: 4 }]], told.content);
    assert.match(String(result['now_reads']), /\b4\| The survey was sent to all members of the club\./);
    await settledAfter(app, before);
    await saved(app, main, MAIN.replace('teh', 'the'));

    await undo(app);
    await waitUntil('undone', async () => (await text(app)) === MAIN);
    await saved(app, main, MAIN);
    assert.deepEqual(await readFile(main), bytes);
  });

  test('⌘Z in the side bar takes the edit back, without a click into the editor', async () => {
    const app = a!;
    const bytes = await readFile(main);
    await app.page.getByTestId('ai-new').click();
    server.replies.push(edit('main.tex', 'teh club', 'the club'), says('Fixed.'));
    await say(app, 'Fix the typo.');
    await answered(app, 'Fixed.');
    const fixed = MAIN.replace('teh', 'the');
    assert.equal(await text(app), fixed);
    assert.equal(await focused(app), 'ai-input');

    await app.page.keyboard.press('ControlOrMeta+z');
    await waitUntil('undone', async () => (await text(app)) === MAIN);
    assert.equal(await focused(app), 'ai-input', 'the keyboard stays in the bar');
    await saved(app, main, MAIN);
    assert.deepEqual(await readFile(main), bytes);
    await app.page.keyboard.press('ControlOrMeta+Shift+z');
    await waitUntil('redone', async () => (await text(app)) === fixed);
    // with words in the input the key is the input's own
    await input(app).fill('more');
    await app.page.keyboard.press('ControlOrMeta+z');
    await sleep(300);
    assert.equal(await text(app), fixed);
    await input(app).fill('');
    await app.page.keyboard.press('ControlOrMeta+z');
    await waitUntil('undone again', async () => (await text(app)) === MAIN);

    // an edit in a file that is not on screen: the first press shows it, the next undoes it
    server.replies.push(edit('notes.tex', 'teh', 'the'), says('Fixed there too.'));
    await say(app, 'And in the notes.');
    await answered(app, 'Fixed there too.');
    assert.equal(await probe(app.page, (ed) => ed.file()), 'main.tex');
    await app.page.keyboard.press('ControlOrMeta+z');
    await waitUntil('notes.tex shown', async () => (await probe(app.page, (ed) => ed.file())) === 'notes.tex');
    assert.equal(await text(app), 'Notes on the survey.\n', 'nothing is undone yet');
    assert.equal(await focused(app), 'ai-input');
    await app.page.keyboard.press('ControlOrMeta+z');
    await waitUntil('undone there', async () => (await text(app)) === 'Notes on teh survey.\n');
    await app.page.locator('[data-testid="editor-tab"][data-file="main.tex"]').click();
    await waitUntil('main.tex again', async () => (await probe(app.page, (ed) => ed.file())) === 'main.tex');
  });

  test('⌘Z in the side bar does nothing when the file of the last edit has been renamed', async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    server.replies.push(edit('notes.tex', 'teh', 'the'), says('Fixed.'));
    await say(app, 'Fix the notes.');
    await answered(app, 'Fixed.');
    // something of the user's own in the file on screen, which the press must leave alone
    await probe(app.page, (ed) => ed.select(ed.pos(8, 10_000)));
    await app.page.getByTestId('editor-text').focus();
    await app.page.keyboard.type(' Typed.');
    const typed = MAIN.replace('by hand.', 'by hand. Typed.');
    assert.equal(await text(app), typed);
    await rename(app, 'notes.tex', 'memo', 'memo.tex');
    try {
      await input(app).click();
      await app.page.keyboard.press('ControlOrMeta+z');
      await sleep(500);
      assert.equal(await probe(app.page, (ed) => ed.file()), 'main.tex');
      assert.equal(await text(app), typed);
    } finally {
      await rename(app, 'memo.tex', 'notes', 'notes.tex');
      await app.page.locator('[data-testid="editor-tab"][data-file="notes.tex"]').click();
      await waitUntil('notes.tex shown', async () => (await probe(app.page, (ed) => ed.file())) === 'notes.tex');
      await undo(app);
      assert.equal(await text(app), 'Notes on teh survey.\n');
      await app.page.locator('[data-testid="editor-tab"][data-file="main.tex"]').click();
      await waitUntil('main.tex again', async () => (await probe(app.page, (ed) => ed.file())) === 'main.tex');
      await undoAll(app);
    }
  });

  test('after Try Again the keyboard is in the input, so that ⌘Z takes the edit back', async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    // (no reply is queued: the server answers with an error)
    await say(app, 'Fix the typo.');
    const again = app.page.getByTestId('ai-retry');
    await again.waitFor({ timeout: 60_000 });
    server.replies.push(edit('main.tex', 'teh club', 'the club'), says('Fixed now.'));
    // the button has the keyboard, as after Tab: a click with the mouse takes it away with it
    await again.focus();
    await again.click();
    await answered(app, 'Fixed now.');
    try {
      assert.equal(await focused(app), 'ai-input');
      await app.page.keyboard.press('ControlOrMeta+z');
      await waitUntil('undone', async () => (await text(app)) === MAIN);
    } finally {
      await undoAll(app);
    }
  });

  test('a message from a table’s file, which has no heading, names no section', async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    await app.clickMenu('show-files');
    await app.page.locator('.sb-entry[data-path="table.tex"]').click();
    await waitUntil('table.tex on screen', async () => (await probe(app.page, (ed) => ed.file())) === 'table.tex');
    await probe(app.page, (ed) => ed.select(ed.pos(2, 1)));
    server.replies.push(says('A table.'));
    await say(app, 'What is this?');
    await answered(app, 'A table.');
    const asked = server.chats.at(-1)!.body.messages.at(-1).content as string;
    // (the headings of main.tex come before it in the document, and are not the table's)
    assert.match(asked, /^<editor>\nfile: table\.tex \(.*\)\ncursor: line 2, column 1\n/);
    assert.ok(!asked.includes('under the heading'), asked);
    await app.page.locator('[data-testid="editor-tab"][data-file="main.tex"]').click();
    await waitUntil('main.tex again', async () => (await probe(app.page, (ed) => ed.file())) === 'main.tex');
  });

  test('a table of 500 rows that arrives in pieces keeps the window quick, and scrolls in its own box', { timeout: 120_000 }, async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    const rows = Array.from({ length: 500 }, (_, i) => `| ${i + 1} | trust_in_organization_scale | ${(3 + (i % 7) / 10).toFixed(2)} | ${(0.5 + (i % 3) / 10).toFixed(2)} | $[0.23, 0.61]$ | **ok** |`);
    const table = `The values:\n\n| n | Variable | $M$ | $SD$ | 95\\% CI | Check |\n|--:|:--|--:|--:|:-:|:-:|\n${rows.join('\n')}\n\nThat is all.`;
    server.replies.push(async (res) => {
      for (let i = 0, k = 0; i < table.length; i += 12, k++) {
        res.write(chunk({ content: table.slice(i, i + 12) }));
        if (k % 4 === 0) await sleep(5);
      }
      res.write(chunk({}, 'stop'));
      res.end('data: [DONE]\n\n');
    });
    // the longest task of the window, and the longest gap between two frames, while it arrives
    await app.page.evaluate(() => {
      const seen = { long: 0, gap: 0, over: false };
      (window as unknown as { seen: typeof seen }).seen = seen;
      new PerformanceObserver((list) => list.getEntries().forEach((e) => (seen.long = Math.max(seen.long, e.duration)))).observe({ entryTypes: ['longtask'] });
      let last = performance.now();
      const frame = (now: number): void => {
        seen.gap = Math.max(seen.gap, now - last);
        last = now;
        if (!seen.over) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const from = Date.now();
    await say(app, 'List them.');
    await answered(app, 'That is all.');
    const seconds = (Date.now() - from) / 1000;
    const seen = await app.page.evaluate(() => {
      const found = (window as unknown as { seen: { long: number; gap: number; over: boolean } }).seen;
      found.over = true;
      return { long: Math.round(found.long), gap: Math.round(found.gap) };
    });
    console.log(`500 rows in ${seconds.toFixed(1)} s: the longest task ${seen.long} ms, the longest gap between frames ${seen.gap} ms`);
    assert.ok(seen.long < 250 && seen.gap < 300, JSON.stringify(seen));

    const box = answer(app).getByTestId('ai-table');
    assert.equal(await box.locator('tbody tr').count(), 500);
    assert.equal(await box.getAttribute('aria-label'), 'Table: n, Variable, $M$, $SD$, 95\\% CI, Check');
    const widths = await app.page.getByTestId('ai-transcript').evaluate((el) => [el.scrollWidth, el.clientWidth]);
    assert.equal(widths[0], widths[1], 'the bar scrolls sideways');
    assert.ok(await box.evaluate((el) => el.scrollWidth > el.clientWidth), 'the table does not scroll');
    // the keyboard reaches the box, and its arrows scroll it
    await box.focus();
    await app.page.keyboard.press('ArrowRight');
    await waitUntil('scrolled', async () => (await box.evaluate((el) => el.scrollLeft)) > 0);
    await input(app).click();
  });

  test('a paragraph taken with a triple click is replaced without running into the next', async () => {
    const app = a!;
    const bytes = await readFile(main);
    await app.page.getByTestId('ai-new').click();
    await app.page.getByTestId('editor-text').locator('.cm-line').filter({ hasText: 'Most of them answered' }).click({ clickCount: 3 });
    // the line with its line break, which the model's text does not end with
    assert.equal(await probe(app.page, (ed) => ed.text().slice(ed.selection().anchor, ed.selection().head)), 'Most of them answered within a week.\n');
    server.replies.push(calls('replace_selection', { text: 'Most answered within a week.', expected: 'Most of them answered within a week.\n' }), says('Tightened.'));
    await say(app, 'Tighten this.');
    await answered(app, 'Tightened.');
    const tight = MAIN.replace('Most of them answered within a week.', 'Most answered within a week.');
    assert.equal(await text(app), tight);
    await saved(app, main, tight);
    await undoAll(app);
    await saved(app, main, MAIN);
    assert.deepEqual(await readFile(main), bytes);
  });

  test('what is selected, or where the cursor is, stays on its own words when others like them are taken away', async () => {
    const app = a!;
    const content = (): Promise<string> => probe(app.page, (ed) => ed.text());
    const selected = (): Promise<string> =>
      probe(app.page, (ed) => {
        const { anchor, head } = ed.selection();
        return ed.text().slice(Math.min(anchor, head), Math.max(anchor, head));
      });
    /** A paragraph of its own at the end of the method, typed as the user would: line 10. */
    const paragraph = async (words: string): Promise<string> => {
      await probe(app.page, (ed) => ed.select(ed.pos(8, 10_000)));
      await app.page.getByTestId('editor-text').focus();
      await app.page.keyboard.insertText(`\n\n${words}`);
      return MAIN.replace('by hand.', `by hand.\n\n${words}`);
    };

    // the second of two citations is selected, and the first one goes
    const cited = 'Earlier work agrees \\cite{one} \\cite{two} on this point.';
    const two = await paragraph(cited);
    await app.page.getByTestId('ai-new').click();
    await select(app, 10, '\\cite{two}');
    server.replies.push(edit('main.tex', cited, cited.replace('\\cite{one} ', '')), says('Removed.'));
    await say(app, 'Take the first citation away.');
    await answered(app, 'Removed.');
    assert.equal(await content(), two.replace('\\cite{one} ', ''));
    assert.equal(await selected(), '\\cite{two}');
    await undo(app);
    await waitUntil('the citation back', async () => (await content()) === two);
    await undoAll(app);

    // the cursor is in the second of two sentences that begin alike, and the first one goes
    const first = 'The answers were counted by one person.';
    const second = 'The answers were then checked by another.';
    const three = await paragraph(`${first} ${second}`);
    await app.page.getByTestId('ai-new').click();
    await probe(app.page, (ed) => ed.select(ed.text().indexOf('re then checked')));
    server.replies.push(edit('main.tex', `${first} ${second}`, second), says('Taken out.'));
    await say(app, 'Take the first sentence away.');
    await answered(app, 'Taken out.');
    assert.equal(await content(), three.replace(`${first} `, ''));
    await app.page.getByTestId('editor-text').focus();
    await app.page.keyboard.type('X');
    assert.equal(await content(), three.replace(`${first} ${second}`, 'The answers weXre then checked by another.'));
    await undoAll(app);
  });

  test('Show goes to the changed line after typing above it, and a Copy button is named as it reads', async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    server.replies.push(edit('main.tex', 'by hand', 'twice, by hand'), says('Changed. A line for you:\n\n```latex\n\\newpage\n```\n'));
    await say(app, 'Say that we counted twice.');
    await answered(app, 'newpage');
    await probe(app.page, (ed) => ed.select(ed.pos(3, 1)));
    await app.page.getByTestId('editor-text').focus();
    await app.page.keyboard.insertText('% one\n% two\n');
    await probe(app.page, (ed) => ed.select(ed.pos(1, 1)));
    await app.page.getByTestId('ai-show').click();
    await waitUntil('the changed line', async () => (await probe(app.page, (ed) => ed.text().slice(0, ed.cursor()).split('\n').length)) === 10);
    assert.equal(await probe(app.page, (ed) => ed.text().split('\n')[9]), 'We counted the answers twice, by hand.');
    // (the system's clipboard is the user's own: the page's is stood in for)
    await app.page.evaluate(() => {
      navigator.clipboard.writeText = async (copied: string) => void (document.body.dataset['copied'] = copied);
    });
    const copy = app.page.getByTestId('ai-copy-code');
    assert.equal(await copy.getAttribute('aria-label'), 'Copy code');
    await copy.click();
    assert.equal(await copy.textContent(), 'Copied');
    assert.equal(await copy.getAttribute('aria-label'), 'Copied');
    assert.equal(await app.page.evaluate(() => document.body.dataset['copied']), '\\newpage');
    await waitUntil('the label again', async () => (await copy.textContent()) === 'Copy' && (await copy.getAttribute('aria-label')) === 'Copy code');
    await undoAll(app);
  });

  test('a link that leads out of the project is not read, and its words go nowhere', async () => {
    const app = a!;
    const secret = path.join(tmp, 'outside', 'key.txt');
    const linked = path.join(proj, 'linked.txt');
    await mkdir(path.dirname(secret), { recursive: true });
    await writeFile(secret, 'the-words-of-a-secret\n');
    await symlink(secret, linked);
    try {
      await app.clickMenu('show-files');
      await app.page.locator('.sb-entry[data-path="linked.txt"]').waitFor({ timeout: 60_000 });
      await app.page.getByTestId('ai-new').click();
      server.replies.push(calls('read_file', { path: 'linked.txt' }), calls('list_files', {}), says('I may not read it.'));
      await say(app, 'Read linked.txt.');
      await answered(app, 'I may not read it.');
      const told = server.chats.at(-1)!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content as string);
      assert.equal(told[0], 'linked.txt is a link to a file outside the project or to a hidden one, so the side bar does not read it; tell the user.');
      // the server’s list leaves out a link that leads out of the project
      const listed = (JSON.parse(told[1]!) as { files: Array<{ path: string }> }).files.map((f) => f.path);
      assert.ok(listed.includes('main.tex') && !listed.includes('linked.txt'), told[1]);
      assert.ok(!server.chats.some((c) => JSON.stringify(c.body).includes('the-words-of-a-secret')));
    } finally {
      await rm(linked);
      await waitUntil('the link gone from the list', async () => (await app.page.locator('.sb-entry[data-path="linked.txt"]').count()) === 0);
    }
  });

  test('insert_at_cursor goes where the cursor was, although text was typed above it meanwhile', async () => {
    const app = a!;
    await probe(app.page, (ed) => ed.select(ed.pos(8, 10_000)));
    let release = (): void => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const count = server.chats.length;
    server.replies.push(
      async (res, asked) => {
        await gate;
        await calls('insert_at_cursor', { text: ' Then we checked them.' })(res, asked);
      },
      says('Added.'),
    );
    await say(app, 'Add a sentence here.');
    await waitUntil('the request', () => server.chats.length > count);
    await probe(app.page, (ed) => ed.select(ed.pos(3, 1)));
    await app.page.getByTestId('editor-text').focus();
    await app.page.keyboard.insertText('% typed while waiting\n');
    release();
    await answered(app, 'Added.');
    const typed = MAIN.replace('\\section{Introduction}', '% typed while waiting\n\\section{Introduction}');
    assert.equal(await text(app), typed.replace('by hand.', 'by hand. Then we checked them.'));
    // one Undo takes the model's insertion alone, the next what was typed
    await undo(app);
    await waitUntil('the insertion undone', async () => (await text(app)) === typed);
    await undo(app);
    await waitUntil('the typing undone', async () => (await text(app)) === MAIN);
  });

  test('words typed over the selection while the model works stay as typed', async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    await select(app, 4, 'all members');
    let release = (): void => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const count = server.chats.length;
    server.replies.push(
      async (res, asked) => {
        await gate;
        await calls('replace_selection', { text: 'every member', expected: 'all members' })(res, asked);
      },
      says('Done.'),
    );
    await say(app, 'Tighten this.');
    await waitUntil('the request', () => server.chats.length > count);
    await app.page.getByTestId('editor-text').focus();
    await app.page.keyboard.type('everyone');
    release();
    await answered(app, 'Done.');
    assert.equal(await text(app), MAIN.replace('all members', 'everyone'));
    const told = server.chats.at(-1)!.body.messages.filter((m: any) => m.role === 'tool').at(-1);
    assert.equal(told.content, 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.');
    await undoAll(app);
  });

  test('a syllable being composed survives an edit of its line; one left standing is not cut into', async () => {
    const app = a!;
    const cdp = await app.app.context().newCDPSession(app.page);
    /** As an input method does: the syllable as it is being composed. */
    const ime = (t: string): Promise<unknown> => cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
    const commit = (t: string): Promise<unknown> => cdp.send('Input.insertText', { text: t });
    const fix = async (words: string): Promise<() => void> => {
      let release = (): void => undefined;
      const gate = new Promise<void>((done) => (release = done));
      const count = server.chats.length;
      server.replies.push(
        async (res, asked) => {
          await gate;
          await edit('main.tex', 'teh club', 'the club')(res, asked);
        },
        says(words),
      );
      await say(app, 'Fix the typo.');
      await waitUntil('the request', () => server.chats.length > count);
      return release;
    };
    await app.page.getByTestId('ai-new').click();

    // composed on the line the model changes: the call waits for the syllable's end
    let release = await fix('Fixed.');
    await probe(app.page, (ed) => ed.select(ed.pos(4, 1)));
    await app.page.getByTestId('editor-text').focus();
    // (no one types within milliseconds of the click into the editor; now and then a composition
    // that begins at once after another field doubles its first letter, after the find field of
    // TeXforge without the side bar too)
    await sleep(300);
    await ime('ㅎ');
    await ime('하');
    release();
    await sleep(1000);
    assert.ok((await text(app)).includes('teh club'), 'held back while composing');
    await ime('한');
    await commit('한');
    await answered(app, 'Fixed.');
    assert.equal(await text(app), MAIN.replace('teh', 'the').replace('The survey', '한The survey'));
    await undoAll(app);

    // left standing: after five seconds the call is refused, and the syllable stays
    release = await fix('Later, then.');
    await probe(app.page, (ed) => ed.select(ed.pos(4, 1)));
    await app.page.getByTestId('editor-text').focus();
    await sleep(300);
    await ime('ㄱ');
    const count = server.chats.length;
    release();
    await waitUntil('the refusal', () => server.chats.length > count, 15_000);
    assert.equal(server.chats.at(-1)!.body.messages.at(-1).content, 'The user is typing there, so try again.');
    await answered(app, 'Later, then.');
    await commit('ㄱ');
    assert.equal(await text(app), MAIN.replace('The survey', 'ㄱThe survey'));
    await undoAll(app);
  });

  test('a redirect is refused, and the place it points to hears nothing', async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    const elsewhere = new ModelServer();
    await elsewhere.listen();
    server.redirect = new URL(elsewhere.url).origin;
    try {
      const count = server.chats.length;
      await say(app, 'Where does this go?');
      await waitUntil('the refusal', async () => (await app.page.getByTestId('ai-end').last().textContent())!.includes('redirected the request'));
      assert.equal(server.chats.length, count + 1, 'asked once');
      await sleep(500);
      assert.deepEqual(elsewhere.requests, []);
    } finally {
      server.redirect = null;
      await elsewhere.close();
    }
  });

  test('Stop closes the connection, and a call that comes late edits nothing', async () => {
    const app = a!;
    const count = server.chats.length;
    let write = (): void => undefined;
    const silent = new Promise<void>((done) => (write = done));
    server.replies.push(async (res) => {
      await silent;
      res.write(chunk({ content: 'Working on it' }));
    });
    await say(app, 'Take your time.');
    // nothing for a while: Thinking… counts its seconds, which VoiceOver does not hear
    await waitUntil('the seconds', async () => /^Thinking… ([5-9]|1\d) s$/.test((await app.page.getByTestId('ai-thinking').last().textContent()) ?? ''), 15_000);
    assert.equal(await app.page.getByTestId('ai-thinking-seconds').last().getAttribute('aria-hidden'), 'true');
    write();
    await waitUntil('the first words', async () => (await answer(app).textContent())!.includes('Working on it'));
    assert.equal(await send(app).textContent(), 'Stop');
    const asked = server.chats[count]!;
    // what main sends the window from here on
    await app.app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents;
      const g = globalThis as unknown as { __aiEvents: unknown[] };
      g.__aiEvents = [];
      const sendOn = contents.send.bind(contents);
      contents.send = (channel: string, ...args: unknown[]) => {
        if (channel === 'app:event' && args[0] === 'ai') g.__aiEvents.push(args[1]);
        sendOn(channel, ...args);
      };
    });
    await send(app).click();
    // (Electron's net.fetch closes its request only through the signal: openai.ts, withSignal)
    await waitUntil('the connection closed', () => asked.isClosed, 2_000);
    await waitUntil('Stopped', async () => (await app.page.getByTestId('ai-end').last().textContent()) === 'Stopped.');
    assert.equal(await send(app).textContent(), 'Send');
    const tools = await app.page.getByTestId('ai-tool').count();
    // a call main had already sent when Stop was pressed arrives now: the line that shows it, and the
    // request to the window that would carry it out
    const late = await app.app.evaluate(({ BrowserWindow }) => {
      const events = (globalThis as unknown as { __aiEvents: Array<{ type: string; turn: string }> }).__aiEvents;
      const turn = events.find((e) => e.type === 'end')!.turn;
      const contents = BrowserWindow.getAllWindows()[0]!.webContents;
      contents.send('app:event', 'ai', { type: 'tool', turn, call: { id: 'call-late', name: 'edit_buffer', args: { file: 'main.tex' } } });
      contents.send('app:event', 'assistant-request', { nonce: 'call-late', review: false, op: 'edit', file: 'main.tex', version: 0, edits: [{ old: 'teh club', new: 'the club' }], sideBar: { turn, own: true } });
      return turn;
    });
    assert.ok(late);
    await sleep(700);
    assert.equal(await text(app), MAIN);
    assert.equal(await app.page.getByTestId('ai-tool').count(), tools);
  });

  test('an event that cannot be read ends the answer, and its connection is closed', async () => {
    const app = a!;
    await app.page.getByTestId('ai-new').click();
    const count = server.chats.length;
    // (the stream is left open: only TeXforge can close it)
    server.replies.push((res) => void res.write('data: {"choices": [\n\n'));
    await say(app, 'Say something.');
    await waitUntil('the request', () => server.chats.length > count);
    await waitUntil('the connection closed', () => server.chats[count]!.isClosed, 2_000);
    await waitUntil('the reason', async () => (await app.page.getByTestId('ai-end').last().textContent())!.includes('sent something TeXforge cannot read'));
    assert.equal(await send(app).textContent(), 'Send');
  });

  test('the same edit through the stand-in program and the real link', async () => {
    const app = a!;
    await app.page.getByTestId('ai-model').click();
    const opus = app.page.getByTestId('ai-menu-claude-code').locator('[data-model="claude-opus-5-5"]');
    await opus.click();
    await waitUntil('the button', async () => (await app.page.getByTestId('ai-model').textContent()) === 'Opus 5.5▾');
    assert.match((await app.page.getByTestId('ai-where').textContent())!, /Anthropic, through Claude Code$/);
    await waitUntil('the choice saved', async () => (await savedAi(userData))['backend'] === 'claude-code' && (await savedClaudeModel(userData)) === 'claude-opus-5-5');
    await app.page.getByTestId('ai-new').click();
    const chats = server.chats.length;
    await say(app, 'Fix the typo !edit');
    await answered(app, 'Done: {');
    assert.equal(await text(app), MAIN.replace('teh', 'the'));
    assert.equal(await app.page.getByTestId('ai-tool').textContent(), 'Edited main.tex, line 4Show');
    assert.equal(server.chats.length, chats, 'the server is not asked');
    assert.ok(toolServers(proj).length > 0, 'the server of the tools runs');

    const log = await noted();
    const run = log.find((e) => (e['args'] as string[] | undefined)?.includes('--system-prompt'))!;
    assert.equal((run['args'] as string[])[(run['args'] as string[]).indexOf('--model') + 1], 'claude-opus-5-5');
    assert.ok(!(run['args'] as string[]).includes('--effort'), 'the model’s own effort');
    assert.equal(path.basename(run['cwd'] as string), `texforge-claude-${app.mainPid}`, 'a folder of this TeXforge’s own');
    const { server: config } = log.find((e) => e['server'])!;
    if (process.platform === 'darwin') {
      // on a Mac nc passes the lines on: no second TeXforge is started
      assert.equal(config.command, '/usr/bin/nc');
      assert.equal(config.args[0], '-U');
      assert.match(config.args[1], /\/mcp\.sock$/);
      assert.equal(config.args.length, 2);
      assert.deepEqual(config.env, {});
    } else {
      assert.match(config.command, /Electron|TeXforge/);
      assert.ok(config.args.includes('--connect'));
      assert.equal(config.env.TEXFORGE_MCP, '1');
    }
    const relay = log.find((e) => e['relay'])!['relay'] as number;
    assert.ok(alive(relay), 'the link runs while the conversation is open');
    assert.deepEqual(log.find((e) => e['tools'])!['tools'], TOOL_NAMES);
    assert.ok(!log.find((e) => e['tool'])!['answer'].isError);
    assert.deepEqual(log.filter((e) => e['stray'] !== undefined || e['relayFailed']), [], 'nothing but MCP on the link’s output');

    await undo(app);
    await waitUntil('undone', async () => (await text(app)) === MAIN);
  });

  test('a warning about a limit of the plan stands above the input, until an answer brings another status', async () => {
    const app = a!;
    const line = app.page.getByTestId('ai-limit');
    assert.equal(await line.isVisible(), false);
    await say(app, 'How long is it? !warn');
    await answered(app, 'Hello wörld.');
    assert.match((await line.textContent())!, /^82% of your weekly Claude limit is used\. It resets on \w+, \d+ \w+, at \d\d:\d\d\.$/);
    assert.match((await app.page.getByTestId('ai-announcer').textContent())!, /82% of your weekly Claude limit/);
    await app.page.getByTestId('ai-new').click();
    assert.equal(await line.isVisible(), true, 'it belongs to the account, not to the conversation');
    await say(app, 'And now?');
    await answered(app, 'Hello wörld.');
    assert.equal(await line.isVisible(), false);
  });

  test('closing the window leaves no process, socket or folder', async () => {
    const app = a!;
    // the side bar's width and the switch, for the next test
    await app.page.getByTestId('ai-edge').focus();
    for (let i = 0; i < 3; i++) await app.page.keyboard.press('ArrowLeft');
    await waitUntil('the width saved', async () => (JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as { ui: { aiBarWidth: number } }).ui.aiBarWidth === 370);
    await waitUntil('the switch kept with the project', async () => /"ai":\s*\{\s*"style":\s*"apa7"/.test(await readFile(path.join(userData, 'project-view.json'), 'utf8')));
    // an answer is running as the window closes
    await say(app, 'Wait !slow');
    await waitUntil('the first words', async () => (await answer(app).textContent())!.includes('Working on it'));
    await app.clickMenu('save-all');
    // the socket's folder went as soon as the program had connected (live-mcp.ts)
    const socket = (await noted()).find((e) => e['server'])!['server'].args.at(-1) as string;
    assert.equal(existsSync(path.dirname(socket)), false, 'the tools’ folder is gone once the program has connected');
    await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close()).catch(() => undefined);
    await waitUntil('the app has quit', () => !alive(app.mainPid!), 30_000);

    const log = await noted();
    const pids = new Set(log.flatMap((e) => [e['pid'], e['relay']]).filter((p): p is number => typeof p === 'number'));
    assert.ok(pids.size >= 3);
    await waitUntil('every process ended', () => [...pids].every((p) => !alive(p)), 10_000);
    for (const e of log) {
      if (e['cwd']) assert.equal(existsSync(e['cwd'] as string), false, `${e['cwd']} is left`);
      if (!e['server']) continue;
      const used = e['server'].args.at(-1) as string;
      assert.equal(existsSync(used), false, `${used} is left`);
      assert.equal(existsSync(path.dirname(used)), false, `${path.dirname(used)} is left`);
    }
    await waitUntil('no helper of the app left', () => strays(userData).length === 0, 10_000);
    await waitUntil('no server of the tools left', () => toolServers(proj).length === 0, 10_000);
    const left = (await readdir(os.tmpdir())).filter((n) => /^texforge-(ai|claude|mcp-app)\b/.test(n) && !tempBefore.has(n) && n !== path.basename(tmp));
    assert.deepEqual(left, []);
  });

  test('its width, whether it is open and APA 7th are as they were when the project is opened again', async () => {
    await a!.close().catch(() => undefined);
    a = await launch(userData);
    const app = a;
    assert.equal(await app.page.getByTestId('ai-side-bar').count(), 0, 'no bar without a project');
    await openProject(app, proj);
    const bar = app.page.getByTestId('ai-side-bar');
    await bar.waitFor();
    assert.equal(Math.round((await bar.boundingBox())!.width), 370);
    await waitUntil('APA 7th on', async () => (await app.page.getByTestId('ai-apa7').getAttribute('aria-checked')) === 'true');
    await waitUntil('the check mark', async () => (await app.menuItem('toggle-ai-bar'))!.checked);
    assert.notEqual(await focused(app), 'ai-input', 'opening a project does not take the cursor');

    // a new project, in a window of its own, starts with the switch off
    await app.path('open-folder', other);
    await app.clickMenu('open-folder');
    await waitUntil('the second window', () => app.app.windows().length === 2);
    const second = app.app.windows().find((w) => w !== app.page)!;
    await second.getByTestId('ai-side-bar').waitFor({ timeout: 60_000 });
    await waitUntil('its file', async () => (await probe(second, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
    await sleep(500);
    assert.equal(await second.getByTestId('ai-apa7').getAttribute('aria-checked'), 'false');
    assert.equal(await app.page.getByTestId('ai-apa7').getAttribute('aria-checked'), 'true');
  });
});

// ---------------------------------------------------------------- the AI Side Bar part of Settings

/** Settings at its AI Side Bar part. */
async function openSettings(app: App): Promise<Page> {
  await app.clickMenu('open-settings');
  const settingsPage = (): Page | undefined => app.app.windows().find((w) => !w.isClosed() && w.url().endsWith('/settings.html'));
  await waitUntil('Settings', () => settingsPage() !== undefined, 15_000);
  const s = settingsPage()!;
  await s.getByTestId('section-tab-ai').click();
  return s;
}

const savedAi = async (userData: string): Promise<Record<string, unknown>> => (JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as { ai: Record<string, unknown> }).ai;
/** The model or the level of effort saved for the entry `id`, '' where there is none. */
const savedFor = async (userData: string, field: 'models' | 'efforts', id: string): Promise<unknown> => ((await savedAi(userData))[field] as Record<string, unknown> | undefined)?.[id] ?? '';
const savedModel = (userData: string, id: string): Promise<unknown> => savedFor(userData, 'models', id);
/** The entry `id` of the saved list, once the file has one. */
const savedEntry = async (userData: string, id: string): Promise<Record<string, unknown> | undefined> => ((await savedAi(userData))['backends'] as Array<Record<string, unknown>> | undefined)?.find((b) => b['id'] === id);

/** The row of the entry `id` in Settings, its settings unfolded. */
async function unfolded(s: Page, id: string): Promise<Locator> {
  const entry = s.getByTestId(`ai-entry-${id}`);
  await entry.getByTestId('ai-settings').click();
  await entry.getByTestId('ai-details').waitFor();
  return entry;
}

const closeSettings = (app: App): Promise<void> => app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/settings.html'))!.close());

describe('the AI Side Bar part of Settings', { skip: PICTURES !== '' }, () => {
  test('what is being typed is written when the window is closed by its red button', async () => {
    const userData = path.join(tmp, 'settings-close');
    const app = await launch(userData, settings({ ai: { model: 'tiny-chat' } }));
    try {
      let s = await openSettings(app);
      await (await unfolded(s, 'openai')).getByTestId('setting-ai.model').fill('typed-then-closed');
      // as the red button does
      await closeSettings(app);
      await waitUntil('the model written', async () => (await savedModel(userData, 'openai')) === 'typed-then-closed');
      s = await openSettings(app);
      await (await unfolded(s, 'openai')).getByTestId('setting-ai.address').fill('http://127.0.0.1:9/v1');
      await closeSettings(app);
      await waitUntil('the address written', async () => (await savedEntry(userData, 'openai'))?.['address'] === 'http://127.0.0.1:9/v1');
      s = await openSettings(app);
      await (await unfolded(s, 'claude-code')).getByTestId('setting-ai.path').fill('/typed/then/closed');
      await closeSettings(app);
      await waitUntil('the path written', async () => (await savedEntry(userData, 'claude-code'))?.['path'] === '/typed/then/closed');
    } finally {
      await app.close().catch(() => undefined);
    }
  });

  // main waits for the write of settings.json before the app quits (main.ts, holdQuit)
  test('what is being typed is written when TeXforge quits', async () => {
    const userData = path.join(tmp, 'settings-quit');
    const app = await launch(userData, settings({ ai: { model: 'tiny-chat' } }));
    try {
      const s = await openSettings(app);
      await (await unfolded(s, 'openai')).getByTestId('setting-ai.address').fill('http://127.0.0.1:9/v1');
      await app.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
      await waitUntil('the app has quit', () => !alive(app.mainPid!), 30_000);
      assert.equal((await savedEntry(userData, 'openai'))?.['address'], 'http://127.0.0.1:9/v1');
    } finally {
      await app.close().catch(() => undefined);
    }
  });

  test('Check’s result is in view, Remove is off with a refused address, and Copy Command follows Check', async () => {
    const userData = path.join(tmp, 'settings-check');
    // nothing answers on port 9
    const app = await launch(userData, settings({ ai: { address: 'http://127.0.0.1:9/v1' } }), { FAKE_CLAUDE_AUTH: 'out' });
    try {
      const s = await openSettings(app);
      const local = await unfolded(s, 'openai');
      await local.getByTestId('ai-check').click();
      const result = local.getByTestId('ai-check-status');
      await waitUntil('the result', async () => (await result.textContent())!.includes('does not answer'));
      // (main ends above the footer: a result below its end is not seen, although in the window)
      const below = await result.evaluate((el) => el.getBoundingClientRect().bottom - el.closest('main')!.getBoundingClientRect().bottom);
      assert.ok(below <= 0.5, `${below} px of the result lie below the part of the window that shows it`);

      const remove = local.getByTestId('ai-key-remove');
      await local.getByTestId('ai-key').fill('a-test-key');
      await local.getByTestId('ai-key-save').click();
      await waitUntil('Remove usable', async () => (await remove.getAttribute('aria-disabled')) === 'false');
      await local.getByTestId('setting-ai.address').fill('http://example.com/v1');
      await local.getByTestId('setting-ai.address').press('Enter');
      await waitUntil('the address refused', () => local.getByTestId('error-ai.address').isVisible());
      assert.equal(await remove.getAttribute('aria-disabled'), 'true');
      await local.getByTestId('setting-ai.address').press('Escape');

      const claude = await unfolded(s, 'claude-code');
      await claude.getByTestId('ai-check').click();
      await waitUntil('signed out', () => claude.getByTestId('ai-claude-command').isVisible());
      await claude.getByTestId('ai-check').focus();
      await s.keyboard.press('Tab');
      assert.equal(await s.evaluate(() => (document.activeElement as HTMLElement).dataset['testid']), 'ai-claude-copy');
    } finally {
      await app.close().catch(() => undefined);
    }
  });
});

// ---------------------------------------------------------------- several backends at once

/** A stand-in for a server of Anthropic's Messages API, with one model that takes levels of effort. */
class ClaudeServer {
  url = '';
  readonly requests: Array<{ url: string; headers: IncomingHttpHeaders; body: any }> = [];
  /** What the next messages are answered with. */
  readonly answers: string[] = [];
  readonly #server = http.createServer((req, res) => void this.#answer(req, res));

  async listen(): Promise<void> {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
    this.url = `http://127.0.0.1:${(this.#server.address() as { port: number }).port}`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((done) => this.#server.close(done));
  }

  get messages(): ClaudeServer['requests'] {
    return this.requests.filter((r) => r.url === '/v1/messages');
  }

  async #answer(req: http.IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = '';
    req.setEncoding('utf8');
    for await (const piece of req) raw += piece as string;
    this.requests.push({ url: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : null });
    if (req.url?.startsWith('/v1/models')) {
      const level = { supported: true };
      const capabilities = { effort: { supported: true, low: level, medium: level, high: level }, thinking: { types: { adaptive: level } } };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'claude-test-1', display_name: 'Claude Test 1', capabilities }], has_more: false }));
      return;
    }
    const events = [
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: this.answers.shift() ?? 'The test has nothing to answer.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  }
}

const entry = (id: string, kind: 'claude-code' | 'openai' | 'claude', more: Record<string, unknown> = {}): Record<string, unknown> => ({ id, kind, on: true, name: '', address: '', omlx: false, path: '', ...more });

/** A project of its own, the bar open, and a settings file that has the list. */
async function withList(name: string, ai: Record<string, unknown>): Promise<{ a: App; userData: string; project: string }> {
  const project = path.join(tmp, name, 'paper');
  const userData = path.join(tmp, name, 'user-data');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'main.tex'), MAIN);
  const a = await launch(userData, { ...settings({ ui: { aiBar: true } }), ai });
  await openProject(a, project);
  return { a, userData, project };
}

/** The words of the last request's last message to an OpenAI server. */
const lastWords = (chats: Asked[]): string => String(chats.at(-1)!.body.messages.at(-1).content);

async function choose(a: App, id: string, model: string, label: string): Promise<void> {
  await a.page.getByTestId('ai-model').click();
  await a.page.getByTestId(`ai-menu-${id}`).locator(`[data-model="${model}"]`).click();
  await labelled(a, label);
}

async function ask(a: App, words: string, reply: string): Promise<void> {
  await say(a, words);
  await answered(a, reply);
}

describe('several backends at once', { skip: PICTURES !== '' }, () => {
  test('Claude Code, two servers and a Claude server in one menu; a message to each in one conversation, the later ones told what was said', async (t) => {
    const second = new ModelServer();
    second.models = [{ id: 'other-chat', loaded: false }];
    const claude = new ClaudeServer();
    await second.listen();
    await claude.listen();
    t.after(() => Promise.all([second.close(), claude.close()]));
    const { a } = await withList('several', {
      backends: [
        entry('claude-code', 'claude-code', { path: path.join(bin, 'claude') }),
        entry('omlx', 'openai', { on: false, omlx: true }),
        entry('openai-1', 'openai', { address: server.url }),
        entry('openai-2', 'openai', { name: '집 서버', address: second.url }),
        entry('claude-1', 'claude', { address: claude.url }),
      ],
      backend: '',
    });
    try {
      const p = a.page;
      await labelled(a, 'Choose a Model'); // nobody answers until a model is chosen
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 4);
      assert.deepEqual(await p.locator('.ai-menu-title').allTextContents(), ['Runs the Claude Code program', `${hostOf()}On this Mac`, '집 서버On this Mac', `${hostOf(claude.url)}On this Mac`]);
      await input(a).press('Escape');

      await choose(a, 'openai-1', 'tiny-chat', 'tiny-chat');
      server.replies.push(says('One.'));
      await ask(a, 'First question', 'One.');

      await choose(a, 'openai-2', 'other-chat', 'other-chat');
      second.replies.push(says('Two.'));
      await ask(a, 'Second question', 'Two.');
      assert.ok(lastWords(second.chats).includes('<earlier>\nUser: First question\nAssistant: One.\n</earlier>\n'), lastWords(second.chats));

      // a Claude endpoint, whose model takes levels of effort
      await choose(a, 'claude-1', 'claude-test-1', 'Claude Test 1');
      await p.getByTestId('ai-effort').click();
      await p.getByTestId('ai-effort-level').filter({ hasText: 'High' }).click();
      claude.answers.push('Three.');
      await ask(a, 'Third question', 'Three.');
      const sent = claude.messages.at(-1)!;
      assert.equal(sent.body.model, 'claude-test-1');
      assert.deepEqual(sent.body.output_config, { effort: 'high' });
      assert.equal(sent.headers['x-api-key'], undefined, 'no key was saved');
      assert.match(sent.body.messages[0].content[0].text, /User: First question\nAssistant: One\.\nUser: Second question\nAssistant: Two\./);

      const from = (await noted()).length;
      await choose(a, 'claude-code', 'claude-opus-5-5', 'Opus 5.5');
      await ask(a, 'Fourth question', 'Hello wörld.');
      const given = String((await noted()).slice(from).find((e) => e['message'])!['message'].message.content[0].text);
      assert.ok(given.includes('User: Third question\nAssistant: Three.\n</earlier>\n'), given);

      // back to the first server, which is told what was said since it was asked
      await choose(a, 'openai-1', 'tiny-chat', 'tiny-chat');
      server.replies.push(says('Five.'));
      await ask(a, 'Fifth question', 'Five.');
      assert.ok(lastWords(server.chats).includes('User: Fourth question\nAssistant: Hello wörld.\n</earlier>\n'), lastWords(server.chats));
      assert.equal(server.chats.at(-1)!.headers['authorization'], undefined);
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('an endpoint added in Settings, named, given a key, checked and turned off; the open side bar follows; after a new start it is there; removed after a question', async (t) => {
    const second = new ModelServer();
    second.models = [{ id: 'other-chat', loaded: false }];
    await second.listen();
    t.after(() => second.close());
    const { a, userData, project } = await withList('added', { backends: [entry('claude-code', 'claude-code', { path: path.join(bin, 'claude') }), entry('openai-1', 'openai', { address: server.url })], backend: 'openai-1', models: { 'openai-1': 'tiny-chat' } });
    const host = new URL(second.url).host;
    try {
      const p = a.page;
      const s = await openSettings(a);
      await s.getByTestId('ai-add').click();
      assert.deepEqual(await s.getByRole('menuitem').allTextContents(), ['Claude Code on This Computer', 'oMLX on This Mac', 'OpenAI Endpoint', 'Claude Endpoint']);
      assert.equal(await s.getByTestId('ai-add-claude-code').getAttribute('aria-disabled'), 'true', 'Claude Code is there once');
      await s.getByTestId('ai-add-openai').click();
      const added = s.getByTestId('ai-entry-openai-2');
      await waitUntil('the keyboard in the name', () => added.getByTestId('setting-ai.name').evaluate((el) => el === document.activeElement));
      await s.keyboard.type('Lab');
      await s.keyboard.press('Tab');
      await s.keyboard.type(second.url);
      await s.keyboard.press('Tab');
      await s.keyboard.type('made-up-key');
      await s.keyboard.press('Enter');
      await waitUntil('the key saved', async () => (await added.getByTestId('ai-key-status').textContent()) === 'A key is saved for this server.');
      await added.getByTestId('ai-check').click();
      await waitUntil('the models', async () => (await added.getByTestId('ai-check-status').textContent()) === '1 model.');
      assert.ok(second.requests.length > 0 && second.requests.every((r) => r.headers['authorization'] === 'Bearer made-up-key'));
      await added.getByTestId('ai-model-list').selectOption('other-chat');
      await waitUntil('saved', async () => (await savedModel(userData, 'openai-2')) === 'other-chat' && (await savedEntry(userData, 'openai-2'))?.['name'] === 'Lab');
      assert.ok(!(await readFile(path.join(userData, 'settings.json'), 'utf8')).includes('made-up-key'));

      // the open window has it
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 3);
      assert.equal((await p.locator('.ai-menu-title').allTextContents()).at(-1), 'LabOn this Mac');
      await starOf(p, 'openai-2', 'other-chat').click();
      await p.getByTestId('ai-menu-openai-2').locator('[data-model="other-chat"]').click();
      await labelled(a, 'other-chat');
      await added.getByTestId('ai-in-use').waitFor();

      // off: it leaves the menu, and its favorite says so
      await added.getByTestId('ai-on').click();
      await labelled(a, 'Choose a Model');
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 2);
      assert.equal(await p.getByTestId('ai-menu-openai-2').count(), 0);
      assert.deepEqual(await favoritesShown(p), ['other-chat | Off (dim: Turned off in Settings.)']);
      await input(a).press('Escape');
      await added.getByTestId('ai-on').click();
      await labelled(a, 'other-chat');

      // Remove asks first; Cancel, the default, keeps it
      await added.getByTestId('ai-remove').click();
      await waitUntil('asked', async () => (await a.prompts()).some((q) => q.purpose === 'ai-remove'));
      const [asked] = (await a.prompts()).filter((q) => q.purpose === 'ai-remove');
      assert.deepEqual([asked!.message, asked!.detail, asked!.buttons, asked!.defaultId], ['Remove Lab from the list?', `This removes the entry, the key saved for ${host}, and its favorite model.`, ['Remove', 'Cancel'], 1]);
      await sleep(300);
      assert.equal(await added.count(), 1);
    } finally {
      await a.close().catch(() => undefined);
    }

    // after a new start (headless, keys are kept only in memory)
    const again = await launch(userData);
    try {
      await openProject(again, project);
      const p = again.page;
      await labelled(again, 'other-chat');
      const s = await openSettings(again);
      const added = await unfolded(s, 'openai-2');
      assert.deepEqual(await Promise.all(['setting-ai.name', 'setting-ai.address', 'setting-ai.model'].map((id) => added.getByTestId(id).inputValue())), ['Lab', second.url, 'other-chat']);
      await again.answer('ai-remove', 0);
      await added.getByTestId('ai-remove').click();
      await waitUntil('gone', async () => (await s.getByTestId('ai-entry-openai-2').count()) === 0);
      assert.equal((await again.prompts()).at(-1)!.detail, 'This removes the entry and its favorite model.');
      await waitUntil('written', async () => (await savedEntry(userData, 'openai-2')) === undefined && (await savedFavorites(userData)).length === 0);
      await labelled(again, 'Choose a Model');
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 2);
      assert.equal(await p.getByTestId('ai-menu-openai-2').count(), 0);
      assert.equal(await p.getByTestId('ai-menu-favorites').count(), 0);
    } finally {
      await again.close().catch(() => undefined);
    }
  });

  test('the APA 7th switch hidden in Settings: no style is sent; shown again, the project’s own choice is back', async () => {
    const { a } = await withList('apa', { backends: [entry('openai-1', 'openai', { address: server.url })], backend: 'openai-1', models: { 'openai-1': 'tiny-chat' } });
    try {
      const apa = a.page.getByTestId('ai-apa7');
      await apa.click();
      server.replies.push(says('With it.'));
      await ask(a, 'One', 'With it.');
      assert.ok(lastWords(server.chats).includes('<style name="APA 7th">'));

      const s = await openSettings(a);
      await s.getByTestId('setting-ai.apa7Switch').click();
      await waitUntil('the switch gone', async () => !(await apa.isVisible()));
      server.replies.push(says('Without it.'));
      await ask(a, 'Two', 'Without it.');
      // (the system prompt names the block itself, so the messages of the user are what is looked at)
      assert.ok(!server.chats.at(-1)!.body.messages.some((m: { role: string; content: string }) => m.role === 'user' && m.content.includes('<style')));

      await s.getByTestId('setting-ai.apa7Switch').click();
      await waitUntil('the switch back', () => apa.isVisible());
      assert.equal(await apa.getAttribute('aria-checked'), 'true');
      server.replies.push(says('With it again.'));
      await ask(a, 'Three', 'With it again.');
      assert.ok(lastWords(server.chats).includes('<style name="APA 7th">'));
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('a settings file from before the list opens as it was', async () => {
    const { a } = await withProject('upgrade', { backend: 'openai', model: 'tiny-chat', claudeModel: 'claude-opus-4-6', claudeEffort: 'high' }, {}, { aiBar: true });
    try {
      await labelled(a, 'tiny-chat');
      const s = await openSettings(a);
      assert.deepEqual(await s.locator('.ai-entry > .row .label').allTextContents(), ['Claude Code', hostOf()]);
      assert.deepEqual(await s.getByTestId('ai-on').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).checked)), [true, true]);
      await s.getByTestId('ai-entry-openai').getByTestId('ai-in-use').waitFor();
      const claude = await unfolded(s, 'claude-code');
      await waitUntil('its model', async () => (await claude.getByTestId('setting-ai.model').inputValue()) === 'claude-opus-4-6');
      assert.equal(await claude.getByTestId('setting-ai.effort').inputValue(), 'high');
      const local = await unfolded(s, 'openai');
      assert.deepEqual(await Promise.all(['setting-ai.address', 'setting-ai.model'].map((id) => local.getByTestId(id).inputValue())), [server.url, 'tiny-chat']);
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  // the help's steps for oMLX, Claude Code and a Claude endpoint, as they stand
  test('a model chosen in Settings while nobody answers makes its entry answer; the menu and Settings changed at once are both kept', async (t) => {
    const omlx = new ModelServer(); // oMLX's stand-in, named in an oMLX settings file of the run's own HOME
    const paid = new ClaudeServer();
    omlx.models = [{ id: 'Qwen3.5-35B-A3B-4bit', loaded: true }];
    await omlx.listen();
    await paid.listen();
    await mkdir(path.join(home, '.omlx'), { recursive: true });
    await writeFile(path.join(home, '.omlx', 'settings.json'), JSON.stringify({ server: { host: '127.0.0.1', port: Number(new URL(omlx.url).port) } }));
    t.after(() => Promise.all([omlx.close(), paid.close(), rm(path.join(home, '.omlx'), { recursive: true, force: true })]));
    const { a, userData } = await withList('steps', { backends: [entry('claude-code', 'claude-code', { path: path.join(bin, 'claude') }), entry('omlx', 'openai', { omlx: true, on: false })], backend: '' });
    try {
      const p = a.page;
      await labelled(a, 'Choose a Model');
      const s = await openSettings(a);

      await s.getByTestId('ai-entry-omlx').getByTestId('ai-on').click();
      const local = await unfolded(s, 'omlx');
      assert.equal(await local.getByTestId('ai-omlx-found').textContent(), `Address found: ${omlx.url}`);
      assert.equal(await local.getByTestId('ai-in-use').isVisible(), false, 'nobody answers without a model');
      await local.getByTestId('ai-check').click();
      await waitUntil('its models', async () => (await local.getByTestId('ai-check-status').textContent()) === '1 model.');
      await local.getByTestId('ai-model-list').selectOption('Qwen3.5-35B-A3B-4bit');
      await labelled(a, 'Qwen3.5-35B-A3B-4bit');
      await local.getByTestId('ai-in-use').waitFor();
      await waitUntil('oMLX answers, saved', async () => (await savedAi(userData))['backend'] === 'omlx');

      const program = await unfolded(s, 'claude-code');
      await program.getByTestId('ai-check').click();
      await waitUntil('signed in', async () => (await program.getByTestId('ai-check-status').textContent()) === 'Claude Code is installed and signed in.');
      await choose(a, 'claude-code', 'claude-opus-5-5', 'Opus 5.5');
      await program.getByTestId('ai-in-use').waitFor();

      await s.getByTestId('ai-add').click();
      await s.getByTestId('ai-add-claude').click();
      const added = s.getByTestId('ai-entry-claude-1');
      await added.getByTestId('setting-ai.address').fill(paid.url);
      await added.getByTestId('setting-ai.address').press('Enter');
      await waitUntil('the address saved', async () => !!(await savedEntry(userData, 'claude-1'))?.['address']);
      await added.getByTestId('ai-key').fill('made-up-key');
      await added.getByTestId('ai-key').press('Enter');
      await waitUntil('the key saved', async () => (await added.getByTestId('ai-key-status').textContent()) === 'A key is saved for this server.');
      await added.getByTestId('ai-check').click();
      await waitUntil('its model', async () => (await added.getByTestId('ai-check-status').textContent()) === '1 model.');
      await added.getByTestId('ai-model-list').selectOption('claude-test-1');
      await waitUntil('saved', async () => (await savedModel(userData, 'claude-1')) === 'claude-test-1');
      assert.equal((await savedAi(userData))['backend'], 'claude-code', 'somebody answers already: the model only');

      // a model chosen in the menu and a name typed in Settings, at once
      const name = added.getByTestId('setting-ai.name');
      await name.fill('Lab');
      await p.getByTestId('ai-model').click();
      const row = p.getByTestId('ai-menu-claude-1').locator('[data-model="claude-test-1"]');
      await row.waitFor();
      await Promise.all([row.click(), name.press('Enter')]);
      await waitUntil('both kept', async () => (await savedAi(userData))['backend'] === 'claude-1' && (await savedEntry(userData, 'claude-1'))?.['name'] === 'Lab');
      await labelled(a, 'Claude Test 1');
      await added.getByTestId('ai-in-use').waitFor();
      assert.equal(await name.inputValue(), 'Lab');
      await p.getByTestId('ai-model').click();
      await waitUntil('the name in the menu', async () => (await p.getByTestId('ai-menu-claude-1').locator('.ai-menu-title').textContent()) === 'LabOn this Mac');
    } finally {
      await a.close().catch(() => undefined);
    }
  });
});

// ---------------------------------------------------------------- the versions of Claude Code's models

/** The rows as they are named before the program has listed its models, and after. */
const NAMES = ['Claude Code’s choice', 'Fable', 'Opus', 'Sonnet'];
const VERSIONS = ['Claude Code’s choice (Opus 5.5)', 'Fable 5.2', 'Fable 5.1', 'Opus 5.5', 'Opus 4.8', 'Opus 4.6', 'Sonnet 5.5'];
/** How often the stand-in has been asked for its models. */
const asked = async (): Promise<number> => (await noted()).filter((e) => e['control']).length;
const savedClaudeModel = (userData: string): Promise<unknown> => savedModel(userData, 'claude-code');

/** A project with one document, in a window of its own. */
async function withProject(name: string, ai: Record<string, unknown>, env: Record<string, string> = {}, ui: Record<string, unknown> = {}, args: string[] = []): Promise<{ a: App; userData: string }> {
  const dir = path.join(tmp, name);
  const project = path.join(dir, 'paper');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'main.tex'), MAIN);
  const userData = await dataFor(project);
  const a = await launch(userData, settings({ ai: { backend: 'claude-code', ...ai }, ui }), env, args);
  await openProject(a, project);
  return { a, userData };
}

/** The stand-in's starts since the note `from`, each by its first argument. */
const startsSince = async (from: number): Promise<string[]> => (await noted()).slice(from).flatMap((e) => (e['args'] ? [(e['args'] as string[])[0]!] : []));
/** What a look starts: the check's two runs, and the one that asks for the models. */
const LOOK = ['--help', 'auth', '-p'];
/** The side bar's button says `label`. */
const labelled = (a: App, label: string): Promise<void> => waitUntil(`the button says ${label}`, async () => (await a.page.getByTestId('ai-model').textContent()) === `${label}▾`, 15_000);

describe('the versions of Claude Code’s models', { skip: PICTURES !== '' }, () => {
  test('the side bar shown with Claude Code names the version on its button, without the menu, asking once', async () => {
    const from = (await noted()).length;
    const { a, userData } = await withProject('versions-bar', { claudeModel: '' });
    try {
      assert.deepEqual(await startsSince(from), [], 'the project open and the bar closed: nothing runs');
      await a.clickMenu('toggle-ai-bar');
      await labelled(a, VERSIONS[0]!);
      assert.deepEqual(await startsSince(from), LOOK);
      // all of it is read on the button, at the usual width of the bar
      assert.ok(await a.page.locator('.ai-model-name').evaluate((el) => el.scrollWidth <= el.clientWidth), 'the version is cut off');
      await a.clickMenu('toggle-ai-bar');
      await a.clickMenu('toggle-ai-bar');
      await sleep(500);
      assert.deepEqual(await startsSince(from), LOOK, 'shown again: nothing more runs');
      const s = await openSettings(a);
      const claude = await unfolded(s, 'claude-code');
      await waitUntil('the versions in Settings, without Check', async () => (await claude.getByTestId('setting-ai.model').locator('option').allTextContents()).join() === VERSIONS.join());
      await sleep(300);
      assert.deepEqual(await startsSince(from), LOOK);
      assert.deepEqual((await noted()).slice(from).filter((e) => e['message']), [], 'nothing was sent to a model');
      assert.equal(await savedClaudeModel(userData), '');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('open when the project is, the bar asks only once the typesetting has been asked for', async () => {
    const from = (await noted()).length;
    const project = path.join(tmp, 'versions-start', 'paper');
    await mkdir(project, { recursive: true });
    await writeFile(path.join(project, 'main.tex'), MAIN);
    const a = await launch(await dataFor(project), settings({ ai: { backend: 'claude-code' }, ui: { aiBar: true } }));
    try {
      // the window is given its view late, so that all that comes after it waits, the typesetting too
      await a.app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...x: unknown[]) => unknown> })._invokeHandlers;
        const view = handlers.get('project-tools:session-view')!;
        handlers.set('project-tools:session-view', async (...args) => {
          await new Promise((r) => setTimeout(r, 1500));
          return view(...args);
        });
        const g = globalThis as unknown as { looks: number[] };
        g.looks = [];
        ipcMain.on('ai:look', () => g.looks.push(Date.now()));
      });
      await openProject(a, project);
      await labelled(a, VERSIONS[0]!);
      const looks = await a.app.evaluate(() => (globalThis as unknown as { looks: number[] }).looks);
      const typeset = await a.page.evaluate(() => (window as unknown as { __tf: { log: Array<{ dir: string; type: string; at: number }> } }).__tf.log.find((e) => e.dir === 'out' && e.type === 'open')!.at);
      assert.equal(looks.length, 1);
      assert.ok(looks[0]! > typeset - 100, `the look came ${Math.round(typeset - looks[0]!)} ms before the typesetting was asked for`);
      assert.deepEqual(await startsSince(from), LOOK);
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  // the AI panel on, but not seen: nothing runs until it is (renderer/ai/dock.ts, panels.ts `panelSeen`)
  test('behind another tab in its place, the bar asks nothing until that tab gives way; then once', async () => {
    const from = (await noted()).length;
    // AI and the Outline in the right side bar's top place, the Outline in front
    const panelPlaces = { files: 'left-top', outline: 'right-top', problems: 'left-top', search: 'left-top', notes: 'left-top', ai: 'right-top' };
    const { a } = await withProject('versions-tab', {}, {}, { aiBar: true, panelPlaces, aiInFront: false, frontPanels: { 'right-top': 'outline' } });
    try {
      await settledAfter(a, -1); // the window is ready: it has asked for its typesetting
      await sleep(1500);
      assert.equal(await a.page.getByTestId('ai-side-bar').isVisible(), false, 'the Outline is in front');
      assert.deepEqual(await startsSince(from), [], 'not seen: nothing runs');
      await a.page.getByTestId('sidebar-tab-ai').click();
      await labelled(a, VERSIONS[0]!);
      assert.deepEqual(await startsSince(from), LOOK);
      await a.page.getByTestId('sidebar-tab-outline').click();
      await a.page.getByTestId('sidebar-tab-ai').click();
      await sleep(800);
      assert.deepEqual(await startsSince(from), LOOK, 'in front again: nothing more runs');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('in a side bar that is hidden, the bar asks nothing until the side bar is shown; then once', async () => {
    const from = (await noted()).length;
    const { a } = await withProject('versions-hidden', {}, {}, { aiBar: true, rightSidebar: false });
    try {
      await settledAfter(a, -1);
      await sleep(1500);
      assert.equal(await a.page.getByTestId('ai-side-bar').isVisible(), false, 'the right side bar is hidden');
      assert.deepEqual(await startsSince(from), [], 'not seen: nothing runs');
      await a.clickMenu('toggle-right-sidebar');
      await labelled(a, VERSIONS[0]!);
      assert.deepEqual(await startsSince(from), LOOK);
      await a.clickMenu('toggle-right-sidebar');
      await waitUntil('hidden again', async () => !(await a.page.getByTestId('ai-side-bar').isVisible()));
      await a.clickMenu('toggle-right-sidebar');
      await sleep(800);
      assert.deepEqual(await startsSince(from), LOOK, 'shown again: nothing more runs');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('a model server chosen: nothing is started until Claude Code answers, as a choice in another window makes it', async () => {
    const from = (await noted()).length;
    const { a } = await withProject('versions-server', { backend: 'openai' });
    try {
      await a.clickMenu('toggle-ai-bar');
      const s = await openSettings(a);
      await sleep(1000);
      assert.deepEqual(await startsSince(from), [], 'a model server: nothing runs');
      // main tells every window
      await a.page.evaluate(() => (window as unknown as { texforge: { settings: { set(patch: object): Promise<unknown> } } }).texforge.settings.set({ ai: { backend: 'claude-code' } }));
      await labelled(a, VERSIONS[0]!);
      await s.getByTestId('ai-entry-claude-code').getByTestId('ai-in-use').waitFor();
      await sleep(300);
      assert.deepEqual(await startsSince(from), LOOK, 'asked once, though the bar and the part both show it');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('the bar closed: Settings starts nothing until its AI Side Bar part is shown, and then names the versions', async () => {
    const from = (await noted()).length;
    const { a, userData } = await withProject('versions-settings', { claudeModel: '' }, { FAKE_CLAUDE_MODELS: 'slow:1500' });
    try {
      await a.clickMenu('open-settings');
      const settingsPage = (): Page | undefined => a.app.windows().find((w) => !w.isClosed() && w.url().endsWith('/settings.html'));
      await waitUntil('Settings', () => settingsPage() !== undefined, 15_000);
      const s = settingsPage()!;
      await s.getByTestId('section-tab-ai').waitFor();
      await sleep(1000);
      assert.deepEqual(await startsSince(from), [], 'another part shown: nothing runs');
      await s.getByTestId('section-tab-ai').click();
      const select = (await unfolded(s, 'claude-code')).getByTestId('setting-ai.model');
      const options = (): Promise<string[]> => select.locator('option').allTextContents();
      await waitUntil('the names', async () => (await options()).join() === NAMES.join());
      await select.locator('option').evaluateAll((els) => els.forEach((e, i) => ((e as HTMLElement & { was?: number }).was = i)));
      await waitUntil('the versions, without Check', async () => (await options()).join() === VERSIONS.join(), 15_000);
      assert.deepEqual(await select.locator('option').evaluateAll((els) => els.map((e) => (e as HTMLElement & { was?: number }).was ?? null)), [0, 1, 2, 3, null, null, null], 'the choices there stayed');
      assert.equal(await select.inputValue(), '');
      assert.deepEqual(await startsSince(from), LOOK);
      // and the button of the side bar, without its menu
      await a.clickMenu('toggle-ai-bar');
      await labelled(a, VERSIONS[0]!);
      await sleep(300);
      assert.deepEqual(await startsSince(from), LOOK);
      assert.equal(await savedClaudeModel(userData), '');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('the menu opened before the versions are in: it waits for them, and then the keyboard is on the model in use', async () => {
    const before = await asked();
    // the program takes some seconds to list its models; the model set is the short name of an older one
    const { a, userData } = await withProject('versions', { claudeModel: 'fable' }, { FAKE_CLAUDE_MODELS: 'slow:3500' });
    try {
      await a.clickMenu('toggle-ai-bar');
      const button = a.page.getByTestId('ai-model');
      assert.equal(await button.textContent(), 'Fable▾');
      await button.focus();
      await a.page.keyboard.press('Enter');
      const group = a.page.getByTestId('ai-menu-claude-code');
      const rows = group.getByTestId('ai-menu-model');
      const labels = (): Promise<string[]> => rows.locator('.ai-menu-label').allTextContents();
      const held = (): Promise<string> => a.page.evaluate(() => (document.activeElement as HTMLElement).textContent ?? '');
      await waitUntil('the server’s models', async () => (await a.page.getByTestId('ai-menu-openai').getByTestId('ai-menu-model').count()) === 2);
      assert.equal(await group.locator('.ai-menu-note').textContent(), 'Looking…');
      assert.equal(await rows.count(), 0, 'no names that would change under the pointer');
      await waitUntil('the versions', async () => (await rows.count()) === VERSIONS.length, 10_000);
      assert.deepEqual(await labels(), VERSIONS);
      // his short name is the row of the version it stands for, and the keyboard is on it
      assert.equal(await held(), '✓Fable 5.1');
      assert.equal(await rows.nth(2).getAttribute('aria-current'), 'true');
      assert.equal(await button.textContent(), 'Fable 5.1▾');
      assert.equal(await button.getAttribute('aria-label'), 'Model: Fable 5.1');
      // what VoiceOver calls the rows
      const cdp = await a.page.context().newCDPSession(a.page);
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      const spoken = nodes.filter((n) => !n.ignored && n.role?.value === 'menuitem').map((n) => String(n.name?.value));
      assert.deepEqual(spoken.filter((n) => /Claude|Fable|Opus|Sonnet/.test(n)), VERSIONS);
      assert.equal(await savedClaudeModel(userData), 'fable', 'the choice is as it was made');

      // a row chosen is saved by the model's full name, so that it stays at its version
      await rows.nth(1).click();
      await waitUntil('the choice saved', async () => (await savedClaudeModel(userData)) === 'claude-fable-5-2');
      await waitUntil('the button', async () => (await button.textContent()) === 'Fable 5.2▾');
      await button.click();
      await waitUntil('the menu', async () => (await rows.count()) === VERSIONS.length);
      assert.deepEqual(await labels(), VERSIONS);
      assert.equal(await rows.nth(1).getAttribute('aria-current'), 'true');
      await input(a).press('Escape');

      // Settings has the same, without asking again
      const s = await openSettings(a);
      const select = (await unfolded(s, 'claude-code')).getByTestId('setting-ai.model');
      await waitUntil('the versions in Settings', async () => (await select.locator('option').allTextContents()).join() === VERSIONS.join());
      assert.equal(await select.inputValue(), 'claude-fable-5-2');
      assert.equal(await asked(), before + 1, 'asked once');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('a program that lists no models: the names, no message; it is asked again when the menu opens', async () => {
    const before = await asked();
    const { a } = await withProject('versions-none', {}, { FAKE_CLAUDE_MODELS: 'error' });
    try {
      await a.clickMenu('toggle-ai-bar');
      await waitUntil('the look', async () => (await asked()) === before + 1);
      await sleep(500);
      const rows = a.page.getByTestId('ai-menu-claude-code').getByTestId('ai-menu-model');
      for (const times of [2, 3]) {
        await a.page.getByTestId('ai-model').click();
        await waitUntil('the menu', async () => (await rows.count()) === 4);
        assert.deepEqual(await rows.locator('.ai-menu-label').allTextContents(), NAMES);
        assert.equal(await a.page.getByTestId('ai-menu-claude-code').locator('.ai-menu-note').count(), 0);
        assert.equal(await asked(), before + times);
        await input(a).press('Escape');
      }
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('signed out: the plain names and not a word of it, until the menu, which says why', async () => {
    const from = (await noted()).length;
    const { a } = await withProject('versions-out', {}, { FAKE_CLAUDE_AUTH: 'out' });
    try {
      await a.clickMenu('toggle-ai-bar');
      await waitUntil('the look', async () => (await startsSince(from)).length >= 2, 15_000);
      await sleep(1000);
      assert.deepEqual(await startsSince(from), ['--help', 'auth'], 'signed out: no models are asked for');
      assert.equal(await a.page.getByTestId('ai-model').textContent(), 'Claude Code’s choice▾');
      assert.doesNotMatch((await a.page.getByTestId('ai-side-bar').textContent())!, /Looking|signed out|auth login/);
      // and the menu, asked, says it
      await a.page.getByTestId('ai-model').click();
      const note = a.page.getByTestId('ai-menu-claude-code').locator('.ai-menu-note');
      await waitUntil('the menu says why', async () => (await note.count()) === 1 && /signed out/.test((await note.textContent())!), 15_000);
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('the effort stands beside the model: the levels it takes, saved, and given to the program', async () => {
    const from = (await noted()).length;
    const { a, userData } = await withProject('effort', { claudeModel: 'claude-fable-5-2' }, {}, { aiBar: true });
    try {
      await labelled(a, 'Fable 5.2');
      const button = a.page.getByTestId('ai-effort');
      const levels = a.page.getByTestId('ai-effort-level');
      const shows = (name: string): Promise<void> => waitUntil(`the effort ${name}`, async () => (await button.getAttribute('aria-label')) === `Effort: ${name}` && (await levels.count()) === 0);
      const choose = async (model: string): Promise<void> => {
        await a.page.getByTestId('ai-model').click();
        await a.page.getByTestId('ai-menu').locator(`[data-model="${model}"]`).click();
      };
      /** The last options of each conversation's program. */
      const started = async (): Promise<string[][]> => (await noted()).slice(from).flatMap((e) => (e['args']?.includes('--system-prompt') ? [(e['args'] as string[]).slice(-4)] : []));
      const ask = async (words: string, answers: number): Promise<void> => {
        await say(a, words);
        await waitUntil('the answer', async () => (await a.page.getByTestId('ai-answer').count()) === answers && (await answer(a).textContent())!.includes('Hello wörld.') && (await send(a).textContent()) === 'Send', 60_000);
      };

      assert.equal(await button.innerText(), 'Effort: Default ▾');
      await button.click();
      assert.deepEqual(await levels.allTextContents(), ['✓Default', 'Low', 'Medium', 'High', 'Extra High', 'Max']);
      await levels.filter({ hasText: 'Extra High' }).click();
      await shows('Extra High');
      await waitUntil('the level saved', async () => (await savedFor(userData, 'efforts', 'claude-code')) === 'xhigh');
      await ask('Hello', 1);
      assert.deepEqual(await started(), [['--model', 'claude-fable-5-2', '--effort', 'xhigh']]);

      // with the keyboard; the next message of the conversation goes to a program at the new level
      await button.focus();
      await a.page.keyboard.press('Enter');
      assert.equal(await a.page.evaluate(() => document.activeElement!.textContent), '✓Extra High', 'the keyboard is on the level in use');
      await a.page.keyboard.press('ArrowDown');
      await a.page.keyboard.press('Enter');
      await shows('Max');
      assert.equal(await focused(a), 'ai-effort');
      await ask('Once more', 2);
      assert.deepEqual((await started()).slice(1), [['--model', 'claude-fable-5-2', '--effort', 'max']]);

      // a model without the level chosen: what it works at is shown, and the choice is kept for the others
      await button.click();
      await levels.filter({ hasText: 'Extra High' }).click();
      await choose('claude-opus-4-6');
      await shows('High');
      await button.click();
      assert.deepEqual(await levels.allTextContents(), ['Default', 'Low', 'Medium', '✓High', 'Max']);
      await input(a).press('Escape');
      await choose('claude-sonnet-5-5');
      await shows('Extra High');
      assert.equal(await savedFor(userData, 'efforts', 'claude-code'), 'xhigh');

      // Settings has the same, and what is chosen there is on the button at once
      const s = await openSettings(a);
      const select = (await unfolded(s, 'claude-code')).getByTestId('setting-ai.effort');
      assert.deepEqual(await select.locator('option').allTextContents(), ['Default', 'Low', 'Medium', 'High', 'Extra High', 'Max']);
      assert.equal(await select.inputValue(), 'xhigh');
      await select.selectOption('low');
      await shows('Low');

      // a model server has none
      await choose('tiny-chat');
      await waitUntil('no effort', async () => !(await button.isVisible()));
    } finally {
      await a.close().catch(() => undefined);
    }
  });
});

// ---------------------------------------------------------------- the model menu where the AI panel stands low

/** Where the AI panel stands: its place, the top place's share of that side bar, and the window. */
interface Low {
  place: 'left-bottom' | 'right-bottom';
  share: number;
  window: [number, number];
}
/** The lower place pressed to the least AI keeps (210 px), and at half height, in two windows. */
const LOW: Low[] = (['left-bottom', 'right-bottom'] as const).flatMap((place) => [0.95, 0.5].flatMap((share) => [[1400, 850], [900, 500]].map((window) => ({ place, share, window: window as [number, number] }))));
const lowName = (c: Low): string => `${c.place}, ${c.share === 0.95 ? '210 px' : 'half height'}, ${c.window.join(' x ')}`;

describe('the model menu where the AI panel stands low', { skip: PICTURES !== '' }, () => {
  let a: App | null = null;
  let usual: ModelServer['models'];
  const model = (i: number): string => `local-model-${String(i).padStart(2, '0')}-27B-instruct`;
  const serve = (n: number): void => void (server.models = Array.from({ length: n }, (_, i) => ({ id: model(i + 1), loaded: i === 0 })));

  before(async () => {
    usual = server.models;
    const dir = path.join(tmp, 'menu');
    const project = path.join(dir, 'paper');
    await mkdir(project, { recursive: true });
    await writeFile(path.join(project, 'main.tex'), MAIN);
    a = await launch(await dataFor(project), settings({ ai: { model: model(1) }, ui: { aiBar: true } }));
    await openProject(a, project);
  });
  after(async () => {
    server.models = usual;
    await a?.close().catch(() => undefined);
  });

  const set = (patch: object): Promise<void> =>
    a!.page.evaluate((p) => (window as unknown as { texforge: { settings: { set(p: unknown): Promise<unknown> } } }).texforge.settings.set(p).then(() => undefined), patch);

  /** The AI panel there, the Outline in the other place of the right side bar when AI is on that side. */
  async function put(c: Low): Promise<void> {
    const places = c.place === 'left-bottom' ? { ai: 'left-bottom', outline: 'left-top' } : { ai: 'right-bottom', outline: 'right-top' };
    await set({ ui: { panelPlaces: places, sidebarSplit: c.share, rightSidebarSplit: c.share } });
    await a!.app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setContentSize(s[0]!, s[1]!), c.window);
    await waitUntil('the window', () => a!.page.evaluate(([w, h]) => innerWidth === w && innerHeight === h, c.window));
    await sleep(300);
  }

  /** Both kinds have their rows: `n` of the server's, and Claude Code's. */
  async function rows(n: number): Promise<void> {
    const menu = a!.page.getByTestId('ai-menu');
    await waitUntil('the rows', async () => (await menu.getByTestId('ai-menu-model').count()) === n + VERSIONS.length && !(await menu.textContent())!.includes('Looking'), 30_000);
    await sleep(200);
  }

  /** The open menu: the rows the pointer cannot reach (scrolled to, if it scrolls), and where all is. */
  const measure = () =>
    a!.page.evaluate(() => {
      const bar = document.querySelector('[data-testid="ai-side-bar"]')!;
      const pop = bar.querySelector<HTMLElement>('[data-testid="popover"]')!;
      const lost = [...pop.querySelectorAll<HTMLElement>('.tb-menu-row')].filter((row) => {
        row.scrollIntoView({ block: 'nearest' });
        const r = row.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !hit || !row.contains(hit);
      });
      const names = lost.map((row) => row.textContent);
      pop.scrollTop = 0;
      const { left, top, right, bottom } = pop.getBoundingClientRect();
      const button = bar.querySelector('[data-testid="ai-model"]')!.getBoundingClientRect();
      return {
        lost: names,
        menu: { left, top, right, bottom },
        button: { top: button.top, bottom: button.bottom },
        window: [innerWidth, innerHeight],
        place: Math.round(bar.closest('.sb-place')!.getBoundingClientRect().height),
      };
    });

  for (const n of [8, 30]) {
    test(`with ${n} models every row can be reached and clicked, and the button is not covered`, { timeout: 300_000 }, async () => {
      serve(n);
      const faults: string[] = [];
      for (const c of LOW) {
        await put(c);
        await a!.page.getByTestId('ai-model').click();
        await rows(n);
        const m = await measure();
        const wrong: string[] = [];
        if (c.share === 0.95 && Math.abs(m.place - 210) > 2) wrong.push(`the place is ${m.place} px high`);
        assert.ok(m.button.top >= 200, `${lowName(c)}: there is room above the button (${m.button.top} px)`);
        if (m.lost.length > 0) wrong.push(`${m.lost.length} rows cannot be clicked`);
        if (m.menu.left < 0 || m.menu.top < 0 || m.menu.right > m.window[0]! || m.menu.bottom > m.window[1]!) wrong.push(`the menu runs out of the window (${Math.round(m.menu.top)} to ${Math.round(m.menu.bottom)} of ${m.window[1]})`);
        if (m.menu.bottom > m.button.top && m.menu.top < m.button.bottom) wrong.push('the menu covers its button');
        if (wrong.length > 0) faults.push(`${lowName(c)}: ${wrong.join(', ')}`);
        // and a real click on the server's last model, which takes it
        const last = a!.page.getByTestId('ai-menu').locator(`[data-model="${model(n)}"]`);
        const clicked = await last.click({ timeout: 3000 }).then(() => true, () => false);
        if (!clicked) {
          faults.push(`${lowName(c)}: the last model cannot be clicked`);
          await a!.page.getByTestId('ai-model').click(); // closes the menu
        } else await labelled(a!, model(n));
        await waitUntil('the menu closed', async () => (await a!.page.getByTestId('ai-menu').count()) === 0);
      }
      assert.deepEqual(faults, []);
    });
  }

  test('where it fits on neither side, it takes the larger one and leaves the button free', async () => {
    serve(30);
    for (const window of [[1400, 850], [900, 500]] as Array<[number, number]>) {
      // the panel begins above the middle: more room below its button than above, too little for the menu
      await put({ place: 'right-bottom', share: 0.35, window });
      await a!.page.getByTestId('ai-model').click();
      await rows(30);
      const m = await measure();
      const below = m.window[1]! - m.button.bottom;
      assert.ok(m.button.top > 150 && m.button.top < below, `${window.join(' x ')}: more room below (${below} px) than above (${m.button.top} px)`);
      assert.ok(m.menu.top >= m.button.bottom && m.menu.bottom <= m.window[1]!, `${window.join(' x ')}: below the button and in the window (${m.menu.top} to ${m.menu.bottom}, the button ends at ${m.button.bottom})`);
      assert.deepEqual(m.lost, []);
      await a!.page.getByTestId('ai-model').click();
    }
  });

  test('opened with the keyboard, the model in use keeps it and stays in view; Escape gives it back', async () => {
    serve(30);
    await put({ place: 'right-bottom', share: 0.95, window: [1400, 850] });
    await set({ ai: { models: { openai: model(25) } } });
    await labelled(a!, model(25));
    await a!.page.getByTestId('ai-model').focus();
    await a!.page.keyboard.press('Enter');
    await rows(30);
    /** The model of the row with the keyboard, if the pointer could reach it too. */
    const held = (): Promise<string | null> =>
      a!.page.evaluate(() => {
        const row = document.activeElement as HTMLElement;
        const r = row.getBoundingClientRect();
        return row.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) ? (row.dataset['model'] ?? row.textContent) : null;
      });
    assert.equal(await held(), model(25), 'the keyboard is on the model in use, in view');
    const m = await measure();
    assert.ok(m.menu.bottom <= m.button.top, 'above the button');
    await a!.page.keyboard.press('ArrowDown');
    assert.equal(await held(), model(26));
    await a!.page.keyboard.press('Escape');
    assert.equal(await a!.page.getByTestId('ai-menu').count(), 0);
    assert.equal(await focused(a!), 'ai-model');
  });

  test('with room below, the menu opens below its button, as before', async () => {
    serve(30);
    await set({ ui: { panelPlaces: { ai: 'right-top', outline: 'left-top' } } });
    await a!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 850));
    await sleep(500);
    await a!.page.getByTestId('ai-model').click();
    await rows(30);
    const m = await measure();
    assert.ok(m.menu.top >= m.button.bottom, 'below the button');
    assert.deepEqual(m.lost, []);
    await a!.page.getByTestId('ai-model').click();
  });
});

// ---------------------------------------------------------------- favorite models

interface Favorite {
  backend: string;
  model: string;
  label: string;
}
const savedFavorites = async (userData: string): Promise<Favorite[]> => (await savedAi(userData))['favorites'] as Favorite[];
const claudeFavorite = (model: string, label: string): Favorite => ({ backend: 'claude-code', model, label });
const serverFavorite = (model: string): Favorite => ({ backend: 'openai', model, label: model });
const OPUS = claudeFavorite('claude-opus-5-5', 'Opus 5.5');
const OWN_CHOICE = claudeFavorite('', 'Claude Code’s choice');

/** A model's row in its own group, and the star beside it. */
const rowOf = (p: Page, backend: string, model: string) => p.getByTestId(`ai-menu-${backend}`).locator(`[data-testid="ai-menu-model"][data-model="${model}"]`);
const starOf = (p: Page, backend: string, model: string) => rowOf(p, backend, model).locator('xpath=following-sibling::*[1]');
/** The star of the favorite's row in the Favorites group. */
const favoriteStar = (p: Page, model: string) => p.getByTestId('ai-menu-favorites').locator(`[data-testid="ai-menu-favorite"][data-model="${model}"]`).locator('xpath=following-sibling::*[1]');

/** The Favorites rows: what stands in each, and of a dim one why. */
const favoritesShown = (p: Page): Promise<string[]> =>
  p.getByTestId('ai-menu-favorite').evaluateAll((rows) => rows.map((row) => [...row.children].map((c) => c.textContent).filter(Boolean).join(' | ') + (row.getAttribute('aria-disabled') === 'true' ? ` (dim: ${row.getAttribute('title')})` : '')));

/** Where the Favorites rows are. */
const favoritePlaces = (p: Page): Promise<number[][]> =>
  p.getByTestId('ai-menu-favorite').evaluateAll((rows) =>
    rows.map((row) => {
      const b = row.getBoundingClientRect();
      return [b.left, b.top, b.width, b.height].map(Math.round);
    }),
  );

/** The menu is open and both groups have their rows: `n` models in all. */
const listsIn = (p: Page, n: number): Promise<void> => waitUntil(`${n} models`, async () => (await p.getByTestId('ai-menu-model').count()) === n && !(await p.getByTestId('ai-menu').textContent())!.includes('Looking'), 20_000);
/** The popover has been placed for the rows that came last, a frame or two after them: until then it can still go to the keyboard's row under a test that scrolls it. */
const placed = (p: Page): Promise<void> => p.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));

/** What VoiceOver is told of the menu's items: role, name, whether checked, dim, and any description. */
async function spokenItems(p: Page): Promise<string[]> {
  const cdp = await p.context().newCDPSession(p);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  await cdp.detach();
  return nodes
    .filter((n) => !n.ignored && /^menuitem/.test(String(n.role?.value)))
    .map((n) => {
      const is = (name: string): unknown => n.properties?.find((q) => q.name === name)?.value.value;
      const said = n.description?.value ? ` (${is('disabled') === true ? 'dim' : 'also'}: ${String(n.description.value)})` : '';
      return `${String(n.role!.value)}: ${String(n.name?.value)}${is('checked') === undefined ? '' : ` [${String(is('checked'))}]`}${said}`;
    });
}

describe('favorite models', { skip: PICTURES !== '' }, () => {
  test('a star on every model; a favorite stands on top, is there before the lists and after a new start, and is chosen as its row is', async () => {
    const { a, userData } = await withProject('favorites', { backend: 'openai', model: 'tiny-chat' }, {}, { aiBar: true });
    try {
      const p = a.page;
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 2);
      assert.equal(await p.getByTestId('ai-menu-favorites').count(), 0, 'without a favorite, no group');
      assert.deepEqual(await p.locator('.ai-menu-title').allTextContents(), titles());
      const stars = p.getByTestId('ai-menu-star');
      assert.equal(await stars.count(), VERSIONS.length + 2, 'a star for each model');
      assert.deepEqual(await stars.evaluateAll((els) => els.map((e) => e.getAttribute('aria-checked'))), Array(VERSIONS.length + 2).fill('false'));
      // at the right end of its row, as high as it, 24 px wide or more, all in one column
      const boxes = await p.getByTestId('ai-menu-model').evaluateAll((rows) =>
        rows.map((row) => {
          const r = row.getBoundingClientRect();
          const s = row.nextElementSibling!.getBoundingClientRect();
          return { right: r.right, top: r.top, height: r.height, star: { left: s.left, top: s.top, width: s.width, height: s.height } };
        }),
      );
      for (const b of boxes) assert.ok(b.star.width >= 24 && b.star.height === b.height && b.star.top === b.top && b.star.left >= b.right - 0.5, JSON.stringify(b));
      assert.equal(new Set(boxes.map((b) => b.star.left)).size, 1, 'the stars are in one column');

      // in both groups, and Claude Code's own choice; no model is chosen and the menu stays
      await starOf(p, 'claude-code', 'claude-opus-5-5').click();
      assert.deepEqual(await favoritesShown(p), ['Opus 5.5 | Claude Code']);
      await starOf(p, 'openai', 'tiny-chat').click();
      await starOf(p, 'claude-code', '').click();
      assert.deepEqual(await favoritesShown(p), ['Opus 5.5 | Claude Code', `✓ | tiny-chat | ${hostOf()} | loaded`, 'Claude Code’s choice (Opus 5.5) | Claude Code']);
      // the longest of Claude Code's names fits beside where it runs
      assert.deepEqual(await p.getByTestId('ai-menu-favorite').locator('.ai-menu-label').evaluateAll((labels) => labels.filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.textContent)), []);
      assert.equal(await p.getByTestId('ai-menu').count(), 1);
      assert.equal(await p.getByTestId('ai-model').textContent(), 'tiny-chat▾');
      assert.deepEqual(await p.locator('.ai-menu-title').allTextContents(), ['Favorites', ...titles()]);
      // each stays in its own group, its star filled, and the model in use is checked in both
      assert.equal(await starOf(p, 'claude-code', 'claude-opus-5-5').getAttribute('aria-checked'), 'true');
      assert.equal(await rowOf(p, 'openai', 'tiny-chat').getAttribute('aria-current'), 'true');
      assert.equal(await p.getByTestId('ai-menu-model').count(), VERSIONS.length + 2);
      await waitUntil('the three saved', async () => (await savedFavorites(userData)).length === 3);
      assert.deepEqual(await savedFavorites(userData), [OPUS, serverFavorite('tiny-chat'), OWN_CHOICE]);
      assert.deepEqual([(await savedAi(userData))['backend'], await savedModel(userData, 'openai'), await savedClaudeModel(userData)], ['openai', 'tiny-chat', '']);
      // the row and its star are two items, the star checked or not
      const spoken = await spokenItems(p);
      for (const item of [
        'menuitem: Opus 5.5 Claude Code',
        'menuitemcheckbox: Remove Opus 5.5 from Favorites [true]',
        'menuitemcheckbox: Add Fable 5.2 to Favorites [false]',
        'menuitemcheckbox: Remove Claude Code’s choice (Opus 5.5) from Favorites [true]',
        'menuitemcheckbox: Add big-chat to Favorites [false]',
      ])
        assert.ok(spoken.includes(item), `${item}\n${spoken.join('\n')}`);
    } finally {
      await a.close().catch(() => undefined);
    }

    // started again, with a program that takes its time to list its models
    const again = await launch(userData, undefined, { FAKE_CLAUDE_MODELS: 'slow:3500' });
    try {
      await openProject(again, path.join(tmp, 'favorites', 'paper'));
      const p = again.page;
      const button = p.getByTestId('ai-model');
      await button.click();
      // at once, with the names saved; a row chosen at once
      assert.deepEqual(await favoritesShown(p), ['Opus 5.5 | Claude Code', `✓ | tiny-chat | ${hostOf()}`, 'Claude Code’s choice | Claude Code']);
      assert.equal(await p.getByTestId('ai-menu-claude-code').locator('.ai-menu-note').textContent(), 'Looking…');
      await p.getByTestId('ai-menu-favorite').nth(2).click();
      assert.equal(await p.getByTestId('ai-menu').count(), 0, 'the menu is closed');
      await waitUntil('the choice saved', async () => (await savedAi(userData))['backend'] === 'claude-code');
      assert.equal(await savedClaudeModel(userData), '');

      // open again, the list still to come: no row of the group moves when it does
      await button.click();
      assert.equal(await p.getByTestId('ai-menu-claude-code').locator('.ai-menu-note').textContent(), 'Looking…');
      const before = await favoritePlaces(p);
      await listsIn(p, VERSIONS.length + 2);
      assert.deepEqual(await favoritesShown(p), ['Opus 5.5 | Claude Code', `tiny-chat | ${hostOf()} | loaded`, '✓ | Claude Code’s choice (Opus 5.5) | Claude Code']);
      assert.deepEqual(await favoritePlaces(p), before);

      // choosing a favorite does what choosing its row does
      await p.getByTestId('ai-menu-favorite').nth(0).click();
      await waitUntil('Opus 5.5 on the button', async () => (await button.textContent()) === 'Opus 5.5▾');
      await waitUntil('saved', async () => (await savedClaudeModel(userData)) === 'claude-opus-5-5');
      await button.click();
      await p.getByTestId('ai-menu-favorite').nth(1).click();
      await waitUntil('tiny-chat on the button', async () => (await button.textContent()) === 'tiny-chat▾');
      await waitUntil('saved', async () => (await savedAi(userData))['backend'] === 'openai');
      assert.equal(await savedModel(userData, 'openai'), 'tiny-chat');
      assert.equal(await savedClaudeModel(userData), 'claude-opus-5-5', 'the other kind keeps its model');
    } finally {
      await again.close().catch(() => undefined);
    }
  });

  test('a filled star takes the model out, in its own group or in Favorites; with none, there is no group', async () => {
    const { a, userData } = await withProject('favorites-out', { backend: 'openai', model: 'tiny-chat', favorites: [OPUS, serverFavorite('tiny-chat')] }, {}, { aiBar: true });
    try {
      const p = a.page;
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 2);
      await starOf(p, 'claude-code', 'claude-opus-5-5').click();
      assert.deepEqual(await favoritesShown(p), [`✓ | tiny-chat | ${hostOf()} | loaded`]);
      assert.equal(await starOf(p, 'claude-code', 'claude-opus-5-5').getAttribute('aria-checked'), 'false');
      await favoriteStar(p, 'tiny-chat').click();
      assert.equal(await p.getByTestId('ai-menu-favorites').count(), 0);
      assert.equal(await starOf(p, 'openai', 'tiny-chat').getAttribute('aria-checked'), 'false');
      assert.deepEqual(await p.locator('.ai-menu-title').allTextContents(), titles());
      assert.equal(await p.getByTestId('ai-menu').count(), 1, 'the menu is still open');
      await waitUntil('none saved', async () => (await savedFavorites(userData)).length === 0);
      assert.equal(await p.getByTestId('ai-model').textContent(), 'tiny-chat▾');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('a favorite whose server has stopped, or whose list is without it, is dim, says why and is not chosen; its star takes it out', async (t) => {
    const own = new ModelServer();
    await own.listen();
    let stopped = false;
    t.after(() => (stopped ? undefined : own.close()));
    const favorites = [serverFavorite('tiny-chat'), serverFavorite('gone-chat'), claudeFavorite('claude-opus-4-1', 'Opus 4.1'), claudeFavorite('opus', 'Opus 5.5')];
    const { a, userData } = await withProject('favorites-dim', { address: own.url, favorites }, {}, { aiBar: true });
    try {
      const p = a.page;
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 2);
      const gone = 'Not in the server’s list now.';
      const unlisted = 'Not in Claude Code’s list now.';
      // (saved as `opus`, it is the row of Opus 5.5)
      assert.deepEqual(await favoritesShown(p), [`tiny-chat | ${hostOf(own.url)} | loaded`, `gone-chat | ${hostOf(own.url)} (dim: ${gone})`, `Opus 4.1 | Claude Code (dim: ${unlisted})`, 'Opus 5.5 | Claude Code']);
      assert.equal(await starOf(p, 'claude-code', 'claude-opus-5-5').getAttribute('aria-checked'), 'true');
      const spoken = await spokenItems(p);
      assert.ok(spoken.includes(`menuitem: gone-chat ${hostOf(own.url)} (dim: ${gone})`), spoken.join('\n'));
      const choice = async (): Promise<unknown[]> => [(await savedAi(userData))['backend'], await savedModel(userData, 'openai'), await savedClaudeModel(userData)];
      const was = await choice();
      await p.getByTestId('ai-menu-favorite').nth(1).click({ force: true });
      await p.getByTestId('ai-menu-favorite').nth(2).click({ force: true });
      await sleep(300);
      assert.equal(await p.getByTestId('ai-menu').count(), 1, 'nothing was chosen');
      assert.deepEqual(await choice(), was);
      await favoriteStar(p, 'claude-opus-4-1').click();
      assert.equal((await favoritesShown(p)).length, 3);
      await input(a).press('Escape');

      await own.close();
      stopped = true;
      await p.getByTestId('ai-model').click();
      const why = `The server at ${new URL(own.url).host} does not answer.`;
      await waitUntil('the server’s group says why', async () => (await p.getByTestId('ai-menu-openai').locator('.ai-menu-note').textContent()) === why, 20_000);
      await waitUntil('the list of Claude Code', async () => (await p.getByTestId('ai-menu-claude-code').getByTestId('ai-menu-model').count()) === VERSIONS.length);
      assert.deepEqual(await favoritesShown(p), [`tiny-chat | ${hostOf(own.url)} (dim: ${why})`, `gone-chat | ${hostOf(own.url)} (dim: ${why})`, 'Opus 5.5 | Claude Code']);
      await p.getByTestId('ai-menu-favorite').nth(0).click({ force: true });
      await sleep(300);
      assert.equal(await p.getByTestId('ai-menu').count(), 1);
      assert.deepEqual(await choice(), was);
      await favoriteStar(p, 'tiny-chat').click();
      await waitUntil('taken out', async () => (await savedFavorites(userData)).length === 2);
      assert.deepEqual(await savedFavorites(userData), [serverFavorite('gone-chat'), claudeFavorite('opus', 'Opus 5.5')]);
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('with the keyboard: it stands on the model in use in Favorites; Right and Left go to a star and back; Enter and Space on a star do what a click does', async () => {
    const { a, userData } = await withProject('favorites-keys', { backend: 'openai', model: 'tiny-chat', favorites: [serverFavorite('tiny-chat'), OPUS] }, {}, { aiBar: true });
    try {
      const p = a.page;
      /** The group with the keyboard, and the model's name or the star's there. */
      const held = (): Promise<string> =>
        p.evaluate(() => {
          const e = document.activeElement as HTMLElement;
          const group = e.closest('[role="group"]')?.getAttribute('data-testid')?.replace('ai-menu-', '') ?? '';
          return `${group}: ${e.getAttribute('aria-label') ?? e.querySelector('.ai-menu-label')?.textContent ?? e.textContent}`;
        });
      const press = async (key: string, on: string): Promise<void> => {
        await p.keyboard.press(key);
        assert.equal(await held(), on, key);
      };
      const own = 'Claude Code’s choice (Opus 5.5)';
      await p.getByTestId('ai-model').focus();
      await p.keyboard.press('Enter');
      assert.equal(await held(), 'favorites: tiny-chat', 'at once');
      await listsIn(p, VERSIONS.length + 2);
      assert.equal(await held(), 'favorites: tiny-chat');
      await press('ArrowDown', 'favorites: Opus 5.5');
      await press('ArrowRight', 'favorites: Remove Opus 5.5 from Favorites');
      await press('ArrowRight', 'favorites: Remove Opus 5.5 from Favorites');
      await press('ArrowLeft', 'favorites: Opus 5.5');
      await press('ArrowLeft', 'favorites: Opus 5.5');
      await press('ArrowUp', 'favorites: tiny-chat');
      await press('ArrowRight', 'favorites: Remove tiny-chat from Favorites');
      await press('ArrowDown', 'favorites: Opus 5.5'); // on from the star's row
      await press('ArrowRight', 'favorites: Remove Opus 5.5 from Favorites');
      await press('ArrowUp', 'favorites: tiny-chat');
      await press('ArrowDown', 'favorites: Opus 5.5');
      await press('ArrowDown', `claude-code: ${own}`);
      await press('ArrowRight', `claude-code: Add ${own} to Favorites`);
      await press('Enter', `claude-code: Remove ${own} from Favorites`);
      await waitUntil('added', async () => (await savedFavorites(userData)).length === 3);
      await press('Space', `claude-code: Add ${own} to Favorites`);
      await press('Enter', `claude-code: Remove ${own} from Favorites`);
      assert.deepEqual((await favoritesShown(p)).length, 3);
      await press('ArrowLeft', `claude-code: ${own}`);
      await press('ArrowUp', `favorites: ${own}`);
      await press('ArrowUp', 'favorites: Opus 5.5');
      await press('ArrowUp', 'favorites: tiny-chat');
      // taken out in Favorites: to the row now in its place, else the next one, else the menu's first
      await press('ArrowRight', 'favorites: Remove tiny-chat from Favorites');
      await press('Enter', 'favorites: Opus 5.5');
      await press('ArrowDown', `favorites: ${own}`);
      await press('ArrowRight', `favorites: Remove ${own} from Favorites`);
      await press('Enter', `claude-code: ${own}`);
      await press('ArrowUp', 'favorites: Opus 5.5');
      await press('ArrowRight', 'favorites: Remove Opus 5.5 from Favorites');
      await press('Space', `claude-code: ${own}`);
      assert.equal(await p.getByTestId('ai-menu-favorites').count(), 0);
      await waitUntil('none saved', async () => (await savedFavorites(userData)).length === 0);
      assert.equal(await p.getByTestId('ai-model').textContent(), 'tiny-chat▾', 'no model was chosen');
      await p.keyboard.press('Escape');
      assert.equal(await focused(a), 'ai-model');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('signed out of Claude Code, its favorite is dim and says why, and the keyboard can take it out: it goes on to the menu’s first row', async () => {
    const { a, userData } = await withProject('favorites-signed-out', { backend: 'openai', model: 'tiny-chat', favorites: [OPUS] }, { FAKE_CLAUDE_AUTH: 'out' }, { aiBar: true });
    try {
      const p = a.page;
      await p.getByTestId('ai-model').focus();
      await p.keyboard.press('Enter');
      const note = p.getByTestId('ai-menu-claude-code').locator('.ai-menu-note');
      await waitUntil('the menu says why', async () => (await note.count()) === 1 && /signed out/.test((await note.textContent())!), 15_000);
      await waitUntil('the server’s models', async () => (await p.getByTestId('ai-menu-openai').getByTestId('ai-menu-model').count()) === 2, 15_000);
      assert.deepEqual(await favoritesShown(p), [`Opus 5.5 | Claude Code (dim: ${(await note.textContent())!})`]);
      const held = (): Promise<string> => p.evaluate(() => (document.activeElement as HTMLElement).getAttribute('aria-label') ?? document.activeElement!.textContent ?? '');
      await p.keyboard.press('Home');
      assert.match(await held(), /^Opus 5\.5/, 'a dim favorite is reached, for its star');
      await p.keyboard.press('ArrowRight');
      assert.equal(await held(), 'Remove Opus 5.5 from Favorites');
      await p.keyboard.press('Enter');
      assert.equal(await p.getByTestId('ai-menu-favorites').count(), 0);
      await waitUntil('taken out', async () => (await savedFavorites(userData)).length === 0);
      await sleep(300); // what main says of it has come
      assert.equal(await held(), 'Copy Command');
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  // A click on a star can widen the menu (a favorite's row is longer), which places it again: it
  // then went back to the row with the keyboard, and the row under the pointer moved
  test('opened with the keyboard, a star clicked further down, the menu stays where it is when its size then changes', async () => {
    const usual = server.models;
    const model = (i: number): string => `local-model-${String(i).padStart(2, '0')}`;
    server.models = Array.from({ length: 30 }, (_, i) => ({ id: model(i + 1), loaded: false }));
    const { a } = await withProject('favorites-wide', { backend: 'openai', model: model(1) }, {}, { aiBar: true });
    try {
      const p = a.page;
      const popover = p.getByTestId('ai-side-bar').getByTestId('popover');
      await p.getByTestId('ai-model').focus();
      await p.keyboard.press('Enter');
      await listsIn(p, VERSIONS.length + 30);
      await placed(p);
      await rowOf(p, 'openai', model(15)).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const at = (await starOf(p, 'openai', model(15)).boundingBox())!;
      await p.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await sleep(200);
      const from = await popover.evaluate((el) => el.scrollTop);
      await popover.evaluate((el) => void (el.style.minWidth = `${(el as HTMLElement).offsetWidth + 12}px`));
      await placed(p);
      assert.equal(await popover.evaluate((el) => el.scrollTop), from);
    } finally {
      server.models = usual;
      await a.close().catch(() => undefined);
    }
  });

  test('the row under the pointer stays where it is when a star is clicked in a long, scrolled menu', async () => {
    const usual = server.models;
    const model = (i: number): string => `local-model-${String(i).padStart(2, '0')}`;
    server.models = Array.from({ length: 30 }, (_, i) => ({ id: model(i + 1), loaded: false }));
    const { a } = await withProject('favorites-long', { backend: 'openai', model: model(1) }, {}, { aiBar: true });
    try {
      const p = a.page;
      const popover = p.getByTestId('ai-side-bar').getByTestId('popover');
      const scrolled = (): Promise<number> => popover.evaluate((el) => el.scrollTop);
      const faults: string[] = [];
      /** A click on the star where it is now; its row is to be there still. */
      const click = async (backend: 'openai' | 'claude-code', id: string, what: string): Promise<void> => {
        const before = (await rowOf(p, backend, id).boundingBox())!;
        const at = (await starOf(p, backend, id).boundingBox())!;
        await p.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
        await sleep(200); // the popover is placed again at the next frame
        const after = (await rowOf(p, backend, id).boundingBox())!;
        if (Math.abs(after.y - before.y) > 1 || Math.abs(after.x - before.x) > 1) faults.push(`${what}: from ${before.x},${before.y} to ${after.x},${after.y}`);
      };
      for (const keyboard of [false, true]) {
        if (keyboard) {
          await p.getByTestId('ai-model').focus();
          await p.keyboard.press('Enter');
        } else await p.getByTestId('ai-model').click();
        await listsIn(p, VERSIONS.length + 30);
        await placed(p);
        await rowOf(p, 'openai', model(15)).evaluate((el) => el.scrollIntoView({ block: 'center' }));
        assert.ok((await scrolled()) > 100, 'the menu is scrolled');
        const where = keyboard ? 'opened with the keyboard' : 'opened with the mouse';
        const from = await scrolled();
        await click('openai', model(15), `${where}, the first favorite`);
        assert.ok((await scrolled()) > from + 30, `the group came above: ${from} to ${await scrolled()}`);
        await click('openai', model(16), `${where}, a second one`);
        await click('openai', model(15), `${where}, the first one out`);
        await click('openai', model(16), `${where}, the group gone`);
        assert.equal(await p.getByTestId('ai-menu-favorites').count(), 0);
        // and in the group between
        await rowOf(p, 'claude-code', 'claude-sonnet-5-5').evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await click('claude-code', 'claude-sonnet-5-5', `${where}, Claude Code’s`);
        await click('claude-code', 'claude-sonnet-5-5', `${where}, Claude Code’s out`);
        await input(a).press('Escape');
        await waitUntil('the menu closed', async () => (await p.getByTestId('ai-menu').count()) === 0);
      }
      assert.deepEqual(faults, []);
    } finally {
      server.models = usual;
      await a.close().catch(() => undefined);
    }
  });

  test('with the keyboard on a row far down, a star clicked among the favorites does not drag the menu to that row', async () => {
    const usual = server.models;
    const model = (i: number): string => `local-model-${String(i).padStart(2, '0')}`;
    server.models = Array.from({ length: 30 }, (_, i) => ({ id: model(i + 1), loaded: false }));
    const { a } = await withProject('favorites-far', { backend: 'openai', model: model(30), favorites: [serverFavorite(model(2)), serverFavorite(model(3))] }, {}, { aiBar: true });
    try {
      const p = a.page;
      const popover = p.getByTestId('ai-side-bar').getByTestId('popover');
      await p.getByTestId('ai-model').focus();
      await p.keyboard.press('Enter');
      await listsIn(p, VERSIONS.length + 30);
      await placed(p);
      assert.ok((await popover.evaluate((el) => el.scrollTop)) > 100, 'the menu has gone to the model in use');
      await popover.evaluate((el) => void (el.scrollTop = 0));
      // (measured as it is clicked: a late redraw could have moved it)
      await favoriteStar(p, model(2)).click();
      await sleep(200);
      assert.deepEqual(await favoritesShown(p), [`${model(3)} | ${hostOf()}`]);
      assert.equal(await popover.evaluate((el) => el.scrollTop), 0);
    } finally {
      server.models = usual;
      await a.close().catch(() => undefined);
    }
  });

  test('where the menu opens above its button, the Favorites rows stay as the lists come in', async () => {
    const panelPlaces = { ai: 'right-bottom', outline: 'right-top' };
    const { a } = await withProject('favorites-low', { backend: 'openai', model: 'tiny-chat', favorites: [OPUS, serverFavorite('tiny-chat')] }, { FAKE_CLAUDE_MODELS: 'slow:2500' }, { aiBar: true, panelPlaces });
    try {
      const p = a.page;
      await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 850));
      await waitUntil('the window', () => p.evaluate(() => innerWidth === 1400 && innerHeight === 850));
      await sleep(300);
      const button = p.getByTestId('ai-model');
      await button.click();
      await sleep(300);
      const before = await favoritePlaces(p);
      assert.equal(await p.getByTestId('ai-menu-claude-code').locator('.ai-menu-note').textContent(), 'Looking…');
      await listsIn(p, VERSIONS.length + 2);
      await sleep(200);
      assert.deepEqual(await favoritePlaces(p), before);
      const menu = (await p.getByTestId('ai-side-bar').getByTestId('popover').boundingBox())!;
      const at = (await button.boundingBox())!;
      assert.ok(menu.y >= 0 && menu.y + menu.height <= at.y, `above its button: ${menu.y} to ${menu.y + menu.height}, the button at ${at.y}`);
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('two windows show the same favorites, also in a menu that is open', async () => {
    const { a, userData } = await withProject('favorites-windows', { backend: 'openai', model: 'tiny-chat' }, {}, { aiBar: true });
    try {
      const other = path.join(tmp, 'favorites-windows', 'other');
      await mkdir(other, { recursive: true });
      await writeFile(path.join(other, 'main.tex'), MAIN);
      await allow(userData, other);
      await a.path('open-folder', other);
      await a.clickMenu('open-folder');
      await waitUntil('the second window', () => a.app.windows().length === 2);
      const first = a.page;
      const second = a.app.windows().find((w) => w !== first)!;
      await second.getByTestId('ai-side-bar').waitFor({ timeout: 60_000 });
      // (a window still opening its project can lose a menu clicked open; as for the APA 7th switch)
      await waitUntil('its file', async () => (await probe(second, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
      await sleep(500);
      for (const p of [first, second]) {
        await p.getByTestId('ai-model').click();
        await listsIn(p, VERSIONS.length + 2);
      }
      const both = async (expected: string[]): Promise<void> => {
        for (const p of [first, second]) await waitUntil(`${expected.join(', ')} in both`, async () => (await favoritesShown(p)).join() === expected.join(), 10_000);
      };
      await starOf(second, 'openai', 'big-chat').click();
      await both([`big-chat | ${hostOf()}`]);
      assert.equal(await starOf(first, 'openai', 'big-chat').getAttribute('aria-checked'), 'true');
      await starOf(first, 'claude-code', 'claude-opus-5-5').click();
      await both([`big-chat | ${hostOf()}`, 'Opus 5.5 | Claude Code']);
      await favoriteStar(second, 'big-chat').click();
      await both(['Opus 5.5 | Claude Code']);
      assert.equal(await starOf(first, 'openai', 'big-chat').getAttribute('aria-checked'), 'false');
      await waitUntil('saved', async () => JSON.stringify(await savedFavorites(userData)) === JSON.stringify([OPUS]));
    } finally {
      await a.close().catch(() => undefined);
    }
  });

  test('stars clicked faster than main answers lose none', async () => {
    const { a, userData } = await withProject('favorites-fast', { backend: 'openai', model: 'tiny-chat' }, {}, { aiBar: true });
    try {
      const p = a.page;
      // main takes its time with each change of the settings, as on a busy Mac
      await a.app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...x: unknown[]) => unknown> })._invokeHandlers;
        const set = handlers.get('settings:set')!;
        handlers.set('settings:set', async (...args) => {
          await new Promise((r) => setTimeout(r, 600));
          return set(...args);
        });
      });
      await p.getByTestId('ai-model').click();
      await listsIn(p, VERSIONS.length + 2);
      await starOf(p, 'openai', 'tiny-chat').click();
      await sleep(300);
      await starOf(p, 'openai', 'big-chat').click();
      // what main says of the first click is here, of the second not yet
      await sleep(450);
      await starOf(p, 'claude-code', 'claude-opus-5-5').click();
      await sleep(1500);
      assert.deepEqual(await savedFavorites(userData), [serverFavorite('tiny-chat'), serverFavorite('big-chat'), OPUS]);
      assert.deepEqual(await favoritesShown(p), [`✓ | tiny-chat | ${hostOf()} | loaded`, `big-chat | ${hostOf()}`, 'Opus 5.5 | Claude Code']);
    } finally {
      await a.close().catch(() => undefined);
    }
  });
});

// The menu as it looks, with Claude Code answering: TEXFORGE_AI_PICTURES with the themes' files.
describe('pictures of Claude Code’s versions', { skip: PICTURES === '' || THEMES.length === 0 }, () => {
  const looks = [{ name: 'light', file: '' }, ...THEMES.map((file) => ({ name: path.basename(file).replace(/(\.theme[^.]*)?\.(vsix|json)$|-color-theme\.json$/, ''), file }))];
  for (const look of looks)
    test(look.name, { timeout: 600_000 }, async () => {
      const out = path.resolve(PICTURES);
      await mkdir(out, { recursive: true });
      // the choice of Claude Code itself at the usual width, then an older model at the least
      for (const [picture, claudeModel, aiBarWidth] of [['menu', '', 340], ['older-model-at-240', 'fable', 240]] as const) {
        const { a, userData } = await withProject(`pictures-${look.name}-${picture}`, { claudeModel }, {}, { aiBarWidth }, ['--force-device-scale-factor=2']);
        try {
          await a.page.emulateMedia({ colorScheme: null });
          await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 820));
          await settledAfter(a, -1);
          if (look.file) await installTheme(a, userData, look.file);
          await a.clickMenu('toggle-ai-bar');
          await a.page.getByTestId('ai-model').click();
          const rows = a.page.getByTestId('ai-menu-claude-code').getByTestId('ai-menu-model');
          await waitUntil('the versions', async () => (await rows.locator('.ai-menu-label').allTextContents()).includes('Fable 5.2'), 15_000);
          await a.page.mouse.move(2, 2);
          await sleep(700);
          await writeFile(path.join(out, `${look.name}-${picture}.png`), await a.page.screenshot({ scale: 'device', animations: 'disabled' }));
          await input(a).press('Escape');
          await sleep(300);
          await writeFile(path.join(out, `${look.name}-${picture}-closed.png`), await a.page.screenshot({ scale: 'device', animations: 'disabled' }));
          await a.page.getByTestId('ai-effort').click();
          await a.page.mouse.move(2, 2);
          await sleep(300);
          await writeFile(path.join(out, `${look.name}-${picture}-effort.png`), await a.page.screenshot({ scale: 'device', animations: 'disabled' }));
        } finally {
          await a.close().catch(() => undefined);
        }
      }
    });
});

// The menu with three favorites at the side bar's widths 260 and 552: TEXFORGE_AI_PICTURES with
// the themes' files.
describe('pictures of the favorite models', { skip: PICTURES === '' || THEMES.length === 0 }, () => {
  const looks = [{ name: 'light', file: '' }, ...THEMES.map((file) => ({ name: path.basename(file).replace(/(\.theme[^.]*)?\.(vsix|json)$|-color-theme\.json$/, ''), file }))];
  const MODELS = ['Qwen3.5-35B-A3B-4bit', 'Qwen3-Coder-Next-80B-A3B-Instruct-4bit', 'gemma-4-26b-a4b-it-4bit', 'gemma-4-12b-it-4bit', 'Llama-4-Scout-17B-16E-Instruct-4bit', 'EXAONE-4.0-32B-4bit', 'gpt-oss-20b-MXFP4-Q8', 'Devstral-Small-2-24B-4bit', 'GLM-4.7-Flash-4bit', 'Mistral-Small-4-24B-4bit'];
  const favorites = [OWN_CHOICE, claudeFavorite('claude-fable-5-2', 'Fable 5.2'), serverFavorite(MODELS[1]!)];
  const usual = server.models;
  after(() => void (server.models = usual));

  for (const look of looks)
    test(look.name, { timeout: 600_000 }, async () => {
      const out = path.resolve(PICTURES);
      await mkdir(out, { recursive: true });
      for (const aiBarWidth of [260, 552]) {
        server.models = MODELS.map((id, i) => ({ id, loaded: i === 1 }));
        const { a, userData } = await withProject(`favorite-pictures-${look.name}-${aiBarWidth}`, { backend: 'openai', model: MODELS[1]!, favorites }, {}, { aiBar: true, aiBarWidth }, ['--force-device-scale-factor=2']);
        try {
          const p = a.page;
          await p.emulateMedia({ colorScheme: null });
          await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 900));
          await settledAfter(a, -1);
          if (look.file) await installTheme(a, userData, look.file);
          const shoot = async (name: string): Promise<void> => {
            await sleep(500);
            await writeFile(path.join(out, `favorites-${look.name}-${aiBarWidth}${name}.png`), await p.screenshot({ scale: 'device', animations: 'disabled' }));
          };
          await p.getByTestId('ai-model').click();
          await listsIn(p, VERSIONS.length + MODELS.length);
          await p.mouse.move(2, 2);
          await shoot('');
          // the pointer on a row that is no favorite
          await rowOf(p, 'claude-code', 'claude-sonnet-5-5').hover();
          await shoot('-pointed');
          // one that is not in the list any more, and the keyboard on a star
          await p.evaluate((list) => (window as unknown as { texforge: { settings: { set(patch: unknown): Promise<unknown> } } }).texforge.settings.set({ ai: { favorites: list } }).then(() => undefined), [favorites[0], serverFavorite('removed-model-7b-4bit'), favorites[2]]);
          await waitUntil('the list', async () => (await favoritesShown(p)).some((row) => row.includes('removed-model')));
          await p.mouse.move(2, 2);
          await starOf(p, 'claude-code', 'claude-fable-5-1').focus();
          await shoot('-dim');
        } finally {
          await a.close().catch(() => undefined);
        }
      }
    });
});

// The list of backends: the part of Settings with four entries, one unfolded and the Add menu, and
// the model menu with their four groups and favorites at a side bar of 552 px: TEXFORGE_AI_PICTURES
// with the themes' files.
describe('pictures of the list of backends', { skip: PICTURES === '' || THEMES.length === 0 }, () => {
  const looks = [{ name: 'light', file: '' }, ...THEMES.map((file) => ({ name: path.basename(file).replace(/(\.theme[^.]*)?\.(vsix|json)$|-color-theme\.json$/, ''), file }))];
  const usual = server.models;
  after(() => void (server.models = usual));

  for (const look of looks)
    test(look.name, { timeout: 600_000 }, async (t) => {
      const out = path.resolve(PICTURES);
      await mkdir(out, { recursive: true });
      server.models = [{ id: 'gpt-oss-120b', loaded: false }, { id: 'Devstral-Small-2-24B-4bit', loaded: false }];
      const omlx = new ModelServer(); // oMLX's stand-in, named in an oMLX settings file of the run's own HOME
      const claude = new ClaudeServer();
      omlx.models = [{ id: 'Qwen3.5-35B-A3B-4bit', loaded: true }, { id: 'gemma-4-26b-a4b-it-4bit', loaded: false }];
      await omlx.listen();
      await claude.listen();
      await mkdir(path.join(home, '.omlx'), { recursive: true });
      await writeFile(path.join(home, '.omlx', 'settings.json'), JSON.stringify({ server: { host: '127.0.0.1', port: Number(new URL(omlx.url).port) } }));
      t.after(() => Promise.all([omlx.close(), claude.close(), rm(path.join(home, '.omlx'), { recursive: true, force: true })]));
      const userData = path.join(tmp, `list-pictures-${look.name}`, 'user-data');
      const project = path.join(tmp, `list-pictures-${look.name}`, 'paper');
      await mkdir(project, { recursive: true });
      await writeFile(path.join(project, 'main.tex'), MAIN);
      const favorites = [OWN_CHOICE, { backend: 'claude-1', model: 'claude-test-1', label: 'Claude Test 1' }, { backend: 'omlx', model: 'Qwen3.5-35B-A3B-4bit', label: 'Qwen3.5-35B-A3B-4bit' }, { backend: 'openai-1', model: 'removed-model-7b-4bit', label: 'removed-model-7b-4bit' }];
      const backends = [
        entry('claude-code', 'claude-code', { path: path.join(bin, 'claude') }),
        entry('omlx', 'openai', { omlx: true }),
        entry('openai-1', 'openai', { name: '집 서버', address: server.url }),
        entry('claude-1', 'claude', { address: claude.url }),
      ];
      const a = await launch(userData, { ...settings({ ui: { aiBar: true, aiBarWidth: 552 } }), ai: { backends, backend: 'claude-1', models: { 'claude-1': 'claude-test-1' }, favorites } }, {}, ['--force-device-scale-factor=2']);
      try {
        const p = a.page;
        await p.emulateMedia({ colorScheme: null });
        await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 900));
        await openProject(a, project);
        await settledAfter(a, -1);
        if (look.file) await installTheme(a, userData, look.file);
        await waitUntil('Settings closed', () => !a.app.windows().some((w) => w.url().endsWith('/settings.html') && !w.isClosed()));

        const s = await openSettings(a);
        await s.emulateMedia({ colorScheme: null });
        await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/settings.html'))!.setContentSize(900, 1500));
        const shootSettings = async (name: string): Promise<void> => {
          await s.mouse.move(2, 2);
          await sleep(500);
          await writeFile(path.join(out, `list-${look.name}-${name}.png`), await s.screenshot({ scale: 'device', animations: 'disabled' }));
        };
        const local = await unfolded(s, 'omlx');
        // (nothing is asked of a server before this is known to be the stand-in)
        assert.equal(await local.getByTestId('ai-omlx-found').textContent(), `Address found: ${omlx.url}`);
        await shootSettings('settings-omlx');
        await unfolded(s, 'claude-code');
        await shootSettings('settings-claude-code');
        await unfolded(s, 'claude-1');
        await shootSettings('settings-claude-endpoint');
        await s.getByTestId('ai-entry-claude-1').getByTestId('ai-settings').click();
        await s.getByTestId('ai-add').click();
        await shootSettings('settings-add');
        await closeSettings(a);

        const shoot = async (name: string): Promise<void> => {
          await p.mouse.move(2, 2);
          await sleep(500);
          await writeFile(path.join(out, `list-${look.name}-${name}.png`), await p.screenshot({ scale: 'device', animations: 'disabled' }));
        };
        await shoot('bar');
        await p.getByTestId('ai-model').click();
        await listsIn(p, VERSIONS.length + 5);
        await placed(p);
        await shoot('menu');
        await p.getByTestId('ai-side-bar').getByTestId('popover').evaluate((el) => void (el.scrollTop = el.scrollHeight));
        await shoot('menu-end');
      } finally {
        await a.close().catch(() => undefined);
      }
    });
});

// ---------------------------------------------------------------- the pictures

const TYPO = ['a well-made book', 'a well-maed book'] as const;
const FIXED = 'I corrected “maed” to “made” in the first sentence of the introduction. Other things you might change:\n\n1. **Line 27** could say *a well-made page* to avoid repeating “book”.\n2. The third sentence could be split in two.\n3. `\\ref` to a section is written with a tie, as you do elsewhere:\n\n```latex\nSection~\\ref{sec:history} describes that practice.\n```';

describe('pictures of the AI side bar', { skip: PICTURES === '' || THEMES.length > 0 }, () => {
  test('to be looked at', { timeout: 900_000 }, async (t) => {
    const out = path.resolve(PICTURES);
    await mkdir(out, { recursive: true });
    const project = path.join(tmp, 'article');
    await cp(path.join(REPO, 'corpus', 'article'), project, { recursive: true });
    const source = (await readFile(path.join(project, 'main.tex'), 'utf8')).replace(TYPO[0], TYPO[1]);
    await writeFile(path.join(project, 'main.tex'), source);
    server.models = [
      { id: 'NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp', loaded: true },
      { id: 'gemma-4-26b-a4b-it-4bit', loaded: false },
      { id: 'Llama-4-Scout-17B-16E-Instruct-4bit', loaded: false },
    ];
    const taken: string[] = [];

    await allow(path.join(tmp, 'pictures'), project);
    let a = await launch(path.join(tmp, 'pictures'), settings(), {}, ['--force-device-scale-factor=2']);
    t.after(() => a.close());

    // Playwright pins pages to light; null lets them follow the application
    const follow = (): Promise<void> => a.page.emulateMedia({ colorScheme: null });
    const resize = (width: number, height: number): Promise<void> =>
      a.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), [width, height] as const);
    const frames = (): Promise<unknown> => a.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const shoot = async (name: string): Promise<void> => {
      await sleep(700);
      await frames();
      await writeFile(path.join(out, `${name}.png`), await a.page.screenshot({ scale: 'device', animations: 'disabled' }));
      taken.push(name);
    };
    const theme = async (name: 'light' | 'dark'): Promise<void> => {
      await a.clickMenu(`theme-${name}`);
      await waitUntil(`${name} theme`, async () => (await a.page.evaluate(() => document.documentElement.dataset['theme'])) === name);
    };
    const both = async (name: string): Promise<void> => {
      await theme('light');
      await shoot(`light-${name}`);
      await theme('dark');
      await shoot(`dark-${name}`);
      await theme('light');
    };
    const openPictures = async (): Promise<void> => {
      await follow();
      await resize(1280, 820);
      await openProject(a, project);
      await settledAfter(a, -1);
      await a.clickMenu('zoom-fit-width');
    };
    const drag = async (to: number): Promise<void> => {
      const edge = (await a.page.getByTestId('ai-edge').boundingBox())!;
      const bar = (await a.page.getByTestId('ai-side-bar').boundingBox())!;
      await a.page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
      await a.page.mouse.down();
      await a.page.mouse.move(bar.x + bar.width - to, edge.y + 200, { steps: 5 });
      await a.page.mouse.up();
      await a.page.mouse.move(2, 2);
      // saved a moment after the drag, as the left side bar's width: a theme chosen before would undo it
      await waitUntil(`the width ${to} saved`, async () => (JSON.parse(await readFile(path.join(tmp, 'pictures', 'settings.json'), 'utf8')) as { ui: { aiBarWidth: number } }).ui.aiBarWidth === to);
      assert.equal(Math.round((await a.page.getByTestId('ai-side-bar').boundingBox())!.width), to);
    };
    const menu = async (): Promise<void> => {
      await a.page.getByTestId('ai-model').click();
      await waitUntil('the models', async () => (await a.page.getByTestId('ai-menu-model').count()) >= 3);
      await waitUntil('Claude Code answered', async () => !(await a.page.getByTestId('ai-menu-claude-code').textContent())!.includes('Looking'));
    };
    const asked = async (words: string, replies: Reply[], expected: string): Promise<void> => {
      server.replies.push(...replies);
      await say(a, words);
      await answered(a, expected);
      await a.page.mouse.move(2, 2);
    };
    const fixIt = async (): Promise<void> => {
      await select(a, 27, 'a well-maed book');
      await asked('Fix the typo here, and list anything else you would change.', [edit('main.tex', TYPO[1], TYPO[0], 'Let me fix it. '), says(FIXED)], 'Section~');
    };
    const undoEdit = async (): Promise<void> => {
      await undo(a);
      await waitUntil('undone', async () => (await text(a)) === source);
    };

    await openPictures();
    await a.clickMenu('toggle-ai-bar');
    await a.page.getByTestId('ai-side-bar').waitFor();
    await both('01-empty-no-model');
    await menu();
    await both('02-menu');
    await a.page.getByTestId('ai-menu-openai').getByTestId('ai-menu-model').first().click();
    await both('03-empty');

    await fixIt();
    await sleep(1500);
    await both('04-answer');
    await a.page.getByTestId('ai-apa7').click();
    await resize(1600, 900);
    await drag(700);
    await both('05-width-700');
    await drag(240);
    await both('06-width-240');
    await menu();
    await both('07-menu-at-240');
    // (Escape in the input closes the menu, which was opened with the mouse)
    await input(a).press('Escape');
    await waitUntil('the menu closed', async () => (await a.page.getByTestId('ai-menu').count()) === 0);
    await drag(340);
    await resize(1280, 820);
    await a.page.getByTestId('ai-apa7').click();

    // the server's error, and a message with several lines being written
    await asked('Tighten the abstract.', [(res) => void res.end(`data: ${JSON.stringify({ error: { message: 'Model Qwen3.6-35B-A3B-4bit failed to load: not enough memory (needs 21.4 GB).' } })}\n\n`)], 'not enough memory');
    await input(a).fill('Try again, and keep these:\n- the order of the sentences\n- the citations');
    await both('08-error');
    await input(a).fill('');

    // a model that thinks for a while: its seconds are counted
    server.replies.push(() => undefined);
    await say(a, 'Is the argument of the second section sound?');
    await waitUntil('the seconds', async () => /[6-9] s$/.test((await a.page.getByTestId('ai-thinking').last().textContent()) ?? ''), 15_000);
    await a.page.mouse.move(2, 2);
    await both('09-thinking');
    await send(a).click();

    // a running answer
    server.replies.push((res) => void res.write(chunk({ content: 'Here is a shorter abstract. I kept the three claims of the old one and ' })));
    await say(a, 'Shorten the abstract.');
    await waitUntil('the words', async () => (await answer(a).textContent())!.includes('three claims'));
    await a.page.mouse.move(2, 2);
    await both('10-running');
    await send(a).click();

    const vsix = process.env.TEXFORGE_AI_PICTURES_THEME;
    if (vsix) {
      await undoEdit();
      await a.clickMenu('open-settings');
      await waitUntil('Settings', () => a.app.windows().some((w) => w.url().endsWith('/settings.html')), 15_000);
      const s = a.app.windows().find((w) => w.url().endsWith('/settings.html'))!;
      await s.getByTestId('section-tab-themes').click();
      await a.path('open-file', path.resolve(vsix));
      await s.getByTestId('theme-install-file').click();
      await waitUntil('the theme installed', async () => (await s.getByTestId('theme-report').innerText()).startsWith('Installed'), 30_000);
      await a.app.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().endsWith('/settings.html')) w.close();
      });
      await a.page.getByTestId('ai-new').click();
      await sleep(1000);
      await shoot('theme-01-empty');
      await fixIt();
      await sleep(1500);
      await shoot('theme-02-answer');
      await menu();
      await shoot('theme-03-menu');
      await input(a).press('Escape');
    }
    await a.clickMenu('save-all');
    await a.close();

    // Claude Code, signed out
    a = await launch(path.join(tmp, 'pictures-out'), settings({ ai: { backend: 'claude-code' } }), { FAKE_CLAUDE_AUTH: 'out' }, ['--force-device-scale-factor=2']);
    await openPictures();
    await a.clickMenu('toggle-ai-bar');
    await a.page.getByTestId('ai-side-bar').waitFor();
    await menu();
    await both('10-signed-out-menu');
    await input(a).press('Escape');
    await say(a, 'Check my introduction.');
    await waitUntil('signed out', async () => (await a.page.getByTestId('ai-command').count()) === 1);
    await a.page.mouse.move(2, 2);
    await both('11-signed-out');
    t.diagnostic(`${taken.length} pictures in ${out}: ${taken.join(', ')}`);
  });
});

// ---------------------------------------------------------------- the side bar in colour themes

const NEMO = 'NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp';
const GALLERY_ANSWER = `I fixed “maed”. The second change was not made.

**Two ways to cite**

1. A *narrative* citation names the authors in the sentence.
2. A *parenthetical* one keeps them in brackets, with \`\\parencite\`.

| Form | Command |
|---|---|
| Narrative | \\textcite |
| Parenthetical | \\parencite |

In a table of your document:

\`\`\`latex
\\begin{tabular}{ll}
  Narrative     & \\verb|\\textcite|  \\\\
  Parenthetical & \\verb|\\parencite| \\\\
\\end{tabular}
\`\`\``;

interface Unread {
  what: string;
  ratio: number;
  color: string;
  on: string;
}

/**
 * What of the side bar and its menu the computed colours say cannot be read well, the browser
 * mixing the see-through ones: a text under 4.5 : 1 on what lies behind it, and under 3 : 1 the
 * switch (its knob on its track, the track on the bar) and the focus ring.
 */
const unread = (a: App): Promise<Unread[]> =>
  a.page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    /** The colour of `layers` painted one on another, on white. */
    const painted = (layers: string[]): number[] => {
      for (const layer of ['#fff', ...layers]) {
        ctx.fillStyle = layer;
        ctx.fillRect(0, 0, 1, 1);
      }
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const behind = (el: Element | null): string[] => (el ? [...behind(el.parentElement), getComputedStyle(el).backgroundColor] : []);
    const light = (c: number[]): number => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const hex = (c: number[]): string => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    const found: Array<{ what: string; ratio: number; color: string; on: string }> = [];
    const check = (what: string, layers: string[], color: string, least: number): void => {
      const on = painted(layers);
      const drawn = painted([...layers, color]);
      const [hi, lo] = [light(drawn), light(on)].sort((p, q) => q - p);
      const ratio = (hi! + 0.05) / (lo! + 0.05);
      if (ratio < least) found.push({ what, ratio: Math.round(ratio * 100) / 100, color: hex(drawn), on: hex(on) });
    };
    for (const root of document.querySelectorAll('.ai-side-bar, .ai-menu')) {
      const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = texts.nextNode(); n; n = texts.nextNode()) {
        const el = n.parentElement!;
        const words = n.textContent!.trim();
        // (what cannot be used need not be read so well)
        if (words && el.checkVisibility() && !el.closest('.ai-hidden, [aria-disabled="true"]')) check(`${el.className || el.tagName} “${words.slice(0, 30)}”`, behind(el), getComputedStyle(el).color, 4.5);
      }
      for (const field of root.querySelectorAll('textarea')) check('the input’s words', behind(field), getComputedStyle(field).color, 4.5);
      for (const track of root.querySelectorAll('.ai-switch-track')) {
        const style = getComputedStyle(track);
        const on = track.closest('[aria-checked="true"]') !== null;
        const bar = behind(track.parentElement);
        // off, the track is an outline (an inset shadow) in the colour of the knob
        const knob = getComputedStyle(track, '::after').backgroundColor;
        if (on) check('the switch’s track on the bar', bar, style.backgroundColor, 3);
        check('the switch’s knob', on ? [...bar, style.backgroundColor] : bar, knob, 3);
      }
    }
    const focus = document.activeElement;
    if (focus?.closest('.ai-side-bar') && focus.matches(':focus-visible')) {
      const style = getComputedStyle(focus);
      const ring = style.outlineStyle === 'none' ? style.borderTopColor : style.outlineColor;
      check('the focus ring', behind(focus.parentElement), ring, 3);
    }
    return found;
  });

/** Install the theme of `file` through Settings; its first theme is then in use. */
async function installTheme(a: App, userData: string, file: string): Promise<string> {
  await a.clickMenu('open-settings');
  await waitUntil('Settings', () => a.app.windows().some((w) => w.url().endsWith('/settings.html')), 15_000);
  const s = a.app.windows().find((w) => w.url().endsWith('/settings.html'))!;
  await s.getByTestId('section-tab-themes').click();
  await a.path('open-file', path.resolve(file));
  await s.getByTestId('theme-install-file').click();
  await waitUntil('the theme installed', async () => (await s.getByTestId('theme-report').innerText()).startsWith('Installed'), 30_000);
  await a.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().endsWith('/settings.html')) w.close();
  });
  const { ui } = JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as { ui: { colorTheme: string } };
  assert.ok(ui.colorTheme, 'a colour theme is in use');
  return ui.colorTheme;
}

describe('pictures of the AI side bar in colour themes', { skip: PICTURES === '' || THEMES.length === 0 }, () => {
  const looks = [
    { name: 'light', theme: 'light', file: '' },
    { name: 'dark', theme: 'dark', file: '' },
    ...THEMES.map((file) => ({ name: path.basename(file).replace(/(\.theme[^.]*)?\.(vsix|json)$|-color-theme\.json$/, ''), theme: 'light', file })),
  ];
  for (const look of looks)
    test(look.name, { timeout: 600_000 }, async (t) => {
      const out = path.resolve(PICTURES);
      await mkdir(out, { recursive: true });
      const dir = path.join(tmp, `theme-${look.name}`);
      const project = path.join(dir, 'article');
      await mkdir(dir, { recursive: true });
      await cp(path.join(REPO, 'corpus', 'article'), project, { recursive: true });
      await writeFile(path.join(project, 'main.tex'), (await readFile(path.join(project, 'main.tex'), 'utf8')).replace(TYPO[0], TYPO[1]));
      server.models = [{ id: NEMO, loaded: true }, { id: 'gemma-4-26b-a4b-it-4bit', loaded: false }, { id: 'Llama-4-Scout-17B-16E-Instruct-4bit', loaded: false }];
      const userData = path.join(tmp, `t${looks.indexOf(look)}`);
      await allow(userData, project);
      // the stand-in's answers warn of a limit, as the real program's do near one (for '6-limit')
      const reset = new Date(Date.now() + 4 * 86_400_000);
      reset.setHours(10, 0, 0, 0);
      const warning = { status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.82, resetsAt: reset.getTime() / 1000 };
      const a = await launch(userData, settings({ ai: { model: NEMO }, ui: { theme: look.theme } }), { FAKE_CLAUDE_LIMIT: JSON.stringify(warning) }, ['--force-device-scale-factor=2']);
      t.after(() => a.close());
      // Playwright pins pages to light; null lets them follow the application
      await a.page.emulateMedia({ colorScheme: null });
      await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 900));
      await openProject(a, project);
      await settledAfter(a, -1);
      await a.clickMenu('zoom-fit-width');
      if (look.file) t.diagnostic(`theme in use: ${await installTheme(a, userData, look.file)}`);
      await a.clickMenu('toggle-ai-bar');
      await a.page.getByTestId('ai-apa7').click();

      const found = new Map<string, Unread>();
      const shoot = async (name: string): Promise<void> => {
        await a.page.mouse.move(2, 2);
        await sleep(700);
        await a.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await writeFile(path.join(out, `${look.name}-${name}.png`), await a.page.screenshot({ scale: 'device', animations: 'disabled' }));
        for (const u of await unread(a)) found.set(`${u.what} ${u.color} ${u.on}`, u);
      };
      const transcript = a.page.locator('.ai-transcript');

      // an edit made, one refused, and an answer with a list, a table and code
      await select(a, 27, 'a well-maed book');
      server.replies.push(
        edit('main.tex', TYPO[1], TYPO[0], 'Let me fix it. '),
        edit('main.tex', 'words that are not in the file', 'x'),
        says(GALLERY_ANSWER),
      );
      await say(a, 'Fix the typo, and show the two ways to cite in a short table.');
      await answered(a, 'tabular');
      await transcript.evaluate((el) => (el.scrollTop = 0));
      await shoot('1-answer');
      await transcript.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await shoot('2-answer-end');

      // an error, then a model that thinks; the input has the focus
      server.replies.push((res) => void res.end(`data: ${JSON.stringify({ error: { message: 'Model failed to load: not enough memory (needs 21.4 GB).' } })}\n\n`));
      await say(a, 'Tighten the abstract.');
      await answered(a, 'not enough memory');
      server.replies.push(() => undefined);
      await say(a, 'Try again.');
      await waitUntil('the seconds', async () => /[5-9] s$/.test((await a.page.getByTestId('ai-thinking').last().textContent()) ?? ''), 15_000);
      await input(a).fill('And keep the citations');
      await input(a).focus();
      await shoot('3-busy');

      // the model menu
      await a.page.getByTestId('ai-model').click();
      await waitUntil('the models', async () => (await a.page.getByTestId('ai-menu-model').count()) >= 3);
      await waitUntil('Claude Code answered', async () => !(await a.page.getByTestId('ai-menu-claude-code').textContent())!.includes('Looking'));
      await shoot('4-menu');
      await input(a).press('Escape');
      await waitUntil('the menu closed', async () => (await a.page.getByTestId('ai-menu').count()) === 0);

      // the keyboard on the switch
      await input(a).focus();
      await a.page.keyboard.press('Shift+Tab');
      assert.equal(await focused(a), 'ai-apa7');
      await shoot('5-focus');
      await send(a).click();

      // Claude Code's warning about a limit of the plan, above the input
      await a.page.getByTestId('ai-new').click();
      await a.page.getByTestId('ai-model').click();
      await a.page.getByTestId('ai-menu-claude-code').locator('[data-model="claude-opus-5-5"]').click();
      await say(a, 'Is the abstract too long?');
      await answered(a, 'Hello wörld.');
      await waitUntil('the warning', () => a.page.getByTestId('ai-limit').isVisible());
      await shoot('6-limit');
      t.diagnostic(`hard to read in ${look.name}: ${JSON.stringify([...found.values()])}`);
    });
});
