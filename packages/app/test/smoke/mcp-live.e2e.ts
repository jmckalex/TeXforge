/**
 * An AI assistant connected to the open window (docs/23-mcp.md §8, stage B), headless, with a
 * user data folder of the run's own and the setting "Let an AI assistant connect to the window"
 * on:
 *
 *   `tf mcp` finds the app's endpoint file (mode 0600, with the socket and the key), both ends
 *   prove they hold the key, and main asks the project's question once (answered Allow through
 *   the prompt seam); the window shows the indicator. The front buffer is
 *   read with its unsaved text; a tikzpicture is inserted at the cursor, highlighted, and the
 *   window's own typesetting draws it on the page (page_image); one Undo in the editor takes it
 *   away. An edit of text the user has changed since it was read is refused; one read again is
 *   made. Disconnect in the window ends the connection, and the server goes back to the files on
 *   disk; Disconnect also forgot the project's Allow, so a new server is asked again. With the
 *   the setting turned off there is no socket and no endpoint file, and a new server works as in
 *   stage A. The AI side bar's own server (docs/23 §9), which main starts with a ticket for its
 *   answer, is “AI side bar” in the window, is asked about in words of its own, reads the unsaved
 *   buffer and edits it as one Undo step. With a paper in a subfolder, `typeset` names a shared
 *   file whose unsaved changes it did not take (a second app, on that folder).
 *
 *   npm run e2e:mcp-live -w @texforge/app          (builds first)
 */

import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';

import { APP_DIR, App, waitUntil } from './harness.ts';

const REPO = path.resolve(APP_DIR, '..', '..');
const TF = path.join(REPO, 'packages', 'cli', 'src', 'main.ts');

const MAIN = [
  '\\documentclass{article}',
  '\\usepackage{tikz}',
  '\\begin{document}',
  'Figure 1 shows the start.',
  '',
  'Figure 2 shows the rest.',
  '',
  'The end.',
  '\\end{document}',
  '',
].join('\n');
const PICTURE = '\n\\begin{tikzpicture}\\fill (0,0) rectangle (5,4);\\end{tikzpicture}\n';

let tmp = '';
let proj = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (): Promise<string> => probe(a.page, (ed) => ed.text());

type Result = { isError: boolean; text: string; json: Record<string, unknown> | null; image: string | null };

/** `tf mcp` on the project, as an assistant starts it: the handshake, then tools by name. */
class Relay {
  readonly child: ChildProcessWithoutNullStreams;
  readonly #answers = new Map<number, Record<string, unknown>>();
  #id = 0;
  stray = '';
  stderr = '';
  readonly exited: Promise<number | null>;

  constructor(at: { proj: string; userData: string } = { proj, userData: a.userData }) {
    this.child = spawn(process.execPath, ['--no-warnings', TF, 'mcp', '--project', at.proj, '--user-data', at.userData], {
      cwd: REPO,
      stdio: 'pipe',
      env: { ...process.env, TEXFORGE_USER_DATA: at.userData, TEXFORGE_DATA_DIR: at.userData },
    });
    let buf = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (d: string) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          const m = JSON.parse(line) as Record<string, unknown>;
          this.#answers.set(m.id as number, m);
        } catch {
          this.stray += `${line}\n`;
        }
      }
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (d: string) => (this.stderr += d));
    this.exited = new Promise((r) => this.child.on('exit', (code) => r(code)));
  }

  async request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const n = ++this.#id;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
    await waitUntil(`the answer to ${method}`, () => this.#answers.has(n), 300_000);
    return this.#answers.get(n)!;
  }

  async start(): Promise<void> {
    const init = await this.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Test Assistant', version: '1.0' } });
    assert.ok(init.result, JSON.stringify(init));
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
    const m = await this.request('tools/call', { name, arguments: args });
    const r = m.result as { content: Array<{ type: string; text?: string; data?: string }>; isError?: boolean };
    assert.ok(r, `${name}: ${JSON.stringify(m.error)}`);
    const t = r.content.find((c) => c.type === 'text')?.text ?? '';
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(t) as Record<string, unknown>;
    } catch {
      // words, not JSON
    }
    return { isError: r.isError === true, text: t, json, image: r.content.find((c) => c.type === 'image')?.data ?? null };
  }

  /** A tool that must succeed: its JSON. */
  async ok(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const r = await this.call(name, args);
    assert.ok(!r.isError, `${name}: ${r.text}`);
    return r.json ?? { text: r.text };
  }

  async end(): Promise<void> {
    this.child.stdin.end();
    assert.equal(await this.exited, 0, 'the server quits when its input closes');
    assert.equal(this.stray, '', 'nothing but protocol on stdout');
  }
}

