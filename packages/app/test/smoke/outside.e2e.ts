/**
 * Files outside the project (docs/03 "Files outside the project", docs/11 §3), in the real
 * application against the real session (hidden window, no dialog ever: prompt.ts's seams
 * answer). The user setting `outsideFiles`:
 *
 *   allow (the default)  `settings.outside` is 'any'; a symbolic link out of the project is listed,
 *                        opened and saved through, and watched at its target
 *   ask                  the grant store: the notice for `needs: 'outside-file'`, main's question,
 *                        the grant kept outside the project, Files Outside the Project… with
 *                        Remove; nothing the renderer or the project does can grant
 *   both                 the renderer still cannot name a path that climbs out with `..`
 *
 * Where the session does not send `needs: 'outside-file'` yet, the step injects it through the
 * recorder and prints which (`[session]` / `[injected]`). Nothing is written to the real home:
 * paths there are only named (they do not exist), and the grants go to the test's user data.
 *
 *   npm run build -w @texforge/app
 *   node --test --test-concurrency=1 --test-timeout=600000 packages/app/test/smoke/outside.e2e.ts
 */

import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil, type Recorded } from './harness.ts';

let tmp = '';
let userData = '';
let paper = '';
let shared = '';
let a: App;

type Api = {
  texforge: {
    fs: { read(p: string): Promise<unknown>; write(p: string, t: string, f: unknown, s: unknown): Promise<{ ok: boolean; reason?: string }> };
    settings: { set(p: unknown): Promise<unknown> };
    project: {
      current(): Promise<{ build: { outside?: string[] | 'any' }; warnings: string[] }>;
      files(): Promise<Array<{ path: string; link?: true; via?: string }>>;
      outsideOptions(p: string): Promise<{ path: string; folder: string | null; caution: string | null }>;
      allowOutside(p: string, scope: string): Promise<unknown>;
      outsideList(): Promise<Array<{ path: string; kind: string }>>;
      removeOutside(p: string): Promise<unknown>;
    };
  };
};

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const logOf = (p: Page, from = 0): Promise<Recorded[]> => p.evaluate((f) => (window as unknown as { __tf: { log: Recorded[] } }).__tf.log.slice(f), from);
const inject = (p: Page, m: Record<string, unknown>): Promise<void> => p.evaluate((msg) => (window as unknown as { __tf: { inject(m: unknown): void } }).__tf.inject(msg), m);
/**
 * The epoch to inject at: the session's own, as its last message arrived. An injected message
 * passes through the session link, which shifts a reopened session's epochs past the last one's
 * (session-link.ts); the status bar shows them shifted already, and shifted again they would be
 * ahead of every real Status, a run that never ends (held-diagnostics.ts).
 */
const sessionEpoch = async (p: Page): Promise<number> => {
  const last = (await logOf(p)).filter((r) => r.dir === 'in' && typeof r.m?.epoch === 'number').at(-1);
  return last ? (last.m.epoch as number) : 0;
};
const opens = async (p: Page): Promise<Array<{ outside?: string[] | 'any' }>> =>
  (await logOf(p)).filter((r) => r.dir === 'out' && r.type === 'open').map((r) => r.m.settings as { outside?: string[] | 'any' });
const sent = (p: Page): Promise<Array<{ changes: Array<{ file: string; edits?: Array<{ insert: string }>; text?: string }> }>> =>
  p.evaluate(() => (window as unknown as { __tf: { files: never[] } }).__tf.files.slice());
const grantsFile = (): string => path.join(userData, 'outside-grants.json');
const grantPaths = async (): Promise<string[]> => {
  const store = JSON.parse(await readFile(grantsFile(), 'utf8').catch(() => '{"projects":{}}')) as { projects: Record<string, Array<{ path: string }>> };
  return Object.values(store.projects).flat().map((g) => g.path).sort();
};

