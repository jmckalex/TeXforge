// Main-process pieces of the first beta: the wrap-mode edit of .texforge.toml, external links,
// the project watcher's filter and batching, live settings, and the programs grant.

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FileGrantStore } from '@texforge/texdist';
import { displayUrl, externalUrl } from '../src/main/external.ts';
import { parseProjectToml, setWrapModeInToml } from '../src/main/project-settings.ts';
import { programsQuestion } from '../src/main/programs.ts';
import { defaultUserSettings, sanitizeUserSettings, UserSettingsStore } from '../src/main/settings.ts';
import { ProjectWatcher, relevant } from '../src/main/watch.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-beta-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const until = async (cond: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('Project → Wrap edits one key of .texforge.toml', () => {
  it('replaces the value in place, keeping the comment and the rest of the file', () => {
    const text = '[project]\nmain = "a.tex"\n\n[wrap]\n  mode = "fill"   # fill | sentence | off\ncolumn = 72\n';
    const out = setWrapModeInToml(text, 'sentence');
    expect(out).toBe('[project]\nmain = "a.tex"\n\n[wrap]\n  mode = "sentence"   # fill | sentence | off\ncolumn = 72\n');
    expect(parseProjectToml(out).settings.wrap).toMatchObject({ mode: 'sentence', column: 72 });
  });

  it('adds the key under an existing table, or the table at the end', () => {
    expect(setWrapModeInToml('[wrap]\ncolumn = 60\n', 'soft')).toBe('[wrap]\nmode = "soft"\ncolumn = 60\n');
    expect(setWrapModeInToml('[project]\nmain = "a.tex"\n', 'fill')).toBe('[project]\nmain = "a.tex"\n\n[wrap]\nmode = "fill"\n');
    expect(setWrapModeInToml('', 'sentence')).toBe('[wrap]\nmode = "sentence"\n');
  });

  it('keeps CRLF line endings', () => {
    expect(setWrapModeInToml('[wrap]\r\nmode = "fill"\r\n', 'soft')).toBe('[wrap]\r\nmode = "soft"\r\n');
  });

  it('refuses forms it does not edit rather than damage the file', () => {
    expect(() => setWrapModeInToml('wrap.mode = "fill"\n', 'soft')).toThrow(/by hand/);
    expect(() => setWrapModeInToml('wrap = { mode = "fill" }\n', 'soft')).toThrow(/by hand/);
  });

  it('reads "off", soft wrap’s earlier name, as soft, and replaces it when the mode is set', () => {
    expect(parseProjectToml('[wrap]\nmode = "off"\n')).toMatchObject({ settings: { wrap: { mode: 'soft' } }, warnings: [] });
    expect(setWrapModeInToml('[wrap]\nmode = "off"\n', 'fill')).toBe('[wrap]\nmode = "fill"\n');
  });
});

describe('external links', () => {
  it('allows http, https and mailto only', () => {
    expect(externalUrl('https://tug.org/texlive/')?.href).toBe('https://tug.org/texlive/');
    expect(externalUrl('http://example.com')?.hostname).toBe('example.com');
    expect(externalUrl('mailto:someone@example.com')?.protocol).toBe('mailto:');
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'texforge://app/x', 'smb://server/share', 'mailto:', 'https://', 'vscode://x', '', 'https://a.b/\u0000x']) {
      expect(externalUrl(bad), bad).toBeNull();
    }
    expect(externalUrl(`https://a.example/${'x'.repeat(5000)}`)).toBeNull();
    expect(externalUrl(42)).toBeNull();
  });

  it('shows a long address shortened', () => {
    const u = externalUrl(`https://a.example/${'x'.repeat(400)}`)!;
    expect(displayUrl(u).length).toBeLessThanOrEqual(301);
  });
});

