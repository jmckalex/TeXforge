// The table session (core table/, docs/25 §5.1–5.2) over a TeX session of a made-up paper, with
// pdfLaTeX, LuaLaTeX, XeLaTeX and LaTeX by dvips:
//
// - the table's box is shipped as a page of its own, the table's size, and its SyncTeX comes back
//   with the result: the alignment's rows and slots are what packages/tables predicts, the table's
//   top left corner at the page's (0, 0), the page's size the table's;
// - an edit of the candidate typesets from the checkpoint before the table and gives the page a
//   whole run of the edited paper gives (pixels);
// - an error keeps the last good page (invalidated), its line in the candidate; packages the
//   candidate asks for are loaded before \begin{document};
// - the main window's changes: before the table (typeset again), in it (table-link changed),
//   deleting it (gone);
// - a longtable's pages are the paper's own, from its first to its last.
//
// LuaLaTeX holds the LuaTeX test lock. XeLaTeX and the latex route are skipped without their engines.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName, Page, PdfObject, SessionMessage, TableLink, TableResult } from '@texforge/protocol';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { createTableSession, type TableSession } from '../../src/table/index.ts';
import type { RegionSessionOptions } from '../../src/region/session.ts';
import { bundleDoc, openSession, pageText, pixmap, same } from './session-driver.ts';
import { enginePreviews, engineHandsDvi } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { dvipsUnavailable } from '../../src/dvips/index.ts';
import type { DvipsFactory } from '../../src/session/dvips-route.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import { nativeDvips, nativeDvipsAvailable } from './native-dvips.ts';
import * as mupdf from 'mupdf';
import { alignmentsAt, gridOf, matchShape, parseSynctex, parseTable, predictShape } from '../../../tables/src/index.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-table-'));
const base = defaultResources();
const haveXe = fs.existsSync(path.join(base.engineDir, 'tfxetex.wasm')) && enginePreviews(base.engineDir, 'xetex');
const handsDvi = fs.existsSync(path.join(base.engineDir, 'tfpdftex.wasm')) && engineHandsDvi(base.engineDir);
const haveConverter = (process.env.TEXFORGE_DVIPS_TEST !== 'native' && dvipsUnavailable(base) === null) || nativeDvipsAvailable();
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

export const PAPER = String.raw`\documentclass{article}
\usepackage{booktabs}
\begin{document}
\section{One}\label{sec:one}
Some text before the table.
\begin{table}[ht]
\centering
\begin{tabular}{lrr}
\toprule
Name & Alpha & Beta \\
\midrule
x & 1.5 & 2 \\
y & 10 & 20.25 \\
\bottomrule
\end{tabular}
\caption{Results}\label{tab:r}
\end{table}
Text after the table.
\end{document}
`;

/** The n-th table float's range (from 1), or the n-th longtable's, with its table's place. */
function range(text: string, n = 1, env = 'tabular'): { from: number; to: number; text: string; place: { from: number; to: number; env: string } } {
  const outer = env === 'longtable' ? 'longtable' : 'table';
  let at = -1;
  for (let k = 0; k < n; k++) at = text.indexOf(`\\begin{${outer}}`, at + 1);
  const to = text.indexOf(`\\end{${outer}}`, at) + `\\end{${outer}}`.length;
  const t = text.slice(at, to);
  const b = t.indexOf(`\\begin{${env}}`);
  const e = t.indexOf(`\\end{${env}}`) + `\\end{${env}}`.length;
  return { from: at, to, text: t, place: { from: b, to: e, env } };
}

/** The table's text (its environment) in a candidate. */
const tableOf = (r: { text: string; place: { from: number; to: number } }): string => r.text.slice(r.place.from, r.place.to);

interface Tab {
  session: TableSession;
  messages: Array<SessionMessage | TableResult | TableLink>;
  shared: Map<number, PdfObject>;
  drive(waits?: boolean): Promise<void>;
  results(): TableResult[];
  pages(): Page[];
}

