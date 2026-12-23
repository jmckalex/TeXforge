/**
 * Running mp-tikz-wasm's `bibtex.wasm`, `makeindex.wasm`, `dvips.wasm`, `mf.wasm` and `gftopk.wasm`
 * (docs/10 §1a, §6, docs/05 §7) over the world, not over a folder: /p and every /t/<n> are
 * mounted into the module's Emscripten file system as directories whose entries are looked up
 * in a world view when the program asks for them. kpathsea runs unmodified inside the module,
 * reads the generated texmf.cnf from /t/0/web2c and the trees' ls-R through the same view,
 * exactly as the engines do. What the program writes under /p is collected as its outputs;
 * nothing reaches a disk.
 *
 * web2c programs are not reentrant, so every run gets a fresh instance. The compiled module is
 * kept, and one instance per program is made ahead of time, so that a shell-escape request,
 * which arrives synchronously from inside the engine (`tf_system`), can run without waiting.
 * The one exception is a dvips.wasm built with `tf_dvips_prepare` and `tf_dvips_finish`
 * (`prepared()`, prepared.ts): the dvips route's pages run on one instance put back to just after
 * its start-up, which is most of a page's time; that is the same program state as a fresh
 * instance's, not a program run twice.
 *
 * A run's world in the module's file system is a `WorldMount`: a fresh instance's run mounts it and
 * the instance is thrown away; prepared.ts's kept instance mounts each run's world and takes it out
 * again (`unmount`), and records the questions the start-up asked of it (`recording`).
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import * as os from 'node:os';
import { pathToFileURL } from 'node:url';
import { wasmToolDir } from '../mptikz.ts';
import { PreparedTool } from './prepared.ts';

/** The world as a tool sees it (core's WorldView has this shape), in the engine's namespace. */
export interface ToolWorld {
  read(path: string): Uint8Array | null;
  kind(path: string): 'file' | 'dir' | null;
  list(dir: string): string[] | null;
  /**
   * Files outside the project (core vfs/outside.ts): the host path to report for a path that
   * exists and may not be read, else null.
   */
  denied?(path: string): string | null;
  /**
   * The project folder's host path, when files outside it can be read. The program then runs in
   * the project folder at that path, with the host's directories beside it, so that absolute and
   * climbing names (`/Users/me/refs.bib`, `../shared/refs`) resolve as natively.
   */
  root?: string;
  /**
   * Folders searched for a plain name that is not in the project, as host paths, before the trees:
   * the opened folder, for a paper in a subfolder of it (core session/paper-folder.ts). The wasm
   * programs get them in their environment instead (BIBINPUTS and the others).
   */
  also?: readonly string[];
}

/** `mf` and `gftopk` are Metafont and GFtoPK, for fonts made from Metafont sources (core font-maker.ts). */
export type WasmToolName = 'bibtex' | 'makeindex' | 'dvips' | 'mf' | 'gftopk';

export interface WasmRunRequest {
  /** argv without argv[0]. */
  args: string[];
  world: ToolWorld;
  /** The working directory, an engine path under /p. Default '/p'. */
  cwd?: string;
  /** Mount points besides /p: the trees present in the world. Default: /t/0 … while they exist. */
  trees?: string[];
  /**
   * Files placed before the run, by name relative to the working directory, ahead of the world's:
   * the DVI file dvips reads. Not reported as outputs unless the program changes them.
   */
  inputs?: ReadonlyMap<string, Uint8Array>;
}

export interface WasmRunResult {
  exitCode: number;
  /** Terminal output (stdout and stderr interleaved). */
  log: string;
  /** Files created or changed under /p: engine path → bytes (null: deleted). */
  outputs: Map<string, Uint8Array | null>;
  /** World files under /p the program looked at (opened or stat'ed), in order. */
  reads: string[];
  /** Files outside the project the program asked for and may not read (`ToolWorld.denied`). */
  denied: string[];
  ms: number;
}

