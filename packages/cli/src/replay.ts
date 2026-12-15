// tf replay <script.json>: apply an edit script through the real session; record what was
// delivered and the timings; check it against the reference (the master oracle, docs/12 §2).
import fs from 'node:fs';
import { conductor } from '@texforge/core';
import { parseArgs } from './args.ts';
import { printStats } from './stats.ts';

export async function replayCommand(argv: string[]): Promise<number> {
  const a = parseArgs(argv, ['real', 'quiet', 'convergent', 'verbose', 'allow-native-programs', 'no-aux-inject', 'no-aux-cite']);
  const file = a.positional[0];
  if (!file) {
    console.error('usage: tf replay <script.json> [--real] [--check both|step|settled|none] [--json out.json] [--convergent] [--allow-native-programs] [--no-aux-inject] [--no-aux-cite]');
    return 2;
  }
  const { script, base } = conductor.oracle.loadScript(file);
  const real = a.has('real');
  const check = a.str('check', real ? 'none' : 'both') as 'both' | 'step' | 'settled' | 'none';
  const delivered: Array<{ at: number; type: string; epoch?: number; index?: number; bytes?: number; phase?: string; from?: number; items?: number; ms?: unknown }> = [];
  const r = await conductor.oracle.replay(script, base, {
    virtual: !real,
    check,
    convergent: a.has('convergent') || script.convergent,
    nativePrograms: a.has('allow-native-programs'),
    ...(a.has('no-aux-inject') || a.has('no-aux-cite') ? { conductor: { ...(a.has('no-aux-inject') ? { auxInject: false } : {}), ...(a.has('no-aux-cite') ? { auxCite: false } : {}) } } : {}),
    pollLimit: a.num('poll-limit', 5000),
    loopLimit: a.num('loop-limit', 2_000_000),
    log: a.has('verbose') ? (l) => console.log(l) : undefined,
    onMessage: (m, at) => {
      const rec: (typeof delivered)[number] = { at: Math.round(at * 1000) / 1000, type: m.type };
      if ('epoch' in m) rec.epoch = m.epoch;
      if (m.type === 'page') {
        rec.index = m.index;
        rec.bytes = m.output.kind === 'pdf-file' ? m.output.bytes.length : 0;
      }
      if (m.type === 'status') {
        rec.phase = m.phase;
        if (m.ms) rec.ms = m.ms;
      }
      if (m.type === 'invalidated') rec.from = m.from;
      if (m.type === 'diagnostics') rec.items = m.items.length;
      delivered.push(rec);
    },
  });
  console.log(`${script.name ?? file}: ${r.events} events, ${r.messages} messages, ${real ? 'real' : 'virtual'} clock ${r.clockMs.toFixed(0)} ms, wall ${(r.wallMs / 1000).toFixed(1)} s`);
  console.log(`checks: ${JSON.stringify(r.checks)} (${r.referenceBoots} reference runs)`);
  printStats(r.timings, r.open);
  for (const f of r.failures) console.log(`FAIL after event ${f.event} (${f.form}): ${f.diff.what}\n  ${f.diff.detail}${f.journal ? `\n  ${f.journal}` : ''}`);
  if (r.failures.length === 0 && check !== 'none') console.log('oracle: no difference');
  const out = a.str('json', '');
  if (out) {
    fs.writeFileSync(out, JSON.stringify({ script: script.name, checks: r.checks, failures: r.failures, timings: r.timings, open: r.open, counts: r.counts, totals: r.totals, delivered }, null, 1));
    console.log(`written ${out}`);
  }
  return r.failures.length === 0 ? 0 : 1;
}
