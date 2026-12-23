/**
 * The side bar's five tools (renderer/ai/tools.ts) against a stand-in for the window: the
 * project's files on disk, the tabs open, the held place and the problems; and at the end through
 * the real editor pane, to see that an edit reaches the typesetting session, and what the user
 * does to a selection while the model works. Node has no document, so there the view is stood in
 * for, as in the editor's ai-edit.test.ts.
 */

import { redo, undo } from '@codemirror/commands';
import { createEditorPane, TexEditorPane } from '@texforge/editor';
import type { Diagnostic, FileChange, FileId, FilesChanged, View } from '@texforge/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { kindOf } from '../src/main/files.ts';
import { validate } from '../src/mcp/schema.ts';
import { runTool, type ToolHost } from '../src/renderer/ai/tools.ts';
import type { AiToolCall, AiToolName, AiToolResult } from '../src/shared/ai-api.ts';
import { AI_TOOLS } from '../src/shared/ai-tools.ts';
import type { FileEntry } from '../src/shared/api.ts';

vi.mock('@codemirror/view', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@codemirror/view')>();
  type State = import('@codemirror/state').EditorState;
  type Tr = import('@codemirror/state').Transaction;
  type Spec = import('@codemirror/state').TransactionSpec;
  function FakeView(config: { state: State; dispatchTransactions(trs: readonly Tr[], view: unknown): void }) {
    const part = () => ({ dataset: {}, setAttribute() {} });
    const view = {
      state: config.state,
      contentDOM: part(),
      dom: part(),
      scrollDOM: { getBoundingClientRect: () => ({ top: 0 }) },
      documentTop: 0,
      root: { activeElement: null },
      update(trs: readonly Tr[]) {
        view.state = trs.at(-1)?.state ?? view.state;
      },
      setState(state: State) {
        view.state = state;
      },
      dispatch(...specs: Array<Tr | Spec>) {
        const made = specs.length === 1 && 'startState' in specs[0]! ? [specs[0] as Tr] : [view.state.update(...(specs as Spec[]))];
        config.dispatchTransactions(made, view);
      },
      lineBlockAtHeight: () => ({ from: 0, top: 0 }),
      scrollSnapshot: () => actual.EditorView.scrollIntoView(0),
      focus() {},
      destroy() {},
    };
    return view;
  }
  Object.setPrototypeOf(FakeView, actual.EditorView);
  return { ...actual, EditorView: FakeView };
});

function element(): HTMLElement {
  const doc = { createElement: () => element(), activeElement: null, defaultView: null };
  return {
    ownerDocument: doc, className: '', textContent: '', title: '', hidden: false, value: '', tabIndex: 0, id: '', label: '', dataset: {},
    offsetLeft: 0, offsetWidth: 0, scrollLeft: 0, scrollWidth: 0, clientWidth: 0,
    append() {}, replaceChildren() {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, contains: () => false, focus() {}, remove() {},
    attachShadow: () => element(),
  } as unknown as HTMLElement;
}

type Edit = { from: number; to: number; insert: string; expect: string };
type Place = { file: FileId; from: number; to: number; selected: string; changedBy?: 'own' | 'user' };

class Project implements ToolHost {
  readonly disk: Map<FileId, string>;
  /** The open tabs, with their unsaved text. */
  readonly tabs = new Map<FileId, string>();
  listing: FileEntry[];
  problems: Diagnostic[] = [];
  readonly places = new Map<string, Place>();
  readonly applied: Array<Edit & { file: FileId }> = [];
  opened: FileId[] = [];
  /** Run when a text is asked for, as what the user does while a tool waits. */
  meanwhile: ((file: FileId) => void) | null = null;
  /** What the editor is busy with in a file (pane.ts `busyWith`). */
  busy: (file: FileId) => 'composing' | 'command' | null = () => null;

  constructor(files: Record<string, string>) {
    this.disk = new Map(Object.entries(files));
    this.listing = [...this.disk].map(([path, text]) => ({ path, size: text.length, kind: kindOf(path.slice(path.lastIndexOf('/') + 1)) }));
  }

  files(): readonly FileEntry[] {
    return this.listing;
  }

  async text(file: FileId): Promise<string | null> {
    this.meanwhile?.(file);
    return this.tabs.get(file) ?? this.disk.get(file) ?? null;
  }

  async openQuietly(file: FileId): Promise<boolean> {
    if (this.tabs.has(file)) return true;
    const text = this.disk.get(file);
    if (text === undefined) return false;
    this.tabs.set(file, text);
    this.opened.push(file);
    return true;
  }

  readonly editor: ToolHost['editor'] = {
    applyEdit: (file, changes) => {
      const text = this.tabs.get(file);
      if (text === undefined || changes.some((c) => text.slice(c.from, c.to) !== c.expect)) return null;
      this.applied.push(...changes.map((c) => ({ file, ...c })));
      const next = [...changes].reverse().reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), text);
      this.tabs.set(file, next);
      const line = (at: number): number => next.slice(0, at).split('\n').length;
      const last = changes[changes.length - 1]!;
      const end = last.from + changes.slice(0, -1).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0);
      return { fromLine: line(changes[0]!.from), toLine: line(end + last.insert.replace(/\n$/, '').length) };
    },
    heldPlace: (name) => this.places.get(name) ?? null,
    busyWith: (file) => this.busy(file),
  };

  openFiles(): readonly FileId[] {
    return [...this.tabs.keys()];
  }

  diagnostics(): readonly Diagnostic[] {
    return this.problems;
  }

  /** The cursor held in `file` for this message, behind `after`, with `selected` selected from there. */
  hold(file: FileId, after: string, selected = ''): void {
    this.tabs.set(file, this.tabs.get(file) ?? this.disk.get(file)!);
    const from = this.tabs.get(file)!.indexOf(after) + after.length;
    this.places.set('turn', { file, from, to: from + selected.length, selected });
  }
}

const run = (host: ToolHost, name: AiToolName, args: Record<string, unknown> = {}) => runTool(host, { id: 'call-1', name, args } as AiToolCall, 'turn');
const edit = (host: ToolHost, old_text: string, new_text: string, path = 'main.tex') => run(host, 'edit_file', { path, old_text, new_text });
const insert = (host: ToolHost, text: string) => run(host, 'insert_at_cursor', { text });

const MAIN = '\\documentclass{article}\n\\begin{document}\nThe survey was sent to all.\nIt was short.\n\\end{document}\n';
const project = (more: Record<string, string> = {}): Project => new Project({ 'main.tex': MAIN, 'refs.bib': '@book{a,}\n', 'sections/method.tex': 'Method.\n', ...more });

/** A refusal: nothing was done, and one sentence says what to do. */
function refused(result: { ok: boolean; text: string; edit?: unknown }): string {
  expect(result.ok).toBe(false);
  expect(result.edit).toBeUndefined();
  return result.text;
}

/** The project's parts as a plain object, so that a test can change one. */
function stand(p: Project): ToolHost {
  return { files: () => p.files(), text: (f) => p.text(f), openQuietly: (f) => p.openQuietly(f), editor: p.editor, diagnostics: () => p.diagnostics() };
}

describe('list_files', () => {
  it('gives each file with its size and kind', async () => {
    const r = await run(project({ 'figures/a.png': 'png' }), 'list_files');
    expect(r).toEqual({ ok: true, text: `main.tex (${MAIN.length} bytes, tex)\nrefs.bib (10 bytes, bib)\nsections/method.tex (8 bytes, tex)\nfigures/a.png (3 bytes, image)` });
  });

  it('stops at 500 and says how many more there are', async () => {
    const p = new Project(Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`f${i}.tex`, ''])));
    const rows = (await run(p, 'list_files')).text.split('\n');
    expect(rows.length).toBe(501);
    expect(rows[499]).toBe('f499.tex (0 bytes, tex)');
    expect(rows[500]).toMatch(/^12 more files are not listed/);
    expect((await run(new Project({}), 'list_files')).text).toBe('The project has no files.');
  });
});

