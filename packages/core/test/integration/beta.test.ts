// The session side of the first beta (handover/session-beta.md): destinations (gate 2), following
// the cursor (gate 3), export with the wasm engine (gate 4), the engine named by the project
// (item 7), and the start-up pieces (the case-exact memoised disk, the filtered index).
//
// The native builds of gate 4 (latexmk) run here, one at a time, in scratch copies with the dates
// fixed as the session fixes them. Skipped without a TeX Live (latexmk on the PATH).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import type { PdfObject, SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { filterIndex, MemoDisk, PDFTEX_INDEX_EXCLUDES, REPO_ROOT } from '../../src/host/tree.ts';
import { engineFor } from '../../src/host/engines.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';
import { warmUp } from '../../src/session/warmup.ts';
import { bundleDoc, NOW, openSession, pageText, pixmap, same, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-beta-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const latexmk = which('latexmk');

const enc = new TextEncoder();
const open = (dir: string, o: { main?: string; engine?: 'pdflatex' | 'lualatex' | 'pdftex' | 'luatex' } = {}): Promise<Opened> => openSession(dir, { ...o, cacheDir: scratch });

/**
 * The named destinations an ordinary PDF defines: the name tree under /Names /Dests (and the
 * catalog's /Dests), each as page and position from the page's top left in PDF points (`x` or `y`
 * null where the destination's form has none: /FitH has no left, /Fit neither).
 */
function pdfDestinations(bytes: Uint8Array): Map<string, { page: number; x: number | null; y: number | null }> {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF()!;
  const pages = new Map<number, { index: number; box: number[] }>();
  for (let i = 0; i < doc.countPages(); i++) {
    const p = doc.findPage(i);
    const mb = p.getInheritable('MediaBox');
    const box = [0, 1, 2, 3].map((k) => mb.get(k).asNumber());
    pages.set(p.asIndirect(), { index: i, box });
  }
  const out = new Map<string, { page: number; x: number | null; y: number | null }>();
  const add = (name: string, v: mupdf.PDFObject) => {
    let a = v.resolve();
    if (a.isDictionary()) a = a.get('D').resolve();
    if (!a.isArray()) return;
    const pg = pages.get(a.get(0).asIndirect());
    if (!pg) return;
    const kind = a.get(1).asName();
    const num = (k: number) => (a.get(k).isNumber() ? a.get(k).asNumber() : null);
    let x: number | null = null;
    let y: number | null = null;
    if (kind === 'XYZ') {
      x = num(2);
      y = num(3);
    } else if (kind === 'FitH' || kind === 'FitBH') y = num(2);
    else if (kind === 'FitV' || kind === 'FitBV') x = num(2);
    out.set(name, { page: pg.index, x: x === null ? null : x - pg.box[0]!, y: y === null ? null : pg.box[3]! - y });
  };
  const walk = (node: mupdf.PDFObject) => {
    const n = node.resolve();
    const names = n.get('Names');
    if (names.isArray()) for (let i = 0; i + 1 < names.length; i += 2) add(names.get(i).asString(), names.get(i + 1));
    const kids = n.get('Kids');
    if (kids.isArray()) for (let i = 0; i < kids.length; i++) walk(kids.get(i));
  };
  const opt = (o: mupdf.PDFObject | null | undefined) => (o && !o.isNull() ? o.resolve() : null);
  const root = opt(doc.getTrailer().get('Root'))!;
  const tree = opt(root.get('Names'));
  const dests = tree?.isDictionary() ? opt(tree.get('Dests')) : null;
  if (dests) walk(dests);
  const old = opt(root.get('Dests'));
  if (old?.isDictionary()) old.forEach((v, k) => add(String(k), v));
  doc.destroy();
  return out;
}

/** Every destination of the PDF is in the client's, on the same page, within a point. */
function expectDestinations(client: ClientView, pdf: Uint8Array, what: string): Map<string, { page: number; x: number | null; y: number | null }> {
  const want = pdfDestinations(pdf);
  expect(want.size, `${what}: destinations in the PDF`).toBeGreaterThan(5);
  let worst = 0;
  for (const [name, d] of want) {
    const got = client.destinations.get(name);
    expect(got, `${what}: ${name}`).toBeDefined();
    expect(got!.page, `${what}: ${name} page`).toBe(d.page);
    if (d.x !== null) expect(Math.abs(got!.x - d.x), `${what}: ${name} x ${got!.x} / ${d.x}`).toBeLessThanOrEqual(1);
    if (d.y !== null) expect(Math.abs(got!.y - d.y), `${what}: ${name} y ${got!.y} / ${d.y}`).toBeLessThanOrEqual(1);
    worst = Math.max(worst, d.x === null ? 0 : Math.abs(got!.x - d.x), d.y === null ? 0 : Math.abs(got!.y - d.y));
  }
  console.log(`destinations ${what}: ${want.size} in the PDF, all in the message; largest difference ${worst.toFixed(3)} pt`);
  return want;
}

// ---------------------------------------------------------------- documents

/** A native latexmk build of `dir`/main.tex, the dates fixed as the session fixes them. */
function nativeBuild(dir: string): Uint8Array {
  try {
    execFileSync(latexmk!, ['-pdf', '-interaction=nonstopmode', 'main.tex'], {
      cwd: dir,
      env: { ...process.env, SOURCE_DATE_EPOCH: String(NOW), FORCE_SOURCE_DATE: '1', TZ: 'UTC' },
      stdio: 'pipe',
      timeout: 300_000,
    });
  } catch (e) {
    const log = path.join(dir, 'main.log');
    const tail = fs.existsSync(log) ? fs.readFileSync(log, 'latin1').split('\n').slice(-40).join('\n') : '(no log)';
    const out = (e as { stdout?: Buffer }).stdout?.toString().split('\n').slice(-20).join('\n') ?? '';
    throw new Error(`latexmk failed in ${dir}\n${out}\n${tail}`);
  }
  return new Uint8Array(fs.readFileSync(path.join(dir, 'main.pdf')));
}

const WORDS = 'the session typesets each page as it is written and sends it to the preview while the writer types on'.split(' ');
function para(seed: number, words = 90): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(WORDS[(seed * 7 + i * 3) % WORDS.length]!);
  return out.join(' ') + '.';
}

