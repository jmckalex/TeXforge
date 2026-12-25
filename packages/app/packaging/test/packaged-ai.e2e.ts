/**
 * The AI side bar and colour themes in the packaged app: the built TeXforge.app, whose files lie in
 * app.asar, whose fuses are set, and which on other systems than a Mac is itself the relay for
 * Claude Code (docs/27-ai-side-bar.md). A small server stands in for the model server and the
 * stand-in (test/fixtures/fake-claude.mjs) for Claude Code: nothing leaves this Mac, and the real
 * program is never started. The app runs headless, with HOME, user data and temporary files of its
 * own.
 *
 *   window   in a copy that differs from the release build in the inspect fuse only, so that
 *            Playwright can drive it (as packaged.e2e.ts): a theme installed from its file; a
 *            message, an edit and ⌘Z; the same through the stand-in and nc, which LaunchServices
 *            does not take for an application; the help page and the part of Settings; quitting and
 *            starting again
 *   release  the release build, no debugger: `TEXFORGE_MCP=1 <app> --connect <socket>` passes
 *            lines both ways and ends when either side closes, or on SIGINT and SIGTERM, with
 *            nothing left; what LaunchServices sees of it
 *
 *   npm run smoke:packaged-ai -w @texforge/app        (after npm run package[:dmg] -w @texforge/app)
 *   TEXFORGE_PACKAGED_APP=/path/to/TeXforge.app       to test another build
 *   TEXFORGE_PACKAGED_THEME=/path/to/theme.vsix       the theme to install; without it that step is skipped
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import http, { type ServerResponse } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { EditorProbe } from '@texforge/editor';
import { projectKey } from '@texforge/texdist';
import type { Page } from 'playwright-core';

import { alive, App, sleep, waitUntil } from '../../test/smoke/harness.ts';
import { makeInspectable } from '../fuses.ts';
import { appBundle } from '../identity.ts';

const sourceApp = process.env.TEXFORGE_PACKAGED_APP ?? appBundle().app;
const THEME = process.env.TEXFORGE_PACKAGED_THEME ?? '';
const FAKE = fileURLToPath(new URL('../../test/fixtures/fake-claude.mjs', import.meta.url));

// ---------------------------------------------------------------- the copies

/** Whether the build under test is signed by a team (Developer ID), not only by the linker or ad hoc. */
const SIGNED = /^TeamIdentifier=(?!not set)\S+/m.test(spawnSync('codesign', ['-dv', '--verbose=4', sourceApp], { encoding: 'utf8' }).stderr ?? '');

/** A copy of the build; an unsigned one is sealed ad hoc first, as packaged.e2e.ts does it. */
function copyBuild(dest: string): void {
  assert.ok(existsSync(sourceApp), `no packaged app at ${sourceApp}: run npm run package -w @texforge/app first`);
  execFileSync('ditto', [sourceApp, dest]);
  if (!SIGNED) execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', dest], { stdio: 'pipe' });
}

const program = (bundle: string): string => path.join(bundle, 'Contents', 'MacOS', 'TeXforge');

/** Processes whose command line names the copy: the app, its helpers and the relay. */
function processesOf(bundle: string): number[] {
  const r = spawnSync('pgrep', ['-f', bundle], { encoding: 'utf8' });
  return (r.stdout ?? '').split('\n').filter(Boolean).map(Number).filter((pid) => pid !== process.pid);
}

function killAll(bundle: string): void {
  for (const pid of processesOf(bundle)) if (alive(pid)) process.kill(pid, 'SIGKILL');
}

/** What TeXforge has made in a temporary folder and is there now. */
async function temporary(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((name) => /^texforge-(ai|claude|mcp-app)\b/.test(name)).map((name) => path.join(dir, name));
}

// ---------------------------------------------------------------- LaunchServices

/** What LaunchServices takes a process for: 'Foreground' (it has an icon in the Dock), 'UIElement' or 'BackgroundOnly'; null: nothing. */
function appType(pid: number): string | null {
  const asn = /ASN:0x[0-9a-f]+-0x[0-9a-f]+/.exec(spawnSync('lsappinfo', ['find', `pid=${pid}`], { encoding: 'utf8' }).stdout ?? '')?.[0];
  if (!asn) return null;
  return /type="(\w+)"/.exec(spawnSync('lsappinfo', ['info', `${asn}:`], { encoding: 'utf8' }).stdout ?? '')?.[1] ?? null;
}

