/**
 * Every kind of backend with the tools, in the running app: Claude Code, a server that speaks
 * OpenAI's API, oMLX and a Claude endpoint, each under both choices of Settings' Tools
 * (`ai.tools`), against stand-ins. Without permission no text and no file name of the project goes
 * out. With it each reads a file, makes an edit that waits for its review, and is given a page as
 * a picture, unless its model reads none. One start of the app serves them all: the choice of
 * tools and the switch that lets an assistant connect are changed in Settings, as the user does.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import http, { type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { Page } from 'playwright-core';

import { NO_PROJECT } from '../../src/main/ai/prompt.ts';
import { alive, App, sleep, waitUntil } from './harness.ts';

const FAKE = fileURLToPath(new URL('../fixtures/fake-claude.mjs', import.meta.url));
/** What may not leave without permission: words of the document and of its second file, and the file's names. */
const MARKS = ['anternfish', 'main.tex', 'nightlog', '조개'];
const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Lanternfish Counts}
The lanternfish were counted teh whole night.
\\input{nightlog}
\\end{document}
`;

// ---------------------------------------------------------------------------- the stand-ins

type Kind = 'openai' | 'omlx' | 'claude';
interface Got {
  headers: http.IncomingHttpHeaders;
  body: { tools?: unknown[] } | null;
}
type Reply = (res: ServerResponse) => void;

const stream = (res: ServerResponse): void => void res.writeHead(200, { 'content-type': 'text/event-stream' });
const json = (res: ServerResponse, status: number, value: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
let calls = 0;

/** OpenAI's stream: words, or one call of a tool. */
const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const chatReply = (first: string, finish: string): Reply => (res) => {
  stream(res);
  res.end(`${first}${chunk({}, finish)}data: [DONE]\n\n`);
};
const chatSays = (words: string): Reply => chatReply(chunk({ content: words }), 'stop');
const chatCalls = (name: string, args: object): Reply =>
  chatReply(chunk({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }), 'tool_calls');

/** Anthropic's stream: one block, text or a call of a tool. */
const messageReply = (block: object, delta: object, stopReason: string): Reply => (res) => {
  stream(res);
  const events = [
    { type: 'message_start', message: { role: 'assistant', content: [] } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason } },
    { type: 'message_stop' },
  ];
  res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
};
const messageSays = (words: string): Reply => messageReply({ type: 'text', text: '' }, { type: 'text_delta', text: words }, 'end_turn');
const messageCalls = (name: string, args: object): Reply => messageReply({ type: 'tool_use', id: `toolu_${++calls}`, name, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(args) }, 'tool_use');

/** A model server: its list, with one model that reads pictures and one that does not, and its chat. */
class Server {
  url = '';
  readonly all: Got[] = [];
  readonly chats: Got[] = [];
  readonly replies: Reply[] = [];
  readonly #server = http.createServer((req, res) => void this.#answer(req, res));
  readonly kind: Kind;

  constructor(kind: Kind) {
    this.kind = kind;
  }

  async listen(): Promise<void> {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
    this.url = `http://127.0.0.1:${(this.#server.address() as { port: number }).port}/v1`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((done) => this.#server.close(done));
  }

  async #answer(req: http.IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = '';
    req.setEncoding('utf8');
    for await (const piece of req) raw += piece as string;
    const got = { headers: req.headers, body: raw ? (JSON.parse(raw) as Got['body']) : null };
    this.all.push(got);
    const url = req.url ?? '';
    if (url.startsWith('/v1/models/status') && this.kind === 'omlx') {
      return json(res, 200, { models: [{ id: 'omlx-see', model_type: 'vlm', loaded: true }, { id: 'omlx-blind', model_type: 'llm', loaded: false }] });
    }
    if (url.startsWith('/v1/models') && !url.startsWith('/v1/models/status')) {
      if (this.kind !== 'claude') return json(res, 200, { data: (this.kind === 'omlx' ? ['omlx-see', 'omlx-blind'] : ['tiny-chat', 'blind-chat']).map((id) => ({ id })) });
      const model = (id: string, pictures: boolean) => ({ id, display_name: id, capabilities: { image_input: { supported: pictures } } });
      return json(res, 200, { data: [model('claude-see', true), model('claude-blind', false)], has_more: false });
    }
    if (url !== (this.kind === 'claude' ? '/v1/messages' : '/v1/chat/completions')) return json(res, 404, { error: { message: 'not here' } });
    this.chats.push(got);
    const reply = this.replies.shift();
    if (!reply) return json(res, 500, { error: { message: 'the test has nothing to answer' } });
    reply(res);
  }
}

