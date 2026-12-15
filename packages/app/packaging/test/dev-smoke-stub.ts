/**
 * The development smoke test (test/smoke/smoke.e2e.ts) on the current sources with the stub
 * session in place of the real one. While `src/core/session-factory.ts` names @texforge/core's
 * session, two of that test's steps fail on the real session's status sequence (it asserts the
 * stub's `booting, typesetting, settled`); this separates a change to the shell (the packaging
 * edits to src/main/main.ts, say) from the switch of session.
 *
 * Builds with the app's own esbuild configurations (bin/build.ts `configs()`) into
 * dist-app/stub-check/out, `./session-factory.ts` of src/core/main.ts redirected to the stub, as
 * packages/preview/bin/app-with-fixture.ts redirects it to its fixture; copies the smoke test
 * beside it (it launches the directory two levels above itself) and runs it.
 *
 *   node packages/app/packaging/test/dev-smoke-stub.ts
 */

import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import * as esbuild from 'esbuild';
import { MUPDF_WASM_FILE, mupdfWasm } from '@texforge/preview/assets';

import { appDir, configs } from '../../bin/build.ts';
import { copyFileIcons } from '../../bin/copy-file-icons.ts';

const here = path.join(appDir, 'dist-app', 'stub-check');

await rm(here, { recursive: true, force: true });
await mkdir(path.join(here, 'out', 'renderer'), { recursive: true });
await mkdir(path.join(here, 'test', 'smoke'), { recursive: true });
const factory = path.join(here, 'stub-factory.ts');
await writeFile(
  factory,
  `import { createStubSession } from ${JSON.stringify(path.join(appDir, 'src/core/stub-session.ts'))};\n` +
    'export const sessionFactory = (context: Parameters<typeof createStubSession>[0]) => createStubSession(context);\n',
);
const stub: esbuild.Plugin = {
  name: 'stub-session',
  setup(b) {
    b.onResolve({ filter: /^\.\/session-factory\.ts$/ }, (a) => (path.resolve(a.resolveDir) === path.join(appDir, 'src', 'core') ? { path: factory } : undefined));
  },
};
await Promise.all(
  configs().map(({ name, options }) =>
    esbuild.build({
      ...options,
      logLevel: 'error',
      outfile: path.join(here, 'out', path.relative(path.join(appDir, 'out'), path.resolve(appDir, options.outfile!))),
      plugins: name === 'core' ? [stub] : options.plugins,
    }),
  ),
);
await copyFile(path.join(appDir, 'src/renderer/index.html'), path.join(here, 'out/renderer/index.html'));
await copyFile(mupdfWasm, path.join(here, 'out/renderer', MUPDF_WASM_FILE));
await copyFileIcons(path.join(here, 'out/renderer'));
await writeFile(path.join(here, 'package.json'), JSON.stringify({ name: 'texforge-stub-check', productName: 'TeXforge', version: '0.0.0', main: 'out/main.cjs' }));
await copyFile(path.join(appDir, 'test/smoke/smoke.e2e.ts'), path.join(here, 'test/smoke/smoke.e2e.ts'));

execFileSync(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=180000', path.join(here, 'test/smoke/smoke.e2e.ts')], { stdio: 'inherit' });
