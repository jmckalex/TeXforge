// The MCP server end to end (docs/23-mcp.md): `tf mcp` started as a child process over stdio on
// a made-up project, as an assistant starts it. Typesetting, diagnostics, a page's picture,
// SyncTeX both ways, a TikZ snippet; paths confined to the project by real path (a link out
// included); a read outside refused when the project is not allowed it; nothing written into the
// project; the open tabs from the window's record, and a request to open a file; two servers on
// one fresh data folder with a session of the window's kind beside them, each format made once.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { developmentResources } from '@texforge/core';

import { DocSession } from '../src/mcp/doc-session.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TF = path.join(REPO, 'packages/cli/src/main.ts');
const MODERN = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

const MAIN = String.raw`\documentclass{article}
\usepackage{tikz}
\newcommand{\vect}[1]{\mathbf{#1}}
\begin{document}
\section{Start}\label{sec:start}
A first paragraph that refers to Section~\ref{sec:start} and cites \cite{knuth}.

\input{chapter}

A broken line: \undefinedthing here.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const CHAPTER = String.raw`\section{Chapter}\label{sec:chapter}
The chapter's own text, long enough to be found on the page by SyncTeX.
`;
const OUTSIDE_DOC = (secret: string): string => String.raw`\documentclass{article}
\begin{document}
\input{${secret}}
\end{document}
`;
const BIB = '@book{knuth,\n  author = {Donald E. Knuth},\n  title = {The {\\TeX}book},\n  year = {1984},\n  publisher = {Addison-Wesley}\n}\n';

let tmp = '';
let proj = '';
let outside = '';
let userData = '';
let dataDir = '';

class Client {
  readonly child: ChildProcessWithoutNullStreams;
  readonly stderr: string[] = [];
  readonly stray: string[] = [];
  #buf = '';
  #id = 0;
  readonly #waiting = new Map<number, (m: Record<string, unknown>) => void>();
  readonly exited: Promise<number | null>;

  constructor(env: Record<string, string> = {}, ud = userData, data = dataDir, project = proj) {
    this.child = spawn(process.execPath, ['--no-warnings', TF, 'mcp', '--project', project, '--user-data', ud], {
      stdio: 'pipe',
      env: { ...process.env, TEXFORGE_DATA_DIR: data, ...env },
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (d: string) => {
      this.#buf += d;
      for (let i = this.#buf.indexOf('\n'); i >= 0; i = this.#buf.indexOf('\n')) {
        const line = this.#buf.slice(0, i);
        this.#buf = this.#buf.slice(i + 1);
        let m: Record<string, unknown>;
        try {
          m = JSON.parse(line) as Record<string, unknown>;
        } catch {
          this.stray.push(line);
          continue;
        }
        const w = this.#waiting.get(m.id as number);
        if (w) {
          this.#waiting.delete(m.id as number);
          w(m);
        } else this.stray.push(line);
      }
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (d: string) => this.stderr.push(d));
    this.exited = new Promise((r) => this.child.on('exit', (code) => r(code)));
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = ++this.#id;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });
  }

  /** A tool's answer (current era): its content, and isError. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; json: Record<string, unknown>; image: Buffer | null; isError: boolean }> {
    const m = await this.request('tools/call', { name, arguments: args, _meta: MODERN });
    const r = m.result as { content: Array<{ type: string; text?: string; data?: string }>; isError?: boolean } | undefined;
    if (!r) throw new Error(`${name}: ${JSON.stringify(m.error)}`);
    const text = r.content.filter((c) => c.type === 'text').map((c) => c.text!).join('\n');
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}') as Record<string, unknown>;
    } catch {
      // plain text (read_file, errors)
    }
    const img = r.content.find((c) => c.type === 'image');
    return { text, json, image: img ? Buffer.from(img.data!, 'base64') : null, isError: r.isError === true };
  }

  async close(): Promise<number | null> {
    this.child.stdin.end();
    return this.exited;
  }
}

/** Every file of a folder with its size and time: what "nothing written" is checked against. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const st = fs.lstatSync(p);
      out.push(`${path.relative(dir, p)} ${st.size} ${st.mtimeMs}`);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}

let before: string[] = [];
let a: Client;

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-mcp-test-')));
  proj = path.join(tmp, 'proj');
  outside = path.join(tmp, 'outside');
  userData = path.join(tmp, 'user-data');
  dataDir = process.env.TEXFORGE_DATA_DIR ?? path.join(tmp, 'data');
  fs.mkdirSync(proj);
  fs.mkdirSync(outside);
  fs.mkdirSync(userData);
  fs.writeFileSync(path.join(proj, 'main.tex'), MAIN);
  fs.writeFileSync(path.join(proj, 'chapter.tex'), CHAPTER);
  fs.writeFileSync(path.join(proj, 'refs.bib'), BIB);
  fs.writeFileSync(path.join(outside, 'secret.tex'), 'Secret text from outside the project.\n');
  fs.writeFileSync(path.join(proj, 'reads-outside.tex'), OUTSIDE_DOC(path.join(outside, 'secret.tex')));
  fs.symlinkSync(path.join(outside, 'secret.tex'), path.join(proj, 'link.tex'));
  fs.symlinkSync(outside, path.join(proj, 'linked-folder'));
  // the project may not read outside itself: TeXforge asks, and nothing was granted
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, outsideFiles: 'ask' }));
  before = snapshot(proj);
  a = new Client();
}, 60_000);

afterAll(async () => {
  await a?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

describe('tf mcp over stdio', () => {
  test('the handshake era: initialize, then the 20 tools listed', async () => {
    const init = await a.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.result).toMatchObject({ protocolVersion: '2025-11-25', serverInfo: { name: 'texforge' }, capabilities: { tools: {} } });
    a.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const list = await a.request('tools/list');
    const tools = (list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(tools).toHaveLength(20);
    expect(tools).toContain('render_snippet');
  });

  test('without TeXforge’s window: the editing tools say why, and project_info says the files on disk are used', async () => {
    const e = await a.call('editor_state');
    expect(e.isError).toBe(true);
    expect(e.text).toMatch(/Not connected to TeXforge’s window/);
    expect((await a.call('edit_buffer', { file: 'main.tex', version: 1, edits: [{ old: 'a', new: 'b' }] })).isError).toBe(true);
    const info = await a.call('project_info');
    expect(info.json).toMatchObject({ window: { connected: false } });
  });

  test('typeset: settled, one page, the error counted; diagnostics with file, line and TeX’s context', async () => {
    const t = await a.call('typeset', { timeout_seconds: 300 });
    expect(t.isError).toBe(false);
    expect(t.json).toMatchObject({ document: 'main.tex', status: 'settled', pages: 1, errors: 1 });
    const d = await a.call('diagnostics', { severity: 'errors', log_tail_lines: 3, lint_file: 'chapter.tex' });
    const items = d.json.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ severity: 'error', file: 'main.tex', line: 10, message: 'Undefined control sequence' });
    expect(String(items[0]!.context)).toContain('\\undefinedthing');
    expect(typeof d.json.log_tail).toBe('string');
    expect(d.json.chktex).toMatchObject({ file: 'chapter.tex' });
  }, 300_000);

  test('page_image: a PNG of the page, and of a region', async () => {
    const p = await a.call('page_image', { page: 1, dpi: 50 });
    expect([...p.image!.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(p.image!.readUInt32BE(16)).toBe(Math.round((612 * 50) / 72));
    const r = await a.call('page_image', { page: 1, dpi: 144, region: { x: 72, y: 72, width: 144, height: 72 } });
    expect([r.image!.readUInt32BE(16), r.image!.readUInt32BE(20)]).toEqual([288, 144]);
    expect((await a.call('page_image', { page: 9 })).isError).toBe(true);
  });

  test('SyncTeX both ways: a line of the included file to its place, and back', async () => {
    const f = await a.call('source_to_page', { file: 'chapter.tex', line: 2 });
    const hit = (f.json.hits as Array<{ page: number; x: number; y: number; width: number; height: number }>)[0]!;
    expect(hit.page).toBe(1);
    const back = await a.call('page_to_source', { page: 1, x: hit.x + 5, y: hit.y + hit.height / 2 });
    expect(back.json).toMatchObject({ file: 'chapter.tex', line: 2 });
  });

  test('outline, labels and citations from the run and the sources', async () => {
    const o = await a.call('outline');
    expect((o.json.headings as Array<{ title: string }>).map((h) => h.title)).toEqual(['1 Start', '2 Chapter']);
    const l = await a.call('labels', { key: 'sec:start' });
    expect(l.json.labels).toEqual([{ key: 'sec:start', printed: '1', page: '1', kind: 'section', defined_at: [{ file: 'main.tex', line: 5 }], referenced_at: [{ file: 'main.tex', line: 6 }] }]);
    const c = await a.call('citations');
    expect(c.json.citations).toMatchObject([{ key: 'knuth', printed: '1', cited_at: [{ file: 'main.tex', line: 6 }], entry: { file: 'refs.bib', line: 1 } }]);
  });

  test('render_snippet: a TikZ picture with the document’s macros, cropped; an error in snippet lines', async () => {
    const s = await a.call('render_snippet', { latex: '\\begin{tikzpicture}\\draw[->] (0,0) -- (3,1) node[right] {$\\vect{v}$};\\end{tikzpicture}' });
    expect(s.isError).toBe(false);
    expect(s.json.errors).toEqual([]);
    const w = s.image!.readUInt32BE(16);
    const h = s.image!.readUInt32BE(20);
    // 3 cm by 1 cm at 150 dpi, and the label: cropped to the drawing, not a page
    expect(w).toBeGreaterThan(150);
    expect(w).toBeLessThan(400);
    expect(h).toBeLessThan(150);
    const bad = await a.call('render_snippet', { latex: 'fine\n\\nosuchmacro' });
    expect((bad.json.errors as Array<Record<string, unknown>>)[0]).toMatchObject({ snippet_line: 2, message: 'Undefined control sequence' });
  }, 120_000);

  test('paths are confined by real path: climbs, absolute paths and links out are refused', async () => {
    expect((await a.call('read_file', { path: 'chapter.tex', from_line: 2, to_line: 2 })).text).toContain('2  The chapter');
    for (const p of ['../outside/secret.tex', path.join(outside, 'secret.tex'), 'link.tex', 'linked-folder/secret.tex']) {
      const r = await a.call('read_file', { path: p });
      expect(r.isError, p).toBe(true);
      expect(r.text).toMatch(/leads out of the project|absolute/);
    }
    expect((await a.call('source_to_page', { file: 'link.tex', line: 1 })).isError).toBe(true);
    expect((await a.call('open_in_app', { file: '../outside/secret.tex' })).isError).toBe(true);
    const files = (await a.call('list_files')).json.files as Array<{ path: string }>;
    expect(files.map((f) => f.path).sort()).toEqual(['chapter.tex', 'main.tex', 'reads-outside.tex', 'refs.bib']);
    // a TeX installation file by name, read only
    const sty = await a.call('read_file', { tex_file: 'article.cls', to_line: 3 });
    expect(sty.isError).toBe(false);
    expect(sty.text).toMatch(/article\.cls: lines 1–3/);
  });

  test('a document reading outside the project is refused it, and told what it needs', async () => {
    const t = await a.call('typeset', { document: 'reads-outside.tex', timeout_seconds: 120 });
    expect(t.json.status).toBe('failed');
    const asked = t.json.needs_permission as Array<Record<string, unknown>>;
    expect(asked).toMatchObject([{ path: path.join(outside, 'secret.tex') }]);
    expect(String(asked[0]!.needs)).toContain('outside the project');
    const page = await a.call('page_image', { document: 'reads-outside.tex', page: 1 }).catch(() => null);
    // whatever was typeset, the secret's text is not in it
    expect(page === null || page.isError || !page.text.includes('Secret')).toBe(true);
  }, 180_000);

  test('the window’s tabs, from its record; a request to open a file at a line', async () => {
    const view = {
      version: 1,
      projects: {
        [proj]: { at: Date.now(), session: { tabs: [{ file: 'main.tex', anchor: 0, head: 0, top: 1 }, { file: 'chapter.tex', anchor: 0, head: 0, top: 1 }], active: 'chapter.tex', unsaved: ['main.tex'] } },
      },
    };
    fs.writeFileSync(path.join(userData, 'project-view.json'), JSON.stringify(view));
    // TeXforge "running": its single-instance lock names a live process here (the test's own)
    fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(userData, 'SingletonLock'));
    const t = await a.call('list_tabs');
    expect(t.json).toMatchObject({ texforge_running: true, tabs: [{ file: 'main.tex', shown: false, unsaved: true }, { file: 'chapter.tex', shown: true, unsaved: false }] });
    fs.unlinkSync(path.join(userData, 'SingletonLock'));
    expect((await a.call('list_tabs')).json).toMatchObject({ texforge_running: false, tabs: [{ file: 'main.tex', unsaved: false }, { file: 'chapter.tex' }] });

    // open_in_app: the app's command is started with the switches (here a stand-in that records them)
    const record = path.join(tmp, 'opened.json');
    const fake = path.join(tmp, 'fake-app.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)));\n`);
    const b = new Client({ TEXFORGE_MCP_APP: JSON.stringify([process.execPath, fake]) });
    const o = await b.call('open_in_app', { file: 'chapter.tex', line: 2 });
    expect(o.json).toMatchObject({ file: 'chapter.tex', line: 2, asked: true });
    await b.close();
    expect(JSON.parse(fs.readFileSync(record, 'utf8'))).toEqual([`--texforge-project=${proj}`, `--texforge-open=${path.join(proj, 'chapter.tex')}`, '--texforge-line=2']);
    expect((await a.call('open_in_app', { file: 'chapter.tex' })).text).toMatch(/does not know where TeXforge is/);
  }, 60_000);

  test('nothing but protocol on stdout; nothing written into the project', () => {
    expect(a.stray).toEqual([]);
    expect(snapshot(proj)).toEqual(before);
  });
});

