// render_snippet's session and its wait (docs/23-mcp.md §3a): the run that answers a call is
// heard also when it ends before the server looks up from the disk, the next snippet of a document
// is typeset in the session there is, and each answer is about its own text and the files as they
// are. TeXforge's tools, in this process, on made-up papers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { developmentResources, PaperSession } from '@texforge/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DocSession, REST_GRACE_MS } from '../src/mcp/doc-session.ts';
import { makeTools } from '../src/mcp/tools.ts';
import { Workspace } from '../src/mcp/workspace.ts';

/** Far above what a busy Mac needs for a call, and far below the 120 seconds a lost run costs. */
const LIMIT_S = 30;
const TEST = { timeout: 120_000 };

let tmp = '';
const open: Workspace[] = [];
/** The main file of every snippet session opened so far. */
const opened: string[] = [];

const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const paper = (preamble = '', top = ''): string => `${top}\\documentclass{article}\n${preamble}\\begin{document}\nx\n\\end{document}\n`;

interface Answer {
  status: string;
  pages: number;
  errors: Array<{ message: string; severity: string; snippet_line?: number }>;
  note?: string;
  /** The picture's width in whole centimetres at 150 dpi (a rule of that width was drawn), or null without a picture. */
  cm: number | null;
}

/** A project folder under `tmp`, its server's workspace and its render_snippet. */
async function server(name: string, resources = developmentResources(), own = true): Promise<{ root: string; userData: string; ws: Workspace; snippet: (latex: string, args?: Record<string, unknown>, signal?: AbortSignal) => Promise<Answer> }> {
  const root = path.join(tmp, name);
  const userData = path.join(tmp, `${name}-user-data`);
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(userData);
  const ws = await Workspace.open({ root, userData, dataDir: process.env.TEXFORGE_DATA_DIR!, resources, log: () => undefined });
  open.push(ws);
  const tool = makeTools(ws, { appCommand: null, chktex: { dir: null, workerFile: null }, own }).find((t) => t.name === 'render_snippet')!;
  const snippet = async (latex: string, args: Record<string, unknown> = {}, signal = new AbortController().signal): Promise<Answer> => {
    const r = await tool.run({ latex, timeout_seconds: LIMIT_S, ...args }, { signal });
    const text = r.content.find((c) => c.type === 'text') as { text: string };
    const image = r.content.find((c) => c.type === 'image') as { data: string } | undefined;
    // the picture is cropped to the rule with 8 pixels of white each side; 1 cm is 59 pixels
    const width = image ? Buffer.from(image.data, 'base64').readUInt32BE(16) : null;
    return { ...(JSON.parse(text.text) as Omit<Answer, 'cm'>), cm: width === null ? null : Math.round((width - 16) / 59.06) };
  };
  return { root, userData, ws, snippet };
}

const rule = (cm: number): string => `\\rule{${cm}cm}{2mm}`;
const drawn = (cm: number): object => ({ status: 'settled', errors: [], cm });
/** The sessions opened by `f`. */
async function sessionsOf(f: () => Promise<unknown>): Promise<number> {
  const before = opened.length;
  await f();
  return opened.length - before;
}

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-snip-')));
  const receive = PaperSession.prototype.receive;
  vi.spyOn(PaperSession.prototype, 'receive').mockImplementation(function (this: PaperSession<never>, m) {
    if (m.type === 'open' && m.main.includes('texforge-mcp-snippet')) opened.push(m.main);
    receive.call(this, m);
  });
});