describe('a path that is not listed', () => {
  it('is refused by every tool that takes one, and nothing is read or opened', async () => {
    const p = project();
    let asked = 0;
    p.meanwhile = () => asked++;
    for (const path of ['../secret.tex', '/etc/passwd', './main.tex', 'main.tex/', 'sections/../main.tex', 'MAIN.TEX', 'article.cls', '']) {
      expect(refused(await run(p, 'read_file', { path })), path).toMatch(/^No file of the project is called /);
      expect(refused(await edit(p, 'short', 'long', path)), path).toMatch(/^No file of the project is called /);
    }
    expect(asked).toBe(0);
    expect(p.opened).toEqual([]);
    p.places.set('turn', { file: 'gone.tex', from: 0, to: 0, selected: '' });
    expect(refused(await insert(p, 'x'))).toMatch(/^No file of the project is called gone\.tex/);
  });

  it('names up to three paths that look like it', async () => {
    const p = project({ 'method.txt': 'm', 'old/method.tex': 'm', 'methods.tex': 'm' });
    const r = refused(await run(p, 'read_file', { path: 'method.tex' }));
    expect(r).toBe('No file of the project is called method.tex, so use one of these paths instead: sections/method.tex, old/method.tex, method.txt.');
    expect(refused(await run(p, 'read_file', { path: './main.tex' }))).toContain('instead: main.tex.');
    expect(refused(await run(p, 'read_file', { path: 'mian.tex' }))).toContain('instead: main.tex.');
    expect(refused(await run(p, 'read_file', { path: 'nothing-like-it.tex' }))).toBe('No file of the project is called nothing-like-it.tex, so call list_files and use a path exactly as it gives it.');
  });
});

describe('read_file', () => {
  it('gives numbered lines, with unsaved changes, after a line that says which', async () => {
    const p = project();
    p.tabs.set('main.tex', 'one\ntwo\nthree\nfour\n');
    expect(await run(p, 'read_file', { path: 'main.tex' })).toEqual({ ok: true, text: 'main.tex, lines 1 to 5 of 5\n     1| one\n     2| two\n     3| three\n     4| four\n     5| ' });
    expect((await run(p, 'read_file', { path: 'main.tex', from_line: 2, to_line: 3 })).text).toBe('main.tex, lines 2 to 3 of 5\n     2| two\n     3| three');
    expect((await run(p, 'read_file', { path: 'main.tex', from_line: 4, to_line: 99 })).text).toBe('main.tex, lines 4 to 5 of 5\n     4| four\n     5| ');
    expect(refused(await run(p, 'read_file', { path: 'main.tex', from_line: 6 }))).toBe('main.tex has 5 lines, so give a from_line of 5 or less.');
    expect(refused(await run(p, 'read_file', { path: 'main.tex', from_line: 3, to_line: 2 }))).toMatch(/to_line of 3 or more/);
    expect(p.opened).toEqual([]);
  });

  it('gives at most 1500 lines and says how to go on', async () => {
    const p = project({ 'long.tex': Array.from({ length: 3200 }, (_, i) => `line ${i + 1}`).join('\n') });
    const rows = (await run(p, 'read_file', { path: 'long.tex' })).text.split('\n');
    expect(rows[0]).toBe('long.tex, lines 1 to 1500 of 3200');
    expect(rows.length).toBe(1502);
    expect(rows[1500]).toBe('  1500| line 1500');
    expect(rows[1501]).toBe('Left out: lines 1501 to 3200; call read_file with from_line 1501 to go on.');
    expect((await run(p, 'read_file', { path: 'long.tex', from_line: 3000 })).text.split('\n')[0]).toBe('long.tex, lines 3000 to 3200 of 3200');
  });

  it('gives at most 60 000 characters, whole lines, and goes on where it stopped', async () => {
    const paragraph = (n: number): string => `${n} ${'x'.repeat(750)}`;
    const p = project({ 'long.tex': Array.from({ length: 200 }, (_, i) => paragraph(i + 1)).join('\n') });
    const r = await run(p, 'read_file', { path: 'long.tex' });
    expect(r.text.length).toBeLessThanOrEqual(60_000);
    const rows = r.text.split('\n');
    const last = rows.length - 2;
    expect(rows[0]).toBe(`long.tex, lines 1 to ${last} of 200`);
    expect(rows[last]).toBe(`${String(last).padStart(6)}| ${paragraph(last)}`);
    expect(rows.at(-1)).toBe(`Left out: lines ${last + 1} to 200; call read_file with from_line ${last + 1} to go on.`);
    expect((await run(p, 'read_file', { path: 'long.tex', from_line: last + 1 })).text.split('\n')[1]).toBe(`${String(last + 1).padStart(6)}| ${paragraph(last + 1)}`);
  });

  it('cuts a line that alone is too long, and says so', async () => {
    const p = project({ 'wide.tex': `${'y'.repeat(80_000)}\nnext` });
    const r = await run(p, 'read_file', { path: 'wide.tex' });
    expect(r.text.length).toBeLessThanOrEqual(60_000);
    const rows = r.text.split('\n');
    expect(rows[0]).toBe('wide.tex, lines 1 to 1 of 2');
    const shown = rows[1]!.length - '     1| '.length;
    expect(shown).toBeGreaterThan(58_000);
    expect(rows[2]).toBe(`Line 1 is cut: only the first ${shown} of its 80000 characters are shown.`);
    expect(rows[3]).toBe('Left out: line 2; call read_file with from_line 2 to go on.');
    // a long line that does not fit after others is left for the next call, not cut
    const q = project({ 'wide.tex': `first\n${'y'.repeat(59_990)}` });
    expect((await run(q, 'read_file', { path: 'wide.tex' })).text).toBe('wide.tex, lines 1 to 1 of 2\n     1| first\nLeft out: line 2; call read_file with from_line 2 to go on.');
  });

  it('says that a file is empty', async () => {
    expect(await run(project({ 'empty.tex': '' }), 'read_file', { path: 'empty.tex' })).toEqual({ ok: true, text: 'empty.tex is empty.' });
  });

  it('reads only what is text', async () => {
    const p = project({ 'a.png': 'x', 'b.pdf': '%PDF', 'c.zip': 'PK', 'd.tex': 'nul\0here', '.texforge.toml': '[build]\n' });
    for (const path of ['a.png', 'b.pdf', 'c.zip']) expect(refused(await run(p, 'read_file', { path })), path).toMatch(/is not a text file/);
    expect(refused(await run(p, 'read_file', { path: 'd.tex' }))).toMatch(/cannot be read as text/);
    p.listing.push({ path: 'gone.tex', size: 1, kind: 'tex' });
    expect(refused(await run(p, 'read_file', { path: 'gone.tex' }))).toMatch(/cannot be read as text/);
    // what decides what may run is read, never changed
    expect((await run(p, 'read_file', { path: '.texforge.toml' })).ok).toBe(true);
  });
});

