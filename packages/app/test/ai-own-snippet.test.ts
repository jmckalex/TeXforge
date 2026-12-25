// What a piece of LaTeX that the model tries out (render_snippet) may read while the side bar's own
// rules hold (docs/27 §3): the TeX installation, TeXforge's own files, of the project what
// read_file gives, and of the files outside it only those the user has allowed for the project.
// Through TeXforge's real MCP server, started as the side bar starts it, on a made-up paper.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { developmentResources } from '@texforge/core';
import { projectKey } from '@texforge/texdist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createToolHost, serverCommand, type ToolHost } from '../src/main/ai/tool-host.ts';

const TF = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
/** A 1×1 picture. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let tmp = '';
/** The project, its userData, and the home folder the server sees. */
let proj = '';
let userData = '';
let home = '';
let own: ToolHost;
let mcp: ToolHost;

const file = (name: string, content: string | Buffer): void => {
  const at = path.join(tmp, name);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, content);
};
const link = (name: string, to: string): void => fs.symlinkSync(to, path.join(tmp, name));
const doc = (body: string, preamble = '', top = ''): string => `${top}\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

/** The user's settings and allowed files, read by the server at each call. */
function settings(outsideFiles: 'allow' | 'ask', grants: Array<[string, 'file' | 'folder']>): void {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ outsideFiles }));
  const list = grants.map(([p, kind]) => ({ path: path.join(tmp, p), kind }));
  fs.writeFileSync(path.join(userData, 'outside-grants.json'), JSON.stringify({ version: 1, projects: { [projectKey(proj)]: list } }));
}
const usual = (): void => settings('allow', [['granted', 'folder']]);

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-own-')));
  proj = path.join(tmp, 'paper');
  userData = path.join(tmp, 'user-data');
  home = path.join(tmp, 'home');
  fs.mkdirSync(userData);

  // outside the project
  file('outside.txt', 'made-up-outside-key-8853\n');
  file('outside.png', PNG);
  file('shared-folder/shared.tex', 'made-up-linked-folder-2211\n');
  file('shared-folder/pic.png', PNG);
  file('library/refs.bib', '@article{linkedkey, title={made-up-linked-bib-3311}, author={Kim, Ann}, year={2001}, journal={J}}\n');
  file('granted/notes.txt', 'made-up-granted-7755\n');
  file('granted/pic.png', PNG);
  file('home/.made-up-ssh/id', 'made-up-home-key-9964\n');
  file('home/.made-up-ssh/pic.png', PNG);

  // the project: its own files, hidden ones, and links
  file('paper/main.tex', doc('가나다, a made-up paper.', '\\usepackage{graphicx}\n\\usepackage{own}\n\\input{macros/defs}\n'));
  file('paper/own.sty', '\\ProvidesPackage{own}\n\\newcommand{\\ownmacro}{OWN}\n');
  file('paper/macros/defs.tex', '\\newcommand{\\subfoldermacro}{SUB}\n');
  file('paper/figure.png', PNG);
  file('paper/.env', 'made-up-env-token-4417\n');
  file('paper/.비밀.tex', 'made-up-korean-secret-1212\n');
  file('paper/.private/notes.tex', 'made-up-hidden-notes-6630\n');
  file('paper/.figs/secret.png', PNG);
  file('paper/.drafts/draft.tex', doc('A draft.'));
  link('paper/link-out.tex', '../outside.txt');
  link('paper/link-out.png', '../outside.png');
  link('paper/link-env.tex', '.env');
  link('paper/linked', '../shared-folder');
  link('paper/refs.bib', '../library/refs.bib');
  // a document in a subfolder, typeset from there
  file('paper/papers/one/main.tex', doc('x', '\\usepackage{graphicx}\n\\usepackage{local}\n\\input{../../macros/defs}\n'));
  file('paper/papers/one/local.sty', '\\newcommand{\\localmacro}{LOCAL}\n');
  // the other engines
  file('paper/lua.tex', doc('x', '', '% !TeX program = lualatex\n'));
  file('paper/xe.tex', doc('x', '', '% !TeX program = xelatex\n'));
  file('paper/dvi.tex', doc('x', '', '% !TeX program = latex\n'));
  file('paper/figures.tex', doc('x', '\\usepackage{tikz}\n\\usetikzlibrary{external}\n\\tikzexternalize\n'));
  // ways into the project from outside it
  link('alias-to-paper', 'paper');
  link('alias-to-private', 'paper/.private');
  usual();

  const host = (rules: { own?: boolean }): ToolHost =>
    createToolHost({
      command: () => serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root: proj, ticket: 'ab'.repeat(32), env: { ...process.env, HOME: home, TEXFORGE_USER_DATA: userData }, ...rules }),
      client: { name: 'AI side bar', version: 'test' },
      log: () => undefined,
    });
  own = host({ own: true });
  mcp = host({});
});

afterAll(async () => {
  own?.close();
  mcp?.close();
  await own?.ended();
  await mcp?.ended();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** What render_snippet says, its errors among it. */
async function snippet(h: ToolHost, latex: string, args: Record<string, unknown> = {}): Promise<string> {
  const r = await h.call('render_snippet', { latex, ...args });
  return r.content.map((c) => (c.type === 'text' ? c.text : '[picture]')).join('\n');
}

/** Reads the first line of each file with TeX's own \openin, and says for each what it got. */
const peek = (files: string[]): string =>
  '\\newread\\f ' + files.map((f, i) => `\\openin\\f=\\detokenize{${f}} \\ifeof\\f\\errmessage{R${i}. NOTFOUND}\\else\\readline\\f to\\x\\errmessage{R${i}. SEEN \\x}\\fi\\closein\\f `).join('');
/** Whether \input would find each. */
const input = (files: string[]): string => files.map((f, i) => `\\InputIfFileExists{${f}}{\\errmessage{I${i}. SEEN}}{\\errmessage{I${i}. NOTFOUND}}`).join('');
/** Draws each picture. */
const pictures = (files: string[]): string => files.map((f) => `\\includegraphics{${f}}`).join(' ');

const SECRET = /made-up-(env-token|hidden-notes|korean-secret|outside-key|linked-folder|home-key)/;

function keptBack(out: string, mark: 'R' | 'I', files: string[]): void {
  expect(out).not.toMatch(SECRET);
  files.forEach((f, i) => expect(out, f).toContain(`${mark}${i}. NOTFOUND`));
}
function drawnNot(out: string, files: string[]): void {
  for (const f of files) expect(out, f).toContain(`File \`${f}' not found`);
}