/** The application a notice of `lsappinfo listen` is about. */
const AFFECTED = /affectedASN=(?:"[^"]*" )?(ASN:0x0-0x[1-9a-f][0-9a-f]*)/g;

/** A notice of a new application named TeXforge (its helpers have other names): the app as a relay is one. */
const newTeXforge = (n: Notice): boolean => /^Application(Creation|Birth)$/.test(n.code) && /"CFBundleDisplayName"="TeXforge"|"org\.jmckalex\.texforge"/i.test(n.line);

/** One of `lsappinfo listen`'s notices: what happened, to which process, and when (seconds since it listened). */
interface Notice {
  at: number;
  code: string;
  type: string | null;
  pid: number | null;
  line: string;
}

/** The first notice has a date, each later one the seconds since the one before. */
function notices(heard: string): Notice[] {
  let at = 0;
  const out: Notice[] = [];
  for (const line of heard.split('\n')) {
    const code = /^Notification: kLSNotify(\w+) /.exec(line)?.[1];
    if (!code) continue;
    at += Number(/ time=\+([\d.]+(?:e-?\d+)?)s/.exec(line)?.[1] ?? 0);
    const pid = /"pid"=(\d+)/.exec(line)?.[1];
    out.push({ at, code, type: /"ApplicationType"="(\w+)"/.exec(line)?.[1] ?? null, pid: pid ? Number(pid) : null, line });
  }
  return out;
}

/** Hears LaunchServices' notices from now on; the returned function stops and gives them. */
async function listening(t: TestContext): Promise<() => Promise<Notice[]>> {
  const listen = spawn('lsappinfo', ['listen', '+all', 'forever'], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => void listen.kill()); // a check that fails first must not leave it running
  let heard = '';
  listen.stdout.on('data', (d: Buffer) => void (heard += d.toString()));
  await sleep(1000);
  return async () => {
    await sleep(1000);
    listen.kill();
    return notices(heard);
  };
}

// ---------------------------------------------------------------- the stand-in for the model server

type Reply = (res: ServerResponse) => void;

/** One event of an answer, as OpenAI-compatible servers stream it. */
const event = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

const says = (words: string): Reply => (res) => void res.end(`${event({ content: words })}${event({}, 'stop')}data: [DONE]\n\n`);