describe('edit_file', () => {
  it('replaces the one occurrence, opening the file without showing it, and shows the changed lines', async () => {
    const p = project();
    const r = await edit(p, 'was sent to all.\nIt was short.', 'went to all.\nIt was brief.');
    expect(r).toEqual({ ok: true, text: 'Edited main.tex; lines 3 to 4 now read:\n     3| The survey went to all.\n     4| It was brief.', edit: { file: 'main.tex', fromLine: 3, toLine: 4 } });
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('was sent to all.\nIt was short.', 'went to all.\nIt was brief.'));
    expect(p.opened).toEqual(['main.tex']);
    // two changes, one in each line: what stays between them is not touched
    expect(p.applied.map((c) => [c.expect, c.insert])).toEqual([['as s', ''], ['short', 'brief']]);
  });

  it('changes only what differs between the two texts, so that what stays is not touched', async () => {
    const p = project();
    await edit(p, 'The survey was sent to all.', 'The survey was mailed to all.');
    const at = MAIN.indexOf('sent');
    expect(p.applied[0]).toEqual({ file: 'main.tex', from: at, to: at + 4, insert: 'mailed', expect: 'sent' });
    // characters written as two units are not cut in half
    const q = project({ 'e.tex': 'a 😀 b' });
    await edit(q, 'a 😀 b', 'a 😁 b', 'e.tex');
    expect(q.applied[0]).toMatchObject({ from: 2, to: 4, insert: '😁', expect: '😀' });
    expect(q.tabs.get('e.tex')).toBe('a 😁 b');
    // the same text twice over: the added one is put in whole
    const s = project({ 'r.tex': 'ab ab' });
    await edit(s, 'ab ab', 'ab ab ab', 'r.tex');
    expect(s.tabs.get('r.tex')).toBe('ab ab ab');
  });

  it('refuses to join two lines: a line break at an end of old_text that new_text lacks', async () => {
    const p = project();
    const joins = (at: string): string => `old_text ${at} with a line break and new_text does not, which would join two lines. Give both with it or both without it.`;
    expect(refused(await edit(p, 'It was short.\n', 'It was brief.'))).toBe(joins('ends'));
    expect(refused(await edit(p, '\nIt was short.', 'It was brief.'))).toBe(joins('begins'));
    expect(p.opened).toEqual([]);
    // with it in both, or an empty new_text, which takes the line away
    expect((await edit(p, 'It was short.\n', 'It was brief.\n')).ok).toBe(true);
    expect((await edit(p, 'It was brief.\n', '')).ok).toBe(true);
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('It was short.\n', ''));
  });

  it('takes CRLF for a line end in both texts', async () => {
    const p = project();
    expect((await edit(p, 'to all.\r\nIt was short.', 'to some.\r\nIt was short.\r\nVery.')).ok).toBe(true);
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('to all.\nIt was short.', 'to some.\nIt was short.\nVery.'));
    expect(refused(await edit(p, 'Very.\n', 'Very.\r\n'))).toMatch(/the same/);
  });

  it('refuses a text that is not there, and opens nothing', async () => {
    const p = project();
    expect(refused(await edit(p, 'The poll was sent', 'x'))).toBe('old_text is not in main.tex, so read the file again with read_file and copy the text exactly, with its line breaks.');
    expect(p.opened).toEqual([]);
    expect(p.applied).toEqual([]);
  });

  it('shows the lines where a text differs only in its spaces and line breaks', async () => {
    const p = project();
    const r = refused(await edit(p, 'was sent  to all. It was short.', 'x'));
    expect(r).toBe('old_text is not in main.tex as written, only with other spaces and line breaks, so copy it exactly from lines 3 to 4:\n     3| The survey was sent to all.\n     4| It was short.');
    expect(refused(await edit(p, '  The\tsurvey\nwas  ', 'x'))).toContain('copy it exactly from line 3:\n     3| The survey');
    // two such places: no lines, as neither is the one for sure
    expect(refused(await edit(project({ 'main.tex': 'a  b\na\nb\n' }), 'a b', 'x'))).toMatch(/read the file again/);
  });

  it('refuses a text that occurs more than once, and says where', async () => {
    const p = project({ 'main.tex': 'so it is\nand\nso it is, so it is\n' });
    expect(refused(await edit(p, 'so it is', 'x'))).toBe('old_text occurs 3 times in main.tex, in lines 1 and 3, so give more of the text around the one you mean, until it occurs only once.');
    // places that overlap are places too
    expect(refused(await edit(project({ 'main.tex': 'aaaa' }), 'aaa', 'b'))).toContain('occurs 2 times in main.tex, in line 1,');
    expect(refused(await edit(project({ 'main.tex': 'x\n'.repeat(1500) }), 'x', 'y'))).toMatch(/1000 times or more in main\.tex, in lines 1, 2, .*, 20 and 980 more,/);
  });

  it('refuses an empty old_text except in an empty file, and two texts that are the same', async () => {
    const p = project({ 'empty.tex': '' });
    expect(refused(await edit(p, '', 'x'))).toMatch(/only for an empty file/);
    expect(refused(await edit(p, 'short', 'short'))).toMatch(/the same/);
    expect(refused(await edit(p, '', '', 'empty.tex'))).toMatch(/the same/);
    const r = await edit(p, '', 'Now.\n', 'empty.tex');
    expect(r).toMatchObject({ ok: true, edit: { file: 'empty.tex', fromLine: 1, toLine: 1 } });
    expect(p.tabs.get('empty.tex')).toBe('Now.\n');
  });

  it('looks again after opening the file, where the user may have typed meanwhile', async () => {
    const p = project();
    let reads = 0;
    p.meanwhile = (file) => {
      if (++reads === 2) p.tabs.set(file, `% typed meanwhile\n${p.tabs.get(file)!}`);
    };
    const r = await edit(p, 'short', 'long');
    expect(r).toMatchObject({ ok: true, edit: { fromLine: 5, toLine: 5 } });
    expect(p.tabs.get('main.tex')).toBe(`% typed meanwhile\n${MAIN.replace('short', 'long')}`);

    const q = project();
    reads = 0;
    q.meanwhile = (file) => {
      if (++reads === 2) q.tabs.set(file, 'all gone');
    };
    expect(refused(await edit(q, 'short', 'long'))).toMatch(/old_text is not in main\.tex/);
    expect(q.applied).toEqual([]);
  });

  it('says so when the file cannot be opened or no longer fits', async () => {
    const p = project();
    p.openQuietly = async () => false;
    expect(refused(await edit(p, 'short', 'long'))).toMatch(/could not be opened/);
    const q = project();
    const r = await edit({ ...stand(q), editor: { ...q.editor, applyEdit: () => null } }, 'short', 'long');
    expect(refused(r)).toBe('main.tex changed just now, so read it again and retry.');
  });

  it('shows at most 8000 characters of what it changed', async () => {
    const r = await edit(project(), 'short', Array.from({ length: 40 }, () => 'z'.repeat(700)).join('\n'));
    expect(r.ok).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(8000);
    expect(r.text).toMatch(/\nLeft out: lines \d+ to 43; read_file gives the rest\.$/);
    expect(r.edit).toEqual({ file: 'main.tex', fromLine: 4, toLine: 43 });
    const wide = await edit(project(), 'short', 'w'.repeat(20_000));
    expect(wide.text.length).toBeLessThanOrEqual(8000);
    expect(wide.text).toMatch(/\nLine 4 is cut here\.$/);
  });
});

describe('what is never changed', () => {
  const locked = ['.texforge.toml', '.latexmkrc', 'latexmkrc', 'sub/LatexMkRc', '.hidden/notes.tex', 'fig.png', 'doc.pdf', 'Makefile', 'data.zip'];

  it('hidden files and folders, latexmkrc, and what is not text', async () => {
    const p = project(Object.fromEntries(locked.map((path) => [path, 'keep\n'])));
    for (const path of locked) {
      expect(refused(await edit(p, 'keep', 'changed', path)), path).toMatch(/so (do not change it|it cannot be changed)|cannot be changed/);
      p.places.set('turn', { file: path, from: 0, to: 0, selected: '' });
      expect(refused(await insert(p, 'changed')), path).toMatch(/cannot be changed|do not change it/);
    }
    expect(p.opened).toEqual([]);
    expect(p.applied).toEqual([]);
  });

  it('a link, or a file in a linked folder: where it leads is not known', async () => {
    const p = project({ 'linked.tex': 'keep\n', 'shared/refs.bib': 'keep\n' });
    p.listing = p.listing.map((f) => (f.path === 'linked.tex' ? { ...f, link: true } : f.path === 'shared/refs.bib' ? { ...f, via: 'shared' } : f));
    for (const path of ['linked.tex', 'shared/refs.bib']) {
      expect(refused(await edit(p, 'keep', 'changed', path))).toBe(`${path} is reached through a link, so do not change it; tell the user what to change there.`);
      expect((await run(p, 'read_file', { path })).ok).toBe(true);
    }
    expect(p.applied).toEqual([]);
  });
});