function openTable(parent: Opened, text: string, o: RegionSessionOptions = {}, n = 1): Tab {
  const messages: Tab['messages'] = [];
  const shared = new Map<number, PdfObject>();
  const session = createTableSession(
    {
      emit: (m) => {
        messages.push(m);
        if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
      },
      cacheDir: scratch,
    },
    parent.session,
    { autoRun: false, ...o },
  );
  const r = range(text, n);
  session.receive({ type: 'table-open', file: 'main.tex', version: 1, from: r.from, to: r.to });
  session.receive({ type: 'table-text', id: 1, text: r.text, table: r.place });
  const drive = async (waits = true) => {
    for (let i = 0; i < 1_000_000; i++) {
      if (i % 50 === 49) await new Promise((res) => setImmediate(res));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined && waits) {
        await new Promise((res) => setTimeout(res, Math.max(0, s.wakeAt! - parent.session.clock.now())));
        continue;
      }
      return;
    }
  };
  const results = () => messages.filter((m): m is TableResult => m.type === 'table');
  const pages = () => messages.filter((m): m is Page => m.type === 'page');
  return { session, messages, shared, drive, results, pages };
}

async function project(name: string, text = PAPER): Promise<string> {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), text);
  return dir;
}


const BP = 72 / 72.27;

/** The page's SyncTeX against the table's parse: the alignment found and matched, its box at the page's corner, the page the box's size. */
function checkSync(r: TableResult, table: string, candidateLine: number, box: [number, number, number, number]): void {
  expect(r.sync).not.toBeNull();
  expect(r.tag).not.toBeNull();
  const f = parseSynctex(r.sync!);
  expect(f.pages.map((p) => p.page)).toEqual([1]);
  const g = gridOf(parseTable(table));
  const predicted = predictShape(g)!;
  // the table's \end line in the paper: the candidate's first line is the range's
  const endLine = candidateLine + table.split('\n').length - 1;
  const found = matchShape(predicted, alignmentsAt(f, r.tag!, endLine));
  expect(found.why).toBeNull();
  const a = found.alignment!;
  // the table's box (the first hbox with a width: on the latex route a box of no size, dvips's headers, comes first): at the page's top left corner, the page its size (sp to bp)
  const first = (b: (typeof f.pages)[0]['boxes'][0]): typeof b | undefined => (b.kind === 'hbox' && b.W > 0 ? b : b.children.map(first).find((x) => x !== undefined));
  const top = f.pages[0]!.boxes.map(first).find((x) => x !== undefined)!;
  expect(top.x).toBe(0);
  expect(top.y - top.H).toBe(0);
  expect(Math.abs((box[2] - box[0]) - top.W / 65536 * BP)).toBeLessThan(0.05);
  expect(Math.abs((box[3] - box[1]) - (top.H + top.D) / 65536 * BP)).toBeLessThan(0.05);
  expect(a.rows.length).toBe(predicted.length);
}

