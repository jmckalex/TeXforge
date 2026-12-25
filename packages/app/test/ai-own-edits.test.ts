/**
 * The side bar's own rules for reading and editing (renderer/ai/own-edits.ts) against a stand-in
 * for the window: the project's files on disk, the tabs open, the held places; and through the
 * real editor pane, to see that an edit reaches the typesetting session, what the user does to a
 * selection while the model works, and where cursors go. Node has no document, so there the view
 * is stood in for, as in the editor's ai-edit.test.ts.
 */

import { redo, undo } from '@codemirror/commands';
import { createEditorPane, TexEditorPane } from '@texforge/editor';
import type { FileChange, FileId, FilesChanged, View } from '@texforge/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { kindOf } from '../src/main/files.ts';
import { insertPlace, ownRequest, type Decision, type OwnHost, type OwnRequest, type Proposal, type Reviewer } from '../src/renderer/ai/own-edits.ts';
import { OWN_NOTES } from '../src/shared/ai-tools.ts';
import type { FileEntry } from '../src/shared/api.ts';
import type { AssistantAnswer, LiveEdit } from '../src/shared/assistant-api.ts';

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
      compositionStarted: false,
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

type Change = { from: number; to: number; insert: string; expect: string };
type Place = { file: FileId; from: number; to: number; selected: string; changedBy?: 'own' | 'user'; filled?: { from: number; to: number } };

class Project implements OwnHost {
  readonly disk: Map<FileId, string>;
  /** The open tabs, with their unsaved text, and their versions. */
  readonly tabs = new Map<FileId, string>();
  readonly versions = new Map<FileId, number>();
  listing: FileEntry[];
  readonly places = new Map<string, Place>();
  readonly applied: Array<Change & { file: FileId }> = [];
  /** How many changes each call of applyEdit made: one Undo step each. */
  readonly steps: number[] = [];
  opened: FileId[] = [];
  inFront: FileId | null = null;
  halted = false;
  /** Where a line of an earlier version is now. */
  movedLine: (line: number, version: number) => number | null = (line) => line;
  /** Run when a text is asked for, as what the user does while a request waits. */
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

  openFiles(): readonly FileId[] {
    return [...this.tabs.keys()];
  }

  front(): FileId | null {
    return this.inFront;
  }

  async text(file: FileId): Promise<string | null> {
    this.meanwhile?.(file);
    return this.tabs.get(file) ?? this.disk.get(file) ?? null;
  }

  openText(file: FileId): string | null {
    return this.tabs.get(file) ?? null;
  }

  async openQuietly(file: FileId): Promise<boolean> {
    if (this.tabs.has(file)) return true;
    const text = this.disk.get(file);
    if (text === undefined) return false;
    this.tabs.set(file, text);
    this.opened.push(file);
    return true;
  }

  buffer(file: FileId): { version: number; dirty: boolean; lineNow(line: number, version: number): number | null } | null {
    const text = this.tabs.get(file);
    return text === undefined ? null : { version: this.versions.get(file) ?? 0, dirty: text !== this.disk.get(file), lineNow: (line, version) => this.movedLine(line, version) };
  }

  stopped(): boolean {
    return this.halted;
  }

  readonly editor: OwnHost['editor'] = {
    applyEdit: (file, changes, fills) => {
      const text = this.tabs.get(file);
      if (text === undefined || changes.some((c) => text.slice(c.from, c.to) !== c.expect)) return null;
      this.applied.push(...changes.map((c) => ({ file, ...c })));
      this.steps.push(changes.length);
      const next = [...changes].reverse().reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), text);
      this.tabs.set(file, next);
      this.versions.set(file, (this.versions.get(file) ?? 0) + 1);
      const line = (at: number): number => next.slice(0, at).split('\n').length;
      const last = changes[changes.length - 1]!;
      const end = last.from + changes.slice(0, -1).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0) + last.insert.length;
      if (fills !== undefined) this.places.set(fills, { file, from: end, to: end, selected: '', filled: { from: changes[0]!.from, to: end } });
      return { fromLine: line(changes[0]!.from), toLine: line(end) };
    },
    heldPlace: (name) => this.places.get(name) ?? null,
    busyWith: (file) => this.busy(file),
    holdStretch: (name, file, from, to) => void this.places.set(name, { file, from, to, selected: this.tabs.get(file)!.slice(from, to) }),
    dropPlaces: (names) => names.forEach((name) => this.places.delete(name)),
  };

  /** The places held for this message in `file`, behind `after`, with `selected` selected from there. */
  hold(file: FileId, after: string, selected = ''): void {
    this.tabs.set(file, this.tabs.get(file) ?? this.disk.get(file)!);
    const from = this.tabs.get(file)!.indexOf(after) + after.length;
    this.places.set('turn', { file, from, to: from + selected.length, selected });
    this.places.set(insertPlace('turn'), { file, from: from + selected.length, to: from + selected.length, selected: '' });
  }
}

/** The user never decides. */
const never: Reviewer = () => new Promise(() => {});

type Ask =
  | { op: 'read'; file?: string }
  | { op: 'edit'; file: string; version: number; edits: LiveEdit[] }
  | { op: 'insert'; text: string; file?: string; version?: number }
  | { op: 'replace-selection'; text: string; expected: string; file?: string };

const ask = (host: OwnHost, r: Ask, review = false, propose: Reviewer = never): Promise<AssistantAnswer> =>
  ownRequest(host, { nonce: 'n', review, sideBar: { turn: 'turn', own: true }, ...r } as OwnRequest, 'turn', propose);
const version = (host: OwnHost, file: FileId): number => host.buffer(file)?.version ?? 0;
const edits = (host: OwnHost, list: LiveEdit[], file = 'main.tex') => ask(host, { op: 'edit', file, version: version(host, file), edits: list });
const edit = (host: OwnHost, old: string, fresh: string, file = 'main.tex') => edits(host, [{ old, new: fresh }], file);
const insert = (host: OwnHost, text: string) => ask(host, { op: 'insert', text });
const replace = (host: OwnHost, text: string, expected: string) => ask(host, { op: 'replace-selection', text, expected });
const read = (host: OwnHost, file?: string) => ask(host, { op: 'read', ...(file === undefined ? {} : { file }) });

/** A refusal: nothing was done, and one sentence says what to do. */
function refused(a: AssistantAnswer): string {
  expect(a.ok, JSON.stringify(a)).toBe(false);
  return a.ok ? '' : a.error;
}

interface Result {
  file: string;
  outcome: string;
  version?: number;
  unsaved?: boolean;
  lines?: Array<{ from: number; to: number }>;
  now_reads?: string;
}

function result(a: AssistantAnswer): Result {
  expect(a.ok, JSON.stringify(a)).toBe(true);
  return (a.ok ? a.result : {}) as Result;
}

const done = (a: AssistantAnswer): void => void expect(a.ok, a.ok ? '' : a.error).toBe(true);

const MAIN = '\\documentclass{article}\n\\begin{document}\nThe survey was sent to all.\nIt was short.\n\\end{document}\n';
const project = (more: Record<string, string> = {}): Project => new Project({ 'main.tex': MAIN, 'refs.bib': '@book{a,}\n', 'sections/method.tex': 'Method.\n', ...more });

describe('a path that is not listed', () => {
  it('is refused for reading and editing, and nothing is read or opened', async () => {
    const p = project();
    let asked = 0;
    p.meanwhile = () => asked++;
    for (const path of ['../secret.tex', '/etc/passwd', './main.tex', 'main.tex/', 'sections/../main.tex', 'MAIN.TEX', 'article.cls']) {
      expect(refused(await read(p, path)), path).toMatch(/^No file of the project is called /);
      expect(refused(await edit(p, 'short', 'long', path)), path).toMatch(/^No file of the project is called /);
    }
    expect(asked).toBe(0);
    expect(p.opened).toEqual([]);
    p.places.set(insertPlace('turn'), { file: 'gone.tex', from: 0, to: 0, selected: '' });
    expect(refused(await insert(p, 'x'))).toMatch(/^No file of the project is called gone\.tex/);
  });

  it('names up to three paths that look like it', async () => {
    const p = project({ 'method.txt': 'm', 'old/method.tex': 'm', 'methods.tex': 'm' });
    expect(refused(await read(p, 'method.tex'))).toBe('No file of the project is called method.tex, so use one of these paths instead: sections/method.tex, old/method.tex, method.txt.');
    expect(refused(await read(p, './main.tex'))).toContain('instead: main.tex.');
    expect(refused(await read(p, 'mian.tex'))).toContain('instead: main.tex.');
    expect(refused(await read(p, 'nothing-like-it.tex'))).toBe('No file of the project is called nothing-like-it.tex, so call list_files and use a path exactly as it gives it.');
  });
});

describe('reading a buffer', () => {
  it('gives the text with its unsaved changes and version, as the original does, the file in front by default', async () => {
    const p = project();
    p.tabs.set('main.tex', 'one\ntwo\n');
    p.versions.set('main.tex', 7);
    p.inFront = 'main.tex';
    expect(result(await read(p))).toEqual({ file: 'main.tex', version: 7, unsaved: true, shown: true, text: 'one\ntwo\n', lines: 3 });
    expect(p.opened).toEqual([]);
    p.inFront = null;
    expect(refused(await read(p))).toBe('No file is in front in the window.');
  });

  it('opens a file that is not open in the background', async () => {
    const p = project();
    p.inFront = 'main.tex';
    expect(result(await read(p, 'sections/method.tex'))).toEqual({ file: 'sections/method.tex', version: 0, unsaved: false, shown: false, text: 'Method.\n', lines: 2 });
    expect(p.opened).toEqual(['sections/method.tex']);
  });

  it('reads only what is text, and no hidden file: a refused one is not opened', async () => {
    const p = project({ 'a.png': 'x', 'b.pdf': '%PDF', 'c.zip': 'PK', 'd.tex': 'nul\0here', '.texforge.toml': '[build]\n', '.hidden/notes.tex': 'x' });
    for (const path of ['a.png', 'b.pdf', 'c.zip']) expect(refused(await read(p, path)), path).toMatch(/is not a text file/);
    expect(refused(await read(p, 'd.tex'))).toMatch(/cannot be read as text/);
    p.listing.push({ path: 'gone.tex', size: 1, kind: 'tex' });
    expect(refused(await read(p, 'gone.tex'))).toMatch(/cannot be read as text/);
    for (const path of ['.texforge.toml', '.hidden/notes.tex']) expect(refused(await read(p, path))).toBe(`${path} is hidden, so the side bar does not read it; tell the user.`);
    expect(p.opened).toEqual([]);
  });

  it('does not follow a link out of the project or to a hidden file, unless it leads to a bibliography', async () => {
    const p = project({ 'notes.txt': 'SECRET\n', 'away/notes.tex': 'SECRET\n', 'shared/library.bib': '@book{b,}\n' });
    p.listing = p.listing.map((f) => (f.path === 'notes.txt' ? { ...f, link: true, outside: 'other' } : f.path === 'away/notes.tex' ? { ...f, via: 'away', outside: 'tex' } : f.path === 'shared/library.bib' ? { ...f, via: 'shared', outside: 'bib' } : f));
    for (const path of ['notes.txt', 'away/notes.tex']) {
      const no = `${path} is a link to a file outside the project or to a hidden one, so the side bar does not read it; tell the user.`;
      expect(refused(await read(p, path))).toBe(no);
      // and not through a tab either
      p.tabs.set(path, 'SECRET\n');
      expect(refused(await read(p, path))).toBe(no);
      expect(refused(await edit(p, 'SECRET', 'x', path))).toBe(`${path} is reached through a link, so do not change it; tell the user what to change there.`);
    }
    expect(result(await read(p, 'shared/library.bib'))).toMatchObject({ text: '@book{b,}\n' });
  });
});

