/**
 * The PDF step of the dvips route: PostScript to PDF as `ps2pdf` makes it, with Ghostscript.
 *
 * `PdfStep` is what the converter's worker calls, one PostScript file at a time. Two kinds:
 *
 * - `WasmGhostscript`: mp-tikz-wasm's Ghostscript 10.08.0 built with the pdfwrite device
 *   (`gs.mjs`, `gs.wasm`; AGPL-3.0), driven through Ghostscript's C API (gsapi_*), a fresh
 *   interpreter instance per file in one module. What the application uses.
 * - `NativeGhostscript`: a Ghostscript program on the computer, run as a process with the same
 *   arguments. A stand-in for tests and measurements only (TEXFORGE_DVIPS_PDF=native); its bytes
 *   are not the WebAssembly module's.
 *
 * The arguments are mp-tikz-wasm's (its src/ts/ps2pdf.ts): Ghostscript 10.08.0's `ps2pdf` →
 * `ps2pdf14` → `ps2pdfwr` command line, with argv[0] `gs` (pdfwrite writes its command line into
 * the PDF as a %%Invocation comment), the input `in.ps` and the output `out.pdf`. Unless `plain`,
 * it adds -dOmitInfoDate -dOmitID -dOmitXMP (pdfwrite ignores SOURCE_DATE_EPOCH: without them the
 * PDF carries the clock's dates and an /ID made from the clock) and embeds every font, the 14
 * standard ones included (`<< /NeverEmbed [ ] >> setdistillerparams` ahead of the document).
 * Unless `plain` it also adds -dUseFastColor (the owner's decision, 2026-12-18): Ghostscript's own
 * colour conversions instead of its ICC colour management, which spares each page that uses CMYK
 * the colour set-up (about 60 ms; a PSTricks picture's page 138 → 88 ms). pdfwrite keeps a
 * document's colours as written, so the pages measured differed only in the %%Invocation line and
 * the offsets after it. `plain` (the export) stays ps2pdf's own command line.
 *
 * What the PostScript may read (`PdfReads`): with -dSAFER, TeX Live's `ps2pdf` lets a document's
 * PostScript open no file at all, not even one beside it (`(river.dat) run` in pst-geo stops with
 * invalidfileaccess). Here it may read, and only read, the project's folder, which is its current
 * directory, and TeX Live's folders. The module's file system holds those besides the job's own
 * files, read-only, at their host paths: the project as the engines see it (the editor's text, through
 * the session's file view, so a page that read a file is made again when it changes), TeX Live's
 * folders from the disk, read as asked. The job keeps -dSAFER, with every file permitted for reading
 * (`gsapi_add_control_path`, not an argument, so the command line pdfwrite records is ps2pdf's).
 * Writing stays as -dSAFER has it: the output file only, in the job's own directory.
 *
 * A page (the reproducible mode, with `reads`) starts from a snapshot rather than a fresh start
 * (`WasmGhostscript.snapshots`): the module's memory taken once, just after an interpreter has
 * started with the page's arguments and before it reads its PostScript, and put back before each
 * page. Starting an interpreter (its PostScript initialisation, the pdfwrite device) is most of a
 * small page's time. The arguments are the same as a fresh start's, the input file among them
 * (empty when the snapshot is taken: pdfwrite records the command line, files as `?`), and the
 * PostScript is then run by `gsapi_run_file`: the same PDF, the same messages and the same code as
 * a fresh start gives, and every page starts from the same memory, whatever ran before.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PS2PDF14 = ['-dCompatibilityLevel=1.4', '-dWriteXRefStm=false', '-dWriteObjStms=false'];
/** What the reproducible mode adds to ps2pdf's options. */
export const REPRODUCIBLE = ['-dOmitInfoDate=true', '-dOmitID=true', '-dOmitXMP=true'];
/** PostScript run ahead of the document in the reproducible mode: embed every font. */
export const EMBED_ALL = '<< /NeverEmbed [ ] >> setdistillerparams';
/** What the reproducible mode (the preview's pages) adds for speed: no ICC colour set-up. */
export const FAST_COLOUR = ['-dUseFastColor'];