export interface EmModule {
  FS: any;
  MEMFS: any;
  ENV: Record<string, string>;
  callMain(args: string[]): number | undefined;
}
type Factory = (opts: Record<string, unknown>) => Promise<EmModule>;

const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const EROFS = 69;
const ENOENT = 44;

export interface WasmToolsOptions {
  /**
   * The programs' environment. Emscripten copies it into the module when the instance is made
   * (a C constructor reads it), so it is fixed per WasmTools. Default: TEXMFCNF=/t/0/web2c, the
   * generated texmf.cnf of the tree service, and HOME, the user's home (for kpathsea's `~`, as a
   * native program has it; a file there is read only as `ToolWorld` allows).
   */
  env?: Record<string, string>;
  /** Fresh instances kept ready per program, for synchronous runs. Default 2. */
  poolSize?: number;
}

export type Instance = { module: EmModule; sink: { lines: string[]; exit: number | null } };

export class WasmTools {
  readonly dir: string;
  readonly env: Record<string, string>;
  poolSize: number;
  readonly #factories = new Map<WasmToolName, Promise<Factory>>();
  readonly #compiled = new Map<WasmToolName, WebAssembly.Module>();
  /** Fresh instances, each with the output sink it was made with. */
  readonly #warm = new Map<WasmToolName, Instance[]>();
  readonly #pending = new Map<WasmToolName, number>();
  readonly #waiters = new Map<WasmToolName, Array<{ resolve: () => void; reject: (e: unknown) => void }>>();

  constructor(dir: string, options: WasmToolsOptions = {}) {
    this.dir = dir;
    this.env = { HOME: os.homedir(), TEXMFCNF: '/t/0/web2c', ...(options.env ?? {}) };
    this.poolSize = Math.max(1, options.poolSize ?? 2);
  }

  /** mp-tikz-wasm's dist/ (via MPTIKZ_DIR), or null if it has no bibtex.mjs. */
  static locate(options: WasmToolsOptions & { processEnv?: Readonly<Record<string, string | undefined>> } = {}): WasmTools | null {
    const d = wasmToolDir(options.processEnv ?? process.env);
    return d ? new WasmTools(d, options) : null;
  }

  has(name: WasmToolName): boolean {
    return fs.existsSync(nodePath.join(this.dir, `${name}.mjs`)) && fs.existsSync(nodePath.join(this.dir, `${name}.wasm`));
  }