/** Dark pixels in a PNG (decoded by Electron in main). */
async function ink(png: string): Promise<number> {
  return a.app.evaluate(({ nativeImage }, b64) => {
    const img = nativeImage.createFromBuffer(Buffer.from(b64, 'base64'));
    const bm = img.toBitmap();
    let n = 0;
    for (let i = 0; i < bm.length; i += 4) if (bm[i]! < 96 && bm[i + 1]! < 96 && bm[i + 2]! < 96) n++;
    return n;
  }, png);
}

const socketOf = (): Promise<{ socket: string; endpointFile: string; state: string }> =>
  a.app.evaluate(() => {
    const t = (globalThis as unknown as { texforgeAssistant: { socket: string; endpointFile: string; status(): { state: string } } }).texforgeAssistant;
    return { socket: t.socket, endpointFile: t.endpointFile, state: t.status().state };
  });

let relay: Relay | null = null;

before(async () => {
  // a short folder: a socket's path has at most 103 bytes
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tfl-')));
  proj = path.join(tmp, 'proj');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  a = await App.launch({ userData: path.join(tmp, 'ud'), warmFormats: true, settings: { editor: { autosave: 'off' }, assistant: { connect: true } } });
  await a.answer('assistant', 0); // Allow
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  relay?.child.kill();
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('connected to the window: read with unsaved text, insert a picture as one Undo step, see it on the page, a stale edit refused, Disconnect', async () => {
  const s = await socketOf();
  assert.equal(s.state, 'listening');
  assert.ok(existsSync(s.socket), 'the socket is there');
  assert.equal(statSync(s.socket).mode & 0o777, 0o600, 'the socket is the user’s only');
  assert.equal(statSync(path.dirname(s.socket)).mode & 0o777, 0o700, 'its folder is the user’s only');
  assert.equal(statSync(s.endpointFile).mode & 0o777, 0o600, 'the endpoint file is the user’s only');
  const endpoint = JSON.parse(readFileSync(s.endpointFile, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(endpoint).sort(), ['endpoint', 'key', 'pid', 'version']);
  assert.equal(endpoint.endpoint, s.socket);
  assert.match(String(endpoint.key), /^[0-9a-f]{64}$/);

  // unsaved text in the window, the cursor at the end of the Figure 2 paragraph
  await probe(a.page, (ed, x: number) => ed.select(ed.pos(x, 10_000)), 6);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText(' Typed, not saved.');

  relay = new Relay();
  await relay.start();
  const info = await relay.ok('project_info');
  assert.deepEqual((info.window as Record<string, unknown>).connected, true, JSON.stringify(info.window));
  const asked = (await a.prompts()).filter((p) => p.purpose === 'assistant');
  assert.equal(asked.length, 1, 'the project’s question, once');
  assert.match(asked[0]!.message + (asked[0]!.detail ?? ''), /Test Assistant/);
  assert.equal(asked[0]!.buttons[asked[0]!.defaultId], 'Don’t Allow');
  const grants = JSON.parse(readFileSync(path.join(a.userData, 'assistant-grants.json'), 'utf8')) as { projects: Record<string, { answer: string }> };
  assert.equal(Object.values(grants.projects)[0]?.answer, 'allow', 'the answer is kept');

  // the indicator, with who is connected
  const indicator = a.page.getByTestId('assistant-indicator');
  await waitUntil('the indicator', () => indicator.isVisible(), 10_000);
  assert.match((await indicator.textContent()) ?? '', /Test Assistant connected/);

  // the front buffer, unsaved text included
  const st = await relay.ok('editor_state');
  assert.equal(st.front, 'main.tex');
  assert.deepEqual(st.cursor, { file: 'main.tex', line: 6, column: 'Figure 2 shows the rest. Typed, not saved.'.length + 1 });
  assert.deepEqual(st.tabs, [{ file: 'main.tex', shown: true, unsaved: true, version: st.front_version }]);
  const read = await relay.call('read_buffer', { line_numbers: false });
  assert.ok(!read.isError, read.text);
  assert.match(read.text, /^main\.tex \(version \d+, unsaved changes\)/);
  assert.match(read.text, /Figure 2 shows the rest\. Typed, not saved\./);
  const version = Number(/version (\d+)/.exec(read.text)![1]);

  // the page as the window typesets it now, before the picture
  const page0 = await relay.call('page_image', { page: 1, dpi: 60, timeout_seconds: 300 });
  assert.ok(!page0.isError && page0.image, page0.text);
  assert.match(page0.text, /TeXforge’s window/);
  const start = await text();

  // a picture at the cursor: in the buffer at once, highlighted, unsaved
  const ins = await relay.ok('insert_at_cursor', { text: PICTURE, file: 'main.tex', version });
  assert.equal(ins.outcome, 'applied');
  assert.equal(ins.unsaved, true);
  await waitUntil('the picture in the buffer', async () => (await text()).includes('\\fill (0,0) rectangle (5,4);'), 5000);
  assert.equal(await text(), start.replace('Typed, not saved.', `Typed, not saved.${PICTURE}`));
  assert.ok((await a.page.locator('[data-outside-edit]').count()) > 0, 'the new text is highlighted');
  assert.equal(await probe(a.page, (ed) => ed.dirty()), true);

  // the window's typesetting draws it
  const page1 = await relay.call('page_image', { page: 1, dpi: 60, timeout_seconds: 300 });
  assert.ok(!page1.isError && page1.image, page1.text);
  const [ink0, ink1] = [await ink(page0.image!), await ink(page1.image!)];
  assert.ok(ink1 > ink0 + 5000, `the picture is on the page (${ink0} → ${ink1} dark pixels)`);

  // one Undo takes it away, and only it (the typed text stays)
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text()) === start, 5000);

  // an edit of text the user changed since it was read: refused, nothing changed
  const r1 = await relay.call('read_buffer', {});
  const v1 = Number(/version (\d+)/.exec(r1.text)![1]);
  await probe(a.page, (ed, x: number) => ed.select(ed.pos(x, 'Figure 1 shows the '.length + 1)), 4);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText('very ');
  await waitUntil('typed', async () => (await text()).includes('Figure 1 shows the very start.'), 5000);
  const typed = await text();
  const stale = await relay.call('edit_buffer', { file: 'main.tex', version: v1, edits: [{ old: 'Figure 1 shows the start.', new: 'Figure 1 shows the beginning.', line: 4 }] });
  assert.equal(stale.isError, true, stale.text);
  assert.match(stale.text, /changed since version \d+ \(it is now \d+\); read the buffer again/);
  assert.equal(await text(), typed, 'nothing changed');

  // read again, and the owner's example: a diagram after Figure 2, by edit_buffer
  const r2 = await relay.call('read_buffer', {});
  const v2 = Number(/version (\d+)/.exec(r2.text)![1]);
  const done = await relay.ok('edit_buffer', { file: 'main.tex', version: v2, edits: [{ old: 'Figure 2 shows the rest. Typed, not saved.', new: `Figure 2 shows the rest. Typed, not saved.${PICTURE}` }] });
  assert.equal(done.outcome, 'applied');
  assert.ok((await text()).includes(`not saved.${PICTURE}`));
  // still not on disk
  assert.equal(await readFile(path.join(proj, 'main.tex'), 'utf8'), MAIN, 'nothing saved');

  // Disconnect in the window
  await a.page.getByTestId('assistant-disconnect').click();
  await waitUntil('the indicator gone', async () => !(await indicator.isVisible()), 10_000);
  const gone = await relay.call('editor_state');
  assert.equal(gone.isError, true);
  assert.match(gone.text, /Not connected to TeXforge’s window \(The user pressed Disconnect/);
  const back = await relay.ok('project_info');
  assert.equal((back.window as Record<string, unknown>).connected, false);
  // the tools go back to the disk
  const disk = await relay.call('read_file', { path: 'main.tex', line_numbers: false });
  assert.ok(!disk.isError && !disk.text.includes('Typed, not saved'), disk.text);
  await relay.end();
  relay = null;

  // Disconnect forgot the project's Allow: a new server is asked again, Don't Allow the default
  const forgotten = JSON.parse(readFileSync(path.join(a.userData, 'assistant-grants.json'), 'utf8')) as { projects: Record<string, unknown> };
  assert.deepEqual(forgotten.projects, {}, 'the answer is forgotten');
  await a.answer('assistant', 1); // Don't Allow, this time
  relay = new Relay();
  await relay.start();
  const again = await relay.ok('project_info');
  assert.equal((again.window as Record<string, unknown>).connected, false);
  assert.match(String((again.window as Record<string, unknown>).why), /Don’t Allow/);
  const asked2 = (await a.prompts()).filter((p) => p.purpose === 'assistant');
  assert.equal(asked2.length, 2, 'asked again after Disconnect');
  assert.equal(asked2[1]!.buttons[asked2[1]!.defaultId], 'Don’t Allow');
  await relay.end();
  relay = null;
});

test('the setting off: no socket, and the server works on the files on disk (stage A)', async () => {
  const file = path.join(a.userData, 'settings.json');
  const s = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...s, assistant: { connect: false, reviewEdits: false } }));
  await waitUntil('the socket removed', async () => (await socketOf()).state === 'off' && !existsSync((await socketOf()).socket), 10_000);
  assert.equal(existsSync((await socketOf()).endpointFile), false, 'the endpoint file removed');

  relay = new Relay();
  await relay.start();
  const info = await relay.ok('project_info');
  const w = info.window as Record<string, unknown>;
  assert.equal(w.connected, false);
  assert.match(String(w.why), /not running|setting/);
  const e = await relay.call('insert_at_cursor', { text: 'x' });
  assert.equal(e.isError, true);
  const t = await relay.ok('typeset', { timeout_seconds: 300 });
  assert.match(String(t.typeset_by), /files as they are on disk/);
  assert.equal(t.status, 'settled');
  await relay.end();
  relay = null;
});

