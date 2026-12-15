/**
 * The engine ABI as seen from JavaScript: constants and the control block's layout.
 * The C side is engines/src/tf_abi.h; the two must agree (docs/04-engine-abi.md §2).
 */

export const TF_ABI = 1;

/** tf_ctl.mode bits. 0 is the stock program. */
export const TfMode = {
  /** main returns before main_control; tf_run yields at quiescent points (patch 0001). */
  SLICED: 1,
  /** TeX source is read through tf_read_line, one line at a time (patch 0004). */
  LINES: 2,
  /** Every time the engine is told comes from tf_ctl.now and tf_ctl.clock (patch 0005). */
  CLOCK: 4,
  /** Errors and box warnings are reported through tf_diag (patch 0006). */
  DIAG: 8,
  /**
   * The preview back end (patches 0007-0011): no compression or object streams, the object, page
   * and destination hooks, fonts written whole at the end of the first shipout that uses them.
   */
  PREVIEW: 16,
} as const;

/** Everything M1 provides: what the core runs with. */
export const TF_MODE_DEFAULT = TfMode.SLICED | TfMode.LINES | TfMode.CLOCK | TfMode.DIAG;

export const TfEvent = { PAGE: 1 } as const;

export const TfReason = { COUNT: 1, PAGE: 2, LINE: 3, END: 4 } as const;

export const TF_YIELD = 0;
export const TF_END = 1;

export const TfDiag = {
  ERROR: 1,
  FATAL: 2,
  OVERFULL_HBOX: 3,
  UNDERFULL_HBOX: 4,
  OVERFULL_VBOX: 5,
  UNDERFULL_VBOX: 6,
} as const;

/** Byte offsets of the fields of tf_ctl_t. */
export const Ctl = {
  abi: 0,
  mode: 4,
  countdown: 8,
  poll: 12,
  watch: 16,
  event: 20,
  reason: 24,
  pages: 28,
  history: 32,
  lineFd: 36,
  lineNo: 40,
  depth: 44,
  clock: 48,
  now: 56,
  size: 64,
} as const;

/** tf_read_line's results besides a byte count. */
export const ReadLine = { EOF: -1, TOO_LONG: -2, NOT_A_LINE_STREAM: -3 } as const;

/** tf_pdf_object's kind: which writer began the object (patch 0008). */
export const TfObj = { PLAIN: 0, DICT: 1 } as const;

/** Byte offsets of the fields of tf_page_info (patch 0009). */
export const PageInfoLayout = {
  box: 0,
  counts: 16,
  maxObject: 56,
  inherited: 60,
  inheritedLen: 64,
  mag: 68,
  size: 72,
} as const;

/** tf_system's `how` (LuaTeX, engines/src/tf_luatex.h, patch 0013). */
export const TfSys = { SYSTEM: 0, POPEN_READ: 1, POPEN_WRITE: 2, SPAWN: 3, EXEC: 4 } as const;

/** tf_inject's result (patch 0018, docs/04 §2.5). Anything but OK left the engine as it was. */
export const TfInject = { OK: 0, NOT_PAUSED: 1, UNBALANCED: 2, NOT_UTF8: 3, TOO_LONG: 4 } as const;
/** The longest control sequence name tf_inject accepts, in bytes. */
export const TF_INJ_NAME_MAX = 4096;

/** Byte offsets of the fields of tf_uses_t (patch 0019, docs/04 §2.6). */
export const UsesLayout = {
  count: 0,
  fill: 4,
  overflow: 8,
  cap: 12,
  buf: 16,
  len: 20,
  prefix: 36,
  size: 164,
} as const;
/** At most this many prefixes, each of at most TF_USES_PREFIX_MAX bytes. */
export const TF_USES_PREFIXES = 4;
export const TF_USES_PREFIX_MAX = 32;
/** The record buffer's size in bytes. A record is 12 bytes (clock low, clock high, length) and the name, padded to 4. */
export const TF_USES_BYTES = 256 * 1024;
