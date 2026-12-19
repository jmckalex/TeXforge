/**
 * The session protocol: the engine-neutral interface between the application and a typesetting
 * back end. Specification: docs/03-session-protocol.md. Types only; no code.
 *
 * On the wire these are structured-clone messages over a MessagePort; byte arrays are transferred.
 */

/** Project-relative path with '/' separators. */
export type FileId = string;
/** Per file, strictly increasing. */
export type Version = number;
/** Bumped at every rollback. */
export type Epoch = number;

/** `latex`: pdfTeX writing DVI, made into PDF by dvips and Ghostscript (PSTricks and other PostScript documents). */
export type EngineName = 'pdflatex' | 'lualatex' | 'xelatex' | 'latex' | 'pdftex' | 'luatex' | 'xetex';

export interface BuildSettings {
  shellEscape: 'off' | 'restricted' | 'full';
  bibliography: 'auto' | 'bibtex' | 'biber' | 'none';
  /** What the engine is told the time is: local noon today, or a fixed number of seconds since 1970. */
  date: 'today' | { fixed: number };
  /**
   * The user has allowed this project to run programs installed on the computer: biber, a native
   * export, and `full` shell escape. The application keeps the grant outside the project, keyed by
   * the project's path, so a project cannot give it to itself. Absent or false: no native program
   * is ever started for this project, whatever its files ask for; what needed one is reported as a
   * diagnostic with `needs: 'native-programs'`.
   */
  nativePrograms?: boolean;
  /**
   * What the project may read outside its own folder and the TeX trees.
   *
   * `'any'`: any file the user can read, by absolute path or through symbolic links, as TeX Live
   * does by default (`openin_any = a`). This is what the application sends unless the user has
   * chosen to confine projects: a shared bibliography named by its full path, a linked folder of
   * macros or figures, simply work.
   *
   * A list: only these absolute paths (a folder allows everything beneath it); anything else
   * outside is not found and is reported as a diagnostic with `needs: 'outside-file'` and its
   * `path`, so that the client can offer to allow it. The application keeps the list outside the
   * project, so a project cannot allow itself anything. Absent: the same as an empty list.
   *
   * Reading only, in both cases: nothing outside the project is ever written by the engine.
   */
  outside?: string[] | 'any';
  /**
   * TikZ's figures (`\tikzexternalize`, docs/19), made by TeXforge's own engine when shell escape
   * is `restricted` or `full`. `'write'`: saved into the project folder beside the document, as
   * pdflatex would, never over a file TeXforge did not make. `'memory'` or absent: kept in the
   * session only. The application sends `'write'` unless the user has turned it off.
   */
  figures?: 'write' | 'memory';
}

// ---------------------------------------------------------------- client → session

export interface OpenProject {
  type: 'open';
  /** Absolute path of the project folder. */
  root: string;
  main: FileId;
  engine: EngineName;
  settings: BuildSettings;
}

export interface FileChange {
  file: FileId;
  version: Version;
  /** Offsets are UTF-8 bytes in the old version, ascending and non-overlapping. Absent: see `text`. */
  edits?: Array<{ from: number; to: number; insert: Uint8Array }>;
  /** The whole new text, UTF-8, as it will be on disk (file created, or replaced). */
  text?: Uint8Array;
  deleted?: true;
}

/** The world changed. */
export interface FilesChanged {
  type: 'files';
  changes: FileChange[];
}

/**
 * Project files another program may have changed, made or deleted on disk, as the client's watcher
 * of the project folder saw them (docs/03 §2). Only files the client has not sent: an edited file
 * is the client's, and its changes come as `files`. The session reads again those it has read (or
 * looked for, or whose folder it listed) and treats a difference as an edit; the others cost
 * nothing, so the client need not know which files the document reads.
 */
export interface DiskChanged {
  type: 'disk';
  files: FileId[];
}

/** What the user is looking at. Drives priority only; never correctness. */
export interface View {
  type: 'view';
  /** Visible pages, 0-based, inclusive. */
  pages: { first: number; last: number } | null;
  cursor: { file: FileId; offset: number } | null;
  /** The preview follows the cursor. */
  follow: boolean;
}

export type Request =
  | { type: 'settle' }
  | { type: 'forward'; file: FileId; offset: number; id: number }
  | { type: 'inverse'; page: number; x: number; y: number; id: number }
  | { type: 'export'; to: string; engine: 'wasm' | 'native'; id: number }
  | { type: 'resource'; objects: number[] }
  | { type: 'clear-cache' };

export type ClientMessage = OpenProject | FilesChanged | DiskChanged | View | Request;

// ---------------------------------------------------------------- session → client

/** One PDF object, verbatim: "N 0 obj … endobj". */
export interface PdfObject {
  num: number;
  bytes: Uint8Array;
}