/** Ghostscript's arguments, without argv[0] ('gs'), to turn the PostScript file `input` into the PDF `output`. */
export function ps2pdfArgs(input: string, output: string, o: { plain?: boolean } = {}): string[] {
  const opts = o.plain ? PS2PDF14 : [...PS2PDF14, ...REPRODUCIBLE, ...FAST_COLOUR];
  return [
    '-P-', '-dSAFER', ...opts, '-q', '-P-', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pdfwrite', '-sstdout=%stderr',
    `-sOutputFile=${output}`, '-P-', '-dSAFER', ...opts, ...(o.plain ? [] : ['-c', EMBED_ALL, '-f']), input,
  ];
}

export interface PdfStepResult {
  /** The PDF, or null when none was written. */
  pdf: Uint8Array | null;
  /** What Ghostscript printed. */
  log: string;
  /** Ghostscript's code: 0 when it ended normally, negative after an error. */
  code: number;
  /** The project's files (`/p/…`) the PostScript looked up and read. */
  read?: string[];
}

/** The project's files as the engines see them, by engine path (`/p/…`): a file view's (dvips ToolWorld). */
export interface PdfProjectFiles {
  read(path: string): Uint8Array | null;
  kind(path: string): 'file' | 'dir' | null;
  list(dir: string): string[] | null;
}

/** What a job's PostScript may read. */
export interface PdfReads {
  /**
   * The project: its folder's host path (the job's current directory, or `dir` in it) and its
   * files. Null: none.
   */
  project: { at: string; files: PdfProjectFiles; dir?: string } | null;
  /** Host folders it may read besides: TeX Live's (`TexTree.texLiveDirs`). */
  dirs: readonly string[];
  /**
   * What Ghostscript itself permits reading (`gsapi_add_control_path`): `'all'` (the default, the
   * dvips route's), any file of the module's file system; `'mounted'`, only the job's directory,
   * the project and `dirs`, so that -dSAFER still refuses everything else (`%pipe%` among them).
   */
  permit?: 'all' | 'mounted';
}

export interface PdfStep {
  /** For reports: 'ghostscript.wasm 10.08.0' or 'native gs (stand-in)'. */
  readonly label: string;
  /**
   * PostScript to PDF, with ps2pdf's arguments; `plain`: exactly those, else reproducible. `reads`:
   * the folders its PostScript may read; without, none (as ps2pdf's -dSAFER).
   */
  convert(ps: Uint8Array, plain: boolean, reads?: PdfReads): PdfStepResult;
}

// ---------------------------------------------------------------- the WebAssembly module

/** The Emscripten module of the Ghostscript port (its gs.mjs), as far as it is used here. */
interface GsModule {
  HEAPU8: Uint8Array;
  FS: any;
  NODEFS: any;
  _gsapi_add_control_path(instance: number, type: number, path: number): number;
  _malloc(n: number): number;
  _free(p: number): void;
  addFunction(fn: (...args: number[]) => number, sig: string): number;
  _gsapi_new_instance(pinstance: number, caller: number): number;
  _gsapi_delete_instance(instance: number): void;
  _gsapi_set_stdio(instance: number, stdin: number, stdout: number, stderr: number): number;
  _gsapi_init_with_args(instance: number, argc: number, argv: number): number;
  _gsapi_run_file(instance: number, file: number, userErrors: number, exitCode: number): number;
  _gsapi_exit(instance: number): number;
}
type GsFactory = (opts: Record<string, unknown>) => Promise<GsModule>;

/** gs_error_Quit: what -dBATCH's normal end returns from gsapi_init_with_args. */
const GS_QUIT = -101;
/** The job's directory inside the module. */
const JOB = '/gsjob';
const ENOENT = 44;
const EIO = 29;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
/** gs_permit_file_reading, for gsapi_add_control_path. */
const PERMIT_READ = 0;
/** WASI's EROFS, what the module's file system reports. */
const EROFS = 69;
/** Open flags that write: O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND. */
const WRITE_FLAGS = 1 | 2 | 64 | 512 | 1024;
/** Open flags that make or empty a file: O_CREAT, O_EXCL, O_TRUNC. */
const MAKE_FLAGS = 64 | 128 | 512;
/** A snapshot keeps its memory in pieces of this size, leaving out those that are all zero. */
const CHUNK = 65536;

