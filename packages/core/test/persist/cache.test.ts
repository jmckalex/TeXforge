// Saved typesetting on disk (persist/cache.ts): a manifest written last names files checked by
// their hash; what does not check is not used and the entry goes; writes are whole or not at all;
// the caps keep the cache small, least recently used first, never an entry a session uses.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { decodeCold, encodeCold, entryName, parseManifest, TypesetCache, writeAtomic } from '../../src/persist/cache.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-cache-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const KEY = 'a'.repeat(64);

function cold(seed: number, kib = 4): { bytes: number; pages: Uint32Array; blob: Uint8Array } {
  const blob = new Uint8Array(kib * 1024);
  for (let i = 0; i < blob.length; i++) blob[i] = (i * 31 + seed * 7) & 0xff;
  return { bytes: 16 * 4096, pages: Uint32Array.from([1, 4, 9]), blob };
}

/** One saved entry: two checkpoints and a state. */
function save(cache: TypesetCache, name: string, o: { key?: string; kib?: number; state?: Uint8Array } = {}) {
  const a = cache.writeNode(name, cold(1, o.kib));
  const b = cache.writeNode(name, cold(2, o.kib));
  return cache.commit(name, { key: o.key ?? KEY, root: '/x', main: 'main.tex', engine: 'pdflatex', pages: 3, now: 1735732800, dateRead: null, nodes: [{ ...a, parent: null }, { ...b, parent: 0 }] }, o.state ?? new TextEncoder().encode('the state'));
}

