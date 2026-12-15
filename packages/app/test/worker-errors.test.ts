/**
 * A worker the build ships but that cannot be started is a loud error, never a quiet fall-back to
 * main's thread (integration pass; the packaged smoke test checks the working case: a .bib parsed
 * and Find in Project searched in worker threads, the word count in the tools web worker).
 */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BibService, type BibContext } from '../src/main/assist/bib-service.ts';
import { SearchHost } from '../src/main/project-tools/search-host.ts';

let dir = '';
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-worker-errors-')));
  await writeFile(path.join(dir, 'refs.bib'), '@book{k, title={T}, year=2000}\n');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const ctx = (): BibContext => ({ root: dir, main: 'main.tex', outside: 'any', covers: () => false });

describe('a worker that cannot be started', () => {
  it('bibliographies: said on the console and in the answer; nothing parsed on main’s thread', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const s = new BibService({ workerFile: path.join(dir, 'no-such-worker.cjs'), notify: () => undefined });
    try {
      const out = await s.load(1, ctx(), ['refs'], {});
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ status: 'error' });
      expect((out[0] as { message: string }).message).toMatch(/bibliography worker could not be started/);
      expect(s.timings).toEqual([]);
      expect(said).toHaveBeenCalledOnce();
      // asked again: the same answer, not said again
      await s.load(1, ctx(), ['refs'], {});
      expect(said).toHaveBeenCalledOnce();
    } finally {
      s.dispose();
    }
  });

  it('bibliographies without a worker file (the unit tests) are parsed here, thread 0', async () => {
    const s = new BibService({ workerFile: null, notify: () => undefined });
    try {
      const out = await s.load(1, ctx(), ['refs'], {});
      expect(out[0]).toMatchObject({ status: 'ok', count: 1 });
      expect(s.timings.map((t) => t.thread)).toEqual([0]);
    } finally {
      s.dispose();
    }
  });

  it('Find in Project: said on the console, and the panel gets the reason', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const host = new SearchHost(path.join(dir, 'no-such-worker.cjs'));
    try {
      const r = await host.search(1, { root: dir, files: [{ path: 'refs.bib', size: 31, outside: false }], options: { query: 'T', regex: false, matchCase: false, wholeWord: false }, buffers: [], readsOutside: false });
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/could not start its worker/);
      expect(r.thread).toBeUndefined();
      expect(said).toHaveBeenCalledOnce();
    } finally {
      host.dispose();
    }
  });
});