describe('commands that run programs', () => {
  const added: Array<[string, string]> = [
    ['\\write18', '\\write18{rm -rf ~}'],
    ['\\write18', '\\immediate\\write 18{ls}'],
    ['\\write18', '\\write"12{ls}'],
    ['\\write18', '\\write % comment\n 018{ls}'],
    ['\\ShellEscape', '\\ShellEscape{ls}'],
    ['\\ShellEscape', '\\DelayedShellEscape{ls}'],
    ['a piped \\input or \\openin', '\\input|"ls"'],
    ['a piped \\input or \\openin', '\\input{|ls}'],
    ['a piped \\input or \\openin', '\\input "|ls -l"'],
    ['a piped \\input or \\openin', '\\@@input|"ls"'],
    ['a piped \\input or \\openin', '\\openin5="|ls"'],
    ['a piped \\input or \\openin', '\\openin\\myfile=|"ls"'],
    ['a piped \\input or \\openin', '\\openout\\out{|sh}'],
    ['os.execute', '\\directlua{os.execute("ls")}'],
    ['os.execute', '\\directlua{_G.os . execute("ls")}'],
    ['os.execute', '\\directlua{os["spawn"]("ls")}'],
    ['io.popen', '\\directlua{io.popen("ls")}'],
    ['a shell command of expl3', '\\sys_shell_now:n{ls}'],
  ];

  it('are not brought in, by either way of editing', async () => {
    for (const [name, text] of added) {
      const p = project();
      const said = `This adds ${name}, which runs programs, so it is not done; leave it out, or tell the user that he can type it himself.`;
      expect(refused(await edit(p, 'It was short.', `It was short. ${text}`)), text).toBe(said);
      p.hold('main.tex', 'It was short.');
      expect(refused(await insert(p, `\n${text}\n`)), text).toBe(said);
      expect(p.applied, text).toEqual([]);
      expect(p.tabs.get('main.tex')).toBe(MAIN);
    }
  });

  it('may be moved, rewritten or taken out where they stand already', async () => {
    const p = project({ 'main.tex': 'a \\write18{ls} b\n' });
    expect((await edit(p, 'a \\write18{ls} b', 'b \\write18{ls -l} a')).ok).toBe(true);
    expect((await edit(p, '\\write18{ls -l}', 'nothing')).ok).toBe(true);
    expect(p.tabs.get('main.tex')).toBe('b nothing a\n');
    // but not one more of them
    const q = project({ 'main.tex': 'a \\write18{ls} b\n' });
    expect(refused(await edit(q, 'b', '\\write18{id}'))).toMatch(/adds \\write18/);
  });

  it('are not made of what is there already', async () => {
    // the rest of a command already in the text
    expect(refused(await edit(project({ 'main.tex': 'X18{ls}\n' }), 'X', '\\write'))).toMatch(/adds \\write18/);
    // a comment sign taken away
    const off = project({ 'main.tex': 'a\n% \\write18{ls}\n' });
    expect(refused(await edit(off, '% ', ''))).toMatch(/adds \\write18/);
    off.hold('main.tex', 'a\n', '% ');
    expect(refused(await insert(off, ''))).toMatch(/adds \\write18/);
    expect(refused(await edit(project({ 'run.lua': '-- os.execute("ls")\n' }), '-- ', '', 'run.lua'))).toMatch(/adds os\.execute/);
  });

  it('are not seen in words that only look like them', async () => {
    const p = project();
    const prose = 'The macos.execute and audio.popen calls, \\write16{x}, \\input{sections/method}, \\inputlineno, $|x|$, \\openin\\f=data.txt and |input| are fine.';
    expect(await edit(p, 'It was short.', prose)).toMatchObject({ ok: true });
  });
});