export type PageOutput =
  | {
      kind: 'pdf-objects';
      /** Object number of the Page dictionary. */
      page: number;
      /** The object number the page names as /Parent (the renderer defines it; docs/08 §2). */
      parent: number;
      /** Objects that belong to this page only. */
      own: PdfObject[];
      /** Shared resources this page needs, by object number. */
      needs: number[];
      /** Attributes the engine would put on its page-tree root, as PDF dictionary source, or ''. */
      inherited: string;
    }
  | { kind: 'pdf-file'; bytes: Uint8Array; pageInFile: number }
  | { kind: 'svg'; svg: Uint8Array };

export interface Page {
  type: 'page';
  /** 0-based position in the document. */
  index: number;
  epoch: Epoch;
  /** The printed page number: 'iv', '12'. */
  label: string;
  /** Media box in PDF points. */
  box: [number, number, number, number];
  output: PageOutput;
  /** The file versions this page was typeset from. */
  versions: Record<FileId, Version>;
  /**
   * The output refers to objects the engine has not written yet (a macro package may write an
   * object it reserved only at the end of the document: pgf's transparency and pattern
   * dictionaries). The page can be drawn, but may differ from the final one, so the client shows it
   * marked as stale; the session sends the page again, without this flag, when the objects arrive.
   */
  provisional?: true;
}

export interface Resources {
  type: 'resources';
  epoch: Epoch;
  objects: PdfObject[];
}

/** Pages from `from` on are stale. `total` is the new page count once known. */
export interface Invalidated {
  type: 'invalidated';
  epoch: Epoch;
  from: number;
  total?: number;
}

export interface Sync {
  type: 'sync';
  index: number;
  epoch: Epoch;
  /** Eight numbers per record: x, y, width, height, depth, fileRef, line, column (or -1). */
  records: Float32Array;
  /** `fileRef` indexes this. */
  files: FileId[];
}

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  kind: 'tex' | 'latex' | 'package' | 'box' | 'font' | 'file' | 'tool' | 'internal';
  message: string;
  help?: string;
  file?: FileId;
  line?: number;
  lineTo?: number;
  /** The version of `file` that `line` refers to. */
  version?: Version;
  /** The pages shipped when it was reported: the 0-based index of the page being made then. */
  page?: number;
  /** Position in run order (a journal index); what `Diagnostics.from` is compared with. */
  order?: number;
  /** The run stopped here. */
  fatal?: true;
  /** This would work if the user allowed it for the project; the client offers to (BuildSettings). */
  needs?: 'native-programs' | 'outside-file';
  /** With `needs: 'outside-file'`: the absolute path that was asked for and not allowed. */
  path?: string;
}

export interface Diagnostics {
  type: 'diagnostics';
  epoch: Epoch;
  /** Replaces every diagnostic at or after this position in run order; 0 replaces all. */
  from: number;
  items: Diagnostic[];
}

export type Phase = 'booting' | 'typesetting' | 'settling' | 'settled' | 'failed' | 'installing';

export interface Status {
  type: 'status';
  phase: Phase;
  epoch: Epoch;
  /** Pages current in this epoch. */
  current: number;
  total?: number;
  /** 'bibtex', 'pass 2', a package name. */
  detail?: string;
  ms?: { keystrokeToPage?: number; pass?: number };
}

export interface Structure {
  type: 'structure';
  outline: Array<{ level: number; title: string; page: number; file?: FileId; line?: number }>;
  /**
   * From the `.aux` file's `\newlabel`s: the printed number, the printed page, and with hyperref
   * the anchor (`equation.2.3`), the name of the label's destination, and its kind (`equation`).
   */
  labels: Array<{ key: string; text: string; page: string; kind?: string; anchor?: string }>;
  citations: Array<{ key: string; label?: string }>;
  /** Every project file the document reads. */
  inputs: FileId[];
}

/**
 * Named destinations of the document (the targets of internal links), sent after a run when they
 * have changed. Points are PDF points from the top left of the page. A name may be missing while
 * its page is not typeset yet in this epoch; the client keeps the older position until then.
 */
export interface Destinations {
  type: 'destinations';
  epoch: Epoch;
  names: Record<string, { page: number; x: number; y: number }>;
}

/**
 * Replies carry the `id` of the request they answer. A `forward` reply with `id: 0` answers no
 * request: the session sends one when `View.follow` is set and the page holding the cursor's line
 * has just been delivered, which is how the preview follows the cursor (request ids start at 1).
 */
export type Reply =
  | { type: 'forward'; id: number; hits: Array<{ page: number; rect: [number, number, number, number] }> }
  | { type: 'inverse'; id: number; file: FileId; line: number; column?: number; version: Version }
  | { type: 'export'; id: number; ok: boolean; path?: string; diagnostics: Diagnostic[] };

export type SessionMessage =
  | Page
  | Resources
  | Invalidated
  | Sync
  | Diagnostics
  | Status
  | Structure
  | Destinations
  | Reply;