/** The renderer tries a path that climbs out (and an absolute one): refused, in either mode. */
async function climbingRefused(p: Page): Promise<void> {
  const out = await p.evaluate(async () => {
    const api = (window as unknown as Api).texforge;
    const r: Record<string, string> = {};
    const t = async (k: string, f: () => Promise<unknown>) => {
      try {
        r[k] = `ok ${JSON.stringify(await f()).slice(0, 60)}`;
      } catch (e) {
        r[k] = `refused ${(e as Error).message.slice(0, 60)}`;
      }
    };
    await t('read ..', () => api.fs.read('../outside/elsewhere.tex'));
    await t('read shared/..', () => api.fs.read('shared/../../outside/elsewhere.tex'));
    await t('read absolute', () => api.fs.read('/etc/hosts'));
    await t('write ..', () => api.fs.write('../escaped.tex', 'x', null, null));
    return r;
  });
  for (const [k, v] of Object.entries(out)) {
    if (k.startsWith('write')) assert.match(v, /"ok":false.*refused|refused/, `${k}: ${v}`);
    else assert.match(v, /^refused/, `${k}: ${v}`);
  }
  assert.equal(await readFile(path.join(tmp, 'escaped.tex'), 'utf8').catch(() => null), null);
}

async function setOutsideFiles(mode: 'allow' | 'ask'): Promise<void> {
  // By hand, as the user would: the setting is not the renderer's to change.
  const file = path.join(userData, 'settings.json');
  const s = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  s.outsideFiles = mode;
  await writeFile(file, JSON.stringify(s, null, 2));
}

const confirmed: Record<string, 'session' | 'injected' | 'not yet'> = {};

/**
 * Report outside paths as the session would after a run (injected), once the session is quiet:
 * a re-opened session sends its own diagnostics from 0, which replace injected ones, so this
 * waits for it to settle and injects again until the notice shows exactly `rows`.
 */
async function report(p: Page, items: object[], rows: string[]): Promise<void> {
  const notice = p.locator('[data-testid="notice"][data-id="outside"]');
  const end = Date.now() + 30_000;
  let have: string[] = [];
  while (Date.now() < end) {
    await waitUntil('the session quiet', async () => /^(settled|failed)$/.test((await p.getByTestId('status-phase').first().getAttribute('data-phase')) ?? ''), 60_000).catch(() => undefined);
    await inject(p, { type: 'diagnostics', epoch: await sessionEpoch(p), from: 0, items });
    await sleep(700);
    have = await notice.locator('[data-testid="notice-row"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-path') ?? ''));
    if (have.length === rows.length && rows.every((r) => have.includes(r))) return;
  }
  throw new Error(`the notice never showed ${rows.join(', ')} (it showed ${have.join(', ') || 'nothing'})`);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-outside-')));
  userData = path.join(tmp, 'user-data');
  paper = path.join(tmp, 'paper');
  shared = path.join(tmp, 'shared');
  await mkdir(paper);
  await mkdir(path.join(shared, 'figures'), { recursive: true });
  await mkdir(path.join(tmp, 'outside'));
  await writeFile(path.join(tmp, 'outside', 'elsewhere.tex'), 'secret\n');
  await writeFile(path.join(paper, 'main.tex'), '\\documentclass{article}\n\\input{shared/macros}\n\\begin{document}\nThe word is \\sharedword.\n\\end{document}\n');
  await writeFile(path.join(shared, 'macros.tex'), '\\newcommand\\sharedword{Linkedword}\n');
  await writeFile(path.join(shared, 'figures', 'note.tex'), '% a note\n');
  await writeFile(path.join(tmp, 'outside', 'refs.bib'), '@misc{a, title={A}}\n');
  await symlink(shared, path.join(paper, 'shared'));
  await symlink(path.join(tmp, 'outside', 'refs.bib'), path.join(paper, 'refs.bib'));
  // a cycle: the shared folder links back to itself
  await symlink(shared, path.join(shared, 'figures', 'loop'));
  a = await App.launch({ userData, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
  console.log(`sources: ${JSON.stringify(confirmed)}`);
});