const openai = new Server('openai');
const omlx = new Server('omlx');
const claude = new Server('claude');

/** Each kind: its entry, a model that reads pictures and one that does not; Claude Code is the program. */
const KINDS = [
  { id: 'openai-1', model: 'tiny-chat', blind: 'blind-chat', server: openai },
  { id: 'omlx', model: 'omlx-see', blind: 'omlx-blind', server: omlx },
  { id: 'claude-1', model: 'claude-see', blind: 'claude-blind', server: claude },
  { id: 'claude-code', model: '', blind: '', server: null },
] as const;

// ---------------------------------------------------------------------------- the app

let tmp = '';
let project = '';
let log = '';
let a: App | null = null;

/** What the stand-in of Claude Code has noted. */
const noted = async (): Promise<Array<Record<string, unknown>>> =>
  existsSync(log) ? (await readFile(log, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];

const input = (p: Page) => p.getByTestId('ai-input');
const answered = (p: Page, words: string): Promise<void> =>
  waitUntil(`an answer with “${words}”`, async () => (await p.getByTestId('ai-answer').last().textContent().catch(() => ''))!.includes(words) && (await p.getByTestId('ai-send').textContent()) === 'Send', 40_000);
const text = (p: Page): Promise<string> => p.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { text(): string } }).texforgeEditor.text());

async function say(p: Page, words: string): Promise<void> {
  await input(p).fill(words);
  await input(p).press('Enter');
}

async function choose(p: Page, id: string, model: string): Promise<void> {
  await p.getByTestId('ai-model').click();
  await p.getByTestId(`ai-menu-${id}`).locator(`[data-model="${model}"]`).click();
  await waitUntil('the menu closed', async () => (await p.getByTestId('ai-menu').count()) === 0);
}

/** Opens Settings at a part, does `act` there, and closes it. */
async function inSettings(part: 'ai' | 'assistant', act: (s: Page) => Promise<void>): Promise<void> {
  await a!.clickMenu('open-settings');
  const page = (): Page | undefined => a!.app.windows().find((w) => !w.isClosed() && w.url().endsWith('/settings.html'));
  await waitUntil('Settings', () => page() !== undefined, 15_000);
  const s = page()!;
  await s.getByTestId(`section-tab-${part}`).click();
  await act(s);
  await a!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/settings.html'))!.close());
  await waitUntil('Settings closed', () => page() === undefined);
}

const saved = async (): Promise<{ ai: { tools?: string }; assistant?: { connect?: boolean } }> => JSON.parse(await readFile(path.join(tmp, 'u', 'settings.json'), 'utf8')) as never;

/** The choice of tools, made in Settings. */
const useTools = (choice: 'own' | 'mcp'): Promise<void> =>
  inSettings('ai', async (s) => {
    await s.getByTestId('setting-ai.tools').selectOption(choice);
    await waitUntil('the tools chosen', async () => (await saved()).ai.tools === choice);
  });

/** A message to each kind: nothing of the project goes, no tool is offered, and the model is told why. */
async function sendsNothing(state: string): Promise<void> {
  const p = a!.page;
  for (const { id, model, server } of KINDS) {
    const what = `${id}, ${state}`;
    await choose(p, id, model);
    await p.getByTestId('ai-new').click();
    const from = { openai: openai.all.length, omlx: omlx.all.length, claude: claude.all.length, cc: (await noted()).length };
    server?.replies.push((id === 'claude-1' ? messageSays : chatSays)(`hello from ${id}`));
    await say(p, 'Say hello to me.');
    await answered(p, server ? `hello from ${id}` : 'Hello wörld.');
    const sent = JSON.stringify([openai.all.slice(from.openai), omlx.all.slice(from.omlx), claude.all.slice(from.claude), (await noted()).slice(from.cc)]);
    for (const mark of [...MARKS, project]) assert.ok(!sent.includes(mark), `${what}: “${mark}” was sent`);
    assert.ok(sent.includes(NO_PROJECT.slice(0, 60)), `${what}: no sentence that the project may not be seen`);
    if (server) assert.equal(server.chats.at(-1)!.body!.tools, undefined, `${what}: tools without permission`);
  }
}