function hyperrefDoc(): string {
  const p = (s: number, n = 3) => Array.from({ length: n }, (_, k) => para(s * 10 + k)).join('\n\n');
  return `\\documentclass{article}
\\usepackage[T1]{fontenc}
\\usepackage{hyperref}
\\begin{document}
\\tableofcontents
\\section{Introduction}\\label{sec:intro}
${p(1)}
As Section~\\ref{sec:method} shows, and as \\cite{knuth} and \\cite{lamport} say, see also equation~(\\ref{eq:one}) on page~\\pageref{eq:one}.

%% MOVE HERE
\\section{Method}\\label{sec:method}
${p(2)}
\\begin{equation}\\label{eq:one}
  a^2 + b^2 = c^2
\\end{equation}
${p(3)}
\\subsection{Detail}\\label{sec:detail}
${p(4, 4)}
\\section{Results}\\label{sec:results}
${p(5, 4)} Back to Section~\\ref{sec:intro} and \\cite{knuth}.
\\section{Discussion}\\label{sec:discussion}
${p(6, 4)}
\\begin{thebibliography}{9}
\\bibitem{knuth} D. E. Knuth, \\emph{The \\TeX book}, 1984.
\\bibitem{lamport} L. Lamport, \\emph{\\LaTeX: A Document Preparation System}, 1994.
\\end{thebibliography}
\\end{document}
`;
}

// ---------------------------------------------------------------- gate 2: destinations

describe('gate 2: destinations (hyperref)', () => {
  it('every destination of the ordinary PDF is in the message, same page, within a point; after a section moves and after a rollback', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'dests');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), hyperrefDoc());
    const o = await open(dir);
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.violations).toEqual([]);
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const exportTo = async (n: number) => {
        const to = path.join(scratch, `dests-${n}.pdf`);
        const r = await o.request({ type: 'export', to, engine: 'wasm', id: n }, 'export', n);
        expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
        return new Uint8Array(fs.readFileSync(to));
      };
      const first = expectDestinations(o.client, await exportTo(1), 'opened');
      for (const n of ['section.1', 'section.2', 'subsection.2.1', 'equation.1', 'cite.knuth', 'Doc-Start']) expect(first.has(n), n).toBe(true);
      const before = first.get('section.2')!.page;

      // Move section 2 to the next page.
      const at = o.text('main.tex').indexOf('%% MOVE HERE');
      const block = Array.from({ length: 6 }, (_, k) => para(90 + k)).join('\n\n') + '\n\n';
      o.edit('main.tex', at, at, block);
      o.view('main.tex', at + 10, false);
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      const moved = expectDestinations(o.client, await exportTo(2), 'section moved');
      expect(moved.get('section.2')!.page).toBeGreaterThan(before);

      // And back (a rollback to before the block): every name returns to its first place.
      o.edit('main.tex', at, at + block.length, '');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      const back = expectDestinations(o.client, await exportTo(3), 'rolled back');
      expect(back.get('section.2')!.page).toBe(before);
      // The text is the file's again: a native pdflatex build of it defines the same, where it does.
      if (latexmk) {
        const nat = path.join(scratch, 'dests-native');
        fs.cpSync(dir, nat, { recursive: true });
        expectDestinations(o.client, nativeBuild(nat), 'rolled back, native latexmk');
      }
      expect(o.client.violations).toEqual([]);
      expect(o.session.conductor!.counts.rollbacks).toBeGreaterThan(0);
    } finally {
      o.session.dispose();
    }
  });
});

