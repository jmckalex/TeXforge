/**
 * The dvips converter's worker thread (converter.ts): dvips.wasm and the PDF step, one job at a
 * time, so that the calling thread never waits for them. Bundled by the application as
 * out/dvips-worker.cjs (packages/app/bin/build.ts).
 *
 * Pages start from snapshots: Ghostscript's of a started interpreter (ghostscript.ts), taken when
 * the worker starts, and dvips's of its start-up (texdist's PreparedTool, when dvips.wasm has
 * tf_dvips_prepare and tf_dvips_finish), taken by the first page, kept against the session's trees'
 * fingerprints and the environment, and made again when what the start-up read outside the trees
 * (~/.dvipsrc, a psfonts.map in the project's folder) answers differently, or the project's folder
 * is another. The export's dvips and Ghostscript start afresh. Memory: dvips's instance and its
 * snapshot (about 19 and 16 MiB with TeX Live's trees), one fresh dvips instance kept ready (for the
 * export, and for a page the snapshot cannot vouch for), and Ghostscript's module and snapshot.
 *
 * Files: the TeX trees are read here, from the distribution the session's resources open (the
 * same trees, checked by fingerprint), so fonts and headers never cross threads. Everything else
 * (the project at /p, host paths outside it, and the trees too when this thread arrives at other
 * ones) is asked of the calling thread, which answers from the job's file view: the request is
 * posted, this thread waits on a shared counter, and reads the answer off a MessagePort without
 * returning to its event loop (dvips calls for files synchronously). A directory's listing is
 * asked once per job, and a name it does not hold is answered here, which is what most of
 * kpathsea's lookups in the working directory are (fonts and headers are in the trees).
 */
import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import * as texdist from '@texforge/texdist';
import type { ToolWorld } from '@texforge/texdist';
import { openDistribution } from '../host/distribution.ts';
import type { DiskSource } from '../vfs/disk.ts';
import { hasGhostscript, NativeGhostscript, WasmGhostscript } from './ghostscript.ts';
import type { PdfReads, PdfStep } from './ghostscript.ts';
import { runDvipsJob } from './run.ts';
import type { DvipsOutcome, MetafontJudge } from './run.ts';
import type { FsOp, FsReply, ToWorker, WorkerSetup } from './converter.ts';

const setup = workerData as WorkerSetup;
const port = parentPort!;
const ctl = new Int32Array(setup.ctl);
const replies: MessagePort = setup.replies;

/**
 * The job being run, and its answers so far; `absent`: the project paths a listing ruled out
 * (surelyAbsent), `listed`: the project folders dvips listed itself (sent back with the result).
 */
let current: { id: number; lists: Map<string, string[] | null>; cancelled: boolean; absent: Set<string>; listed: Set<string> } | null = null;

class Cancelled extends Error {}

function ask(op: FsOp, path: string): FsReply['value'] {
  const job = current;
  if (!job || job.cancelled) throw new Cancelled('cancelled');
  const pre = preAnswered(job.id, op, path);
  if (pre) return pre.value;
  const seen = Atomics.load(ctl, 0);
  port.postMessage({ type: 'fs', id: job.id, op, path });
  let v = seen;
  for (;;) {
    const m = receiveMessageOnPort(replies) as { message: FsReply } | undefined;
    if (m) {
      if (m.message.cancelled) {
        job.cancelled = true;
        throw new Cancelled('cancelled');
      }
      return m.message.value;
    }
    Atomics.wait(ctl, 0, v, 1000);
    v = Atomics.load(ctl, 0);
  }
}

/** The calling thread's answers sent with each job (converter.ts `ToWorker.pre`), by job: asked of nobody. */
const preAnswers = new Map<number, Map<string, FsReply['value']>>();
port.on('message', (m: ToWorker) => {
  if (m.pre) preAnswers.set(m.id, new Map(m.pre.map(([op, p, v]) => [`${op} ${p}`, v])));
});

/** The answer sent with job `id` to exactly this question, if there is one (the calling thread is told it was used). */
function preAnswered(id: number, op: FsOp, path: string): { value: FsReply['value'] } | null {
  for (const k of preAnswers.keys()) if (k < id) preAnswers.delete(k);
  const m = preAnswers.get(id);
  const q = `${op} ${path}`;
  if (!m?.has(q)) return null;
  port.postMessage({ type: 'pre-used', id, op, path });
  return { value: m.get(q)! };
}

function parentOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

/** The listing of an asked-for directory, once per job. */
function listing(dir: string): string[] | null {
  const job = current!;
  if (!job.lists.has(dir)) job.lists.set(dir, ask('list', dir) as string[] | null);
  return job.lists.get(dir)!;
}

/** Whether the parent's listing rules `p` out (no name in it equal to p's, case ignored). */
function surelyAbsent(p: string): boolean {
  if (!p.startsWith('/p/')) return false;
  const names = listing(parentOf(p));
  if (names === null) return current?.absent.add(p), true;
  const name = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  const out = !names.some((n) => n.toLowerCase() === name);
  if (out) current?.absent.add(p);
  return out;
}

/**
 * The trees, read here: /t/<i> → disk i, where this thread's tree i is the session's (the same
 * fingerprint); null where it is not (the configuration tree differs with the project's shell
 * escape), and that tree is read through the view. Empty: every tree through the view.
 */
let trees: Array<DiskSource | null> = [];

function treeOf(p: string): { disk: DiskSource; rel: string } | null {
  const m = /^\/t\/(\d+)(?:\/(.*))?$/.exec(p);
  if (!m) return null;
  const disk = trees[Number(m[1])];
  return disk ? { disk, rel: m[2] ?? '' } : null;
}

/** /t/<i> past the trees this thread matched: the session's formats, which dvips does not see. */
function beyondTrees(p: string): boolean {
  const m = /^\/t\/(\d+)$/.exec(p);
  return !!m && trees.length > 0 && Number(m[1]) >= trees.length;
}

/**
 * The folders on the way down to the project folder's host path, which the view takes for
 * directories in either mode (as the engines' file system does: tffs.ts "The way down"):
 * answered here, without a round trip each.
 */
function wayDown(root: string | undefined): Set<string> {
  const way = new Set<string>();
  if (!root) return way;
  for (let i = root.indexOf('/', 1); i > 0; i = root.indexOf('/', i + 1)) way.add(root.slice(0, i));
  return way;
}

function worldFor(root: string | undefined): ToolWorld {
  const way = wayDown(root);
  return {
    read(p) {
      const t = treeOf(p);
      if (t) return t.disk.read(t.rel);
      if (surelyAbsent(p)) return null;
      return ask('read', p) as Uint8Array | null;
    },
    kind(p) {
      if (p === '/p' || way.has(p)) return 'dir';
      const t = treeOf(p);
      if (t) return t.disk.stat(t.rel)?.kind ?? null;
      if (beyondTrees(p)) return null;
      if (surelyAbsent(p)) return null;
      return ask('kind', p) as 'file' | 'dir' | null;
    },
    list(p) {
      const t = treeOf(p);
      if (t) return t.disk.list(t.rel);
      return p === '/p' || p.startsWith('/p/') ? (current?.listed.add(p), listing(p)) : (ask('list', p) as string[] | null);
    },
    denied(p) {
      if (treeOf(p) || /^\/t(\/|$)/.test(p)) return null;
      if (surelyAbsent(p)) return null;
      return ask('denied', p) as string | null;
    },
    ...(root ? { root } : {}),
  };
}

/** Which fonts have a Metafont source, from the trees this thread opened (none through the view). */
let metafont: MetafontJudge | undefined;

let tools: texdist.WasmTools;
/**
 * Pages' dvips: one instance restored to just after its start-up for each page (texdist's
 * PreparedTool), when the module has the entry points and the setup allows; null: a fresh
 * instance per page. The pool's fresh instances are for the export and for when it is in doubt.
 */
let prepared: texdist.PreparedTool | null = null;
let pdfStep: PdfStep | null = null;
let startError: string | null = null;

