// What may be read while the side bar's own rules hold (main/ai/own-rules.ts, docs/27 §3): hidden
// files and folders, links that lead to one or out of the project, and the one exception, a .bib
// file that is a link out of it. A made-up paper in a folder of the test's own, with hostile names.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { checkOwnAnswer, checkOwnRules } from '../src/main/ai/own-rules.ts';
import { createToolHost, serverCommand } from '../src/main/ai/tool-host.ts';
import { setLinkPolicy } from '../src/main/paths.ts';
import type { AiToolAnswer } from '../src/shared/ai-tool-set.ts';

let tmp = '';
let proj = '';
let library = '';

const BIB = '@book{knuth84,\r\n  title = {The TeXbook},\n  note = {한글 메모}\n}\n';

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tfo-')));
  proj = path.join(tmp, '논문 초안');
  library = path.join(tmp, 'library');
  const file = (name: string, text = 'x\n'): void => {
    fs.mkdirSync(path.dirname(path.join(tmp, name)), { recursive: true });
    fs.writeFileSync(path.join(tmp, name), text);
  };
  const link = (name: string, target: string): void => fs.symlinkSync(target, path.join(proj, name));
  file('library/refs.bib', BIB);
  file('library/notbib.txt', 'not a bibliography\n');
  file('library/outside.tex', 'outside\n');
  file('library/bytes.bib', '@a{x,\0}\n');
  for (const name of ['main.tex', '.env', '.latexmkrc', '.git/config', 'sections/방법.tex', 'sections/.notes.tex', '.hidden/secret.tex', '.hidden/refs.bib', 'a..b.tex', 'chap/real.tex']) file(`논문 초안/${name}`);
  link('link.tex', path.join('chap', 'real.tex'));
  link('refs.bib', path.join(library, 'refs.bib'));
  link('REFS2.BIB', path.join(library, 'refs.bib'));
  link('bytes.bib', path.join(library, 'bytes.bib'));
  link('other.bib', path.join(library, 'notbib.txt'));
  link('notes.tex', path.join(library, 'refs.bib'));
  link('outside.tex', path.join(library, 'outside.tex'));
  link('env-link.tex', '.env');
  link('secret.bib', path.join('.hidden', 'refs.bib'));
  link('data', '.hidden');
  link('shared', library);
  link('inner', 'sections');
  link('sections/up.tex', path.join(library, 'outside.tex'));
  link('ok-link.tex', 'main.tex');
  // the Mac keeps a Korean name as it was given: here in pieces (NFD)
  link('숨김.tex'.normalize('NFD'), '.env');
  link('chain.tex', 'env-link.tex');
});

