/**
 * Contracts inside the core: between the engine host (packages/engine-wasm), the VFS and journal
 * (packages/core/src/vfs, journal) and the checkpoint store (packages/core/src/checkpoint).
 * Specification: docs/04-engine-abi.md, docs/05-vfs-and-journal.md, docs/06-checkpoints.md.
 *
 * This is the starting contract, written before either side existed. Additive changes are welcome;
 * a breaking change must be made here first and noted in the changer's handover file.
 */

// ---------------------------------------------------------------- errors

/** Emscripten (WASI) errno numbers used at the file-system boundary. Returned negated. */
export const Errno = {
  EACCES: 2,
  EBADF: 8,
  EEXIST: 20,
  EINVAL: 28,
  EIO: 29,
  EISDIR: 31,
  ENODEV: 43,
  ENOENT: 44,
  ENOMEM: 48,
  ENOTDIR: 54,
  ENOTEMPTY: 55,
  EPERM: 63,
  EROFS: 69,
} as const;

// ---------------------------------------------------------------- the file system the engine sees

export type Handle = number;

export interface FileStat {
  kind: 'file' | 'dir';
  size: number;
  /** Seconds since 1970. */
  mtime: number;
}

/**
 * Why the engine is asking. 'probe': only existence and kind can be observed by the caller
 * (kpathsea's readability checks, opening a file). 'full': size and time are observable
 * (\pdffilemoddate, lfs.attributes). 'size': the size only (\pdffilesize, XeTeX's \filesize,
 * lfs.attributes(file, "size"); patch 0061), so the answer's time, which for a project file is the
 * session's date, is not observed (docs/05 §5). 'digits': a size asked by a known reader that
 * uses it only to see that the file exists and to compare it with itself (LaTeX's file lookup,
 * docs/05 §5, level 1): what the run depends on is existence, kind and the number of decimal
 * digits of the size, which is how many tokens the engine makes of it. The journal records less
 * for a probe or for digits than for a full stat (docs/05 §4–5).
 */
export type StatReason = 'probe' | 'digits' | 'size' | 'full';

export interface OpenFlags {
  read: boolean;
  write: boolean;
  create: boolean;
  truncate: boolean;
  append: boolean;
  /** Opened as TeX source, to be read line by line through `readLine` (docs/04 §4.1). */
  texInput?: boolean;
}

/**
 * What the engine's file-system back end (TFFS) asks of the core. Synchronous: it is called from
 * inside WebAssembly. Paths are absolute in the engine's namespace (/p, /t/<n>, /v, /tmp; docs/04 §4.2).
 * Functions that can fail return a negative errno.
 */
export interface EngineFs {
  stat(path: string, reason: StatReason): FileStat | null;
  /** Names in a directory, or null if it is not one. */
  readdir(path: string): string[] | null;
  /** A handle >= 0, or a negative errno. */
  open(path: string, flags: OpenFlags): number;
  close(handle: Handle): void;
  /** Bytes read into `into` from `position`; 0 at end of file. */
  read(handle: Handle, into: Uint8Array, position: number): number;
  /**
   * The next line of a `texInput` handle, without its terminator (LF, CRLF or CR).
   * Returns the byte count, -1 at end of file, or -2 if the line does not fit in `into`
   * (nothing is consumed in that case). No bytes beyond the terminator are consumed.
   */
  readLine(handle: Handle, into: Uint8Array): number;
  /** Bytes written at `position`. */
  write(handle: Handle, from: Uint8Array, position: number): number;
  size(handle: Handle): number;
  truncate(handle: Handle, size: number): number;
  unlink(path: string): number;
  rename(from: string, to: string): number;
  mkdir(path: string): number;
}

// ---------------------------------------------------------------- what the engine tells the host

export interface PageInfo {
  /** Media box in PDF points. */
  box: [number, number, number, number];
  /** \count0 … \count9 at shipout. */
  counts: number[];
  /** Highest PDF object number allocated so far. */
  maxObject: number;
  /** Attributes for the page-tree root, as PDF dictionary source, or ''. */
  inherited: string;
}

export interface EngineDiagnostic {
  kind: 'error' | 'overfull-hbox' | 'underfull-hbox' | 'overfull-vbox' | 'underfull-vbox' | 'fatal';
  message: string;
  help: string;
  /** The handle of the innermost real input file, or -1. */
  handle: Handle;
  line: number;
  lineTo?: number;
}