describe('the project watcher', () => {
  it('ignores what other programs write that is not the project', () => {
    expect(relevant('chapters/one.tex')).toBe(true);
    expect(relevant('.texforge.toml')).toBe(true);
    for (const r of ['.git/index', 'main.tex~', '#main.tex#', '.DS_Store', 'a/.hidden.tex', 'main.tex.tf-save', '.main.tex.tf-save-1234']) expect(relevant(r), r).toBe(false);
  });

  it('reports changes in a batch, and not the app’s own writes', async () => {
    await writeFile(path.join(dir, 'a.tex'), 'one');
    await writeFile(path.join(dir, 'b.tex'), 'one');
    const reports: Array<{ paths: string[]; listing: boolean; settings: boolean }> = [];
    const w = new ProjectWatcher(dir, (c) => reports.push(c), { settleMs: 60 });
    w.start();
    try {
      await new Promise((r) => setTimeout(r, 100));
      await writeFile(path.join(dir, 'a.tex'), 'two');
      await until(() => reports.some((r) => r.paths.includes('a.tex')));
      reports.length = 0;
      await writeFile(path.join(dir, 'b.tex'), 'mine');
      const { stat } = await import('node:fs/promises');
      const st = await stat(path.join(dir, 'b.tex'));
      w.ownWrite('b.tex', { mtimeMs: st.mtimeMs, size: st.size });
      await writeFile(path.join(dir, 'c.tex'), 'new');
      await writeFile(path.join(dir, '.texforge.toml'), '[wrap]\nmode = "off"\n');
      await until(() => reports.some((r) => r.paths.includes('c.tex')) && reports.some((r) => r.settings));
      const all = reports.flatMap((r) => r.paths);
      expect(all).not.toContain('b.tex');
      expect(reports.some((r) => r.listing)).toBe(true);
    } finally {
      w.stop();
    }
  });
});

describe('settings that apply at once', () => {
  it('validate the new fields and migrate the old autosave switch', () => {
    const { settings, problems } = sanitizeUserSettings({
      editor: { autosave: true, fontFamily: 'Iosevka; color: red', wrap: { mode: 'sentence', column: 5 } },
      ui: { theme: 'dark' },
    });
    expect(settings.editor.autosave).toBe('delay');
    expect(settings.editor.fontFamily).toBe('');
    expect(settings.editor.wrap).toEqual({ mode: 'sentence', column: 80, keepBreaks: true, braceIndent: true, itemIndent: 'hanging' });
    expect(settings.ui.theme).toBe('dark');
    expect(problems).toEqual(expect.arrayContaining(['editor.fontFamily', 'editor.wrap.column']));
    expect(sanitizeUserSettings({ editor: { autosave: false } }).settings.editor.autosave).toBe('off');
    expect(defaultUserSettings().editor.autosave).toBe('delay');
    // editor.softWrap, the switch before wrapping became one choice: ignored, without a word
    expect('softWrap' in defaultUserSettings().editor).toBe(false);
    expect(sanitizeUserSettings({ editor: { softWrap: false } })).toMatchObject({ settings: { editor: { wrap: { mode: 'fill' } } }, problems: [] });
    expect('softWrap' in sanitizeUserSettings({ editor: { softWrap: 1 } }).settings.editor).toBe(false);
    // hover previews of references, on unless turned off
    expect(defaultUserSettings().editor.referencePreviews).toBe(true);
    expect(sanitizeUserSettings({ editor: { referencePreviews: false } }).settings.editor.referencePreviews).toBe(false);
    // Tab re-indents as AUCTeX's does, unless turned off
    expect(defaultUserSettings().editor.tabReindents).toBe(true);
    expect(sanitizeUserSettings({ editor: { tabReindents: false } }).settings.editor.tabReindents).toBe(false);
    expect(sanitizeUserSettings({ editor: { tabReindents: 'no' } }).problems).toEqual(['editor.tabReindents']);
    // brace indentation on, items hanging (AUCTeX's), unless chosen otherwise
    const w = sanitizeUserSettings({ editor: { wrap: { braceIndent: false, itemIndent: 'nested' } } });
    expect(w.settings.editor.wrap).toMatchObject({ braceIndent: false, itemIndent: 'nested' });
    expect(sanitizeUserSettings({ editor: { wrap: { braceIndent: 'yes', itemIndent: 'flush' } } }).problems).toEqual(['editor.wrap.braceIndent', 'editor.wrap.itemIndent']);
  });

  it('are reloaded when settings.json is edited by hand, not after the store’s own writes', async () => {
    const s = await UserSettingsStore.load(dir);
    const seen: number[] = [];
    s.onChange((x) => seen.push(x.editor.fontSize));
    s.watch();
    try {
      await s.update((x) => {
        x.editor.fontSize = 14;
      });
      expect(seen).toEqual([14]);
      await new Promise((r) => setTimeout(r, 200));
      expect(seen).toEqual([14]); // the write itself is not reported again
      const json = JSON.parse(await readFile(s.file, 'utf8'));
      json.editor.fontSize = 18;
      await writeFile(s.file, JSON.stringify(json));
      await until(() => seen.includes(18));
      expect(s.get().editor.fontSize).toBe(18);
      await writeFile(s.file, '{ half-written');
      await new Promise((r) => setTimeout(r, 250));
      expect(s.get().editor.fontSize).toBe(18); // not JSON: kept what it had
    } finally {
      s.close();
    }
  });

  it('remember the chosen main file by project root', async () => {
    const s = await UserSettingsStore.load(dir);
    await s.rememberMain('/work/thesis', 'notes.tex');
    const again = await UserSettingsStore.load(dir);
    expect(again.mainFor('/work/thesis')).toBe('notes.tex');
    expect(sanitizeUserSettings({ projectMain: { '/a': '../x.tex', rel: 'a.tex', '/b': 'b.tex' } }).settings.projectMain).toEqual({ '/b': 'b.tex' });
  });
});

