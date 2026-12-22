/**
 * Engine: one instance of tfpdftex.wasm, tfluatex.wasm, tfxetex.wasm or tfluametatex.wasm, driven through the TeXforge engine
 * interface (docs/04-engine-abi.md), implementing EngineInstance (packages/protocol/src/engine.ts).
 *
 *   const e = await Engine.create({ fs, events });
 *   e.boot(['-fmt=latex', '-interaction=nonstopmode', 'doc.tex']);
 *   while (e.run(2048) === 'yield') { ... e.ctl.event, e.ctl.reason, checkpoints ... }
 *   e.finish();
 *
 * Checkpoints are the caller's: copy `memory`, keep `hostState()` with it, and to restore,
 * `ensureMemory`, copy the bytes back (zeroing any excess), then `setHostState`. The VFS keeps
 * its own half (handles, frontiers, the overlay's marks) and must be rolled back to match.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import type {
  EngineAbort,
  EngineControl,
  EngineDiagnostic,
  EngineEvents,
  EngineExit,
  EngineFs,
  EngineHostState,
  EngineInstance,
  EngineBuild,
  EngineKind,
  EngineStream,
  PageInfo,
  RunStatus,
  YieldReason,
} from '@texforge/protocol';
import {
  Ctl,
  PageInfoLayout,
  ReadLine,
  TF_ABI,
  TF_END,
  TF_MODE_DEFAULT,
  TF_USES_BYTES,
  TF_USES_PREFIXES,
  TF_USES_PREFIX_MAX,
  TfDiag,
  TfInject,
  TfMode,
  TfReason,
  TfSys,
  UsesLayout,
} from './abi.ts';
import type { EmFactory, EmModule, EmStream } from './emscripten.ts';
import { isExitStatus } from './emscripten.ts';
import { wrapLuatexImports } from './luatex-imports.ts';
import { printedStringValue } from './pdf-string.ts';
import { absolutePath, parseSizeRequest, sizeVerdict } from './size-readers.ts';
import type { SizeVerdict } from './size-readers.ts';
import { createTffs, keepTffsNodesUncached } from './tffs.ts';
import type { Tffs, TffsHints } from './tffs.ts';

/** mmap's PROT_WRITE, and the errno of a closed descriptor. */
const PROT_WRITE = 2;
const EBADF = 8;

export interface EngineOptions {
  fs: EngineFs;
  /** Which engine: tfpdftex (default), tfluatex, tfxetex or tfluametatex (ConTeXt LMTX, run whole: `runWhole`). */
  kind?: EngineKind;
  /**
   * Which build of it: `tf<build>.{mjs,wasm}`. Default: the kind's own. `luahbtex` (LuaHBTeX) is a
   * build of kind `luatex`; given alone it sets the kind.
   */
  build?: EngineBuild;
  events?: Partial<EngineEvents>;
  /** tf_ctl.mode, set before boot. Default: sliced, line input, clock, diagnostics. */
  mode?: number;
  /** tf_ctl.now: seconds since 1970, the time the engine is told. Default: today's local noon, as UTC. */
  now?: number | bigint;
  /**
   * LuaTeX only, for comparisons with a reference run: with TfMode.CLOCK off, Emscripten's clocks
   * (time(), gettimeofday(), localtime() ...) read this fixed time, in UTC, as with TfMode.CLOCK,
   * instead of the host's. Default: the host's clock. (A stock run reads the clock for Lua's hash
   * seed and luaotfload's timestamps, so two stock runs differ unless the clock is fixed.)
   */
  hostClock?: number | bigint;
  /** Macro expansions between calls of events.poll. Default 4096. */
  pollInterval?: number;
  /**
   * The process environment, copied into the engine's memory at start-up (TEXMFCNF, …). For
   * LuaTeX it is all of the environment (os.getenv sees nothing else) but for PATH, which is
   * /bin unless given here: lualibs fails without one. pdfTeX also sees Emscripten's defaults
   * (USER, PATH, HOME, LANG, …) where this does not set them.
   */
  env?: Record<string, string>;
  /**
   * Serve LaTeX's file-lookup size requests as stats with reason 'digits' when the engine shows
   * that a known kernel made them (patch 0015, size-readers.ts). Default true; false: every size
   * request is a full stat, as before the patch (the engine still describes each request).
   */
  sizeReaders?: boolean;
  /** Each size request's description (tf_abi.h) and the verdict on it; for tests and tools. */
  onSizeRequest?: (description: string, verdict: SizeVerdict) => void;
  /** Where TFFS is mounted. Default /p, /t, /v, /tmp. */
  mounts?: string[];
  /**
   * The directories from a mount point down to the working directory, in order, the working
   * directory last (tffs.ts "The way down"). Default none.
   */
  way?: string[];
  /** The working directory. Default /p. */
  cwd?: string;
  /** argv[0]. Default /bin/pdftex, /bin/luatex or /bin/xetex. */
  program?: string;
  /** Terminal output, line by line. Default: kept in `terminal` (the last 200 lines). */
  print?: (line: string) => void;
  printErr?: (line: string) => void;
  /** Directory holding tfpdftex.{mjs,wasm}, tfluatex.{mjs,wasm}, tfluahbtex.{mjs,wasm} and tfxetex.{mjs,wasm}. Default $TEXFORGE_ENGINE_DIR, else engines/dist. */
  engineDir?: string;
}