/** The engine's imports, served by the host. Every method is called synchronously from wasm. */
export interface EngineEvents {
  /** A page was shipped (docs/04 §7.3). Preview mode only supplies pageObject and parentObject. */
  page(index: number, pageObject: number, parentObject: number, info: PageInfo): void;
  /** Bytes from `offset` in the PDF stream belong to object `num` until the next call (docs/04 §7.2). */
  pdfObject(num: number, kind: number, offset: number): void;
  /** A named destination was placed (docs/04 §7.6). */
  destination(name: string, pageIndex: number, x: number, y: number): void;
  diagnostic(d: EngineDiagnostic): void;
  /** An input file was not found. 'retry' aborts the run so the host can supply it (docs/04 §8). */
  missing(name: string, format: number): 'give-up' | 'retry';
  /** A shell-escape request. Returns the exit status, or -1 if refused. */
  system(command: string): number;
  /** The document observed the date or time (docs/04 §6). */
  clockRead(): void;
  /** Called every few thousand macro expansions. 'abort' unwinds the run (docs/04 §3). */
  poll(): 'continue' | 'abort';
  /**
   * pdfTeX in preview mode, a page shipped as DVI (docs/04 §7.10): page `index` (0-based) as
   * written to the DVI file, bop to eop with its font definitions, and with page 0 the DVI
   * preamble (null for every other page). The preamble and the pages, in order, are the DVI
   * file up to its postamble. The arrays are the host's own copies.
   */
  dviPage?(index: number, page: Uint8Array, preamble: Uint8Array | null): void;
}

// ---------------------------------------------------------------- the engine as the core drives it

/**
 * The engine kinds. `luametatex` is ConTeXt LMTX's (docs/20-context.md): it runs whole, never under
 * the conductor, and the TeX trees are opened for it as for LuaTeX (core host/context-var.ts).
 */
export type EngineKind = 'pdftex' | 'luatex' | 'xetex' | 'luametatex';
/**
 * An engine build: `tf<build>.{mjs,wasm}`. Each kind has its own; LuaTeX has two, `luatex` and
 * `luahbtex` (LuaHBTeX: LuaTeX with HarfBuzz, TeX Live's engine for `lualatex`), which are the same
 * kind to everything but the module loaded.
 */
export type EngineBuild = EngineKind | 'luahbtex';
export type RunStatus = 'yield' | 'end';
export type YieldReason = 'count' | 'page' | 'line' | 'end';

/** Typed access to the control block in the engine's memory (docs/04 §2.1). */
export interface EngineControl {
  mode: number;
  countdown: number;
  poll: number;
  watch: number;
  event: number;
  readonly reason: YieldReason;
  readonly pages: number;
  readonly history: number;
  readonly lineHandle: Handle;
  readonly lineNumber: number;
  readonly depth: number;
  /** Quiescent points passed since boot. */
  readonly clock: bigint;
  /** Seconds since 1970, as the engine is told. */
  now: bigint;
}

/** One open stream of the engine, as much as must be saved with a checkpoint (docs/04 §6). */
export interface EngineStream {
  fd: number;
  handle: Handle;
  flags: OpenFlags;
  position: number;
}

/** The engine's state outside linear memory. Small; saved with every checkpoint. */
export interface EngineHostState {
  streams: EngineStream[];
  cwd: string;
  /** Byte length of linear memory. */
  memoryBytes: number;
  /**
   * The bytes of the terminal lines begun and not yet ended, stdout then stderr: Emscripten keeps
   * them outside linear memory until a newline, so without them a restore would leave there what
   * the abandoned timeline printed. Absent: none kept (an engine with no such buffer).
   */
  terminal?: number[][];
  /**
   * The read-only copies of tree files the engine has mapped, shared by every mapping of the same
   * file while it lasts, with their counts (engine-wasm tffs.ts): they live in linear memory, so a
   * restore puts back the list that goes with it. Absent: none.
   */
  mappings?: Array<{ path: string; ptr: number; length: number; refs: number }>;
}

/** The run ended inside the engine: a fatal TeX error, or exit() from anywhere. */
export interface EngineExit {
  type: 'exit';
  status: number;
}
/** The run was unwound by `poll` or `missing`. The instance must be restored before reuse. */
export interface EngineAbort {
  type: 'abort';
  why: 'poll' | 'missing';
}

