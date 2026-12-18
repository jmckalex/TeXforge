/**
 * The window's script worker (docs/18 §2.2): QuickJS in a dedicated worker, served with a policy
 * of its own that allows WebAssembly (main/app-protocol.ts `SCRIPT_WORKER_POLICY`); the page's
 * policy is unchanged. The worker holds the sandbox (sandbox.ts) and passes the sandbox's calls
 * out to the window (host.ts), which answers them (serve.ts). Nothing else crosses.
 *
 * Messages in: `run` (a request), `reply` (the answer to a call), `reset` (the files were read
 * again). Out: `ready` or `failed`, `call`, `done`.
 */

import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';

import { Sandbox } from './sandbox.ts';
import { serveSandbox, type FromWorker, type ToWorker } from './serve.ts';
import { syncVariant } from './variant.ts';

export type { FromWorker, ToWorker } from './serve.ts';

/** The QuickJS WebAssembly beside the worker's script (bin/build.ts copies it). */
export const QUICKJS_WASM_FILE = 'quickjs.wasm';

const scope = self as unknown as { postMessage(m: FromWorker): void; onmessage: ((e: MessageEvent<ToWorker>) => void) | null; location: Location };

const handle = serveSandbox(
  async () => new Sandbox(await newQuickJSWASMModuleFromVariant(newVariant(syncVariant(RELEASE_SYNC), { wasmLocation: new URL(QUICKJS_WASM_FILE, scope.location.href).href }))),
  (m) => scope.postMessage(m),
);
scope.onmessage = (e) => handle(e.data);
