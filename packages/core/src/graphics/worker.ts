/**
 * The graphics worker thread (runner.ts): MetaPost (mplib.wasm), Metafont (mf.wasm) and Ghostscript
 * (gs.wasm), one job at a time, off the session's thread, so that a job that never ends can be stopped by ending the
 * thread. Bundled by the application as out/graphics-worker.cjs (packages/app/bin/build.ts).
 *
 * Files: nothing is mounted from the computer into MetaPost's module, so whatever a job writes
 * stays in the module's memory, and it reads only what the session's thread gives it: each name
 * MetaPost opens that the module does not hold is asked of that thread (`find`), which looks it up
 * as the engines do (kpathsea's search over the session's file view: the editor's buffers over the
 * project, the TeX trees, outside files as the project allows) and sends the bytes. The job's files
 * live under /job, emptied before each job; tree files are kept here, by name, while the trees are
 * the same (`treeKey`). Ghostscript reads the project through the same questions (`read`, `kind`,
 * `list`) and TeX Live's folders read-only (dvips/ghostscript.ts `PdfReads`). Metafont runs as the
 * font maker runs it (texdist's WasmTools: kpathsea inside the module, a fresh instance a run), over
 * a world whose every file is asked of the session's thread the same way (tree files kept here);
 * what it writes (the GF file, the log) stays in the module's memory and is sent back.
 *
 * The question is posted and this thread waits on a shared counter, then reads the answer off a
 * MessagePort without returning to its event loop (mplib asks for files synchronously), as the
 * dvips worker does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import * as texdist from '@texforge/texdist';
import type { ToolWorld } from '@texforge/texdist';
import { WasmGhostscript } from '../dvips/ghostscript.ts';
import type { PdfProjectFiles } from '../dvips/ghostscript.ts';
import { labelKey, splitMpx } from './labels.ts';
import { MF_MARK_SETUP, unmark } from './mf-places.ts';
import { dvitomp, dvitompError, loadMplib, MP_FTYPE, MpInstance } from './mplib.ts';
import type { MplibModule } from './mplib.ts';
import { psPreviewArgs } from './ps.ts';
import type {
  DvitompOutcome, DvitompRequest, EpsOutcome, EpsRequest, Found, FromWorker, FsOp, FsReply, FsValue, LabelEvent, MfOutcome, MfRequest, MpFigure, MpOutcome,
  MpRequest, PsOutcome, PsRequest, ToWorker, WorkerSetup,
} from './protocol.ts';

const setup = workerData as WorkerSetup;
const port = parentPort!;
const ctl = new Int32Array(setup.ctl);
const replies: MessagePort = setup.replies;

let current: number | null = null;

class Cancelled extends Error {}

const outbox = setup.outbox ?? null;
const outboxCtl = setup.outboxCtl ? new Int32Array(setup.outboxCtl) : null;

function post(m: FromWorker): void {
  if (outbox && outboxCtl) {
    // the session's thread waits for this (runner.ts runSync)
    outbox.postMessage(m);
    Atomics.add(outboxCtl, 0, 1);
    Atomics.notify(outboxCtl, 0);
  } else port.postMessage(m);
}

function ask(op: FsOp, path: string, ftype?: number): FsValue {
  if (current === null) throw new Cancelled('no job');
  const seen = Atomics.load(ctl, 0);
  post({ type: 'fs', id: current, op, path, ...(ftype !== undefined ? { ftype } : {}) });
  let v = seen;
  for (;;) {
    const m = receiveMessageOnPort(replies) as { message: FsReply } | undefined;
    if (m) {
      if (m.message.cancelled) throw new Cancelled('cancelled');
      return m.message.value;
    }
    Atomics.wait(ctl, 0, v, 1000);
    v = Atomics.load(ctl, 0);
  }
}

// ---------------------------------------------------------------- MetaPost

let mplib: Promise<MplibModule> | null = null;
const getMplib = (): Promise<MplibModule> => {
  if (!setup.mplibDir) return Promise.reject(new Error('MetaPost (mplib.wasm) is not among the resources'));
  return (mplib ??= loadMplib(setup.mplibDir, setup.mplib));
};

/** Tree files found already, by `ftype name`, while the trees are the same. */
let treeFiles = new Map<string, Found>();
let treeKey = '';
/** A font map's lines by TeX font name, by the map's engine path (tree maps only). */
const mapIndexes = new Map<string, Map<string, string>>();

/** The module's path for an engine path: /job/p/…, /job/t/N/…, /job/o/<host path>. */
function memPath(enginePath: string): string {
  return enginePath.startsWith('/p/') || enginePath.startsWith('/t/') ? `/job${enginePath}` : `/job/o${enginePath}`;
}

