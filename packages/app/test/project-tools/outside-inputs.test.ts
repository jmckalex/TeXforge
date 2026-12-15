/**
 * Follow-ups to the project tools (handover/project-tools.md):
 *
 * - The word count's inputs outside the project (a full path, `../`, a link out) are named as
 *   TeX finds them, and main reads them under the outside rule (src/main/project-tools/read-input.ts):
 *   by default; with `outsideFiles: ask` only under a grant, otherwise `refused`.
 * - ⌘0, ⌘9, ⌘8 are the View menu's keys, and the window's command runner takes them
 *   (MENU_KEYS_IN_WINDOW); the preview pane has no zoom-mode key of its own.
 */

import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readInput, type ReadInputRule } from '../../src/main/project-tools/read-input.ts';
import { COMMANDS, resolveKeys } from '../../src/shared/commands/index.ts';
import { MENU_KEYS_IN_WINDOW } from '../../src/shared/commands/project-tools.ts';
import { chordId, parseKey } from '../../src/shared/keys.ts';
import { countWords, fromFolder, leavesProject, normalizeName, resolveInclude } from '../../src/shared/word-count.ts';

describe('include names outside the project', () => {
  it('keeps a full path and a name that leaves the folder', () => {
    expect(resolveInclude('/Users/me/shared/macros', 'input')).toEqual(['/Users/me/shared/macros.tex', '/Users/me/shared/macros']);
    expect(resolveInclude('../common/defs.tex', 'input')).toEqual(['../common/defs.tex']);
    expect(resolveInclude('./chap1', 'texfile')).toEqual(['chap1.tex']);
    expect(resolveInclude('sub/../chap1', 'texfile')).toEqual(['chap1.tex']);
    expect(resolveInclude('part', 'input', '/abs/dir/')).toEqual(['/abs/dir/part.tex', '/abs/dir/part']);
    expect(resolveInclude('/abs/part', 'input', 'ignored')).toEqual(['/abs/part.tex', '/abs/part']);
    expect(resolveInclude('', 'input')).toEqual([]);
  });

  it('names as seen from the main file’s folder', () => {
    expect(fromFolder('paper/', '../shared/a.tex')).toBe('shared/a.tex');
    expect(fromFolder('', '../shared/a.tex')).toBe('../shared/a.tex');
    expect(fromFolder('paper/', '/x/a.tex')).toBe('/x/a.tex');
    expect(normalizeName('/a/../../b')).toBe('/b');
    expect(normalizeName('a/./b//c/..')).toBe('a/b');
    expect(leavesProject('../a.tex')).toBe(true);
    expect(leavesProject('/a.tex')).toBe(true);
    expect(leavesProject('a/../b.tex')).toBe(false);
    expect(leavesProject('..a.tex')).toBe(false);
  });

  it('counts a full-path input when it is read, and lists it as missing when it is not', () => {
    const main = String.raw`\documentclass{article}
\begin{document}
One two three.
\input{/shared/extra}
\input{../beside}
\end{document}
`;
    const files: Record<string, string> = { '/shared/extra.tex': 'Four five six seven.', '../beside.tex': 'Eight nine.' };
    const all = countWords('main.tex', main, { read: (n) => files[n] ?? null, resolve: resolveInclude });
    expect(all.total.text).toBe(9);
    expect(all.files).toEqual(['main.tex', '/shared/extra.tex', '../beside.tex']);
    const none = countWords('main.tex', main, { read: () => null, resolve: resolveInclude });
    expect(none.total.text).toBe(3);
    expect(none.missing).toEqual(['/shared/extra.tex', '../beside.tex']);
  });
});

