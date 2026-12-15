// The engine host with the real engine: a checkpoint is both halves (memory in the store, host
// state from the engine and the timeline's mark), and a run restored from one, run to the end,
// equals the uninterrupted run byte for byte (docs/06 §8, with the engine).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../../src/host/engine-host.ts';
import { findTree, REPO_ROOT } from '../../src/host/tree.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import { compareHosts } from '../../src/conductor/oracle/compare.ts';

const tree = findTree();
const article = fs.readFileSync(path.join(REPO_ROOT, 'corpus/article/main.tex'));
const NOW = 1735732800;

function host() {
  return new EngineHost({ project: new MemoryDisk({ 'main.tex': article }), main: 'main.tex', now: NOW, tree: tree! });
}

describe.skipIf(!tree)('engine host', () => {
  it('runs a document in slices, cutting pages at page yields', async () => {
    const h = host();
    await h.boot();
    expect(h.status).toBe('ready');
    let slices = 0;
    while (h.status === 'ready') {
      h.slice(997);
      slices++;
    }
    expect(h.status).toBe('finished');
    expect(h.history).toBeLessThan(3);
    expect(h.pages.length).toBe(6);
    const pdf = h.vfs.overlayFile('/p/main.pdf')!;
    // The pages are consecutive pieces of the PDF stream.
    let at = 0;
    for (const p of h.pages) {
      expect(Buffer.from(pdf.subarray(at, at + p.bytes.length)).equals(Buffer.from(p.bytes))).toBe(true);
      at += p.bytes.length;
    }
    expect(slices).toBeGreaterThan(10);
    h.dispose();
  });

  it('projectChanges lists a file reported with the text it already had, with its version', () => {
    // No override (the folder's text stands) but a version: a host given these changes knows it.
    const other = new TextEncoder().encode('other\n');
    const h = new EngineHost({ project: new MemoryDisk({ 'main.tex': article, 'other.tex': other }), main: 'main.tex', now: NOW, tree: tree! });
    h.apply([
      { file: 'main.tex', version: 2, text: article },
      { file: 'gone.tex', version: 1, deleted: true },
      { file: 'other.tex', version: 1, text: new TextEncoder().encode('changed\n') },
    ]);
    expect(h.vfs.project.overrides.has('main.tex')).toBe(false);
    const changes = h.projectChanges();
    expect(changes.map((c) => [c.file, c.version, c.deleted ? 'deleted' : new TextDecoder().decode(c.text!).slice(0, 7)])).toEqual([
      ['gone.tex', 1, 'deleted'],
      ['main.tex', 2, new TextDecoder().decode(article).slice(0, 7)],
      ['other.tex', 1, 'changed'],
    ]);
    const g = new EngineHost({ project: new MemoryDisk({ 'main.tex': article, 'other.tex': other }), main: 'main.tex', now: NOW, tree: tree! });
    g.apply(changes);
    expect(g.vfs.versionOf('main.tex')).toBe(2);
    expect(g.vfs.versionOf('gone.tex')).toBe(1);
    expect(g.vfs.project.overrides.has('main.tex')).toBe(false);
    h.dispose();
    g.dispose();
  });

  it('restore(take()) then run to the end equals the uninterrupted run, at several points', async () => {
    const straight = host();
    await straight.boot();
    while (straight.status === 'ready') straight.slice(1 << 20);
    const end = straight.clockNow;

    const h = host();
    await h.boot();
    const cps = [];
    for (const f of [0.1, 0.35, 0.6, 0.9]) {
      const c = Math.floor(end * f);
      while (h.status === 'ready' && h.clockNow < c) h.slice(c - h.clockNow);
      cps.push(h.take('page'));
    }
    while (h.status === 'ready') h.slice(1 << 20);
    expect(compareHosts(h, straight)).toBeNull();
    for (const cp of cps.reverse()) {
      h.restore(cp);
      expect(h.clockNow).toBe(cp.clock);
      expect(h.pages.length).toBe(cp.pages);
      while ((h.status as string) === 'ready') h.slice(4093);
      expect(compareHosts(h, straight)).toBeNull();
    }
    h.dispose();
    straight.dispose();
  });

  it('cuts off an endless loop in expansion (poll watchdog) and one through the main loop (clock watchdog)', async () => {
    for (const [body, why, opts] of [
      ['\\def\\a{\\a}\\a', 'abort', { pollLimit: 2000 }],
      ['\\def\\a{\\relax\\a}\\a', 'watchdog', { loopLimit: 300_000 }],
    ] as const) {
      const h = new EngineHost({ project: new MemoryDisk({ 'main.tex': `\\documentclass{article}\\begin{document}x${body}\\end{document}` }), main: 'main.tex', now: NOW, tree: tree!, ...opts });
      await h.boot();
      while ((h.status as string) === 'ready') h.slice(50_000);
      expect(h.status).toBe('dead');
      expect(h.death?.why).toBe(why);
      expect(h.diagnostics.at(-1)!.kind).toBe('watchdog');
      h.dispose();
    }
  });

  it('an \\input file: an edit that keeps the number of digits of its size is invalid from its line, one that adds a digit from the lookup (patch 0015)', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const chap = 'First line.\n' + 'x'.repeat(70) + '\nLast line.\n';   // 94 bytes: 98, then 104
    const at = chap.indexOf('Last');
    const finished = async () => {
      const h = new EngineHost({
        project: new MemoryDisk({ 'main.tex': '\\documentclass{article}\\begin{document}\\input{chap}\\end{document}\n', 'chap.tex': chap }),
        main: 'main.tex',
        now: NOW,
        tree: tree!,
      });
      await h.boot();
      while (h.status === 'ready') h.slice(50_000);
      expect(h.status).toBe('finished');
      return h;
    };
    const h = await finished();
    const digits = h.vfs.journal.entries.filter((e) => e.kind === 'probe' && e.path === '/p/chap.tex' && e.digits === 2);
    expect(digits).toHaveLength(4);   // chap, then chap.tex: LaTeX's file hooks, then \IfFileExists
    expect(h.vfs.journal.entries.some((e) => e.kind === 'stat' && e.path === '/p/chap.tex')).toBe(false);
    const same = h.apply([{ file: 'chap.tex', version: 1, edits: [{ from: at, to: at, insert: enc('More') }] }]);
    expect(same?.cause).toBe(`read of /p/chap.tex at byte ${at}`);
    expect(same!.journalIndex).toBeGreaterThan(digits.at(-1)!.index);
    h.dispose();

    const g = await finished();
    const more = g.apply([{ file: 'chap.tex', version: 1, edits: [{ from: at, to: at, insert: enc('x'.repeat(10)) }] }]);
    expect(more?.cause).toBe('size digits /p/chap.tex');
    g.dispose();
  });
});