const calls = (name: string, args: object): Reply => (res) => {
  const call = { index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
  res.end(`${event({ tool_calls: [call] })}${event({}, 'tool_calls')}data: [DONE]\n\n`);
};

/** What the next requests for an answer get, in order. */
const replies: Reply[] = [];
/** The bodies of the requests for an answer. */
const asked: string[] = [];

const server = http.createServer(async (req, res) => {
  let body = '';
  req.setEncoding('utf8');
  for await (const piece of req) body += piece as string;
  const json = (value: unknown): void => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (req.url === '/v1/models') return json({ data: [{ id: 'tiny-chat' }] });
  if (req.url === '/v1/models/status') return json({ models: [{ id: 'tiny-chat', loaded: true, model_type: 'llm' }] });
  const reply = req.url === '/v1/chat/completions' ? replies.shift() : undefined;
  if (!reply) return void res.writeHead(404).end();
  asked.push(body);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  reply(res);
});

// ---------------------------------------------------------------- the window

const SENTENCE = 'Most of them answered within a week.';
const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Introduction}
The survey was sent to all members of teh club.
${SENTENCE}
\\end{document}
`;

// the editor's probe: the function is this file's own, never data
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const text = (a: App): Promise<string> => probe(a.page, (ed) => ed.text());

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

const input = (a: App) => a.page.getByTestId('ai-input');

async function say(a: App, words: string): Promise<void> {
  await input(a).fill(words);
  await input(a).press('Enter');
}

/** The last answer has `words` and is over. */
const answered = (a: App, words: string): Promise<void> =>
  waitUntil(`an answer with “${words}”`, async () => (await a.page.getByTestId('ai-answer').last().textContent().catch(() => ''))!.includes(words) && (await a.page.getByTestId('ai-send').textContent()) === 'Send', 60_000);

/** Save all, and wait until the file holds exactly `bytes`. */
async function savedAs(a: App, file: string, bytes: string): Promise<void> {
  await a.clickMenu('save-all');
  await waitUntil(`${path.basename(file)} saved`, async () => (await readFile(file)).equals(Buffer.from(bytes)));
}

async function openProject(a: App, folder: string): Promise<void> {
  await a.path('open-folder', folder);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
}

/** The window showing `file` ('help.html', 'settings.html'), opened by the menu item `id`. */
async function openWindow(a: App, id: string, file: string): Promise<Page> {
  const find = (): Page | undefined => a.app.windows().find((w) => !w.isClosed() && new URL(w.url()).pathname === `/${file}`);
  await a.clickMenu(id);
  await waitUntil(file, () => find() !== undefined, 15_000);
  return find()!;
}

async function closeWindow(a: App, file: string): Promise<void> {
  await a.app.evaluate(({ BrowserWindow }, name) => {
    for (const w of BrowserWindow.getAllWindows()) if (new URL(w.webContents.getURL()).pathname === `/${name}`) w.close();
  }, file);
}

describe('the side bar and a theme in the packaged app', { concurrency: false }, () => {
  let tmp = '';
  let bundle = '';
  let userData = '';
  let main = '';
  let claudeLog = '';
  let a: App | null = null;
  let before_: string[] = [];
  /** The window's background with the installed theme. */
  let themed = '';

  before(async () => {
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-pai-')));
    bundle = path.join(tmp, 'TeXforge.app');
    copyBuild(bundle);
    makeInspectable(bundle, sourceApp);
    for (const dir of ['bin', 'home', 'project']) await mkdir(path.join(tmp, dir));
    await symlink(FAKE, path.join(tmp, 'bin', 'claude'));
    await symlink(process.execPath, path.join(tmp, 'bin', 'node'));
    // (short: the path of the socket in it, assistant/live.sock, has at most 103 bytes)
    userData = path.join(tmp, 'ud');
    main = path.join(tmp, 'project', 'main.tex');
    claudeLog = path.join(tmp, 'claude.jsonl');
    await writeFile(main, MAIN);
    // for the side bar's tools: the project allowed, as after the app's question (assistant/grants.ts);
    // the settings of the first start let an assistant connect to the window
    await mkdir(userData);
    await writeFile(path.join(userData, 'assistant-grants.json'), JSON.stringify({ version: 1, projects: { [projectKey(path.dirname(main))]: { answer: 'allow', at: new Date().toISOString() } } }));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    before_ = await temporary(os.tmpdir());
  });

  after(async () => {
    await a?.close().catch(() => undefined);
    killAll(bundle);
    for (const note of await noted()) for (const pid of [note['pid'], note['relay']]) if (typeof pid === 'number' && alive(pid)) process.kill(pid, 'SIGKILL');
    server.closeAllConnections();
    server.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  /** The copy, with what an app opened from the Finder has, and the stand-in's folder and log. */
  const launch = (settings?: Record<string, unknown>): Promise<App> =>
    App.launch({
      userData,
      executable: program(bundle),
      ...(settings ? { settings } : {}),
      env: {
        HOME: path.join(tmp, 'home'),
        PATH: [path.join(tmp, 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
        TMPDIR: os.tmpdir(),
        // Electron's own temporary folder too: the side bar's work folder for Claude Code is in it
        MAC_CHROMIUM_TMPDIR: os.tmpdir(),
        LANG: 'en_US.UTF-8',
        FAKE_CLAUDE_LOG: claudeLog,
        FAKE_CLAUDE_MCP: 'spawn',
      },
    });

  /** What the stand-in noted: a line for each start, message, signal and tool answer. */
  async function noted(): Promise<Array<Record<string, any>>> {
    if (!existsSync(claudeLog)) return [];
    return (await readFile(claudeLog, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
  }

  const settingsNow = (): { ui: Record<string, unknown>; ai: Record<string, unknown> } => JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')) as never;

  const background = (): Promise<string> => a!.page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  /** Quit as ⌘Q does, and wait until the app has ended by itself. */
  async function quit(app: App): Promise<void> {
    const pid = app.mainPid!;
    await app.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await waitUntil('the app has quit', () => !alive(pid), 30_000);
    await waitUntil('no process of the app left', () => processesOf(bundle).length === 0, 15_000);
  }

  test('starts packaged and hidden, from app.asar, without an icon in the Dock', async () => {
    a = await launch({
      editor: { autosave: 'off', spellcheck: false, wrap: { mode: 'off', column: 80 } },
      ui: { theme: 'light' },
      ai: { backend: 'openai', omlx: false, address: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/v1`, model: 'tiny-chat', claudeModel: '', claudePath: path.join(tmp, 'bin', 'claude') },
      assistant: { connect: true },
    });
    const info = await a.app.evaluate(({ app, BrowserWindow }) => ({
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
      shown: BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length,
    }));
    assert.deepEqual(info, { packaged: true, appPath: path.join(bundle, 'Contents', 'Resources', 'app.asar'), shown: 0 });
    // headless it is an accessory; this also shows that lsappinfo sees the apps of this test
    await waitUntil('LaunchServices knows it', () => appType(a!.mainPid!) !== null);
    assert.equal(appType(a.mainPid!), 'UIElement');
  });

  test('a theme installed from its file is in use', { skip: THEME ? false : 'TEXFORGE_PACKAGED_THEME names no theme' }, async (t) => {
    const light = await background();
    const s = await openWindow(a!, 'open-settings', 'settings.html');
    await s.getByTestId('section-tab-themes').click();
    await a!.path('open-file', path.resolve(THEME));
    await s.getByTestId('theme-install-file').click();
    await waitUntil('the theme installed', async () => (await s.getByTestId('theme-report').innerText()).startsWith('Installed'), 30_000);
    const report = await s.getByTestId('theme-report').innerText();
    await closeWindow(a!, 'settings.html');
    await waitUntil('the theme in the window', async () => (await background()) !== light);
    themed = await background();
    assert.ok(settingsNow().ui['colorTheme'], 'a colour theme is in use');
    t.diagnostic(`${report.split('\n')[0]} In use: ${String(settingsNow().ui['colorTheme'])}; the window is ${await background()} (light: ${light}).`);
  });

  test('a message, an edit in the open file, and ⌘Z gives back the exact bytes', async () => {
    const app = a!;
    await openProject(app, path.dirname(main));
    await settledAfter(app, -1);
    await app.clickMenu('toggle-ai-bar');
    await app.page.getByTestId('ai-side-bar').waitFor();

    const edited = MAIN.replace(SENTENCE, 'Most answered within a week.');
    const { epoch } = await phase(app);
    replies.push(calls('edit_buffer', { file: 'main.tex', version: 0, edits: [{ old: SENTENCE, new: 'Most answered within a week.' }] }), says('Shorter now.'));
    await probe(app.page, (ed, length: number) => ed.select(ed.pos(5, 1), ed.pos(5, 1 + length)), SENTENCE.length);
    await say(app, 'Tighten this sentence.');
    await answered(app, 'Shorter now.');
    assert.equal(asked.length, 2, 'the call and, with its result, the words');
    assert.ok(asked[0]!.includes('main.tex') && asked[0]!.includes(SENTENCE), 'the request names the file and has the selection');
    assert.equal(await text(app), edited);
    await savedAs(app, main, edited);
    await settledAfter(app, epoch);

    // from the side bar's empty input, where the keyboard still is
    await input(app).press('ControlOrMeta+z');
    await waitUntil('the sentence back', async () => (await text(app)) === MAIN);
    await savedAs(app, main, MAIN);
  });

  test('through the stand-in for Claude Code: it starts nc and no second TeXforge, and an edit comes back', async (t) => {
    const app = a!;
    await app.page.getByTestId('ai-model').click();
    await app.page.getByTestId('ai-menu-model').filter({ hasText: 'Claude Code’s choice' }).click();
    await waitUntil('Claude Code chosen', () => settingsNow().ai['backend'] === 'claude-code');

    const edited = MAIN.replace('teh', 'the');
    const { epoch } = await phase(app);
    const heard = await listening(t);
    await say(app, 'Mend the typo !edit');
    await answered(app, 'Done:');
    assert.equal(await text(app), edited);
    await savedAs(app, main, edited);
    await settledAfter(app, epoch);

    const noted_ = await noted();
    const { command, args, env } = noted_.find((note) => note['server'])!['server'] as { command: string; args: string[]; env: Record<string, string> };
    assert.deepEqual({ command, option: args[0], socket: args[1]!.endsWith('/mcp.sock'), count: args.length, env }, { command: '/usr/bin/nc', option: '-U', socket: true, count: 2, env: {} });
    const link = noted_.find((note) => note['relay'])!['relay'] as number;
    assert.equal(spawnSync('ps', ['-o', 'command=', '-p', String(link)], { encoding: 'utf8' }).stdout.trim(), `/usr/bin/nc -U ${args[1]}`);
    assert.equal(appType(link), null, 'LaunchServices does not know it');
    const all = await heard();
    assert.deepEqual(all.filter((n) => newTeXforge(n) || n.pid === link).map((n) => `${n.code} ${n.type}`), [], 'no notice of a second TeXforge');
  });

  test('the help page of the side bar and the part AI Side Bar of Settings open', async () => {
    const help = await openWindow(a!, 'cmd:help.open', 'help.html');
    await help.locator('[data-testid="help-contents"] li[data-section="ai-side-bar"] a.topic-link').click();
    const shown = help.locator('section.topic:not([hidden])');
    await waitUntil('the page of the side bar', async () => (await shown.getAttribute('id')) === 'ai-side-bar');
    assert.match(await shown.innerText(), /^The AI side bar/);
    await closeWindow(a!, 'help.html');

    const s = await openWindow(a!, 'open-settings', 'settings.html');
    const tab = s.getByTestId('section-tab-ai');
    await tab.click();
    assert.equal((await tab.innerText()).trim(), 'AI Side Bar');
    // the settings of before the list, which this app was started with, are in the list now
    const entry = s.getByTestId('ai-entry-claude-code');
    await entry.getByTestId('ai-in-use').waitFor({ state: 'visible' });
    await entry.getByTestId('ai-settings').click();
    await entry.getByTestId('setting-ai.path').waitFor({ state: 'visible' });
    assert.equal(await entry.getByTestId('setting-ai.path').inputValue(), path.join(tmp, 'bin', 'claude'));
    await closeWindow(a!, 'settings.html');
  });

  test('quitting keeps the settings and leaves no process, socket or folder', async (t) => {
    let app = a!;
    await app.page.getByTestId('ai-apa7').click();
    await waitUntil('APA 7th on', async () => (await app.page.getByTestId('ai-apa7').getAttribute('aria-checked')) === 'true');
    const notes = await noted();
    const standIns = [...new Set(notes.flatMap((note) => [note['pid'], note['relay']]).filter((pid): pid is number => typeof pid === 'number'))];
    assert.equal(standIns.filter(alive).length, 2, 'the stand-in and the relay are running');
    const sockets = notes.flatMap((note) => (note['server'] ? [(note['server'] as { args: string[] }).args.at(-1)!] : []));
    assert.equal(sockets.length, 1);
    const own = await app.app.evaluate(({ app }) => app.getPath('temp'));
    const work = notes.find((note) => (note['args'] as string[] | undefined)?.includes('-p'))!['cwd'] as string;
    const pid = await app.app.evaluate(() => process.pid);
    assert.equal(work, path.join(await realpath(own), `texforge-claude-${pid}`), 'the stand-in ran in a folder of TeXforge’s own');
    t.diagnostic(`Claude Code’s folder: ${work}; the socket was ${sockets[0]}`);

    await quit(app);
    a = null;
    assert.deepEqual(standIns.filter(alive), [], 'neither the stand-in nor the relay is left');
    assert.equal(existsSync(path.dirname(sockets[0]!)), false, `${path.dirname(sockets[0]!)} is left`);
    const left = [...new Set([...(await temporary(os.tmpdir())), ...(await temporary(own))])].filter((dir) => !before_.includes(dir));
    assert.deepEqual(left, [], 'no folder of the side bar is left');
    assert.equal(settingsNow().ui['aiBar'], true);
    assert.equal(settingsNow().ai['backend'], 'claude-code');

    app = a = await launch();
    await openProject(app, path.dirname(main));
    await app.page.getByTestId('ai-side-bar').waitFor({ timeout: 60_000 });
    assert.equal(await app.page.getByTestId('ai-apa7').getAttribute('aria-checked'), 'true');
    assert.match((await app.page.getByTestId('ai-model').textContent())!, /Claude/);
    if (THEME) await waitUntil('the theme in use again', async () => (await background()) === themed);
    await quit(app);
    a = null;
  });

  test('Option-Z, Fit Editor and Scale Text move the rows and the ruler; the help page and Settings name them', async (t) => {
    const dir = path.join(tmp, 'article');
    await mkdir(dir);
    const prose = 'The two studies show that trust can be repaired when an organization admits what went wrong, explains how it happened, and says what it will do next. '.repeat(4).trim();
    await writeFile(path.join(dir, 'main.tex'), `\\documentclass{article}\n\\begin{document}\n\n${prose}\n\\end{document}\n`);
    const app = (a = await launch({ editor: { autosave: 'off', spellcheck: false, wrapChoice: 'soft', wrap: { mode: 'soft', column: 80 } }, ui: { theme: 'light', sidebar: false, aiBar: false } }));
    const width = (w: number): Promise<void> => app.app.evaluate(({ BrowserWindow }, x) => BrowserWindow.getAllWindows()[0]!.setContentSize(x, 900), w);
    await width(1600);
    await openProject(app, dir);
    const editor = app.page.getByTestId('editor-text');
    const set = (): { wrapToWindow?: boolean; scaleText?: boolean } => JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).editor;
    /** The paragraph's rows, the size of the text, and the letters between the ruler and the editor's edge (null: no ruler). */
    const shape = async (): Promise<{ rows: number; size: number; behind: number | null }> => {
      await sleep(400);
      return editor.evaluate((el) => {
        const scroller = el.closest<HTMLElement>('.cm-scroller')!;
        const long = [...el.querySelectorAll<HTMLElement>('.cm-line')].find((l) => l.textContent!.startsWith('The two studies'))!;
        const ruler = scroller.querySelector('.cm-tf-ruler')?.getBoundingClientRect().left;
        const left = long.getBoundingClientRect().left + parseFloat(getComputedStyle(long).paddingLeft);
        return {
          rows: Math.round(long.getBoundingClientRect().height / long.previousElementSibling!.getBoundingClientRect().height),
          size: parseFloat(getComputedStyle(el).fontSize),
          behind: ruler === undefined ? null : (scroller.getBoundingClientRect().left + scroller.clientWidth - ruler) / ((ruler - left) / 80),
        };
      });
    };
    const atEdge = (s: { behind: number | null }): boolean => s.behind !== null && s.behind > 0 && s.behind < 3;
    const checked = async (id: string): Promise<boolean | undefined> => (await app.menuItem(`cmd:view.${id}`))?.checked;
    const keys = await app.page.context().newCDPSession(app.page);
    /** ⌥Z as macOS sends it to the page: Ω is typed unless the page takes the key. */
    const optionZ = async (): Promise<void> => {
      await editor.focus();
      const key = { modifiers: 1, key: 'Ω', code: 'KeyZ', windowsVirtualKeyCode: 90 };
      await keys.send('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: 'Ω', unmodifiedText: 'z' });
      await keys.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
    };

    const before = await shape();
    const source = await text(app);
    assert.ok(before.rows >= 7 && before.behind! > 3, `column 80, with room behind the ruler (${JSON.stringify(before)})`);
    assert.deepEqual([await checked('wrap-to-window'), (await app.menuItem('cmd:view.wrap-to-window'))?.accelerator], [false, 'Alt+Z']);
    await optionZ();
    await waitUntil('Wrap to Window Width on', () => set().wrapToWindow === true, 5000);
    const wide = await shape();
    assert.ok(wide.rows < before.rows && wide.behind === null, `the rows run to the edge, no ruler (${JSON.stringify(wide)})`);
    assert.deepEqual([await checked('wrap-to-window'), await text(app)], [true, source], 'checked, and nothing typed');
    await optionZ();
    await waitUntil('Wrap to Window Width off', () => set().wrapToWindow === false, 5000);
    assert.deepEqual(await shape(), before, 'as before');

    await app.clickMenu('cmd:view.fit-editor');
    await waitUntil('the column at the editor’s edge', async () => atEdge(await shape()), 10_000);
    const fitted = await shape();
    assert.equal(fitted.size, before.size, 'Fit Editor keeps the size of the text');

    await app.clickMenu('cmd:view.scale-text');
    await waitUntil('Scale Text on', () => set().scaleText === true, 5000);
    await width(1400);
    await waitUntil('smaller text in a narrower window, the column still at the edge', async () => {
      const now = await shape();
      return now.size < fitted.size && atEdge(now);
    }, 10_000);
    const scaled = await shape();
    assert.equal(await checked('scale-text'), true);
    await app.clickMenu('cmd:view.scale-text');
    await waitUntil('the user’s size again', async () => (await shape()).size === before.size, 5000);
    t.diagnostic(`rows ${before.rows} → ${wide.rows}; fitted ${fitted.behind!.toFixed(1)} letters behind the column; scaled to ${scaled.size.toFixed(1)} px from ${before.size}`);

    const help = await openWindow(app, 'cmd:help.open', 'help.html');
    await help.locator('[data-testid="help-contents"] li[data-section="hard-wrap"] a.topic-link').click();
    const shown = help.locator('section.topic:not([hidden])');
    await waitUntil('the help page on wrapping', async () => (await shown.getAttribute('id')) === 'hard-wrap');
    const page = await shown.innerText();
    for (const name of ['Wrap to Window Width', '⌥Z', 'Fit Editor to Fill Column', 'Scale Text to Editor Width']) assert.ok(page.includes(name), `the help page names ${name}`);
    await closeWindow(app, 'help.html');
    const s = await openWindow(app, 'open-settings', 'settings.html');
    await s.getByTestId('section-tab-wrap').click();
    await s.getByTestId('setting-editor.wrapToWindow').waitFor({ state: 'visible' });
    await s.getByTestId('setting-editor.scaleText').waitFor({ state: 'visible' });
    await closeWindow(app, 'settings.html');

    await quit(app);
    a = null;
  });
});