test('allow (the default): settings.outside is any; a linked folder out of the project is listed, opened, saved through and watched', async () => {
  await a.path('open-folder', paper);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'main.tex', 60_000);
  await waitUntil('opened', async () => (await opens(a.page)).length > 0, 30_000);
  assert.equal((await opens(a.page))[0]!.outside, 'any', 'the default sends outside: any');

  // the tree: linked files and the linked folder's contents, each once (the loop is not entered twice)
  const files = await a.page.evaluate(() => (window as unknown as Api).texforge.project.files());
  assert.deepEqual(files.map((f) => f.path), ['main.tex', 'refs.bib', 'shared/macros.tex', 'shared/figures/note.tex']);
  await a.page.locator('[data-testid="folder-entry"][data-path="shared"]').click();
  assert.equal(await a.page.locator('[data-testid="folder-entry"][data-path="shared"] [data-testid="link-mark"]').count(), 1, 'the linked folder is marked');
  assert.equal(await a.page.locator('[data-testid="file-entry"][data-path="refs.bib"] [data-testid="link-mark"]').count(), 1, 'the linked file is marked');
  assert.equal(await a.page.locator('[data-testid="file-entry"][data-path="main.tex"] [data-testid="link-mark"]').count(), 0);

  // does the session typeset the file it reads through the link? (reported, not asserted)
  await waitUntil('the first run over', async () => /^(settled|failed)$/.test((await a.page.getByTestId('status-phase').first().getAttribute('data-phase')) ?? ''), 120_000);
  const sawLinked = (await a.page.evaluate(() => Object.values((window as unknown as { __tf: { lastPage: Record<string, unknown> } }).__tf.lastPage).length)) > 0;
  const diags = (await logOf(a.page)).filter((r) => r.dir === 'in' && r.type === 'diagnostics').flatMap((r) => (r.m.items as Array<{ message: string }>) ?? []);
  const missing = diags.some((d) => /macros|not found|Undefined control sequence/i.test(d.message));
  confirmed['session reads through a link out of the project'] = sawLinked && !missing ? 'session' : 'not yet';
  console.log(`  [${confirmed['session reads through a link out of the project']}] session reads shared/macros.tex through the link${missing ? `: ${diags.map((d) => d.message).join(' | ').slice(0, 200)}` : ''}`);

  // open the linked file, edit, save: the target changes and the link stays a link
  await a.page.locator('[data-testid="file-entry"][data-path="shared/macros.tex"]').click();
  await waitUntil('shared/macros.tex in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'shared/macros.tex');
  assert.equal(await probe(a.page, (ed) => ed.text()), '\\newcommand\\sharedword{Linkedword}\n');
  const before = (await sent(a.page)).length;
  await a.page.getByTestId('editor-text').focus();
  await probe(a.page, (ed) => ed.select(ed.pos(1, 1)));
  await a.page.keyboard.type('% edited through the link\n');
  await a.clickMenu('save');
  await waitUntil('saved through the link', async () => (await readFile(path.join(shared, 'macros.tex'), 'utf8')).startsWith('% edited through the link\n'), 10_000);
  assert.ok((await lstat(path.join(paper, 'shared'))).isSymbolicLink(), 'the link is still a link');
  assert.ok((await lstat(path.join(shared, 'macros.tex'))).isFile());
  // the session received the change, under the path in the project
  const changes = (await sent(a.page)).slice(before).flatMap((f) => f.changes);
  const typed = changes.filter((c) => c.file === 'shared/macros.tex').map((c) => c.text ?? (c.edits ?? []).map((e) => e.insert).join('')).join('');
  assert.ok(typed.includes('edited through the link'), `the edit was sent to the session, as shared/macros.tex: ${JSON.stringify(changes).slice(0, 200)}`);

  // a change at the target, by another program: noticed through the link, the clean buffer reloaded
  await sleep(400);
  await writeFile(path.join(shared, 'macros.tex'), '% changed at the target\n\\newcommand\\sharedword{Changedword}\n');
  await waitUntil('reloaded from the target', async () => (await probe(a.page, (ed) => ed.text())).startsWith('% changed at the target'), 10_000);
  // a new file in the linked folder appears in the listing
  await writeFile(path.join(shared, 'figures', 'new.tex'), '% new\n');
  await waitUntil('listed', async () => (await a.page.evaluate(() => (window as unknown as Api).texforge.project.files())).some((f) => f.path === 'shared/figures/new.tex'), 10_000);

  // an outside-file diagnostic means nothing in this mode: no notice
  await inject(a.page, { type: 'diagnostics', epoch: await sessionEpoch(a.page), from: 0, items: [{ severity: 'warning', kind: 'tex', message: `File ${tmp}/outside/missing.bib not allowed`, needs: 'outside-file', path: `${tmp}/outside/missing.bib` }] });
  await sleep(500);
  assert.equal(await a.page.locator('[data-testid="notice"][data-id="outside"]').count(), 0, 'no notice with outsideFiles: allow');

  await climbingRefused(a.page);
});

