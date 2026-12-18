/**
 * The key a page's PDF is kept under on the `latex` route (conductor/dvi-delivery.ts `DviFeed.key`,
 * `carryOf`, `onlyMarksSpecials`): what of `DviPages.pageDvi(n)` dvips's output for page n depends
 * on. Two pages with the same key must give the same PDF, byte for byte:
 *
 *  1. the classification of specials, case by case, as dvipsk's `predospecial` reads them;
 *  2. on DVI files TeX Live's `latex` makes (the made-up documents in docs/ and one with a
 *     PSTricks picture on every page): for each page n, the pages before it are changed in every
 *     special that only marks specials (other PostScript, other lengths, so the bytes and offsets
 *     of everything after differ); the key stays the same, and dvips and Ghostscript give the same
 *     PDF as for the page unchanged. A change to a colour, a header or a font definition before it
 *     changes the key.
 *
 * Part 2 needs dvips.wasm and gs.wasm and TeX Live's `latex`; skipped without them.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as texdist from '@texforge/texdist';
import { carryOf, DviFeed, keyOf, MadeCache, madePage, onlyMarksSpecials, readsHold } from '../../src/conductor/dvi-delivery.ts';
import { commandLength, DviPages } from '../../src/dvips/dvi-pages.ts';
import { diskView, DVIPS_EPOCH, DvipsConverter, dvipsUnavailable } from '../../src/dvips/index.ts';
import type { PageRecord } from '../../src/host/engine-host.ts';
import { openDistribution } from '../../src/host/distribution.ts';
import { developmentResources } from '../../src/host/resources.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';

const enc = new TextEncoder();
const marks = (s: string | Uint8Array) => onlyMarksSpecials(typeof s === 'string' ? enc.encode(s) : s);

describe('specials on a page dvips skips', () => {
  it('only marks specials: PostScript, and anything predospecial has no case for', () => {
    for (const s of ['ps: 1 2 moveto', '" newpath 0 0 moveto', 'ps::[begin] 1 2', 'pst: x', 'html:<a href="x">', 'co', 'colour red', 'h', 'hyper', 'pdf:dest', 'land', 'p', 'pa', 'src', 'xte', 'o', 'om', 'b', 'back', '  ps: x  ', '\t" x'])
      expect(marks(s), s).toBe(true);
  });

  it('is taken as it is: the cases predospecial acts on, no-ops, blanks and bytes C may call blank', () => {
    for (const s of ['color push Red', 'color pop', 'colorstack', 'color', ' color push gray 0', 'header=pstricks.pro', 'header={x.pro} pre {1}', 'headerfoo', '!/x 1 def', '! anything', 'landscape', 'landscapes', 'papersize=210mm,297mm', 'papersizes', 'pos:x', 'src:12 a.tex', 'xtex:foo', 'om:x', 'background Red', 'backgrounds', '', '   ', '\n\t'])
      expect(marks(s), JSON.stringify(s)).toBe(false);
    expect(marks(new Uint8Array([0x85, 0x70, 0x73, 0x3a]))).toBe(false);
    expect(marks(new Uint8Array([0x20, 0xa0, 0x63, 0x6f, 0x6c]))).toBe(false);
  });

  it('carryOf keeps the counts, fnt_defs, the lead-in and what is not only a mark, in order', () => {
    const xxx = (s: string) => {
      const b = enc.encode(s);
      return [239, b.length, ...b];
    };
    const bop = [139, ...new Array(40).fill(0).map((_, i) => (i === 3 ? 7 : 0)), 0xff, 0xff, 0xff, 0xff];
    const fnt = [243, 0, ...new Array(12).fill(0), 0, 2, 'c'.charCodeAt(0), 'm'.charCodeAt(0)];
    const sk = new Uint8Array([...xxx('ps: lead'), ...bop, ...xxx('ps: a'), ...fnt, ...xxx('color push Red'), ...xxx('" b'), 140]);
    const at = xxx('ps: lead').length;
    const c = carryOf(sk, at);
    expect(c.marks).toBe(true);
    expect([...c.bytes]).toEqual([...xxx('ps: lead'), ...bop.slice(0, 41), ...fnt, ...xxx('color push Red'), 140]);
    // a different mark, of another length, and another back-pointer: the same carry
    const sk2 = new Uint8Array([...xxx('ps: lead'), ...bop.slice(0, 41), 0, 0, 0, 9, ...xxx('ps: something else entirely'), ...fnt, ...xxx('color push Red'), 140]);
    const c2 = carryOf(sk2, at);
    expect([...c2.bytes]).toEqual([...c.bytes]);
    expect(c2.marks).toBe(true);
    // without any mark: another flag
    expect(carryOf(new Uint8Array([...bop, ...fnt, 140]), 0).marks).toBe(false);
    expect(() => carryOf(new Uint8Array([...bop, 128, 65, 140]), 0)).toThrow();
  });
});

const DOCS = path.join(import.meta.dirname, 'docs');
const resources = developmentResources();
const missing = dvipsUnavailable(resources, process.env.TEXFORGE_DVIPS_PDF === 'native' ? 'native' : 'wasm');
const hasLatex = spawnSync('latex', ['--version'], { encoding: 'utf8' }).status === 0;
const CASES = fs.readdirSync(DOCS).filter((f) => /^\d\d-.*\.tex$/.test(f)).map((f) => f.slice(0, -4)).sort();

/** The DVI as the engine hands it over: a record per page, the first with the preamble. */
function records(dvi: Uint8Array): PageRecord[] {
  const pages = new DviPages(dvi);
  const out: PageRecord[] = [];
  for (let n = 1; n <= pages.pageCount; n++) {
    const b = pages.pageBytes(n);
    out.push({ bytes: n === 1 ? new Uint8Array([...pages.preamble!, ...b]) : b } as PageRecord);
  }
  return out;
}

