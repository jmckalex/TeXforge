/**
 * The worker's side of the conversation with the window (worker.ts), apart from the worker so
 * that tests can hold it in-process: runs come in, the sandbox's calls go out and their answers
 * come back, `reset` forgets every file's code. Messages wait until the sandbox is ready.
 */

import type { RunRequest, RunResult, Sandbox } from './sandbox.ts';

export type ToWorker =
  | { t: 'run'; id: number; req: RunRequest }
  | { t: 'reply'; callId: number; ok: boolean; value: string }
  | { t: 'reset' };

export type FromWorker =
  | { t: 'ready' }
  | { t: 'failed'; error: string }
  | { t: 'call'; id: number; callId: number; name: string; payload: string }
  | { t: 'done'; id: number; result: RunResult };

/** Serve a sandbox (once it is made) to the window through `post`; the function given back takes the window's messages. */
export function serveSandbox(make: () => Promise<Sandbox>, post: (m: FromWorker) => void): (m: ToWorker) => void {
  let nextCall = 1;
  const calls = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();
  const queued: ToWorker[] = [];
  let box: Sandbox | null = null;

  const handle = (m: ToWorker): void => {
    if (m.t === 'reply') {
      const c = calls.get(m.callId);
      if (!c) return;
      calls.delete(m.callId);
      if (m.ok) c.resolve(m.value);
      else c.reject(new Error(m.value));
      return;
    }
    if (!box) {
      queued.push(m);
      return;
    }
    if (m.t === 'reset') {
      box.reset();
      return;
    }
    const id = m.id;
    void box
      .run(m.req, (name, payload) => {
        const callId = nextCall++;
        post({ t: 'call', id, callId, name, payload });
        return new Promise<string>((resolve, reject) => calls.set(callId, { resolve, reject }));
      })
      .then((result) => post({ t: 'done', id, result }))
      .catch((err: unknown) => post({ t: 'done', id, result: { ok: false, values: [], finish: null, error: String(err) } }));
  };

  void make().then(
    (b) => {
      box = b;
      post({ t: 'ready' });
      for (const m of queued.splice(0)) handle(m);
    },
    (err: unknown) => post({ t: 'failed', error: err instanceof Error ? err.message : String(err) }),
  );
  return handle;
}
