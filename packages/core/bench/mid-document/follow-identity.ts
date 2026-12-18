// The follow search may change how fast it runs, never what is sent (handover/perf-mid-document.md,
// cause 3). Over every corpus document, fuzzed edits replayed through the session on the oracle's
// virtual clock: each `forward` message with its place in the message stream and its clock, and a
// hash of every message per document. Run it with two copies of the core and compare the files.
//
//   node packages/core/bench/mid-document/follow-identity.ts --out after.jsonl [--edits 30]
//     [--seed 101] [--only a,b] [--skip a,b]
//   TF_CORE=<copy>/packages/core/src node packages/core/bench/mid-document/follow-identity.ts --out before.jsonl
//   cmp before.jsonl after.jsonl
//
// No checks are made (the oracle's own runs are `tf fuzz`): the session alone, deterministic on the
// virtual clock. Plain LuaTeX documents are skipped (not connected).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { SessionMessage } from '@texforge/protocol';
import { listCorpus, projectRoot } from '../../../../corpus/lib/corpus.ts';
import type * as ReplayModule from '../../src/conductor/oracle/replay.ts';
import type * as FuzzModule from '../../src/conductor/oracle/fuzz.ts';
import type * as ScriptModule from '../../src/conductor/oracle/script.ts';
import { args } from './open.ts';

const { opt } = args();
const out = opt('out', '');
const edits = Number(opt('edits', '30'));
const seed = Number(opt('seed', '101'));
const only = opt('only', '').split(',').filter(Boolean);
const skip = opt('skip', '').split(',').filter(Boolean);
const here = path.dirname(new URL(import.meta.url).pathname);
const core = process.env.TF_CORE ?? path.join(here, '../../src');
if (process.env.TF_CORE) {
  const repo = path.resolve(here, '../../../..');
  process.env.TEXFORGE_ENGINE_DIR ??= path.join(repo, 'engines', 'dist');
  process.env.TEXFORGE_TEXDIST_DIR ??= path.join(repo, 'packages', 'texdist');
  process.env.MPTIKZ_DIR ??= path.resolve(repo, '..', 'mp-tikz-wasm');
}
const { replay } = (await import(path.join(core, 'conductor/oracle/replay.ts'))) as typeof ReplayModule;
const { fuzzScript } = (await import(path.join(core, 'conductor/oracle/fuzz.ts'))) as typeof FuzzModule;
const { projectFiles, projectVariants } = (await import(path.join(core, 'conductor/oracle/script.ts'))) as typeof ScriptModule;

const lines: string[] = [];
const replacer = (_k: string, v: unknown): unknown => {
  if (ArrayBuffer.isView(v)) return `#${createHash('sha1').update(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)).digest('hex')}`;
  if (v instanceof ArrayBuffer) return `#${createHash('sha1').update(new Uint8Array(v)).digest('hex')}`;
  return v;
};
let total = 0;
for (const doc of listCorpus()) {
  const engine = doc.manifest.engine;
  if (engine === 'luatex' || engine === 'xetex' || engine === 'xelatex') continue;
  if (only.length > 0 && !only.includes(doc.name)) continue;
  if (skip.includes(doc.name)) continue;
  const root = projectRoot(doc);
  const main = doc.manifest.main;
  const files = projectFiles({ project: root, main, events: [] });
  const variants = projectVariants(root);
  const script = fuzzScript({ seed, files, main, edits, ...(variants.size > 0 ? { variants } : {}) });
  script.project = root;
  script.name = `${doc.name}-${seed}`;
  if (engine !== 'pdflatex') script.engine = engine;
  const all = createHash('sha1');
  let n = 0;
  let forwards = 0;
  const t0 = performance.now();
  const r = await replay(script, '.', {
    check: 'none',
    pollLimit: 5000,
    loopLimit: 2_000_000,
    onMessage: (m: SessionMessage, at: number) => {
      const s = JSON.stringify(m, replacer);
      all.update(s);
      if (m.type === 'forward') {
        lines.push(JSON.stringify({ doc: doc.name, n, at, m: s }));
        forwards++;
      }
      n++;
    },
  });
  total += forwards;
  lines.push(JSON.stringify({ doc: doc.name, messages: n, forwards, hash: all.digest('hex'), clockMs: r.clockMs, failures: r.failures.length }));
  console.log(`${doc.name}: ${script.events.length} events, ${n} messages, ${forwards} forward, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
if (out) fs.writeFileSync(out, lines.join('\n') + '\n');
console.log(`${total} forward messages`);
process.exit(0);