/** The run ended inside the engine: exit() from a fatal error, or the end of a mode-0 run. */
export class EngineExitError extends Error implements EngineExit {
  readonly type = 'exit' as const;
  readonly status: number;
  constructor(status: number) {
    super(`engine exited with status ${status}`);
    this.name = 'EngineExitError';
    this.status = status;
  }
}

/** The run was unwound by poll (or, later, missing). The instance must be restored before reuse. */
export class EngineAbortError extends Error implements EngineAbort {
  readonly type = 'abort' as const;
  readonly why: 'poll' | 'missing';
  constructor(why: 'poll' | 'missing') {
    super(`engine run aborted by ${why}`);
    this.name = 'EngineAbortError';
    this.why = why;
  }
}

/** Thrown from inside the poll import to unwind the wasm stack; never escapes `run`. */
class Unwind {
  readonly why: 'poll' | 'missing';
  constructor(why: 'poll' | 'missing') {
    this.why = why;
  }
}

type State = 'new' | 'ready' | 'ended' | 'finished' | 'dead' | 'aborted' | 'disposed';

/** What `Engine.inject` did (patch 0018, docs/04 §2.5). Anything but 'ok' left the engine as it was. */
export type InjectResult = 'ok' | 'not-paused' | 'unbalanced' | 'not-utf8' | 'name-too-long';
const INJECT_RESULTS: Record<number, InjectResult> = {
  [TfInject.OK]: 'ok',
  [TfInject.NOT_PAUSED]: 'not-paused',
  [TfInject.UNBALANCED]: 'unbalanced',
  [TfInject.NOT_UTF8]: 'not-utf8',
  [TfInject.TOO_LONG]: 'name-too-long',
};
/** The most bytes one `inject` takes: the text is put on the engine's stack (8 MiB) for the call. */
export const INJECT_MAX_BYTES = 1 << 20;

/** A name with one of the prefixes made from characters (patch 0019, docs/04 §2.6). */
export interface NameUse {
  /** `ctl.clock` when it was made: during the step that follows quiescent point `clock`. */
  clock: number;
  /** The name, decoded as UTF-8 (pdfTeX's names are bytes; a byte that is not UTF-8 becomes U+FFFD). */
  name: string;
}
export interface UsesTaken {
  /** Records were lost since the last take: `uses` holds every record up to the first lost one. */
  overflowed: boolean;
  /** How many were lost. */
  lost: number;
  uses: NameUse[];
}

const REASONS: Record<number, YieldReason> = {
  [TfReason.COUNT]: 'count',
  [TfReason.PAGE]: 'page',
  [TfReason.LINE]: 'line',
  [TfReason.END]: 'end',
};

const DIAG_KINDS: Record<number, EngineDiagnostic['kind']> = {
  [TfDiag.ERROR]: 'error',
  [TfDiag.FATAL]: 'fatal',
  [TfDiag.OVERFULL_HBOX]: 'overfull-hbox',
  [TfDiag.UNDERFULL_HBOX]: 'underfull-hbox',
  [TfDiag.OVERFULL_VBOX]: 'overfull-vbox',
  [TfDiag.UNDERFULL_VBOX]: 'underfull-vbox',
};

const DEFAULT_EVENTS: EngineEvents = {
  page() {},
  pdfObject() {},
  destination() {},
  diagnostic() {},
  missing: () => 'give-up',
  system: () => -1,
  clockRead() {},
  poll: () => 'continue',
};

interface Compiled {
  factory: EmFactory;
  module: WebAssembly.Module;
  buildId: string;
  /** The module imports tf_dvi_page: pdfTeX with patch 0020 (docs/04 §7.10). */
  dviPages: boolean;
}
const compiled = new Map<string, Promise<Compiled>>();

export function defaultEngineDir(): string {
  return process.env.TEXFORGE_ENGINE_DIR ?? new URL('../../../engines/dist/', import.meta.url).pathname;
}

/** The kind an engine build is of. */
export function buildKind(build: EngineBuild): EngineKind {
  return build === 'luahbtex' ? 'luatex' : build;
}

async function load(dir: string, kind: EngineBuild): Promise<Compiled> {
  const key = `${dir}\0${kind}`;
  let p = compiled.get(key);
  if (!p) {
    p = (async () => {
      const wasm = fs.readFileSync(`${dir}/tf${kind}.wasm`);
      const buildId = createHash('sha256').update(wasm).digest('hex');
      const module = await WebAssembly.compile(wasm);
      const factory = (await import(pathToFileURL(`${dir}/tf${kind}.mjs`).href)).default as EmFactory;
      const dviPages = WebAssembly.Module.imports(module).some((i) => i.name === 'tf_dvi_page');
      return { factory, module, buildId, dviPages };
    })();
    compiled.set(key, p);
    p.catch(() => compiled.delete(key));
  }
  return p;
}

/** The variables Emscripten puts in every environment unless told otherwise (getEnvStrings). */
const EMSCRIPTEN_DEFAULT_ENV = ['USER', 'LOGNAME', 'PATH', 'PWD', 'HOME', 'LANG', '_'];

/** Local noon of today, written as if it were UTC (docs/04 §6). */
export function localNoonAsUtc(d = new Date()): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0) / 1000;
}

const utf8 = new TextDecoder('utf-8');

/** One character per byte (TextDecoder('latin1') is windows-1252, which is not). */
function latin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}

