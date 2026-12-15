import { defineConfig } from 'vitest/config';

// Several agents and people share this machine: keep the worker count low.
// Run one package's tests with:  npx vitest run packages/<name>
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'corpus/test/**/*.test.ts'],
    maxWorkers: 2,
    minWorkers: 1,
    testTimeout: 60_000,
    passWithNoTests: true,
  },
});