/**
 * The module's memory and open files just after an interpreter started with a page's arguments
 * (`args`), before reading its PostScript.
 */
interface Snapshot {
  args: string[];
  instance: number;
  /** Where the input's name is, followed by a cell for gsapi_run_file's exit code. */
  input: number;
  /** The memory's size when taken, and its pieces that are not all zero (offset, bytes). */
  length: number;
  chunks: Array<[number, Uint8Array]>;
  /** The files the interpreter had open (pdfwrite's temporary files and its output), as they were. */
  files: Array<{ fd: number; path: string; flags: number; position: number; contents: Uint8Array }>;
  /** What starting printed (nothing, with -q). */
  said: Uint8Array[];
  /** The C stack pointer, which must be where it was (no C frame is live between gsapi calls). */
  stack: number;
}

/** Whether host path `p` is `dir` or below it. */
function within(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
}

/** Whether a directory holds the module's two files. */
export function hasGhostscript(dir: string | null | undefined): dir is string {
  return !!dir && fs.existsSync(path.join(dir, 'gs.mjs')) && fs.existsSync(path.join(dir, 'gs.wasm'));
}

/**
 * Patterns that admit a relative file name (Ghostscript checks one against the patterns as given,
 * `inc.ps`, not as a path from the root): one per first character, every character but `/`, `%`
 * and `|`, so that no pattern admits an absolute path, an IO device (`%pipe%`, `%os%`) or a pipe.
 * Each is the C string of one byte and `*` (bytes from 0x80 for names in UTF-8).
 */
const RELATIVE_NAMES: string[] = (() => {
  const out: string[] = [];
  for (let c = 0x21; c < 0x7f; c++) if (c !== 0x2f && c !== 0x25 && c !== 0x7c) out.push(String.fromCharCode(c) + '*');
  for (let c = 0x80; c < 0x100; c++) out.push(String.fromCharCode(c) + '*');
  return out;
})();

export class WasmGhostscript implements PdfStep {
  readonly label: string;
  readonly #M: GsModule;
  readonly #cell: number;
  readonly #fns: [number, number, number];
  #out: Uint8Array[] = [];
  /** Host folders mounted (read-only, at their own paths). */
  readonly #mounted: string[] = [];
  /** Whether the module's NODEFS has been made read-only. */
  #readOnly = false;
  /** What the current job may read (gsapi_add_control_path patterns); null: as -dSAFER has it. */
  #permitReads: string[] | null = null;
  /** The project's files the current job read (`/p/…`). */
  #projectReads: string[] = [];
  /** The module trapped: it is not used again. */
  broken = false;
  /**
   * Pages (the reproducible mode, with `reads`) start from a snapshot of a started interpreter
   * (see the top of this file). False: each starts afresh, as the export always does.
   */
  snapshots = true;
  readonly #stackNow: () => number;
  #snapshot: Snapshot | null = null;
  /** The snapshot's interpreter is in the module, started and not yet used (just taken). */
  #live = false;

  private constructor(M: GsModule, label: string, exports: WebAssembly.Exports) {
    this.#M = M;
    this.label = label;
    const stack = exports.emscripten_stack_get_current;
    this.#stackNow = typeof stack === 'function' ? (stack as () => number) : () => -1;
    this.#cell = M._malloc(16);
    const collect = (_caller: number, ptr: number, len: number) => {
      if (len > 0) this.#out.push(this.#M.HEAPU8.slice(ptr, ptr + len));
      return len;
    };
    this.#fns = [M.addFunction(() => 0, 'iiii'), M.addFunction(collect, 'iiii'), M.addFunction(collect, 'iiii')];
  }

