/**
 * Where texdist finds its own files (src/locate.ts), as ES modules and inside a CommonJS bundle
 * (the app's core process): the integration replaced `import.meta.url` at load time, which a
 * bundle leaves empty. The bundled case runs in packages/core/test/integration/bundle.test.ts;
 * here, the module's answers and a CommonJS bundle of it alone.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { requireHere, texdistDir } from '../src/locate.ts';

const pkg = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'texforge-locate-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('texdist locate', () => {
  it('finds the package directory and loads CommonJS dependencies from ES modules', () => {
    expect(texdistDir()).toBe(pkg);
    expect(fs.existsSync(nodePath.join(texdistDir(), 'data', 'texmf-tl2025.cnf'))).toBe(true);
    expect(typeof requireHere()('xz-decompress')).toBe('object');
  });

  it('in a CommonJS bundle (import.meta empty): found from the bundle file inside the repository, or by TEXFORGE_TEXDIST_DIR', async () => {
    const out = nodePath.join(pkg, 'build', 'locate-test', 'locate.cjs');
    await esbuild.build({
      stdin: { contents: `const l = require(${JSON.stringify(nodePath.join(pkg, 'src', 'locate.ts'))}); console.log(JSON.stringify({ dir: l.texdistDir(), xz: typeof l.requireHere()('xz-decompress') }));`, resolveDir: pkg, loader: 'ts' },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: out,
      logLevel: 'silent',
    });
    try {
      const run = (env: Record<string, string>) => JSON.parse(execFileSync(process.execPath, [out], { cwd: tmp, env: { ...process.env, ...env }, encoding: 'utf8' })) as { dir: string; xz: string };
      expect(run({})).toEqual({ dir: pkg, xz: 'object' });
      expect(run({ TEXFORGE_TEXDIST_DIR: pkg }).dir).toBe(pkg);
    } finally {
      fs.rmSync(nodePath.dirname(out), { recursive: true, force: true });
    }
  });
});