/** Scaled points, before \mag, to PDF points (big points) after it, as pdfTeX's pdf_print_mag_bp. */
function spToBp(sp: number, mag: number): number {
  return ((sp * (mag > 0 ? mag : 1000)) / 1000 / 65536) * (72 / 72.27);
}

/** The tf_page_info at `ptr` (engines/src/tf_abi.h), as the protocol's PageInfo. */
export function readPageInfo(dv: DataView, heap: Uint8Array, ptr: number): PageInfo {
  const i32 = (off: number) => dv.getInt32(ptr + off, true);
  const mag = i32(PageInfoLayout.mag);
  const box = [0, 1, 2, 3].map((k) => spToBp(i32(PageInfoLayout.box + 4 * k), mag)) as PageInfo['box'];
  const counts = Array.from({ length: 10 }, (_, k) => i32(PageInfoLayout.counts + 4 * k));
  const at = i32(PageInfoLayout.inherited);
  const len = i32(PageInfoLayout.inheritedLen);
  return { box, counts, maxObject: i32(PageInfoLayout.maxObject), inherited: at && len > 0 ? latin1(heap.subarray(at, at + len)) : '' };
}

export class Engine implements EngineInstance {
  readonly kind: EngineKind;
  /** The build loaded (`tf<build>.wasm`): the kind's own, or `luahbtex`. */
  readonly build: EngineBuild;
  readonly buildId: string;
  readonly memory: WebAssembly.Memory;
  readonly ctl: EngineControl;
  /** The last lines of terminal output, when no `print` option was given. */
  readonly terminal: string[];
  /**
   * Whether this build hands over pages shipped as DVI in preview mode (pdfTeX, patch 0020,
   * docs/04 §7.10): `events.dviPage`. Engine.create throws when that event is given and this
   * is false.
   */
  readonly hasDviPages: boolean;

  private readonly M: EmModule;
  private readonly fs: EngineFs;
  private readonly events: EngineEvents;
  private readonly tffs: Tffs;
  private readonly hints: TffsHints;
  private readonly sizeReaders: boolean;
  private readonly onSizeRequest: ((description: string, verdict: SizeVerdict) => void) | null;
  /** Size requests (patch 0015) by verdict since the engine was made: full, digits by rule 1, by rule 2. */
  readonly sizeCounts: [number, number, number] = [0, 0, 0];
  private readonly ctlPtr: number;
  private readonly spBase: number;
  private readonly pollInterval: number;
  private readonly program: string;
  private view: DataView;
  private state: State = 'new';
  /** Inside run(): LuaTeX's wall-clock reads are the document's (luatex-imports.ts). */
  private running = false;