/** For each kind: a read, an edit that waits for Accept, and page 1 to a model that reads pictures and to one that does not. */
async function worksWithTools(tools: string, first: boolean): Promise<void> {
  const p = a!.page;
  for (const { id, model, blind, server } of KINDS) {
    const what = `${id}, ${tools}`;
    const says = id === 'claude-1' ? messageSays : chatSays;
    const call = id === 'claude-1' ? messageCalls : chatCalls;
    await choose(p, id, model);
    await p.getByTestId('ai-new').click();
    const from = (await noted()).length;

    server?.replies.push(call('read_file', { path: 'main.tex' }), says(`read ${id}`));
    await say(p, server ? 'Read the file.' : 'Read the file. !read');
    await answered(p, server ? `read ${id}` : 'Done:');
    if (server) {
      assert.equal(server.chats.at(-2)!.body!.tools?.length, 20, `${what}: the tools`);
      assert.ok(JSON.stringify(server.chats.at(-1)!.body).includes('anternfish'), `${what}: the read gave no text`);
    } else assert.ok((await noted()).slice(from).some((e) => e['tool'] === 'read_file' && JSON.stringify(e['answer']).includes('anternfish')), `${what}: the read gave no text`);

    server?.replies.push(call('edit_buffer', { file: 'main.tex', version: 0, edits: [{ old: 'teh', new: 'the' }] }), says(`edited ${id}`));
    await say(p, server ? 'Fix it.' : 'Fix it. !edit');
    await p.locator('[data-testid="notice"][data-id="assistant-suggestion"]').waitFor({ timeout: 40_000 });
    assert.equal(await text(p), MAIN, `${what}: edited before Accept`);
    await p.getByTestId('assistant-accept').click();
    await answered(p, server ? `edited ${id}` : 'Done:');
    assert.equal(await text(p), MAIN.replace('teh', 'the'), `${what}: not edited after Accept`);
    await p.getByTestId('editor-text').focus();
    await p.keyboard.press('Meta+z');
    await waitUntil('undone', async () => (await text(p)) === MAIN);

    if (!server) continue;
    const picture = (): boolean => /data:image\/png;base64,|"media_type":"image\/png"/.test(JSON.stringify(server.chats.at(-1)!.body));
    server.replies.push(call('page_image', { page: 1 }), says(`seen ${id}`));
    await say(p, 'Look at page 1.');
    await answered(p, `seen ${id}`);
    assert.ok(picture(), `${what}: the model that reads pictures got none`);

    await choose(p, id, blind);
    // a server that says nothing of its models refuses the picture itself, the first time: the
    // model is known from then on, as long as the app runs
    const refusal: Reply[] = id === 'openai-1' && first ? [(res) => json(res, 400, { error: { message: 'This model does not support image input.' } })] : [];
    server.replies.push(call('page_image', { page: 1 }), ...refusal, says(`blindly ${id}`));
    await say(p, 'Look at page 1 again.');
    await answered(p, `blindly ${id}`);
    assert.ok(!picture(), `${what}: the model that reads no pictures got one`);
    assert.match((await p.getByTestId('ai-side-bar').textContent())!, /does not read pictures/, what);
  }
}