describe('MCP support turned off in TeXforge’s settings', () => {
  const settingsOf = (ud: string, mcp: unknown): void => fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ version: 1, assistant: { mcp } }));
  const toolsOf = async (c: Client): Promise<string[]> => ((await c.request('tools/list', { _meta: MODERN })).result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);

  test('off when started: the handshake answered with why, no tools, every call refused, and no project opened (not even one that is not there)', async () => {
    const ud = fs.mkdtempSync(path.join(tmp, 'ud-off-'));
    settingsOf(ud, false);
    const c = new Client({}, ud, dataDir, path.join(tmp, 'no-such-project'));
    const init = await c.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.result).toMatchObject({ serverInfo: { name: 'texforge' }, instructions: expect.stringMatching(/MCP support is turned off in TeXforge’s settings/) });
    expect(await toolsOf(c)).toEqual([]);
    for (const name of ['project_info', 'typeset', 'open_in_app']) {
      const r = await c.call(name, name === 'open_in_app' ? { file: 'main.tex' } : {});
      expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/MCP support is turned off/) });
    }
    expect(await c.close()).toBe(0);
    expect(c.stderr.join('')).toMatch(/MCP support is turned off in TeXforge’s settings: no project opened/);
    expect(c.stray).toEqual([]);
  }, 60_000);

  test('turned off while running: refused from the next request on; on again, served again; a value that is not false leaves it on', async () => {
    const ud = fs.mkdtempSync(path.join(tmp, 'ud-later-'));
    settingsOf(ud, 'no');
    const c = new Client({}, ud);
    expect(await toolsOf(c)).toHaveLength(20);
    expect((await c.call('list_files')).isError).toBe(false);
    settingsOf(ud, false);
    expect(await toolsOf(c)).toEqual([]);
    expect(await c.call('list_files')).toMatchObject({ isError: true, text: expect.stringMatching(/turned off/) });
    settingsOf(ud, true);
    expect(await toolsOf(c)).toHaveLength(20);
    expect((await c.call('list_files')).isError).toBe(false);
    expect(await c.close()).toBe(0);
  }, 60_000);
});