describe('allowing a project to run programs', () => {
  it('is kept outside the project, by real path; a copy or a moved folder is not allowed', async () => {
    const config = path.join(dir, 'config');
    const project = path.join(dir, 'paper');
    await mkdir(project, { recursive: true });
    const store = new FileGrantStore(config);
    expect(store.isGranted(project)).toBe(false);
    store.grant(project);
    expect(store.isGranted(project)).toBe(true);
    // through a symbolic link: the same project
    await symlink(project, path.join(dir, 'link'));
    expect(store.isGranted(path.join(dir, 'link'))).toBe(true);
    // a copy elsewhere: another path, not allowed
    await mkdir(path.join(dir, 'copy'));
    expect(store.isGranted(path.join(dir, 'copy'))).toBe(false);
    // the grant file is not in the project
    expect(store.file.startsWith(project)).toBe(false);
    store.revoke(project);
    expect(store.isGranted(project)).toBe(false);
  });

  it('refuses a grant file inside the project it would grant', async () => {
    const project = path.join(dir, 'p');
    await mkdir(path.join(project, '.config'), { recursive: true });
    // (The directory must exist: texdist's check compares canonical paths, and a missing one
    // under a symbolic link, such as macOS's /var → /private/var, is not canonicalised.)
    const inside = new FileGrantStore(path.join(project, '.config'));
    expect(() => inside.grant(project)).toThrow(/inside the project/);
    expect(inside.isGranted(project)).toBe(false);
  });

  it('asks plainly, with Don’t Allow as the default', () => {
    const q = programsQuestion('paper', '/Users/x/paper');
    expect(q.buttons[q.defaultId]).toBe('Don’t Allow');
    expect(q.cancelId).toBe(q.defaultId);
    expect(q.detail).toMatch(/run programs on this computer with your own permissions/);
    expect(q.detail).toMatch(/Only allow projects whose source you trust/);
  });
});
