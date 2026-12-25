// The tools on a paper in a subfolder of the opened folder (docs/23 §3; docs/03 "A document in a
// subfolder"): the folder that holds all of someone's papers is opened, and each paper lies in a
// folder of its own, typeset from there. Each tool that needs no window answers about such a paper
// as it does with the paper's own folder opened, with names from the opened folder, and holds
// nothing of the paper beside it. Through TeXforge's real MCP server, on made-up papers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createToolHost, serverCommand, type ToolHost } from '../src/main/ai/tool-host.ts';
import { encodePng } from '../src/mcp/png.ts';

const TF = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
type Paper = 'one' | 'two';
const WORD: Record<Paper, string> = { one: 'ONEWORD', two: 'TWOWORD' };
/** Each paper's section, in a folder of its own; a Korean name, stored as Mac programs store it. */
const SECTION = '방법'.normalize('NFD');

let tmp = '';
/** The opened folder that holds the papers, and the settings folder of its server. */
let top = '';
let userData = '';
/** A server on the opened folder (as the side bar starts it) and one on each paper's own folder. */
let opened: ToolHost;
let alone: Record<Paper, ToolHost>;

const file = (name: string, content: string | Uint8Array): void => {
  const at = path.join(top, name);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, content);
};

/** A paper's files: both papers have files of the same names, with other contents. */
function paper(x: Paper, [width, height]: [number, number]): void {
  const word = WORD[x];
  const at = `papers/${x}`;
  file(`${at}/main.tex`, `\\documentclass{article}\n\\usepackage{graphicx}\n\\input{macros}\n\\begin{document}\n\\section{Paper ${x}}\\label{sec:intro}\n\\paperword\\ cites \\cite{kim} and \\cite{shared}; see Section~\\ref{sec:method} and~\\ref{sec:shared}.\n\n\\input{sections/${SECTION}}\n\n\\input{../../shared/common}\n\n\\includegraphics{figure}\n\n\\bibliographystyle{plain}\n\\bibliography{refs,../../shared/refs}\n\\end{document}\n`);
  file(`${at}/macros.tex`, `\\def\\paperword{${word}}\n`);
  file(`${at}/sections/${SECTION}.tex`, `\\section{Method}\\label{sec:method}\nThe method of ${word} refers to Section~\\ref{sec:intro} and to \\ref{gone:${x}}.\n\n\\undefined${x}\n`);
  file(`${at}/refs.bib`, `@article{kim, author={Kim, Ann}, title={Study of ${word}}, journal={J}, year={2001}}\n`);
  file(`${at}/figure.png`, encodePng({ width, height, data: new Uint8Array(width * height * 3) }));
  file(`${at}/beside.txt`, `beside ${word}\n`);
  file(`${at}/.hidden.txt`, `hidden ${word}\n`);
}

/** Which document the window showed last, as TeXforge remembers it. */
const windowShows = (x: Paper): void => fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ projectMain: { [top]: `papers/${x}/main.tex` } }));

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-pap-')));
  top = path.join(tmp, 'all');
  userData = path.join(tmp, 'user-data');
  fs.mkdirSync(userData);
  paper('one', [60, 30]);
  paper('two', [30, 60]);
  file('shared/common.tex', '\\section{Shared}\\label{sec:shared}\nWords that both papers share.\n');
  file('shared/refs.bib', '@book{shared, author={Lee, Bo}, title={A shared book}, publisher={P}, year={2002}}\n');
  // a third paper, whose own package needs LuaLaTeX
  file('papers/lua/needs.sty', '\\ProvidesPackage{needs}\n\\directlua{}\n');
  file('papers/lua/main.tex', '\\documentclass{article}\n\\usepackage{needs}\n\\begin{document}\nx\n\\end{document}\n');
  // another document of the first paper: it names a bibliography from the opened folder, one that
  // the paper has too, and one outside the opened folder through a link
  file('papers/one/from-top.tex', '\\documentclass{article}\n\\begin{document}\n\\cite{shared} \\cite{pref} \\cite{far}\n\\bibliographystyle{plain}\n\\bibliography{shared/refs,shared/pref,linked}\n\\end{document}\n');
  file('shared/pref.bib', '@article{pref, author={Park, Min}, title={Of the opened folder}, journal={J}, year={2003}}\n');
  file('papers/one/shared/pref.bib', '@article{pref, author={Park, Min}, title={Of the paper}, journal={J}, year={2003}}\n');
  file('../library.bib', '@article{far, author={Choi, Su}, title={Far away}, journal={J}, year={2004}}\n');
  fs.symlinkSync('../../../library.bib', path.join(top, 'papers/one/linked.bib'));
  const host = (root: string, settings: string, own: boolean): ToolHost =>
    createToolHost({
      command: () => serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root, ticket: 'ab'.repeat(32), env: { ...process.env, HOME: path.join(tmp, 'home'), TEXFORGE_USER_DATA: settings }, own }),
      client: { name: 'AI side bar', version: 'test' },
      log: () => undefined,
    });
  opened = host(top, userData, true);
  alone = { one: host(path.join(top, 'papers/one'), path.join(tmp, 'none'), false), two: host(path.join(top, 'papers/two'), path.join(tmp, 'none'), false) };
});