export interface EngineInstance {
  readonly kind: EngineKind;
  /** Hash of the wasm module; checkpoints are only valid for the build that made them. */
  readonly buildId: string;
  readonly memory: WebAssembly.Memory;
  readonly ctl: EngineControl;
  /** Run `main` up to, but not into, the main loop. Throws EngineExit on a fatal error. */
  boot(args: string[]): void;
  /** One slice. Throws EngineExit or EngineAbort. */
  run(countdown: number): RunStatus;
  /** After 'end': final clean-up and closing of files. Returns TeX's `history`. */
  finish(): number;
  hostState(): EngineHostState;
  /** Re-establish streams and size after the caller has restored linear memory. */
  setHostState(state: EngineHostState): void;
  /** Make sure linear memory is at least this large. */
  ensureMemory(bytes: number): void;
  /**
   * Set `ctl.now` (seconds since 1970) and rewrite what the engine derived from the old time:
   * \time, \day, \month, \year and the PDF dates. For a checkpoint taken before the document
   * read the clock, restored on another day (docs/04 §6). Call after setHostState. Patch 0060
   * also writes the new date into expl3's date constants (docs/05 §5); false if the checkpoint
   * cannot take it (a constant no longer as defined, a read held at the checkpoint): restore an
   * earlier one.
   */
  setNow(seconds: bigint): boolean;
  /**
   * After setHostState: move the position of each open stream on VFS handle `handle` that is at or
   * past `from` by `delta` bytes (the host inserted or removed bytes there: the log's date).
   */
  moveStreams?(handle: number, from: number, delta: number): void;
  dispose(): void;
  /**
   * Labels and citations (patches 0018 and 0019, docs/04 §2.5 and §2.6), absent from builds
   * without them: `hasAuxHooks` is true when `inject`, `setUsePrefixes` and `takeUses` work.
   */
  readonly hasAuxHooks?: boolean;
  /** Put TeX source, tokenised under a fixed regime, at the front of the input of a paused engine. */
  inject?(text: Uint8Array | string): 'ok' | 'not-paused' | 'unbalanced' | 'not-utf8' | 'name-too-long';
  /** Record the names with these prefixes that `\csname` and `\ifcsname` make (at most 4). */
  setUsePrefixes?(prefixes: readonly string[], capacity?: number): void;
  /** The records made since the last take, oldest first; `overflowed` when some were lost. */
  takeUses?(): { overflowed: boolean; lost: number; uses: Array<{ clock: number; name: string }> };
  /**
   * pdfTeX with patch 0020 (docs/04 §7.10): in preview mode, pages shipped as DVI reach
   * `EngineEvents.dviPage`. Creating an engine with that event and a build without it throws.
   */
  readonly hasDviPages?: boolean;
  /**
   * XeTeX only (docs/04 §7.9): after `finish` of a run without preview mode, make the PDF from the
   * XDV file the run wrote, as `xdvipdfmx -q -E -o pdf xdv`. 0, or 1 on xdvipdfmx's fatal error.
   */
  convertXdv?(xdv: string, pdf: string): number;
}

// ---------------------------------------------------------------- the checkpoint store

export type CheckpointId = number;

/** Pages (4 KiB) that may have changed, when the caller knows; otherwise the store compares. */
export interface DirtyHint {
  /** One byte per 4 KiB page; nonzero = may differ from `base` / `current`. */
  cards: Uint8Array;
}

export interface CheckpointStats {
  checkpoints: number;
  pagesLive: number;
  bytesLive: number;
  bytesCold: number;
}

/** docs/06-checkpoints.md §2. Knows nothing about TeX. */
export interface CheckpointStore {
  /** Record `memory`. `base` is a checkpoint the caller asserts `memory` was last synchronised with. */
  take(memory: Uint8Array, base: CheckpointId | null, hint?: DirtyHint): CheckpointId;
  /** Make `memory` equal to the checkpoint; `current` as `base` above. Returns bytes written. */
  restore(id: CheckpointId, memory: Uint8Array, current: CheckpointId | null, hint?: DirtyHint): number;
  /** The engine memory size the checkpoint records. */
  byteLength(id: CheckpointId): number;
  retain(id: CheckpointId): void;
  release(id: CheckpointId): void;
  stats(): CheckpointStats;
  serialize(id: CheckpointId): Uint8Array;
  deserialize(bytes: Uint8Array): CheckpointId;
}