test('MCP support off: the window stops listening whatever its own setting, a running server refuses its tools, one started now offers none', async () => {
  const file = path.join(a.userData, 'settings.json');
  const s = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  const toolsOf = async (r: Relay): Promise<unknown[]> => ((await r.request('tools/list', {})).result as { tools: unknown[] }).tools;
  // the window's own setting on again: listening, and a server with its tools
  await writeFile(file, JSON.stringify({ ...s, assistant: { mcp: true, connect: true, reviewEdits: false } }));
  await waitUntil('listening again', async () => (await socketOf()).state === 'listening', 10_000);
  relay = new Relay();
  await relay.start();
  assert.equal((await toolsOf(relay)).length, 20);
  // MCP support turned off: no socket, though the window's setting is still on
  await writeFile(file, JSON.stringify({ ...s, assistant: { mcp: false, connect: true, reviewEdits: false } }));
  await waitUntil('the socket removed', async () => (await socketOf()).state === 'off' && !existsSync((await socketOf()).socket), 10_000);
  assert.equal(existsSync((await socketOf()).endpointFile), false, 'the endpoint file removed');
  const refused = await relay.call('project_info');
  assert.equal(refused.isError, true);
  assert.match(refused.text, /MCP support is turned off/);
  assert.deepEqual(await toolsOf(relay), []);
  await relay.end();
  // a server started now: the handshake says why, and there are no tools
  relay = new Relay();
  const init = await relay.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Test Assistant', version: '1.0' } });
  assert.match(String((init.result as { instructions: string }).instructions), /MCP support is turned off in TeXforge’s settings/);
  assert.deepEqual(await toolsOf(relay), []);
  assert.match((await relay.call('typeset')).text, /MCP support is turned off/);
  await relay.end();
  relay = null;
  await writeFile(file, JSON.stringify({ ...s, assistant: { mcp: true, connect: false, reviewEdits: false } }));
});

