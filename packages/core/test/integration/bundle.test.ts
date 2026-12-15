// The app's core process is an esbuild CommonJS bundle, where `import.meta` is empty: core and
// texdist must find the engine, the trees and their own data files without it (host/locate.ts,
// texdist src/locate.ts). Bundle a session the way packages/app/bin/build.ts bundles the core,
// run it on corpus/article in a child process, and expect pdf-objects pages and settled.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as esbuild from 'esbuild';
import { REPO_ROOT } from '../../src/host/tree.ts';

const here = path.dirname(new URL(import.meta.url).pathname);

describe('the session in a CommonJS bundle (as the app runs it)', () => {
  it('loads without import.meta and typesets corpus/article', { timeout: 300_000 }, async () => {
    // The bundle lives in the repository, as packages/app/out/core.cjs does; it is run from elsewhere.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-bundle-'));
    const outDir = path.join(REPO_ROOT, 'packages/core/build/bundle-test');
    try {
      const out = path.join(outDir, 'core.cjs');
      await esbuild.build({ entryPoints: [path.join(here, 'bundle-entry.ts')], outfile: out, bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'error', absWorkingDir: REPO_ROOT });
      const code = fs.readFileSync(out, 'utf8');
      expect(code).toContain('ConfinedDisk'); // texdist is in the bundle (the dynamic import was followed)
      // Run from the scratch directory, so nothing is found relative to the working directory by accident.
      const res = execFileSync(process.execPath, [out, path.join(REPO_ROOT, 'corpus/article'), 'main.tex'], {
        cwd: dir,
        env: { ...process.env, TEXFORGE_DATA_DIR: process.env.TEXFORGE_DATA_DIR ?? path.join(REPO_ROOT, 'packages/core/build/test-data') },
        encoding: 'utf8',
        timeout: 280_000,
      });
      const r = JSON.parse(res.trim().split('\n').at(-1)!);
      expect(r.phase).toBe('settled');
      expect(r.total).toBe(6);
      expect(r.kinds['pdf-objects']).toBeGreaterThanOrEqual(6);
      expect(r.kinds.resources).toBeGreaterThan(0);
      expect(r.kinds.sync).toBeGreaterThanOrEqual(6);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