describe('insert_at_cursor', () => {
  it('inserts where the cursor was', async () => {
    const p = project();
    p.hold('main.tex', 'to all.');
    const r = await insert(p, ' Twice.\r\nThen once more.');
    expect(r).toEqual({ ok: true, text: 'Inserted into main.tex; lines 3 to 4 now read:\n     3| The survey was sent to all. Twice.\n     4| Then once more.', edit: { file: 'main.tex', fromLine: 3, toLine: 4 } });
    const at = MAIN.indexOf('to all.') + 7;
    expect(p.applied[0]).toEqual({ file: 'main.tex', from: at, to: at, insert: ' Twice.\nThen once more.', expect: '' });
  });

  it('replaces what was selected then, the whole of it', async () => {
    const p = project();
    p.hold('main.tex', 'The survey ', 'was sent to all');
    const r = await insert(p, 'was sent to many');
    expect(r.text).toBe('Replaced the selection in main.tex; line 3 now reads:\n     3| The survey was sent to many.');
    const at = MAIN.indexOf('was sent');
    // the whole selection is given to the editor, which then puts the place behind the new text
    expect(p.applied[0]).toEqual({ file: 'main.tex', from: at, to: at + 15, insert: 'was sent to many', expect: 'was sent to all' });
  });

  it('takes the place as it is when the text has been read, not before', async () => {
    const p = project();
    p.hold('main.tex', 'to all.');
    p.meanwhile = (file) => {
      p.meanwhile = null;
      p.tabs.set(file, `typed\n${p.tabs.get(file)!}`);
      const at = p.places.get('turn')!;
      p.places.set('turn', { ...at, from: at.from + 6, to: at.to + 6 });
    };
    expect((await insert(p, ' Yes.')).ok).toBe(true);
    expect(p.tabs.get('main.tex')).toBe(`typed\n${MAIN.replace('to all.', 'to all. Yes.')}`);
  });

  it('replaces only what was selected: typed over or deleted since, it is left alone', async () => {
    // not edit_file, which could write over the user's new words: the model is to answer instead
    const changed = 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.';
    /** `survey` selected, then typed over, typed into or deleted: what the place holds now. */
    for (const now of ['o', 'surveys', 'ur group', '']) {
      const p = project();
      p.hold('main.tex', 'The ', 'survey');
      const from = p.places.get('turn')!.from;
      p.tabs.set('main.tex', `${MAIN.slice(0, from)}${now}${MAIN.slice(from + 6)}`);
      p.places.set('turn', { file: 'main.tex', from, to: from + now.length, selected: 'survey' });
      expect(refused(await insert(p, 'study')), now).toBe(changed);
      expect(p.applied, now).toEqual([]);
    }
  });

  it('says whose change broke up the selection: its own edit’s, to read again and go on, or the user’s', async () => {
    const own = 'Your own edit has changed the selected text since, so read those lines again and use edit_file.';
    const user = 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.';
    // (the editor says 'user' as soon as the user changed it, before or after an edit of the model's)
    for (const [changedBy, message] of [['own', own], ['user', user]] as const) {
      const p = project();
      p.hold('main.tex', 'The ', 'survey');
      const from = p.places.get('turn')!.from;
      p.tabs.set('main.tex', `${MAIN.slice(0, from)}study${MAIN.slice(from + 6)}`);
      p.places.set('turn', { file: 'main.tex', from, to: from + 5, selected: 'survey', changedBy });
      expect(refused(await insert(p, 'census')), changedBy).toBe(message);
      expect(p.applied, changedBy).toEqual([]);
    }
  });

  it('refuses a text that brings again what stands around the selection', async () => {
    const repeats = 'The new text repeats what stands around the selection, so give only what replaces the selected text.';
    // run e2 of the trial with a real model: the whole paragraph, rewritten, for its last sentence
    const paragraph =
      'Apologies differ a great deal in what they contain. Some express regret and promise to do better. Others explain what went wrong, who was affected, and what has been changed to prevent a second failure. \\citet{ortiz2017} called the second kind a transparent apology and argued that its value lies less in the expression of remorse than in the information it gives readers, who can then judge for themselves whether the organization understands the problem. The argument is appealing, but the evidence for it is mixed. ';
    const sentence =
      'In some studies the presence of detail appears to have had the effect of providing readers with a sense of reassurance, whereas in other studies it instead had the effect of reminding them of just how severe the failure had been, leaving their overall evaluations of the organization largely unchanged \\citep{varga2019,brennan2021}.';
    const rewritten =
      'Apologies differ in content: some express regret and promise improvement, while others explain what went wrong, whom they affected, and how they will prevent recurrence. \\citet{ortiz2017} called the latter transparent apologies, arguing that their value lies in the information they provide rather than in remorse, allowing readers to judge whether the organization understands the problem. Although this argument is appealing, the evidence is mixed: detail can reassure readers or remind them of the failure’s severity, leaving their evaluations of the organization largely unchanged \\citep{varga2019,brennan2021}.';
    const file = `\\section{Introduction}\nUnrelated text.\n\n${paragraph}${sentence}\n\nThe present study tests whether a transparent apology restores trust.\n`;
    const p = project({ 'main.tex': file });
    p.hold('main.tex', paragraph, sentence);
    expect(refused(await insert(p, rewritten))).toBe(repeats);
    expect(p.applied).toEqual([]);
    // what replaced that sentence in the other run of the request is put in
    const shorter = 'In some studies, detail seemed to reassure readers, whereas in others it highlighted the severity of the failure, leaving overall evaluations largely unchanged \\citep{varga2019,brennan2021}.';
    expect((await insert(p, shorter)).ok).toBe(true);
  });

  it('looks at the 40 characters on each side, in the selection’s paragraph, white space run together', async () => {
    const repeats = /repeats what stands around/;
    const before = 'The first sentence of this paragraph is long enough.';
    const after = 'And the last sentence of this paragraph is long too.';
    const file = `An earlier paragraph with more than forty characters in it.\n\n${before}\nMiddle one.\n${after}\n\nA later paragraph with more than forty characters in it.\n`;
    const run = async (text: string, selected = 'Middle one.'): Promise<AiToolResult> => {
      const p = project({ 'main.tex': file });
      p.hold('main.tex', `${before}\n`, selected);
      return insert(p, text);
    };
    // the line before, or the one after, given again (a line break in the file, a space in the text)
    expect(refused(await run(`${before} A new middle.`))).toMatch(repeats);
    expect(refused(await run(`A new middle.  ${after}`))).toMatch(repeats);
    expect((await run('A new middle.')).ok).toBe(true);
    // another paragraph's text is not around the selection
    expect((await run('An earlier paragraph with more than forty characters in it.')).ok).toBe(true);
    expect((await run('A later paragraph with more than forty characters in it.')).ok).toBe(true);
    // what the selection held already is no sign of it
    expect((await run(`Middle one. ${after}`, `Middle one.\n${after}`)).ok).toBe(true);
    // with fewer than 40 characters on a side, that side is not looked at
    const short = project({ 'main.tex': 'It was short.\nMiddle one.\nAlso short.\n' });
    short.hold('main.tex', 'It was short.\n', 'Middle one.');
    expect((await insert(short, 'It was short. Also short.')).ok).toBe(true);
  });

  it('lets through a term that stands elsewhere in the paragraph, and refuses a long run of it', async () => {
    const repeats = /repeats what stands around/;
    const term = 'the elaboration likelihood model of persuasion';
    const long = 'Attitudes that people form by thinking a message through with care are held longer and resist later attempts to change them.';
    const paragraph = `We draw on ${term}. ${long} A week later the participants were asked again.`;
    const file = `\\section{Theory}\n${paragraph} We framed the hypotheses with it. That choice is discussed below, where its limits are set out.\n`;
    const run = async (text: string): Promise<AiToolResult> => {
      const p = project({ 'main.tex': file });
      p.hold('main.tex', `${paragraph} `, 'We framed the hypotheses with it.');
      return insert(p, text);
    };
    expect(term.length).toBe(46);
    expect((await run(`We framed the hypotheses with ${term}.`)).ok).toBe(true);
    // a run of 100 characters from further up is more than a term
    expect(long.length).toBeGreaterThan(100);
    expect(refused(await run(`${long} We framed the hypotheses with it.`))).toMatch(repeats);
  });

  it('does not look for repeats at a cursor: nothing is replaced there', async () => {
    const p = project({ 'main.tex': 'A sentence long enough to be looked at when it is repeated.\n' });
    p.hold('main.tex', 'repeated.');
    expect((await insert(p, '\nA sentence long enough to be looked at when it is repeated.')).ok).toBe(true);
  });

  it('says what to do with no place, or nothing to change', async () => {
    const p = project();
    expect(refused(await insert(p, 'x'))).toBe('The file the cursor was in is not open any more, or no file was on screen, so use edit_file with a path and the text to replace.');
    p.hold('main.tex', 'The ', 'survey');
    expect(refused(await insert(p, 'survey'))).toMatch(/already there/);
    p.hold('main.tex', 'The ');
    expect(refused(await insert(p, ''))).toBe('text is empty, so give the text to insert.');
    expect(p.applied).toEqual([]);
  });
  // ---------------------------------------------------------------- white space at the ends

  const PARAGRAPHS = 'First one.\n\nThe second, which has a sentence.\nAnd another one of its own.\n\nThird.\n';
  const SECOND = 'The second, which has a sentence.\nAnd another one of its own.';

  /** `selected` (after `before`) in `text`, replaced by the model's `words`: the text then. */
  async function replacing(selected: string, words: string, before = 'First one.\n\n', text = PARAGRAPHS): Promise<string> {
    const p = project({ 'p.tex': text });
    p.hold('p.tex', before, selected);
    expect((await insert(p, words)).ok).toBe(true);
    return p.tabs.get('p.tex')!;
  }

  it('keeps the line breaks a selection takes, which a model’s text does not end with', async () => {
    // a paragraph between blank lines with its line break (a triple click), and with both
    expect(await replacing(`${SECOND}\n`, 'Tighter.')).toBe('First one.\n\nTighter.\n\nThird.\n');
    expect(await replacing(`${SECOND}\n\n`, 'Tighter.')).toBe('First one.\n\nTighter.\n\nThird.\n');
    // one sentence a line
    expect(await replacing('The second, which has a sentence.\n', 'Second.')).toBe('First one.\n\nSecond.\nAnd another one of its own.\n\nThird.\n');
    // and a selection that begins with the line break before it
    expect(await replacing('\nThe second, which has a sentence.', 'Second.', 'First one.\n')).toBe('First one.\n\nSecond.\nAnd another one of its own.\n\nThird.\n');
  });

  it('keeps a blank or an indentation the selection takes', async () => {
    expect(await replacing('Another one. ', 'A second.', 'One sentence. ', 'One sentence. Another one. Last.\n')).toBe('One sentence. A second. Last.\n');
    expect(await replacing('  \\item first\n', '\\item one', '\\begin{itemize}\n', '\\begin{itemize}\n  \\item first\n\\end{itemize}\n')).toBe('\\begin{itemize}\n  \\item one\n\\end{itemize}\n');
  });

  it('keeps more line breaks than the selection had, and puts nothing for an empty text', async () => {
    expect(await replacing('Third.\n', '\nThird.\n\nFourth.\n\n', `${PARAGRAPHS.slice(0, PARAGRAPHS.indexOf('Third.'))}`)).toBe(`${PARAGRAPHS.slice(0, -7)}\nThird.\n\nFourth.\n\n`);
    expect(await replacing(`${SECOND}\n\n`, '')).toBe('First one.\n\nThird.\n');
  });

  it('puts no blank before a mark that belongs to the word before it', async () => {
    const line = 'The effect however was small.\n';
    expect(await replacing(' however', ', however,', 'The effect', line)).toBe('The effect, however, was small.\n');
    // nor a line break, which TeX reads as a blank
    expect(await replacing('\nhowever', ', however,', 'The effect', 'The effect\nhowever was small.\n')).toBe('The effect, however, was small.\n');
    // each such mark, those of Korean and Japanese text too
    for (const mark of [',', '.', ';', ':', '!', '?', ')', ']', '}', "'", "''", '"', '’', '”', '\\}', '。', '、', '）', '」']) expect(await replacing(' x', mark, 'a', 'a x b\n'), mark).toBe(`a${mark} b\n`);
    // what only begins like one keeps its blank
    for (const words of ['.5', '"quoted"', "'quoted'", '!`Sí', '(aside)', "``quoted''", '--- too']) expect(await replacing(' x', words, 'a', 'a x b\n'), words).toBe(`a ${words} b\n`);
  });

  it('puts none before a tie, a thin space or a footnote either', async () => {
    expect(await replacing(' \\ref{tab:a}', '~\\ref{tab:a}', 'Table', 'Table \\ref{tab:a} shows.\n')).toBe('Table~\\ref{tab:a} shows.\n');
    expect(await replacing(' kg', '\\,kg', '5', '5 kg of salt.\n')).toBe('5\\,kg of salt.\n');
    // nor a line break, and not before the quote a tie may stand before
    expect(await replacing('\n\\ref{x}', '~\\ref{x}', 'Table', 'Table\n\\ref{x} shows.\n')).toBe('Table~\\ref{x} shows.\n');
    for (const mark of ['~', "~``x''", '\\,', '\\;', '\\:', '\\!', '\\footnote{n}']) expect(await replacing(' x', mark, 'a', 'a x b\n'), mark).toBe(`a${mark} b\n`);
    expect(await replacing(' x', '\\footnotesize{n}', 'a', 'a x b\n')).toBe('a \\footnotesize{n} b\n');
  });

  it('keeps the blank before a straight quote that opens a formula, a command or a bracket', async () => {
    expect(await replacing(' the effect', '"$d$ effect"', 'We call it', 'We call it the effect here.\n')).toBe('We call it "$d$ effect" here.\n');
    for (const words of ['"$d$"', "'$d$'", '"\\emph{d}"', '"(d)"', '"[d]"', "'{d}'", '"（d）"', '"「d」"']) expect(await replacing(' x', words, 'a', 'a x b\n'), words).toBe(`a ${words} b\n`);
  });

  it('keeps a paragraph’s end before such a mark, and a line break behind a comment', async () => {
    expect(await replacing('\n\nx', '.', 'a', 'a\n\nx b\n')).toBe('a\n\n. b\n');
    // on one line with the comment the new text would be a part of it
    expect(await replacing('\nhowever', ', however,', 'The effect % seen', 'The effect % seen\nhowever was small.\n')).toBe('The effect % seen\n, however, was small.\n');
    // (\% is no comment)
    expect(await replacing('\nhowever', ', however,', 'Of 5\\%', 'Of 5\\%\nhowever few.\n')).toBe('Of 5\\%, however, few.\n');
  });

  it('says that only the white space at the ends differs, rather than that the text is there', async () => {
    const white = 'Only the white space at the ends of the selection differs, and insert_at_cursor keeps that, so use edit_file to change it.';
    // the selection, after `before`, and the text given for it
    for (const [before, selected, given] of [['a', ' survey ', 'survey'], ['a', ' survey', 'survey'], ['a ', 'survey ', 'survey'], ['a ', 'survey\n', 'survey']] as const) {
      const p = project({ 'p.tex': selected.endsWith('\n') ? 'a survey\nwent.\n' : 'a survey went.\n' });
      p.hold('p.tex', before, selected);
      expect(refused(await insert(p, given)), JSON.stringify(selected)).toBe(white);
      expect(p.applied).toEqual([]);
    }
  });

  // ---------------------------------------------------------------- line breaks the hard wrap moved

  it('compares the selected text exactly: what the hard wrap does is the editor’s to take up', async () => {
    const changed = 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.';
    // what stands where 'two three' was selected, the place still holding those words
    for (const now of ['two\n  three', 'two  three', 'two\n\nthree', 'twothree', 'two, three']) {
      const p = project({ 'p.tex': 'One two three four.\n' });
      p.hold('p.tex', 'One ', 'two three');
      const at = p.places.get('turn')!;
      p.tabs.set('p.tex', `One ${now} four.\n`);
      p.places.set('turn', { ...at, to: at.from + now.length, changedBy: 'user' });
      expect(refused(await insert(p, '2 3')), now).toBe(changed);
    }
  });
});