test('the AI side bar’s own server, which main starts with a ticket: named in the window, asked about in words of its own, reads the unsaved buffer and edits it as one Undo step', async () => {
  // a model server of the test's own, which calls two tools and then says it is done
  const chats: Array<{ tools?: unknown[]; messages: Array<{ role: string; content: string }> }> = [];
  const event = (delta: object, finish: string): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const call = (name: string, args: object): string => event({ tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
  const replies = [
    call('read_buffer', { line_numbers: false }),
    call('edit_buffer', { file: 'main.tex', version: 0, edits: [{ old: 'The end. 곁창에서, not saved.', new: '끝. The very end.' }] }),
    event({ content: 'Done.' }, 'stop'),
  ];
  const model = http.createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const piece of req) raw += piece as string;
    if (req.url !== '/v1/chat/completions') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'tiny-chat' }] }));
    chats.push(JSON.parse(raw) as (typeof chats)[number]);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`${replies.shift() ?? event({ content: 'Nothing more.' }, 'stop')}data: [DONE]\n\n`);
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  try {
    // connecting again, and no answer yet, so that main asks the side bar's own question
    const file = path.join(a.userData, 'settings.json');
    const s = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    const ai = { backend: 'openai', omlx: false, address: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, model: 'tiny-chat', claudePath: path.join(tmp, 'no-claude') };
    await writeFile(file, JSON.stringify({ ...s, ai, assistant: { mcp: true, connect: true, reviewEdits: false } }));
    await waitUntil('listening', async () => (await socketOf()).state === 'listening', 10_000);
    await writeFile(path.join(a.userData, 'assistant-grants.json'), JSON.stringify({ version: 1, projects: {} }));
    await a.answer('assistant', 0);
    // unsaved text in the window, at the end of the last paragraph
    await probe(a.page, (ed) => ed.select(ed.text().indexOf('The end.') + 'The end.'.length));
    await a.page.getByTestId('editor-text').focus();
    await a.page.keyboard.insertText(' 곁창에서, not saved.');
    const before = await text();

    await a.clickMenu('toggle-ai-bar');
    await a.page.getByTestId('ai-input').fill('Put the end in other words.');
    await a.page.getByTestId('ai-input').press('Enter');
    await waitUntil('the answer', async () => (await a.page.getByTestId('ai-answer').last().textContent().catch(() => ''))!.includes('Done.'), 60_000);
    const asked = (await a.prompts()).filter((p) => p.purpose === 'assistant').at(-1)!;
    assert.equal(asked.message, 'Allow the AI side bar to work in “proj”?');
    assert.match(asked.detail ?? '', /model chosen in the side bar/);
    const indicator = a.page.getByTestId('assistant-indicator');
    await waitUntil('the indicator', () => indicator.isVisible(), 10_000);
    assert.match((await indicator.textContent()) ?? '', /AI side bar connected/);

    assert.equal(chats[0]!.tools!.length, 20);
    // what the model was told by read_buffer: the buffer, with what is not saved
    const read = chats[1]!.messages.at(-1)!;
    assert.equal(read.role, 'tool');
    assert.match(read.content, /unsaved changes/);
    assert.match(read.content, /The end\. 곁창에서, not saved\./);
    assert.equal(await text(), before.replace('The end. 곁창에서, not saved.', '끝. The very end.'));
    await a.page.getByTestId('editor-text').focus();
    await a.page.keyboard.press('Meta+z');
    await waitUntil('one Undo takes it back', async () => (await text()) === before, 5000);
    assert.equal(await readFile(path.join(proj, 'main.tex'), 'utf8'), MAIN, 'nothing saved');
  } finally {
    model.closeAllConnections();
    model.close();
  }
});