  #factory(name: WasmToolName): Promise<Factory> {
    let f = this.#factories.get(name);
    if (!f) {
      f = import(pathToFileURL(nodePath.join(this.dir, `${name}.mjs`)).href).then((m: { default: Factory }) => m.default);
      this.#factories.set(name, f);
    }
    return f;
  }

  #module(name: WasmToolName): WebAssembly.Module {
    let m = this.#compiled.get(name);
    if (!m) {
      m = new WebAssembly.Module(fs.readFileSync(nodePath.join(this.dir, `${name}.wasm`)));
      this.#compiled.set(name, m);
    }
    return m;
  }

  async #instantiate(name: WasmToolName): Promise<Instance> {
    const factory = await this.#factory(name);
    const compiled = this.#module(name);
    const sink = { lines: [] as string[], exit: null as number | null };
    const env = this.env;
    const module = await factory({
      noInitialRun: true,
      preRun: [(m: EmModule) => Object.assign(m.ENV, env)],
      thisProgram: `/bin/${name}`,
      print: (s: string) => sink.lines.push(s),
      printErr: (s: string) => sink.lines.push(s),
      onExit: (code: number) => {
        sink.exit = code;
      },
      instantiateWasm: (imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
        const inst = new WebAssembly.Instance(compiled, imports);
        receive(inst, compiled);
        return inst.exports;
      },
    });
    return { module, sink };
  }

  /** A fresh instance of `name` of its own, outside the pool (prepared.ts keeps one). */
  instance(name: WasmToolName): Promise<Instance> {
    return this.#instantiate(name);
  }

  /** Whether `name`'s module has `tf_<name>_prepare` and `tf_<name>_finish` (prepared.ts). */
  canPrepare(name: WasmToolName): boolean {
    if (!this.has(name)) return false;
    const exports = new Set(WebAssembly.Module.exports(this.#module(name)).map((e) => e.name));
    return exports.has(`tf_${name}_prepare`) && exports.has(`tf_${name}_finish`);
  }

  /**
   * `name` started once and put back to just after its start-up for each run (prepared.ts), or
   * null when its module cannot be. `key`: what the start-up's trees and environment are known by
   * (the caller makes another when they change); `start`: the start-up's options.
   */
  prepared(name: WasmToolName, key: string, start: readonly string[] = []): PreparedTool | null {
    // With PRINTER set, dvips's start-up reads config.$PRINTER, which `-o` would have skipped, and
    // tf_dvips_finish refuses -o: every page would be refused (TeXforge never sets it).
    if (name === 'dvips' && this.env.PRINTER) return null;
    return this.canPrepare(name) ? new PreparedTool(this, name, JSON.stringify([key, this.env]), start) : null;
  }

  /** Start making instances until `poolSize` are ready or on the way. */
  #fill(name: WasmToolName): void {
    const have = (this.#warm.get(name)?.length ?? 0) + (this.#pending.get(name) ?? 0);
    for (let i = have; i < this.poolSize; i++) {
      this.#pending.set(name, (this.#pending.get(name) ?? 0) + 1);
      this.#instantiate(name).then(
        (inst) => {
          this.#pending.set(name, this.#pending.get(name)! - 1);
          let list = this.#warm.get(name);
          if (!list) this.#warm.set(name, (list = []));
          list.push(inst);
          for (const w of this.#waiters.get(name)?.splice(0) ?? []) w.resolve();
        },
        (e: unknown) => {
          this.#pending.set(name, this.#pending.get(name)! - 1);
          for (const w of this.#waiters.get(name)?.splice(0) ?? []) w.reject(e);
        },
      );
    }
  }

  /** Make sure fresh instances of `name` are being made; resolves when at least one is ready. */
  prepare(name: WasmToolName): Promise<void> {
    this.#fill(name);
    if (this.ready(name)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let list = this.#waiters.get(name);
      if (!list) this.#waiters.set(name, (list = []));
      list.push({ resolve, reject });
    });
  }

  /** Whether `runSync(name)` can run now. */
  ready(name: WasmToolName): boolean {
    return (this.#warm.get(name)?.length ?? 0) > 0;
  }

  async run(name: WasmToolName, req: WasmRunRequest): Promise<WasmRunResult> {
    for (;;) {
      const r = this.runSync(name, req);
      if (r) return r;
      await this.prepare(name);
    }
  }

  /** Run on an instance made ahead of time; null if none is ready (call `prepare` first). */
  runSync(name: WasmToolName, req: WasmRunRequest): WasmRunResult | null {
    const w = this.#warm.get(name)?.shift();
    if (!w) return null;
    try {
      return execute(name, w.module, w.sink, req);
    } finally {
      this.#fill(name);
    }
  }
}

/** The Emscripten FS node of a world-backed directory or file carries these. */
interface WorldNode {
  tfPath: string;
  tfWritable: boolean;
  tfOrigin?: Uint8Array;
  contents: any;
  usedBytes?: number;
  node_ops: any;
  mode: number;
  name: string;
  parent: WorldNode;
}

function join(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

/** A question the program's file system asked of the world, and its answer (`WorldMount.asked`). */
export type WorldQuestion =
  | { op: 'read'; path: string; answer: Uint8Array | null }
  | { op: 'kind'; path: string; answer: 'file' | 'dir' | null }
  | { op: 'list'; path: string; answer: string[] | null }
  | { op: 'denied'; path: string; answer: string | null };

/**
 * One run's world in a module's file system: /p (writable) and the trees (read-only) as
 * directories whose entries are looked up in `req.world` when the program asks for them, the
 * host's directories at the top when the world has a root, the working directory, the inputs; and
 * what the run read, wrote and was refused. `mount` sets it up; `outputs` collects what the
 * program wrote under /p. A fresh instance is thrown away after its run; a kept one (prepared.ts)
 * is given back its file system by `unmount`, so that the next run sees only its own world.
 */
export class WorldMount {
  readonly name: WasmToolName;
  readonly M: EmModule;
  readonly req: WasmRunRequest;
  /** World files under /p the program looked at (opened or stat'ed), in order. */
  readonly reads: string[] = [];
  readonly #readSet = new Set<string>();
  /** Files materialized or made under the mounts (for the outputs). */
  readonly #nodes: WorldNode[] = [];
  readonly #deleted = new Set<string>();
  readonly #denied = new Set<string>();
  /** The mount points besides /p, as this run found them. */
  trees: string[] = [];
  /** Every question asked of the world while `recording` is set, in order (prepared.ts). */
  recording: WorldQuestion[] | null = null;
  /** Paths outside the world's questions to leave out of `recording`: the trees' (prepared.ts). */
  unrecorded: (p: string) => boolean = () => false;
  /** What the world threw, if it refused a question (a cancelled job): not the module's fault. */
  worldThrew: unknown = undefined;
  #savedRootOps: unknown = null;

  constructor(name: WasmToolName, M: EmModule, req: WasmRunRequest) {
    this.name = name;
    this.M = M;
    this.req = req;
  }

  /** Files outside the project the program asked for and may not read. */
  get denied(): string[] {
    return [...this.#denied];
  }

  /** Add what another run asked on this one's behalf (prepared.ts: the start-up's questions, asked again). */
  note(reads: readonly string[], denied: readonly string[]): void {
    for (const p of reads) {
      if (!this.#readSet.has(p)) {
        this.#readSet.add(p);
        this.reads.push(p);
      }
    }
    for (const d of denied) this.#denied.add(d);
  }

  /** `f()`, a question to the world; what it throws is noted (`worldThrew`). */
  #world<T>(f: () => T): T {
    try {
      return f();
    } catch (e) {
      this.worldThrew = e;
      throw e;
    }
  }

  #ask<T>(q: Omit<WorldQuestion, 'answer'>, f: () => T): T {
    const answer = this.#world(f);
    if (this.recording && !this.unrecorded(q.path)) this.recording.push({ ...q, answer } as WorldQuestion);
    return answer;
  }

  #kind(p: string): 'file' | 'dir' | null {
    return this.#ask({ op: 'kind', path: p }, () => this.req.world.kind(p));
  }

  #read(p: string): Uint8Array | null {
    return this.#ask({ op: 'read', path: p }, () => this.req.world.read(p));
  }

  #list(p: string): string[] | null {
    return this.#ask({ op: 'list', path: p }, () => this.req.world.list(p));
  }

  /** Not there: perhaps because it may not be read (confined mode), which is reported. */
  #absent(p: string): unknown {
    const world = this.req.world;
    const d = world.denied ? this.#ask({ op: 'denied', path: p }, () => world.denied!(p) ?? null) : null;
    if (d) this.#denied.add(d);
    return new this.M.FS.ErrnoError(ENOENT);
  }

  /** Mount the world, go to the working directory and place the inputs. */
  mount(): void {
    const { FS, MEMFS } = this.M;
    const self = this;
    const req = this.req;
    const world = req.world;
    // A Windows host path (`C:\Users\…`) is no path of the module's POSIX file system: the
    // program runs in /p, as the engine does there (core vfs/outside.ts `engineLayout`). Taken as a
    // root, its chdir failed (ErrnoError, ENOENT: makeindex in the Windows VM, 2026-12-20).
    const root = world.root?.startsWith('/') ? world.root : null;
    const deleted = this.#deleted;

    const dirOps = MEMFS.ops_table.dir.node;
    const worldDirOps = {
      ...dirOps,
      lookup(parent: WorldNode, nm: string) {
        const p = join(parent.tfPath, nm);
        if (deleted.has(p)) throw new FS.ErrnoError(ENOENT);
        // The project folder at its host path: the project (/p) itself, writable.
        if (root !== null && p === root) return materialize(parent, nm, '/p', 'dir', true);
        const k = self.#kind(p);
        if (!k) throw self.#absent(p);
        return materialize(parent, nm, p, k, parent.tfWritable);
      },
      readdir(node: WorldNode) {
        const names = new Set<string>(Object.keys(node.contents));
        for (const n of self.#list(node.tfPath) ?? []) if (!deleted.has(join(node.tfPath, n))) names.add(n);
        return ['.', '..', ...[...names].sort()];
      },
      mknod(parent: WorldNode, nm: string, mode: number, dev: number) {
        if (!parent.tfWritable) throw new FS.ErrnoError(EROFS);
        deleted.delete(join(parent.tfPath, nm));
        const n = dirOps.mknod(parent, nm, mode, dev);
        n.tfPath = join(parent.tfPath, nm);
        n.tfWritable = true;
        if (FS.isDir(n.mode)) n.node_ops = worldDirOps;
        self.#nodes.push(n);
        return n;
      },
      unlink(parent: WorldNode, nm: string) {
        if (!parent.tfWritable) throw new FS.ErrnoError(EROFS);
        FS.lookupNode(parent, nm);
        dirOps.unlink(parent, nm);
        deleted.add(join(parent.tfPath, nm));
      },
      rename(oldNode: WorldNode, newDir: WorldNode, newName: string) {
        if (!oldNode.parent.tfWritable || !newDir.tfWritable) throw new FS.ErrnoError(EROFS);
        const from = join(oldNode.parent.tfPath, oldNode.name);
        dirOps.rename(oldNode, newDir, newName);
        deleted.add(from);
        oldNode.tfPath = join(newDir.tfPath, newName);
        delete oldNode.tfOrigin;
      },
      rmdir(parent: WorldNode, nm: string) {
        if (!parent.tfWritable) throw new FS.ErrnoError(EROFS);
        dirOps.rmdir(parent, nm);
      },
      symlink() {
        throw new FS.ErrnoError(EROFS);
      },
    };

    function materialize(parent: WorldNode | null, nm: string, p: string, k: 'file' | 'dir', writable: boolean): WorldNode {
      if (k === 'dir') {
        const n: WorldNode = MEMFS.createNode(parent, nm, S_IFDIR | (writable ? 0o755 : 0o555), 0);
        n.node_ops = worldDirOps;
        n.tfPath = p;
        n.tfWritable = writable;
        return n;
      }
      const bytes = self.#read(p);
      if (!bytes) throw new FS.ErrnoError(ENOENT);
      const n: WorldNode = MEMFS.createNode(parent, nm, S_IFREG | (writable ? 0o644 : 0o444), 0);
      // A writable node gets its own copy: MEMFS may write into `contents` in place.
      n.contents = writable ? bytes.slice() : bytes;
      n.usedBytes = bytes.length;
      n.tfOrigin = bytes;
      n.tfPath = p;
      n.tfWritable = writable;
      self.#nodes.push(n);
      if (p.startsWith('/p/') && !self.#readSet.has(p)) {
        self.#readSet.add(p);
        self.reads.push(p);
      }
      return n;
    }

    // Mount points: /p (writable) and the trees (read-only), each a world-backed directory.
    const mount = (p: string, writable: boolean) => {
      const parentPath = p.slice(0, p.lastIndexOf('/')) || '/';
      const parent = FS.lookupPath(parentPath).node;
      const nm = p.slice(p.lastIndexOf('/') + 1);
      materialize(parent, nm, p, 'dir', writable);
    };
    if (!FS.analyzePath('/t').exists) FS.mkdir('/t');
    if (this.#world(() => world.kind('/p')) === 'dir') mount('/p', true);
    else FS.mkdir('/p');
    this.trees = req.trees ?? (() => {
      const out: string[] = [];
      for (let i = 0; this.#world(() => world.kind(`/t/${i}`)) === 'dir'; i++) out.push(`/t/${i}`);
      return out;
    })();
    for (const t of this.trees) mount(t, false);
    for (const d of ['/bin', '/tmp']) if (!FS.analyzePath(d).exists) FS.mkdir(d);
    FS.writeFile(`/bin/${this.name}`, ''); // kpathsea wants dirname(argv[0]) to exist
    let cwd = req.cwd ?? '/p';
    if (root !== null) {
      // Emscripten's own /home (with /home/web_user, an empty folder of its runtime) would hide the
      // host's /home, where a Linux user's projects and HOME are: the project folder could not be
      // reached, and the program's chdir there failed (ErrnoError, ENOENT). Taken out, so that
      // /home is looked up in the world like any other host directory (a kept instance gets it
      // back from `unmount` as a world directory too, and drops it again).
      dropOwnHome(FS);
      // The host's directories at the top, beside the mounts: a name the root does not hold is
      // looked up in the world, read only. (A host directory named like a mount, /p, /t, /tmp, /bin,
      // /dev or /proc, is hidden by it.)
      const rootOps = MEMFS.ops_table.dir.node;
      this.#savedRootOps = FS.root.node_ops;
      FS.root.node_ops = {
        ...rootOps,
        lookup(parent: WorldNode, nm: string) {
          const p = `/${nm}`;
          if (root === p) return materialize(parent, nm, '/p', 'dir', true);
          const k = self.#kind(p);
          if (!k) throw self.#absent(p);
          return materialize(parent, nm, p, k, false);
        },
      };
      // A project folder under a directory the module keeps for itself (/tmp, the mounts, /dev,
      // /proc, /bin: hidden from the world by those) is not reached by its host path: the program
      // runs in /p, as the engine does then (core vfs/outside.ts `engineLayout`).
      if ((cwd === '/p' || cwd.startsWith('/p/')) && !ownTop(root)) cwd = root + cwd.slice(2);
    }
    if (!FS.analyzePath('/home').exists) FS.mkdir('/home');
    FS.chdir(cwd);
    const here = (FS.lookupPath(FS.cwd()).node as WorldNode).tfPath;
    for (const [p, bytes] of req.inputs ?? []) {
      // the world's file of that name is neither read nor reported: the input stands in its place
      if (here) deleted.add(join(here, p));
      FS.writeFile(p, bytes);
      const n = FS.lookupPath(p).node as WorldNode;
      n.tfOrigin = bytes;
    }
  }

  /** Files created or changed under /p: engine path → bytes (null: deleted). */
  outputs(): Map<string, Uint8Array | null> {
    const outputs = new Map<string, Uint8Array | null>();
    for (const n of this.#nodes) {
      if (!n.tfWritable || !n.tfPath.startsWith('/p/') || (n.mode & S_IFREG) !== S_IFREG) continue;
      if (this.#deleted.has(n.tfPath)) continue;
      const data: Uint8Array = (n.contents as Uint8Array).subarray(0, n.usedBytes ?? 0);
      if (n.tfOrigin && sameBytes(n.tfOrigin, data)) continue;
      outputs.set(n.tfPath, data.slice());
    }
    for (const p of this.#deleted) if (this.req.world.kind(p) === 'file') outputs.set(p, null);
    return outputs;
  }

  /**
   * Give the file system back as it was before `mount`, for a kept instance: every file the
   * program left open is closed (fd 3 and up), /p and the trees and the host directories the run
   * looked up are taken out (with everything under them, the inputs and outputs too), /tmp is
   * emptied, and the top directory's lookups are MEMFS's own again.
   */
  unmount(): void {
    const { FS } = this.M;
    FS.streams.forEach((s: unknown, fd: number) => {
      if (!s || fd < 3) return;
      try {
        FS.close(s);
      } catch {
        FS.streams[fd] = null;
      }
    });
    try {
      FS.chdir('/');
    } catch {
      // the top is always there
    }
    if (this.#savedRootOps) FS.root.node_ops = this.#savedRootOps;
    this.#savedRootOps = null;
    const drop = (node: WorldNode) => dropNode(FS, node);
    const top = FS.root.contents as Record<string, WorldNode>;
    for (const [nm, node] of Object.entries(top)) {
      // what the world put at the top (/p, host directories), and /tmp's files
      if (node.tfPath !== undefined || nm === 'p') drop(node);
    }
    for (const d of ['/t', '/tmp']) {
      const node = FS.analyzePath(d).exists ? (FS.lookupPath(d).node as WorldNode) : null;
      if (node) for (const child of Object.values(node.contents) as WorldNode[]) drop(child);
    }
  }
}

/**
 * The top-level directories a tool's file system keeps for itself: the mounts, /bin (`argv[0]`'s),
 * and Emscripten's /tmp, /dev and /proc. A host directory of the same name is hidden by them.
 */
export const TOOL_OWN_TOP = new Set(['p', 't', 'tmp', 'bin', 'dev', 'proc']);

/** Whether host path `p` begins with a directory the tool's file system keeps (TOOL_OWN_TOP). */
export function ownTop(p: string): boolean {
  return TOOL_OWN_TOP.has(p.split('/').filter(Boolean)[0] ?? '');
}

/** Take a node out of the module's file system, with everything under it. */
function dropNode(FS: any, node: WorldNode): void {
  if (FS.isDir(node.mode) && node.contents && typeof node.contents === 'object') for (const child of Object.values(node.contents) as WorldNode[]) dropNode(FS, child);
  try {
    FS.hashRemoveNode(node);
  } catch {
    // not in the name table
  }
  if (node.parent?.contents) delete node.parent.contents[node.name];
}

/** Take out Emscripten's own /home (made by its runtime, holding /home/web_user), if it is there. */
function dropOwnHome(FS: any): void {
  const node = (FS.root.contents as Record<string, WorldNode | undefined>).home;
  if (node && node.tfPath === undefined) dropNode(FS, node);
}

function execute(name: WasmToolName, M: EmModule, sink: { lines: string[]; exit: number | null }, req: WasmRunRequest): WasmRunResult {
  const t0 = performance.now();
  const run = new WorldMount(name, M, req);
  run.mount();

  // Emscripten's runtime writes the program's status into process.exitCode; it is ours to report.
  const proc = globalThis.process;
  const savedExitCode = proc?.exitCode;
  let exitCode = -1;
  try {
    const r = M.callMain([...req.args]);
    if (typeof r === 'number') exitCode = r;
  } catch (e: any) {
    if (e && e.name === 'ExitStatus') exitCode = e.status;
    else throw e;
  } finally {
    if (proc) proc.exitCode = savedExitCode;
  }
  if (sink.exit !== null && exitCode === -1) exitCode = sink.exit;
  return { exitCode, log: sink.lines.join('\n'), outputs: run.outputs(), reads: run.reads, denied: run.denied, ms: performance.now() - t0 };
}

/**
 * Whether two byte arrays hold the same bytes. Either may be another typed array over bytes at run
 * time (a module's file system can hold an Int8Array: Metafont's): compared as bytes, through
 * Buffer views of the same memory, so neither the type nor the sign of a byte matters.
 */
export function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength !== b.byteLength) return false;
  return Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
}
