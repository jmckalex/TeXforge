/**
 * Main's side of snippet files (main/snippets.ts, docs/18 §3) and the allow list's own checks
 * (shared/commands/script-allowed.ts, §8): files are read from the three places with their
 * limits; a window's word on the Scripts menu is checked before the menu shows it; every command
 * on the allow list exists and runs in the window.
 */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: never) => handlers.set(ch, fn), on: () => undefined }, shell: {}, dialog: {}, BrowserWindow: {} }));

const { readSnippetFiles, registerSnippets, sanitizeMenuState, PROJECT_SNIPPETS } = await import('../src/main/snippets.ts');
const { SCRIPTS_INVOKE } = await import('../src/shared/scripts-api.ts');
const { COMMANDS, commandById } = await import('../src/shared/commands/index.ts');
const { SCRIPT_COMMANDS, scriptMayRun } = await import('../src/shared/commands/script-allowed.ts');

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'texforge-snippets-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('reading snippet files', () => {
  it('reads TeXforge’s own, the user’s and the project’s, and only snippet files', async () => {
    const builtinFile = path.join(dir, 'latex.snippets');
    const userDir = path.join(dir, 'user');
    const root = path.join(dir, 'project');
    await mkdir(userDir, { recursive: true });
    await mkdir(path.join(root, PROJECT_SNIPPETS), { recursive: true });
    await writeFile(builtinFile, 'snippet a "a"\nA\nendsnippet\n');
    await writeFile(path.join(userDir, 'mine.snippets'), 'snippet b "b"\nB\nendsnippet\n');
    await writeFile(path.join(userDir, 'notes.txt'), 'not one');
    await writeFile(path.join(root, PROJECT_SNIPPETS, 'paper.snippets'), 'snippet c "c"\nC\nendsnippet\n');
    await writeFile(path.join(userDir, 'big.snippets'), 'x'.repeat(1024 * 1024 + 1));
    const r = await readSnippetFiles({ userDir, builtinFile }, root);
    expect(r.files.map((f) => `${f.source}:${f.file}`)).toEqual(['builtin:latex.snippets', 'user:mine.snippets', `project:${PROJECT_SNIPPETS}/paper.snippets`]);
    expect(r.unreadable.join('\n')).toMatch(/big\.snippets: larger than 1 MB/);
    const none = await readSnippetFiles({ userDir: path.join(dir, 'nowhere'), builtinFile }, null);
    expect(none.files.map((f) => f.source)).toEqual(['builtin']);
  });
});

describe('the Scripts menu’s state from a window', () => {
  it('keeps plain, bounded data and only script commands', () => {
    const s = sanitizeMenuState({
      files: [{ source: 'user', file: 'mine.snippets', snippets: 3, code: 1, problems: 0 }, { source: 'elsewhere', file: 'x' }, { source: 'project', file: 'y'.repeat(400) }],
      projectOff: 2,
      commands: [
        { id: 'script.user.wrap', title: 'Wrap', menu: 'Mine', accelerator: 'CmdOrCtrl+Alt+1' },
        { id: 'project.settings', title: 'Project Settings' },
        { id: 'script.project.x', title: 'z'.repeat(500) },
      ],
      recording: 'yes',
      hasMacro: true,
    });
    expect(s).toEqual({
      files: [{ source: 'user', file: 'mine.snippets', snippets: 3, code: 1, problems: 0 }],
      projectOff: 2,
      commands: [{ id: 'script.user.wrap', title: 'Wrap', menu: 'Mine', accelerator: 'CmdOrCtrl+Alt+1' }],
      recording: false,
      hasMacro: true,
    });
    expect(sanitizeMenuState('nonsense')).toBeNull();
  });
});