async function engineCase(engine: EngineName, o: { dvips?: DvipsFactory } = {}): Promise<void> {
  const parent = await openSession(await project(`case-${engine}`), { cacheDir: scratch, engine, ...(o.dvips ? { options: { dvips: o.dvips } } : {}) });
  try {
    expect(parent.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const t = openTable(parent, PAPER);
    await t.drive();
    const r0 = range(PAPER);
    const first = t.results().at(-1)!;
    expect(first.outcome, JSON.stringify(first.diagnostics)).toBe('ok');
    expect(first.pages).toBe(1);
    expect(first.long).toBe(false);
    expect(first.format).toBe(engine === 'pdflatex' ? 'latex' : engine === 'latex' ? 'dvilatex' : engine);
    expect(t.pages()).toHaveLength(1);
    expect(t.pages()[0]!.index).toBe(0);
    const line = PAPER.slice(0, r0.from).split('\n').length;
    checkSync(first, tableOf(r0), line + r0.text.slice(0, r0.place.from).split('\n').length - 1, first.boxes[0]!);
    const doc = (p: Page) => (p.output.kind === 'pdf-file' ? mupdf.Document.openDocument(p.output.bytes, 'application/pdf') : bundleDoc(p.output as PdfObjectsOutput, t.shared));
    expect(pageText(doc(t.pages()[0]!), 0)).toContain('20.25');

    // an edit of the candidate: from the checkpoint before the table, as a whole run of the edited paper
    const edited = r0.text.replace('20.25', '20.25 & 3 \\\\ z & 7 & 8.5').replace('{lrr}', '{lrrr}').replace('Beta \\\\', 'Beta & Gamma \\\\').replace('x & 1.5 & 2 \\\\', 'x & 1.5 & 2 & 4 \\\\');
    const ep = { from: edited.indexOf('\\begin{tabular}'), to: edited.indexOf('\\end{tabular}') + '\\end{tabular}'.length, env: 'tabular' };
    t.session.receive({ type: 'table-text', id: 2, text: edited, table: ep });
    await t.drive();
    const r = t.results().at(-1)!;
    expect(r.id).toBe(2);
    expect(r.outcome, JSON.stringify(r.diagnostics)).toBe('ok');
    expect(r.ms.from).toBe('line');
    const mine = pixmap(doc(t.pages().at(-1)!), 0);
    expect(pageText(doc(t.pages().at(-1)!), 0)).toContain('8.5');
    checkSync(r, edited.slice(ep.from, ep.to), line + edited.slice(0, ep.from).split('\n').length - 1, r.boxes[0]!);
    const whole = PAPER.slice(0, r0.from) + edited + PAPER.slice(r0.to);
    const w = await openSession(await project(`whole-${engine}`, whole), { cacheDir: scratch, engine, ...(o.dvips ? { options: { dvips: o.dvips } } : {}) });
    try {
      const q = openTable(w, whole, { fork: false });
      await q.drive();
      const qr = q.results().at(-1)!;
      expect(qr.outcome).toBe('ok');
      expect(qr.boxes).toEqual(r.boxes);
      const qd = (p: Page) => (p.output.kind === 'pdf-file' ? mupdf.Document.openDocument(p.output.bytes, 'application/pdf') : bundleDoc(p.output as PdfObjectsOutput, q.shared));
      expect(same(pixmap(qd(q.pages().at(-1)!), 0), mine)).toBe(true);
      q.session.dispose();
    } finally {
      w.session.dispose();
    }

    // an error: the last good page stale, the error's line in the candidate; then the fix
    const broken = edited.replace('z & 7', 'z & \\undefinedmacro 7');
    t.session.receive({ type: 'table-text', id: 3, text: broken, table: { ...ep, to: ep.to + '\\undefinedmacro '.length } });
    await t.drive();
    const e = t.results().at(-1)!;
    expect(e.outcome).toBe('error');
    expect(e.pages).toBe(0);
    expect(t.messages.at(-3)).toMatchObject({ type: 'invalidated', from: 0 });
    const err = e.diagnostics.find((d) => d.severity === 'error' && d.at === 'table')!;
    expect(err.message).toMatch(/Undefined control sequence/);
    expect(err.line).toBe(broken.split('\n').findIndex((l) => l.includes('undefinedmacro')) + 1);

    // packages the candidate asks for: \rowcolor with xcolor's table option, \makecell
    const coloured = r0.text.replace('x & 1.5', '\\rowcolor{gray!20} x & 1.5').replace('Name &', '\\makecell{Na\\\\me} &');
    const cp = { from: coloured.indexOf('\\begin{tabular}'), to: coloured.indexOf('\\end{tabular}') + '\\end{tabular}'.length, env: 'tabular' };
    t.session.receive({ type: 'table-text', id: 4, text: coloured, table: cp, packages: ['xcolor', 'makecell'] });
    await t.drive();
    const c = t.results().at(-1)!;
    expect(c.outcome, JSON.stringify(c.diagnostics.filter((d) => d.severity === 'error'))).toBe('ok');
    expect(c.ms.from).not.toBe('line');

    // the main window: before the table (typeset again), in it (changed), deleting it (gone)
    t.session.receive({ type: 'table-text', id: 5, text: r0.text, table: r0.place });
    await t.drive();
    const before = PAPER.indexOf('Some text');
    parent.edit('main.tex', before, before + 4, 'Some');
    await parent.quiet();
    await t.drive();
    expect(t.results().at(-1)!.outcome).toBe('ok');
    const inTable = parent.text('main.tex').indexOf('Alpha');
    parent.edit('main.tex', inTable, inTable + 5, 'ALPHA');
    await parent.quiet();
    await t.drive();
    const changed = t.messages.filter((m): m is TableLink => m.type === 'table-link').at(-1)!;
    expect(changed.state).toBe('changed');
    expect(changed.text).toContain('ALPHA');
    const at = parent.text('main.tex').indexOf('\\begin{table}');
    const end = parent.text('main.tex').indexOf('\\end{table}') + '\\end{table}'.length;
    parent.edit('main.tex', at - 1, end + 1, '\n');
    await parent.quiet();
    await t.drive();
    expect(t.messages.filter((m): m is TableLink => m.type === 'table-link').at(-1)!.state).toBe('gone');
    t.session.dispose();
    expect(t.session.host).toBeNull();
  } finally {
    parent.session.dispose();
  }
}

const LONG = String.raw`\documentclass{article}
\usepackage{longtable}
\begin{document}
Before the table.
\begin{longtable}{lr}
\caption{Long}\\
Name & Value \\ \hline
\endhead
${Array.from({ length: 80 }, (_, i) => `Row${i + 1} & ${i * 3} \\\\`).join('\n')}
\end{longtable}
After the table.
\newpage
Another page.
\end{document}
`;

describe('table session', () => {
  it('pdfLaTeX: the box shipped with its SyncTeX; edits, errors, packages, the main window', async () => {
    await engineCase('pdflatex');
  }, 300_000);

  it('LuaLaTeX: the same', async () => {
    await lockLuaTests();
    try {
      await engineCase('lualatex');
    } finally {
      unlockLuaTests();
    }
  }, 300_000 + LUA_LOCK_WAIT_MS);

  it.skipIf(!haveXe)('XeLaTeX: the same', async () => {
    await engineCase('xelatex');
  }, 300_000);

  it.skipIf(!handsDvi || !haveConverter)('LaTeX by dvips: the same, its page made by dvips and Ghostscript', async () => {
    const dir = await project('case-latex-native');
    const native = process.env.TEXFORGE_DVIPS_TEST !== 'native' && dvipsUnavailable(base) === null ? null : nativeDvips(dir);
    await engineCase('latex', native ? { dvips: () => native } : {});
  }, 600_000);

  it('a longtable: the paper’s own pages, from its first to its last', async () => {
    const parent = await openSession(await project('long', LONG), { cacheDir: scratch, engine: 'pdflatex' });
    try {
      const t = openTable(parent, LONG, {}, 1);
      // openTable's range is of a table float: a longtable is its own range
      t.session.receive({ type: 'table-open', file: 'main.tex', version: 1, ...(() => { const r = range(LONG, 1, 'longtable'); return { from: r.from, to: r.to }; })() });
      const r = range(LONG, 1, 'longtable');
      t.session.receive({ type: 'table-text', id: 2, text: r.text, table: r.place });
      await t.drive();
      const res = t.results().at(-1)!;
      expect(res.outcome, JSON.stringify(res.diagnostics)).toBe('ok');
      expect(res.long).toBe(true);
      expect(res.pages).toBe(2);
      const texts = t.pages().slice(-2).map((p) => pageText(bundleDoc(p.output as PdfObjectsOutput, t.shared), 0));
      expect(texts[0]).toContain('Before the table.');
      expect(texts[0]).toContain('Row1');
      expect(texts[1]).toContain('Row80');
      expect(texts.join('')).not.toContain('Another page');
      expect(parseSynctex(res.sync!).pages.map((p) => p.page)).toEqual([1, 2]);
      t.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);
});