/**
 * The DVI with every special that only marks specials on pages 1..upTo (1-based) replaced by
 * other PostScript of another length (`what` changes, in pages before upTo + 1, only those).
 */
function mutated(dvi: Uint8Array, upTo: number, what: (payload: Uint8Array, page: number) => Uint8Array | null): Uint8Array {
  const pages = new DviPages(dvi);
  const parts: Uint8Array[] = [pages.preamble!];
  for (let n = 1; n <= pages.pageCount; n++) {
    const b = pages.pageBytes(n);
    if (n > upTo) {
      parts.push(b);
      continue;
    }
    const out: number[] = [];
    let seenBop = false;
    for (let at = 0; at < b.length; ) {
      const op = b[at]!;
      const len = commandLength(b, at);
      if (op === 139) seenBop = true;
      const k = op - 238;
      const payload = op >= 239 && op <= 242 ? b.subarray(at + 1 + k, at + len) : null;
      const swap = payload && seenBop ? what(payload, n) : null;
      if (swap) out.push(242, (swap.length >>> 24) & 255, (swap.length >>> 16) & 255, (swap.length >>> 8) & 255, swap.length & 255, ...swap);
      else out.push(...b.subarray(at, at + len));
      at += len;
    }
    parts.push(new Uint8Array(out));
  }
  parts.push(new Uint8Array([248])); // the postamble begins: DviPages stops there
  return new Uint8Array(parts.flatMap((p) => [...p]));
}

const otherMark = (payload: Uint8Array, page: number) => (onlyMarksSpecials(payload) ? enc.encode(`ps: % ${'x'.repeat(page * 3 + (payload.length % 7))} ${page}`) : null);
const same = (a: Uint8Array | null, b: Uint8Array | null) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