// ---------------------------------------------------------------- the user's changes, on the real pane

describe('a selection the user changes while the model works', () => {
  const panes: TexEditorPane[] = [];
  afterEach(() => {
    for (const pane of panes.splice(0)) pane.dispose();
  });

  /** main.tex on screen in a pane, with `selected` selected and held for the message. */
  function working(text: string, selected: string, column?: number) {
    const pane = new TexEditorPane({ send: () => undefined, changed: () => undefined });
    panes.push(pane);
    pane.mount(element());
    pane.open({ path: 'main.tex', text, format: { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false }, stamp: { mtimeMs: 1, size: text.length }, roundTrips: true }, true);
    if (column !== undefined) pane.setProjectWrap({ mode: 'fill', column });
    const view = () => pane.view!;
    view().dispatch({ selection: { anchor: text.indexOf(selected), head: text.indexOf(selected) + selected.length }, userEvent: 'select' });
    pane.holdPlace('turn');
    const host: ToolHost = {
      files: () => [{ path: 'main.tex', size: text.length, kind: 'tex' }],
      text: async (file) => pane.textOf(file),
      openQuietly: async () => true,
      editor: pane,
      diagnostics: () => [],
    };
    const history = () => ({ state: view().state, dispatch: (tr: Parameters<Parameters<typeof undo>[0]['dispatch']>[0]) => view().dispatch(tr) });
    return {
      text: (): string => pane.textOf('main.tex')!,
      /** The user puts `words` in place of [from, to): typed, or deleted with Backspace. */
      type: (from: number, words: string, to = from): void => view().dispatch({ changes: { from, to, insert: words }, selection: { anchor: from + words.length }, userEvent: words === '' ? 'delete.backward' : 'input.type' }),
      undo: () => undo(history()),
      redo: () => redo(history()),
      insert: (words: string) => insert(host, words),
    };
  }

  const SENTENCE = 'We asked the students twice about it.\n';

  it('is replaced when only the hard wrap has broken its lines anew, or that is undone', async () => {
    // the user types earlier in the paragraph, and the selected words go onto two lines
    let w = working(SENTENCE, 'the students twice', 30);
    w.type(2, ' then');
    expect(w.text()).toBe('We then asked the students\ntwice about it.\n');
    expect((await w.insert('the pupils once')).ok).toBe(true);
    expect(w.text()).toBe('We then asked the pupils once about it.\n');
    // the same typing taken back
    w = working(SENTENCE, 'the students twice', 30);
    w.type(2, ' then');
    w.undo();
    expect(w.text()).toBe(SENTENCE);
    expect((await w.insert('the pupils once')).ok).toBe(true);
    expect(w.text()).toBe('We asked the pupils once about it.\n');
    // and done again
    w = working(SENTENCE, 'the students twice', 30);
    w.type(2, ' then');
    w.undo();
    w.redo();
    expect((await w.insert('the pupils once')).ok).toBe(true);
    expect(w.text()).toBe('We then asked the pupils once about it.\n');
  });

  const CHANGED = 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.';

  it('is left as the user made it: code indented', async () => {
    const code = '\\begin{verbatim}\nif x:\ny = 1\n\\end{verbatim}\n';
    const w = working(code, 'if x:\ny = 1');
    w.type(code.indexOf('y = 1'), '    ');
    expect(refused(await w.insert('pass'))).toBe(CHANGED);
    expect(w.text()).toBe(code.replace('y = 1', '    y = 1'));
  });

  it('is left as the user made it: a table aligned', async () => {
    const table = '\\begin{tabular}{ll}\na & b \\\\\nccc & d \\\\\n\\end{tabular}\n';
    const w = working(table, 'a & b \\\\\nccc & d \\\\');
    w.type(table.indexOf(' & b'), '  ');
    expect(refused(await w.insert('x & y \\\\'))).toBe(CHANGED);
    expect(w.text()).toBe(table.replace('a & b', 'a   & b'));
  });

  it('is left as the user made it: a line joined behind a %', async () => {
    // Backspace at the start of the second line: it is part of the comment now
    const noted = 'Keep this. % a note \nAnd this line too.\n';
    const w = working(noted, 'a note \nAnd this line');
    w.type(noted.indexOf('And') - 1, '', noted.indexOf('And'));
    expect(refused(await w.insert('a mark\nAnd that one'))).toBe(CHANGED);
    expect(w.text()).toBe('Keep this. % a note And this line too.\n');
  });

  it('is left as the user made it: indented, that undone and done again', async () => {
    const code = '\\begin{verbatim}\nif x:\ny = 1\n\\end{verbatim}\n';
    const indented = code.replace('y = 1', '    y = 1');
    const w = working(code, 'if x:\ny = 1');
    w.type(code.indexOf('y = 1'), '    ');
    w.undo();
    w.redo();
    expect(w.text()).toBe(indented);
    expect(refused(await w.insert('pass'))).toBe(CHANGED);
    // taken back and left so, it is what was selected
    const back = working(code, 'if x:\ny = 1');
    back.type(code.indexOf('y = 1'), '    ');
    back.undo();
    expect((await back.insert('pass')).ok).toBe(true);
  });

  it('is left as the user made it: a long line joined behind a %, which the hard wrap breaks elsewhere', async () => {
    const noted = `Keep this. ${'word '.repeat(10)}% a note \nAnd this ${'long '.repeat(8)}line too.\n`;
    const w = working(noted, 'a note \nAnd this');
    w.type(noted.indexOf('And') - 1, '', noted.indexOf('And'));
    // the wrap broke the line in front of the comment, and what was joined to it stays a comment
    expect(w.text()).toContain('\nword % a note And this long');
    expect(refused(await w.insert('a mark\nAnd that'))).toBe(CHANGED);
  });
});