function writeFile(M: MplibModule, at: string, bytes: Uint8Array): void {
  M.FS.mkdirTree(at.slice(0, at.lastIndexOf('/')) || '/');
  M.FS.writeFile(at, bytes);
}

function rmTree(M: MplibModule, dir: string): void {
  let names: string[];
  try {
    names = M.FS.readdir(dir) as string[];
  } catch {
    return;
  }
  for (const n of names) {
    if (n === '.' || n === '..') continue;
    const p = `${dir}/${n}`;
    if (M.FS.isDir(M.FS.stat(p).mode)) {
      rmTree(M, p);
      M.FS.rmdir(p);
    } else M.FS.unlink(p);
  }
}

function freshJobDir(M: MplibModule, key: string): void {
  if (key !== treeKey) {
    treeKey = key;
    treeFiles = new Map();
    mapIndexes.clear();
  }
  try {
    M.FS.chdir('/');
  } catch {
    // there
  }
  rmTree(M, '/job');
  M.FS.mkdirTree('/job');
}

/** A name found through the session's thread (or the tree files kept), written into the module. */
function find(M: MplibModule, name: string, ftype: number, read: Set<string>): Found {
  const k = `${ftype} ${name}`;
  let f = treeFiles.get(k);
  if (f === undefined) {
    f = ask('find', name, ftype) as Found;
    if (f === null || f.path.startsWith('/t/')) treeFiles.set(k, f);
  }
  if (!f) return null;
  if (f.path.startsWith('/p/')) read.add(f.path);
  return f;
}

