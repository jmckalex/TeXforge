// Keystroke statistics for a terminal.
import { conductor } from '@texforge/core';
import type { conductor as C } from '@texforge/core';

const f = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '-');

export function statsLines(timings: C.KeystrokeTiming[]): string[] {
  const s = conductor.keystrokeStats(timings);
  if (s.keystrokes === 0) return [];
  const row = (name: string, d: C.Distribution) => `  ${name.padEnd(22)} p50 ${f(d.p50).padStart(7)}  p95 ${f(d.p95).padStart(7)}  mean ${f(d.mean).padStart(7)}  max ${f(d.max).padStart(7)}`;
  return [
    `keystrokes: ${s.keystrokes}, served ${s.served}, abandoned ${s.abandoned}, held ${s.held}, no page changed ${s.unchanged}; rollbacks ${JSON.stringify(s.rollbacks)}; checkpoints restored ${JSON.stringify(s.byKind)}`,
    row('keystroke-to-target ms', s.total),
    row('keystroke-to-changed ms', s.changed),
    row('  waiting ms', s.wait),
    row('  restore ms', s.restore),
    row('  replay to edit ms', s.replay),
    row('  edit to page ms', s.target),
    row('quiescent points', s.points),
  ];
}

export function printStats(timings: C.KeystrokeTiming[], open?: C.OpenTiming): void {
  for (const l of statsLines(timings)) console.log(l);
  if (open && open.firstPage !== undefined) {
    console.log(`open: boot ${f((open.booted ?? open.started) - open.started)} ms, first page ${f(open.firstPage - open.started)} ms${open.settled !== undefined ? `, settled ${f(open.settled - open.started)} ms` : ''}`);
  }
}