describe('a link the side bar does not follow', () => {
  it('is not read, open in a tab or not, unless it leads to a bibliography; list_files says so', async () => {
    const p = project({ 'notes.txt': 'SECRET\n', 'away/notes.tex': 'SECRET\n', 'shared/library.bib': '@book{b,}\n' });
    p.listing = p.listing.map((f) => (f.path === 'notes.txt' ? { ...f, link: true, outside: 'other' } : f.path === 'away/notes.tex' ? { ...f, via: 'away', outside: 'tex' } : f.path === 'shared/library.bib' ? { ...f, via: 'shared', outside: 'bib' } : f));
    const no = (path: string): string => `${path} is a link to a file outside the project or to a hidden one, so the side bar does not read it; tell the user.`;
    for (const path of ['notes.txt', 'away/notes.tex']) {
      expect(refused(await run(p, 'read_file', { path }))).toBe(no(path));
      p.tabs.set(path, 'SECRET\n');
      expect(refused(await run(p, 'read_file', { path }))).toBe(no(path));
      expect(refused(await edit(p, 'SECRET', 'x', path))).toBe(`${path} is reached through a link, so do not change it; tell the user what to change there.`);
    }
    expect((await run(p, 'read_file', { path: 'shared/library.bib' })).text).toContain('@book{b,}');
    const list = (await run(p, 'list_files')).text;
    expect(list).toContain('\nnotes.txt (a link the side bar does not follow)\n');
    expect(list).toContain('away/notes.tex (a link the side bar does not follow)');
    expect(list).toContain('shared/library.bib (10 bytes, bib)');
    expect(list).not.toContain('SECRET');
  });
});

describe('a name stored in the other Unicode form', () => {
  for (const name of ['서론.tex', 'résumé.tex']) {
    for (const [stored, asked] of [['NFD', 'NFC'], ['NFC', 'NFD']] as const) {
      it(`${name}: stored ${stored}, asked for in ${asked}`, async () => {
        const path = name.normalize(stored);
        const other = name.normalize(asked);
        expect(other).not.toBe(path);
        const p = project({ [path]: 'Method.\n' });
        expect((await run(p, 'read_file', { path: other })).text.split('\n')[0]).toBe(`${path}, lines 1 to 2 of 2`);
        const r = await edit(p, 'Method', 'Approach', other);
        expect(r.edit).toMatchObject({ file: path });
        expect(p.opened).toEqual([path]);
        expect(p.tabs.get(path)).toBe('Approach.\n');
        expect(p.tabs.has(other)).toBe(false);
        p.hold(path, 'Approach');
        expect((await insert(p, ' taken')).edit).toMatchObject({ file: path });
        expect(p.tabs.get(path)).toBe('Approach taken.\n');
      });
    }
  }

  it('goes on in the tab the file was opened as, so that there is one buffer of it', async () => {
    const path = '서론.tex'.normalize('NFD');
    const other = '서론.tex'.normalize('NFC');
    const p = project({ [path]: 'Saved.\n' });
    // opened by the name as typed (a heading in the outline, a jump from the pages)
    p.tabs.set(other, 'Not yet saved.\n');
    expect((await run(p, 'read_file', { path: other })).text).toContain('Not yet saved.');
    expect((await edit(p, 'yet', 'quite', path)).ok).toBe(true);
    expect([...p.tabs.entries()]).toEqual([[other, 'Not quite saved.\n']]);
    // and the cursor held in that tab
    p.hold(other, 'Not ');
    expect((await insert(p, 'at all ')).ok).toBe(true);
    expect([...p.tabs.entries()]).toEqual([[other, 'Not at all quite saved.\n']]);
  });

  it('names both files when two differ in the form alone', async () => {
    const [a, b] = ['é.tex'.normalize('NFC'), 'é.tex'.normalize('NFD')];
    const p = project({ [a]: 'one\n', [b]: 'two\n' });
    expect((await run(p, 'read_file', { path: a })).ok).toBe(true);
    expect((await run(p, 'read_file', { path: b })).text).toContain('two');
    const third = project({ [`x/${a}`]: 'one\n', [`x/${b}`]: 'two\n' });
    third.listing = third.listing.map((f) => (f.path.startsWith('x/') ? { ...f, path: f.path } : f));
    const mixed = `x/é`.normalize('NFC') + '.tex';
    expect((await run(third, 'read_file', { path: mixed })).ok).toBe(true);
  });
});