// ---------------------------------------------------------------- gate 3: following the cursor

describe('gate 3: following the cursor', () => {
  const follows = (o: Opened, from = 0) => o.messages.slice(from).filter((m): m is Extract<SessionMessage, { type: 'forward' }> => m.type === 'forward' && m.id === 0);
  const key = (h: { page: number; rect: number[] } | undefined) => JSON.stringify(h ? [h.page, h.rect] : null);

  /** Edits at these fractions of the file's paragraphs, then a cursor move alone, then edits again. */
  const script = (t: string): Array<{ at: number; edit: boolean }> => {
    const paras: number[] = [];
    const re = /\n([a-z][^\n\\]{200,})/g;
    for (let m = re.exec(t); m; m = re.exec(t)) paras.push(m.index + 1 + m[1]!.indexOf(' ', Math.floor(m[1]!.length / 2)));
    if (paras.length < 8) throw new Error(`${paras.length} paragraphs`);
    const pick = (f: number) => paras[Math.min(paras.length - 1, Math.floor(f * paras.length))]!;
    return [
      { at: pick(0.1), edit: true },
      { at: pick(0.1) + 1, edit: true },
      { at: pick(0.5), edit: true },
      { at: pick(0.9), edit: true },
      { at: pick(0.3), edit: false },
      { at: pick(0.3), edit: true },
      { at: pick(0.9), edit: true },
    ];
  };

  it('with follow on: exactly one unasked forward reply per change of page and position, pointing at the cursor; none for a cursor move alone', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'follow-on');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), hyperrefDoc());
    const o = await open(dir);
    try {
      let last = key(follows(o).at(-1)?.hits[0]);
      let changes = 0;
      let shift = 0;
      for (const [k, s] of script(o.text('main.tex')).entries()) {
        const from = o.messages.length;
        const at = s.at + shift;
        if (s.edit) {
          o.edit('main.tex', at, at, 'x');
          shift++;
        }
        o.view('main.tex', at + (s.edit ? 1 : 0), true);
        await o.quiet();
        const got = follows(o, from);
        const asked = await o.request({ type: 'forward', file: 'main.tex', offset: at + (s.edit ? 1 : 0), id: 1000 + k }, 'forward', 1000 + k);
        expect(asked.hits.length, `step ${k}: forward search finds the cursor`).toBeGreaterThan(0);
        const want = key(asked.hits[0]);
        if (!s.edit) expect(got, `step ${k}: a cursor move alone delivers no page`).toEqual([]);
        else if (want === last) expect(got, `step ${k}: same page and position`).toEqual([]);
        else {
          expect(got.length, `step ${k}: one reply for a new page or position`).toBe(1);
          expect(key(got[0]!.hits[0]), `step ${k}: at the cursor's line`).toBe(want);
          changes++;
        }
        if (got.length > 0) last = key(got.at(-1)!.hits[0]);
      }
      expect(changes).toBeGreaterThanOrEqual(4);
      expect(o.client.violations).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('with follow off: none', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'follow-off');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), hyperrefDoc());
    const o = await open(dir);
    try {
      let shift = 0;
      for (const s of script(o.text('main.tex'))) {
        const at = s.at + shift;
        if (s.edit) {
          o.edit('main.tex', at, at, 'x');
          shift++;
        }
        o.view('main.tex', at, false);
        await o.quiet();
      }
      expect(follows(o)).toEqual([]);
      expect(o.client.violations).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });
});