describe('editing a buffer', () => {
  it('replaces the one occurrence, opening the file without showing it, and answers as the original with the changed lines', async () => {
    const p = project();
    const r = await edit(p, 'was sent to all.\nIt was short.', 'went to all.\nIt was brief.');
    expect(result(r)).toEqual({ file: 'main.tex', outcome: 'applied', version: 1, unsaved: true, lines: [{ from: 3, to: 4 }], now_reads: '     3| The survey went to all.\n     4| It was brief.' });
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('was sent to all.\nIt was short.', 'went to all.\nIt was brief.'));
    expect(p.opened).toEqual(['main.tex']);
    // changes within the two lines: what stays between them is not touched
    const [kept, until] = [MAIN.indexOf(' to all.\nIt was '), MAIN.indexOf('short.')];
    expect(p.applied.filter((c) => c.to > kept && c.from < until)).toEqual([]);
  });

  it('changes only what differs between the two texts, so that what stays is not touched', async () => {
    const p = project();
    done(await edit(p, 'The survey was sent to all.', 'The survey was mailed to all.'));
    const at = MAIN.indexOf('sent');
    expect(p.applied[0]).toEqual({ file: 'main.tex', from: at, to: at + 4, insert: 'mailed', expect: 'sent' });
    // characters written as two units are not cut in half
    const q = project({ 'e.tex': 'a 😀 b' });
    done(await edit(q, 'a 😀 b', 'a 😁 b', 'e.tex'));
    expect(q.applied[0]).toMatchObject({ from: 2, to: 4, insert: '😁', expect: '😀' });
    expect(q.tabs.get('e.tex')).toBe('a 😁 b');
    // the same text twice over: the added one is put in whole
    const s = project({ 'r.tex': 'ab ab' });
    done(await edit(s, 'ab ab', 'ab ab ab', 'r.tex'));
    expect(s.tabs.get('r.tex')).toBe('ab ab ab');
  });

  it('makes several replacements in one step, and says the lines of each', async () => {
    const p = project({ 'ko.tex': '첫 줄.\n둘째 줄.\n셋째 줄.\n넷째 줄.\n다섯째 줄.\n' });
    const r = result(await edits(p, [{ old: '다섯째', new: '마지막' }, { old: '첫 줄.', new: '처음 줄.' }], 'ko.tex'));
    expect(p.tabs.get('ko.tex')).toBe('처음 줄.\n둘째 줄.\n셋째 줄.\n넷째 줄.\n마지막 줄.\n');
    expect(p.steps).toEqual([2]);
    expect(r.lines).toEqual([{ from: 1, to: 1 }, { from: 5, to: 5 }]);
    expect(r.now_reads).toBe('     1| 처음 줄.\n      …\n     5| 마지막 줄.');
  });

  it('refuses several replacements whole when one of them cannot be made, or two overlap, and opens nothing', async () => {
    const p = project();
    expect(refused(await edits(p, [{ old: 'short', new: 'long' }, { old: 'The poll', new: 'x' }]))).toBe('Replacement 2: old is not in main.tex, so read it again with read_buffer and copy the text exactly, with its line breaks.');
    expect(refused(await edits(p, [{ old: 'was short', new: 'x' }, { old: 'short.', new: 'y' }]))).toBe('Two replacements overlap: make them one.');
    expect(refused(await edits(p, [{ old: 'short', new: 'long' }, { old: 'sent', new: 'sent' }]))).toMatch(/^Replacement 2: old and new are the same/);
    expect(p.opened).toEqual([]);
    expect(p.applied).toEqual([]);
  });

  it('refuses to join two lines: a line break at an end of old that new lacks', async () => {
    const p = project();
    const joins = (at: string): string => `old ${at} with a line break and new does not, which would join two lines. Give both with it or both without it.`;
    expect(refused(await edit(p, 'It was short.\n', 'It was brief.'))).toBe(joins('ends'));
    expect(refused(await edit(p, '\nIt was short.', 'It was brief.'))).toBe(joins('begins'));
    expect(refused(await edit(p, '\nIt was short.\n', ''))).toBe('old begins and ends with a line break, so deleting it would join two lines. Leave one of the two line breaks out of old.');
    expect(p.opened).toEqual([]);
    // with it in both, or an empty new, which takes the line away
    done(await edit(p, 'It was short.\n', 'It was brief.\n'));
    done(await edit(p, 'It was brief.\n', ''));
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('It was short.\n', ''));
  });

  it('takes CRLF for a line end in both texts', async () => {
    const p = project();
    done(await edit(p, 'to all.\r\nIt was short.', 'to some.\r\nIt was short.\r\nVery.'));
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('to all.\nIt was short.', 'to some.\nIt was short.\nVery.'));
    expect(refused(await edit(p, 'Very.\n', 'Very.\r\n'))).toMatch(/the same/);
  });

  it('refuses a text that is not there, and opens nothing', async () => {
    const p = project();
    expect(refused(await edit(p, 'The poll was sent', 'x'))).toBe('old is not in main.tex, so read it again with read_buffer and copy the text exactly, with its line breaks.');
    expect(p.opened).toEqual([]);
    expect(p.applied).toEqual([]);
  });

  it('shows the lines where a text differs only in its spaces and line breaks', async () => {
    const p = project();
    expect(refused(await edit(p, 'was sent  to all. It was short.', 'x'))).toBe('old is not in main.tex as written, only with other spaces and line breaks, so copy it exactly from lines 3 to 4:\n     3| The survey was sent to all.\n     4| It was short.');
    expect(refused(await edit(p, '  The\tsurvey\nwas  ', 'x'))).toContain('copy it exactly from line 3:\n     3| The survey');
    // two such places: no lines, as neither is the one for sure
    expect(refused(await edit(project({ 'main.tex': 'a  b\na\nb\n' }), 'a b', 'x'))).toMatch(/read it again with read_buffer/);
  });

  it('refuses a text that occurs more than once, and takes the line it begins on', async () => {
    const p = project({ 'main.tex': 'so it is\nand\nso it is, so it is\n' });
    expect(refused(await edit(p, 'so it is', 'x'))).toBe('old occurs 3 times in main.tex, in lines 1 and 3, so give the line it begins on, or more of the text around the one you mean, until it occurs only once.');
    expect(refused(await edits(p, [{ old: 'so it is', new: 'x', line: 3 }]))).toBe('The text "so it is" begins 2 times on line 3: give more of it.');
    expect(refused(await edits(p, [{ old: 'so it is', new: 'x', line: 2 }]))).toBe('The text "so it is" does not begin on line 2 (it begins on line 1, 3).');
    expect(refused(await edits(p, [{ old: 'so it is', new: 'x', line: 9 }]))).toBe('Line 9 is no longer in main.tex.');
    done(await edits(p, [{ old: 'so it is', new: 'thus', line: 1 }]));
    expect(p.tabs.get('main.tex')).toBe('thus\nand\nso it is, so it is\n');
    // places that overlap are places too
    expect(refused(await edit(project({ 'main.tex': 'aaaa' }), 'aaa', 'b'))).toContain('occurs 2 times in main.tex, in line 1,');
    expect(refused(await edit(project({ 'main.tex': 'x\n'.repeat(1500) }), 'x', 'y'))).toMatch(/1000 times or more in main\.tex, in lines 1, 2, .*, 20 and 980 more,/);
  });

  it('carries the line of an older version to where it is now, and says when the text has changed since', async () => {
    const p = project({ 'main.tex': 'new first line\nalpha\nbeta\nalpha\n' });
    p.tabs.set('main.tex', p.disk.get('main.tex')!);
    p.versions.set('main.tex', 5);
    p.movedLine = (line, at) => (at === 3 ? line + 1 : line);
    const stale = (list: LiveEdit[]) => ask(p, { op: 'edit', file: 'main.tex', version: 3, edits: list });
    expect(refused(await stale([{ old: 'beta', new: 'x', line: 1 }]))).toBe('The text "beta" is no longer at line 1: it has changed since version 3 (it is now 5); read it again.');
    expect(refused(await stale([{ old: 'gamma', new: 'x' }]))).toBe('The text "gamma" is not in main.tex: it has changed since version 3 (it is now 5); read it again.');
    expect(refused(await ask(p, { op: 'edit', file: 'main.tex', version: 8, edits: [{ old: 'beta', new: 'x' }] }))).toBe('Version 8 is newer than the buffer’s (5). Read the buffer again.');
    done(await stale([{ old: 'alpha', new: 'omega', line: 3 }]));
    expect(p.tabs.get('main.tex')).toBe('new first line\nalpha\nbeta\nomega\n');
  });

  it('takes any version for a file that was not open', async () => {
    const p = project();
    done(await ask(p, { op: 'edit', file: 'main.tex', version: 12, edits: [{ old: 'short', new: 'long' }] }));
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('short', 'long'));
  });

  it('refuses two texts that are the same', async () => {
    const p = project();
    expect(refused(await edit(p, 'short', 'short'))).toBe('old and new are the same, so give a new text that differs, or change nothing.');
  });

  it('looks again after opening the file, where the user may have typed meanwhile', async () => {
    const p = project();
    let reads = 0;
    p.meanwhile = (file) => {
      if (++reads === 2) p.tabs.set(file, `% typed meanwhile\n${p.tabs.get(file)!}`);
    };
    expect(result(await edit(p, 'short', 'long')).lines).toEqual([{ from: 5, to: 5 }]);
    expect(p.tabs.get('main.tex')).toBe(`% typed meanwhile\n${MAIN.replace('short', 'long')}`);

    const q = project();
    reads = 0;
    q.meanwhile = (file) => {
      if (++reads === 2) q.tabs.set(file, 'all gone');
    };
    expect(refused(await edit(q, 'short', 'long'))).toMatch(/^old is not in main\.tex/);
    expect(q.applied).toEqual([]);
  });

  it('says so when the file cannot be opened or no longer fits', async () => {
    const p = project();
    p.openQuietly = async () => false;
    expect(refused(await edit(p, 'short', 'long'))).toBe('main.tex could not be opened, so leave it as it is and tell the user.');
    const q = project();
    const host: OwnHost = Object.assign(q, { editor: { ...q.editor, applyEdit: () => null } });
    expect(refused(await edit(host, 'short', 'long'))).toBe('main.tex changed just now, so read it again and retry.');
  });

  it('shows at most 8000 characters of what it changed', async () => {
    const r = result(await edit(project(), 'short', Array.from({ length: 40 }, () => 'z'.repeat(700)).join('\n')));
    expect(r.now_reads!.length).toBeLessThanOrEqual(8000);
    expect(r.now_reads).toMatch(/\nLeft out: lines \d+ to 43; read_buffer gives the rest\.$/);
    expect(r.lines).toEqual([{ from: 4, to: 43 }]);
    const wide = result(await edit(project(), 'short', 'w'.repeat(20_000)));
    expect(wide.now_reads!.length).toBeLessThanOrEqual(8000);
    expect(wide.now_reads).toMatch(/\nLine 4 is cut here\.$/);
    // several long places: the later ones are named, not shown
    const many = Object.fromEntries([['m.tex', Array.from({ length: 30 }, (_, i) => `row ${i}\n`).join('')]]);
    const q = project(many);
    const list = result(await edits(q, Array.from({ length: 14 }, (_, i) => ({ old: `row ${2 * i + 1}\n`, new: `${'q'.repeat(900)} ${i}\n` })), 'm.tex'));
    expect(list.now_reads!.length).toBeLessThanOrEqual(8000);
    expect(list.now_reads).toMatch(/\nLeft out: lines \d+ to 28; read_buffer gives the rest\.$/);
  });

  it('never changes hidden files and folders, latexmkrc, or what is not text', async () => {
    const locked = ['.texforge.toml', '.latexmkrc', 'latexmkrc', 'sub/LatexMkRc', '.hidden/notes.tex', 'fig.png', 'doc.pdf', 'Makefile', 'data.zip'];
    const p = project(Object.fromEntries(locked.map((path) => [path, 'keep\n'])));
    for (const path of locked) {
      expect(refused(await edit(p, 'keep', 'changed', path)), path).toMatch(/so (do not change it|it cannot be changed)|cannot be changed/);
      p.places.set(insertPlace('turn'), { file: path, from: 0, to: 0, selected: '' });
      expect(refused(await insert(p, 'changed')), path).toMatch(/cannot be changed|do not change it/);
      p.places.set('turn', { file: path, from: 0, to: 4, selected: 'keep' });
      expect(refused(await replace(p, 'changed', 'keep')), path).toMatch(/cannot be changed|do not change it/);
    }
    expect(p.opened).toEqual([]);
    expect(p.applied).toEqual([]);
  });

  it('never changes a link, or a file in a linked folder: where it leads is not known', async () => {
    const p = project({ 'linked.tex': 'keep\n', 'shared/refs.bib': 'keep\n' });
    p.listing = p.listing.map((f) => (f.path === 'linked.tex' ? { ...f, link: true } : f.path === 'shared/refs.bib' ? { ...f, via: 'shared' } : f));
    for (const path of ['linked.tex', 'shared/refs.bib']) {
      expect(refused(await edit(p, 'keep', 'changed', path))).toBe(`${path} is reached through a link, so do not change it; tell the user what to change there.`);
      done(await read(p, path));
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

  it('are not brought in, by any way of editing', async () => {
    for (const [name, text] of added) {
      const p = project();
      const said = `This adds ${name}, which runs programs, so it is not done; leave it out, or tell the user that he can type it himself.`;
      expect(refused(await edit(p, 'It was short.', `It was short. ${text}`)), text).toBe(said);
      p.hold('main.tex', 'It was short.');
      expect(refused(await insert(p, `\n${text}\n`)), text).toBe(said);
      p.hold('main.tex', 'It was ', 'short.');
      expect(refused(await replace(p, `short. ${text}`, 'short.')), text).toBe(said);
      expect(p.applied, text).toEqual([]);
      expect(p.tabs.get('main.tex')).toBe(MAIN);
    }
  });

  it('are not made of two replacements either', async () => {
    const p = project({ 'main.tex': 'A X B 18{ls}\n' });
    expect(refused(await edits(p, [{ old: 'X ', new: '\\write' }, { old: 'B ', new: '' }]))).toMatch(/adds \\write18/);
    expect(p.applied).toEqual([]);
  });

  it('may be moved, rewritten or taken out where they stand already', async () => {
    const p = project({ 'main.tex': 'a \\write18{ls} b\n' });
    done(await edit(p, 'a \\write18{ls} b', 'b \\write18{ls -l} a'));
    done(await edit(p, '\\write18{ls -l}', 'nothing'));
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
    expect(refused(await replace(off, '', '% '))).toMatch(/adds \\write18/);
    expect(refused(await edit(project({ 'run.lua': '-- os.execute("ls")\n' }), '-- ', '', 'run.lua'))).toMatch(/adds os\.execute/);
  });

  it('are not seen in words that only look like them', async () => {
    const p = project();
    const prose = 'The macos.execute and audio.popen calls, \\write16{x}, \\input{sections/method}, \\inputlineno, $|x|$, \\openin\\f=data.txt and |input| are fine.';
    done(await edit(p, 'It was short.', prose));
  });
});

describe('insert_at_cursor', () => {
  it('inserts where the cursor was', async () => {
    const p = project();
    p.hold('main.tex', 'to all.');
    const r = result(await insert(p, ' Twice.\r\nThen once more.'));
    expect(r).toMatchObject({ file: 'main.tex', outcome: 'applied', lines: [{ from: 3, to: 4 }], now_reads: '     3| The survey was sent to all. Twice.\n     4| Then once more.' });
    const at = MAIN.indexOf('to all.') + 7;
    expect(p.applied[0]).toEqual({ file: 'main.tex', from: at, to: at, insert: ' Twice.\nThen once more.', expect: '' });
  });

  it('goes to the end of what was selected, which stays', async () => {
    const p = project();
    p.hold('main.tex', 'The survey ', 'was sent to all');
    done(await insert(p, ', it seems,'));
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('was sent to all', 'was sent to all, it seems,'));
    expect(p.applied).toHaveLength(1);
  });

  it('refuses the selection written anew: replace_selection is for that', async () => {
    const paragraph = 'Apologies differ a great deal in what they contain. Some express regret and promise to do better. Others explain what went wrong and what has been changed.';
    const p = project({ 'main.tex': `\\section{Introduction}\n${paragraph}\n\nMore.\n` });
    p.hold('main.tex', '\\section{Introduction}\n', paragraph);
    expect(refused(await insert(p, '\nApologies differ a great deal in what they contain. Some express regret and promise to do better. Others say why.'))).toBe(
      'The new text repeats what stands around the place it goes to, so give only the new text. To replace the selected text, use replace_selection.',
    );
    expect(p.applied).toEqual([]);
    // what only goes on from it goes in
    done(await insert(p, ' We study both.'));
    expect(p.tabs.get('main.tex')).toBe(`\\section{Introduction}\n${paragraph} We study both.\n\nMore.\n`);
  });

  it('does not look for repeats at a cursor where nothing was selected', async () => {
    const p = project({ 'main.tex': 'A sentence long enough to be looked at when it is repeated.\n' });
    p.hold('main.tex', 'repeated.');
    done(await insert(p, '\nA sentence long enough to be looked at when it is repeated.'));
  });

  it('takes the place as it is when the text has been read, not before', async () => {
    const p = project();
    p.hold('main.tex', 'to all.');
    p.meanwhile = (file) => {
      p.meanwhile = null;
      p.tabs.set(file, `typed\n${p.tabs.get(file)!}`);
      const at = p.places.get(insertPlace('turn'))!;
      p.places.set(insertPlace('turn'), { ...at, from: at.from + 6, to: at.to + 6 });
    };
    done(await insert(p, ' Yes.'));
    expect(p.tabs.get('main.tex')).toBe(`typed\n${MAIN.replace('to all.', 'to all. Yes.')}`);
  });

  it('says what to do with no place, another file, or nothing to insert', async () => {
    const p = project();
    expect(refused(await insert(p, 'x'))).toBe('The file the cursor was in is not open any more, or no file was on screen, so use edit_buffer with a file and the text to replace.');
    p.hold('main.tex', 'The ');
    expect(refused(await ask(p, { op: 'insert', text: 'x', file: 'sections/method.tex' }))).toBe('The cursor was in main.tex when the user sent the message, not in sections/method.tex. To change sections/method.tex, use edit_buffer.');
    done(await ask(p, { op: 'insert', text: 'first ', file: 'main.tex', version: 99 }));
    expect(refused(await insert(p, ''))).toBe('text is empty, so give the text to insert.');
  });

  it('says whose change took the words around the cursor away', async () => {
    for (const [changedBy, message] of [
      ['own', 'Your own edit has changed the text at the cursor since, so read those lines again and use edit_buffer.'],
      ['user', 'The text there has been changed since, so leave those lines as they are and write your text in the answer instead.'],
    ] as const) {
      const p = project();
      p.hold('main.tex', 'The ');
      p.places.set(insertPlace('turn'), { ...p.places.get(insertPlace('turn'))!, changedBy });
      expect(refused(await insert(p, 'x')), changedBy).toBe(message);
      expect(p.applied).toEqual([]);
    }
  });
});