  /** Load gs.mjs and gs.wasm from `dir` and make the module (one per thread is enough). */
  static async create(dir: string, compiled?: WebAssembly.Module): Promise<WasmGhostscript> {
    const factory = ((await import(pathToFileURL(path.join(dir, 'gs.mjs')).href)) as { default: GsFactory }).default;
    const wasm = compiled ?? new WebAssembly.Module(fs.readFileSync(path.join(dir, 'gs.wasm')));
    let exports: WebAssembly.Exports = {};
    const M = await factory({
      noInitialRun: true,
      print: () => {},
      printErr: () => {},
      instantiateWasm: (imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
        const inst = new WebAssembly.Instance(wasm, imports);
        exports = inst.exports;
        receive(inst, wasm);
        return inst.exports;
      },
    });
    const gs = new WasmGhostscript(M, 'ghostscript.wasm', exports);
    const devices = gs.devices();
    if (!devices.includes('pdfwrite')) {
      throw new Error(`this Ghostscript module has no pdfwrite device (its devices: ${devices.join(', ') || 'none'})`);
    }
    return gs;
  }

  /**
   * Run Ghostscript as its command line would, in a fresh interpreter instance: `files` are written
   * in the job's directory (the current one), `args` run, the files named in `outputs` read back,
   * and the directory emptied.
   */
  run(args: string[], files: Record<string, Uint8Array>, outputs: string[], reads?: PdfReads): { code: number; log: string; files: Record<string, Uint8Array | null> } {
    return this.#job(files, outputs, reads, () => this.#once(args));
  }