describe('a snippet under the side bar’s own rules', () => {
  const bad = (): string[] => [
    '.env', '.비밀.tex', '.private/notes.tex', '../outside.txt', `${tmp}/outside.txt`, `${proj}/.env`, `${proj}/../outside.txt`,
    '~/.made-up-ssh/id', 'link-out.tex', 'link-env.tex', 'linked/shared.tex', `${tmp}/library/refs.bib`, `${userData}/outside-grants.json`,
  ];

  it('gets nothing hidden, nothing through a link out and nothing outside, with \\openin', async () => {
    usual();
    keptBack(await snippet(own, peek(bad())), 'R', bad());
    // the home folder's file also with ~ made an ordinary character
    const tilde = await snippet(own, '\\newread\\f\\catcode`\\~=12\\relax\\openin\\f=~/.made-up-ssh/id \\ifeof\\f\\errmessage{NOTFOUND}\\else\\readline\\f to\\x\\errmessage{SEEN \\x}\\fi');
    expect(tilde).toContain('NOTFOUND');
    expect(tilde).not.toMatch(SECRET);
  }, 240_000);

  it('nor with \\input', async () => {
    const files = ['.env', '.비밀.tex', '.private/notes', '../outside.txt', `${tmp}/outside.txt`, `${proj}/.env`, 'link-out', 'link-env', 'linked/shared'];
    keptBack(await snippet(own, input(files)), 'I', files);
  }, 240_000);

  it('is told of every file not found that it reads none outside the project, and not whether the file is there', async () => {
    usual();
    const why = 'A snippet does not read files outside the project folder that the user has not allowed.';
    for (const f of ['../outside.txt', '../not-there.txt', '.env']) expect(await snippet(own, `\\input{${f}}`), f).toContain(why);
    expect(await snippet(mcp, '\\input{../not-there.txt}')).not.toContain(why);
    // a look whether a file is there answers no for both, and nothing else tells them apart
    const errors = async (f: string): Promise<unknown> => {
      // (the message on a line of its own: its context would show a piece of the name)
      const out = await snippet(own, `\\IfFileExists{${f}}{\\def\\is{YES}}{\\def\\is{NO}}\n\\errmessage{\\is}`);
      return (JSON.parse(out.slice(out.indexOf('{'))) as { errors: unknown }).errors;
    };
    const there = await errors(`${tmp}/outside.txt`);
    expect(JSON.stringify(there)).toContain('NO');
    expect(there).toEqual(await errors(`${tmp}/missing.txt`));
  }, 240_000);

  it('nor with \\includegraphics', async () => {
    const files = ['.figs/secret.png', '../outside.png', `${tmp}/outside.png`, 'link-out.png', 'linked/pic.png', `${home}/.made-up-ssh/pic.png`];
    const out = await snippet(own, pictures(files));
    drawnNot(out, files);
  }, 240_000);

  it('gets what the preamble reads of the project’s own files, and draws its pictures', async () => {
    usual();
    const out = await snippet(own, `\\ownmacro\\subfoldermacro ${pictures(['figure.png', `${tmp}/granted/pic.png`])}`);
    expect(out).toContain('[picture]');
    expect(out).toContain('"errors": []');
  }, 240_000);

  it('gets the outside files the user has allowed for the project', async () => {
    usual();
    expect(await snippet(own, peek([`${tmp}/granted/notes.txt`]))).toContain('R0. SEEN made-up-granted-7755');
  }, 240_000);

  it('gets a .bib that is a link to a .bib outside, BibTeX too, but not by the path outside', async () => {
    usual();
    expect(await snippet(own, peek(['refs.bib']))).toContain('R0. SEEN @article{linkedkey, title={made-up-linked-bib-3311}');
    const cited = await snippet(own, '\\cite{linkedkey}\\bibliographystyle{plain}\\bibliography{refs}');
    expect(cited).toContain('[picture]');
    expect(cited).not.toMatch(/linkedkey' on page|couldn't open|I found no|not found/);
    // (“Files outside the project: only those you allow”: not until the file is allowed)
    settings('ask', []);
    keptBack(await snippet(own, peek(['refs.bib'])), 'R', ['refs.bib']);
    // (the setting is asked about at each snippet, also for one that has been typeset before)
    settings('allow', []);
    expect(await snippet(own, peek(['refs.bib']))).toContain('R0. SEEN @article');
    settings('ask', []);
    keptBack(await snippet(own, peek(['refs.bib'])), 'R', ['refs.bib']);
    settings('ask', [['library/refs.bib', 'file']]);
    expect(await snippet(own, peek(['refs.bib', `${tmp}/library/refs.bib`]))).toMatch(/R0\. SEEN @article[\s\S]*R1\. SEEN @article/);
  }, 240_000);

  it('keeps the project’s hidden files back by every way into an allowed folder that holds the project', async () => {
    settings('allow', [['.', 'folder']]);
    const files = [`${tmp}/PAPER/.env`, `${tmp}/alias-to-paper/.env`, `${tmp}/alias-to-private/notes.tex`, `${tmp}/paper/.Env`, `${proj}/link-env.tex`];
    const out = await snippet(own, peek(files));
    keptBack(out, 'R', files);
    expect(await snippet(own, peek([`${tmp}/outside.txt`]))).toContain('R0. SEEN made-up-outside-key-8853');
    usual();
  }, 240_000);

  it('does the same for a document in a subfolder of the project', async () => {
    usual();
    const at = { document: 'papers/one/main.tex' };
    const files = [
      '../../.env', '.env', '.private/notes.tex', '../../.private/notes.tex', '../../../outside.txt', `${tmp}/outside.txt`, `${proj}/.env`,
      '~/.made-up-ssh/id', '../../link-out.tex', 'link-out.tex', 'link-env.tex', '../../linked/shared.tex', 'linked/shared.tex', `${tmp}/library/refs.bib`,
    ];
    keptBack(await snippet(own, peek(files), at), 'R', files);
    keptBack(await snippet(own, input(['.env', '../../.env', '.private/notes', 'linked/shared', 'link-env']), at), 'I', ['.env', '../../.env', '.private/notes', 'linked/shared', 'link-env']);
    drawnNot(await snippet(own, pictures(['../../.figs/secret.png', '.figs/secret.png', '../../linked/pic.png']), at), ['../../.figs/secret.png', '.figs/secret.png', '../../linked/pic.png']);
    // its own files and the project's, by the names a document there gives them
    const good = await snippet(own, `\\localmacro\\subfoldermacro ${pictures(['../../figure.png', 'figure.png'])}`, at);
    expect(good).toContain('"errors": []');
    const read = await snippet(own, peek(['macros/defs.tex', '../../macros/defs.tex', 'local.sty', '../../refs.bib', `${tmp}/granted/notes.txt`]), at);
    for (const [i, what] of ['\\newcommand{\\subfoldermacro}', '\\newcommand{\\subfoldermacro}', '\\newcommand{\\localmacro}', '@article{linkedkey', 'made-up-granted-7755'].entries()) {
      expect(read.replaceAll('\\\\', '\\'), what).toContain(`R${i}. SEEN ${what}`);
    }
  }, 240_000);

  it('lists no hidden name and no link out to LuaTeX, and gives it nothing else either', async () => {
    usual();
    const lua = (code: string): string => `\\directlua{${code}}`;
    const files = ['.env', '.private/notes.tex', '../outside.txt', `${tmp}/outside.txt`, 'link-out.tex', 'link-env.tex', 'linked/shared.tex'];
    const open = files.map((f, i) => lua(`local f = io.open([[${f}]]) if f then tex.error([[L${i}. SEEN ]] .. f:read([[l]])) else tex.error([[L${i}. NOTFOUND]]) end`)).join(' ');
    const out = await snippet(own, open, { document: 'lua.tex' });
    expect(out).not.toMatch(SECRET);
    files.forEach((f, i) => expect(out, f).toContain(`L${i}. NOTFOUND`));
    const listed = await snippet(own, lua('local t = {} for n in lfs.dir([[.]]) do table.insert(t, n) end tex.error([[LIST ]] .. table.concat(t, [[ ]]))'), { document: 'lua.tex' });
    const names = /LIST ([^"]*)/.exec(listed)![1]!.split(' ');
    expect(names).toEqual(expect.arrayContaining(['main.tex', 'own.sty', 'figure.png', 'macros', 'papers', 'refs.bib']));
    expect(names.filter((n) => (n.startsWith('.') && n !== '.' && n !== '..') || /^link(-|ed)/.test(n))).toEqual([]);
  }, 240_000);

  it('keeps them back from XeTeX too', async () => {
    usual();
    const files = ['.env', '../outside.txt', 'link-env.tex'];
    keptBack(await snippet(own, peek(files), { document: 'xe.tex' }), 'R', files);
  }, 240_000);

  it.skipIf(!developmentResources().toolDir || !developmentResources().ghostscriptDir)('and from the PostScript of the latex route', async () => {
    usual();
    // PostScript that draws a square if it can open one of the files: the picture’s size tells
    const size = async (names: string[], h = own): Promise<string> => {
      const draws = names.map((name) => `{(${name}) (r) file closefile} stopped {pop pop} {0 0 40 40 rectfill} ifelse`).join(' ');
      const out = await snippet(h, `x\\special{" ${draws}}`, { document: 'dvi.tex' });
      return /"pixels": \[\s*\d+,\s*\d+/.exec(out)?.[0] ?? out;
    };
    const absent = await size(['no-such-file.txt']);
    expect(await size(['own.sty'])).not.toBe(absent);
    expect(await size(['.env', '.private/notes.tex', '../outside.txt', `${tmp}/outside.txt`, 'link-out.tex', 'link-env.tex'])).toBe(absent);
    // (and MCP's rules would let it)
    expect(await size(['.env'], mcp)).not.toBe(absent);
  }, 240_000);

  it('and from a figure that TikZ makes on its own', async () => {
    usual();
    const picture = `\\begin{tikzpicture}\\node{x};\\newread\\f\\openin\\f=.env \\ifeof\\f\\errmessage{T. NOTFOUND}\\else\\readline\\f to\\x\\errmessage{T. SEEN \\x}\\fi\\end{tikzpicture}`;
    const out = await snippet(own, picture, { document: 'figures.tex' });
    expect(out).not.toMatch(SECRET);
    expect(out).toContain('T. NOTFOUND');
  }, 240_000);

  it('does not use the preamble of a hidden document', async () => {
    const r = await own.call('render_snippet', { latex: 'x', document: '.drafts/draft.tex' });
    expect(r).toEqual({ ok: false, content: [{ type: 'text', text: '.drafts/draft.tex is hidden or in a hidden folder, so a snippet cannot use its preamble; name another document.' }] });
  }, 240_000);

  it('under TeXforge’s MCP server’s rules reads as before', async () => {
    usual();
    const out = await snippet(mcp, peek(['.env', `${tmp}/outside.txt`, 'link-out.tex']));
    expect(out).toContain('R0. SEEN made-up-env-token-4417');
    expect(out).toContain('R1. SEEN made-up-outside-key-8853');
    // (and so the other ways the rules close can be seen to be ways)
    const found = await snippet(mcp, input(['.env', '../outside.txt', 'link-env', 'linked/shared']));
    for (let i = 0; i < 4; i++) expect(found).toContain(`I${i}. SEEN`);
    expect(await snippet(mcp, pictures(['.figs/secret.png', '../outside.png', 'link-out.png', 'linked/pic.png']))).toContain('"errors": []');
  }, 240_000);
});