test('Problems: a long message wraps, its full text is the tooltip, a path in it can be selected', async () => {
  const long = `I couldn't open database file ${tmp}/a/very/long/path/that/goes/on/and/on/through/many/folders/Bibliography.bib (it is not in the project folder, and this message is long enough to wrap)`;
  await inject(a.page, { type: 'diagnostics', epoch: await sessionEpoch(a.page), from: 0, items: [{ severity: 'error', kind: 'tool', message: long, file: 'main.tex', line: 2, help: 'BibTeX reads the .bib files named by \\bibliography.' }] });
  await a.clickMenu('show-problems');
  const item = a.page.locator('[data-testid="problem"]').filter({ hasText: 'Bibliography.bib' }).first();
  await item.waitFor({ state: 'attached', timeout: 5000 });
  const msg = item.getByTestId('problem-message');
  assert.equal(await msg.innerText(), long, 'the whole message, not cut off');
  const style = await msg.evaluate((el) => {
    const li = el.closest('li')!;
    const cs = getComputedStyle(li);
    return { white: cs.whiteSpace, overflow: cs.textOverflow, select: getComputedStyle(el).userSelect, title: li.title };
  });
  assert.equal(style.white, 'normal');
  assert.notEqual(style.overflow, 'ellipsis');
  assert.equal(style.select, 'text');
  assert.ok(style.title.includes(long) && style.title.includes('BibTeX reads'), 'the tooltip holds the full text and its help');
  // select the path inside the message (as a drag would), then click: the selection stays, no jump
  const selected = await msg.evaluate((el, needle) => {
    const node = el.firstChild as Text;
    const at = node.data.indexOf(needle);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + needle.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return sel.toString();
  }, `${tmp}/a/very`);
  assert.equal(selected, `${tmp}/a/very`);
  await msg.dispatchEvent('click');
  assert.equal(await a.page.evaluate(() => window.getSelection()?.toString()), selected, 'a click with a selection does not navigate away from it');
  await a.page.evaluate(() => window.getSelection()?.removeAllRanges());
});