describe('sharing the data folder', () => {
  test('two servers and a session of the window’s kind on a fresh data folder: all settle on one format, nothing half-written, no lock left', async () => {
    const fresh = path.join(tmp, 'fresh-data');
    const ud = path.join(tmp, 'ud2');
    fs.mkdirSync(ud);
    const resources = developmentResources({ ...process.env, TEXFORGE_DATA_DIR: fresh });
    const window = new DocSession({ root: proj, main: 'main.tex', engine: 'pdflatex', build: { shellEscape: 'restricted', bibliography: 'auto', date: 'today', figures: 'memory', nativePrograms: false }, resources, cacheDir: path.join(tmp, 'window-cache') });
    const servers = [new Client({}, ud, fresh), new Client({}, ud, fresh)];
    try {
      const [w, ...rest] = await Promise.all([
        window.rest(true, 300_000, new AbortController().signal),
        ...servers.map((s) => s.call('typeset', { timeout_seconds: 300 })),
        // a snippet asked for while its format is still being made: a run that began before its
        // text reached the session must not count
        servers[0]!.call('render_snippet', { latex: '\\fbox{snippet}', timeout_seconds: 300 }),
      ]);
      const snippet = rest.pop();
      expect(w).toBe('settled');
      expect((snippet as { json: Record<string, unknown> }).json).toMatchObject({ status: 'settled', errors: [] });
      for (const r of rest as Array<{ json: Record<string, unknown> }>) expect(r.json).toMatchObject({ status: 'settled', pages: 1 });
      const formats = fs.readdirSync(path.join(fresh, 'texmf-var', 'formats')).filter((f) => !f.startsWith('.'));
      const pdflatex = formats.filter((f) => fs.existsSync(path.join(fresh, 'texmf-var', 'formats', f, 'pdflatex.fmt')));
      expect(pdflatex).toHaveLength(1);
      // no half-written format left behind, and no lock
      expect(fs.readdirSync(path.join(fresh, 'texmf-var', 'formats')).filter((f) => f.startsWith('.'))).toEqual([]);
      expect(fs.existsSync(path.join(fresh, 'locks')) ? fs.readdirSync(path.join(fresh, 'locks')) : []).toEqual([]);
    } finally {
      window.dispose();
      for (const s of servers) await s.close();
    }
    expect(snapshot(proj)).toEqual(before);
  }, 400_000);
});