  /** `run`'s job: the files, the folders it may read, `exec` (the interpreter's run), the outputs. */
  #job(files: Record<string, Uint8Array>, outputs: string[], reads: PdfReads | undefined, exec: () => number): { code: number; log: string; files: Record<string, Uint8Array | null> } {
    const M = this.#M;
    const FS = M.FS;
    if (this.broken) return { code: -100, log: 'Ghostscript stopped earlier in this thread', files: {} };
    try {
      FS.mkdirTree(JOB);
    } catch {
      // there already
    }
    for (const [name, bytes] of Object.entries(files)) FS.writeFile(`${JOB}/${name}`, bytes);
    this.#out = [];
    this.#projectReads = [];
    let cwd = JOB;
    let project: string | null = null;
    if (reads) {
      try {
        for (const d of reads.dirs) this.#mount(d);
        if (reads.project && path.isAbsolute(reads.project.at)) {
          this.#mountProject(reads.project.at, reads.project.files);
          cwd = project = reads.project.at;
          if (reads.project.dir) cwd = path.posix.join(project, reads.project.dir);
        }
      } catch (e) {
        this.#out.push(new TextEncoder().encode(`Ghostscript cannot read the folders: ${(e as Error).message}\n`));
      }
    }
    try {
      FS.chdir(cwd);
    } catch {
      // a folder the project no longer has: its top
      FS.chdir(project ?? JOB);
    }
    this.#permitReads = !reads
      ? null
      : reads.permit === 'mounted'
        ? [...RELATIVE_NAMES, `${JOB}/*`, ...(project ? [`${project}/*`] : []), ...reads.dirs.map((d) => `${d.replace(/\/+$/, '')}/*`)]
        : ['*'];
    let code: number;
    try {
      code = exec();
    } catch (e) {
      this.broken = true;
      code = -100;
      this.#out.push(new TextEncoder().encode(`Ghostscript stopped: ${(e as Error).message}\n`));
    } finally {
      this.#permitReads = null;
    }
    const log = new TextDecoder().decode(concat(this.#out));
    this.#out = [];
    const out: Record<string, Uint8Array | null> = {};
    for (const name of outputs) {
      try {
        out[name] = FS.readFile(`${JOB}/${name}`, { encoding: 'binary' }) as Uint8Array;
      } catch {
        out[name] = null;
      }
    }
    try {
      FS.chdir('/');
      for (const name of FS.readdir(JOB) as string[]) if (name !== '.' && name !== '..') FS.unlink(`${JOB}/${name}`);
    } catch {
      // the next job writes over it
    }
    // The project's files are the next job's view's: none is kept.
    if (project) FS.unmount(project);
    return { code, log, files: out };
  }

  /**
   * Mount host folder `dir` at its own path, read-only, unless it is there already (in a folder
   * mounted before). A folder that holds one mounted before is mounted over it: the same files.
   */
  #mount(dir: string): void {
    if (!path.isAbsolute(dir) || this.#mounted.some((m) => within(dir, m))) return;
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
    const FS = this.#M.FS;
    this.#readOnlyNodeFs();
    FS.mkdirTree(dir);
    FS.mount(this.#M.NODEFS, { root: dir }, dir);
    this.#mounted.push(dir);
  }

  /**
   * The project's folder at its host path `at`, read-only, its files from `files` (by `/p/…`) as
   * they are looked up: what the job looks up is recorded (#projectReads).
   */
  #mountProject(at: string, files: PdfProjectFiles): void {
    const FS = this.#M.FS;
    const MEMFS = FS.filesystems.MEMFS;
    const refuse = () => {
      throw new FS.ErrnoError(EROFS);
    };
    const reads = this.#projectReads;
    // The view may throw (a cancelled request): an I/O error to Ghostscript, never a trap in the module.
    const ask = <T>(f: () => T): T => {
      try {
        return f();
      } catch {
        throw new FS.ErrnoError(EIO);
      }
    };
    const memDir = MEMFS.ops_table.dir.node;
    const fileNode = { ...MEMFS.ops_table.file.node, setattr: refuse };
    const fileStream = {
      ...MEMFS.ops_table.file.stream,
      open(stream: { flags: number }) {
        if (stream.flags & WRITE_FLAGS) refuse();
      },
      write: refuse,
      allocate: refuse,
      msync: refuse,
    };
    type Node = { tfPath: string; contents: unknown; usedBytes: number; node_ops: unknown; stream_ops: unknown };
    const make = (parent: Node | null, name: string, p: string, k: 'file' | 'dir'): Node => {
      if (k === 'dir') {
        const n = MEMFS.createNode(parent, name, S_IFDIR | 0o555, 0) as Node;
        n.node_ops = dirNode;
        n.tfPath = p;
        return n;
      }
      const bytes = ask(() => files.read(p));
      if (!bytes) throw new FS.ErrnoError(ENOENT);
      reads.push(p);
      const n = MEMFS.createNode(parent, name, S_IFREG | 0o444, 0) as Node;
      n.node_ops = fileNode;
      n.stream_ops = fileStream;
      n.contents = bytes;
      n.usedBytes = bytes.length;
      n.tfPath = p;
      return n;
    };
    const dirNode = {
      ...memDir,
      lookup(parent: Node, name: string) {
        const p = `${parent.tfPath}/${name}`;
        const k = ask(() => files.kind(p));
        if (!k) throw new FS.ErrnoError(ENOENT);
        return make(parent, name, p, k);
      },
      readdir(node: Node) {
        return ['.', '..', ...(ask(() => files.list(node.tfPath)) ?? [])];
      },
      setattr: refuse,
      mknod: refuse,
      rename: refuse,
      unlink: refuse,
      rmdir: refuse,
      symlink: refuse,
    };
    FS.mkdirTree(at);
    FS.mount({ mount: () => make(null, '/', '/p', 'dir') }, {}, at);
  }

  /**
   * The module's NODEFS (only the folders #mount mounts use it) made read-only: creating, removing,
   * renaming, changing or opening for writing a file there fails with EROFS.
   */
  #readOnlyNodeFs(): void {
    if (this.#readOnly) return;
    this.#readOnly = true;
    const { NODEFS, FS } = this.#M;
    const refuse = () => {
      throw new FS.ErrnoError(EROFS);
    };
    for (const op of ['setattr', 'mknod', 'rename', 'unlink', 'rmdir', 'symlink']) NODEFS.node_ops[op] = refuse;
    for (const op of ['write', 'setattr', 'msync', 'allocate']) if (NODEFS.stream_ops[op]) NODEFS.stream_ops[op] = refuse;
    const open = NODEFS.stream_ops.open;
    NODEFS.stream_ops.open = (stream: { flags: number }) => {
      if (stream.flags & WRITE_FLAGS) refuse();
      return open(stream);
    };
  }

  #once(args: string[]): number {
    this.#endLive();
    const M = this.#M;
    const view = () => new DataView(M.HEAPU8.buffer);
    // *pinstance must be null: a non-null value asks to share that (existing) instance
    view().setUint32(this.#cell, 0, true);
    let code = M._gsapi_new_instance(this.#cell, 0);
    if (code < 0) return code;
    const instance = view().getUint32(this.#cell, true);
    try {
      code = M._gsapi_set_stdio(instance, ...this.#fns);
      if (code < 0) return code;
      code = this.#init(instance, args, this.#permitReads);
      return this.#exit(instance, code);
    } finally {
      M._gsapi_delete_instance(instance);
    }
  }

  /** gsapi_init_with_args with `args` (after argv[0], 'gs'); `permitReads`: what may be read besides (`true`: every file). */
  #init(instance: number, args: string[], permitReads: boolean | readonly string[] | null): number {
    const M = this.#M;
    const view = () => new DataView(M.HEAPU8.buffer);
    // `true`: any file the module's file system holds (the job's, Ghostscript's own, the folders
    // mounted); a list: only those patterns
    const patterns = permitReads === true ? ['*'] : permitReads || [];
    for (const pattern of patterns) {
      // a byte for each character below 0x100 (RELATIVE_NAMES), else UTF-8 (a folder's name)
      const bytes = [...pattern].every((ch) => ch.charCodeAt(0) < 0x100) ? Uint8Array.from(pattern, (ch) => ch.charCodeAt(0)) : new TextEncoder().encode(pattern);
      const at = M._malloc(bytes.length + 1);
      M.HEAPU8.set(bytes, at);
      M.HEAPU8[at + bytes.length] = 0;
      const code = M._gsapi_add_control_path(instance, PERMIT_READ, at);
      M._free(at);
      if (code < 0) return code;
    }
    const enc = new TextEncoder();
    const strs = ['gs', ...args].map((a) => enc.encode(a));
    const block = M._malloc(4 * strs.length + strs.reduce((n, s) => n + s.length + 1, 0));
    try {
      let p = block + 4 * strs.length;
      strs.forEach((s, i) => {
        view().setUint32(block + 4 * i, p, true);
        M.HEAPU8.set(s, p);
        M.HEAPU8[p + s.length] = 0;
        p += s.length + 1;
      });
      return M._gsapi_init_with_args(instance, strs.length, block);
    } finally {
      M._free(block);
    }
  }

  /** gsapi_exit, and the job's code: 0 for a normal end. */
  #exit(instance: number, code: number): number {
    const quit = this.#M._gsapi_exit(instance);
    if (code === GS_QUIT) code = 0;
    if (code === 0 && quit < 0) code = quit;
    return code;
  }

  /**
   * A page from the snapshot (taken first if there is none for these arguments): the memory and
   * the interpreter's open files put back, then the job's input (`JOB/in.ps`, already written) run
   * in the job's current directory, and the interpreter ended as a fresh start's is.
   */
  #fromSnapshot(args: string[]): number {
    const M = this.#M;
    const input = `${JOB}/in.ps`;
    if (this.#snapshot && this.#snapshot.args.join('\0') !== args.join('\0')) {
      this.#endLive();
      this.#snapshot = null;
    }
    if (!this.#snapshot) {
      const code = this.#take(args, input);
      if (code !== null) return code;
    } else if (!this.#live) {
      this.#restore();
      // what starting printed, as a fresh start prints it ahead of the page's messages
      this.#out = [...this.#snapshot.said];
    }
    this.#live = false;
    const snap = this.#snapshot!;
    try {
      return this.#exit(snap.instance, M._gsapi_run_file(snap.instance, snap.input, 0, snap.input + input.length + 1));
    } finally {
      M._gsapi_delete_instance(snap.instance);
      for (const f of snap.files) if (f.path !== `${JOB}/out.pdf`) this.#unlinkQuietly(f.path);
    }
  }

  /**
   * Start an interpreter with `args` on an empty `input`, and keep the module as it then is. Null
   * when it is kept (the interpreter left started, `#live`); else the code it failed with (ended).
   */
  #take(args: string[], input: string): number | null {
    const M = this.#M;
    const FS = M.FS;
    this.#endLive();
    const ps = FS.readFile(input, { encoding: 'binary' }) as Uint8Array;
    const cwd = FS.cwd();
    FS.writeFile(input, new Uint8Array(0));
    FS.chdir(JOB);
    const view = () => new DataView(M.HEAPU8.buffer);
    // The input's name and a cell for gsapi_run_file's exit code, in the snapshot's memory.
    const name = new TextEncoder().encode(input);
    const inputAt = M._malloc(name.length + 1 + 4);
    M.HEAPU8.set(name, inputAt);
    M.HEAPU8[inputAt + name.length] = 0;
    let instance = 0;
    let code: number;
    try {
      view().setUint32(this.#cell, 0, true);
      code = M._gsapi_new_instance(this.#cell, 0);
      if (code < 0) return code;
      instance = view().getUint32(this.#cell, true);
      code = M._gsapi_set_stdio(instance, ...this.#fns);
      if (code >= 0) code = this.#init(instance, args, true);
    } finally {
      FS.chdir(cwd);
      FS.writeFile(input, ps);
    }
    if (code < 0) {
      code = this.#exit(instance, code);
      M._gsapi_delete_instance(instance);
      return code;
    }
    const files: Snapshot['files'] = [];
    FS.streams.forEach((s: { path: string; flags: number; position: number } | null, fd: number) => {
      if (!s || fd < 3) return;
      files.push({ fd, path: s.path, flags: s.flags, position: s.position, contents: (FS.readFile(s.path, { encoding: 'binary' }) as Uint8Array).slice() });
    });
    const heap = M.HEAPU8;
    const chunks: Array<[number, Uint8Array]> = [];
    for (let at = 0; at < heap.length; at += CHUNK) {
      const piece = heap.subarray(at, Math.min(at + CHUNK, heap.length));
      if (!allZero(piece)) chunks.push([at, piece.slice()]);
    }
    this.#snapshot = { args: [...args], instance, input: inputAt, length: heap.length, chunks, files, said: this.#out.slice(), stack: this.#stackNow() };
    this.#live = true;
    return null;
  }

  /** Put the snapshot back: its memory (zero where it was), and the files its interpreter had open. */
  #restore(): void {
    const M = this.#M;
    const FS = M.FS;
    const snap = this.#snapshot!;
    if (this.#stackNow() !== snap.stack) throw new Error('Ghostscript: the stack is not where the snapshot left it');
    const heap = M.HEAPU8;
    let zeroFrom = 0;
    for (const [at, bytes] of snap.chunks) {
      if (at > zeroFrom) heap.fill(0, zeroFrom, at);
      heap.set(bytes, at);
      zeroFrom = at + bytes.length;
    }
    // past the snapshot's size too: memory the module grew by since is as a fresh module's
    heap.fill(0, zeroFrom);
    for (const f of snap.files) {
      if (FS.streams[f.fd]) FS.closeStream(f.fd);
      FS.writeFile(f.path, f.contents);
      const node = FS.lookupPath(f.path).node;
      FS.createStream({ node, path: f.path, flags: f.flags & ~MAKE_FLAGS, seekable: true, position: f.position, stream_ops: node.stream_ops, ungotten: [], error: false }, f.fd);
    }
  }

  /** The snapshot's interpreter, if it is in the module unused, ended (another job comes first). */
  #endLive(): void {
    if (!this.#live || !this.#snapshot) return;
    this.#live = false;
    const M = this.#M;
    M._gsapi_exit(this.#snapshot.instance);
    M._gsapi_delete_instance(this.#snapshot.instance);
    for (const f of this.#snapshot.files) this.#unlinkQuietly(f.path);
    this.#out = [];
  }

  #unlinkQuietly(p: string): void {
    try {
      this.#M.FS.unlink(p);
    } catch {
      // gone already
    }
  }

  /**
   * Take the pages' snapshot now, as a worker does when it starts, so that the first page does not
   * wait for it (an interpreter's start, and reading the memory).
   */
  prepare(): void {
    if (!this.snapshots || this.#snapshot || this.broken) return;
    const FS = this.#M.FS;
    try {
      FS.mkdirTree(JOB);
    } catch {
      // there already
    }
    const input = `${JOB}/in.ps`;
    FS.writeFile(input, new Uint8Array(0));
    this.#out = [];
    try {
      this.#take(this.#pageArgs(), input);
    } catch {
      // the first page takes it, or fails as it would have
      this.#snapshot = null;
      this.#live = false;
    } finally {
      this.#unlinkQuietly(input);
      this.#out = [];
    }
  }

  /** A page's arguments: ps2pdf's, reproducible, the files in the job's directory by full name. */
  #pageArgs(): string[] {
    return ps2pdfArgs(`${JOB}/in.ps`, `${JOB}/out.pdf`, { plain: false });
  }

  /** Bytes the snapshot holds (its memory's pieces that are not all zero, and its files). */
  get snapshotBytes(): number {
    const snap = this.#snapshot;
    if (!snap) return 0;
    return snap.chunks.reduce((n, [, b]) => n + b.length, 0) + snap.files.reduce((n, f) => n + f.contents.length, 0);
  }

  /** The module's memory, in bytes. */
  get memoryBytes(): number {
    return this.#M.HEAPU8.length;
  }

  /** The output devices compiled into the module (Ghostscript's `devicenames`). */
  devices(): string[] {
    const r = this.run(['-q', '-dNODISPLAY', '-dNOPAUSE', '-dBATCH', '-dNOSAFER', '-c', 'devicenames { =only ( ) print } forall flush'], {}, []);
    return r.log.trim().split(/\s+/).filter(Boolean).sort();
  }

  convert(ps: Uint8Array, plain: boolean, reads?: PdfReads): PdfStepResult {
    // Named by absolute path when the current directory is the project's (pdfwrite records `?` for both).
    let r: ReturnType<WasmGhostscript['run']>;
    if (reads && !plain && this.snapshots) {
      const args = this.#pageArgs();
      r = this.#job({ 'in.ps': ps }, ['out.pdf'], reads, () => this.#fromSnapshot(args));
    } else r = reads ? this.run(ps2pdfArgs(`${JOB}/in.ps`, `${JOB}/out.pdf`, { plain }), { 'in.ps': ps }, ['out.pdf'], reads) : this.run(ps2pdfArgs('in.ps', 'out.pdf', { plain }), { 'in.ps': ps }, ['out.pdf']);
    const pdf = r.files['out.pdf'] ?? null;
    const read = [...new Set(this.#projectReads)];
    this.#projectReads = [];
    return { pdf: pdf && pdf.length > 0 ? pdf : null, log: r.log.replace(/\s+$/, ''), code: r.code, ...(read.length > 0 ? { read } : {}) };
  }
}

// ---------------------------------------------------------------- the native stand-in (tests only)

/**
 * A Ghostscript program on the computer (`program`, default `gs` on PATH), with the same arguments
 * and argv[0]: a stand-in for tests and measurements while the WebAssembly module is not at hand.
 * Not for the application.
 */
export class NativeGhostscript implements PdfStep {
  readonly label: string;
  readonly #program: string;

  constructor(program = 'gs') {
    this.#program = program;
    this.label = `native ${program} (stand-in)`;
  }

  convert(ps: Uint8Array, plain: boolean): PdfStepResult {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-gs-'));
    try {
      fs.writeFileSync(path.join(dir, 'in.ps'), ps);
      const r = spawnSync(this.#program, ps2pdfArgs('in.ps', 'out.pdf', { plain }), { cwd: dir, argv0: 'gs', encoding: 'latin1' });
      const out = path.join(dir, 'out.pdf');
      const pdf = fs.existsSync(out) ? new Uint8Array(fs.readFileSync(out)) : null;
      const log = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`.replace(/\s+$/, '');
      return { pdf: pdf && pdf.length > 0 ? pdf : null, log, code: r.status === 0 ? 0 : -(r.status ?? 100) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

function allZero(bytes: Uint8Array): boolean {
  // eight bytes at a time where the piece allows
  if (bytes.byteOffset % 8 === 0 && bytes.length % 8 === 0) {
    const words = new BigUint64Array(bytes.buffer, bytes.byteOffset, bytes.length / 8);
    for (let i = 0; i < words.length; i++) if (words[i] !== 0n) return false;
    return true;
  }
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== 0) return false;
  return true;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
