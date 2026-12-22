// One-time preparation (host/prepare.ts, docs/10 §3a): formats keyed without the project's
// shell-escape level, as TeX Live builds them; how many workers at once; a face made in a worker
// asked for once per session. The builds themselves are in integration/luatex.test.ts and the
// application's beta e2e.
import { describe, expect, it, vi } from 'vitest';
import { FaceWork } from '../../src/conductor/face-work.ts';
import { openDistribution } from '../../src/host/distribution.ts';
import { engineBuildId, formatKey, formatRecipe } from '../../src/host/format.ts';
import { luaVarDir } from '../../src/host/luatex-var.ts';
import { workerLimit } from '../../src/host/prepare.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { atFormatBase, formatBuild, formatTreeOf } from '../../src/host/tree.ts';

describe('a format whatever the project’s shell-escape level', () => {
  it('one key for every level (TeX Live builds formats once, at its default), though the trees differ in /t/0', async () => {
    const r = defaultResources();
    for (const [engine, kind] of [['pdftex', 'latex'], ['luatex', 'lualatex'], ['xetex', 'xelatex']] as const) {
      const at = await Promise.all((['off', 'restricted', 'full'] as const).map((shellEscape) => openDistribution({ resources: r, engine, shellEscape })));
      const keys = at.map((d) => formatKey(d.tree, formatRecipe(kind), engineBuildId(r.engineDir, formatBuild(kind))));
      expect(new Set(keys).size, kind).toBe(1);
      expect(new Set(at.map((d) => d.tree.fingerprint)).size, kind).toBe(3);
      expect(at[1]!.tree.formatBase, 'the default level is its own base').toBeUndefined();
      expect(formatTreeOf(at[2]!.tree).fingerprint).toBe(at[1]!.tree.fingerprint);
    }
  });
  it("LuaLaTeX's cache tree is one for every level too", async () => {
    const r = defaultResources();
    const id = engineBuildId(r.engineDir, formatBuild('lualatex'));
    const dirs = await Promise.all((['off', 'restricted', 'full'] as const).map(async (shellEscape) => luaVarDir(r, (await openDistribution({ resources: r, engine: 'luatex', shellEscape })).tree, id)));
    expect(new Set(dirs).size).toBe(1);
  });
  it('atFormatBase: the default level’s trees with the formats mounted, and any disks added after', async () => {
    const d = await openDistribution({ engine: 'luatex', shellEscape: 'full' });
    const base = d.tree.formatBase!;
    const t = { ...d.tree, formats: { lualatex: { fmt: '/t/99/lualatex.fmt', progname: 'lualatex' } } };
    const b = atFormatBase(t);
    expect(b.disks.slice(0, base.disks.length)).toEqual(base.disks);
    expect(b.formats).toEqual(t.formats);
    expect(b.fingerprint.startsWith(base.fingerprint)).toBe(true);
    expect(atFormatBase(base)).toBe(base);
  });
});

describe('workers at once', () => {
  it('one under 12 GB (memory as one build needs), two from 12 GB', () => {
    expect(workerLimit(8 * 2 ** 30)).toBe(1);
    expect(workerLimit(12 * 2 ** 30)).toBe(2);
    expect(workerLimit(64 * 2 ** 30)).toBe(2);
  });
});

describe('FaceWork', () => {
  const file = '/t/5/fonts/opentype/public/fandol/FandolSong-Regular.otf';
  it('asks only while other sessions are open, once per face; alone, the run builds it and the tree gets it from a job in the background', async () => {
    vi.useFakeTimers();
    try {
      let others = false;
      const asked: string[][] = [];
      const w = new FaceWork(
        (faces) => {
          asked.push(faces.map((f) => f.face));
          return Promise.resolve(faces.map((f) => f.face));
        },
        () => others,
      );
      const hei = '/t/5/fonts/opentype/public/fandol/FandolHei-Regular.otf';
      expect(w.wants('fandolsong-regular', file)).toBeNull();
      expect(w.wants('fandolsong-regular', file), 'once').toBeNull();
      expect(w.wants('fandolhei-regular', hei)).toBeNull();
      expect(asked).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(asked, 'the faces missed within a second, in one job').toEqual([['fandolsong-regular', 'fandolhei-regular']]);
      others = true;
      const kai = '/t/5/fonts/opentype/public/fandol/FandolKai-Regular.otf';
      const r = w.wants('fandolkai-regular', kai);
      expect(r).toEqual({ face: 'fandolkai-regular', file: kai, sub: null });
      expect(await w.make(r!)).toBe(true);
      expect(w.wants('fandolkai-regular', kai), 'tried once').toBeNull();
      // A font not in the trees (the project's): built by the run, for the session only.
      expect(w.wants('mine', '/p/fonts/mine.otf')).toBeNull();
      others = false;
      expect(w.wants('mine', '/p/fonts/mine.otf')).toBeNull();
      await vi.advanceTimersByTimeAsync(1000);
      expect(asked).toEqual([['fandolsong-regular', 'fandolhei-regular'], ['fandolkai-regular']]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a worker that fails or is missing: false, and the run builds the face', async () => {
    const r = { face: 'fandolsong-regular', file, sub: null };
    expect(await new FaceWork(() => Promise.reject(new Error('no')), () => true).make(r)).toBe(false);
    expect(await new FaceWork(() => null, () => true).make(r)).toBe(false);
    expect(await new FaceWork(() => Promise.resolve([]), () => true).make(r)).toBe(false);
  });
});