test('a paper in a subfolder: typeset names a shared file whose unsaved changes it did not take, and takes them once saved', async () => {
  const folder = path.join(tmp, 'all');
  const files: Record<string, string> = {
    'papers/one/main.tex': '\\documentclass{article}\n\\begin{document}\nThe paper.\n\n\\input{../../shared/common}\n\\end{document}\n',
    'shared/common.tex': 'Shared words.\n\nA \\nosuchmacro{} here.\n',
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), content);
  }
  const b = await App.launch({ userData: path.join(tmp, 'u2'), args: ['--use-mock-keychain'], warmFormats: true, settings: { editor: { autosave: 'off' }, assistant: { connect: true } } });
  let other: Relay | null = null;
  try {
    await b.answer('assistant', 0); // Allow
    await b.path('open-folder', folder);
    await b.clickMenu('open-folder');
    await b.page.getByTestId('file-entry').or(b.page.getByTestId('folder-entry')).first().waitFor({ state: 'attached', timeout: 60_000 });
    other = new Relay({ proj: folder, userData: b.userData });
    await other.start();
    for (const name of ['papers/one/main.tex', 'shared/common.tex']) {
      await other.ok('open_in_app', { file: name });
      await waitUntil(`${name} shown`, async () => (await probe(b.page, (ed) => ed.file()).catch(() => null)) === name, 30_000);
    }
    const words = 'TeXforge’s window: the open buffers, unsaved changes included';
    const first = await other.ok('typeset', { timeout_seconds: 300 });
    assert.equal(first.document, 'papers/one/main.tex');
    assert.equal(first.errors, 1);
    assert.equal(first.typeset_by, words);

    const read = await other.call('read_buffer', { file: 'shared/common.tex' });
    const version = Number(/version (\d+)/.exec(read.text)![1]);
    const done = await other.ok('edit_buffer', { file: 'shared/common.tex', version, edits: [{ old: 'A \\nosuchmacro{} here.', new: 'A repaired line here.' }] });
    assert.equal(done.outcome, 'applied');
    for (const tool of ['typeset', 'diagnostics']) {
      const unsaved = await other.ok(tool, { timeout_seconds: 300 });
      assert.equal(unsaved.errors, 1, `${tool}: the shared file as it is saved`);
      assert.equal(unsaved.typeset_by, `${words}, but shared/common.tex as it is saved: it lies outside the document’s folder, so its unsaved changes are typeset once the user saves it`);
    }

    await b.clickMenu('save-all');
    await waitUntil('typeset from the saved file', async () => (await other!.ok('typeset', { timeout_seconds: 300 })).errors === 0, 120_000);
    assert.equal((await other.ok('typeset', { timeout_seconds: 300 })).typeset_by, words);
    await other.end();
    other = null;
  } finally {
    other?.child.kill();
    await b.close().catch(() => undefined);
  }
});