// ---------------------------------------------------------------- gate 4: export

/** Page texts of a native latexmk build of `dir` (a scratch copy with the edited texts written). */
function nativeTexts(dir: string): string[] {
  const doc = mupdf.Document.openDocument(nativeBuild(dir), 'application/pdf');
  const out: string[] = [];
  for (let i = 0; i < doc.countPages(); i++) out.push(pageText(doc, i));
  doc.destroy();
  return out;
}

/** An offset in the middle of a prose line at fraction `f` of the file. */
function proseOffset(t: string, f: number): number {
  const lines = t.split('\n');
  let off = 0;
  const start = Math.floor(lines.length * f);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (i >= start && l.length > 40 && /^[A-Za-z]/.test(l) && !l.includes('\\') && !l.includes('%')) return off + l.indexOf(' ', 20) + 1;
    off += l.length + 1;
  }
  throw new Error('no prose line');
}

describe.skipIf(!latexmk)('gate 4: export with the wasm engine', () => {
  it.each([
    ['article', null],
    ['natbib-bibtex', /Eisenstein \(1979\)/],
    ['tikz', null],
  ] as const)('corpus/%s after unsaved edits: pages pixel-identical to the preview, text of a native latexmk build', { timeout: 600_000 }, async (name, sample) => {
    const dir = path.join(scratch, 'export', name);
    fs.cpSync(path.join(REPO_ROOT, 'corpus', name), dir, { recursive: true });
    const o = await open(dir);
    try {
      expect(o.client.phase).toBe('settled');
      // Unsaved edits: the buffers differ from the files on disk.
      const t0 = o.text('main.tex');
      const a = proseOffset(t0, 0.3);
      o.edit('main.tex', a, a, 'Inserted words that only the buffer has. ');
      await o.quiet();
      const t1 = o.text('main.tex');
      const b = proseOffset(t1, 0.7);
      o.edit('main.tex', b, b, 'And a second unsaved sentence here. ');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(fs.readFileSync(path.join(dir, 'main.tex'), 'latin1')).toBe(t0);

      const to = path.join(scratch, `export-${name}.pdf`);
      const statuses = o.messages.length;
      const r = await o.request({ type: 'export', to, engine: 'wasm', id: 7 }, 'export', 7);
      expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
      expect(r.path).toBe(to);
      expect(o.messages.slice(statuses).some((m) => m.type === 'status' && /export/.test(m.detail ?? ''))).toBe(true);
      expect(fs.readdirSync(scratch).filter((f) => f.startsWith(`export-${name}.pdf.`))).toEqual([]);

      const pdf = mupdf.Document.openDocument(fs.readFileSync(to), 'application/pdf');
      const bundles = o.client.currentBundles();
      expect(pdf.countPages()).toBe(bundles.length);
      const texts: string[] = [];
      for (const [i, bu] of bundles.entries()) {
        const bd = bundleDoc(bu.output as PdfObjectsOutput, o.shared);
        expect(same(pixmap(pdf, i), pixmap(bd, 0)), `page ${i + 1} pixels`).toBe(true);
        bd.destroy();
        texts.push(pageText(pdf, i));
      }
      pdf.destroy();
      const all = texts.join('\n');
      expect(all.replace(/\s+/g, ' ')).toMatch(/Inserted words/);
      expect(all).not.toMatch(/\?\?|\[\?\]|\(\?\)/);
      if (sample) expect(all).toMatch(sample);

      // The native build of the same text.
      const nat = path.join(scratch, 'native', name);
      fs.cpSync(dir, nat, { recursive: true });
      fs.writeFileSync(path.join(nat, 'main.tex'), o.text('main.tex'), 'latin1');
      const native = nativeTexts(nat);
      expect(texts.length).toBe(native.length);
      texts.forEach((t, i) => expect(t, `page ${i + 1} text`).toBe(native[i]));
    } finally {
      o.session.dispose();
    }
  });

  it('a relative path, and native export without the grant, are refused', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'refused');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\\begin{document}Hello.\\end{document}\n');
    const o = await open(dir);
    try {
      const rel = await o.request({ type: 'export', to: 'out.pdf', engine: 'wasm', id: 1 }, 'export', 1);
      expect(rel.ok).toBe(false);
      const nat = await o.request({ type: 'export', to: path.join(scratch, 'n.pdf'), engine: 'native', id: 2 }, 'export', 2);
      expect(nat.ok).toBe(false);
      expect(nat.diagnostics[0]).toMatchObject({ needs: 'native-programs' });
      expect(nat.diagnostics[0]!.message).toMatch(/latexmkrc/);
      expect(fs.existsSync(path.join(scratch, 'n.pdf'))).toBe(false);
    } finally {
      o.session.dispose();
    }
  });
});