async function start(): Promise<void> {
  tools = new texdist.WasmTools(setup.toolDir, { env: setup.env, poolSize: 2 });
  // The snapshot's start-up read the trees these fingerprints name (and the environment, which
  // PreparedTool adds): the same for every session on this converter.
  prepared = setup.snapshots ? tools.prepared('dvips', JSON.stringify(setup.treeKey)) : null;
  if (prepared) tools.poolSize = 1;
  const steps: Array<Promise<unknown>> = [tools.prepare('dvips')];
  if (prepared) steps.push(prepared.prepare());
  steps.push(
    (async () => {
      if (setup.pdf === 'native') pdfStep = new NativeGhostscript(setup.nativeProgram ?? 'gs');
      else if (hasGhostscript(setup.ghostscriptDir)) {
        const gs = await WasmGhostscript.create(setup.ghostscriptDir);
        // pages start from a snapshot of a started interpreter: taken now rather than by the first page
        gs.prepare();
        pdfStep = gs;
      }
      else throw new Error(`no Ghostscript module (gs.mjs, gs.wasm) in ${setup.ghostscriptDir ?? '(none named)'}`);
    })(),
  );
  if (setup.tree) {
    const want = setup.tree;
    steps.push(
      (async () => {
        try {
          const d = await openDistribution({ resources: want.resources, engine: 'pdftex', prefer: want.prefer });
          metafont = d.tree.metafontSource;
          const mine = d.tree.fingerprints;
          // The session's trees, which may have formats mounted after them, tree by tree: its
          // configuration tree (/t/0, texmf.cnf) differs from this one's when the project's shell
          // escape is not the default, and is then read through the view; the others are the same.
          if (mine.length > 0 && mine.length <= want.fingerprints.length) {
            const same = d.tree.disks.slice(0, mine.length).map((disk, i) => (mine[i] === want.fingerprints[i] ? disk : null));
            if (same.some((disk) => disk !== null)) trees = same;
          }
        } catch {
          // the calling thread's view answers for the trees too
        }
      })(),
    );
  }
  await Promise.all(steps);
}

const started = start().catch((e: unknown) => {
  startError = (e as Error).message;
});

/** One job at a time, in the order they came. */
let chain: Promise<void> = started;
port.on('message', (m: ToWorker) => {
  chain = chain.then(() => handle(m));
});

async function handle(m: ToWorker): Promise<void> {
  const t0 = performance.now();
  const fail = (status: 'error' | 'cancelled', message?: string): DvipsOutcome => ({
    status,
    pdf: null,
    diagnostics: message ? [{ severity: 'error', source: 'converter', message }] : [],
    log: '',
    reads: [],
    denied: [],
    ms: { dvips: performance.now() - t0, pdf: 0 },
  });
  let out: DvipsOutcome;
  let probes: { absent: string[]; listed: string[] } | undefined;
  if (startError || !pdfStep) out = fail('error', `the dvips converter could not start: ${startError ?? 'no PDF step'}`);
  else {
    if (!tools.ready('dvips')) await tools.prepare('dvips');
    if (prepared && !prepared.ready()) await prepared.prepare().catch(() => {});
    current = { id: m.id, lists: new Map(), cancelled: false, absent: new Set(), listed: new Set() };
    if (m.top) current.lists.set('/p', m.top);
    try {
      // The PostScript reads the project's folder (its current directory) and TeX Live's folders.
      const world = worldFor(m.root);
      const reads: PdfReads = { project: m.root ? { at: m.root, files: world } : null, dirs: setup.readable };
      out = runDvipsJob(m.job, tools, world, pdfStep, '/p', { ...(metafont ? { metafont } : {}), reads, prepared });
      if (current.cancelled) out = fail('cancelled');
    } catch (e) {
      out = e instanceof Cancelled || current.cancelled ? fail('cancelled') : fail('error', `dvips stopped: ${(e as Error).message}`);
    } finally {
      probes = { absent: [...(current?.absent ?? [])], listed: [...(current?.listed ?? [])] };
      current = null;
    }
  }
  // the PDF is moved, not copied: a buffer of its own
  const pdf = out.pdf && (out.pdf.byteOffset === 0 && out.pdf.byteLength === out.pdf.buffer.byteLength ? out.pdf : out.pdf.slice());
  port.postMessage({ type: 'done', id: m.id, out: { ...out, pdf, ...(probes ? { probes } : {}) } }, pdf ? [pdf.buffer as ArrayBuffer] : []);
}

void started.then(() => port.postMessage({ type: 'ready', error: startError, trees: trees.filter((t) => t !== null).length, pdf: pdfStep?.label ?? null }));