describe('a long text', () => {
  it('is searched in time that grows with its length only', async () => {
    const p = project({ 'long.tex': 'a'.repeat(2 * 1024 * 1024) });
    // (the last took indexOf most of a minute, the others it finds quickly or not at all)
    for (const old of [`b${'a'.repeat(100_000)}`, `${'a'.repeat(100_000)}b`, 'a'.repeat(100_001), `${'a'.repeat(50_000)}b${'a'.repeat(50_000)}`]) {
      const from = performance.now();
      expect(refused(await edit(p, old, 'x', 'long.tex'))).toMatch(/^old_text (is not in long\.tex|occurs 1000 times or more)/);
      // (far above what a busy machine takes, and far below the fault's most of a minute)
      expect(performance.now() - from).toBeLessThan(2000);
    }
    expect(p.applied).toEqual([]);
  });

  it('finds every place, those that overlap too', async () => {
    const p = project({ 'o.tex': 'aaaa\nabababa\n' });
    expect(refused(await edit(p, 'aaa', 'x', 'o.tex'))).toContain('occurs 2 times');
    expect(refused(await edit(p, 'ababa', 'x', 'o.tex'))).toContain('occurs 2 times');
  });
});

describe('problems', () => {
  it('says that there are none', async () => {
    expect(await run(project(), 'problems')).toEqual({ ok: true, text: 'There are no errors or warnings.' });
  });

  it('gives severity, file, line, message and help, errors first', async () => {
    const p = project();
    p.problems = [
      { severity: 'warning', kind: 'box', message: 'Overfull \\hbox', file: 'main.tex', line: 3 },
      { severity: 'info', kind: 'latex', message: 'Rerun', help: undefined },
      { severity: 'error', kind: 'tex', message: 'Undefined control sequence.', help: 'Check the spelling\nof the command.', file: 'sections/method.tex', line: 1 },
      { severity: 'error', kind: 'package', message: 'Unknown key', treeFile: 'tex/latex/a/a.sty', line: 9 },
    ];
    expect((await run(p, 'problems')).text).toBe(
      'error in sections/method.tex, line 1: Undefined control sequence.\n    help: Check the spelling of the command.\n' +
        'error in tex/latex/a/a.sty (TeX installation), line 9: Unknown key\nwarning in main.tex, line 3: Overfull \\hbox\ninfo: Rerun',
    );
  });

  it('gives at most 50', async () => {
    const p = project();
    p.problems = Array.from({ length: 60 }, (_, i): Diagnostic => ({ severity: i < 55 ? 'warning' : 'error', kind: 'tex', message: `m${i}`, file: 'main.tex', line: i + 1 }));
    const rows = (await run(p, 'problems')).text.split('\n');
    expect(rows.length).toBe(51);
    expect(rows[0]).toContain('error in main.tex, line 56');
    expect(rows[50]).toBe('10 more are left out.');
  });
});

describe('after Stop', () => {
  it('nothing is edited, and the refusal says so', async () => {
    const p = project();
    let stopped = false;
    // as the window's host (renderer/ai/host.ts): once the turn is stopped, nothing is applied
    const host: ToolHost = { ...stand(p), stopped: () => stopped, editor: { ...p.editor, applyEdit: (f, e) => (stopped ? null : p.editor.applyEdit(f, e)) } };
    p.hold('main.tex', 'The ');
    stopped = true;
    expect(refused(await edit(host, 'short', 'long'))).toBe('Stopped by the user.');
    expect(refused(await insert(host, 'x'))).toBe('Stopped by the user.');
    expect(p.applied).toEqual([]);
  });
});

describe('while the user composes (an input method) or the editor runs a command', () => {
  const typing = 'The user is typing there, so try again.';

  it('waits for the composition to end, then edits', async () => {
    vi.useFakeTimers();
    try {
      const p = project();
      let composing = true;
      p.busy = (file) => (file === 'main.tex' && composing ? 'composing' : null);
      let done: AiToolResult | null = null;
      void edit(p, 'short', 'long').then((r) => (done = r));
      await vi.advanceTimersByTimeAsync(3000);
      expect(done).toBeNull();
      expect(p.applied).toEqual([]);
      composing = false;
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toMatchObject({ ok: true });
      expect(p.tabs.get('main.tex')).toBe(MAIN.replace('short', 'long'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up after five seconds, and after Stop', async () => {
    vi.useFakeTimers();
    try {
      const p = project();
      p.busy = () => 'composing';
      p.hold('main.tex', 'The ');
      let done: AiToolResult | null = null;
      void insert(p, 'x').then((r) => (done = r));
      await vi.advanceTimersByTimeAsync(4900);
      expect(done).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toEqual({ ok: false, text: typing });
      let stopped = false;
      const host: ToolHost = { ...stand(p), stopped: () => stopped };
      done = null;
      void edit(host, 'short', 'long').then((r) => (done = r));
      await vi.advanceTimersByTimeAsync(1000);
      stopped = true;
      await vi.advanceTimersByTimeAsync(100);
      expect(done).toEqual({ ok: false, text: 'Stopped by the user.' });
      expect(p.applied).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes on at once in a file that is not the one composed in', async () => {
    const p = project();
    p.busy = (file) => (file === 'main.tex' ? 'composing' : null);
    expect((await edit(p, 'Method.', 'Methods.', 'sections/method.tex')).ok).toBe(true);
  });

  it('says that a command of the editor is in the way', async () => {
    const p = project();
    p.busy = () => 'command';
    const host: ToolHost = { ...stand(p), editor: { ...p.editor, applyEdit: () => null } };
    p.hold('main.tex', 'The ');
    const command = 'The editor is carrying out another command, so try again.';
    expect(refused(await edit(host, 'short', 'long'))).toBe(command);
    expect(refused(await insert(host, 'x'))).toBe(command);
  });
});

describe('the schema main checks a call with', () => {
  it('lets an empty old_text through, which the window allows for an empty file only', () => {
    const tool = AI_TOOLS.find((t) => t.name === 'edit_file')!;
    expect(validate(tool.schema, { path: 'a.tex', old_text: '', new_text: 'x' })).toBeNull();
  });
});

describe('a failure underneath', () => {
  it('is an answer to the model, not a rejection', async () => {
    const p = project();
    p.text = async () => {
      throw new Error('disk gone');
    };
    expect(refused(await run(p, 'read_file', { path: 'main.tex' }))).toBe('read_file failed (disk gone), so try again, or tell the user.');
    expect(refused(await run(p, 'nothing' as AiToolName))).toMatch(/no tool called nothing/);
  });
});

describe('through the editor pane', () => {
  it('edits a file that was not open, in a tab of its own, and sends the session the change', async () => {
    const sent: Array<FilesChanged | View> = [];
    const pane = createEditorPane({ send: (m) => sent.push(m), changed: () => {} });
    const p = project();
    const host: ToolHost = {
      files: () => p.files(),
      text: async (file) => pane.textOf(file) ?? p.disk.get(file) ?? null,
      openQuietly: async (file) => {
        pane.open({ path: file, text: p.disk.get(file)!, format: { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false }, stamp: { mtimeMs: 1, size: 1 }, roundTrips: true }, false);
        return true;
      },
      editor: pane,
      diagnostics: () => [],
    };
    try {
      const r = await edit(host, 'short', 'long');
      expect(r).toMatchObject({ ok: true, edit: { file: 'main.tex', fromLine: 4, toLine: 4 } });
      expect(r.text).toContain('     4| It was long.');
      expect(pane.textOf('main.tex')).toBe(MAIN.replace('short', 'long'));
      const changes = sent.flatMap((m): FileChange[] => (m.type === 'files' ? m.changes : []));
      expect(changes).toMatchObject([{ file: 'main.tex', version: 1 }]);
      expect(changes[0]!.edits).toHaveLength(1);
      expect(pane.buffers()).toMatchObject([{ file: 'main.tex', dirty: true }]);
      // with no view there is no file on screen, so no place to insert at
      expect(pane.holdPlace('turn')).toBeNull();
      expect(refused(await insert(host, 'x'))).toMatch(/no file was on screen/);
    } finally {
      pane.dispose();
    }
  });
});
