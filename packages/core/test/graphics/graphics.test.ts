// Graphics sessions (docs/21): a MetaPost, Metafont or PostScript file drawn for the preview, from
// a made-up project. MetaPost: figures as SVG pages with captions, an edit drawn again, an error at its line
// with the last good drawing kept (stale), an endless loop stopped by the time limit, labels from
// TeX (btex), `input` of a tree's macro file, a write that stays in memory, runscript refused.
// PostScript: pages as PDF, an EPS cropped, an error at its line, a file write and %pipe% refused,
// an endless loop stopped. Metafont: each character a page (a sample first), captions, proof labels
// and rules, an error at its line with the last drawing kept, a tree's source input, nothing
// written to disk, a file outside refused when the project may not read it, an endless loop
// stopped. Skipped without mplib.wasm, gs.wasm or mf.wasm among the resources.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Diagnostic, FileChange, Page, SessionMessage, Status } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { hasGhostscript } from '../../src/dvips/ghostscript.ts';
import { dscPages, GraphicsSession } from '../../src/graphics/session.ts';
import type { GraphicsSessionOptions } from '../../src/graphics/session.ts';
import { mplibDirOf } from '../../src/graphics/runner.ts';
import { metafontAvailable } from '../../src/host/font-maker.ts';
import { defaultResources } from '../../src/host/resources.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-graphics-'));
/** A data folder of the test's own (the labels' TeX formats are made in it). */
const resources = { ...defaultResources(), dataDir: path.join(scratch, 'data') };
const haveMp = mplibDirOf(resources) !== null;
const haveGs = hasGhostscript(resources.ghostscriptDir);
const haveMf = metafontAvailable(resources.toolDir);
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const enc = new TextEncoder();
let n = 0;

interface Opened {
  s: GraphicsSession;
  root: string;
  messages: SessionMessage[];
  /** The next settled status after the ones seen so far. */
  settled(ms?: number): Promise<Status>;
  pages(): Page[];
  diagnostics(): Diagnostic[];
  edit(file: string, text: string): void;
}

const sessions: GraphicsSession[] = [];
afterAll(async () => {
  for (const s of sessions) await s.dispose();
});