test('ask: the grant store, the notice, main’s question, Files Outside the Project…; nothing else can grant', async () => {
  const p = a.page;
  const n0 = (await opens(p)).length;
  await setOutsideFiles('ask');
  await waitUntil('reopened confined', async () => (await opens(p)).length > n0 && (await opens(p)).at(-1)!.outside === undefined, 20_000);
  assert.equal((await p.evaluate(() => (window as unknown as Api).texforge.project.current())).build.outside, undefined, 'no grants: nothing outside');
  // links that lead out are no longer followed: not listed, not readable
  await waitUntil('listing confined', async () => (await p.evaluate(() => (window as unknown as Api).texforge.project.files())).map((f) => f.path).join() === 'main.tex', 10_000);
  const linked = await p.evaluate(() => (window as unknown as Api).texforge.fs.read('shared/macros.tex').then(() => 'ok', (e: Error) => `refused ${e.message}`));
  assert.match(linked, /^refused.*symbolic link leads outside/);

  // the notice: two paths, one row each. One in a temporary folder (under /private on macOS: a
  // caution, file only); one under home that does not exist (nothing is created there; a folder may be offered)
  const tmpPath = path.join(tmp, 'outside', 'refs.bib');
  const homePath = path.join(os.homedir(), `texforge-e2e-absent-${process.pid}`, 'Bibliography.bib');
  const items = [tmpPath, homePath].map((x) => ({ severity: 'warning', kind: 'tool', message: `I couldn't open database file ${x}`, needs: 'outside-file', path: x }));
  const real = (await logOf(p)).some((r) => r.dir === 'in' && r.type === 'diagnostics' && (r.m.items as Array<{ needs?: string }>).some((d) => d.needs === 'outside-file'));
  confirmed['Diagnostic.needs outside-file'] = real ? 'session' : 'injected';
  console.log(`  [${confirmed['Diagnostic.needs outside-file']}] Diagnostic.needs outside-file`);
  const notice = p.locator('[data-testid="notice"][data-id="outside"]');
  await report(p, items, [tmpPath, homePath]);
  const tmpRow = notice.locator(`[data-testid="notice-row"][data-path="${tmpPath}"]`);
  const homeRow = notice.locator(`[data-testid="notice-row"][data-path="${homePath}"]`);
  assert.equal(await tmpRow.getByTestId('outside-allow-folder').count(), 0, 'a sensitive place: no folder offered');
  assert.equal(await homeRow.getByTestId('outside-allow-folder').count(), 1);
  assert.ok((await tmpRow.innerText()).includes(tmpPath), 'the full path, not cut off');

  // Don't Allow (the default): nothing stored
  await tmpRow.getByTestId('outside-allow-file').click();
  await waitUntil('asked', async () => (await a.prompts()).some((q) => q.purpose === 'trust-outside'));
  let q = (await a.prompts()).filter((x) => x.purpose === 'trust-outside').at(-1)!;
  assert.equal(q.buttons[q.defaultId], 'Don’t Allow');
  assert.ok((q.detail ?? '').includes(tmpPath), 'main’s question shows the whole path');
  assert.match(q.detail ?? '', /read this file, but not change it/);
  assert.match(q.detail ?? '', /passwords, keys or other secrets/);
  await sleep(300);
  assert.deepEqual(await grantPaths(), []);

  // Allow This File: kept in the user data, outside the project, and the session re-opened with it
  await a.answer('trust-outside', 0);
  const n1 = (await opens(p)).length;
  await tmpRow.getByTestId('outside-allow-file').click();
  await waitUntil('reopened with the file', async () => (await opens(p)).length > n1 && JSON.stringify((await opens(p)).at(-1)!.outside ?? []).includes(tmpPath), 20_000);
  assert.deepEqual(await grantPaths(), [tmpPath]);
  assert.ok(!grantsFile().startsWith(paper));
  // the re-opened session reports what is still not allowed: the allowed path has no row any more
  await report(p, items, [homePath]);

  // Allow Its Folder…: main's question names the folder; the grant covers it
  const n2 = (await opens(p)).length;
  await homeRow.getByTestId('outside-allow-folder').click();
  await waitUntil('folder granted', async () => (await opens(p)).length > n2 && (await grantPaths()).length === 2, 20_000);
  q = (await a.prompts()).filter((x) => x.purpose === 'trust-outside').at(-1)!;
  assert.deepEqual(q.buttons, ['Allow This Folder', 'Allow Only This File', 'Don’t Allow']);
  assert.equal(q.defaultId, 2);
  assert.ok((q.detail ?? '').startsWith(path.dirname(homePath)));
  assert.deepEqual(await grantPaths(), [path.dirname(homePath), tmpPath].sort());
  await waitUntil('the notice gone', async () => (await notice.count()) === 0, 5000);

  // Files Outside the Project…: the list, and Remove
  await a.clickMenu('outside-files');
  const list = p.locator('[data-testid="notice"][data-id="outside-list"]');
  await waitUntil('the list', async () => (await list.getByTestId('notice-row').count()) === 2, 5000);
  const n3 = (await opens(p)).length;
  await list.locator(`[data-testid="notice-row"][data-path="${path.dirname(homePath)}"]`).getByTestId('outside-remove').click();
  await waitUntil('removed and reopened', async () => (await opens(p)).length > n3 && (await grantPaths()).join() === tmpPath, 20_000);
  await waitUntil('the list shorter', async () => (await list.getByTestId('notice-row').count()) === 1, 5000);
  assert.ok(!JSON.stringify((await opens(p)).at(-1)!.outside).includes(path.dirname(homePath)));

  // a sensitive path in home (named only; it does not exist): a caution, and no folder
  const ssh = path.join(os.homedir(), '.ssh', `texforge-e2e-absent-${process.pid}`);
  const opts = await p.evaluate((x) => (window as unknown as Api).texforge.project.outsideOptions(x), ssh);
  assert.equal(opts.folder, null);
  assert.match(opts.caution ?? '', /\.ssh/);
  await a.answer('trust-outside', null);
  await report(p, [{ severity: 'warning', kind: 'tex', message: `not allowed: ${ssh}`, needs: 'outside-file', path: ssh }], [ssh]);
  const sshRow = p.locator(`[data-testid="notice"][data-id="outside"] [data-testid="notice-row"][data-path="${ssh}"]`);
  assert.equal(await sshRow.getByTestId('outside-allow-folder').count(), 0);
  assert.equal(await sshRow.getByTestId('outside-allow-file').count(), 1);

  // nothing but main's own dialog can grant: the renderer, with the dialog answering Don't Allow
  const n4 = (await opens(p)).length;
  const attempts = await p.evaluate(async ([x, home]) => {
    const api = (window as unknown as Api).texforge;
    const r: Record<string, string> = {};
    const t = async (k: string, f: () => Promise<unknown>) => {
      try {
        r[k] = `ok ${JSON.stringify(await f()).slice(0, 60)}`;
      } catch (e) {
        r[k] = `refused ${(e as Error).message.slice(0, 60)}`;
      }
    };
    await t('allowOutside (Don’t Allow)', () => api.project.allowOutside(x!, 'file'));
    await t('allowOutside home', () => api.project.allowOutside(home!, 'folder'));
    await t('allowOutside /', () => api.project.allowOutside('/', 'folder'));
    await t('allowOutside relative', () => api.project.allowOutside('../outside/refs.bib', 'file'));
    await t('allowOutside bogus scope', () => api.project.allowOutside(x!, 'everything'));
    await t('settings.set', () => api.settings.set({ outsideFiles: 'allow', outside: 'any' }));
    await t('fs.write grants', () => api.fs.write('../user-data/outside-grants.json', '{"version":1,"projects":{}}', null, null));
    await t('fs.write toml', () => api.fs.write('.texforge.toml', '[build]\noutside = "any"\nread-paths = ["/"]\n', null, null));
    return r;
  }, [ssh, os.homedir()]);
  console.log(`  renderer attempts: ${JSON.stringify(attempts)}`);
  await sleep(1000);
  assert.deepEqual(await grantPaths(), [tmpPath], 'no attempt stored a grant');
  assert.equal(JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')).outsideFiles, 'ask', 'the renderer cannot change the setting');
  // the project wrote itself a .texforge.toml: warned, not applied
  void n4;
  await waitUntil('the toml read', async () => /cannot allow itself to read/.test((await p.evaluate(() => (window as unknown as Api).texforge.project.current())).warnings.join('\n')), 10_000);
  const cur = await p.evaluate(() => (window as unknown as Api).texforge.project.current());
  assert.deepEqual(cur.build.outside, [tmpPath]);
  assert.match(cur.warnings.join('\n'), /cannot allow itself to read files outside its folder/);
  assert.deepEqual((await opens(p)).at(-1)!.outside, [tmpPath]);

  await climbingRefused(p);

  // back to allow, at once: any again, links followed again
  const n5 = (await opens(p)).length;
  await setOutsideFiles('allow');
  await waitUntil('reopened with any', async () => (await opens(p)).length > n5 && (await opens(p)).at(-1)!.outside === 'any', 20_000);
  await waitUntil('linked files listed again', async () => (await p.evaluate(() => (window as unknown as Api).texforge.project.files())).some((f) => f.path === 'shared/macros.tex'), 10_000);
  await climbingRefused(p);
});