describe('each kind of backend with the tools, under both choices of them', () => {
  before(async () => {
    // (short names: the assistant's socket lies in the data folder, and its path may have 103 bytes)
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tk-')));
    const home = path.join(tmp, 'home');
    const bin = path.join(tmp, 'bin');
    project = path.join(tmp, 'deep-sea-notes');
    log = path.join(tmp, 'claude.jsonl');
    await mkdir(path.join(home, '.omlx'), { recursive: true });
    await mkdir(bin);
    await mkdir(project);
    await symlink(FAKE, path.join(bin, 'claude'));
    await symlink(process.execPath, path.join(bin, 'node'));
    await writeFile(path.join(project, 'main.tex'), MAIN);
    await writeFile(path.join(project, 'nightlog.tex'), '조개 표본은 월요일에 씻었다.\n');
    await Promise.all([openai.listen(), omlx.listen(), claude.listen()]);
    // oMLX's stand-in is named in an oMLX settings file of the run's own HOME, never the user's
    await writeFile(path.join(home, '.omlx', 'settings.json'), JSON.stringify({ server: { host: '127.0.0.1', port: Number(new URL(omlx.url).port) }, auth: { api_key: 'key-omlx' } }));

    const entry = (id: string, kind: string, more: object = {}) => ({ id, kind, on: true, name: '', address: '', omlx: false, path: '', ...more });
    a = await App.launch({
      userData: path.join(tmp, 'u'),
      settings: {
        editor: { autosave: 'off', spellcheck: false, wrap: { mode: 'off', column: 80 } },
        ui: { theme: 'light', aiBar: true },
        ai: {
          backends: [entry('claude-code', 'claude-code', { path: path.join(bin, 'claude') }), entry('omlx', 'openai', { omlx: true }), entry('openai-1', 'openai', { address: openai.url }), entry('claude-1', 'claude', { address: claude.url })],
          backend: 'openai-1', models: { omlx: 'omlx-see', 'openai-1': 'tiny-chat', 'claude-1': 'claude-see' }, efforts: {}, favorites: [], tools: 'own', apa7Switch: true,
        },
        assistant: { connect: false, reviewEdits: true },
      },
      warmFormats: true,
      args: ['--use-mock-keychain'],
      env: { PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter), HOME: home, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MCP: 'spawn' },
    });
    assert.equal(await a.app.evaluate(() => process.env.HOME), home);
    await inSettings('ai', async (s) => {
      for (const [id, key] of [['openai-1', 'key-openai'], ['claude-1', 'key-claude']] as const) {
        const row = s.getByTestId(`ai-entry-${id}`);
        await row.getByTestId('ai-settings').click();
        await row.getByTestId('ai-key').fill(key);
        await row.getByTestId('ai-key-save').click();
        await waitUntil('the key saved', async () => (await row.getByTestId('ai-key-remove').getAttribute('aria-disabled')) === 'false');
      }
    });
    await a.path('open-folder', project);
    await a.clickMenu('open-folder');
    await waitUntil('the project open', async () => (await text(a!.page).catch(() => '')).includes('lanternfish'), 60_000);
    await a.page.getByTestId('ai-side-bar').waitFor();
    // (a window still opening its project can lose a menu clicked open)
    await sleep(500);
  });

  after(async () => {
    await a?.close().catch(() => undefined);
    for (const e of await noted()) for (const pid of [e['pid'], e['relay']]) if (typeof pid === 'number' && alive(pid)) process.kill(pid, 'SIGKILL');
    await Promise.all([openai.close(), omlx.close(), claude.close()]);
    await rm(tmp, { recursive: true, force: true });
  });

  test('while no assistant may connect, nothing of the project goes to any of them', async () => {
    await sendsNothing('off, the side bar’s own tools');
    await useTools('mcp');
    await sendsNothing('off, TeXforge’s MCP server');
  });

  test('after Don’t Allow, nothing of the project goes to any of them', async () => {
    await inSettings('assistant', async (s) => {
      await s.getByTestId('setting-assistant.connect').setChecked(true);
      await waitUntil('switched on', async () => (await saved()).assistant?.connect === true);
    });
    await a!.answer('assistant', 1);
    await sendsNothing('not allowed, TeXforge’s MCP server');
    await useTools('own');
    await sendsNothing('not allowed, the side bar’s own tools');
  });

  test('allowed, with the side bar’s own tools: each reads, edits after a review, and sees a page', async () => {
    await a!.answer('assistant', 0);
    await a!.page.getByTestId('ai-access-button').click();
    await waitUntil('allowed', async () => !(await a!.page.getByTestId('ai-access').isVisible()));
    await worksWithTools('the side bar’s own tools', true);
  });

  test('allowed, with TeXforge’s MCP server: the same', async () => {
    await useTools('mcp');
    await worksWithTools('TeXforge’s MCP server', false);
    // and all along each server was sent its own key and no other
    const keys = (s: Server): string[] => [...new Set(s.all.map((g) => `${String(g.headers['authorization'] ?? '')}|${String(g.headers['x-api-key'] ?? '')}`))];
    assert.deepEqual(keys(openai), ['Bearer key-openai|']);
    assert.deepEqual(keys(omlx), ['Bearer key-omlx|']);
    assert.deepEqual(keys(claude), ['Bearer key-claude|key-claude']);
  });
});