describe('the cache tree /v and the journal (LuaTeX font caches)', () => {
  const flags = (w: boolean) => ({ read: !w, write: w, create: w, truncate: w, append: false });
  const write = (h: EngineHost, p: string, text: string) => {
    const fd = h.vfs.open(p, flags(true));
    expect(fd).toBeGreaterThan(0);
    h.vfs.write(fd, new TextEncoder().encode(text), 0);
    h.vfs.close(fd);
  };
  // No engine runs: the VFS is driven as the engine would drive it.
  const mk = (cache: MemoryDisk) =>
    new EngineHost({ project: new MemoryDisk({ 'main.tex': 'x' }), main: 'main.tex', now: NOW, tree: { label: 't', kind: 'test', disks: [], fingerprints: [], fingerprint: 't', env: {}, formats: { lualatex: { fmt: 'lualatex', progname: 'lualatex' } } }, format: 'lualatex', cache });

  it('a cache file looked for, absent, then written marks the journal from the miss; one written and removed (a writability test) does not', () => {
    const cache = new MemoryDisk({ 'fonts/a.luc': 'cached' });
    cache.mkdir('fonts');
    const h = mk(cache);
    expect(h.kind).toBe('luatex');
    expect(h.args).not.toContain('-no-parse-first-line');
    h.vfs.stat('/p/main.tex', 'full');
    // Found: no mark.
    expect(h.vfs.stat('/v/fonts/a.luc', 'full')).not.toBeNull();
    expect(h.cacheInvalidation).toBeNull();
    // The writability test: absent, written, removed.
    expect(h.vfs.stat('/v/m_t_x_t_e_s_t.tmp', 'full')).toBeNull();
    write(h, '/v/m_t_x_t_e_s_t.tmp', '');
    h.vfs.unlink('/v/m_t_x_t_e_s_t.tmp');
    expect(h.cacheInvalidation).toBeNull();
    // A cache built: absent at journal index n, written later.
    h.vfs.stat('/p/other.tex', 'full');
    const n = h.journalLength;
    expect(h.vfs.stat('/v/fonts/b.luc', 'full')).toBeNull();
    h.vfs.stat('/p/third.tex', 'full');
    write(h, '/v/fonts/b.luc', 'built');
    expect(h.journalLength).toBeGreaterThan(n);
    expect(h.cacheInvalidation).toBe(n);
    h.clearCacheInvalidation();
    expect(h.cacheInvalidation).toBeNull();
    // A file that was there, written again: no mark (no run saw it absent).
    write(h, '/v/fonts/a.luc', 'rewritten');
    expect(h.cacheInvalidation).toBeNull();
    h.dispose();
  });
});