afterEach(() => setLinkPolicy('follow'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const check = (tool: string, args: Record<string, unknown>): Promise<AiToolAnswer | null> => checkOwnRules(proj, tool, args);
/** The words of a refusal; fails if the call passes or is answered. */
async function refusal(tool: string, args: Record<string, unknown>): Promise<string> {
  const got = await check(tool, args);
  expect(got, `${tool} ${JSON.stringify(args)}`).toMatchObject({ ok: false, content: [{ type: 'text' }] });
  return (got!.content[0] as { text: string }).text;
}

const hidden = (p: string): string => `${p} is hidden, so the side bar does not read it; tell the user.`;
const linked = (p: string): string => `${p} is a link to a file outside the project or to a hidden one, so the side bar does not read it; tell the user.`;
const dots = (p: string): string => `${p} has .. in it, so give the path from the project folder, as list_files gives it.`;

describe('what goes on to the server', () => {
  it('passes ordinary files in every spelling, the TeX installation’s files, and calls without a path', async () => {
    for (const p of ['main.tex', './main.tex', 'main.tex/', 'sections/방법.tex', 'sections/방법.tex'.normalize('NFD'), 'inner/방법.tex', 'ok-link.tex', 'a..b.tex', 'missing.tex', '/etc/hosts', 'a\\b.tex']) {
      expect(await check('read_file', { path: p }), p).toBeNull();
    }
    expect(await check('read_file', { tex_file: 'article.cls' })).toBeNull();
    expect(await check('typeset', {})).toBeNull();
    expect(await check('typeset', { document: 'main.tex' })).toBeNull();
    for (const folder of ['', '.', 'sections', 'inner']) expect(await check('list_files', { folder }), folder).toBeNull();
    // only the arguments that name a file or folder are looked at
    expect(await check('render_snippet', { latex: '.env' })).toBeNull();
    expect(await check('labels', { key: '.env' })).toBeNull();
    // not strings: the schema refuses those before
    expect(await check('read_file', { path: 7 })).toBeNull();
  });
});

describe('what is refused', () => {
  it('hidden files and folders, however they are written', async () => {
    for (const p of ['.env', './.env', '.env/', '.latexmkrc', '.git/config', '.GIT/config', 'sections/.notes.tex', 'sections/./.notes.tex', 'nothing/.here', '.숨은']) {
      expect(await refusal('read_file', { path: p })).toBe(hidden(p));
    }
    // a character that a file system may pass over (HFS+) hides no dot
    expect(await refusal('read_file', { path: '‌.env' })).toBe(hidden('‌.env'));
  });

  it('paths with .. in them', async () => {
    for (const p of ['..', '../library/outside.tex', 'sections/../.env', 'sections/..', 'inner/../main.tex']) {
      expect(await refusal('read_file', { path: p })).toBe(dots(p));
    }
  });

  it('links to a hidden file or out of the project, a link inside a linked folder, and a chain of links', async () => {
    for (const p of ['outside.tex', 'env-link.tex', 'data/secret.tex', 'shared/outside.tex', 'inner/up.tex', 'sections/up.tex', 'chain.tex', '숨김.tex', '숨김.tex'.normalize('NFD'), 'secret.bib', 'other.bib', 'notes.tex']) {
      expect(await refusal('read_file', { path: p })).toBe(linked(p));
    }
    // a file system that does not tell the case apart finds the same link under capitals
    if (fs.existsSync(path.join(proj, 'OUTSIDE.TEX'))) expect(await refusal('read_file', { path: 'OUTSIDE.TEX' })).toBe(linked('OUTSIDE.TEX'));
  });

  it('every argument that names a file or folder, of any tool', async () => {
    expect(await refusal('typeset', { document: 'sections/.notes.tex' })).toBe(hidden('sections/.notes.tex'));
    expect(await refusal('page_image', { page: 1, document: 'outside.tex' })).toBe(linked('outside.tex'));
    expect(await refusal('diagnostics', { lint_file: '.env' })).toBe(hidden('.env'));
    expect(await refusal('source_to_page', { file: 'env-link.tex', line: 1 })).toBe(linked('env-link.tex'));
    expect(await refusal('read_buffer', { file: 'outside.tex' })).toBe(linked('outside.tex'));
    expect(await refusal('open_in_app', { file: '.env' })).toBe('.env is hidden, so the side bar does not open it; tell the user.');
    expect(await refusal('list_files', { folder: '.git' })).toBe('.git is hidden, so the side bar does not list it; tell the user.');
    expect(await refusal('list_files', { folder: 'shared' })).toBe('shared is a link to a folder outside the project or to a hidden one, so the side bar does not list it; tell the user.');
    expect(await refusal('list_files', { folder: 'data' })).toBe('data is a link to a folder outside the project or to a hidden one, so the side bar does not list it; tell the user.');
  });

  it('the editing tools in words about changing', async () => {
    for (const tool of ['edit_buffer', 'insert_at_cursor', 'replace_selection']) {
      expect(await refusal(tool, { file: '.env' })).toBe('.env is hidden and can decide what the project may run, so do not change it; tell the user what to change there.');
      expect(await refusal(tool, { file: 'outside.tex' })).toBe('outside.tex is reached through a link, so do not change it; tell the user what to change there.');
      expect(await refusal(tool, { file: 'refs.bib' })).toBe('refs.bib is reached through a link, so do not change it; tell the user what to change there.');
      expect(await check(tool, { file: 'main.tex' })).toBeNull();
    }
  });

  it('no change through a link, also one that stays in the project; reading it stays', async () => {
    // (the server follows the link before the window sees the name, so the edit would land in a
    // second buffer beside the link's own tab)
    const ways = ['link.tex', './link.tex', 'ok-link.tex', 'inner/방법.tex', 'inner/방법.tex'.normalize('NFD'), 'inner/new.tex'];
    // a file system that does not tell the case apart finds the same link under capitals
    if (fs.existsSync(path.join(proj, 'LINK.TEX'))) ways.push('LINK.TEX');
    for (const p of ways) {
      for (const tool of ['edit_buffer', 'insert_at_cursor', 'replace_selection']) {
        expect(await refusal(tool, { file: p })).toBe(`${p} is reached through a link, so do not change it; tell the user what to change there.`);
      }
      expect(await check('read_file', { path: p }), p).toBeNull();
      expect(await check('read_buffer', { file: p }), p).toBeNull();
    }
    // by its own name the file is changed
    for (const p of ['chap/real.tex', 'sections/방법.tex', 'main.tex', 'chap/new.tex']) expect(await check('edit_buffer', { file: p }), p).toBeNull();
  });

  it('a long name cut in the words', async () => {
    const long = `.${'긴'.repeat(400)}`;
    expect((await refusal('read_file', { path: long })).length).toBeLessThan(300);
  });
});

describe('what comes back without having been named', () => {
  const buffer = (name: string, more = ''): AiToolAnswer => ({ ok: true, content: [{ type: 'text', text: `${name} (version 3${more}): lines 1–2 of 2\n1  TOKEN=비밀\n2  b` }] });
  const after = (tool: string, args: Record<string, unknown>, a: AiToolAnswer): Promise<AiToolAnswer> => checkOwnAnswer(proj, tool, args, a);
  const no = (text: string): AiToolAnswer => ({ ok: false, content: [{ type: 'text', text }] });

  it('the file in front, which read_buffer gives when no file is named', async () => {
    for (const a of [buffer('main.tex'), buffer('sections/방법.tex', ', unsaved changes')]) expect(await after('read_buffer', {}, a)).toEqual(a);
    expect(await after('read_buffer', {}, buffer('.env', ', unsaved changes'))).toEqual(no(hidden('.env')));
    expect(await after('read_buffer', {}, buffer('outside.tex'))).toEqual(no(linked('outside.tex')));
    expect(await after('read_buffer', {}, buffer('env-link.tex'))).toEqual(no(linked('env-link.tex')));
    // a name with the header's own words in it is still read whole
    expect(await after('read_buffer', {}, buffer('.a (version 9)'))).toEqual(no(hidden('.a (version 9)')));
    // an answer whose file cannot be told is not passed on
    expect((await after('read_buffer', {}, { ok: true, content: [{ type: 'text', text: 'TOKEN=비밀' }] })).ok).toBe(false);
    // an error goes as it is, and a named file was checked before the call
    const none = no('No file is in front in the window.');
    expect(await after('read_buffer', {}, none)).toEqual(none);
    expect(await after('read_buffer', { file: 'main.tex' }, buffer('.env'))).toEqual(buffer('.env'));
  });

  it('the text selected in a hidden or linked file, which editor_state gives', async () => {
    const state = (front: string): AiToolAnswer => ({
      ok: true,
      content: [{ type: 'text', text: JSON.stringify({ tabs: [{ file: front, shown: true }], front, cursor: { file: front, line: 1, column: 7 }, selection: { file: front, from: { line: 1, column: 1 }, to: { line: 1, column: 9 }, text: 'TOKEN=비밀', characters: 9, text_cut: true }, front_version: 1 }, null, 1) }],
    });
    expect(await after('editor_state', {}, state('main.tex'))).toEqual(state('main.tex'));
    for (const [front, words] of [['.env', '.env is hidden, so the side bar does not read it.'], ['outside.tex', 'outside.tex is a link to a file outside the project or to a hidden one, so the side bar does not read it.']] as const) {
      const got = await after('editor_state', {}, state(front));
      const text = (got.content[0] as { text: string }).text;
      expect(text).not.toContain('비밀');
      expect(JSON.parse(text)).toMatchObject({ front, cursor: { line: 1, column: 7 }, selection: { file: front, from: { line: 1, column: 1 }, text_left_out: words } });
      expect(Object.keys((JSON.parse(text) as { selection: object }).selection)).toEqual(['file', 'from', 'to', 'text_left_out']);
    }
    // a bibliography outside the project is read, and so is what is selected in it
    expect(await after('editor_state', {}, state('refs.bib'))).toEqual(state('refs.bib'));
    const bare: AiToolAnswer = { ok: true, content: [{ type: 'text', text: JSON.stringify({ front: '.env', selection: null }) }] };
    expect(await after('editor_state', {}, bare)).toEqual(bare);
    expect((await after('editor_state', {}, { ok: true, content: [{ type: 'text', text: '{"front": ".env", "selection": {"text": "비' }] })).ok).toBe(false);
  });

  it('leaves every other tool’s answer alone', async () => {
    const a = buffer('.env');
    for (const tool of ['read_file', 'project_info', 'outline']) expect(await after(tool, {}, a)).toEqual(a);
  });
});

describe('a bibliography that is a link out of the project', () => {
  const text = async (args: Record<string, unknown>): Promise<string> => {
    const got = await check('read_file', args);
    expect(got, JSON.stringify(args)).toMatchObject({ ok: true, content: [{ type: 'text' }] });
    return (got!.content[0] as { text: string }).text;
  };

  it('is read in the form of the server’s read_file, with from_line, to_line and line_numbers', async () => {
    expect(await text({ path: 'refs.bib' })).toBe('refs.bib: lines 1–4 of 4\n1  @book{knuth84,\n2    title = {The TeXbook},\n3    note = {한글 메모}\n4  }');
    expect(await text({ path: './refs.bib', from_line: 2, to_line: 2 })).toBe('refs.bib: lines 2–2 of 4; lines 3–4 not shown (ask with from_line 3)\n2    title = {The TeXbook},');
    expect(await text({ path: 'REFS2.BIB', from_line: 4, line_numbers: false })).toBe('REFS2.BIB: lines 4–4 of 4\n}');
    expect(await text({ path: 'shared/refs.bib', from_line: 4 })).toBe('shared/refs.bib: lines 4–4 of 4\n4  }');
    expect(await check('read_file', { path: 'refs.bib', from_line: 9 })).toEqual({ ok: false, content: [{ type: 'text', text: 'refs.bib has 4 lines.' }] });
    expect(await check('read_file', { path: 'bytes.bib' })).toEqual({ ok: false, content: [{ type: 'text', text: 'bytes.bib is not a text file.' }] });
  });

  it('matches what the server itself says of the same lines in a file of the project', async () => {
    const long = Array.from({ length: 2600 }, (_, i) => `@misc{key${i}, title = {${'한'.repeat(i % 40)}}}`).join('\n');
    fs.writeFileSync(path.join(library, 'long.bib'), long);
    fs.writeFileSync(path.join(proj, 'copy.bib'), long);
    fs.symlinkSync(path.join(library, 'long.bib'), path.join(proj, 'long.bib'));
    const userData = path.join(tmp, 'user-data');
    fs.mkdirSync(userData, { recursive: true });
    const TF = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
    const host = createToolHost({
      command: () => serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root: proj, ticket: 'a1'.repeat(32), env: { ...process.env, TEXFORGE_USER_DATA: userData } }),
      client: { name: 'AI side bar', version: 'test' },
      log: () => undefined,
    });
    try {
      for (const args of [{}, { from_line: 3 }, { from_line: 7, to_line: 9 }, { from_line: 2500, line_numbers: false }, { from_line: 2601 }]) {
        const server = await host.call('read_file', { path: 'copy.bib', ...args });
        const own = await check('read_file', { path: 'long.bib', ...args });
        const said = (a: AiToolAnswer): string => (a.content[0] as { text: string }).text;
        expect(said(own!), JSON.stringify(args)).toBe(said(server).replaceAll('copy.bib', 'long.bib'));
        expect(own!.ok).toBe(server.ok);
      }
    } finally {
      host.close();
      await host.ended();
    }
  }, 60_000);

  it('is read only so: not by read_buffer, and not while links may not lead out (Files outside the project: ask)', async () => {
    expect(await refusal('read_buffer', { file: 'refs.bib' })).toBe('refs.bib is a bibliography kept outside the project, so read it with read_file.');
    setLinkPolicy('confine');
    expect(await refusal('read_file', { path: 'refs.bib' })).toBe(linked('refs.bib'));
  });
});
