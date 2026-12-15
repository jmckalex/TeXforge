/**
 * The raster worker: a Web Worker of the renderer process holding one live MuPDF document
 * (docs/08 §3). Bundled on its own (`@texforge/preview/worker`, served as `raster-worker.js` next
 * to `mupdf-wasm.wasm`) and created by the viewer as a module worker. It is the only code in the
 * renderer that runs WebAssembly; its script is served with `'wasm-unsafe-eval'`, the page is not.
 *
 * One job at a time, most urgent first. Between jobs the worker yields to its message queue (a
 * MessageChannel tick), so that a new page or a cancellation is seen before the next drawing.
 */
import { PRIORITY, type FromWorker, type ToWorker } from './messages.ts';
import { now, RasterCore } from './core.ts';

interface WorkerScope {
  onmessage: ((ev: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const core = new RasterCore();
const tick = new MessageChannel();
let scheduled = false;

/** Opaque pixels: neither premultiplication nor colour conversion is needed, and skipping both costs 0.3 ms instead of 1.1 for a 1191 × 1000 region (measured in Electron 44). */
const BITMAP_OPTIONS: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };

function post(m: FromWorker, transfer?: Transferable[]): void {
  scope.postMessage(m, transfer);
}

function schedule(): void {
  if (scheduled || core.queued === 0) return;
  scheduled = true;
  tick.port2.postMessage(0);
}

function step(): void {
  scheduled = false;
  const job = core.next();
  const dropped = core.takeDropped();
  if (dropped.length > 0) post({ type: 'dropped', jobs: dropped });
  if (!job) return;
  try {
    if (job.kind === 'render') {
      const { req } = job;
      // createImageBitmap copies the pixels before it returns (checked in Electron), so the view
      // of wasm memory may go as soon as the call is made. (Wasm memory is an ArrayBuffer, not shared.)
      const out = core.render(job, (pixels, width, height) => createImageBitmap(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height), BITMAP_OPTIONS));
      void out.value.then(
        (bitmap) =>
          post(
            {
              type: 'bitmap',
              job: req.job,
              index: req.index,
              version: req.version,
              scale: req.scale,
              rect: req.rect,
              bitmap,
              bounds: out.bounds,
              timings: { ...out.timings, postedAt: now() },
            },
            [bitmap],
          ),
        (err: unknown) => post({ type: 'error', job: req.job, index: req.index, version: req.version, message: String(err) }),
      );
    } else {
      post({ type: 'text', job: job.job, index: job.index, version: job.version, lines: core.text(job) });
    }
  } catch (err) {
    const index = job.kind === 'render' ? job.req.index : job.index;
    const version = job.kind === 'render' ? job.req.version : job.version;
    const jobNo = job.kind === 'render' ? job.req.job : job.job;
    post({ type: 'error', job: jobNo, index, version, message: (err as Error)?.message ?? String(err) });
  }
  schedule();
}

tick.port1.onmessage = step;
scope.onmessage = (ev) => {
  try {
    core.receive(ev.data);
  } catch (err) {
    const m = ev.data;
    post({ type: 'error', index: m.type === 'page' ? m.index : undefined, message: (err as Error)?.message ?? String(err) });
  }
  const dropped = core.takeDropped();
  if (dropped.length > 0) post({ type: 'dropped', jobs: dropped });
  // The keystroke path does not wait for a tick: its drawing is the most urgent job there is.
  if (ev.data.type === 'page' && ev.data.render?.priority === PRIORITY.keystroke) step();
  else schedule();
};

post({ type: 'ready', warmMs: core.warm() });