afterAll(() => {
  for (const ws of open) ws.close();
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('the wait for a snippet’s run', () => {
  it('ends for a run that is over before anyone listens for it', TEST, async () => {
    const s = await server('slow-disk');
    write(path.join(s.root, 'main.tex'), paper());
    // the wait begun so late that the run has ended: a warm session typesets a snippet in a few
    // hundredths of a second, and a look at a folder of many papers takes longer than that
    const rest = DocSession.prototype.rest;
    vi.spyOn(DocSession.prototype, 'rest').mockImplementation(async function (this: DocSession, ...args: Parameters<typeof rest>) {
      await vi.waitFor(() => expect(this.busy).toBe(false), { timeout: 20_000, interval: 10 });
      return rest.apply(this, args);
    });
    try {
      expect(await s.snippet(rule(1))).toMatchObject(drawn(1));
      expect(await s.snippet(rule(3))).toMatchObject(drawn(3));
    } finally {
      vi.mocked(DocSession.prototype.rest).mockRestore();
    }
  });
  it('is not ended by a run that did not have the snippet yet, however late the session takes it up', TEST, async () => {
    const s = await server('late');
    // (a LuaTeX session boots before it takes up the text it was sent: that run finds no file)
    write(path.join(s.root, 'main.tex'), paper('', '% !TeX program = lualatex\n'));
    // the session's first steps held further apart than a run's end is watched for the next run
    const soon = setImmediate;
    let held = 12;
    vi.stubGlobal('setImmediate', (f: () => void) => (held-- > 0 ? setTimeout(f, 2 * REST_GRACE_MS) : soon(f)));
    try {
      expect(await s.snippet(rule(1))).toMatchObject(drawn(1));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the snippet’s session', () => {
  let s: Awaited<ReturnType<typeof server>>;

  beforeAll(async () => {
    s = await server('one');
    write(path.join(s.root, 'main.tex'), paper('\\def\\mine{1cm}\n'));
    write(path.join(s.root, 'other.tex'), paper('\\def\\mine{5cm}\n'));
    write(path.join(s.root, '논문/main.tex'), paper('\\def\\mine{3cm}\n'));
  });

  it('takes the next snippet of the document, and each answer is about its own', TEST, async () => {
    expect(await sessionsOf(async () => expect(await s.snippet(rule(1))).toMatchObject(drawn(1)))).toBe(1);
    expect(
      await sessionsOf(async () => {
        expect(await s.snippet(rule(3))).toMatchObject(drawn(3));
        // the same again, and again after it
        expect(await s.snippet(rule(3))).toMatchObject(drawn(3));
        expect(await s.snippet(rule(3))).toMatchObject(drawn(3));
        expect(await s.snippet(rule(5), { dpi: 150 })).toMatchObject(drawn(5));
      }),
    ).toBe(0);
  });

  it('keeps nothing of a snippet before: not its errors, its page or its labels', TEST, async () => {
    const bad = await s.snippet(`${rule(1)}\n\\nosuchmacro`);
    expect(bad).toMatchObject({ status: 'settled', cm: 1 });
    expect(bad.errors).toMatchObject([{ message: 'Undefined control sequence', snippet_line: 2 }]);
    expect(await s.snippet(rule(3))).toMatchObject(drawn(3));
    // a run that stops before its first page: no picture, not the one before's
    const stopped = await s.snippet('\\input{no-such-file}');
    expect(stopped).toMatchObject({ status: 'failed', pages: 0, cm: null, note: 'Nothing was typeset.' });
    expect(stopped.errors.length).toBeGreaterThan(0);
    // the same again, and then a good one
    expect(await s.snippet('\\input{no-such-file}')).toMatchObject({ status: 'failed', pages: 0, cm: null });
    expect(await s.snippet(rule(5))).toMatchObject(drawn(5));
    // two pages, then one
    expect(await s.snippet(`${rule(1)}\\newpage ${rule(3)}`)).toMatchObject({ status: 'settled', pages: 2, cm: 1 });
    expect(await s.snippet(rule(3))).toMatchObject({ ...drawn(3), pages: 1 });
    // a run that stops after its first page: that page, and no second one of the text before
    expect(await s.snippet(`${rule(1)}\\newpage ${rule(3)}`)).toMatchObject({ status: 'settled', pages: 2 });
    expect(await s.snippet(`${rule(5)}\\newpage \\input{no-such-file}`)).toMatchObject({ status: 'failed', pages: 1, cm: 5 });
    // a label of the snippet before is not defined for this one (its .aux is still there at first)
    const known = '\\makeatletter\\@ifundefined{r@mine}{\\rule{1cm}{2mm}}{\\rule{5cm}{2mm}}';
    expect(await s.snippet(`\\begin{equation}\\label{mine}x\\end{equation}`)).toMatchObject({ status: 'settled', errors: [] });
    expect(await s.snippet(known)).toMatchObject(drawn(1));
  });

  it('writes a file of the snippet’s anew each time, under any name', TEST, async () => {
    const file = (name: string, cm: number): string => `\\begin{filecontents*}{${name}}\n\\def\\len{${cm}cm}\n\\end{filecontents*}\n\\input{${name}}\\rule{\\len}{2mm}`;
    for (const name of ['length.tex', '\\jobname.def']) {
      expect(await s.snippet(file(name, 1))).toMatchObject({ status: 'settled', cm: 1 });
      expect(await s.snippet(file(name, 3))).toMatchObject({ status: 'settled', cm: 3 });
    }
    expect(await s.snippet('\\input{length}')).toMatchObject({ status: 'failed', cm: null });
    // nor does the next one find a file with the ending of LaTeX's own
    expect(await s.snippet(`\\newwrite\\w\\immediate\\openout\\w=notes.aux \\immediate\\write\\w{x}\\immediate\\closeout\\w ${rule(1)}`)).toMatchObject(drawn(1));
    expect(await s.snippet(`\\IfFileExists{notes.aux}{\\errmessage{HELD}}{}${rule(3)}`)).toMatchObject(drawn(3));
    // and without such a file the session is kept again
    expect(await s.snippet(rule(1))).toMatchObject(drawn(1));
    expect(await sessionsOf(() => s.snippet(rule(5)))).toBe(0);
  });

  it('answers each of several calls made at once about its own snippet', TEST, async () => {
    const marked = (cm: number): string => `${rule(cm)}\\errmessage{MARK${cm}}`;
    const check = (a: Answer, cm: number): void => {
      expect(a).toMatchObject({ status: 'settled', cm });
      expect(a.errors.map((e) => e.message).join()).toContain(`MARK${cm}`);
      expect(a.errors).toHaveLength(1);
    };
    // the first is typesetting when the others come
    const first = s.snippet(marked(1));
    await new Promise((r) => setTimeout(r, 20));
    const all = await Promise.all([first, s.snippet(marked(3)), s.snippet(marked(5)), s.snippet(marked(5))]);
    [1, 3, 5, 5].forEach((cm, i) => check(all[i]!, cm));
    // and at once for a document that has no session yet
    const fresh = await Promise.all([1, 3].map((cm) => s.snippet(marked(cm), { document: 'other.tex' })));
    [1, 3].forEach((cm, i) => check(fresh[i]!, cm));
  });

  it('is not the one for another document, engine or setting', TEST, async () => {
    const mine = '\\rule{\\mine}{2mm}';
    expect(await s.snippet(mine)).toMatchObject(drawn(1));
    for (const [document, cm] of [['other.tex', 5], ['논문/main.tex', 3], ['main.tex', 1]] as const) {
      expect(await sessionsOf(async () => expect(await s.snippet(mine, { document })).toMatchObject(drawn(cm))), document).toBe(1);
    }
    write(path.join(s.userData, 'settings.json'), JSON.stringify({ outsideFiles: 'ask' }));
    expect(await sessionsOf(() => s.snippet(mine))).toBe(1);
    write(path.join(s.root, '.texforge.toml'), '[build]\nshell-escape = "off"\n');
    expect(await sessionsOf(() => s.snippet(mine))).toBe(1);
    fs.rmSync(path.join(s.root, '.texforge.toml'));
    fs.rmSync(path.join(s.userData, 'settings.json'));
  });

  it('is kept for the other engines too', TEST, async () => {
    for (const [name, program] of [['lua.tex', 'lualatex'], ['xe.tex', 'xelatex'], ['dvi.tex', 'latex']] as const) {
      write(path.join(s.root, name), paper('', `% !TeX program = ${program}\n`));
      expect(await s.snippet(rule(1), { document: name }), program).toMatchObject(drawn(1));
      expect(await sessionsOf(async () => expect(await s.snippet(rule(3), { document: name }), program).toMatchObject(drawn(3))), program).toBe(0);
    }
  });

  it('sees the files as they are now, and new ones', TEST, async () => {
    // (a Korean name, stored as Mac programs store it)
    const name = '길이'.normalize('NFD');
    const length = (cm: number): void => write(path.join(s.root, `${name}.tex`), `\\def\\len{${cm}cm}\n`);
    const latex = `\\input{${name}}\\IfFileExists{new.tex}{\\rule{5cm}{2mm}}{\\rule{\\len}{2mm}}`;
    length(1);
    expect(await s.snippet(latex)).toMatchObject(drawn(1));
    expect(
      await sessionsOf(async () => {
        length(3);
        expect(await s.snippet(latex)).toMatchObject(drawn(3));
        // changed while the call goes on: answered, about the one or the other
        const during = s.snippet(`${latex} `);
        length(1);
        expect(await during).toMatchObject({ status: 'settled', errors: [] });
        expect(await s.snippet(latex)).toMatchObject(drawn(1));
        write(path.join(s.root, 'new.tex'), '');
        expect(await s.snippet(latex)).toMatchObject(drawn(5));
        fs.rmSync(path.join(s.root, 'new.tex'));
        expect(await s.snippet(latex)).toMatchObject(drawn(1));
      }),
    ).toBe(0);
  });

  it('keeps from a warm session what the rules keep from a new one', TEST, async () => {
    // (the side bar's own rules hold here: a file read before is judged again as it is now)
    const secret = path.join(tmp, 'outside.txt');
    write(secret, 'made-up-outside-key-5521\n');
    write(path.join(s.root, '.env'), 'made-up-env-token-5522\n');
    const notes = path.join(s.root, 'notes.txt');
    write(notes, 'made-up-notes-5523\n');
    const peek = '\\newread\\f \\openin\\f=notes.txt \\ifeof\\f\\errmessage{NOTFOUND}\\else\\readline\\f to\\x\\errmessage{SEEN \\x}\\fi';
    const said = async (latex: string): Promise<string> => (await s.snippet(latex)).errors.map((e) => e.message).join();
    expect(await said(peek)).toContain('SEEN made-up-notes-5523');
    expect(
      await sessionsOf(async () => {
        for (const to of ['.env', secret]) {
          fs.rmSync(notes);
          fs.symlinkSync(to, notes);
          expect(await said(peek), to).toBe('NOTFOUND');
          // and in another text
          expect(await said(`${peek} `), to).toBe('NOTFOUND');
          fs.rmSync(notes);
          write(notes, 'made-up-notes-5523\n');
          expect(await said(peek)).toContain('SEEN made-up-notes-5523');
        }
      }),
    ).toBe(0);
  });

  it('sees a file outside the opened folder as it is now', TEST, async () => {
    // (without the side bar's own rules, which keep such a file from a snippet)
    const shared = path.join(tmp, 'shared-length.tex');
    write(shared, '\\def\\len{1cm}\n');
    const out = await server('outside', developmentResources(), false);
    write(path.join(out.root, 'main.tex'), paper());
    const latex = '\\input{../shared-length}\\rule{\\len}{2mm}';
    expect(await out.snippet(latex)).toMatchObject(drawn(1));
    write(shared, '\\def\\len{3cm}\n');
    expect(await out.snippet(latex)).toMatchObject(drawn(3));
  });

  it('is not kept when it could not be opened', TEST, async () => {
    const broken = await server('broken', { ...developmentResources(), engineDir: path.join(tmp, 'no-engine') });
    write(path.join(broken.root, 'main.tex'), paper());
    const fail = async (): Promise<void> => expect(await broken.snippet(rule(1))).toMatchObject({ status: 'failed', pages: 0, cm: null });
    expect(await sessionsOf(fail)).toBe(1);
    expect(await sessionsOf(fail)).toBe(1);
  });

  it('stops waiting at once when the call is stopped, and typesets the next', TEST, async () => {
    // a snippet whose run does not end
    const stop = new AbortController();
    const waiting = new AbortController();
    const endless = s.snippet('\\loop\\relax\\iftrue\\repeat', {}, stop.signal);
    const behind = s.snippet(rule(3), {}, waiting.signal);
    await new Promise((r) => setTimeout(r, 1000));
    const t0 = performance.now();
    waiting.abort();
    expect(await behind).toMatchObject({ status: 'cancelled' });
    stop.abort();
    expect(await endless).toMatchObject({ status: 'cancelled' });
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(await s.snippet(rule(5))).toMatchObject(drawn(5));
  });
});

describe('a project of more files than its listing takes in', () => {
  it('has the snippet see them as they are, and answer soon', TEST, async () => {
    const s = await server('many');
    for (let i = 0; i < 5100; i++) write(path.join(s.root, `a/${i % 100}/${i}.txt`), '');
    // (listed breadth first and by name: the paper's files come after the others)
    write(path.join(s.root, 'z/paper/main.tex'), paper('\\input{length}\n'));
    write(path.join(s.root, 'z/paper/length.tex'), '\\def\\len{1cm}\n');
    write(path.join(s.root, 'z/common.tex'), '\\def\\wide{3cm}\n');
    const at = { document: 'z/paper/main.tex' };
    const latex = '\\input{../common}\\rule{\\len}{2mm}\\rule{\\wide}{2mm}';
    expect(await s.snippet(latex, at)).toMatchObject(drawn(4));
    expect((await s.ws.files()).map((f) => f.path)).not.toContain('z/paper/length.tex');
    write(path.join(s.root, 'z/paper/length.tex'), '\\def\\len{3cm}\n');
    expect(await s.snippet(latex, at)).toMatchObject(drawn(6));
    write(path.join(s.root, 'z/common.tex'), '\\def\\wide{5cm}\n');
    expect(await s.snippet(latex, at)).toMatchObject(drawn(8));
  });
});

describe('a session’s wait', () => {
  const build = { shellEscape: 'restricted', bibliography: 'auto', date: 'today', figures: 'memory', nativePrograms: false } as const;
  const bytes = (body: string): Uint8Array => new TextEncoder().encode(`\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`);
  const never = new AbortController().signal;
  let root = '';
  let doc: DocSession;

  beforeAll(async () => {
    root = path.join(tmp, 'wait');
    write(path.join(root, 'main.tex'), paper());
    doc = new DocSession({ root, main: 'main.tex', engine: 'pdflatex', build, resources: developmentResources(), cacheDir: path.join(tmp, 'wait-cache') });
    await doc.rest(false, 60_000, never);
  }, 90_000);

  afterAll(() => doc?.dispose());

  const over = (since: number): Promise<void> => vi.waitFor(() => expect([doc.status?.phase, doc.status!.epoch > since]).toEqual(['settled', true]), { timeout: 30_000, interval: 10 });

  it('hears a run that ended before anyone listened, and not the run before the change', TEST, async () => {
    let since = doc.epoch;
    doc.session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, text: bytes('one') }] });
    await over(since);
    expect(await doc.rest(true, LIMIT_S * 1000, never, since)).toBe('settled');
    // at the time limit too: the run has ended
    expect(await doc.rest(true, 50, never, since)).toBe('settled');
    since = doc.epoch;
    doc.session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 2, text: bytes('two\\newpage two') }] });
    expect(await doc.rest(true, LIMIT_S * 1000, never, since)).toBe('settled');
    expect(doc.pageCount).toBe(2);
  });

  it('takes a change from disk that is queued and not begun for one to wait for', TEST, async () => {
    doc.session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 3, deleted: true }] });
    const other = new DocSession({ root, main: 'main.tex', engine: 'pdflatex', build, resources: developmentResources(), cacheDir: path.join(tmp, 'wait-cache') });
    try {
      expect(await other.rest(false, 60_000, never)).toBe('settled');
      expect(other.pageCount).toBe(1);
      fs.writeFileSync(path.join(root, 'main.tex'), bytes('one\\newpage two\\newpage three'));
      // two calls at once: the first finds the change, the second finds it found
      expect(other.filesChanged(['main.tex'])).toBeGreaterThan(0);
      expect(await other.rest(false, LIMIT_S * 1000, never)).toBe('settled');
      expect(other.pageCount).toBe(3);
    } finally {
      other.dispose();
      fs.writeFileSync(path.join(root, 'main.tex'), paper());
    }
  });
});