  static async create(opts: EngineOptions): Promise<Engine> {
    const build = opts.build ?? opts.kind ?? 'pdftex';
    const kind = opts.kind ?? buildKind(build);
    if (buildKind(build) !== kind) throw new Error(`Engine.create: tf${build} is not a build of ${kind}`);
    const c = await load(opts.engineDir ?? defaultEngineDir(), build);
    if (opts.events?.dviPage && !c.dviPages) {
      throw new Error(`dviPage: tf${kind} build ${c.buildId.slice(0, 12)} has no DVI page hand-over (patch 0020)`);
    }
    let memory: WebAssembly.Memory | undefined;
    const hostRef: { engine?: Engine } = {};
    const env: Record<string, string | undefined> = { ...opts.env };
    const lua = kind === 'luatex' || kind === 'luametatex';
    if (lua) {
      for (const k of EMSCRIPTEN_DEFAULT_ENV) if (!(k in env)) env[k] = undefined;   // undefined: removed
      env.PATH ??= '/bin';   // lualibs: find(os.getenv("PATH"), ";") at load time
    }
    const keep = (line: string, into: string[]) => {
      into.push(line);
      if (into.length > 200) into.shift();
    };
    const terminal: string[] = [];
    const M = await c.factory({
      noInitialRun: true,
      thisProgram: opts.program ?? `/bin/${kind}`,
      print: opts.print ?? ((s: string) => keep(s, terminal)),
      printErr: opts.printErr ?? ((s: string) => keep(s, terminal)),
      preRun: [(m: EmModule) => Object.assign(m.ENV, env)],
      // ConTeXt asks the terminal after some errors: it is told the input has ended, never left
      // reading the host process's own stdin.
      ...(kind === 'luametatex' ? { stdin: () => null } : {}),
      instantiateWasm(imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance) => void) {
        // LuaMetaTeX (ConTeXt LMTX) has no clock patch: with TfMode.CLOCK its Lua reads tf.now
        // through the same imports, and its socket calls are refused the same way.
        if (lua) {
          const fixed = opts.hostClock === undefined ? undefined : BigInt(opts.hostClock);
          imports = wrapLuatexImports(imports, {
            ctl: () => {
              const c = hostRef.engine?.ctl;
              if (!c) return fixed === undefined ? undefined : { mode: TfMode.CLOCK, now: fixed, clock: 0n };
              const mode = c.mode;
              if (mode & TfMode.CLOCK || fixed === undefined) return { mode, now: c.now, clock: c.clock };
              return { mode: TfMode.CLOCK, now: fixed, clock: 0n };
            },
            memory: () => memory!.buffer,
            wallClockRead: () => {
              const e = hostRef.engine;
              if (e?.running) e.events.clockRead();
            },
            wallClock: () => hostRef.engine?.wallClock() ?? 'date',
          });
        }
        // munmap of a file mapping. Emscripten's asks the mapping's file descriptor, to write back
        // a writable shared mapping; FreeType closes the descriptor once the file is mapped, so
        // the munmap of every font failed (EBADF) and the copy stayed in the heap for the rest of
        // the run. A read-only mapping needs no descriptor: its munmap succeeds, a private copy is
        // freed, and a shared one (tffs.ts mmap) is freed by its last unmapping.
        const env = imports.env as Record<string, unknown> | undefined;
        const munmap = env?._munmap_js;
        if (env && typeof munmap === 'function') {
          const wrapped = (addr: number, len: number, prot: number, ...rest: unknown[]): number => {
            let r = (munmap as (...a: unknown[]) => number)(addr, len, prot, ...rest);
            if (r === -EBADF && !(prot & PROT_WRITE)) r = 0;
            if (r === 0) hostRef.engine?.tffsUnmapped(addr);
            return r;
          };
          imports = { ...imports, env: { ...env, _munmap_js: wrapped } };
        }
        WebAssembly.instantiate(c.module, imports).then(
          (instance) => {
            memory = Object.values(instance.exports).find((v) => v instanceof WebAssembly.Memory) as WebAssembly.Memory;
            receive(instance);
          },
          (err) => {
            throw err;   // surfaces as an unhandled rejection: the module cannot be instantiated
          },
        );
        return {};
      },
      // The imports of tf_glue.c call these; they are bound to the engine once it exists.
      tfHost: {
        readLine: (fd: number, ptr: number, cap: number) => hostRef.engine!.hostReadLine(fd, ptr, cap),
        openHint: (t: number) => void (hostRef.engine!.hints.texInput = t !== 0),
        statHint: (f: number) => hostRef.engine!.hostStatHint(f),
        sizeAsker: (desc: number, len: number) => hostRef.engine!.hostSizeAsker(desc, len),
        poll: () => hostRef.engine!.hostPoll(),
        clockRead: () => hostRef.engine!.events.clockRead(),
        diag: (...a: number[]) => hostRef.engine!.hostDiag(a),
        // The preview back end (TfMode.PREVIEW, patches 0008, 0009, 0011).
        pdfObject: (num: number, kind: number, offset: number) => hostRef.engine!.events.pdfObject(num, kind, offset),
        page: (index: number, pageObj: number, parentObj: number, info: number) =>
          hostRef.engine!.hostPage(index, pageObj, parentObj, info),
        dest: (name: number, len: number, page: number, x: number, y: number) =>
          hostRef.engine!.hostDest(name, len, page, x, y),
        // pdfTeX's pages shipped as DVI in preview mode (patch 0020).
        dviPage: (index: number, pre: number, preLen: number, page: number, pageLen: number) =>
          hostRef.engine!.hostDviPage(index, pre, preLen, page, pageLen),
        // LuaTeX's process requests (engines/src/tf_glue_luatex.c, patch 0013).
        system: (cmd: number, len: number, how: number) => hostRef.engine!.hostSystem(cmd, len, how),
      },
    });
    if (!memory) throw new Error(`tf${kind}: no memory export`);
    const e = new Engine(M, memory, c.buildId, kind, build, opts, terminal, c.dviPages);
    hostRef.engine = e;
    return e;
  }

  private constructor(
    M: EmModule,
    memory: WebAssembly.Memory,
    buildId: string,
    kind: EngineKind,
    build: EngineBuild,
    opts: EngineOptions,
    terminal: string[],
    dviPages: boolean,
  ) {
    this.M = M;
    this.hasDviPages = dviPages;
    this.memory = memory;
    this.buildId = buildId;
    this.kind = kind;
    this.build = build;
    this.fs = opts.fs;
    this.events = { ...DEFAULT_EVENTS, ...opts.events };
    this.pollInterval = opts.pollInterval ?? 4096;
    this.program = opts.program ?? `/bin/${kind}`;
    this.terminal = terminal;
    this.hints = { texInput: false, fullStat: false, sizeStat: false, digitsPath: null };
    this.sizeReaders = opts.sizeReaders !== false;
    this.onSizeRequest = opts.onSizeRequest ?? null;

    const FS = M.FS;
    // The heap, for mmap (tfxetex: ICU maps its data file).
    this.tffs = createTffs(FS, this.fs, this.hints, opts.way ?? [], {
      malloc: (n) => M._malloc(n),
      free: (p) => M._free(p),
      bytes: () => new Uint8Array(this.memory.buffer),
    });
    keepTffsNodesUncached(FS, (node) => node.tfPath !== undefined);
    // MEMFS holds the mount points, /dev, and argv[0] (kpathsea looks for its own directory).
    const dir = this.program.slice(0, this.program.lastIndexOf('/'));
    if (dir) FS.mkdirTree(dir);
    FS.writeFile(this.program, '');
    for (const m of opts.mounts ?? ['/p', '/t', '/v', '/tmp']) {
      if (!FS.analyzePath(m).exists) FS.mkdirTree(m);
      FS.mount(this.tffs.type, {}, m);
    }
    FS.chdir(opts.cwd ?? '/p');

    this.spBase = M.stackSave();
    this.ctlPtr = M._tf_ctl();
    this.view = new DataView(memory.buffer);
    if (this.i32(Ctl.abi) !== TF_ABI) throw new Error(`tf${kind}: ABI ${this.i32(Ctl.abi)}, expected ${TF_ABI}`);
    this.ctl = this.makeCtl();
    this.ctl.mode = opts.mode ?? TF_MODE_DEFAULT;
    this.ctl.now = BigInt(opts.now ?? localNoonAsUtc());
    this.ctl.poll = this.pollInterval;
  }

  // ------------------------------------------------------------ the control block

  private dv(): DataView {
    if (this.view.buffer !== this.memory.buffer) this.view = new DataView(this.memory.buffer);
    return this.view;
  }
  private i32(off: number): number {
    return this.dv().getInt32(this.ctlPtr + off, true);
  }
  private setI32(off: number, v: number): void {
    this.dv().setInt32(this.ctlPtr + off, v, true);
  }

  private makeCtl(): EngineControl {
    const e = this;
    return {
      get mode() { return e.i32(Ctl.mode); },
      set mode(v) { e.setI32(Ctl.mode, v); },
      get countdown() { return e.i32(Ctl.countdown); },
      set countdown(v) { e.setI32(Ctl.countdown, v); },
      get poll() { return e.i32(Ctl.poll); },
      set poll(v) { e.setI32(Ctl.poll, v); },
      get watch() { return e.i32(Ctl.watch); },
      set watch(v) { e.setI32(Ctl.watch, v); },
      get event() { return e.i32(Ctl.event); },
      set event(v) { e.setI32(Ctl.event, v); },
      get reason() { return REASONS[e.i32(Ctl.reason)] ?? 'count'; },
      get pages() { return e.i32(Ctl.pages); },
      get history() { return e.i32(Ctl.history); },
      get lineHandle() { return e.handleOfFd(e.i32(Ctl.lineFd)); },
      get lineNumber() { return e.i32(Ctl.lineNo); },
      get depth() { return e.i32(Ctl.depth); },
      get clock() { return e.dv().getBigInt64(e.ctlPtr + Ctl.clock, true); },
      get now() { return e.dv().getBigInt64(e.ctlPtr + Ctl.now, true); },
      set now(v) { e.dv().setBigInt64(e.ctlPtr + Ctl.now, v, true); },
    };
  }

  /** The VFS handle behind a descriptor of the engine, or -1. */
  handleOfFd(fd: number): number {
    const s = fd >= 0 ? this.M.FS.streams[fd] : undefined;
    return s?.tfHandle ?? -1;
  }

  // ------------------------------------------------------------ the imports

  private hostReadLine(fd: number, ptr: number, cap: number): number {
    const s = this.M.FS.streams[fd];
    if (!s || s.tfHandle === undefined || s.tfHandle < 0 || !s.tfFlags?.texInput) return ReadLine.NOT_A_LINE_STREAM;
    const n = this.fs.readLine(s.tfHandle, new Uint8Array(this.memory.buffer, ptr, cap));
    return n < ReadLine.TOO_LONG ? ReadLine.EOF : n;   // an I/O error ends the file
  }

  private hostPoll(): number {
    const r = this.events.poll();
    if (r === 'abort') throw new Unwind('poll');
    return this.pollInterval;
  }

  private hostDiag(a: number[]): void {
    const [kind, msg, len, fd, line, lineTo, help, hlen] = a as [number, number, number, number, number, number, number, number];
    const text = (p: number, n: number) => (n > 0 ? utf8.decode(new Uint8Array(this.memory.buffer, p, n)) : '');
    const d: EngineDiagnostic = {
      kind: DIAG_KINDS[kind] ?? 'error',
      message: text(msg, len),
      help: text(help, hlen),
      handle: this.handleOfFd(fd),
      line,
    };
    if (lineTo !== line) d.lineTo = lineTo;
    this.events.diagnostic(d);
  }

  private hostPage(index: number, pageObj: number, parentObj: number, ptr: number): void {
    this.events.page(index, pageObj, parentObj, readPageInfo(this.dv(), new Uint8Array(this.memory.buffer), ptr));
  }

  /**
   * A request to start a process (LuaTeX: os.execute, os.spawn; io.popen and os.exec are refused
   * here, since there is no pipe to give back and no process to replace). The host's policy is
   * events.system's (docs/10 §6); by default it refuses.
   */
  private hostSystem(cmd: number, len: number, how: number): number {
    if (how !== TfSys.SYSTEM && how !== TfSys.SPAWN) return -1;
    return this.events.system(utf8.decode(new Uint8Array(this.memory.buffer, cmd, len)));
  }

  /** 0: existence only; 1: size and time (patch 0016); 2: the size only (patch 0061). */
  private hostStatHint(f: number): void {
    this.hints.fullStat = f !== 0;
    this.hints.sizeStat = f === 2;
    if (f === 0) this.hints.digitsPath = null;
  }

  /**
   * Patch 0015: who asked for the size the next stat serves. If only its digits can matter, that
   * stat (of the file found) has reason 'digits'. The answer goes back to the engine, which keeps
   * it for the next request's description (rule 2 needs it, and a checkpoint keeps it there).
   */
  private hostSizeAsker(desc: number, len: number): SizeVerdict {
    const text = utf8.decode(new Uint8Array(this.memory.buffer, desc, len));
    const r = this.sizeReaders ? parseSizeRequest(text) : null;
    const v = r ? sizeVerdict(r, this.kind) : 0;
    this.sizeCounts[v]++;
    this.onSizeRequest?.(text, v);
    this.hints.digitsPath = r && v !== 0 ? absolutePath(r.found, this.M.FS.cwd()) : null;
    return v;
  }

  private hostDest(name: number, len: number, page: number, x: number, y: number): void {
    // Names are bytes (PDF strings); latin1 keeps them one character per byte, as in the PDF.
    // pdfTeX and LuaTeX give the string as they print it into the PDF, in PDF's string syntax
    // (hyperref escapes names: `cite.key\(1\)`); the name is its value, which is what a link's
    // printed /D reads as. xdvipdfmx gives the value itself (it parsed the special's string).
    const bytes = new Uint8Array(this.memory.buffer, name, len);
    this.events.destination(latin1(this.kind === 'xetex' ? bytes : printedStringValue(bytes)), page, x, y);
  }

  private hostDviPage(index: number, pre: number, preLen: number, page: number, pageLen: number): void {
    const f = this.events.dviPage;
    if (!f) return;
    const heap = new Uint8Array(this.memory.buffer);
    f(index, heap.slice(page, page + pageLen), preLen > 0 ? heap.slice(pre, pre + preLen) : null);
  }

  // ------------------------------------------------------------ running

  /** Call into the engine with the stack pointer at its base, and turn its exits into errors. */
  private enter<T>(f: () => T): T {
    this.M.stackRestore(this.spBase);
    try {
      return f();
    } catch (e) {
      if (isExitStatus(e)) {
        this.state = 'dead';
        throw new EngineExitError(e.status);
      }
      if (e instanceof Unwind) {
        this.state = 'aborted';
        throw new EngineAbortError(e.why);
      }
      this.state = 'dead';
      throw e;
    } finally {
      this.hints.texInput = false;
      this.hints.fullStat = false;
      this.hints.sizeStat = false;
      this.hints.digitsPath = null;
    }
  }

  private argv(args: string[]): number {
    const all = [this.program, ...args];
    const enc = new TextEncoder();
    const strs = all.map((s) => enc.encode(s + '\0'));
    const block = this.M._malloc(4 * (all.length + 1) + strs.reduce((n, s) => n + s.length, 0));
    let p = block + 4 * (all.length + 1);
    const heap = new Uint8Array(this.memory.buffer);
    const dv = this.dv();
    strs.forEach((s, i) => {
      heap.set(s, p);
      dv.setUint32(block + 4 * i, p, true);
      p += s.length;
    });
    dv.setUint32(block + 4 * all.length, 0, true);
    return block;   // never freed: TeX keeps argv, and it is a few bytes in every checkpoint
  }

  private expect(...states: State[]): void {
    if (!states.includes(this.state)) throw new Error(`engine is ${this.state}, expected ${states.join(' or ')}`);
  }

  boot(args: string[]): void {
    this.expect('new');
    if (!(this.ctl.mode & TfMode.SLICED)) throw new Error('boot needs TfMode.SLICED; use runWhole for a stock run');
    const argv = this.argv(args);
    this.enter(() => this.M._main(args.length + 1, argv));
    this.state = 'ready';
  }

  /** Run `main` as the stock program does (any mode without SLICED); returns the exit status. */
  runWhole(args: string[]): number {
    this.expect('new');
    if (this.ctl.mode & TfMode.SLICED) throw new Error('runWhole is for a mode without TfMode.SLICED');
    const argv = this.argv(args);
    try {
      const r = this.enter(() => this.M._main(args.length + 1, argv));
      this.state = 'finished';
      return r;
    } catch (e) {
      if (e instanceof EngineExitError) {
        this.state = 'finished';
        return e.status;
      }
      throw e;
    }
  }

  /**
   * LuaTeX, a wall-clock read with TfMode.CLOCK (luatex-imports.ts): in preview mode, engine time
   * at boot (Lua's string-hash seed) and for a Lua caller patch 0060 knows cannot let the time reach
   * the output; otherwise the date. Not without preview mode: an ordinary run seeds Lua's string
   * hash as the stock program does (luatex-parity.test.ts compares the luaotfload caches it writes
   * cold, whose tables are serialised in hash order).
   */
  wallClock(): 'date' | 'engine' {
    if (!(this.ctl.mode & TfMode.PREVIEW)) return 'date';
    if (this.state === 'new') return 'engine';
    return this.running && this.M._tf_clock_known?.() ? 'engine' : 'date';
  }

  run(countdown: number): RunStatus {
    this.expect('ready');
    this.ctl.countdown = countdown;
    this.running = true;
    let r: number;
    try {
      r = this.enter(() => this.M._tf_run());
    } finally {
      this.running = false;
    }
    if (r === TF_END) {
      this.state = 'ended';
      return 'end';
    }
    return 'yield';
  }

  finish(): number {
    this.expect('ended');
    const h = this.enter(() => this.M._tf_finish());
    this.state = 'finished';
    return h;
  }

  /**
   * XeTeX only (engines/src/tf_xdv.h, docs/04 §7.9): after a run without TfMode.PREVIEW that
   * wrote the XDV file `xdv` (XeTeX with `-no-pdf`), make the PDF `pdf` from it in this instance,
   * as `xdvipdfmx -q -E -o pdf xdv` does. Returns 0, or 1 if xdvipdfmx stopped with a fatal error
   * (its message is on stderr; it removes the PDF). Once per memory image: a second call on the
   * same image returns 1 and writes nothing. Relative paths are from the engine's current directory.
   */
  convertXdv(xdv: string, pdf: string): number {
    const f = this.M._tf_xdv_convert;
    if (typeof f !== 'function') throw new Error(`convertXdv: tf${this.kind} has no xdvipdfmx`);
    this.expect('finished');
    if (this.ctl.mode & TfMode.PREVIEW) throw new Error('convertXdv: the run was in preview mode');
    const enc = new TextEncoder();
    const a = enc.encode(xdv + '\0');
    const b = enc.encode(pdf + '\0');
    try {
      // The names go on the stack below the frame of the call, as inject's text does.
      return this.enter(() => {
        const at = (this.M.stackSave() - a.length - b.length - 16) & ~15;
        this.M.stackRestore(at);
        const heap = new Uint8Array(this.memory.buffer);
        heap.set(a, at);
        heap.set(b, at + a.length);
        return f(at, at + a.length);
      });
    } finally {
      this.M.stackRestore(this.spBase);
    }
  }

  // ------------------------------------------------------------ host state

  hostState(): EngineHostState {
    const streams: EngineStream[] = [];
    this.M.FS.streams.forEach((s, fd) => {
      if (!s || fd < 3 || s.tfHandle === undefined || s.tfHandle < 0 || !s.tfFlags) return;
      streams.push({ fd, handle: s.tfHandle, flags: { ...s.tfFlags }, position: s.position });
    });
    // The terminal's unfinished lines live in Emscripten's TTY objects, not in linear memory.
    const terminal = [1, 2].map((fd) => [...(this.M.FS.streams[fd]?.tty?.output ?? [])]);
    const mappings = this.tffs.mappings();
    return { streams, cwd: this.M.FS.cwd(), memoryBytes: this.memory.buffer.byteLength, terminal, ...(mappings.length ? { mappings } : {}) };
  }

  /** Emscripten's munmap of `ptr` succeeded (wrapped in create). */
  tffsUnmapped(ptr: number): void {
    this.tffs.unmapped(ptr);
  }

  /**
   * After the caller has copied a checkpoint's memory into this instance: make the stream table
   * what it was. No VFS call is made: the VFS rolls back its own handles (docs/05 §3).
   */
  setHostState(state: EngineHostState): void {
    if (this.state === 'disposed') throw new Error('engine is disposed');
    this.ensureMemory(state.memoryBytes);
    const FS = this.M.FS;
    FS.streams.forEach((s, fd) => {
      if (s && fd >= 3) FS.closeStream(fd);
    });
    for (const s of state.streams) {
      const st: Partial<EmStream> = {
        node: this.tffs.detachedNode(),
        path: '(restored)',
        flags: this.tffs.rawFlags(s.flags),
        seekable: true,
        position: s.position,
        stream_ops: this.tffs.stream_ops,
        ungotten: [],
        error: false,
        tfHandle: s.handle,
        tfFlags: { ...s.flags },
      };
      FS.createStream(st, s.fd);
    }
    this.tffs.resetShared(state.streams.map((s) => s.handle));
    this.tffs.setMappings(state.mappings ?? []);
    FS.currentPath = state.cwd;
    if (state.terminal) {
      for (const [i, fd] of [1, 2].entries()) {
        const tty = FS.streams[fd]?.tty;
        if (tty) tty.output = [...(state.terminal[i] ?? [])];
      }
    }
    this.state = 'ready';
  }

  /** EngineInstance.moveStreams: the streams on `handle` at or past `from` move by `delta`. */
  moveStreams(handle: number, from: number, delta: number): void {
    this.M.FS.streams.forEach((s, fd) => {
      if (s && fd >= 3 && s.tfHandle === handle && s.position >= from) s.position += delta;
    });
  }

  /**
   * Tell the engine a new time and rewrite what it derived from the old one (\time, \day,
   * \month, \year, the PDF dates): for a checkpoint taken before the document read the clock,
   * restored on another day (docs/04 §6). Call after setHostState, before the next run.
   */
  setNow(seconds: bigint | number): boolean {
    if (this.state === 'disposed') throw new Error('engine is disposed');
    this.M.stackRestore(this.spBase);
    // A build without patch 0060 returns nothing: it rewrites \time..\year and cannot fail.
    const r = this.M._tf_set_now(Number(seconds)) as number | undefined;
    return !r;
  }

  /**
   * LuaTeX only, between runs (the instance yielded or just booted): Lua's collector
   * (engines/src/tf_lua_gc.c, docs/04 §10). 'state' is the collector's phase (lstate.h: 0
   * propagate, 1 atomic, 2-5 sweeping, 6 calling finalizers, 7 paused); 'collect' runs a full
   * collection and returns the phase after it; 'count' is the KiB the Lua heap holds.
   */
  luaGc(op: 'state' | 'collect' | 'count'): number {
    if (this.kind !== 'luatex' || !this.M._tf_lua_gc) throw new Error(`luaGc: tf${this.kind} has no Lua`);
    if (this.state !== 'ready') throw new Error(`luaGc: the engine is ${this.state}`);
    this.M.stackRestore(this.spBase);
    return this.M._tf_lua_gc(op === 'state' ? 0 : op === 'collect' ? 1 : 2);
  }

  // ------------------------------------------------------------ labels and citations (0018, 0019)

  /** Whether this build has patches 0018 (`inject`) and 0019 (`setUsePrefixes`, `takeUses`). */
  get hasAuxHooks(): boolean {
    return typeof this.M._tf_inject === 'function' && typeof this.M._tf_uses === 'function';
  }

  /**
   * Patch 0018 (docs/04 §2.5): while the engine is paused at a quiescent point (it yielded and
   * has not been run since), tokenise `text` under the fixed regime of the ABI document (not the
   * catcodes in force) and put the tokens at the front of its input: the next `run` executes them
   * first. 'not-paused' before the first yield, after the end, or when the engine is not ready;
   * 'unbalanced' for braces that do not balance; LuaTeX: 'not-utf8'. Throws if the build has no
   * such hook. A checkpoint may be taken after it, before the next `run`.
   */
  inject(text: Uint8Array | string): InjectResult {
    const f = this.M._tf_inject;
    if (typeof f !== 'function') throw new Error(`inject: tf${this.kind} build ${this.buildId.slice(0, 12)} has no inject hook (patch 0018)`);
    if (this.state !== 'ready') return 'not-paused';
    const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    if (bytes.length > INJECT_MAX_BYTES) throw new RangeError(`inject: ${bytes.length} bytes, at most ${INJECT_MAX_BYTES}`);
    let r: number;
    try {
      // The text goes on the stack below the frame of the call, not on the heap, so that the
      // allocator's state (and with it every later address) is what it would have been.
      r = this.enter(() => {
        const at = (this.M.stackSave() - bytes.length - 16) & ~15;
        this.M.stackRestore(at);
        new Uint8Array(this.memory.buffer).set(bytes, at);
        return f(at, bytes.length);
      });
    } finally {
      this.M.stackRestore(this.spBase);
    }
    return INJECT_RESULTS[r] ?? 'not-paused';
  }

  private usesAt = 0;
  private usesBuf = 0;
  private usesBlock(what: string): number {
    if (this.state === 'disposed') throw new Error(`${what}: engine is disposed`);
    if (!this.usesAt) {
      const f = this.M._tf_uses;
      if (typeof f !== 'function') throw new Error(`${what}: tf${this.kind} build ${this.buildId.slice(0, 12)} has no uses record (patch 0019)`);
      this.usesAt = f();
      this.usesBuf = this.dv().getInt32(this.usesAt + UsesLayout.buf, true);
    }
    return this.usesAt;
  }

  /**
   * Patch 0019 (docs/04 §2.6): record every name that starts with one of `prefixes` (at most 4,
   * each 1 to 32 bytes of UTF-8) and that \csname, \ifcsname (LuaTeX also \begincsname and Lua's
   * by-name lookups) make from characters. No prefixes: nothing is recorded. Records already
   * made and not taken stay. The prefixes are in the engine's memory: a restore brings back the
   * checkpoint's. `capacity` (bytes, for tests) lowers the buffer's size from TF_USES_BYTES.
   */
  setUsePrefixes(prefixes: readonly string[], capacity: number = TF_USES_BYTES): void {
    const at = this.usesBlock('setUsePrefixes');
    if (prefixes.length > TF_USES_PREFIXES) throw new RangeError(`setUsePrefixes: at most ${TF_USES_PREFIXES} prefixes`);
    const enc = new TextEncoder();
    const bytes = prefixes.map((p) => enc.encode(p));
    for (const b of bytes) {
      if (b.length < 1 || b.length > TF_USES_PREFIX_MAX) throw new RangeError(`setUsePrefixes: a prefix is 1 to ${TF_USES_PREFIX_MAX} bytes`);
    }
    const dv = this.dv();
    const heap = new Uint8Array(this.memory.buffer);
    dv.setInt32(at + UsesLayout.count, 0, true);
    for (let k = 0; k < TF_USES_PREFIXES; k++) {
      const b = bytes[k] ?? new Uint8Array(0);
      dv.setInt32(at + UsesLayout.len + 4 * k, b.length, true);
      const p = at + UsesLayout.prefix + TF_USES_PREFIX_MAX * k;
      heap.fill(0, p, p + TF_USES_PREFIX_MAX);
      heap.set(b, p);
    }
    const fill = dv.getInt32(at + UsesLayout.fill, true);
    dv.setInt32(at + UsesLayout.cap, Math.max(fill, Math.min(TF_USES_BYTES, Math.floor(capacity))), true);
    dv.setInt32(at + UsesLayout.count, bytes.length, true);
  }

  /** Patch 0019: the records made since the last take, oldest first; the buffer is emptied and the overflow count cleared. */
  takeUses(): UsesTaken {
    const at = this.usesBlock('takeUses');
    const dv = this.dv();
    const fill = dv.getInt32(at + UsesLayout.fill, true);
    const lost = dv.getInt32(at + UsesLayout.overflow, true);
    const uses: NameUse[] = [];
    const heap = new Uint8Array(this.memory.buffer);
    for (let p = this.usesBuf, end = this.usesBuf + fill; p < end; ) {
      const clock = dv.getUint32(p, true) + dv.getInt32(p + 4, true) * 2 ** 32;
      const len = dv.getInt32(p + 8, true);
      uses.push({ clock, name: utf8.decode(heap.subarray(p + 12, p + 12 + len)) });
      p += 12 + ((len + 3) & ~3);
    }
    dv.setInt32(at + UsesLayout.fill, 0, true);
    dv.setInt32(at + UsesLayout.overflow, 0, true);
    return { overflowed: lost !== 0, lost, uses };
  }

  ensureMemory(bytes: number): void {
    if (this.memory.buffer.byteLength >= bytes) return;
    if (!this.M._tf_ensure_memory(bytes) || this.memory.buffer.byteLength < bytes) {
      throw new Error(`tf${this.kind}: cannot grow memory to ${bytes} bytes`);
    }
  }

  dispose(): void {
    this.state = 'disposed';
  }
}