describe('the allow list of tf.run', () => {
  it('names only commands that exist and run in the window', async () => {
    const menuSrc = await readFile(path.join(import.meta.dirname, '../src/main/menu.ts'), 'utf8');
    for (const id of SCRIPT_COMMANDS) {
      if (id.startsWith('menu:')) {
        expect(menuSrc, id).toContain(`'${id.slice(5)}'`);
        continue;
      }
      const c = commandById(id);
      expect(c, id).toBeDefined();
      expect(c!.run, id).not.toBe('main');
    }
  });

  it('leaves out every command that grants, trusts, exports, saves, publishes, opens or runs programs', () => {
    const risky = /grant|trust|shell|escape|export|save|publish|open|reveal|program|permission|outside|settings|install|print|link|url|email|update|quit|close|new-window/i;
    // Insert's templates (`insert.url` puts `\\url{}` in the text) are text, not acts
    const named = COMMANDS.filter((c) => risky.test(c.id) && c.run !== 'insert');
    expect(named.length).toBeGreaterThan(5);
    for (const c of named) expect(scriptMayRun(c.id), c.id).toBe(false);
    for (const id of ['menu:save', 'menu:save-as', 'menu:export-pdf', 'menu:outside-files', 'menu:settings', 'menu:open', 'menu:new-window', 'menu:quit']) expect(scriptMayRun(id), id).toBe(false);
  });

  it('lets scripts run the commands of snippet files, in their own namespace only', () => {
    expect(scriptMayRun('script.user.wrap')).toBe(true);
    expect(scriptMayRun('script.project.build-table')).toBe(true);
    expect(scriptMayRun('user.wrap')).toBe(false);
    expect(scriptMayRun('project.settings')).toBe(false);
  });
});

describe('saving a snippet file', () => {
  it('writes only into the two folders, checks what was read, and does not write through a link out of the project', async () => {
    const userDir = path.join(dir, 'save-user');
    const root = path.join(dir, 'save-project');
    const linked = path.join(dir, 'save-linked');
    const outside = path.join(dir, 'save-outside');
    for (const d of [root, path.join(linked, '.texforge'), outside]) await mkdir(d, { recursive: true });
    await symlink(outside, path.join(linked, PROJECT_SNIPPETS));
    let project: { root: string } | null = { root };
    const told: string[] = [];
    const record = { id: 1, get project() { return project; } };
    const windows = { all: () => [record], fromSender: () => record, onChanged: () => undefined, send: (_r: unknown, ch: string) => told.push(ch) };
    const reg = registerSnippets({ windows: windows as never, userDir, builtinFile: path.join(dir, 'none.snippets'), headless: true });
    const write = (...args: unknown[]) => handlers.get(SCRIPTS_INVOKE.write)!({ sender: {}, senderFrame: { url: 'app://texforge/' } }, ...args) as Promise<{ ok: boolean; message?: string }>;
    try {
      expect(await write('user', 'mine.snippets', 'snippet a "a"\nA\nendsnippet\n', null)).toEqual({ ok: true });
      expect(await readFile(path.join(userDir, 'mine.snippets'), 'utf8')).toMatch(/snippet a/);
      // a new file that is there already; a file changed since it was read
      expect((await write('user', 'mine.snippets', 'x', null)).ok).toBe(false);
      expect((await write('user', 'mine.snippets', 'x', 'something else')).message).toMatch(/changed on disk/);
      // names: only snippet files, in the folder itself
      for (const name of ['../escape.snippets', 'a/b.snippets', 'notes.txt', '.hidden.snippets']) expect((await write('user', name, 'x', null)).ok, name).toBe(false);
      expect((await write('elsewhere', 'a.snippets', 'x', null)).ok).toBe(false);
      expect(await write('project', 'paper.snippets', 'snippet p "p"\nP\nendsnippet\n', null)).toEqual({ ok: true });
      expect(await readFile(path.join(root, PROJECT_SNIPPETS, 'paper.snippets'), 'utf8')).toMatch(/snippet p/);
      project = { root: linked };
      expect((await write('project', 'paper.snippets', 'x', null)).message).toMatch(/leads out of the project/);
      project = null;
      expect((await write('project', 'paper.snippets', 'x', null)).message).toMatch(/no project/);
      expect(told).toContain('snippets-changed');
    } finally {
      reg.close();
    }
  });
});

describe('the help’s examples', () => {
  it('read as snippet files without a problem', async () => {
    const { SnippetLibrary } = await import('@texforge/editor/snippets');
    const page = await readFile(path.join(import.meta.dirname, '../src/help/content/05-snippets.md'), 'utf8');
    const blocks = [...page.matchAll(/^```\n([\s\S]*?)\n```$/gm)].map((m) => m[1]!);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    for (const text of blocks) {
      const lib = new SnippetLibrary([{ source: 'user', file: 'help.snippets', text: `${text}\n` }]);
      expect(lib.problems, text).toEqual([]);
      expect(lib.snippets.length + lib.commands.length, text).toBeGreaterThan(0);
    }
  });
});
