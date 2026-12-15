/**
 * Running mp-tikz-wasm's `bibtex.wasm` and `makeindex.wasm` (docs/10 §6, docs/05 §7) over the
 * world, not over a folder: /p and every /t/<n> are mounted into the module's Emscripten file
 * system as directories whose entries are looked up in a world view when the program asks for
 * them. kpathsea runs unmodified inside the module, reads the generated texmf.cnf from
 * /t/0/web2c and the trees' ls-R through the same view, exactly as the engines do. What the
 * program writes under /p is collected as its outputs; nothing reaches a disk.
 *
 * web2c programs are not reentrant, so every run gets a fresh instance. The compiled module is
 * kept, and one instance per program is made ahead of time, so that a shell-escape request,
 * which arrives synchronously from inside the engine (`tf_system`), can run without waiting.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import * as os from 'node:os';
import { pathToFileURL } from 'node:url';
import { wasmToolDir } from '../mptikz.ts';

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
}

export type WasmToolName = 'bibtex' | 'makeindex';

export interface WasmRunRequest {
  /** argv without argv[0]. */
  args: string[];
  world: ToolWorld;
  /** The working directory, an engine path under /p. Default '/p'. */
  cwd?: string;
  /** Mount points besides /p: the trees present in the world. Default: /t/0 … while they exist. */
  trees?: string[];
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

interface EmModule {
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

type Instance = { module: EmModule; sink: { lines: string[]; exit: number | null } };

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
}

function join(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

function execute(name: WasmToolName, M: EmModule, sink: { lines: string[]; exit: number | null }, req: WasmRunRequest): WasmRunResult {
  const t0 = performance.now();
  const { FS, MEMFS } = M;
  const world = req.world;
  const reads: string[] = [];
  const readSet = new Set<string>();
  const nodes: WorldNode[] = [];
  const deleted = new Set<string>();
  const denied = new Set<string>();
  const root = world.root ?? null;
  /** Not there: perhaps because it may not be read (confined mode), which is reported. */
  const absent = (p: string) => {
    const d = world.denied?.(p) ?? null;
    if (d) denied.add(d);
    return new FS.ErrnoError(ENOENT);
  };

  const dirOps = MEMFS.ops_table.dir.node;
  const worldDirOps = {
    ...dirOps,
    lookup(parent: WorldNode, nm: string) {
      const p = join(parent.tfPath, nm);
      if (deleted.has(p)) throw new FS.ErrnoError(ENOENT);
      // The project folder at its host path: the project (/p) itself, writable.
      if (root !== null && p === root) return materialize(parent, nm, '/p', 'dir', true);
      const k = world.kind(p);
      if (!k) throw absent(p);
      return materialize(parent, nm, p, k, parent.tfWritable);
    },
    readdir(node: WorldNode) {
      const names = new Set<string>(Object.keys(node.contents));
      for (const n of world.list(node.tfPath) ?? []) if (!deleted.has(join(node.tfPath, n))) names.add(n);
      return ['.', '..', ...[...names].sort()];
    },
    mknod(parent: WorldNode, nm: string, mode: number, dev: number) {
      if (!parent.tfWritable) throw new FS.ErrnoError(EROFS);
      deleted.delete(join(parent.tfPath, nm));
      const n = dirOps.mknod(parent, nm, mode, dev);
      n.tfPath = join(parent.tfPath, nm);
      n.tfWritable = true;
      if (FS.isDir(n.mode)) n.node_ops = worldDirOps;
      nodes.push(n);
      return n;
    },
    unlink(parent: WorldNode, nm: string) {
      if (!parent.tfWritable) throw new FS.ErrnoError(EROFS);
      FS.lookupNode(parent, nm);
      dirOps.unlink(parent, nm);
      deleted.add(join(parent.tfPath, nm));
    },
    rename(oldNode: WorldNode & { parent: WorldNode; name: string }, newDir: WorldNode, newName: string) {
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
    const bytes = world.read(p);
    if (!bytes) throw new FS.ErrnoError(ENOENT);
    const n: WorldNode = MEMFS.createNode(parent, nm, S_IFREG | (writable ? 0o644 : 0o444), 0);
    // A writable node gets its own copy: MEMFS may write into `contents` in place.
    n.contents = writable ? bytes.slice() : bytes;
    n.usedBytes = bytes.length;
    n.tfOrigin = bytes;
    n.tfPath = p;
    n.tfWritable = writable;
    nodes.push(n);
    if (p.startsWith('/p/') && !readSet.has(p)) {
      readSet.add(p);
      reads.push(p);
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
  if (world.kind('/p') === 'dir') mount('/p', true);
  else FS.mkdir('/p');
  const trees = req.trees ?? (() => {
    const out: string[] = [];
    for (let i = 0; world.kind(`/t/${i}`) === 'dir'; i++) out.push(`/t/${i}`);
    return out;
  })();
  for (const t of trees) mount(t, false);
  for (const d of ['/bin', '/tmp']) if (!FS.analyzePath(d).exists) FS.mkdir(d);
  FS.writeFile(`/bin/${name}`, ''); // kpathsea wants dirname(argv[0]) to exist
  let cwd = req.cwd ?? '/p';
  if (root !== null) {
    // The host's directories at the top, beside the mounts: a name the root does not hold is
    // looked up in the world, read only. (A host directory named like a mount, /p, /t, /tmp, /bin,
    // /dev or /proc, is hidden by it.)
    const rootOps = MEMFS.ops_table.dir.node;
    FS.root.node_ops = {
      ...rootOps,
      lookup(parent: WorldNode, nm: string) {
        const p = `/${nm}`;
        if (root === p) return materialize(parent, nm, '/p', 'dir', true);
        const k = world.kind(p);
        if (!k) throw absent(p);
        return materialize(parent, nm, p, k, false);
      },
    };
    if (cwd === '/p' || cwd.startsWith('/p/')) cwd = root + cwd.slice(2);
  }
  if (!FS.analyzePath('/home').exists) FS.mkdir('/home');
  FS.chdir(cwd);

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

  const outputs = new Map<string, Uint8Array | null>();
  for (const n of nodes) {
    if (!n.tfWritable || !n.tfPath.startsWith('/p/') || (n.mode & S_IFREG) !== S_IFREG) continue;
    if (deleted.has(n.tfPath)) continue;
    const data: Uint8Array = (n.contents as Uint8Array).subarray(0, n.usedBytes ?? 0);
    if (n.tfOrigin && sameBytes(n.tfOrigin, data)) continue;
    outputs.set(n.tfPath, data.slice());
  }
  for (const p of deleted) if (world.kind(p) === 'file') outputs.set(p, null);
  return { exitCode, log: sink.lines.join('\n'), outputs, reads, denied: [...denied], ms: performance.now() - t0 };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
