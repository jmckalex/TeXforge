/**
 * The tools of the AI side bar in the real app, headless (docs/27-ai-side-bar.md §3): those of
 * TeXforge's MCP server, which main starts for the window, with a small stand-in for an
 * OpenAI-compatible model server. Nothing leaves this Mac, and HOME is a folder of the run's own.
 * The tests run in order, in one app.
 *
 *   off as after an update: a line and its button, no tools and nothing of the project in the
 *   request; turned on in Settings, the question and Allow, then an edit; Disconnect while an answer
 *   runs, Don't Allow and Ask Again; the review with Accept, Reject, Show and Stop; an edit in a file
 *   that is not open, and one ⌘Z for the whole of it; an edit while Korean is composed; pictures to
 *   a model that reads them and to one that does not; a second assistant beside the side bar; no
 *   process left after a window is closed and after quitting; the side bar's own rules beside those
 *   of the MCP server (`ai.tools`).
 *
 *   npm run e2e:ai -w @texforge/app          (builds first)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import http, { type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import type { EditorProbe } from '@texforge/editor';
import type { Page } from 'playwright-core';

import { createToolHost } from '../../src/main/ai/tool-host.ts';
import { NO_PROJECT } from '../../src/main/ai/prompt.ts';
import { alive, APP_DIR, App, sleep, strays, waitUntil } from './harness.ts';

const electronPath = createRequire(import.meta.url)('electron') as string;

const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Tides}
The harbour was measured every hour for a week.
High water came twise a day.
% 메모: 자료를 다시 확인할 것

\\section{Method}
A float in a pipe drove a pen over a drum.
\\input{appendix}
\\end{document}
`;
const APPENDIX = `The pipe was cleaned on Monday.
The drum turned once a day.
% 부록 메모: 펜은 하루에 한 번 바꿨다
`;
const NOTES = `% notes for the second visit
The float stuck on Tuesday.
The pen ran dry on Friday.
% 메모: 다음 주에 다시 잰다
`;

// ---------------------------------------------------------------- the model server

type Reply = (res: ServerResponse) => void | Promise<void>;

const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const begin = (res: ServerResponse): void => void res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });

/** An answer of words. */
const says = (words: string): Reply => (res) => {
  begin(res);
  res.write(chunk({ content: words }));
  res.write(chunk({}, 'stop'));
  res.end('data: [DONE]\n\n');
};