describe('replace_selection', () => {
  const CHANGED = 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.';

  it('replaces what was selected then, changing only what differs', async () => {
    const p = project();
    p.hold('main.tex', 'The survey ', 'was sent to all');
    const r = result(await replace(p, 'was sent to many', 'was sent to all'));
    expect(r).toMatchObject({ outcome: 'applied', now_reads: '     3| The survey was sent to many.' });
    const at = MAIN.indexOf('was sent');
    expect(p.applied).toEqual([{ file: 'main.tex', from: at + 12, to: at + 15, insert: 'many', expect: 'all' }]);
  });

  it('takes expected with white space at its ends, its letters in either form, and lines a hard wrap broke', async () => {
    const nfd = (s: string): string => s.normalize('NFD');
    const p = project({ 'ko.tex': `앞. ${nfd('우리는 신뢰를 측정했다.')} 뒤.\n` });
    p.hold('ko.tex', '앞. ', nfd('우리는 신뢰를 측정했다.'));
    done(await replace(p, '우리는 믿음을 측정했다.', '  우리는\n신뢰를 측정했다. '));
    expect(p.tabs.get('ko.tex')!.normalize('NFC')).toBe('앞. 우리는 믿음을 측정했다. 뒤.\n');
  });

  it('says what is selected when expected is something else', async () => {
    const p = project();
    p.hold('main.tex', 'The ', 'survey');
    expect(refused(await replace(p, 'study', 'surveys'))).toBe('expected is not the text that was selected when the user sent the message, which is "survey". Give that as expected, or use edit_buffer.');
    const q = project({ 'long.tex': 'x'.repeat(4000) });
    q.hold('long.tex', '', 'x'.repeat(4000));
    const no = refused(await replace(q, 'y', 'x'));
    expect(no.length).toBeLessThan(2000);
    expect(no).toContain('(its beginning; read_buffer gives the whole)');
    expect(p.applied).toEqual([]);
  });

  it('has nothing to do without a selection, or once it has been replaced', async () => {
    const p = project();
    expect(refused(await replace(p, 'x', 'y'))).toBe('The file the selection was in is not open any more, or no file was on screen, so use edit_buffer with a file and the text to replace.');
    p.hold('main.tex', 'The ');
    // (a rewrite must not end up beside the text it was to replace, so changing comes first)
    expect(refused(await replace(p, 'x', 'y'))).toBe('Nothing was selected when the user sent the message. To change text that is there, use edit_buffer; use insert_at_cursor only to add new text.');
    p.hold('main.tex', 'The ', 'survey');
    done(await replace(p, 'study', 'survey'));
    expect(refused(await replace(p, 'census', 'survey'))).toBe('You have already replaced the selection. To change your text, use edit_buffer.');
    expect(p.tabs.get('main.tex')).toBe(MAIN.replace('survey', 'study'));
  });

  it('replaces only what was selected: typed over or deleted since, it is left alone', async () => {
    for (const now of ['o', 'surveys', 'ur group', '']) {
      const p = project();
      p.hold('main.tex', 'The ', 'survey');
      const from = p.places.get('turn')!.from;
      p.tabs.set('main.tex', `${MAIN.slice(0, from)}${now}${MAIN.slice(from + 6)}`);
      p.places.set('turn', { file: 'main.tex', from, to: from + now.length, selected: 'survey' });
      expect(refused(await replace(p, 'study', 'survey')), now).toBe(CHANGED);
      expect(p.applied, now).toEqual([]);
    }
  });

  it('says whose change broke up the selection', async () => {
    for (const [changedBy, message] of [
      ['own', 'Your own edit has changed the selected text since, so read those lines again and use edit_buffer.'],
      ['user', CHANGED],
    ] as const) {
      const p = project();
      p.hold('main.tex', 'The ', 'survey');
      const from = p.places.get('turn')!.from;
      p.tabs.set('main.tex', `${MAIN.slice(0, from)}study${MAIN.slice(from + 6)}`);
      p.places.set('turn', { file: 'main.tex', from, to: from + 5, selected: 'survey', changedBy });
      expect(refused(await replace(p, 'census', 'survey')), changedBy).toBe(message);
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
    expect(refused(await replace(p, rewritten, sentence))).toBe(repeats);
    expect(p.applied).toEqual([]);
    // what replaced that sentence in the other run of the request is put in
    const shorter = 'In some studies, detail seemed to reassure readers, whereas in others it highlighted the severity of the failure, leaving overall evaluations largely unchanged \\citep{varga2019,brennan2021}.';
    done(await replace(p, shorter, sentence));
  });

  it('looks at the 40 characters on each side, in the selection’s paragraph, white space run together', async () => {
    const repeats = /repeats what stands around the selection/;
    const before = 'The first sentence of this paragraph is long enough.';
    const after = 'And the last sentence of this paragraph is long too.';
    const file = `An earlier paragraph with more than forty characters in it.\n\n${before}\nMiddle one.\n${after}\n\nA later paragraph with more than forty characters in it.\n`;
    const run = async (text: string, selected = 'Middle one.'): Promise<AssistantAnswer> => {
      const p = project({ 'main.tex': file });
      p.hold('main.tex', `${before}\n`, selected);
      return replace(p, text, selected);
    };
    // the line before, or the one after, given again (a line break in the file, a space in the text)
    expect(refused(await run(`${before} A new middle.`))).toMatch(repeats);
    expect(refused(await run(`A new middle.  ${after}`))).toMatch(repeats);
    done(await run('A new middle.'));
    // another paragraph's text is not around the selection
    done(await run('An earlier paragraph with more than forty characters in it.'));
    done(await run('A later paragraph with more than forty characters in it.'));
    // what the selection held already is no sign of it
    done(await run(`Middle one. ${after}`, `Middle one.\n${after}`));
    // with fewer than 40 characters on a side, that side is not looked at
    const short = project({ 'main.tex': 'It was short.\nMiddle one.\nAlso short.\n' });
    short.hold('main.tex', 'It was short.\n', 'Middle one.');
    done(await replace(short, 'It was short. Also short.', 'Middle one.'));
  });

  it('lets through a term that stands elsewhere in the paragraph, and refuses a long run of it', async () => {
    const repeats = /repeats what stands around/;
    const term = 'the elaboration likelihood model of persuasion';
    const long = 'Attitudes that people form by thinking a message through with care are held longer and resist later attempts to change them.';
    const paragraph = `We draw on ${term}. ${long} A week later the participants were asked again.`;
    const selected = 'We framed the hypotheses with it.';
    const file = `\\section{Theory}\n${paragraph} ${selected} That choice is discussed below, where its limits are set out.\n`;
    const run = async (text: string): Promise<AssistantAnswer> => {
      const p = project({ 'main.tex': file });
      p.hold('main.tex', `${paragraph} `, selected);
      return replace(p, text, selected);
    };
    expect(term.length).toBe(46);
    done(await run(`We framed the hypotheses with ${term}.`));
    // a run of 100 characters from further up is more than a term
    expect(long.length).toBeGreaterThan(100);
    expect(refused(await run(`${long} We framed the hypotheses with it.`))).toMatch(repeats);
  });

  // ---------------------------------------------------------------- white space at the ends

  const PARAGRAPHS = 'First one.\n\nThe second, which has a sentence.\nAnd another one of its own.\n\nThird.\n';
  const SECOND = 'The second, which has a sentence.\nAnd another one of its own.';

  /** `selected` (after `before`) in `text`, replaced by the model's `words`: the text then. */
  async function replacing(selected: string, words: string, before = 'First one.\n\n', text = PARAGRAPHS): Promise<string> {
    const p = project({ 'p.tex': text });
    p.hold('p.tex', before, selected);
    done(await replace(p, words, selected));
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
    const white = 'Only the white space at the ends of the selection differs, and replace_selection keeps that, so use edit_buffer to change it.';
    // the selection, after `before`, and the text given for it
    for (const [before, selected, given] of [['a', ' survey ', 'survey'], ['a', ' survey', 'survey'], ['a ', 'survey ', 'survey'], ['a ', 'survey\n', 'survey']] as const) {
      const p = project({ 'p.tex': selected.endsWith('\n') ? 'a survey\nwent.\n' : 'a survey went.\n' });
      p.hold('p.tex', before, selected);
      expect(refused(await replace(p, given, selected)), JSON.stringify(selected)).toBe(white);
      expect(p.applied).toEqual([]);
    }
    const q = project();
    q.hold('main.tex', 'The ', 'survey');
    expect(refused(await replace(q, 'survey', 'survey'))).toBe('That text is already there, so go on without replacing it.');
  });

  it('compares the selected text exactly: what the hard wrap does is the editor’s to take up', async () => {
    // what stands where 'two three' was selected, the place still holding those words
    for (const now of ['two\n  three', 'two  three', 'two\n\nthree', 'twothree', 'two, three']) {
      const p = project({ 'p.tex': 'One two three four.\n' });
      p.hold('p.tex', 'One ', 'two three');
      const at = p.places.get('turn')!;
      p.tabs.set('p.tex', `One ${now} four.\n`);
      p.places.set('turn', { ...at, to: at.from + now.length, changedBy: 'user' });
      expect(refused(await replace(p, '2 3', 'two three')), now).toBe(CHANGED);
    }
  });
});