afterAll(async () => {
  const all = [opened, alone?.one, alone?.two].filter(Boolean);
  for (const h of all) h.close();
  for (const h of all) await h.ended();
  fs.rmSync(tmp, { recursive: true, force: true });
});

interface Answer {
  ok: boolean;
  text: string;
  pictures: string[];
}

async function call(h: ToolHost, name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  const r = await h.call(name, args);
  return { ok: r.ok, text: r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n'), pictures: r.content.flatMap((c) => (c.type === 'image' ? [c.data] : [])) };
}

/** An answer with the two ways of naming a paper's files made one, and what changes from run to run left out. */
function same(a: Answer, x: Paper): Answer {
  const text = a.text
    .replaceAll(`papers/${x}/`, '')
    .replaceAll(`${top}/shared/`, 'shared/')
    .replaceAll('../../shared/', 'shared/')
    .replace(/\s*"(seconds|files_changed_since_last_time)": [\d.]+,?/g, '');
  return { ...a, text };
}

/** Without what only the opened folder lets a tool say: where in a shared file a heading or label stands. */
function withoutShared(a: Answer): Answer {
  const o = JSON.parse(a.text) as { headings?: Array<{ file?: string; line?: number }>; labels?: Array<{ defined_at: Array<{ file: string }> }> };
  for (const h of o.headings ?? []) {
    if (h.file?.startsWith('shared/')) {
      delete h.file;
      delete h.line;
    }
  }
  for (const l of o.labels ?? []) l.defined_at = l.defined_at.filter((d) => !d.file.startsWith('shared/'));
  return { ...a, text: JSON.stringify(o) };
}

/** Without whether the run was seen to end: now and then a snippet's is not, its page drawn all the same (“timeout” after 120 s), and that is not what is compared here. */
function withoutStatus(a: Answer): Answer {
  return { ...a, text: a.text.replace(/\s*"(status|meaning)": "[^"]*",?/g, '') };
}

describe.each(['one', 'two'] as const)('paper %s in a folder of the opened one', (x) => {
  const main = `papers/${x}/main.tex`;
  const nothingOfTheOther = new RegExp(x === 'one' ? `${WORD.two}|papers/two` : `${WORD.one}|papers/one`);
  /** The tool's answer for the paper, on both servers: named and as the window's document. */
  async function both(name: string, args: Record<string, unknown>, aloneArgs = args, read: (a: Answer) => Answer = (a) => a): Promise<Answer> {
    const b = read(same(await call(alone[x], name, aloneArgs), x));
    for (const named of [true, false]) {
      const raw = await call(opened, name, named ? { ...args, document: main } : args);
      const a = read(same(raw, x));
      expect.soft(a, `${name}${named ? ', the document named' : ''}`).toEqual(b);
      expect.soft(raw.text, `${name} and the other paper`).not.toMatch(nothingOfTheOther);
    }
    return b;
  }

  it('typesets it, and tells of its errors, pages and places, as its own folder does', async () => {
    windowShows(x);
    const typeset = await both('typeset', {});
    expect(typeset.text).toContain('"pages": 1');
    const section = `sections/${SECTION}.tex`;
    const problems = await both('diagnostics', { lint_file: `papers/${x}/${section}` }, { lint_file: section });
    expect(problems.text).toContain(`"file": "${section}"`);
    expect((await both('page_image', { page: 1 })).pictures).toHaveLength(1);
    const places = await both('source_to_page', { file: `papers/${x}/${section}`, line: 2 }, { file: section, line: 2 });
    const hit = (JSON.parse(places.text) as { hits: Array<{ x: number; y: number; height: number }> }).hits[0]!;
    const source = await both('page_to_source', { page: 1, x: hit.x + 2, y: hit.y + hit.height / 2 });
    expect(source.text).toContain(`"file": "${section}"`);
    // the names are from the opened folder
    expect((await call(opened, 'diagnostics', { document: main })).text).toContain(`"file": "papers/${x}/${section}"`);
    expect((await call(opened, 'diagnostics', { log_tail_lines: 400 })).text).not.toMatch(nothingOfTheOther);
  }, 600_000);

  it('gives its outline, labels and citations, its own .bib and the shared one', async () => {
    windowShows(x);
    expect((await both('outline', {}, {}, withoutShared)).text).toContain('Shared');
    expect((await call(opened, 'outline', { document: main })).text).toMatch(new RegExp(`"title": "3 Shared",[^}]*"file": "shared/common\\.tex"`));
    await both('labels', {}, {}, withoutShared);
    const labels = await call(opened, 'labels', { key: 'sec:shared' });
    expect(labels.text).toMatch(/"defined_at": \[\s*\{\s*"file": "shared\/common\.tex"/);
    const cited = await both('citations', {});
    expect(cited.text).toContain(`Study of ${WORD[x]}`);
    expect(cited.text).toContain('A shared book');
    expect(cited.text).not.toContain('"missing": true');
    expect((await call(opened, 'citations')).text).toContain(`"file": "papers/${x}/refs.bib"`);
  }, 600_000);

  it('tries out LaTeX with its preamble, its macros and its picture', async () => {
    windowShows(x);
    const latex = { latex: '\\input{macros}\\paperword{} \\includegraphics{figure}' };
    const drawn = await both('render_snippet', latex, latex, withoutStatus);
    expect(drawn.text).toContain('"errors": []');
    expect(drawn.pictures).toHaveLength(1);
    // the side bar's own rules hold here too: a file beside the paper is read, a hidden one not
    const peek = (f: string, i: number): string => `\\openin\\f=${f} \\ifeof\\f\\errmessage{R${i}. NOTFOUND}\\else\\readline\\f to\\x\\errmessage{R${i}. SEEN \\x}\\fi`;
    const read = await call(opened, 'render_snippet', { latex: `\\newread\\f ${['beside.txt', '.hidden.txt'].map(peek).join(' ')}` });
    expect(read.text).toContain(`R0. SEEN beside ${WORD[x]}`);
    expect(read.text).toContain('R1. NOTFOUND');
  }, 600_000);

  it('lists and reads its files by names from the opened folder', async () => {
    windowShows(x);
    const info = JSON.parse((await call(opened, 'project_info')).text) as { main: string; engine: string; documents: string[] };
    const own = JSON.parse((await call(alone[x], 'project_info')).text) as { main: string; engine: string };
    expect([info.main, info.engine]).toEqual([main, own.engine]);
    expect(own.main).toBe('main.tex');
    const listed = (a: Answer): Answer => ({ ...a, text: a.text.replace(/\s*"size": \d+,?/g, '') });
    const b = listed(await call(alone[x], 'list_files'));
    const a = listed(same(await call(opened, 'list_files', { folder: `papers/${x}` }), x));
    expect(a).toEqual(b);
    const read = same(await call(opened, 'read_file', { path: `papers/${x}/sections/${SECTION}.tex` }), x);
    expect(read).toEqual(await call(alone[x], 'read_file', { path: `sections/${SECTION}.tex` }));
    expect((await call(opened, 'read_file', { path: 'shared/common.tex' })).text).toContain('Words that both papers share.');
    const docs = await call(opened, 'package_docs', { package: 'graphicx' });
    expect(docs).toEqual(await call(alone[x], 'package_docs', { package: 'graphicx' }));
  }, 600_000);
});

it('looks a name the document gives up from the paper’s folder first, then from the opened one', async () => {
  windowShows('one');
  const r = await call(opened, 'citations', { document: 'papers/one/from-top.tex' });
  const list = (JSON.parse(r.text) as { citations: Array<{ key: string; entry: { file: string } | null }> }).citations;
  expect(list.map((c) => [c.key, c.entry?.file])).toEqual([['far', 'papers/one/linked.bib'], ['pref', 'papers/one/shared/pref.bib'], ['shared', 'shared/refs.bib']]);
}, 120_000);

it('takes the engine a paper’s own packages need, also for a paper that is not the window’s document', async () => {
  windowShows('one');
  const r = await call(opened, 'typeset', { document: 'papers/lua/main.tex', timeout_seconds: 1 });
  expect(r.text).toContain('"engine": "lualatex"');
}, 120_000);