let callNumber = 0;
/** A call of a tool. */
const calls = (name: string, args: object): Reply => (res) => {
  begin(res);
  res.write(chunk({ tool_calls: [{ index: 0, id: `call_${++callNumber}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }));
  res.write(chunk({}, 'tool_calls'));
  res.end('data: [DONE]\n\n');
};

/** A call that replaces each `old` of `file` by its new text. */
const edit = (file: string, ...edits: Array<[string, string]>): Reply => calls('edit_buffer', { file, version: 0, edits: edits.map(([old, fresh]) => ({ old, new: fresh })) });

/** The request is refused, as a server refuses a picture for a model that reads none. */
const refuses = (message: string): Reply => (res) => {
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message } }));
};

class ModelServer {
  url = '';
  /** The body of every request for an answer, in order. */
  readonly chats: any[] = [];
  /** What the next requests for an answer get, in order. */
  readonly replies: Reply[] = [];
  readonly #server = http.createServer((req, res) => void this.#answer(req, res));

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
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url === '/v1/models') return json(200, { data: [{ id: 'tiny-chat' }, { id: 'blind-chat' }] });
    if (req.url !== '/v1/chat/completions') return json(404, { error: { message: 'not here' } });
    this.chats.push(JSON.parse(raw));
    const reply = this.replies.shift();
    if (!reply) return json(500, { error: { message: 'the test has nothing to answer' } });
    await reply(res);
  }
}

// ---------------------------------------------------------------- the run's folders, the app and the window

let tmp = '';
let home = '';
let bin = '';
let proj = '';
let userData = '';
const server = new ModelServer();

/** The app's settings, as after an update: nothing says that an assistant may connect. */
const settings = (): Record<string, unknown> => ({
  editor: { autosave: 'off', spellcheck: false, wrap: { mode: 'off', column: 80 } },
  ui: { theme: 'light' },
  ai: { backend: 'openai', omlx: false, address: server.url, model: 'tiny-chat', claudeModel: '', claudePath: path.join(tmp, 'no-claude') },
});

const environment = (): Record<string, string> => ({ PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter), HOME: home });

function launch(start?: Record<string, unknown>): Promise<App> {
  return App.launch({ userData, ...(start ? { settings: start } : {}), warmFormats: true, args: ['--use-mock-keychain'], env: environment() });
}

const saved = async (): Promise<Record<string, any>> => JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as Record<string, any>;

/** The processes of the tools' servers for the project `dir`: TeXforge itself, run as its MCP server. */
function toolServers(dir: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', '--', `--project ${dir}`], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

// the editor's probe: the function is this file's own, never data
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (p: Page): Promise<string> => probe(p, (ed) => ed.text());
const front = (p: Page): Promise<string | null> => probe(p, (ed) => ed.file());
/** The cursor at the end of line `line`. */
const atEndOf = (p: Page, line: number): Promise<void> => probe(p, (ed, x: number) => ed.select(ed.pos(x, 10_000)), line);

const input = (p: Page) => p.getByTestId('ai-input');
const send = (p: Page) => p.getByTestId('ai-send');
const lastAnswer = (p: Page) => p.getByTestId('ai-answer').last();
const accessLine = (p: Page) => p.getByTestId('ai-access');
const accessButton = (p: Page) => p.getByTestId('ai-access-button');
const toolLines = (p: Page) => lastAnswer(p).getByTestId('ai-tool').allTextContents();
const suggestion = (p: Page) => p.locator('[data-testid="notice"][data-id="assistant-suggestion"]');
const editorHasKeyboard = (p: Page): Promise<boolean> => p.getByTestId('editor-text').evaluate((el) => (el.getRootNode() as Document | ShadowRoot).activeElement === el);

async function say(p: Page, words: string): Promise<void> {
  await input(p).fill(words);
  await input(p).press('Enter');
}

/** The answer has `words` and is over. */
const answered = (p: Page, words: string, timeout = 60_000): Promise<void> =>
  waitUntil(`an answer with “${words}”`, async () => (await lastAnswer(p).textContent().catch(() => ''))!.includes(words) && (await send(p).textContent()) === 'Send', timeout);

const lineSays = async (p: Page, words: string): Promise<void> => {
  try {
    await waitUntil(`the line: “${words}”`, async () => (await accessLine(p).isVisible()) && (await accessLine(p).textContent())!.includes(words));
  } catch (e) {
    throw new Error(`${(e as Error).message}; it says “${await accessLine(p).textContent()}”, visible: ${await accessLine(p).isVisible()}`);
  }
};

async function openProject(a: App, folder: string): Promise<void> {
  await a.path('open-folder', folder);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await front(a.page).catch(() => null)) === 'main.tex', 60_000);
  const status = a.page.getByTestId('status-phase');
  await waitUntil('typeset', async () => (await status.getAttribute('data-phase')) === 'settled', 180_000);
}

async function tab(p: Page, file: string): Promise<void> {
  await p.locator(`[data-testid="editor-tab"][data-file="${file}"]`).click();
  await waitUntil(`${file} on screen`, async () => (await front(p)) === file);
}

async function undo(p: Page): Promise<void> {
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('ControlOrMeta+z');
}

const settingsPage = (a: App): Page | undefined => a.app.windows().find((w) => !w.isClosed() && w.url().endsWith('/settings.html'));

/** A switch of the AI Assistant part, set in the Settings window, which is open or is opened, and closed after. */
async function setSwitch(a: App, name: 'connect' | 'reviewEdits', on: boolean): Promise<void> {
  if (!settingsPage(a)) await a.clickMenu('open-settings');
  await waitUntil('Settings', () => settingsPage(a) !== undefined, 15_000);
  const s = settingsPage(a)!;
  await s.getByTestId('section-tab-assistant').click();
  await s.getByTestId(`setting-assistant.${name}`).setChecked(on);
  await waitUntil(`${name} saved`, async () => (await saved())['assistant']?.[name] === on);
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/settings.html'))!.close());
  await waitUntil('Settings closed', () => settingsPage(a) === undefined);
}

/** The text of every message of a request. */
const sent = (chat: any): string => JSON.stringify(chat.messages);
/** What the tools of the last request's turn answered, in order. */
const told = (chat: any): string[] => (chat.messages as Array<{ role: string; content: string }>).filter((m) => m.role === 'tool').map((m) => m.content);
const pictures = (chat: any): number => sent(chat).split('data:image/png;base64,').length - 1;

// ---------------------------------------------------------------- the checks

describe('the tools of the AI side bar', () => {
  let a: App | null = null;

  before(async () => {
    // short names: a socket's path (the data folder's assistant/live.sock) has at most 103 bytes
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tft-')));
    home = path.join(tmp, 'home');
    bin = path.join(tmp, 'bin');
    proj = path.join(tmp, 'proj');
    userData = path.join(tmp, 'ud');
    await mkdir(home);
    await mkdir(bin);
    await mkdir(proj);
    await writeFile(path.join(proj, 'main.tex'), MAIN);
    await writeFile(path.join(proj, 'appendix.tex'), APPENDIX);
    await writeFile(path.join(proj, 'notes.tex'), NOTES);
    await writeFile(path.join(proj, 'empty.tex'), '');
    await writeFile(path.join(proj, '.latexmkrc'), '# the-words-of-the-hidden-file\n');
    await mkdir(path.join(tmp, 'outside'));
    await writeFile(path.join(tmp, 'outside', 'key.txt'), 'the-words-of-a-secret\n');
    await symlink(path.join(tmp, 'outside', 'key.txt'), path.join(proj, 'linked.txt'));
    await server.listen();
    a = await launch(settings());
    await openProject(a, proj);
    await a.clickMenu('toggle-ai-bar');
    await a.page.getByTestId('ai-side-bar').waitFor();
  });

  after(async () => {
    await a?.close().catch(() => undefined);
    await server.close();
    // the servers of an app that had to be killed
    for (const pid of toolServers(tmp)) if (alive(pid)) process.kill(pid, 'SIGKILL');
    await rm(tmp, { recursive: true, force: true });
  });

  test('off as after an update: a line and a button, nothing of the project sent; turned on in Settings, asked, allowed, edited', async () => {
    const app = a!;
    const p = app.page;
    await lineSays(p, 'turn on “Let an AI assistant connect to the window” in Settings (AI Assistant).');
    assert.equal(await accessButton(p).textContent(), 'Open Settings');
    assert.equal(await p.getByTestId('ai-empty').innerText(), 'Ask a question. The model answers from your words alone, without seeing your project.');

    server.replies.push(says('From your words alone: it may be.'));
    await say(p, 'Is the part on tides too short?');
    await answered(p, 'From your words alone');
    const first = server.chats.at(-1)!;
    assert.equal(first.tools, undefined);
    assert.ok(first.messages.at(-1).content.includes(NO_PROJECT), first.messages.at(-1).content);
    for (const word of ['harbour', 'main.tex', 'appendix', '메모']) assert.ok(!sent(first).includes(word), `${word} is sent`);
    assert.deepEqual(await app.prompts(), []);
    assert.deepEqual(toolServers(proj), []);

    // the button shows Settings at AI Assistant, where it is turned on
    await accessButton(p).click();
    await waitUntil('Settings', () => settingsPage(app) !== undefined, 15_000);
    await waitUntil('its AI Assistant part', async () => (await settingsPage(app)!.getByTestId('section-tab-assistant').getAttribute('aria-selected')) === 'true');
    await setSwitch(app, 'connect', true);
    await lineSays(p, 'With your next message TeXforge asks whether the AI may work in this project.');
    assert.equal(await accessButton(p).textContent(), 'Allow…');
    assert.deepEqual(await app.prompts(), []);

    await app.answer('assistant', 0); // Allow
    server.replies.push(edit('main.tex', ['twise a day', 'twice a day']), says('Corrected.'));
    await say(p, 'Fix the spelling.');
    await answered(p, 'Corrected.');
    assert.ok((await p.locator('[data-outside-edit]').count()) > 0, 'what changed is highlighted');
    const asked = await app.prompts();
    assert.deepEqual(asked.map((x) => [x.purpose, x.message, x.buttons[x.defaultId]]), [['assistant', 'Allow the AI side bar to work in “proj”?', 'Don’t Allow']]);
    assert.equal(await text(p), MAIN.replace('twise', 'twice'));
    assert.deepEqual(await toolLines(p), ['Edited main.tex, line 5Show']);
    assert.equal(await accessLine(p).isVisible(), false);
    const indicator = p.getByTestId('assistant-indicator');
    await waitUntil('the status bar’s line', () => indicator.isVisible());
    assert.match((await indicator.textContent())!, /^AI side bar connected/);
    assert.equal(await indicator.getAttribute('title'), 'The AI side bar is connected to this window: it can read the open files and edit them. Each edit is one step of Edit → Undo.');
    const request = server.chats.at(-2)!;
    assert.equal(request.tools.length, 20);
    assert.ok(request.messages.at(-1).content.includes('file: main.tex'), request.messages.at(-1).content);
    assert.equal(JSON.parse(told(server.chats.at(-1)!).at(-1)!)['outcome'], 'applied');
    assert.ok(toolServers(proj).length > 0);
    await undo(p);
    await waitUntil('undone', async () => (await text(p)) === MAIN);
  });

  test('Disconnect ends a running answer, and nothing more is edited; Don’t Allow, then Ask Again', async () => {
    const app = a!;
    const p = app.page;
    let release = (): void => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const count = server.chats.length;
    server.replies.push(async (res) => {
      await gate;
      await edit('main.tex', ['every hour', 'every half hour'])(res);
    });
    await say(p, 'Say that it was every half hour.');
    await waitUntil('the request', () => server.chats.length > count);
    await p.getByTestId('assistant-disconnect').click();
    // (the answer is drawn a frame after the button says Send)
    await waitUntil('Stopped', async () => (await p.getByTestId('ai-end').last().textContent()) === 'Stopped.' && (await send(p).textContent()) === 'Send');
    release();
    await sleep(700);
    assert.equal(await text(p), MAIN);
    await lineSays(p, 'With your next message TeXforge asks');
    await waitUntil('no status line', async () => !(await p.getByTestId('assistant-indicator').isVisible()));
    await waitUntil('its tools’ server ended', () => toolServers(proj).length === 0, 10_000);

    await app.answer('assistant', 1); // Don't Allow
    await accessButton(p).click();
    await lineSays(p, 'without seeing this project, because you chose Don’t Allow.');
    assert.equal(await accessButton(p).textContent(), 'Ask Again…');
    server.replies.push(says('Only from your words.'));
    await say(p, 'What do you see?');
    await answered(p, 'Only from your words.');
    const chat = server.chats.at(-1)!;
    assert.equal(chat.tools, undefined);
    assert.ok(chat.messages.at(-1).content.includes(NO_PROJECT));
    // nor what the model read before the permission went
    assert.ok(!sent(chat).includes('harbour'), sent(chat));
    assert.equal(await p.getByTestId('assistant-indicator').isVisible(), false);

    await app.answer('assistant', 0);
    await accessButton(p).click();
    await waitUntil('allowed', async () => !(await accessLine(p).isVisible()));
    assert.equal((await app.prompts()).filter((x) => x.purpose === 'assistant').length, 3);
  });

  test('with the review on: Accept, Reject, Show for a file that is not on screen, and Stop', async () => {
    const app = a!;
    const p = app.page;
    await setSwitch(app, 'reviewEdits', true);
    await p.getByTestId('ai-new').click();

    server.replies.push(edit('main.tex', ['twise a day', 'twice a day']), says('Proposed.'));
    await say(p, 'Fix the spelling.');
    await suggestion(p).waitFor({ timeout: 60_000 });
    assert.equal(await suggestion(p).getByTestId('notice-text').textContent(), 'The AI side bar suggests an edit in main.tex.');
    assert.equal(await p.getByTestId('assistant-show').count(), 1, 'Show is there for the file on screen too');
    // (the side bar draws its line a frame after the notice is there)
    await waitUntil('the line says whose turn it is', async () => (await toolLines(p)).join() === 'Waiting for you to accept or reject an edit in main.tex');
    assert.equal(await p.getByTestId('ai-thinking').last().isVisible(), false, 'no Thinking… while it is the user’s turn');
    assert.ok((await p.locator('[data-suggest-delete]').count()) > 0, 'shown in the editor');
    assert.equal(await text(p), MAIN);
    // the user goes on writing in the side bar: a click on Accept leaves the keyboard there
    await p.getByTestId('ai-input').click();
    await p.keyboard.type('Then the');
    await p.getByTestId('assistant-accept').click();
    await p.keyboard.type(' next one');
    await answered(p, 'Proposed.');
    assert.equal(await p.getByTestId('ai-input').inputValue(), 'Then the next one');
    assert.equal(await text(p), MAIN.replace('twise', 'twice'));
    assert.deepEqual(await toolLines(p), ['Edited main.tex, line 5Show']);
    assert.equal(JSON.parse(told(server.chats.at(-1)!).at(-1)!)['outcome'], 'accepted by the user');
    assert.equal(await suggestion(p).count(), 0);
    await undo(p);
    await waitUntil('undone', async () => (await text(p)) === MAIN);

    server.replies.push(edit('main.tex', ['every hour', 'every minute']), says('Left as it was.'));
    await say(p, 'Make it every minute.');
    await suggestion(p).waitFor({ timeout: 60_000 });
    // pressed with a key, the button has the keyboard, and goes: the editor gets it
    await p.getByTestId('assistant-reject').press('Enter');
    await answered(p, 'Left as it was.');
    assert.deepEqual(await toolLines(p), ['You rejected an edit in main.tex']);
    assert.equal(await text(p), MAIN);
    assert.equal(await editorHasKeyboard(p), true);

    server.replies.push(edit('appendix.tex', ['once a day', 'once every day']), says('Shown.'));
    await say(p, 'And in the appendix.');
    await suggestion(p).waitFor({ timeout: 60_000 });
    assert.equal(await suggestion(p).getByTestId('notice-text').textContent(), 'The AI side bar suggests an edit in appendix.tex.');
    assert.equal(await front(p), 'main.tex', 'the file on screen stays');
    await p.getByTestId('assistant-show').click();
    await waitUntil('appendix.tex on screen', async () => (await front(p)) === 'appendix.tex');
    assert.equal(await text(p), APPENDIX);
    assert.ok((await p.locator('[data-suggest-delete], .cm-tf-suggest-ins').count()) > 0, 'shown in the editor');
    // as VoiceOver presses a button: it gets the keyboard, and the click reads as the mouse's
    await p.getByTestId('assistant-accept').evaluate((b) => {
      (b as HTMLElement).focus();
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    await answered(p, 'Shown.');
    assert.equal(await editorHasKeyboard(p), true);
    assert.equal(await text(p), APPENDIX.replace('once a day', 'once every day'));
    await undo(p);
    await waitUntil('undone', async () => (await text(p)) === APPENDIX);
    await tab(p, 'main.tex');

    server.replies.push(edit('main.tex', ['A float', 'A small float']));
    await say(p, 'Make the float small.');
    await suggestion(p).waitFor({ timeout: 60_000 });
    await send(p).click(); // Stop
    await waitUntil('Stopped', async () => (await p.getByTestId('ai-end').last().textContent()) === 'Stopped.');
    await waitUntil('the suggestion gone', async () => (await suggestion(p).count()) === 0 && (await p.locator('[data-suggest-delete], .cm-tf-suggest-ins').count()) === 0);
    assert.deepEqual(await toolLines(p), ['Editing main.tex: stopped']);
    assert.equal(await text(p), MAIN);
    assert.equal(server.replies.length, 0);
    await setSwitch(app, 'reviewEdits', false);
  });

  test('in a project allowed to run programs an edit waits for Accept though the review is off; typed into, Accept changes nothing', async () => {
    const app = a!;
    const p = app.page;
    assert.equal((await saved())['assistant']?.['reviewEdits'], false);
    await app.answer('trust-programs', 0);
    await app.clickMenu('programs-allow');
    await waitUntil('asked', async () => (await app.prompts()).some((x) => x.purpose === 'trust-programs'));
    await waitUntil('typeset again', async () => (await p.getByTestId('status-phase').getAttribute('data-phase')) === 'settled', 180_000);
    await p.getByTestId('ai-new').click();
    server.replies.push(edit('main.tex', ['twise a day', 'twice a day']), says('Left to you.'));
    await say(p, 'Fix the spelling.');
    await suggestion(p).waitFor({ timeout: 60_000 });
    assert.equal(await text(p), MAIN);

    // typed with the keyboard straight behind the text the suggestion is about
    await atEndOf(p, 5);
    await p.getByTestId('editor-text').focus();
    await p.keyboard.press('ArrowLeft');
    await p.keyboard.type('s');
    const typed = MAIN.replace('twise a day.', 'twise a days.');
    assert.equal(await text(p), typed);
    await p.getByTestId('assistant-accept').focus();
    await p.keyboard.press('Enter');
    const notMade = p.locator('[data-testid="notice"][data-id="assistant-not-made"]');
    await notMade.waitFor();
    assert.equal(await notMade.getByTestId('notice-text').textContent(), 'Nothing was changed: the text in main.tex is no longer as it was when the AI suggested its edit.');
    await answered(p, 'Left to you.');
    assert.equal(await suggestion(p).count(), 0);
    assert.equal(await text(p), typed);
    // the keyboard is in the editor (inside its shadow root): ⌘Z there takes the letter back
    const focused = '(() => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; return e?.closest(".cm-editor") != null; })()';
    assert.ok(await p.evaluate(focused), 'the keyboard is in the editor');
    await p.keyboard.press('ControlOrMeta+z');
    await waitUntil('undone', async () => (await text(p)) === MAIN);
    await app.clickMenu('programs-stop');
    await waitUntil('typeset without', async () => (await p.getByTestId('status-phase').getAttribute('data-phase')) === 'settled', 180_000);
  });

  test('an edit that waits goes with its answer when the entry that answers is turned off in Settings', async () => {
    const app = a!;
    const p = app.page;
    await setSwitch(app, 'reviewEdits', true);
    await p.getByTestId('ai-new').click();
    server.replies.push(edit('main.tex', ['every hour', 'every minute']));
    await say(p, 'Every minute.');
    await suggestion(p).waitFor({ timeout: 60_000 });
    await app.clickMenu('open-settings');
    await waitUntil('Settings', () => settingsPage(app) !== undefined, 15_000);
    const s = settingsPage(app)!;
    await s.getByTestId('section-tab-ai').click();
    const on = s.getByTestId('ai-entry-openai').getByTestId('ai-on');
    await on.setChecked(false);
    await waitUntil('Stopped', async () => (await p.getByTestId('ai-end').last().textContent()) === 'Stopped.');
    await waitUntil('the suggestion gone', async () => (await suggestion(p).count()) === 0 && (await p.locator('[data-suggest-delete], .cm-tf-suggest-ins').count()) === 0);
    assert.equal(await text(p), MAIN);
    await on.setChecked(true);
    await setSwitch(app, 'reviewEdits', false);
  });

  test('a file with no text yet is filled by an empty old, behind the one on screen; one with text refuses it', async () => {
    const app = a!;
    const p = app.page;
    await p.getByTestId('ai-new').click();
    server.replies.push(edit('empty.tex', ['', 'The first line.\n']), edit('empty.tex', ['', 'Another start.\n']), says('Begun.'));
    await say(p, 'Begin the empty file.');
    await answered(p, 'Begun.');
    assert.equal(await front(p), 'main.tex');
    const [first, second] = told(server.chats.at(-1)!).slice(-2) as [string, string];
    assert.equal(JSON.parse(first)['outcome'], 'applied', first);
    assert.match(second, /old is empty, which is only for a file that has no text yet\. Give the exact text to replace\./);
    await tab(p, 'empty.tex');
    assert.equal(await text(p), 'The first line.\n');
    await undo(p);
    await waitUntil('empty again', async () => (await text(p)) === '');
    await tab(p, 'main.tex');
  });

  test('an edit of several replacements in a file that is not open: opened behind, and one ⌘Z takes the whole back', async () => {
    const app = a!;
    const p = app.page;
    await p.getByTestId('ai-new').click();
    assert.equal(await p.locator('[data-testid="editor-tab"][data-file="notes.tex"]').count(), 0);
    server.replies.push(edit('notes.tex', ['The float stuck on Tuesday.', 'The float stuck twice on Tuesday.'], ['다음 주에 다시 잰다', '다음 달에 다시 잰다']), says('Both changed.'));
    await say(p, 'Change the notes.');
    await answered(p, 'Both changed.');
    assert.equal(await front(p), 'main.tex');
    assert.deepEqual(await toolLines(p), ['Edited notes.tex, lines 2 to 4Show']);
    await tab(p, 'notes.tex');
    assert.equal(await text(p), NOTES.replace('stuck on', 'stuck twice on').replace('다음 주에', '다음 달에'));
    await undo(p);
    await waitUntil('all of it undone', async () => (await text(p)) === NOTES);
    await tab(p, 'main.tex');
  });

  test('an edit of a line in which Korean is being composed waits for the syllable’s end, and keeps it', async () => {
    const app = a!;
    const p = app.page;
    const cdp = await app.app.context().newCDPSession(p);
    /** As an input method does: the syllable as it is being composed. */
    const ime = (t: string): Promise<unknown> => cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
    await p.getByTestId('ai-new').click();
    let release = (): void => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const count = server.chats.length;
    server.replies.push(async (res) => {
      await gate;
      await edit('main.tex', ['다시 확인할 것', '한 번 더 확인할 것'])(res);
    }, says('Reworded.'));
    await say(p, 'Reword the note.');
    await waitUntil('the request', () => server.chats.length > count);
    await atEndOf(p, 6);
    await p.getByTestId('editor-text').focus();
    await sleep(300);
    await ime('ㅎ');
    await ime('하');
    release();
    await sleep(1000);
    assert.ok((await text(p)).includes('다시 확인할 것하'), 'held back while composing');
    await ime('함');
    await cdp.send('Input.insertText', { text: '함' });
    await answered(p, 'Reworded.');
    assert.equal(await text(p), MAIN.replace('다시 확인할 것', '한 번 더 확인할 것함'));
    await undo(p);
    await waitUntil('the edit undone, the syllable stays', async () => (await text(p)) === MAIN.replace('다시 확인할 것', '다시 확인할 것함'));
    await undo(p);
    await waitUntil('undone', async () => (await text(p)) === MAIN);
  });

  test('a page and a snippet as pictures, to a model that reads them; to one that does not, words and a note', async () => {
    const app = a!;
    const p = app.page;
    await p.getByTestId('ai-new').click();
    server.replies.push(calls('page_image', { page: 1, dpi: 50 }), says('I see the page.'));
    await say(p, 'Look at the first page.');
    await answered(p, 'I see the page.', 180_000);
    assert.deepEqual(await toolLines(p), ['Looked at page 1']);
    let chat = server.chats.at(-1)!;
    assert.ok(told(chat).at(-1)!.endsWith('The picture follows in the next message.'), told(chat).at(-1));
    assert.equal(chat.messages.at(-1).role, 'user');
    assert.equal(pictures(chat), 1);

    server.replies.push(calls('render_snippet', { latex: '$h(t) = a \\cos(\\omega t)$' }), says('Typeset it.'));
    await say(p, 'Try the formula.');
    await answered(p, 'Typeset it.', 180_000);
    assert.deepEqual(await toolLines(p), ['Tried out a piece of LaTeX']);
    chat = server.chats.at(-1)!;
    assert.equal(pictures(chat), 1, 'the pictures of the answer before are not kept');
    assert.equal(await p.getByTestId('ai-note').count(), 0);

    await p.getByTestId('ai-model').click();
    await p.getByTestId('ai-menu-model').filter({ hasText: 'blind-chat' }).click();
    await waitUntil('the model', async () => (await p.getByTestId('ai-model').textContent()) === 'blind-chat▾');
    await p.getByTestId('ai-new').click();
    server.replies.push(calls('page_image', { page: 1, dpi: 50 }), refuses('this model does not support image input'), says('Without the picture then.'));
    await say(p, 'Look at the page again.');
    await answered(p, 'Without the picture then.', 180_000);
    chat = server.chats.at(-1)!;
    assert.equal(pictures(chat), 0);
    assert.ok(told(chat).at(-1)!.includes('this model cannot see pictures'), told(chat).at(-1));
    assert.deepEqual(await p.getByTestId('ai-note').allTextContents(), ['This model does not read pictures, so it works without them.']);
    server.replies.push(calls('page_image', { page: 1, dpi: 50 }), says('Words only.'));
    await say(p, 'Once more.');
    await answered(p, 'Words only.', 180_000);
    assert.equal(pictures(server.chats.at(-1)!), 0);
    assert.equal(await p.getByTestId('ai-note').count(), 1, 'said once in a conversation');
    await p.getByTestId('ai-model').click();
    await p.getByTestId('ai-menu-model').filter({ hasText: 'tiny-chat' }).click();
    await waitUntil('the model', async () => (await p.getByTestId('ai-model').textContent()) === 'tiny-chat▾');
  });

  test('a second assistant beside the side bar: both are counted', async () => {
    const app = a!;
    const indicator = app.page.getByTestId('assistant-indicator');
    const log: string[] = [];
    const host = createToolHost({
      command: () => ({ command: electronPath, args: [APP_DIR, '--project', proj], env: { ...(process.env as Record<string, string>), HOME: home, TEXFORGE_MCP: '1', TEXFORGE_USER_DATA: userData, TEXFORGE_HEADLESS: '1' } }),
      client: { name: 'Second Assistant', version: '1' },
      log: (line) => log.push(line),
    });
    try {
      const state = await host.call('editor_state', {});
      assert.ok(state.ok, `${JSON.stringify(state.content)}\n${log.join('\n')}`);
      await waitUntil('both counted', async () => (await indicator.textContent())!.startsWith('2 assistants connected'), 10_000);
      assert.match((await indicator.getAttribute('title'))!, /\((AI side bar, Second Assistant|Second Assistant, AI side bar)\)/);
    } finally {
      host.close();
      await host.ended();
    }
    await waitUntil('the side bar alone', async () => (await indicator.textContent())!.startsWith('AI side bar connected'), 10_000);
  });

  test('no process left after a window is closed, and after quitting', async () => {
    const app = a!;
    const other = path.join(tmp, 'other');
    await mkdir(other);
    await writeFile(path.join(other, 'main.tex'), MAIN.replace('\\input{appendix}\n', ''));
    await app.path('open-folder', other);
    await app.clickMenu('open-folder');
    await waitUntil('the second window', () => app.app.windows().length === 2);
    const second = app.app.windows().find((w) => w !== app.page)!;
    await second.getByTestId('ai-side-bar').waitFor({ timeout: 60_000 });
    await waitUntil('its file', async () => (await front(second).catch(() => null)) === 'main.tex', 60_000);
    await app.answer('assistant', 0);
    server.replies.push(calls('list_tabs', {}), says('One tab.'));
    await say(second, 'Which tabs are open?');
    await answered(second, 'One tab.', 180_000);
    assert.ok(toolServers(other).length > 0 && toolServers(proj).length > 0, 'a server for each window');
    await (await app.app.browserWindow(second)).evaluate((w) => w.close());
    await waitUntil('the second window’s server ended', () => toolServers(other).length === 0, 10_000);
    assert.ok(toolServers(proj).length > 0, 'the first window’s goes on');

    await app.clickMenu('save-all');
    await app.app.evaluate(({ app: electron }) => electron.quit()).catch(() => undefined);
    await waitUntil('the app has quit', () => !alive(app.mainPid!), 30_000);
    await waitUntil('no process left', () => toolServers(proj).length === 0 && strays(userData).length === 0, 10_000);
    a = null;
  });

  test('the side bar’s own rules beside those of the MCP server: a link, a hidden file, \\write18, the cursor moved', async () => {
    /** The four calls, with the cursor moved from the end of line 4 to the end of line 9 before the last. */
    const four = async (p: Page): Promise<string[]> => {
      await p.getByTestId('ai-new').click();
      await atEndOf(p, 4);
      let release = (): void => undefined;
      const gate = new Promise<void>((done) => (release = done));
      const count = server.chats.length;
      server.replies.push(
        calls('read_file', { path: 'linked.txt' }),
        calls('read_file', { path: '.latexmkrc' }),
        edit('main.tex', ['twise a day.', 'twise a day.\n\\immediate\\write18{date}']),
        async (res) => {
          await gate;
          await calls('insert_at_cursor', { text: ' It was cold.' })(res);
        },
        says('Done.'),
      );
      await say(p, 'Do the four things.');
      await waitUntil('the fourth request', () => server.chats.length >= count + 4, 180_000);
      await atEndOf(p, (await text(p)).split('\n').findIndex((l) => l.startsWith('A float')) + 1);
      release();
      await answered(p, 'Done.', 180_000);
      return told(server.chats.at(-1)!);
    };
    const start = async (): Promise<App> => {
      const app = await launch();
      await openProject(app, proj);
      if (!(await app.page.getByTestId('ai-side-bar').isVisible())) await app.clickMenu('toggle-ai-bar');
      await app.page.getByTestId('ai-side-bar').waitFor();
      // as at the start: nothing of the session before is left in the buffer
      assert.equal(await text(app.page), MAIN);
      return app;
    };
    // (the app of the tests before, if one of them failed before it quit)
    await a?.close();
    await writeFile(path.join(proj, 'main.tex'), MAIN);

    a = await start();
    const own = await four(a.page);
    assert.equal(own[0], 'linked.txt is a link to a file outside the project or to a hidden one, so the side bar does not read it; tell the user.');
    assert.equal(own[1], '.latexmkrc is hidden, so the side bar does not read it; tell the user.');
    assert.match(own[2]!, /which runs programs, so it is not done/);
    assert.equal(JSON.parse(own[3]!)['outcome'], 'applied');
    assert.equal(await text(a.page), MAIN.replace('for a week.', 'for a week. It was cold.'), 'where the cursor was');
    assert.ok(!server.chats.some((c) => sent(c).includes('the-words-of-a-secret') || sent(c).includes('the-words-of-the-hidden-file')));
    await a.close();

    const file = path.join(userData, 'settings.json');
    const s = await saved();
    await writeFile(file, JSON.stringify({ ...s, ai: { ...s['ai'], tools: 'mcp' } }));
    a = await start();
    const mcp = await four(a.page);
    for (const answer of mcp) assert.ok(!answer.includes('side bar does not'), answer);
    // the server's own refusal of a link that leads out stands
    assert.match(mcp[0]!, /leads out of the project folder through a symbolic link/);
    assert.ok(mcp[1]!.includes('the-words-of-the-hidden-file'), mcp[1]);
    assert.equal(JSON.parse(mcp[2]!)['outcome'], 'applied');
    assert.equal(JSON.parse(mcp[3]!)['outcome'], 'applied');
    assert.equal(await text(a.page), MAIN.replace('twise a day.', 'twise a day.\n\\immediate\\write18{date}').replace('over a drum.', 'over a drum. It was cold.'), 'where the cursor is');
  });
});