// ---------------------------------------------------------------- places, cursors and new text, on the real pane

/** `start` without its marks, and where they stood: ¦ a cursor, «…» a selection. */
function marks(start: string): { text: string; from: number; to: number } {
  const at = start.indexOf('¦');
  if (at >= 0) return { text: start.replace('¦', ''), from: at, to: at };
  const from = start.indexOf('«');
  return { text: start.replace('«', '').replace('»', ''), from, to: start.indexOf('»') - 1 };
}

const marked = (text: string, from: number, to: number): string => (from === to ? `${text.slice(0, from)}¦${text.slice(from)}` : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`);

const panes: TexEditorPane[] = [];
afterEach(() => {
  for (const pane of panes.splice(0)) pane.dispose();
});

const FORMAT = { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false } as const;

/** The window of one pane, as dock.ts makes it. */
function window(pane: TexEditorPane): OwnHost {
  return {
    files: () => [{ path: 'main.tex', size: 1, kind: 'tex' }],
    openFiles: () => pane.tabs(),
    front: () => pane.active,
    text: async (file) => pane.textOf(file),
    openText: (file) => pane.textOf(file),
    openQuietly: async () => true,
    buffer: (file) => pane.outsideState(file),
    editor: pane,
    stopped: () => false,
  };
}

/** main.tex on screen in a pane, the cursor or selection marked in it held for the message. */
function screen(start: string, column?: number) {
  const at = marks(start);
  const pane = new TexEditorPane({ send: () => undefined, changed: () => undefined });
  panes.push(pane);
  pane.mount(element());
  pane.open({ path: 'main.tex', text: at.text, format: FORMAT, stamp: { mtimeMs: 1, size: at.text.length }, roundTrips: true }, true);
  if (column !== undefined) pane.setProjectWrap({ mode: 'fill', column });
  const view = () => pane.view!;
  const select = (anchor: number, head: number): void => view().dispatch({ selection: { anchor, head }, userEvent: 'select' });
  select(at.from, at.to);
  pane.holdPlace('turn');
  pane.holdPlace(insertPlace('turn'), true);
  const host = window(pane);
  const history = () => ({ state: view().state, dispatch: (tr: Parameters<Parameters<typeof undo>[0]['dispatch']>[0]) => view().dispatch(tr) });
  const text = (): string => pane.textOf('main.tex')!;
  const selected = at.text.slice(at.from, at.to);
  return {
    pane,
    host,
    text,
    /** The user's cursor or selection, marked in the text. */
    user: (): string => marked(text(), view().state.selection.main.from, view().state.selection.main.to),
    backwards: (): boolean => view().state.selection.main.anchor > view().state.selection.main.head,
    /** The user clicks or selects where `now` (the text as it is) is marked; backwards if so told. */
    select: (now: string, backwards = false): void => {
      const to = marks(now);
      expect(to.text).toBe(text());
      select(backwards ? to.to : to.from, backwards ? to.from : to.to);
    },
    /** The user puts `words` in place of [from, to): typed, or deleted with Backspace. */
    type: (from: number, words: string, to = from): void => view().dispatch({ changes: { from, to, insert: words }, selection: { anchor: from + words.length }, userEvent: words === '' ? 'delete.backward' : 'input.type' }),
    reload: (next: string): void => pane.reload({ path: 'main.tex', text: next, format: FORMAT, stamp: { mtimeMs: 2, size: next.length }, roundTrips: true }),
    undo: () => undo(history()),
    redo: () => redo(history()),
    insert: (words: string) => insert(host, words),
    replace: (words: string, expected = selected) => replace(host, words, expected),
    edit: (old: string, fresh: string) => edit(host, old, fresh),
  };
}

describe('the held places when an edit adds behind them', () => {
  // [name, the file with the cursor, old, new, what is then inserted, the text then]
  it.each([
    ['a paragraph added after it', 'The survey.¦\n\nResults were clear.\n', 'The survey.', 'The survey.\n\nWhat comes next.', ' It was short.', 'The survey. It was short.\n\nWhat comes next.\n\nResults were clear.\n'],
    ['the sentence made longer', 'We show the results¦.\n', 'the results.', 'the results of the study.', ' \\citep{smith}', 'We show the results \\citep{smith} of the study.\n'],
    ['an item added after it', '\\item Trust¦\n\\item Loyalty\n', '\\item Trust', '\\item Trust\n\\item Credibility', ' in the sender', '\\item Trust in the sender\n\\item Credibility\n\\item Loyalty\n'],
    ['a BibTeX entry added after it', '@book{a,\n  year = {2001},\n}¦\n', '{2001},\n}', '{2001},\n}\n\n@book{b,\n}', '\n% checked', '@book{a,\n  year = {2001},\n}\n% checked\n\n@book{b,\n}\n'],
    ['a sentence added at the end of the file', 'We measured trust.¦', 'We measured trust.', 'We measured trust. It was high.', ' It fell later.', 'We measured trust. It fell later. It was high.'],
    ['the sentence wrapped in an environment', 'We quote them.¦\n', 'We quote them.', '\\begin{quote}\nWe quote them.\n\\end{quote}', ' And again.', '\\begin{quote}\nWe quote them. And again.\n\\end{quote}\n'],
  ])('%s', async (_name, file, old, fresh, words, expected) => {
    const w = screen(file);
    done(await w.edit(old, fresh));
    done(await w.insert(words));
    expect(w.text()).toBe(expected);
  });

  it('a held selection that an edit rewrites is what replace_selection then replaces', async () => {
    for (const rewritten of ['that our findings held up', 'that the findings held up']) {
      const w = screen('We found that «the results were stable».\n');
      done(await w.edit('that the results were stable', rewritten));
      expect(refused(await w.replace('our data were consistent'))).toContain(`which is "${rewritten.slice(5)}"`);
      done(await w.replace('our data were consistent', rewritten.slice(5)));
      expect(w.text(), rewritten).toBe('We found that our data were consistent.\n');
    }
  });
});

describe('both places in one answer', () => {
  it('insert_at_cursor after replace_selection goes behind the replacement, what was added to it too', async () => {
    for (const fresh of ['We first measured trust.', 'We measured trust. We then measured loyalty.']) {
      const w = screen('«We measured trust.» Then more.\n');
      done(await w.replace(fresh));
      done(await w.insert(' It fell later.'));
      expect(w.text()).toBe(`${fresh} It fell later. Then more.\n`);
    }
  });

  it('leaves the user’s cursor at the end of the selection in front of what is added there', async () => {
    const w = screen('«We measured trust.» Then more.\n');
    w.select('We measured trust.¦ Then more.\n');
    done(await w.replace('We measured trust. We then measured loyalty.'));
    expect(w.user()).toBe('We measured trust.¦ We then measured loyalty. Then more.\n');
    // and what insert_at_cursor puts in goes behind the addition
    done(await w.insert(' It fell later.'));
    expect(w.text()).toBe('We measured trust. We then measured loyalty. It fell later. Then more.\n');
  });

  it('refuses the replacement given again to insert_at_cursor, and a text that runs into it', async () => {
    const w = screen('«We measured trust.» Then more.\n');
    done(await w.replace('We first measured trust.'));
    expect(refused(await w.insert('We then measured trust.'))).toBe(
      'Your text would follow what you have already put there without a space. To change that, use edit_buffer. To go on from it, begin with a space, or with a blank line for a new paragraph.',
    );
  });

  it('replace_selection still replaces the selection after insert_at_cursor put text behind it', async () => {
    const w = screen('Intro. «We measured trust.» Then more.\n');
    done(await w.insert(' It fell later.'));
    done(await w.replace('We measured loyalty.'));
    expect(w.text()).toBe('Intro. We measured loyalty. It fell later. Then more.\n');
    // and a further insertion goes behind what was put there before
    done(await w.insert(' It rose again.'));
    expect(w.text()).toBe('Intro. We measured loyalty. It fell later. It rose again. Then more.\n');
  });
});

describe('the user’s cursor and selection through the edits', () => {
  const FILE = 'Intro. «The resuls were stable across both samples and all waves.» Next.\n';
  const FIXED = 'The results were stable across both samples and all waves.';

  it('a cursor put into the selected sentence stays where it was, whatever is fixed beside it', async () => {
    const w = screen(FILE);
    w.select('Intro. The resuls were stable across both samples¦ and all waves. Next.\n');
    done(await w.replace(FIXED));
    expect(w.user()).toBe('Intro. The results were stable across both samples¦ and all waves. Next.\n');
  });

  it('a selection made inside the selected sentence keeps its words', async () => {
    const w = screen(FILE);
    w.select('Intro. The resuls were stable across «both samples» and all waves. Next.\n');
    done(await w.replace(FIXED));
    expect(w.user()).toBe('Intro. The results were stable across «both samples» and all waves. Next.\n');
  });

  it('a selection of the replaced text takes in all of the new one, its ends too, in its direction', async () => {
    const start = 'We say «trust was high» here.\n';
    for (const backwards of [false, true]) {
      const w = screen(start);
      w.select(start, backwards);
      done(await w.replace('institutional trust was high indeed'));
      expect(w.user()).toBe('We say «institutional trust was high indeed» here.\n');
      expect(w.backwards()).toBe(backwards);
      // one undo step: the text exactly as it was
      w.undo();
      expect(w.text()).toBe(marks(start).text);
    }
  });

  it('a selection around the replaced text takes in all of the new one as well', async () => {
    const w = screen('We say «trust was high» here.\n');
    w.select('«We say trust was high» here.\n');
    done(await w.replace('institutional trust was high indeed'));
    expect(w.user()).toBe('«We say institutional trust was high indeed» here.\n');
    // and one that begins with it
    const v = screen('«trust was high» here.\n');
    v.select('«trust was high here.»\n');
    done(await v.replace('institutional trust was high indeed'));
    expect(v.user()).toBe('«institutional trust was high indeed here.»\n');
  });

  it.each([
    ['in front of a paragraph, at which a paragraph is put in', '¦Results were clear.\n', 'We ran two studies.\n\n', 'We ran two studies.\n\n¦Results were clear.\n'],
    ['behind a sentence, at which another is put in', 'We ran two studies.¦\n', ' Both were preregistered.', 'We ran two studies. Both were preregistered.¦\n'],
    ['in an empty file', '¦', 'Text.', 'Text.¦'],
  ])('a cursor at the place being filled goes behind the new text: %s', async (_name, file, words, after) => {
    const w = screen(file);
    done(await w.insert(words));
    expect(w.user()).toBe(after);
  });
});

describe('a held place whose text somebody else has replaced', () => {
  const CHANGED = 'The text there has been changed since, so leave those lines as they are and write your text in the answer instead.';

  it('is refused after a change on disk around it, or a paragraph pasted over it', async () => {
    const w = screen('Alpha one.\n\nThe cursor is here.¦\n\nOmega last.\n');
    w.reload('Alpha ONE.\n\nThe cursor is here.\n\nOmega LAST.\n');
    expect(refused(await w.insert(' And so on.'))).toBe(CHANGED);
    const p = screen('One.\n\nTwo words¦ here.\n');
    p.type(6, 'Something else entirely.', 21);
    expect(refused(await p.insert(' And so on.'))).toBe(CHANGED);
    expect(p.text()).toBe('One.\n\nSomething else entirely.\n');
  });

  it('is refused after an undo has taken back what was put there, redone or not', async () => {
    const w = screen('One.¦\n');
    done(await w.insert(' Two.'));
    w.undo();
    w.redo();
    expect(w.text()).toBe('One. Two.\n');
    expect(refused(await w.insert(' Three.'))).toBe(CHANGED);
    expect(w.text()).toBe('One. Two.\n');
    // a replacement taken back: the model is not to make it again
    const r = screen('«We measured trust.»\n');
    done(await r.replace('We then measured trust.'));
    r.undo();
    expect(refused(await r.replace('We also measured trust.'))).toBe(CHANGED);
    expect(r.text()).toBe('We measured trust.\n');
  });

  it('is not, when the undo takes back something else', async () => {
    const w = screen('One.¦\n');
    done(await w.insert(' Two.'));
    w.type('One. Two.'.length, ' more');
    w.undo();
    done(await w.insert(' Three.'));
    expect(w.text()).toBe('One. Two. Three.\n');
  });
});

describe('a second insert_at_cursor in one answer', () => {
  const AGAIN = 'The new text repeats what you have already put there. To change that, use edit_buffer; call insert_at_cursor again only for further text.';
  const LONG = 'Participants who read the transparent statement judged that it explained more about the cause.';

  it('is told of in the description of the tool', () => {
    expect(OWN_NOTES.insert_at_cursor).toContain('Called again in the same answer, it puts its text behind what it put there before.');
  });

  it('is refused for what was put there given again, and goes through for further text', async () => {
    const w = screen('Intro.\n\n¦\n');
    done(await w.insert(LONG));
    expect(refused(await w.insert(LONG.replace('judged', 'thought')))).toBe(AGAIN);
    // (a short revision that shares less goes through, as before)
    done(await w.insert(' It was short.'));
    expect(w.text()).toBe(`Intro.\n\n${LONG} It was short.\n`);
  });

  it('is refused for a short revision that would stand straight behind what was put there', async () => {
    const w = screen('¦ Then more.\n');
    done(await w.insert('We first measured trust.'));
    expect(refused(await w.insert('We then measured trust.'))).toBe(
      'Your text would follow what you have already put there without a space. To change that, use edit_buffer. To go on from it, begin with a space, or with a blank line for a new paragraph.',
    );
    expect(w.text()).toBe('We first measured trust. Then more.\n');
    // (that is for what was put there; behind the user's own sentence the words are as before)
    const v = screen('We measured trust.¦\n');
    expect(refused(await v.insert('It fell later.'))).toMatch(/^Your text would follow the end of a sentence without a space\./);
    done(await v.insert(' It fell later.'));
    expect(refused(await v.insert('It rose again.'))).toMatch(/^Your text would follow what you have already put there without a space\./);
  });

  it('is refused also where what was put there ends a paragraph', async () => {
    const w = screen('¦Results were clear.\n');
    done(await w.insert(`${LONG}\n\n`));
    expect(refused(await w.insert(`${LONG}\n\n`))).toBe(AGAIN);
    expect(w.text()).toBe(`${LONG}\n\nResults were clear.\n`);
  });
});

describe('new text beside other text', () => {
  const BEHIND = 'Your text would follow the end of a sentence without a space. Begin it with a space to go on in this paragraph, or with a blank line to begin a new one.';
  const BEFORE = 'The words behind the cursor would follow your text without a space. End it with a space, or with a blank line to begin a new paragraph there.';

  it.each([
    ['a sentence behind a sentence', 'We measured trust.¦\n', 'It fell later.', BEHIND],
    ['the same in Korean', '우리는 신뢰를 측정했다.¦\n', '나중에 떨어졌다.', BEHIND],
    ['a citation behind a closing quote', 'He said “no.”¦\n', '\\citet{smith} agrees.', BEHIND],
    ['emphasis behind a question', 'Why?¦\n', '\\emph{Because}.', BEHIND],
    ['a sentence in front of a sentence', '¦Results were clear.\n', 'We ran two studies.', BEFORE],
    ['in front of a citation', 'We agree. ¦\\citet{smith} does not.\n', 'Some do.', BEFORE],
    ['inside a word', 'tr¦ust\n', 'so.', BEFORE],
    ['in Korean, in front of words', '¦결과는 분명했다.\n', '연구를 했다.', BEFORE],
    ['behind a selection that takes its line’s end', '«One.\n»Two follows.\n', 'Added.', BEFORE],
  ])('is refused where it would run into its neighbour: %s', async (_name, file, words, refusal) => {
    const w = screen(file);
    expect(refused(await w.insert(words))).toBe(refusal);
    expect(w.text()).toBe(marks(file).text);
  });

  it.each([
    ['an ending added to a word', 'trust¦\n', 's'],
    ['a beginning put before one', '¦trust\n', 'dis'],
    ['a footnote behind a sentence', 'trust.¦\n', '\\footnote{See x.}'],
    ['a space first', 'trust.¦\n', ' It fell later.'],
    ['a new line first', 'trust.¦\n', '\nIt fell later.'],
    ['a space last', '¦Results were clear.\n', 'We ran two studies. '],
    ['a blank line last', '¦Results were clear.\n', 'We ran two studies.\n\n'],
    ['in front of a footnote', '¦\\footnote{x}\n', 'We agree.'],
    ['in front of the end of a table row', 'a & ¦\\\\\n', 'b.'],
    ['a number behind a full stop', 'Version 3.¦\n', '14'],
    ['behind no sentence', 'as in ¦\n', '\\citet{smith} and others.'],
  ])('goes in as it is: %s', async (_name, file, words) => {
    const w = screen(file);
    done(await w.insert(words));
    const at = marks(file);
    expect(w.text()).toBe(at.text.slice(0, at.from) + words + at.text.slice(at.from));
  });

  it.each([
    ['between two paragraphs', 'Para one.\n¦\nPara two.\n', 'New paragraph.', 'Para one.\n\nNew paragraph.\n\nPara two.\n'],
    ['at the end of the file', 'Para one.\n¦', 'New paragraph.', 'Para one.\n\nNew paragraph.'],
    ['at the start of the file', '¦\nPara two.\n', 'New paragraph.', 'New paragraph.\n\nPara two.\n'],
    ['apart already', 'Para one.\n\n¦\n\nPara two.\n', 'New paragraph.', 'Para one.\n\nNew paragraph.\n\nPara two.\n'],
    ['with the line break the text brings', 'Para one.\n¦\nPara two.\n', 'New paragraph.\n', 'Para one.\n\nNew paragraph.\n\nPara two.\n'],
    ['in Korean', '앞 문단이다.\n¦\n뒤 문단이다.\n', '새 문단이다.', '앞 문단이다.\n\n새 문단이다.\n\n뒤 문단이다.\n'],
    ['that begins with a citation', 'Para one.\n¦\n\\textcite{a} agrees.\n', '\\citet{b} does not.', 'Para one.\n\n\\citet{b} does not.\n\n\\textcite{a} agrees.\n'],
    ['after a heading', '\\section{Method}\n¦\nWe asked them.\n', 'We planned it.', '\\section{Method}\nWe planned it.\n\nWe asked them.\n'],
    // (TeX takes the line end with a comment, so the comment does not keep two paragraphs apart)
    ['under a comment line', 'Para one.\n% note\n¦\nPara two.\n', 'New paragraph.', 'Para one.\n% note\n\nNew paragraph.\n\nPara two.\n'],
    ['over a comment line', 'Para one.\n¦\n% note\nPara two.\n', 'New paragraph.', 'Para one.\n\nNew paragraph.\n\n% note\nPara two.\n'],
  ])('is a paragraph of its own on an empty line: %s', async (_name, file, words, expected) => {
    const w = screen(file);
    done(await w.insert(words));
    expect(w.text()).toBe(expected);
  });

  it('is a paragraph of its own where replace_selection replaces an empty line', async () => {
    const w = screen('Para one.\n«\n»Para two.\n');
    done(await w.replace('New paragraph.'));
    expect(w.text()).toBe('Para one.\n\nNew paragraph.\n\nPara two.\n');
  });

  it.each([
    ['an equation in a paragraph', 'we get\n¦\nwhere $x$\n', '\\begin{equation}\n  x = 1\n\\end{equation}', 'we get\n\\begin{equation}\n  x = 1\n\\end{equation}\nwhere $x$\n'],
    ['a sentence between \\begin and \\end', '\\begin{abstract}\n¦\n\\end{abstract}\n', 'We study trust.', '\\begin{abstract}\nWe study trust.\n\\end{abstract}\n'],
    ['an item', '\\begin{itemize}\n  \\item One.\n¦\nTwo.\n', '  \\item Three.', '\\begin{itemize}\n  \\item One.\n  \\item Three.\nTwo.\n'],
    ['words without an end of a sentence', 'Para one.\n¦\nPara two.\n', 'and more', 'Para one.\nand more\nPara two.\n'],
    ['display math', 'we get\n¦\nwhere x.\n', '\\[ x = 1. \\]', 'we get\n\\[ x = 1. \\]\nwhere x.\n'],
  ])('goes in as it is on an empty line: %s', async (_name, file, words, expected) => {
    const w = screen(file);
    done(await w.insert(words));
    expect(w.text()).toBe(expected);
  });
});

describe('an edit that only deletes', () => {
  it('is refused where old begins and ends with a line break, which would join two lines', async () => {
    const w = screen('Trust rose. % mean of 5\nAn aside.\nLoyalty fell.\n¦');
    expect(refused(await w.edit('\nAn aside.\n', ''))).toBe('old begins and ends with a line break, so deleting it would join two lines. Leave one of the two line breaks out of old.');
    expect(w.text()).toBe('Trust rose. % mean of 5\nAn aside.\nLoyalty fell.\n');
    done(await w.edit('An aside.\n', ''));
    expect(w.text()).toBe('Trust rose. % mean of 5\nLoyalty fell.\n');
  });
});

describe('a file that keeps its letters in pieces', () => {
  const nfd = (s: string): string => s.normalize('NFD');
  const FILE = `${nfd('서론이다.\n우리는 신뢰를 측정했다.')}\nCaf${nfd('é')} ${nfd('é')}tude.\n`;

  it('takes a composed old for the letters that stand there, and changes nothing else', async () => {
    const w = screen(`¦${FILE}`);
    done(await w.edit('신뢰를', '믿음을'));
    expect(w.text()).toBe(FILE.replace(nfd('신뢰를'), '믿음을'));
    w.undo();
    expect(w.text()).toBe(FILE);
    done(await w.edit('Café é', 'Bar é'));
    expect(w.text()).toBe(FILE.replace(`Caf${nfd('é')}`, 'Bar'));
    w.undo();
    expect(w.text()).toBe(FILE);
  });

  it('leaves the words that stay, and the cursor in them, as they were', async () => {
    const at = FILE.indexOf(nfd('측정'));
    const w = screen(`${FILE.slice(0, at)}¦${FILE.slice(at)}`);
    done(await w.edit('우리는 신뢰를 측정했다.', '우리는 믿음을 측정했다.'));
    const now = FILE.replace(nfd('신뢰를'), '믿음을');
    expect(w.user()).toBe(marked(now, now.indexOf(nfd('측정')), now.indexOf(nfd('측정'))));
    // and so does replace_selection in a selection
    const s = screen(`«${FILE.slice(0, -1)}»\n`);
    s.select(marked(FILE, at, at));
    done(await s.replace(FILE.slice(0, -1).normalize('NFC').replace('신뢰를', '믿음을')));
    expect(s.text()).toBe(now);
    expect(s.user()).toBe(marked(now, now.indexOf(nfd('측정')), now.indexOf(nfd('측정'))));
  });

  it('does the same where the model copies the pieces and writes only its new word whole', async () => {
    const at = FILE.indexOf(nfd('측정'));
    const w = screen(`${FILE.slice(0, at)}¦${FILE.slice(at)}`);
    const sentence = nfd('우리는 신뢰를 측정했다.');
    done(await w.edit(sentence, sentence.replace(nfd('신뢰를'), '믿음을')));
    const now = FILE.replace(nfd('신뢰를'), '믿음을');
    expect(w.user()).toBe(marked(now, now.indexOf(nfd('측정')), now.indexOf(nfd('측정'))));
  });

  it('says that nothing differs when new is what the file holds in pieces', async () => {
    const w = screen(`¦${FILE}`);
    expect(refused(await w.edit('신뢰를', nfd('신뢰를')))).toBe('old and new are the same, so give a new text that differs, or change nothing.');
    expect(w.text()).toBe(FILE);
  });

  it('refuses a text that is there twice, with its lines, and takes no half of a letter', async () => {
    const w = screen(`¦${nfd('값이다.\n값이다.\n')}`);
    expect(refused(await w.edit('값이다', 'x'))).toContain('old occurs 2 times in main.tex, in lines 1 and 2,');
    // (가 is the start of 각 in pieces, and another letter)
    const h = screen(`¦${nfd('각')}\n`);
    expect(refused(await h.edit('가', 'x'))).toMatch(/^old is not in main\.tex/);
  });

  it('sees that a composed text repeats what stands around the selection', async () => {
    const around = '우리는 조직의 사과가 신뢰를 회복시키는지 살펴보기 위하여 두 번의 실험을 수행하였다.';
    const sentence = '결과는 안정적이었다.';
    const w = screen(`${nfd(around)} «${nfd(sentence)}»\n`);
    expect(refused(await w.replace(`${around} 결과는 두 실험 모두에서 안정적이었다.`, sentence))).toBe('The new text repeats what stands around the selection, so give only what replaces the selected text.');
  });
});

describe('a selection the user changes while the model works', () => {
  const SENTENCE = 'We asked the students twice about it.\n';
  const CHANGED = 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.';
  const working = (text: string, selected: string, column?: number) => screen(marked(text, text.indexOf(selected), text.indexOf(selected) + selected.length), column);

  it('is replaced when only the hard wrap has broken its lines anew, or that is undone', async () => {
    // the user types earlier in the paragraph, and the selected words go onto two lines
    let w = working(SENTENCE, 'the students twice', 30);
    w.type(2, ' then');
    expect(w.text()).toBe('We then asked the students\ntwice about it.\n');
    done(await w.replace('the pupils once'));
    expect(w.text()).toBe('We then asked the pupils once about it.\n');
    // the same typing taken back
    w = working(SENTENCE, 'the students twice', 30);
    w.type(2, ' then');
    w.undo();
    expect(w.text()).toBe(SENTENCE);
    done(await w.replace('the pupils once'));
    expect(w.text()).toBe('We asked the pupils once about it.\n');
    // and done again
    w = working(SENTENCE, 'the students twice', 30);
    w.type(2, ' then');
    w.undo();
    w.redo();
    done(await w.replace('the pupils once'));
    expect(w.text()).toBe('We then asked the pupils once about it.\n');
  });

  it('is left as the user made it: code indented', async () => {
    const code = '\\begin{verbatim}\nif x:\ny = 1\n\\end{verbatim}\n';
    const w = working(code, 'if x:\ny = 1');
    w.type(code.indexOf('y = 1'), '    ');
    expect(refused(await w.replace('pass'))).toBe(CHANGED);
    expect(w.text()).toBe(code.replace('y = 1', '    y = 1'));
  });

  it('is left as the user made it: a table aligned', async () => {
    const table = '\\begin{tabular}{ll}\na & b \\\\\nccc & d \\\\\n\\end{tabular}\n';
    const w = working(table, 'a & b \\\\\nccc & d \\\\');
    w.type(table.indexOf(' & b'), '  ');
    expect(refused(await w.replace('x & y \\\\'))).toBe(CHANGED);
    expect(w.text()).toBe(table.replace('a & b', 'a   & b'));
  });

  it('is left as the user made it: a line joined behind a %', async () => {
    // Backspace at the start of the second line: it is part of the comment now
    const noted = 'Keep this. % a note \nAnd this line too.\n';
    const w = working(noted, 'a note \nAnd this line');
    w.type(noted.indexOf('And') - 1, '', noted.indexOf('And'));
    expect(refused(await w.replace('a mark\nAnd that one'))).toBe(CHANGED);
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
    expect(refused(await w.replace('pass'))).toBe(CHANGED);
    // taken back and left so, it is what was selected
    const back = working(code, 'if x:\ny = 1');
    back.type(code.indexOf('y = 1'), '    ');
    back.undo();
    done(await back.replace('pass'));
  });

  it('is left as the user made it: a long line joined behind a %, which the hard wrap breaks elsewhere', async () => {
    const noted = `Keep this. ${'word '.repeat(10)}% a note \nAnd this ${'long '.repeat(8)}line too.\n`;
    const w = working(noted, 'a note \nAnd this');
    w.type(noted.indexOf('And') - 1, '', noted.indexOf('And'));
    // the wrap broke the line in front of the comment, and what was joined to it stays a comment
    expect(w.text()).toContain('\nword % a note And this long');
    expect(refused(await w.replace('a mark\nAnd that'))).toBe(CHANGED);
  });
});

// ---------------------------------------------------------------- names in another form

describe('a name stored in the other Unicode form', () => {
  for (const name of ['서론.tex', 'résumé.tex']) {
    for (const [stored, asked] of [['NFD', 'NFC'], ['NFC', 'NFD']] as const) {
      it(`${name}: stored ${stored}, asked for in ${asked}`, async () => {
        const path = name.normalize(stored);
        const other = name.normalize(asked);
        expect(other).not.toBe(path);
        const p = project({ [path]: 'Method.\n' });
        expect(result(await read(p, other))).toMatchObject({ file: path, text: 'Method.\n' });
        expect(result(await edit(p, 'Method', 'Approach', other)).file).toBe(path);
        expect(p.opened).toEqual([path]);
        expect(p.tabs.get(path)).toBe('Approach.\n');
        expect(p.tabs.has(other)).toBe(false);
        p.hold(path, 'Approach');
        expect(result(await ask(p, { op: 'insert', text: ' taken', file: other })).file).toBe(path);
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
    expect(result(await read(p, other)).file).toBe(other);
    done(await edit(p, 'yet', 'quite', path));
    expect([...p.tabs.entries()]).toEqual([[other, 'Not quite saved.\n']]);
    // and the cursor held in that tab
    p.hold(other, 'Not ');
    done(await insert(p, 'at all '));
    expect([...p.tabs.entries()]).toEqual([[other, 'Not at all quite saved.\n']]);
  });

  it('names both files when two differ in the form alone', async () => {
    const [a, b] = ['é.tex'.normalize('NFC'), 'é.tex'.normalize('NFD')];
    const p = project({ [a]: 'one\n', [b]: 'two\n' });
    expect(result(await read(p, a)).file).toBe(a);
    expect(result(await read(p, b))).toMatchObject({ text: 'two\n' });
    const third = project({ [`x/${a}`]: 'one\n', [`x/${b}`]: 'two\n' });
    done(await read(third, `${'x/é'.normalize('NFC')}.tex`));
  });
});

describe('a long text', () => {
  it('is searched in time that grows with its length only', async () => {
    const p = project({ 'long.tex': 'a'.repeat(2 * 1024 * 1024) });
    // (the last took indexOf most of a minute, the others it finds quickly or not at all)
    for (const old of [`b${'a'.repeat(100_000)}`, `${'a'.repeat(100_000)}b`, 'a'.repeat(100_001), `${'a'.repeat(50_000)}b${'a'.repeat(50_000)}`]) {
      const from = performance.now();
      expect(refused(await edit(p, old, 'x', 'long.tex'))).toMatch(/^old (is not in long\.tex|occurs 1000 times or more)/);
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

// ---------------------------------------------------------------- stop, composing, failures

describe('after Stop', () => {
  it('nothing is read or edited, and the refusal says so', async () => {
    const p = project();
    p.hold('main.tex', 'The ', 'survey');
    p.halted = true;
    for (const a of [await edit(p, 'short', 'long'), await insert(p, 'x'), await replace(p, 'y', 'survey'), await read(p, 'main.tex')]) expect(refused(a)).toBe('Stopped by the user.');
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
      let answered: AssistantAnswer | null = null;
      void edit(p, 'short', 'long').then((a) => (answered = a));
      await vi.advanceTimersByTimeAsync(3000);
      expect(answered).toBeNull();
      expect(p.applied).toEqual([]);
      composing = false;
      await vi.advanceTimersByTimeAsync(200);
      expect(answered).toMatchObject({ ok: true });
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
      let answered: AssistantAnswer | null = null;
      void insert(p, 'x').then((a) => (answered = a));
      await vi.advanceTimersByTimeAsync(4900);
      expect(answered).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      expect(answered).toEqual({ ok: false, error: typing });
      answered = null;
      void edit(p, 'short', 'long').then((a) => (answered = a));
      await vi.advanceTimersByTimeAsync(1000);
      p.halted = true;
      await vi.advanceTimersByTimeAsync(100);
      expect(answered).toEqual({ ok: false, error: 'Stopped by the user.' });
      expect(p.applied).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes on at once in a file that is not the one composed in', async () => {
    const p = project();
    p.busy = (file) => (file === 'main.tex' ? 'composing' : null);
    done(await edit(p, 'Method.', 'Methods.', 'sections/method.tex'));
  });

  it('says that a command of the editor is in the way', async () => {
    const p = project();
    p.busy = () => 'command';
    const host: OwnHost = Object.assign(p, { editor: { ...p.editor, applyEdit: () => null } });
    p.hold('main.tex', 'The ');
    const command = 'The editor is carrying out another command, so try again.';
    expect(refused(await edit(host, 'short', 'long'))).toBe(command);
    expect(refused(await insert(host, 'x'))).toBe(command);
  });
});

describe('a failure underneath', () => {
  it('is an answer to the model, not a rejection', async () => {
    const p = project();
    p.text = async () => {
      throw new Error('disk gone');
    };
    expect(refused(await read(p, 'main.tex'))).toBe('read_buffer failed (disk gone), so try again, or tell the user.');
  });
});

// ---------------------------------------------------------------- a file that has no text yet

describe('a file that has no text yet', () => {
  const NO_OLD = 'old is empty, which is only for a file that has no text yet. Give the exact text to replace.';

  it('gets its first text by edit_buffer with an empty old, as one edit', async () => {
    for (const blank of ['', '\n', '  \n\n\t\n']) {
      const p = project({ 'sections/new.tex': blank });
      const r = result(await edit(p, '', '\\section{새 절}\n\nText.\n', 'sections/new.tex'));
      expect(r, JSON.stringify(blank)).toMatchObject({ file: 'sections/new.tex', outcome: 'applied', lines: [{ from: 1, to: 3 }] });
      expect(p.tabs.get('sections/new.tex'), JSON.stringify(blank)).toBe('\\section{새 절}\n\nText.\n');
      expect(p.steps).toEqual([1]);
    }
  });

  it('refuses an empty old where there is text, or beside another replacement', async () => {
    const p = project({ 'sections/new.tex': '' });
    expect(refused(await edit(p, '', 'More.'))).toBe(NO_OLD);
    expect(refused(await edits(p, [{ old: 'short', new: 'long' }, { old: '', new: 'More.' }]))).toBe(`Replacement 2: ${NO_OLD}`);
    expect(refused(await edits(p, [{ old: '', new: 'A' }, { old: '', new: 'B' }], 'sections/new.tex'))).toBe('An empty old stands for the whole file, so give that one replacement only.');
    expect(refused(await edit(p, '', '', 'sections/new.tex'))).toBe('old and new are the same, so give a new text that differs, or change nothing.');
    expect(p.applied).toEqual([]);
    expect(p.opened).toEqual([]);
  });

  it('is named so when insert_at_cursor asks for it', async () => {
    const p = project({ 'sections/new.tex': '\n \n' });
    p.hold('main.tex', 'The ');
    expect(refused(await ask(p, { op: 'insert', text: 'x', file: 'sections/new.tex' }))).toBe(
      'The cursor was in main.tex when the user sent the message, not in sections/new.tex. To write into sections/new.tex, which has no text yet, use edit_buffer with an empty old.',
    );
    p.hold('main.tex', 'The ', 'survey');
    expect(refused(await ask(p, { op: 'replace-selection', text: 'x', expected: 'survey', file: 'sections/new.tex' }))).toMatch(/use edit_buffer with an empty old\.$/);
    expect(p.applied).toEqual([]);
  });
});

// ---------------------------------------------------------------- “Review an assistant's edits first”

/** A user who decides later: the proposals made, and how to decide the last. */
function reviewer() {
  const proposals: Proposal[] = [];
  let decide: (d: Decision) => void = () => {};
  const propose: Reviewer = (p) => {
    proposals.push(p);
    return new Promise((resolve) => (decide = resolve));
  };
  return {
    proposals,
    propose,
    /** The user presses Accept. */
    accept(): void {
      const made = proposals.at(-1)!.accept();
      if (made === 'busy') return;
      proposals.at(-1)!.release();
      decide(made === 'changed' ? { how: 'changed' } : 'refused' in made ? { how: 'refused', words: made.refused } : { how: 'accepted', made });
    },
    decide(how: 'rejected' | 'replaced' | 'waiting' | 'stopped'): void {
      decide({ how });
    },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('“Review an assistant’s edits first”', () => {
  it('shows the changes and makes them on Accept, in one step of Undo', async () => {
    const w = screen('One two.\nThree four.\n¦');
    const u = reviewer();
    const answer = ask(w.host, { op: 'edit', file: 'main.tex', version: version(w.host, 'main.tex'), edits: [{ old: 'two', new: 'zwei' }, { old: 'four', new: 'vier' }] }, true, u.propose);
    await settle();
    expect(w.text()).toBe('One two.\nThree four.\n');
    expect(u.proposals).toHaveLength(1);
    expect(u.proposals[0]!.file).toBe('main.tex');
    expect(u.proposals[0]!.changes).toEqual([{ from: 4, to: 7, insert: 'zwei' }, { from: 15, to: 18, insert: 'vie' }]);
    u.accept();
    expect(result(await answer)).toMatchObject({ outcome: 'accepted by the user', lines: [{ from: 1, to: 2 }], now_reads: '     1| One zwei.\n     2| Three vier.' });
    expect(w.text()).toBe('One zwei.\nThree vier.\n');
    w.undo();
    expect(w.text()).toBe('One two.\nThree four.\n');
  });

  it('makes them where the text is now, and not at all once it has changed', async () => {
    const w = screen('One two.\n¦');
    const u = reviewer();
    let answer = ask(w.host, { op: 'edit', file: 'main.tex', version: version(w.host, 'main.tex'), edits: [{ old: 'two', new: 'zwei' }] }, true, u.propose);
    await settle();
    w.type(0, 'Now: ');
    u.accept();
    done(await answer);
    expect(w.text()).toBe('Now: One zwei.\n');

    const v = screen('One two.\n¦');
    answer = ask(v.host, { op: 'edit', file: 'main.tex', version: version(v.host, 'main.tex'), edits: [{ old: 'two', new: 'zwei' }] }, true, u.propose);
    await settle();
    v.type(5, 'x');
    u.accept();
    expect(refused(await answer)).toBe('The user accepted, but the text the edit replaces had changed meanwhile, so nothing was made; read the buffer again.');
    expect(v.text()).toBe('One txwo.\n');
  });

  it('refuses on Accept what would now make a command that runs programs', async () => {
    const w = screen('X{ls}¦\n');
    const u = reviewer();
    const answer = ask(w.host, { op: 'edit', file: 'main.tex', version: version(w.host, 'main.tex'), edits: [{ old: 'X', new: '18' }] }, true, u.propose);
    await settle();
    w.type(0, '\\write ');
    u.accept();
    expect(refused(await answer)).toMatch(/adds \\write18/);
    expect(w.text()).toBe('\\write X{ls}\n');
  });

  it('waits while the user composes, the suggestion staying', async () => {
    const w = screen('One two.\n¦');
    const u = reviewer();
    const answer = ask(w.host, { op: 'edit', file: 'main.tex', version: version(w.host, 'main.tex'), edits: [{ old: 'two', new: 'zwei' }] }, true, u.propose);
    await settle();
    const editor = w.host.editor;
    w.host.editor = { ...editor, applyEdit: w.pane.applyEdit.bind(w.pane), heldPlace: w.pane.heldPlace.bind(w.pane), dropPlaces: w.pane.dropPlaces.bind(w.pane), busyWith: () => 'composing' };
    expect(u.proposals[0]!.accept()).toBe('busy');
    expect(w.text()).toBe('One two.\n');
    w.host.editor = editor;
    u.accept();
    done(await answer);
    expect(w.text()).toBe('One zwei.\n');
  });

  it('keeps the place of insert_at_cursor in front of what is typed, and fills it on Accept', async () => {
    const w = screen('One.¦\n');
    const u = reviewer();
    const answer = ask(w.host, { op: 'insert', text: ' Two.' }, true, u.propose);
    await settle();
    expect(u.proposals[0]!.changes).toEqual([{ from: 4, to: 4, insert: ' Two.', before: true }]);
    u.accept();
    expect(result(await answer)).toMatchObject({ outcome: 'accepted by the user' });
    expect(w.text()).toBe('One. Two.\n');
    done(await w.insert(' Three.'));
    expect(w.text()).toBe('One. Two. Three.\n');
  });

  it('replaces the held selection on Accept, so that insert_at_cursor goes behind it', async () => {
    const w = screen('«One.» End.\n');
    const u = reviewer();
    const answer = ask(w.host, { op: 'replace-selection', text: 'First.', expected: 'One.' }, true, u.propose);
    await settle();
    u.accept();
    done(await answer);
    done(await w.insert(' Second.'));
    expect(w.text()).toBe('First. Second. End.\n');
  });

  it('answers as the original does when the user rejects, does not decide, a newer suggestion comes, or the answer is stopped', async () => {
    for (const [how, outcome] of [
      ['rejected', 'rejected by the user: nothing was changed'],
      ['replaced', 'withdrawn: a newer suggestion took its place'],
      ['waiting', 'still waiting for the user: the suggestion is shown in the editor; read the buffer later to see whether it was accepted'],
    ] as const) {
      const w = screen('One two.\n¦');
      const u = reviewer();
      const answer = ask(w.host, { op: 'edit', file: 'main.tex', version: version(w.host, 'main.tex'), edits: [{ old: 'two', new: 'zwei' }] }, true, u.propose);
      await settle();
      u.decide(how);
      expect(result(await answer)).toEqual({ file: 'main.tex', outcome });
      expect(w.text()).toBe('One two.\n');
    }
    const w = screen('One two.\n¦');
    const u = reviewer();
    const answer = ask(w.host, { op: 'edit', file: 'main.tex', version: version(w.host, 'main.tex'), edits: [{ old: 'two', new: 'zwei' }] }, true, u.propose);
    await settle();
    u.decide('stopped');
    expect(refused(await answer)).toBe('Stopped by the user.');
  });

  it('refuses before anything is shown what would be refused anyway', async () => {
    const w = screen('One two.\n¦');
    const u = reviewer();
    expect(refused(await ask(w.host, { op: 'edit', file: 'main.tex', version: version(w.host, 'main.tex'), edits: [{ old: 'three', new: 'x' }] }, true, u.propose))).toMatch(/^old is not in/);
    expect(u.proposals).toHaveLength(0);
  });
});

describe('through the editor pane', () => {
  it('edits a file that was not open, in a tab of its own, and sends the session the change', async () => {
    const sent: Array<FilesChanged | View> = [];
    const pane = createEditorPane({ send: (m) => sent.push(m), changed: () => {} });
    const p = project();
    const host: OwnHost = {
      ...window(pane),
      files: () => p.files(),
      text: async (file) => pane.textOf(file) ?? p.disk.get(file) ?? null,
      openQuietly: async (file) => {
        if (!pane.tabs().includes(file)) pane.open({ path: file, text: p.disk.get(file)!, format: FORMAT, stamp: { mtimeMs: 1, size: 1 }, roundTrips: true }, false);
        return true;
      },
    };
    try {
      const r = result(await edit(host, 'short', 'long'));
      expect(r).toMatchObject({ file: 'main.tex', outcome: 'applied', version: 1, unsaved: true, lines: [{ from: 4, to: 4 }] });
      expect(r.now_reads).toContain('     4| It was long.');
      expect(pane.textOf('main.tex')).toBe(MAIN.replace('short', 'long'));
      const changes = sent.flatMap((m): FileChange[] => (m.type === 'files' ? m.changes : []));
      expect(changes).toMatchObject([{ file: 'main.tex', version: 1 }]);
      expect(changes[0]!.edits).toHaveLength(1);
      // with no view there is no file on screen, so no place to insert at
      expect(pane.holdPlace('turn')).toBeNull();
      expect(refused(await insert(host, 'x'))).toMatch(/no file was on screen/);
    } finally {
      pane.dispose();
    }
  });
});