describe('readInput: the outside rule', () => {
  let tmp = '';
  let root = '';
  let outside = '';
  const rule = (o: Partial<ReadInputRule> = {}): ReadInputRule => ({ root, readsOutside: true, covers: () => false, ...o });

  beforeAll(async () => {
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-read-input-')));
    root = path.join(tmp, 'project');
    outside = path.join(tmp, 'shared');
    await mkdir(root);
    await mkdir(outside);
    await writeFile(path.join(root, 'main.tex'), 'Inside.');
    await writeFile(path.join(root, 'notes.dat'), 'Inside, any name.');
    await writeFile(path.join(outside, 'extra.tex'), 'Words from outside.');
    await writeFile(path.join(outside, 'id_rsa'), 'not for the page');
    await writeFile(path.join(outside, 'binary.tex'), new Uint8Array([0x41, 0, 0x42]));
    await writeFile(path.join(outside, 'big.tex'), Buffer.alloc(8 * 1024 * 1024 + 1, 0x61));
    await symlink(outside, path.join(root, 'linked'));
  });
  afterAll(async () => {
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  it('allow (the default): a full path, a ../ name and a link out are read', async () => {
    expect(await readInput(rule(), path.join(outside, 'extra.tex'))).toEqual({ kind: 'text', text: 'Words from outside.' });
    expect(await readInput(rule(), '../shared/extra.tex')).toEqual({ kind: 'text', text: 'Words from outside.' });
    expect(await readInput(rule(), 'linked/extra.tex')).toEqual({ kind: 'text', text: 'Words from outside.' });
  });

  it('ask: refused without a grant, read under one', async () => {
    const ask = rule({ readsOutside: false });
    expect(await readInput(ask, path.join(outside, 'extra.tex'))).toEqual({ kind: 'refused', reason: 'outside' });
    expect(await readInput(ask, '../shared/extra.tex')).toEqual({ kind: 'refused', reason: 'outside' });
    expect(await readInput(ask, 'linked/extra.tex')).toEqual({ kind: 'refused', reason: 'outside' });
    const granted = rule({ readsOutside: false, covers: (p) => p === outside || p.startsWith(`${outside}/`) });
    expect(await readInput(granted, path.join(outside, 'extra.tex'))).toEqual({ kind: 'text', text: 'Words from outside.' });
    expect(await readInput(granted, 'linked/extra.tex')).toEqual({ kind: 'text', text: 'Words from outside.' });
    // inside the project, ask or not
    expect(await readInput(ask, 'main.tex')).toEqual({ kind: 'text', text: 'Inside.' });
    expect(await readInput(ask, 'notes.dat')).toEqual({ kind: 'text', text: 'Inside, any name.' });
  });

  it('outside, only TeX source by its name, text, at most 8 MB; missing is missing', async () => {
    expect(await readInput(rule(), path.join(outside, 'id_rsa'))).toEqual({ kind: 'refused', reason: 'not-text' });
    expect(await readInput(rule(), path.join(outside, 'binary.tex'))).toEqual({ kind: 'refused', reason: 'not-text' });
    expect(await readInput(rule(), path.join(outside, 'big.tex'))).toEqual({ kind: 'refused', reason: 'too-large' });
    expect(await readInput(rule(), outside)).toEqual({ kind: 'refused', reason: 'not-text' });
    expect(await readInput(rule(), path.join(outside, 'none.tex'))).toEqual({ kind: 'missing' });
    // the rule comes first: in ask mode nothing about a file outside is told but "refused"
    expect(await readInput(rule({ readsOutside: false }), path.join(outside, 'none.tex'))).toEqual({ kind: 'refused', reason: 'outside' });
    await expect(readInput(rule(), 42)).rejects.toThrow(/refused/);
    await expect(readInput(rule(), 'a\0b')).rejects.toThrow(/refused/);
  });
});

describe('⌘0, ⌘9, ⌘8: the menu’s keys, taken in the window', () => {
  it('Actual Size, Fit Width and Fit Page are menu items whose keys come from MENU_KEYS', () => {
    const keys = resolveKeys(undefined, 'mac');
    const want: Record<string, string> = { 'view.actual-size': 'Mod-0', 'view.fit-width': 'Mod-9', 'view.fit-page': 'Mod-8' };
    expect([...MENU_KEYS_IN_WINDOW].sort()).toEqual(Object.keys(want).sort());
    for (const [id, key] of Object.entries(want)) {
      const c = COMMANDS.find((x) => x.id === id)!;
      expect(c.menuItem, id).toBeTruthy();
      expect(c.run).toBe('window');
      const k = keys.byId.get(id)!;
      expect(k.from).toBe('menu');
      expect(k.chord).toBe(chordId(parseKey(key, 'mac')!));
      // not a chord of the registry's own keys: only the window listener's menu fallback runs it
      expect(keys.byChord.get(k.chord)).toBeUndefined();
    }
  });
});
