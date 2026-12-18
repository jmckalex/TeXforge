import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Tests never use the user's own data folder (~/Library/Application Support/TeXforge), which is
// where developmentResources() falls back to without TEXFORGE_DATA_DIR. Unless one is set, the
// tests get a folder of their own, kept between runs so that formats and font caches are made once.
const dataDir = process.env.TEXFORGE_DATA_DIR || path.join(os.tmpdir(), 'texforge-test-data');
process.env.TEXFORGE_DATA_DIR = dataDir;

// Several agents and people share this machine: keep the worker count low.
// Run one package's tests with:  npx vitest run packages/<name>
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'corpus/test/**/*.test.ts'],
    maxWorkers: 2,
    minWorkers: 1,
    testTimeout: 60_000,
    passWithNoTests: true,
    env: { TEXFORGE_DATA_DIR: dataDir },
  },
});