/** The lines of a font map, by the TeX font name each begins with (the first line of a name wins, as in dvips). */
function mapIndex(f: NonNullable<Found>): Map<string, string> {
  const known = f.path.startsWith('/t/') ? mapIndexes.get(f.path) : undefined;
  if (known) return known;
  const index = new Map<string, string>();
  for (const line of new TextDecoder('latin1').decode(f.bytes).split(/\r?\n/)) {
    const m = /^([^\s%*#;!][^\s]*)\s/.exec(line);
    if (m && !index.has(m[1]!)) index.set(m[1]!, line);
  }
  if (f.path.startsWith('/t/')) mapIndexes.set(f.path, index);
  return index;
}

async function runMp(req: MpRequest): Promise<MpOutcome> {
  const M = await getMplib();
  freshJobDir(M, req.treeKey);
  const main = memPath(req.main.path);
  writeFile(M, main, req.main.bytes);
  M.FS.chdir(main.slice(0, main.lastIndexOf('/')));
  const read = new Set<string>([req.main.path]);
  const labels = new Map(req.labels);
  const events: LabelEvent[] = [];
  const verbatim: string[] = [];
  const scripts: string[] = [];
  /** TeX fonts the job used: the font map MetaPost reads is cut down to them. */
  const fonts = new Set<string>();
  M.mpwasmHooks = {
    findFile(name, ftype, mode) {
      if (mode[0] !== 'r') return null;
      if (ftype === MP_FTYPE.metrics || ftype === MP_FTYPE.mpxTfm) fonts.add(name.replace(/^.*\//, '').replace(/\.tfm$/i, ''));
      if (ftype === MP_FTYPE.fontmap) {
        // mpost.map, looked for first, does not exist in TeX Live: MetaPost then reads psfonts.map,
        // whose thousands of lines it would parse for every job; it gets only the fonts used
        if (name === 'mpost.map') return null;
        if (name === 'psfonts.map' || name === 'pdftex.map') {
          const f = find(M, name, ftype, read);
          if (!f) return null;
          const index = mapIndex(f);
          const lines = [...fonts].map((n) => index.get(n)).filter((l): l is string => l !== undefined);
          const at = `/job/.texforge-${name}`;
          writeFile(M, at, new TextEncoder().encode(lines.join('\n') + '\n'));
          return at;
        }
      }
      const f = find(M, name, ftype, read);
      if (!f) return null;
      const at = memPath(f.path);
      writeFile(M, at, f.bytes);
      return at;
    },
    makeText(text, mode) {
      if (mode === 1) {
        verbatim.push(text);
        events.push({ verbatim: text });
        return '';
      }
      const key = labelKey(verbatim, text);
      const hit = labels.get(key);
      events.push({ key, text, missing: hit === undefined });
      return hit ?? 'nullpicture';
    },
    runScript(script) {
      scripts.push(script);
      return '""';
    },
  };
  const t0 = performance.now();
  const inst = new MpInstance(M, { jobName: req.jobname });
  let history: number;
  let figures: MpFigure[] = [];
  let terminal = '';
  let t1 = t0;
  try {
    // the job's own `end` stops it; a file without one ends at the `end` after it
    history = inst.run(`input "${main.replace(/"/g, '')}" ; end`);
    terminal = inst.terminal;
    t1 = performance.now();
    const n = inst.figureCount;
    for (let i = 0; i < n; i++) {
      const d = inst.dims(i);
      const svg = inst.svg(i, 3) ?? '';
      // the date MetaPost writes changes every minute: a figure drawn the same is the same
      const eps = req.eps ? (inst.ps(i, 3) ?? '') : null;
      figures.push({ charcode: inst.charcode(i), bbox: d.bbox, svg: svg.replace(/<!-- Created by MetaPost[^>]*-->\n?/, ''), ...(eps !== null ? { eps } : {}) });
    }
  } finally {
    inst.free();
    M.mpwasmHooks = {};
  }
  return { kind: 'mp', history, figures, terminal, labels: events, scripts, read: [...read], ms: { run: t1 - t0, draw: performance.now() - t1 } };
}

async function runDvitomp(req: DvitompRequest): Promise<DvitompOutcome> {
  const M = await getMplib();
  freshJobDir(M, req.treeKey);
  M.FS.mkdirTree('/job/mpx');
  M.FS.writeFile('/job/mpx/labels.dvi', req.dvi);
  const read = new Set<string>();
  M.mpwasmHooks = {
    findFile(name, ftype, mode) {
      if (mode[0] !== 'r') return null;
      const f = find(M, name, ftype, read);
      if (!f) return null;
      const at = memPath(f.path);
      writeFile(M, at, f.bytes);
      return at;
    },
  };
  try {
    const code = dvitomp(M, '/job/mpx/labels.dvi', '/job/mpx/labels.mpx');
    if (code !== 0) return { kind: 'dvitomp', pictures: null, error: dvitompError(M) || `dvitomp failed (${code})` };
    return { kind: 'dvitomp', pictures: splitMpx(M.FS.readFile('/job/mpx/labels.mpx', { encoding: 'utf8' }) as string) };
  } finally {
    M.mpwasmHooks = {};
  }
}

// ---------------------------------------------------------------- Metafont

let metafont: { env: string; tools: texdist.WasmTools; base: Uint8Array } | null = null;
/** Answers about tree files (`/t/…`), by `op path`, while the trees are the same. */
let mfTree = new Map<string, FsValue>();
let mfTreeKey = '';

function getMetafont(env: Record<string, string>): { tools: texdist.WasmTools; base: Uint8Array } {
  const dir = setup.metafontDir;
  if (!dir) throw new Error('Metafont (mf.wasm and its base) is not among the resources');
  const key = JSON.stringify(env);
  if (!metafont || metafont.env !== key) {
    metafont = { env: key, tools: new texdist.WasmTools(dir, { env, poolSize: 1 }), base: new Uint8Array(fs.readFileSync(path.join(dir, 'metafont', 'mf.base'))) };
  }
  return metafont;
}

async function runMf(req: MfRequest): Promise<MfOutcome> {
  const { tools, base } = getMetafont(req.env);
  if (req.treeKey !== mfTreeKey) {
    mfTreeKey = req.treeKey;
    mfTree = new Map();
  }
  const read = new Set<string>();
  const tree = (op: FsOp, p: string): FsValue => {
    if (!p.startsWith('/t/')) return ask(op, p);
    const k = `${op} ${p}`;
    if (mfTree.has(k)) return mfTree.get(k)!;
    const v = ask(op, p);
    mfTree.set(k, v);
    return v;
  };
  const world: ToolWorld = {
    read: (p) => {
      const v = tree('read', p) as Uint8Array | null;
      if (v && p.startsWith('/p/')) read.add(p);
      return v;
    },
    kind: (p) => tree('kind', p) as 'file' | 'dir' | null,
    list: (p) => tree('list', p) as string[] | null,
    denied: (p) => (p.startsWith('/t/') ? null : (ask('denied', p) as string | null)),
    ...(req.root ? { root: req.root } : {}),
  };
  const t0 = performance.now();
  // proof mode, as a proof sheet is made: large pixels, the labels and rules as specials;
  // `end` after the file, for one that has none; each beginchar reports its file and line
  // (mf-places.ts), which are taken out of the transcript again
  const plain = ['\\mode:=proof;', 'nonstopmode;', 'input', `${req.name};`, 'end'];
  const typed = [...plain.slice(0, 2), MF_MARK_SETUP, ...plain.slice(2)];
  const r = await tools.run('mf', {
    args: ['-progname=mf', ...typed],
    world,
    cwd: req.cwd,
    inputs: new Map([['mf.base', base]]),
  });
  let gf: Uint8Array | null = null;
  let log = '';
  for (const [p, bytes] of r.outputs) {
    if (!bytes) continue;
    // Metafont's file system may hold an Int8Array: its bytes as they are
    if (/\.\d+gf$/.test(p)) gf = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
    else if (/\.log$/.test(p)) log = new TextDecoder('latin1').decode(bytes);
  }
  const shown = log ? unmark(log, typed.join(' '), plain.join(' ')) : { log: r.log, marks: [] };
  return { kind: 'mf', exitCode: r.exitCode, gf, log: shown.log, started: log !== '', marks: shown.marks, read: [...read], denied: r.denied, ms: performance.now() - t0 };
}

// ---------------------------------------------------------------- PostScript

let ghostscript: Promise<WasmGhostscript> | null = null;
const getGhostscript = (): Promise<WasmGhostscript> => {
  if (!setup.ghostscriptDir) return Promise.reject(new Error('Ghostscript (gs.wasm) is not among the resources'));
  return (ghostscript ??= WasmGhostscript.create(setup.ghostscriptDir, setup.ghostscript));
};

async function runPs(req: PsRequest): Promise<PsOutcome> {
  const gs = await getGhostscript();
  const read = new Set<string>();
  const files: PdfProjectFiles = {
    read: (p) => {
      const v = ask('read', p) as Uint8Array | null;
      if (v) read.add(p);
      return v;
    },
    kind: (p) => ask('kind', p) as 'file' | 'dir' | null,
    list: (p) => ask('list', p) as string[] | null,
  };
  const t0 = performance.now();
  const r = gs.run(
    psPreviewArgs('/gsjob/in.ps', '/gsjob/out.pdf', req.eps),
    { 'in.ps': req.ps },
    ['out.pdf'],
    { project: req.project ? { at: req.project.at, files, ...(req.project.dir ? { dir: req.project.dir } : {}) } : null, dirs: req.dirs, permit: 'mounted' },
  );
  const pdf = r.files['out.pdf'] ?? null;
  return { kind: 'ps', code: r.code, pdf: pdf && pdf.length > 0 ? pdf : null, log: r.log.replace(/\s+$/, ''), read: [...read], ms: performance.now() - t0 };
}

/**
 * epstopdf's Ghostscript (texdist shell/epstopdf.ts): the prepared PostScript as `in.ps`, its
 * arguments made here from the options (`-dSAFER` always, Ghostscript options from the safe list
 * only), reading as a preview does: the project through the session's thread, TeX Live's folders.
 */
async function runEps(req: EpsRequest): Promise<EpsOutcome> {
  const gs = await getGhostscript();
  const read = new Set<string>();
  const files: PdfProjectFiles = {
    read: (p) => {
      const v = ask('read', p) as Uint8Array | null;
      if (v) read.add(p);
      return v;
    },
    kind: (p) => ask('kind', p) as 'file' | 'dir' | null,
    list: (p) => ask('list', p) as string[] | null,
  };
  const t0 = performance.now();
  const r = gs.run(
    texdist.epstopdfGsArgs(req.options, '/gsjob/in.ps', '/gsjob/out.pdf'),
    { 'in.ps': req.ps },
    ['out.pdf'],
    { project: req.project ? { at: req.project.at, files } : null, dirs: req.dirs, permit: 'mounted' },
  );
  const pdf = r.files['out.pdf'] ?? null;
  return { kind: 'eps', code: r.code, pdf: pdf && pdf.length > 0 ? pdf : null, log: r.log.replace(/\s+$/, ''), read: [...read], ms: performance.now() - t0 };
}

// ---------------------------------------------------------------- the loop

let queue: Promise<void> = Promise.resolve();
port.on('message', (m: ToWorker) => {
  queue = queue.then(async () => {
    current = m.id;
    try {
      const out =
        m.kind === 'mp' ? await runMp(m) : m.kind === 'dvitomp' ? await runDvitomp(m) : m.kind === 'mf' ? await runMf(m) : m.kind === 'eps' ? await runEps(m) : await runPs(m);
      post({ type: 'done', id: m.id, out });
    } catch (e) {
      post({ type: 'failed', id: m.id, error: e instanceof Cancelled ? 'cancelled' : e instanceof Error ? e.message : String(e) });
    } finally {
      current = null;
    }
  });
});

void (async () => {
  try {
    if (setup.preload === 'metapost') await getMplib();
    else if (setup.preload === 'postscript') await getGhostscript();
  } catch {
    // the first job reports it
  }
  post({ type: 'ready' });
})();
