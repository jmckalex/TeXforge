/**
 * The lint's worker thread (a Node worker thread of main; bundled to out/chktex-worker.cjs): runs
 * ChkTeX in WebAssembly (chktex-run.ts) on the texts main hands it, one at a time. Main's own
 * thread is the windows' interface thread, so a check there would hold up keystrokes; here it
 * holds up nothing, and main ends the thread when a check passes its time limit
 * (chktex-service.ts). The module's folder comes from main (`workerData.dir`) and nothing else.
 */

import { parentPort, workerData } from 'node:worker_threads';

import { loadChktex, runChktex, type ChktexJob, type ChktexOutcome } from './chktex-run.ts';

export interface ChktexWorkerJob {
  id: number;
  job: ChktexJob;
}

export type ChktexWorkerDone = { id: number; ok: true; out: ChktexOutcome; ms: number } | { id: number; ok: false; error: string };

const dir = (workerData as { dir?: unknown } | null)?.dir;
const loaded = typeof dir === 'string' ? loadChktex(dir) : Promise.reject(new Error('no ChkTeX folder'));
loaded.catch(() => undefined);

parentPort?.on('message', (m: ChktexWorkerJob) => {
  const t0 = performance.now();
  loaded
    .then((mod) => runChktex(mod, m.job))
    .then(
      (out) => parentPort!.postMessage({ id: m.id, ok: true, out, ms: Math.round(performance.now() - t0) } satisfies ChktexWorkerDone),
      (err: unknown) => parentPort!.postMessage({ id: m.id, ok: false, error: (err as Error).message ?? String(err) } satisfies ChktexWorkerDone),
    );
});