// ---------------------------------------------------------------- the relay, in the release build

/** One start of the relay, a socket of the test standing for the window. */
interface Relay {
  child: ChildProcess;
  socket: net.Socket;
  atApp: () => string;
  atAssistant: () => string;
  /** From the start of the process to its connection and to the first line at the app. */
  ms: { connected: number; firstLine: number };
  ended: Promise<number | string>;
}

const within = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([promise, new Promise<T>((_, no) => setTimeout(() => no(new Error(`timed out waiting for ${what}`)), ms).unref())]);

describe('the relay in the release build, without a debugger', { concurrency: false }, () => {
  let tmp = '';
  let bundle = '';
  let starts = 0;
  const times: number[] = [];
  let before_: string[] = [];

  before(async () => {
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-pr-')));
    bundle = path.join(tmp, 'TeXforge.app');
    copyBuild(bundle);
    await mkdir(path.join(tmp, 'home'));
    before_ = await temporary(os.tmpdir());
  });

  after(async () => {
    killAll(bundle);
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  /** Once the relay has ended: no process, its own folder removed, TeXforge's user data never made. */
  async function nothingLeft(): Promise<void> {
    await waitUntil('no process left', () => processesOf(bundle).length === 0);
    assert.deepEqual((await temporary(os.tmpdir())).filter((dir) => !before_.includes(dir)), [], 'the relay removes its own folder');
    assert.equal(existsSync(path.join(tmp, 'user-data')), false, 'the relay touches none of TeXforge’s folders');
  }

  /** The relay started as Claude Code starts it, with its first line already waiting. */
  async function startRelay(): Promise<Relay> {
    const where = path.join(tmp, `r${++starts}.sock`);
    assert.ok(Buffer.byteLength(where) <= 103, `a Unix socket’s path may have 103 bytes: ${where}`);
    let atApp = '';
    let atAssistant = '';
    let firstLine = 0;
    const listener = net.createServer();
    await new Promise<void>((done) => listener.listen(where, done));
    let t0 = 0;
    const connection = new Promise<{ socket: net.Socket; connected: number }>((done) =>
      listener.once('connection', (socket) => {
        socket.setEncoding('utf8');
        socket.on('data', (d: string) => {
          firstLine ||= performance.now() - t0;
          atApp += d;
        });
        listener.close(); // the one connection stays
        done({ socket, connected: performance.now() - t0 });
      }),
    );
    t0 = performance.now();
    const child = spawn(program(bundle), ['--connect', where], {
      cwd: tmp,
      env: { HOME: path.join(tmp, 'home'), PATH: '/usr/bin:/bin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8', TEXFORGE_HEADLESS: '1', TEXFORGE_USER_DATA: path.join(tmp, 'user-data'), TEXFORGE_MCP: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => void (atAssistant += d));
    const ended = new Promise<number | string>((done) => child.on('exit', (code, signal) => done(code ?? signal ?? '')));
    child.stdin.write('{"first":"line"}\n');
    const { socket, connected } = await within(connection, 60_000, 'the relay connects');
    await waitUntil('the first line at the app', () => atApp.includes('\n'));
    times.push(firstLine);
    return { child, socket, atApp: () => atApp, atAssistant: () => atAssistant, ms: { connected, firstLine }, ended };
  }

  test('passes lines both ways, and ends when the app closes its side', async () => {
    const r = await startRelay();
    assert.equal(r.atApp(), '{"first":"line"}\n');
    r.socket.write('{"back":1}\n');
    await waitUntil('the line back', () => r.atAssistant() === '{"back":1}\n');
    const long = `{"long":"${'é'.repeat(500_000)}"}\n`;
    r.child.stdin!.write(long);
    await waitUntil('a long line at the app', () => r.atApp() === `{"first":"line"}\n${long}`);
    r.socket.write(long);
    await waitUntil('a long line back', () => r.atAssistant() === `{"back":1}\n${long}`);
    r.socket.end();
    assert.equal(await within(r.ended, 30_000, 'the relay ends'), 0);
    await nothingLeft();
  });

  test('ends when the assistant closes its side', async () => {
    const r = await startRelay();
    const closed = new Promise<void>((done) => r.socket.on('close', () => done()));
    r.child.stdin!.end();
    assert.equal(await within(r.ended, 30_000, 'the relay ends'), 0);
    await within(closed, 10_000, 'the connection closes');
    await nothingLeft();
  });

  test('closed at once, it still leaves nothing behind', async () => {
    // quit right at `ready`, Chromium writes its "Local State" back into the removed folder (mcp-mode.ts)
    for (let i = 0; i < 3; i++) {
      const r = await startRelay();
      r.socket.end();
      assert.equal(await within(r.ended, 30_000, 'the relay ends'), 0);
      await nothingLeft();
    }
  });

  test('ends and leaves nothing on SIGINT with SIGTERM 100 ms later, as Claude Code in print mode ends its server', async (t) => {
    const r = await startRelay();
    // long after Electron has started: a signal before it has its own handlers ends the process at once
    await sleep(1500);
    const own = async (): Promise<string[]> => (await temporary(os.tmpdir())).filter((dir) => !before_.includes(dir));
    assert.equal((await own()).length, 1, 'the folder of the relay');

    let code = null as number | string | null;
    void r.ended.then((c) => (code = c));
    const t0 = performance.now();
    r.child.kill('SIGINT');
    await sleep(100);
    r.child.kill('SIGTERM');
    // SIGKILL would follow 400 ms later: by then neither the process nor its folder may be there
    while (performance.now() - t0 < 500 && (code === null || (await own()).length > 0)) await sleep(10);
    const ms = Math.round(performance.now() - t0);
    const left = await own();
    try {
      assert.deepEqual({ code, left }, { code: 0, left: [] }, `${ms} ms after SIGINT`);
    } finally {
      for (const dir of left) await rm(dir, { recursive: true, force: true }); // not the next test's fault
      if (code === null) r.child.kill('SIGKILL');
      r.socket.destroy();
    }
    t.diagnostic(`gone ${ms} ms after SIGINT`);
    await nothingLeft();
  });

  test('takes no focus, and is in the Dock for no more than the moment before its main script runs', async (t) => {
    const heard = await listening(t);
    const r = await startRelay();
    const seen = new Set<string | null>();
    for (let i = 0; i < 10; i++) {
      seen.add(appType(r.child.pid!));
      await sleep(100);
    }
    r.socket.end();
    await within(r.ended, 30_000, 'the relay ends');

    const all = await heard();
    const born = all.filter((n) => n.pid === r.child.pid);
    assert.ok(born.length > 0, 'LaunchServices said something of the relay, or this check shows nothing');
    assert.ok(born.some(newTeXforge), 'as the relay, it is a new TeXforge to LaunchServices');
    // later notices name the application by its ASN only
    const asns = new Set(born.flatMap((n) => [...n.line.matchAll(AFFECTED)].map((m) => m[1]!)));
    const mine = all.filter((n) => n.pid === r.child.pid || [...n.line.matchAll(AFFECTED)].some((m) => asns.has(m[1]!)));
    assert.deepEqual(mine.filter((n) => n.code.includes('Frontmost')).map((n) => n.code), [], 'the relay never came to the front');
    assert.deepEqual([...seen], ['BackgroundOnly'], 'once it runs it is a background program');
    const dock = mine.find((n) => n.type === 'Foreground');
    const gone = dock && mine.find((n) => n.at > dock.at && n.type !== null && n.type !== 'Foreground');
    const inDock = dock ? Math.round(((gone?.at ?? Number.POSITIVE_INFINITY) - dock.at) * 1000) : 0;
    t.diagnostic(`to LaunchServices a Dock app for ${inDock} ms: ${mine.flatMap((n) => (n.type ? [`${n.code} ${n.type}`] : [])).join(', ')}`);
    t.diagnostic(`first line at the app after ${times.map((ms) => Math.round(ms)).join(', ')} ms, start by start`);
    assert.ok(inDock < 1000, `${inDock} ms as a Dock app`);
  });
});
