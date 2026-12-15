/**
 * Minimise a failing edit script (docs/12 §2): delete events while it still fails, in chunks and
 * then one at a time (ddmin), then shorten waits. On the virtual clock a replay is deterministic,
 * so "still fails" is a plain predicate.
 */
import type { EditScript, ScriptEvent } from './script.ts';

export interface MinimizeOptions {
  /** True if the script still shows the failure. */
  fails: (s: EditScript) => Promise<boolean>;
  /** Give up after this many trials. Default 400. */
  budget?: number;
  log?: (line: string) => void;
}

export async function minimize(script: EditScript, o: MinimizeOptions): Promise<{ script: EditScript; trials: number }> {
  const budget = o.budget ?? 400;
  const log = o.log ?? (() => {});
  let trials = 0;
  const attempt = async (events: ScriptEvent[]) => {
    trials++;
    return o.fails({ ...script, events });
  };
  let events = [...script.events];
  // ddmin over events.
  let n = 2;
  while (events.length >= 2 && trials < budget) {
    const size = Math.ceil(events.length / n);
    let reduced = false;
    for (let i = 0; i < events.length && trials < budget; i += size) {
      const candidate = [...events.slice(0, i), ...events.slice(i + size)];
      if (candidate.length === 0) continue;
      if (await attempt(candidate)) {
        events = candidate;
        n = Math.max(n - 1, 2);
        reduced = true;
        log(`minimise: ${events.length} events (${trials} trials)`);
        break;
      }
    }
    if (!reduced) {
      if (size <= 1) break;
      n = Math.min(events.length, n * 2);
    }
  }
  // Shorter waits, one event at a time.
  for (let i = 0; i < events.length && trials < budget; i++) {
    const e = events[i]!;
    if (!e.wait) continue;
    const candidate = events.map((x, k) => (k === i ? { ...x, wait: 0 } : x));
    if (await attempt(candidate)) events = candidate;
  }
  return { script: { ...script, name: `${script.name ?? 'script'}-min`, events }, trials };
}