// ---------------------------------------------------------------- item 7: the engine

describe('the engine is named by the project', () => {
  it('a plain LuaTeX project is typeset by plain LuaTeX: tfluatex with luatex.fmt, not another engine', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'lua');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), 'Hello from \\directlua{tex.sprint(string.upper("lua"))}.\\bye\n');
    const o = await open(dir, { engine: 'luatex' });
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(o.session.host?.build).toBe('luatex');
      expect(o.session.format?.name).toBe('luatex');
    } finally {
      o.session.dispose();
    }
  });

  it('profiles: pdflatex, pdftex, lualatex, luatex, xelatex and xetex run; unknown names are refused with a reason', () => {
    expect(engineFor('pdflatex')).toMatchObject({ ok: true, profile: { kind: 'pdftex', format: 'latex' } });
    expect(engineFor('pdftex')).toMatchObject({ ok: true, profile: { kind: 'pdftex', format: 'plain' } });
    expect(engineFor('lualatex')).toMatchObject({ ok: true, profile: { kind: 'luatex', format: 'lualatex', cacheTree: 'texmf-var/luatex' } });
    expect(engineFor('luatex')).toMatchObject({ ok: true, profile: { kind: 'luatex', format: 'luatex', cacheTree: 'texmf-var/luatex' } });
    expect(engineFor('xelatex')).toMatchObject({ ok: true, profile: { kind: 'xetex', format: 'xelatex', cacheTree: 'texmf-var/xetex' } });
    expect(engineFor('xetex')).toMatchObject({ ok: true, profile: { kind: 'xetex', format: 'xetex', cacheTree: 'texmf-var/xetex' } });
    expect(engineFor('nosuchtex')).toMatchObject({ ok: false });
  });
});

// ---------------------------------------------------------------- item 5: start-up pieces

describe('start-up with a large tree', () => {
  it('the memoised disk is case-exact on a case-insensitive file system (one ls-R, not two)', () => {
    const dir = path.join(scratch, 'case');
    fs.mkdirSync(path.join(dir, 'Sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ls-R'), 'x');
    fs.writeFileSync(path.join(dir, 'Sub', 'File.tex'), 'y');
    const d = new MemoDisk(new NodeDisk(dir));
    expect(d.stat('ls-R')).not.toBeNull();
    expect(d.stat('ls-r')).toBeNull();
    expect(d.read('ls-r')).toBeNull();
    expect(d.stat('Sub/File.tex')).not.toBeNull();
    expect(d.stat('sub/File.tex')).toBeNull();
    expect(d.stat('Sub/file.tex')).toBeNull();
    expect(d.list('sub')).toBeNull();
  });

  it('the engine index leaves out the directories pdfTeX never searches, and keeps the rest', () => {
    const lsr = ['% ls-R -- filename database for kpathsea; do not change this line.', './:', 'ls-R', 'tex', 'doc', '', './tex/latex/base:', 'article.cls', '', './doc/latex/base:', 'manual.pdf', '', './source/latex/base:', 'ltclass.dtx', '', './fonts/afm/public:', 'x.afm', '', './fonts/tfm/public:', 'x.tfm', '', './tex4ht/ht-fonts:', 'y.htf', ''].join('\n');
    const out = new TextDecoder('latin1').decode(filterIndex(enc.encode(lsr), PDFTEX_INDEX_EXCLUDES));
    expect(out).toMatch(/article\.cls/);
    expect(out).toMatch(/x\.tfm/);
    expect(out).not.toMatch(/manual\.pdf|ltclass\.dtx|x\.afm|y\.htf/);
    expect(out.split('\n')[0]).toMatch(/^% ls-R/);
  });

  it('warming a long-lived process: one session typeset and dropped, its scratch removed; cancel drops it at once', { timeout: 120_000 }, async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('texforge-warmup-')).length;
    expect(await warmUp().done).toBe('finished');
    const w = warmUp();
    w.cancel();
    expect(await w.done).toBe('cancelled');
    expect(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('texforge-warmup-')).length).toBe(before);
  });
});