describe.skipIf(!!missing || !hasLatex)('the page key on real DVI files', () => {
  let work: string;
  let conv: DvipsConverter;
  let files: texdist.ToolWorld;
  const dvis = new Map<string, Uint8Array>();

  beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-page-key-'));
    for (const f of fs.readdirSync(DOCS)) fs.copyFileSync(path.join(DOCS, f), path.join(work, f));
    const long = ['\\documentclass{article}', '\\usepackage{xcolor,pstricks,pst-node}', '\\begin{document}'];
    for (let i = 1; i <= 6; i++)
      long.push(`Page ${i} \\textcolor{blue}{in blue}.`, `\\begin{pspicture}(0,0)(4,2)\\pscircle[fillstyle=solid,fillcolor=red](1,1){0.${i + 2}}\\cnodeput(3,1){N${i}}{${i}}\\end{pspicture}`, '\\newpage');
    long.push('\\end{document}');
    fs.writeFileSync(path.join(work, '98-marks.tex'), long.join('\n'));
    // a header in the project, which dvips asks the calling thread for on every page
    fs.writeFileSync(path.join(work, 'keyhead.pro'), '%!\n/tfkey { 0 0 moveto 10 0 rlineto 0 10 rlineto closepath fill } def\n');
    fs.writeFileSync(path.join(work, '97-header.tex'), ['\\documentclass{article}', '\\usepackage{pstricks}', '\\special{header=keyhead.pro}', '\\begin{document}', ...[1, 2, 3].map((i) => `Page ${i}. \\special{" tfkey} \\begin{pspicture}(0,0)(2,2)\\pscircle(1,1){0.${i}}\\end{pspicture}\\newpage`), '\\end{document}'].join('\n'));
    for (const c of [...CASES, '98-marks', '97-header']) {
      for (let pass = 0; pass < 2; pass++) {
        const r = spawnSync('latex', ['-interaction=nonstopmode', `${c}.tex`], { cwd: work, encoding: 'utf8', env: { ...process.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' } });
        if (r.status !== 0) throw new Error(`latex ${c}: ${r.stdout.slice(-400)}`);
      }
      dvis.set(c, new Uint8Array(fs.readFileSync(path.join(work, `${c}.dvi`))));
    }
    const dist = await openDistribution({ resources, engine: 'pdftex' });
    files = diskView(new NodeDisk(work), dist.tree.disks);
    conv = new DvipsConverter({ resources, tree: dist.tree });
  }, 180_000);

  afterAll(async () => {
    await conv?.close();
    if (work) fs.rmSync(work, { recursive: true, force: true });
  });

  it.each([...CASES, '98-marks'])('%s: the pages before changed in their marks only: the same key, the same PDF', { timeout: 300_000 }, async (c) => {
    const dvi = dvis.get(c)!;
    const recs = records(dvi);
    let compared = 0;
    for (let n = 2; n <= recs.length; n++) {
      const other = mutated(dvi, n - 1, otherMark);
      const recs2 = records(other);
      const a = new DviFeed();
      const b = new DviFeed();
      const dviA = a.pageDvi(recs, n - 1);
      const dviB = b.pageDvi(recs2, n - 1);
      if (keyOf(dviA) === keyOf(dviB)) continue; // nothing on the pages before only marks
      expect(b.key(recs2, n - 1), `${c} page ${n}`).toBe(a.key(recs, n - 1));
      const [ra, rb] = await Promise.all([conv.page({ dvi: dviA, page: n, files, jobName: c }), conv.page({ dvi: dviB, page: n, files, jobName: c })]);
      expect(ra.status, `${c} page ${n}: ${ra.diagnostics.map((d) => d.message).join('; ')}`).not.toBe('error');
      expect(same(ra.pdf, rb.pdf), `${c} page ${n}: the same PDF`).toBe(true);
      compared++;
    }
    if (c === '98-marks' || c.includes('pstricks')) expect(compared).toBeGreaterThan(0);
  });

  it('answers ahead what the last two pages asked, as the view answers it, and the PDF is the same', { timeout: 300_000 }, async () => {
    const dvi = dvis.get('97-header')!;
    const recs = records(dvi);
    const feed = new DviFeed();
    const own = new DvipsConverter({ resources, tree: (await openDistribution({ resources, engine: 'pdftex' })).tree, workers: 1 });
    try {
      // the view as the session's records it: every question, and when it was put
      const asked: string[][] = [];
      const view = (log: string[]): texdist.ToolWorld => ({
        read: (p) => (log.push(`read ${p}`), files.read(p)),
        kind: (p) => (log.push(`kind ${p}`), files.kind(p)),
        list: (p) => (log.push(`list ${p}`), files.list(p)),
        ...(files.denied ? { denied: (p: string) => (log.push(`denied ${p}`), files.denied!(p)) } : {}),
      });
      const pdfs: Array<Uint8Array | null> = [];
      for (let i = 0; i < 4; i++) {
        const log: string[] = [];
        asked.push(log);
        const r = await own.page({ dvi: feed.pageDvi(recs, 2), page: 3, files: view(log), jobName: '97-header' });
        expect(r.status).not.toBe('error');
        pdfs.push(r.pdf);
      }
      expect(own.counts.preAnswered, JSON.stringify({ counts: own.counts, asked: asked.map((a) => a.length), first: asked[0], last: asked[3] })).toBeGreaterThan(0);
      expect(pdfs.every((p) => same(p, pdfs[0]!))).toBe(true);
      // the later jobs put the same questions to the view (ahead of the worker), so what they read is recorded as before
      expect(new Set(asked[3])).toEqual(new Set(asked[0]));
    } finally {
      await own.close();
    }
  });

  it('a name the folder listing ruled out: the page is stale when it, or a case variant, appears; not for another file', { timeout: 300_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-page-probe-'));
    try {
      fs.copyFileSync(path.join(work, 'keyhead.pro'), path.join(dir, 'keyhead.pro'));
      const view = diskView(new NodeDisk(dir), (await openDistribution({ resources, engine: 'pdftex' })).tree.disks);
      const cache = new MadeCache();
      const dvi = new DviFeed().pageDvi(records(dvis.get('97-header')!), 0);
      const made = (await madePage({ converter: conv, cache, dvi, page: 1, files: view, jobName: '97-header' }))!;
      expect(made.failed).toBe(false);
      const check = made.check!;
      // dvips looks in its working folder first for its headers: those names were ruled out by the listing
      expect(check.get('a:/p/color.pro')).toBe('-');
      expect(check.has('l:/p')).toBe(false);
      expect(check.get('r:/p/keyhead.pro')).toBeDefined();
      // TeX's own files appearing: the page stands
      fs.writeFileSync(path.join(dir, 'main.aux'), '\\relax\n');
      fs.writeFileSync(path.join(dir, '97-header.log'), 'log\n');
      expect(readsHold(check, view)).toBe(true);
      expect(cache.get(keyOf(dvi), view)).toBe(made);
      // the name looked for, in another case (found by a lookup on a volume that ignores case), or as it was
      for (const name of ['Color.pro', 'color.pro']) {
        fs.writeFileSync(path.join(dir, name), '%!\n');
        expect(readsHold(check, view), name).toBe(false);
        expect(cache.get(keyOf(dvi), view), name).toBe(null);
        fs.rmSync(path.join(dir, name));
        expect(readsHold(check, view), `${name} gone`).toBe(true);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a colour, a header or a font definition before the page changes its key', () => {
    const dvi = dvis.get('98-marks')!;
    const recs = records(dvi);
    const n = 3;
    const key = new DviFeed().key(recs, n - 1);
    const changed = (what: (payload: Uint8Array, page: number) => Uint8Array | null) => new DviFeed().key(records(mutated(dvi, n - 1, what)), n - 1);
    const text = (p: Uint8Array) => new TextDecoder('latin1').decode(p);
    expect(changed((p) => (/^color push/.test(text(p)) ? enc.encode(text(p).replace('blue', 'red')) : null))).not.toBe(key);
    expect(changed((p) => (/^color push/.test(text(p)) ? enc.encode(`header=other.pro`) : null))).not.toBe(key);
    expect(changed((p) => (onlyMarksSpecials(p) ? enc.encode('src:1 x.tex') : null))).not.toBe(key);
    // and the marks alone keep it
    expect(changed(otherMark)).toBe(key);
  });
});
