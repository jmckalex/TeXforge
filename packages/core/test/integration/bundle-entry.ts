// Bundled to CommonJS by bundle.test.ts, as the app bundles its core process (esbuild, node24,
// cjs): the session must load and typeset without import.meta. Prints one JSON line.
import { createSession } from '@texforge/core';
import type { SessionMessage } from '@texforge/protocol';

const [root, main] = process.argv.slice(2);
const kinds: Record<string, number> = {};
let provisional = 0;
const t0 = Date.now();
const host = createSession({
  emit: (m: SessionMessage) => {
    kinds[m.type] = (kinds[m.type] ?? 0) + 1;
    if (m.type === 'page' && m.output.kind === 'pdf-objects') kinds['pdf-objects'] = (kinds['pdf-objects'] ?? 0) + 1;
    if (m.type === 'page' && m.provisional) provisional++;
    if (m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed')) {
      process.stdout.write(JSON.stringify({ phase: m.phase, detail: m.detail ?? null, total: m.total ?? null, kinds, provisional, ms: Date.now() - t0 }) + '\n');
      void host.dispose();
      process.exit(0);
    }
  },
  cacheDir: '/tmp',
});
host.receive({ type: 'open', root: root!, main: main!, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 } } });
setTimeout(() => {
  process.stdout.write(JSON.stringify({ phase: 'timeout', kinds }) + '\n');
  process.exit(1);
}, 240_000).unref();