function open(files: Record<string, string>, main: string, o: GraphicsSessionOptions = {}, outside: string[] | 'any' = 'any'): Opened {
  const root = path.join(scratch, `p${++n}`);
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), t);
  }
  const messages: SessionMessage[] = [];
  const s = new GraphicsSession({ emit: (m) => messages.push(m), cacheDir: path.join(root, '.cache') }, { resources, ...o });
  sessions.push(s);
  s.receive({ type: 'open', root, main, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: 'today', outside } });
  let seen = 0;
  const versions = new Map<string, number>();
  return {
    s,
    root,
    messages,
    async settled(ms = 60000) {
      const t0 = Date.now();
      for (;;) {
        for (let i = seen; i < messages.length; i++) {
          const m = messages[i]!;
          if (m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed')) {
            seen = i + 1;
            return m;
          }
        }
        if (Date.now() - t0 > ms) throw new Error(`not settled in ${ms} ms: ${JSON.stringify(messages.slice(-3)).slice(0, 400)}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    },
    pages() {
      // the newest page at each index, up to the last count given
      let total = 0;
      const byIndex = new Map<number, Page>();
      for (const m of messages) {
        if (m.type === 'invalidated' && m.total !== undefined) total = m.total;
        if (m.type === 'page') byIndex.set(m.index, m);
      }
      return [...byIndex.values()].filter((p) => p.index < total).sort((a, b) => a.index - b.index);
    },
    diagnostics() {
      const last = [...messages].reverse().find((m) => m.type === 'diagnostics');
      return last && last.type === 'diagnostics' ? last.items : [];
    },
    edit(file, text) {
      const v = (versions.get(file) ?? 0) + 1;
      versions.set(file, v);
      const change: FileChange = { file, version: v, text: enc.encode(text) };
      s.receive({ type: 'files', changes: [change] });
    },
  };
}

/** A page's figure caption (its card's text, session.ts figureCard). */
const captionOf = (p: Page) => /<text[^>]*>([^<]*)<\/text>/.exec(p.output.kind === 'svg' ? new TextDecoder().decode(p.output.svg) : '')?.[1];
const svgOf = (p: Page) => (p.output.kind === 'svg' ? new TextDecoder().decode(p.output.svg) : '');
const lastInvalidated = (o: Opened) => [...o.messages].reverse().find((m) => m.type === 'invalidated');

const FIGS = `beginfig(1); draw fullcircle scaled 2cm; label("abc", origin); endfig;
beginfig(2); draw (0,0)--(3cm,1cm) withcolor red; endfig;
end
`;

describe.skipIf(!haveMp)('MetaPost', () => {
  it('draws each figure as a page with its caption, again after an edit, and keeps the last good drawing on an error', async () => {
    const o = open({ 'figs/pic.mp': FIGS }, 'figs/pic.mp');
    const st = await o.settled();
    expect(st.phase).toBe('settled');
    const pages = o.pages();
    expect(pages.map(captionOf)).toEqual(['Figure 1', 'Figure 2']);
    expect(svgOf(pages[0]!)).toContain('<path');
    // the label's glyphs, as outlines
    expect(svgOf(pages[0]!)).toMatch(/GLYPHcmr10/);
    expect(pages[1]!.box[2]).toBeCloseTo((3 * 72) / 2.54 + 20, 0);
    expect(o.diagnostics()).toEqual([]);
    // an edit: drawn again
    o.edit('figs/pic.mp', FIGS.replace('3cm,1cm', '4cm,1cm').replace('beginfig(2)', 'beginfig(7)'));
    await o.settled();
    expect(o.pages().map(captionOf)).toEqual(['Figure 1', 'Figure 7']);
    expect(o.pages()[1]!.box[2]).toBeCloseTo((4 * 72) / 2.54 + 20, 0);
    const good = o.pages();
    // an error in figure 2: at its line; the status says so, as a TeX run stopped by an error does;
    // figure 1, finished before it, is sent new, and figure 2 of the last good drawing stays, stale
    o.edit('figs/pic.mp', FIGS.replace('withcolor red;', 'withcolor red; foo bar;'));
    const mark = o.messages.length;
    const bad = await o.settled();
    expect(bad).toMatchObject({ phase: 'failed', current: 1, total: 2, detail: 'Isolated expression' });
    const err = o.diagnostics().find((d) => d.severity === 'error');
    expect(err).toMatchObject({ file: 'figs/pic.mp', line: 2, message: 'Isolated expression' });
    expect(lastInvalidated(o)).toMatchObject({ epoch: bad.epoch, from: 1 });
    expect((lastInvalidated(o) as { total?: number }).total).toBeUndefined();
    const fresh = o.messages.slice(mark).filter((m): m is Page => m.type === 'page');
    expect(fresh.map((p) => [p.index, p.epoch, captionOf(p)])).toEqual([[0, bad.epoch, 'Figure 1']]);
    expect(o.pages().map(captionOf)).toEqual(['Figure 1', 'Figure 7']);
    expect(o.pages()[1]).toEqual(good[1]);
    // an error before the first figure: every figure stays, stale from the first
    o.edit('figs/pic.mp', `foo bar;\n${FIGS}`);
    expect(await o.settled()).toMatchObject({ phase: 'failed', current: 0, detail: 'Isolated expression' });
    expect(lastInvalidated(o)).toMatchObject({ from: 0 });
    // fixed: drawn again
    o.edit('figs/pic.mp', FIGS);
    await o.settled();
    expect(o.diagnostics()).toEqual([]);
    expect(o.pages().map(captionOf)).toEqual(['Figure 1', 'Figure 2']);
  }, 120000);

  it('stops an endless loop at the time limit and draws the next change', async () => {
    const o = open({ 'loop.mp': FIGS }, 'loop.mp', { limits: { metapost: 1500 } });
    await o.settled();
    expect(o.pages()).toHaveLength(2);
    const t0 = Date.now();
    o.edit('loop.mp', 'beginfig(1); forever: draw origin; endfor; endfig; end\n');
    await o.settled();
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(o.s.stopped).toBe(1);
    expect(o.diagnostics()[0]).toMatchObject({ severity: 'error', file: 'loop.mp' });
    expect(o.diagnostics()[0]!.message).toMatch(/stopped after 1\.\d s/);
    expect(o.pages()).toHaveLength(2);
    // the next change starts a new thread
    o.edit('loop.mp', 'beginfig(3); draw unitsquare scaled 1cm; endfig; end\n');
    await o.settled();
    expect(o.pages().map(captionOf)).toEqual(['Figure 3']);
  }, 60000);

  it('stops a drawing that runs out of memory, and draws the next change in a new thread', async () => {
    const o = open({ 'mem.mp': FIGS }, 'mem.mp', { limits: { metapost: 30000 } });
    await o.settled();
    o.edit('mem.mp', 'beginfig(1); forever: draw origin; endfor; endfig; end\n');
    await o.settled();
    expect(o.diagnostics()[0]!.message).toMatch(/stopped after .* ran out of memory/);
    expect(o.pages()).toHaveLength(2);
    o.edit('mem.mp', 'beginfig(3); draw unitsquare scaled 1cm; endfig; end\n');
    await o.settled();
    expect(o.diagnostics()).toEqual([]);
    expect(o.pages().map(captionOf)).toEqual(['Figure 3']);
  }, 60000);

  it('ends a drawing a newer change has made pointless, at once', async () => {
    const o = open({ 'busy.mp': FIGS }, 'busy.mp', { limits: { metapost: 4000 } });
    await o.settled();
    o.edit('busy.mp', 'beginfig(1); forever: draw origin; endfor; endfig; end\n');
    await new Promise((r) => setTimeout(r, 600));
    const t0 = Date.now();
    o.edit('busy.mp', 'beginfig(3); draw unitsquare scaled 1cm; endfig; end\n');
    await o.settled();
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(o.s.stopped).toBe(0);
    expect(o.diagnostics()).toEqual([]);
    expect(o.pages().map(captionOf)).toEqual(['Figure 3']);
  }, 60000);

  it('reads macro files from the TeX tree and the project, keeps writes in memory, refuses runscript', async () => {
    const o = open(
      {
        'main.mp': `input boxes
input defs
beginfig(1); boxit.a(btex A etex); drawboxed(a); mydot(origin); endfig;
write "x" to "written.txt"; write EOF to "written.txt";
string s; s := runscript "echo hi";
end
`,
        'defs.mp': 'def mydot(expr p) = drawdot p withpen pencircle scaled 4pt enddef;\n',
      },
      'main.mp',
    );
    await o.settled();
    expect(o.pages()).toHaveLength(1);
    const d = o.diagnostics();
    expect(d.filter((x) => x.severity === 'error')).toEqual([]);
    expect(d.some((x) => /runscript is not run/.test(x.message))).toBe(true);
    expect(fs.existsSync(path.join(o.root, 'written.txt'))).toBe(false);
    // the btex label, typeset by TeX: its glyph in the figure
    expect(svgOf(o.pages()[0]!)).toMatch(/GLYPH/);
  }, 120000);

  it('typesets btex labels with LaTeX when verbatimtex has a class, and reports a TeX error in a label', async () => {
    const o = open(
      {
        'lab.mp': String.raw`verbatimtex
\documentclass{article}
\begin{document}
etex
beginfig(1); label(btex $\alpha^2$ etex, origin); endfig;
end
`,
      },
      'lab.mp',
    );
    await o.settled();
    expect(o.diagnostics().filter((x) => x.severity === 'error')).toEqual([]);
    expect(svgOf(o.pages()[0]!)).toMatch(/GLYPHcmmi/);
    o.edit('lab.mp', String.raw`beginfig(1); label(btex $\undefinedthing$ etex, origin); endfig;
end
`);
    await o.settled();
    expect(o.diagnostics().some((x) => /TeX, in a label/.test(x.message))).toBe(true);
  }, 180000);
});

describe.skipIf(!haveGs)('PostScript', () => {
  const PS = `%!PS
newpath 72 72 moveto 300 300 lineto stroke
showpage
newpath 100 100 moveto 200 100 lineto stroke
showpage
`;
  it('draws each page, again after an edit, and shows an error at its line', async () => {
    const o = open({ 'art/two.ps': PS }, 'art/two.ps');
    await o.settled();
    const pages = o.pages();
    expect(pages).toHaveLength(2);
    expect(pages[0]!.output.kind).toBe('pdf-file');
    expect(pages[0]!.box).toEqual([0, 0, 612, 792]);
    o.edit('art/two.ps', PS.replace('300 300 lineto', '300 300 lineto\nfoo'));
    const bad = await o.settled();
    expect(bad).toMatchObject({ phase: 'failed', current: 0, total: 2 });
    expect(bad.detail).toMatch(/undefined in foo/);
    expect(o.diagnostics()[0]).toMatchObject({ severity: 'error', file: 'art/two.ps', line: 3 });
    expect(o.diagnostics()[0]!.message).toMatch(/undefined in foo/);
    expect(o.pages()).toHaveLength(2);
    expect(lastInvalidated(o)).toMatchObject({ from: 0 });
  }, 60000);

  it('with %%Page: comments: an error on page 2 sends page 1 new and keeps page 2 stale; a page leads to its comment', async () => {
    const DSC = `%!PS-Adobe-3.0\n%%Pages: 2\n%%EndComments\n%%Page: 1 1\n${PS.split('showpage')[0]!.replace('%!PS\n', '')}showpage\n%%Page: 2 2\nnewpath 100 100 moveto 200 100 lineto stroke\nshowpage\n%%EOF\n`;
    const o = open({ 'dsc.ps': DSC }, 'dsc.ps');
    await o.settled();
    expect(o.pages()).toHaveLength(2);
    o.s.receive({ type: 'inverse', page: 1, x: 0, y: 0, id: 3 });
    expect(o.messages.at(-1)).toMatchObject({ type: 'inverse', id: 3, file: 'dsc.ps', line: 7 });
    o.edit('dsc.ps', DSC.replace('200 100 lineto', '200 100 lineto foo'));
    const mark = o.messages.length;
    const bad = await o.settled();
    expect(bad).toMatchObject({ phase: 'failed', current: 1, total: 2 });
    expect(o.diagnostics()[0]).toMatchObject({ file: 'dsc.ps', line: 8 });
    expect(lastInvalidated(o)).toMatchObject({ from: 1 });
    expect(o.messages.slice(mark).filter((m) => m.type === 'page').map((m) => (m as Page).index)).toEqual([0]);
  }, 60000);

  it('reads the pages of a file from its %%Page: comments, not those of a figure it includes', () => {
    const ps = ['%!PS-Adobe-3.0', '%%Page: 1 1', 'showpage', '%%Page: (ii) 2', '%%BeginDocument: fig.eps', '%!PS-Adobe-3.0 EPSF-3.0', '%%Page: 1 1', '%%EndDocument', 'showpage', '%%Page: 3 3', 'showpage', ''].join('\n');
    expect(dscPages(new TextEncoder().encode(ps))).toEqual([
      { label: '1', page: 0, line: 2 },
      { label: 'ii', page: 1, line: 4 },
      { label: '3', page: 2, line: 10 },
    ]);
  });

  it('crops an EPS to its bounding box', async () => {
    const o = open({ 'f.eps': '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 10 20 110 70\nnewpath 10 20 moveto 110 70 lineto stroke\n' }, 'f.eps');
    await o.settled();
    expect(o.pages().map((p) => p.box)).toEqual([[0, 0, 100, 50]]);
  }, 60000);

  it('refuses a file write and %pipe%', async () => {
    const o = open({ 'w.ps': `%!PS\n(${scratch}/evil.txt) (w) file (x) writestring\nshowpage\n` }, 'w.ps');
    await o.settled();
    expect(o.diagnostics()[0]!.message).toMatch(/invalidfileaccess/);
    expect(fs.existsSync(path.join(scratch, 'evil.txt'))).toBe(false);
    const p = open({ 'p.ps': '%!PS\n(%pipe%touch /tmp/texforge-pipe-test) (r) file\nshowpage\n' }, 'p.ps');
    await p.settled();
    expect(p.diagnostics()[0]!.message).toMatch(/invalidfileaccess/);
    expect(fs.existsSync('/tmp/texforge-pipe-test')).toBe(false);
  }, 60000);

  it('reads a file of the project beside it, and nothing outside the project and TeX Live', async () => {
    const o = open({ 'sub/main.ps': '%!PS\n(inc.ps) run\nshowpage\n', 'sub/inc.ps': 'newpath 0 0 moveto 100 100 lineto stroke\n' }, 'sub/main.ps');
    await o.settled();
    expect(o.diagnostics()).toEqual([]);
    expect(o.pages()).toHaveLength(1);
    const out = path.join(scratch, 'outside.ps');
    fs.writeFileSync(out, 'newpath 0 0 moveto 100 100 lineto stroke\n');
    const p = open({ 'x.ps': `%!PS\n(${out}) run\nshowpage\n` }, 'x.ps');
    await p.settled();
    expect(p.diagnostics()[0]!.message).toMatch(/invalidfileaccess|undefinedfilename/);
  }, 60000);

  it('stops an endless loop at the time limit', async () => {
    const o = open({ 'l.ps': PS }, 'l.ps', { limits: { postscript: 1500 } });
    await o.settled();
    o.edit('l.ps', '%!PS\n{} loop\n');
    await o.settled();
    expect(o.s.stopped).toBe(1);
    expect(o.diagnostics()[0]!.message).toMatch(/stopped after/);
    expect(o.pages()).toHaveLength(2);
    o.edit('l.ps', PS);
    await o.settled();
    expect(o.diagnostics()).toEqual([]);
  }, 60000);
});

const FONT = `% a made-up font of two characters
mode_setup;
font_size 10pt#;
em#:=10pt#; cap#:=7pt#;
define_pixels(em,cap);
beginchar("A",9pt#,cap#,0);
  "The letter A";
  pickup pencircle scaled .6pt;
  z1=(0,0); z2=(.5w,h); z3=(w,0);
  draw z1--z2--z3;
  labels(1,2,3);
endchar;
beginchar("b",6pt#,cap#,0);
  pickup pencircle scaled .8pt;
  draw (0,h)--(0,0); draw fullcircle xscaled w yscaled (.5h) shifted (.5w,.25h);
endchar;
end
`;

/** TeX Live's Computer Modern sources, read where they are (null without TeX Live). */
const cm = (name: string): string | null => {
  try {
    return execFileSync('kpsewhich', [name], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
};
const romanu = cm('romanu.mf');
const romanl = cm('romanl.mf');

describe.skipIf(!haveMf)('Metafont', () => {
  it('draws each character on a page, a sample first, again after an edit, and keeps the last good drawing on an error', async () => {
    const o = open({ 'two.mf': FONT }, 'two.mf');
    const st = await o.settled();
    expect(st.detail).toBe('Metafont');
    expect(o.diagnostics()).toEqual([]);
    const pages = o.pages();
    expect(pages.map(captionOf)).toEqual(['Sample', '“A”, code 65: The letter A', '“b”, code 98']);
    // the sample sets the font's characters (no phrase it can set): two glyphs used
    expect(svgOf(pages[0]!).match(/<use /g)).toHaveLength(2);
    // the proof sheet: pixels, endchar's box, the labelled points
    const a = svgOf(pages[1]!);
    expect(a).toMatch(/<path transform="matrix\([^"]+\)" fill="#[0-9a-f]{6}" d="M/);
    expect(a.match(/<line /g)!.length).toBeGreaterThanOrEqual(4);
    expect([...a.matchAll(/text-anchor="[a-z]+">(\d)<\/text>/g)].map((m) => m[1])).toEqual(['1', '2', '3']);
    // the Outline: a character a line, at its beginchar
    const st2 = [...o.messages].reverse().find((m) => m.type === 'structure');
    expect(st2 && st2.type === 'structure' ? st2.outline.map((e) => [e.title, e.page, e.line]) : null).toEqual([
      ['“A”, code 65: The letter A', 1, 6],
      ['“b”, code 98', 2, 13],
    ]);
    // nothing was written beside the file
    expect(fs.readdirSync(o.root).filter((f) => !f.startsWith('.'))).toEqual(['two.mf']);

    o.edit('two.mf', FONT.replace('beginchar("b"', 'beginchar("c"'));
    await o.settled();
    expect(o.pages().map(captionOf)).toEqual(['Sample', '“A”, code 65: The letter A', '“c”, code 99']);

    o.edit('two.mf', FONT.replace('draw z1--z2--z3;', 'draw z1--z2--z9;'));
    const bad = await o.settled();
    expect(bad.phase).toBe('failed');
    expect(bad.detail).toMatch(/Undefined x coordinate/);
    const d = o.diagnostics();
    expect(d[0]).toMatchObject({ severity: 'error', file: 'two.mf', line: 10 });
    expect(d[0]!.message).toMatch(/Undefined x coordinate/);
    expect(lastInvalidated(o)).toMatchObject({ from: 0 });
    expect(o.pages().map(captionOf)).toEqual(['Sample', '“A”, code 65: The letter A', '“c”, code 99']);
  }, 60000);

  it('inputs a source from the TeX tree and a file beside it, and reads nothing outside the project when it may not', async () => {
    // TeX Live's logo10.mf, the METAFONT logo's font, and a character of the project's own
    const o = open({ 'mylogo.mf': 'input logo10\n' }, 'mylogo.mf');
    await o.settled();
    expect(o.diagnostics().filter((d) => d.severity === 'error')).toEqual([]);
    const captions = o.pages().map(captionOf);
    expect(captions[0]).toBe('Sample');
    expect(captions).toContain('“M”, code 77');
    expect(captions.length).toBeGreaterThan(8);
    const p = open({ 'sub/x.mf': 'input part\n', 'sub/part.mf': FONT }, 'sub/x.mf');
    await p.settled();
    expect(p.diagnostics()).toEqual([]);
    expect(p.pages()).toHaveLength(3);

    const out = path.join(scratch, 'outside-font.mf');
    fs.writeFileSync(out, FONT);
    const q = open({ 'y.mf': `input ${out}\n` }, 'y.mf', {}, []);
    await q.settled();
    expect(q.pages()).toHaveLength(0);
    expect(q.diagnostics().some((d) => d.needs === 'outside-file' && d.path === out)).toBe(true);
    const r = open({ 'y.mf': `input ${out}\n` }, 'y.mf');
    await r.settled();
    expect(r.pages()).toHaveLength(3);
  }, 60000);

  it('places a character made in a file the font inputs at its beginchar there: the Outline, a page, the cursor there', async () => {
    const chars = 'beginchar("A",9pt#,cap#,0);\n  "The letter A";\n  draw (0,0)--(.5em,cap);\nendchar;\n\nbeginchar("b",6pt#,cap#,0);\n  draw (0,h)--(0,0);\nendchar;\n';
    const o = open({ 'sub/main.mf': 'mode_setup;\nem#:=10pt#; cap#:=7pt#;\ndefine_pixels(em,cap);\ninput chars\nend\n', 'sub/chars.mf': chars }, 'sub/main.mf');
    await o.settled();
    expect(o.diagnostics()).toEqual([]);
    const st = [...o.messages].reverse().find((m) => m.type === 'structure');
    expect(st && st.type === 'structure' ? st.outline.map((e) => [e.page, e.file, e.line]) : null).toEqual([
      [1, 'sub/chars.mf', 1],
      [2, 'sub/chars.mf', 6],
    ]);
    expect(st && st.type === 'structure' ? st.inputs.sort() : null).toEqual(['sub/chars.mf', 'sub/main.mf']);
    o.s.receive({ type: 'inverse', page: 2, x: 0, y: 0, id: 7 });
    expect(o.messages.at(-1)).toEqual({ type: 'inverse', id: 7, file: 'sub/chars.mf', line: 6, version: 0 });
    // the cursor in “b”'s character, in chars.mf; in the main file, none
    o.s.receive({ type: 'forward', file: 'sub/chars.mf', offset: chars.indexOf('draw (0,h)'), id: 8 });
    expect(o.messages.at(-1)).toMatchObject({ type: 'forward', id: 8, hits: [{ page: 2 }] });
    o.s.receive({ type: 'forward', file: 'sub/main.mf', offset: 3, id: 9 });
    expect(o.messages.at(-1)).toMatchObject({ type: 'forward', id: 9, hits: [] });
    // the transcript as Metafont writes it: nothing of the reports
    o.s.receive({ type: 'resource', objects: [-2] });
    const r = o.messages.at(-1);
    const log = r && r.type === 'resources' ? new TextDecoder().decode(r.objects[0]!.bytes) : '';
    expect(log).toMatch(/^\*\*\\mode:=proof; nonstopmode; input main\.mf; end$/m);
    expect(log).not.toMatch(/texforge|>> /);
  }, 60000);

  it.skipIf(!romanu || !romanl)('places TeX Live’s cmr10 characters in romanu.mf and romanl.mf, and a page at the line that reads cmr10', async () => {
    const o = open({ 'cm.mf': '% Computer Modern Roman 10 pt\ninput cmr10\n' }, 'cm.mf');
    await o.settled();
    expect(o.diagnostics().filter((d) => d.severity === 'error')).toEqual([]);
    const st = [...o.messages].reverse().find((m) => m.type === 'structure');
    const outline = st && st.type === 'structure' ? st.outline : [];
    expect(outline).toHaveLength(128);
    const lineOf = (file: string, code: string): number => fs.readFileSync(file, 'latin1').split('\n').findIndex((l) => l.startsWith(`beginchar("${code}"`)) + 1;
    for (const [code, file, tail] of [['A', romanu!, 'cm/romanu.mf'], ['a', romanl!, 'cm/romanl.mf']] as const) {
      const k = outline.findIndex((e) => e.title.startsWith(`“${code}”`));
      expect(outline[k]).toMatchObject({ file: 'cm.mf', line: 2 });
      o.s.receive({ type: 'inverse', page: outline[k]!.page, x: 0, y: 0, id: 20 + k });
      const reply = o.messages.at(-1);
      expect(reply).toMatchObject({ type: 'inverse', file: 'cm.mf', line: 2, elsewhere: { line: lineOf(file, code), tree: true } });
      expect(reply && reply.type === 'inverse' ? reply.elsewhere?.path : '').toMatch(new RegExp(`(^|/)fonts/source/public/${tail}$`));
    }
  }, 60000);

  it('stops an endless loop at the time limit and draws the next change', async () => {
    const o = open({ 'loop.mf': FONT }, 'loop.mf', { limits: { metafont: 1500 } });
    await o.settled();
    o.edit('loop.mf', 'forever: endfor end\n');
    await o.settled();
    expect(o.diagnostics()[0]!.message).toMatch(/Metafont was stopped after 1\.\d s/);
    expect(o.s.stopped).toBe(1);
    expect(o.pages()).toHaveLength(3);
    o.edit('loop.mf', FONT);
    await o.settled();
    expect(o.diagnostics()).toEqual([]);
    expect(o.pages()).toHaveLength(3);
  }, 60000);

  it('says so when Metafont cannot start (a damaged base) or is not there, never drawing nothing in silence', async () => {
    // a tool folder of the test's own: TeXforge's Metafont with a base that is not one
    const tools = path.join(scratch, 'damaged-tools');
    fs.mkdirSync(path.join(tools, 'metafont'), { recursive: true });
    for (const f of ['mf.mjs', 'mf.wasm', 'gftopk.mjs', 'gftopk.wasm']) fs.symlinkSync(path.join(resources.toolDir!, f), path.join(tools, f));
    fs.writeFileSync(path.join(tools, 'metafont', 'mf.base'), 'not a base');
    const o = open({ 'f.mf': FONT }, 'f.mf', { resources: { ...resources, toolDir: tools } });
    expect(await o.settled()).toMatchObject({ phase: 'failed', total: 0, detail: "Metafont could not start: Fatal base file error; I'm stymied" });
    expect(o.diagnostics()).toHaveLength(1);
    expect(o.diagnostics()[0]).toMatchObject({ severity: 'error', message: "Metafont could not start: Fatal base file error; I'm stymied" });
    expect(o.diagnostics()[0]!.help).toMatch(/mf\.base/);
    const p = open({ 'f.mf': FONT }, 'f.mf', { resources: { ...resources, toolDir: path.join(scratch, 'no-tools') } });
    const st = await p.settled();
    expect(st.phase).toBe('failed');
    expect(st.detail).toMatch(/^Metafont could not draw this file: .*mf\.wasm/);
  }, 60000);
});
