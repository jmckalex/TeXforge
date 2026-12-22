/**
 * The MCP server beside the real app (docs/23-mcp.md), headless, with a user data folder of the
 * run's own:
 *
 *   TeXforge's own binary started as the server (TEXFORGE_MCP=1, as Contents/Resources/bin/
 *   texforge-mcp starts it) while the app is open on the same settings: it answers over stdio,
 *   typesets with the app's data folder, opens no window and does not disturb the open app;
 *   list_tabs sees the window's tabs and which one has unsaved text; open_in_app shows a file at
 *   a line in the running window (through the single-instance hand-over); the server quits when
 *   its input closes.
 *
 *   npm run e2e:mcp -w @texforge/app          (builds first)
 */

import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';

import { APP_DIR, App, waitUntil } from './harness.ts';

const electronPath = createRequire(import.meta.url)('electron') as string;
const MODERN = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

const MAIN = '\\documentclass{article}\n\\begin{document}\nThe main text.\n\\input{chapter}\n\\end{document}\n';
const CHAPTER = 'A chapter.\nIts second line.\nIts third line.\n';

let tmp = '';
let proj = '';
let a: App;
let server: ChildProcessWithoutNullStreams | null = null;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

/** The server's answers by id. */
const answers = new Map<number, Record<string, unknown>>();
let stray = '';
let id = 0;
async function call(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const n = ++id;
  server!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method: name === 'server/discover' ? name : 'tools/call', params: name === 'server/discover' ? { _meta: MODERN } : { name, arguments: args, _meta: MODERN } })}\n`);
  await waitUntil(`the answer to ${name}`, () => answers.has(n), 300_000);
  const m = answers.get(n)!;
  if (name === 'server/discover') return m.result as Record<string, unknown>;
  const r = m.result as { content: Array<{ type: string; text?: string }>; isError?: boolean };
  assert.ok(!r.isError, `${name}: ${r.content[0]?.text}`);
  return JSON.parse(r.content.find((c) => c.type === 'text')!.text!) as Record<string, unknown>;
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-mcp-e2e-')));
  proj = path.join(tmp, 'proj');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'chapter.tex'), CHAPTER);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off' } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  server?.kill();
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('the app’s binary as the server, beside the open app: it answers, typesets, sees the tabs, and opens a file at a line', async () => {
  // unsaved text in the window
  await probe(a.page, (ed, x: number) => ed.select(ed.pos(x, 10_000)), 3);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText(' Typed, not saved.');

  server = spawn(electronPath, [APP_DIR, '--project', proj], {
    cwd: APP_DIR,
    stdio: 'pipe',
    env: { ...process.env, TEXFORGE_MCP: '1', TEXFORGE_HEADLESS: '1', TEXFORGE_USER_DATA: a.userData },
  });
  let buf = '';
  server.stdout.setEncoding('utf8');
  server.stdout.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line) as Record<string, unknown>;
        answers.set(m.id as number, m);
      } catch {
        stray += `${line}\n`;
      }
    }
  });
  server.stderr.resume();
  const exited = new Promise<number | null>((r) => server!.on('exit', (code) => r(code)));

  const d = await call('server/discover');
  assert.equal((d._meta as Record<string, { name: string }>)['io.modelcontextprotocol/serverInfo']!.name, 'texforge');
  const t = await call('typeset');
  assert.equal(t.status, 'settled');
  assert.equal(t.pages, 1);

  await waitUntil('the window recorded main.tex as unsaved', async () => {
    const tabs = await call('list_tabs');
    return tabs.texforge_running === true && JSON.stringify(tabs.tabs) === JSON.stringify([{ file: 'main.tex', shown: true, unsaved: true }]);
  }, 30_000);

  const o = await call('open_in_app', { file: 'chapter.tex', line: 3 });
  assert.equal(o.asked, true);
  await waitUntil('chapter.tex shown at line 3', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'chapter.tex' && (await probe(a.page, (ed) => ed.line())) === 3, 30_000);
  assert.equal(o.shown, true, 'the server saw it shown in the window’s record');
  // one window still: the second instance handed its request over and quit; the server has none
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html')).length), 1);
  // the unsaved text is still there, untouched
  await probe(a.page, (ed) => ed.file());
  const tabs = await call('list_tabs');
  assert.deepEqual(tabs.tabs, [
    { file: 'main.tex', shown: false, unsaved: true },
    { file: 'chapter.tex', shown: true, unsaved: false },
  ]);

  server.stdin.end();
  assert.equal(await exited, 0, 'the server quits when its input closes');
  server = null;
  assert.equal(stray, '', 'nothing but protocol on stdout');
});