describe('the typeset cache', () => {
  it('writes and reads an entry back, checked; another key is not read', () => {
    const cache = new TypesetCache({ dir: path.join(tmp, `c${++n}`) });
    const name = entryName('/x', 'main.tex', 'pdflatex');
    const m = save(cache, name);
    expect(m.nodes.length).toBe(2);
    const e = cache.read(name, KEY)!;
    expect(new TextDecoder().decode(e.state)).toBe('the state');
    const c = cache.readNode(e, 1);
    expect([...c.pages]).toEqual([1, 4, 9]);
    expect(Buffer.compare(Buffer.from(c.blob), Buffer.from(cold(2).blob))).toBe(0);
    expect(cache.read(name, 'b'.repeat(64))).toBeNull();
    // not removed for another key: it may be the right one again (the settings changed back)
    expect(cache.read(name, KEY)).not.toBeNull();
  });

  it('a state or checkpoint that does not check is not used, and the entry goes', () => {
    const cache = new TypesetCache({ dir: path.join(tmp, `c${++n}`) });
    const name = entryName('/y', 'main.tex', 'pdflatex');
    save(cache, name);
    const folder = path.join(cache.dir, name);
    const ck = fs.readdirSync(folder).find((f) => f.endsWith('.ck'))!;
    const b = fs.readFileSync(path.join(folder, ck));
    b[40]! ^= 1;
    fs.writeFileSync(path.join(folder, ck), b);
    const e = cache.read(name, KEY)!;
    expect(() => cache.readNode(e, 0) && cache.readNode(e, 1)).toThrow(/does not check/);
    save(cache, name);
    const st = fs.readdirSync(folder).find((f) => f.startsWith('state-'))!;
    fs.appendFileSync(path.join(folder, st), 'x');
    expect(cache.read(name, KEY)).toBeNull();
    expect(fs.existsSync(folder)).toBe(false);
  });

  it('a manifest names only files this module makes', () => {
    const good = { format: 2, key: KEY, root: '/', main: 'm', engine: 'e', saved: 0, pages: 0, now: 1735732800, dateRead: { entry: 3, clock: 12 }, total: 0, state: { file: `state-${KEY}.bin`, sha256: KEY, size: 1, raw: 1 }, nodes: [] };
    expect(parseManifest(JSON.stringify(good)).key).toBe(KEY);
    for (const bad of [
      { ...good, state: { ...good.state, file: '../../etc/passwd' } },
      { ...good, nodes: [{ file: '../x.ck', sha256: KEY, size: 1, parent: null, memory: 4096 }] },
      { ...good, nodes: [{ file: `${KEY}.ck`, sha256: KEY, size: 1, parent: 0, memory: 4096 }] },
      { ...good, format: 1 },   // a save from before the date cells: not read
      { ...good, format: 3 },
      { ...good, now: undefined },
      { ...good, dateRead: { entry: -1, clock: 0 } },
      { ...good, key: 'short' },
    ]) expect(() => parseManifest(JSON.stringify(bad))).toThrow();
  });

  it('a checkpoint file is checked for shape', () => {
    const c = cold(3);
    const f = encodeCold(c);
    const back = decodeCold(f);
    expect(back.bytes).toBe(c.bytes);
    expect(() => decodeCold(f.subarray(0, f.length - 1))).toThrow();
    const wrong = Buffer.from(f);
    wrong.write('XXXX', 0, 'latin1');
    expect(() => decodeCold(wrong)).toThrow();
  });

  it('writes whole or not at all: a failed write leaves neither the file nor a temporary one', () => {
    const dir = path.join(tmp, `w${++n}`);
    fs.mkdirSync(dir);
    writeAtomic(path.join(dir, 'f'), 'one');
    // a directory in the way: the rename fails, the old content stays, no temporary file is left
    fs.mkdirSync(path.join(dir, 'g'));
    fs.writeFileSync(path.join(dir, 'g', 'x'), '');
    expect(() => writeAtomic(path.join(dir, 'g'), 'two')).toThrow();
    expect(fs.readdirSync(dir).sort()).toEqual(['f', 'g']);
    expect(fs.readFileSync(path.join(dir, 'f'), 'utf8')).toBe('one');
    expect(() => writeAtomic(path.join(dir, 'missing', 'f'), 'x')).toThrow();
  });

  it('a new save removes what the last one wrote and this one does not name', () => {
    const cache = new TypesetCache({ dir: path.join(tmp, `c${++n}`) });
    const name = entryName('/z', 'main.tex', 'pdflatex');
    save(cache, name);
    const a = cache.writeNode(name, cold(9));
    cache.commit(name, { key: KEY, root: '/z', main: 'main.tex', engine: 'pdflatex', pages: 1, now: 1735732800, dateRead: { entry: 7, clock: 40 }, nodes: [{ ...a, parent: null }] }, new Uint8Array([1, 2, 3]));
    const files = fs.readdirSync(path.join(cache.dir, name)).sort();
    expect(files.filter((f) => f.endsWith('.ck'))).toEqual([a.file]);
    expect(files.filter((f) => f.startsWith('state-')).length).toBe(1);
  });

  it('keeps within the caps: least recently used first, over the per-project cap at once, never one in use', () => {
    const dir = path.join(tmp, `c${++n}`);
    const big = new TypesetCache({ dir, capBytes: 1e9, projectCapBytes: 1e9 });
    const names = ['/a', '/b', '/c', '/d'].map((r) => entryName(r, 'main.tex', 'pdflatex'));
    let t = Date.now() / 1000 - 100;
    for (const name of names) {
      save(big, name, { kib: 64 });
      const used = path.join(dir, name, 'used');
      fs.utimesSync(used, t, t);
      t += 10;
    }
    const each = big.entries()[0]!.bytes;
    // the oldest (/a) is in use: /b goes first, then /c
    const release = big.hold(names[0]!);
    const small = new TypesetCache({ dir, capBytes: each * 2 + 10, projectCapBytes: 1e9 });
    small.evict();
    expect(small.entries().map((e) => e.name).sort()).toEqual([names[0]!, names[3]!].sort());
    release();
    const one = new TypesetCache({ dir, capBytes: each + 10, projectCapBytes: 1e9 });
    one.evict();
    expect(one.entries().map((e) => e.name)).toEqual([names[3]!]);
    // over the per-project cap: gone, even in use
    const tiny = new TypesetCache({ dir, capBytes: 1e9, projectCapBytes: each - 1 });
    const r2 = tiny.hold(names[3]!);
    tiny.evict();
    expect(tiny.entries()).toEqual([]);
    r2();
    // Clear
    save(big, names[1]!);
    big.clear();
    expect(big.size()).toBe(0);
  });
});
