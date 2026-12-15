// The resources test's child process (resources.test.ts): open a project with the resources
// given as JSON (or the development layout with "dev"), wait until it settles, export it with the
// wasm engine, and print one JSON line with what happened.
import type { SessionMessage } from '@texforge/protocol';
import { Session } from '../../../src/session/session.ts';
import type { SessionResources } from '../../../src/host/resources.ts';

const [, , resourcesArg, root, cacheDir, out] = process.argv;
const resources = resourcesArg === 'dev' ? undefined : (JSON.parse(resourcesArg!) as SessionResources);
const seen: string[] = [];
let phase = '';
let exported: { ok: boolean; path?: string; diagnostics: unknown[] } | null = null;
let pages = 0;
let wake: (() => void) | null = null;
const session = new Session(
  {
    emit: (m: SessionMessage) => {
      seen.push(m.type);
      if (m.type === 'status') phase = m.phase;
      if (m.type === 'page') pages = Math.max(pages, m.index + 1);
      if (m.type === 'export') exported = m;
      wake?.();
    },
    cacheDir: cacheDir!,
  },
  resources ? { resources } : {},
);
const until = (f: () => boolean, ms: number) =>
  new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    const check = () => {
      if (f()) {
        clearTimeout(t);
        wake = null;
        resolve(true);
      }
    };
    wake = check;
    check();
  });
session.receive({ type: 'open', root: root!, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 } } });
const settled = await until(() => phase === 'settled' || phase === 'failed', 120_000);
session.receive({ type: 'export', to: out!, engine: 'wasm', id: 1 });
const done = await until(() => exported !== null, 120_000);
session.dispose();
console.log(JSON.stringify({ settled, phase, pages, done, exported }));
process.exit(0);
