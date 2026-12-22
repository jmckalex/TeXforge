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
/**
 * What a project is typeset with: a TeX engine and format (EngineName), or `context`, ConTeXt
 * LMTX, run whole in a session of its own (core context-session.ts, docs/20-context.md).
 */
export type DocumentEngine = EngineName | 'context';

export interface BuildSettings {
  shellEscape: 'off' | 'restricted' | 'full';
  bibliography: 'auto' | 'bibtex' | 'biber' | 'none';
  /**
   * Which biber runs biblatex's bibliographies. `'builtin'` or absent: TeXforge's own (biblify's
   * biber 2.21, for biblatex 3.21), which runs inside TeXforge like BibTeX and needs no grant.
   * `'native'`: the biber installed with TeX Live, for a biblatex whose control files TeXforge's
   * own does not read; it runs only with `nativePrograms`, like any program on the computer.
   */
  biber?: 'builtin' | 'native';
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
  /**
   * The project's makeindex style for the main index (`-s`), a file name or a path inside the
   * project, found as makeindex finds a style: in the project, then the TeX trees. It replaces a
   * style the document gives (imakeidx's options), in the session's own makeindex runs and in
   * the document's through shell escape. Absent: the document's, else none.
   */
  indexStyle?: string;
}

// ---------------------------------------------------------------- client → session

export interface OpenProject {
  type: 'open';
  /** Absolute path of the project folder. */
  root: string;
  main: FileId;
  engine: DocumentEngine;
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
  | { type: 'clear-cache' }
  | { type: 'definition'; name: string; id: number };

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

/**
 * One level of the context TeX prints after an error's message (docs/03 §3): the text of an
 * input level split where TeX stood.
 */
export interface ContextLevel {
  /**
   * The level: `l.12` (line 12 of the file being read), `<argument>`, `<recently read>`,
   * `<inserted text>`, `<to be read again>` and TeX's other token lists, a macro with its
   * parameters (`\foo #1->`), or `...` for levels TeX left out.
   */
  where: string;
  /** What had been read, up to the error: it ends with the token just read. Cut at its start with `...` when long. */
  before: string;
  /** What was still to be read. Cut at its end with `...` when long. */
  after: string;
}

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  /**
   * `bib`: a `.bib` file's own checks, found by the editor as it is typed (not by a run). `lint`:
   * ChkTeX's warnings on a TeX file, likewise (editor lint/watch.ts); listed apart from TeX's.
   */
  kind: 'tex' | 'latex' | 'package' | 'box' | 'font' | 'file' | 'tool' | 'internal' | 'bib' | 'lint';
  message: string;
  /** What it means and what to do: short, shown with the message (an editor's hover, Problems). */
  help?: string;
  /** The end of the terminal when the engine stopped ("Last lines of the terminal: …"): for Problems' details, not the hover. */
  terminal?: string;
  file?: FileId;
  /**
   * Where it is when that is a file of the TeX trees, not of the project (an error inside a
   * package's `.sty`): the file's path in its tree, `/`-separated (`tex/latex/foo/foo.sty`), at
   * `line`. The client may open it read-only (docs/11 §5h).
   */
  treeFile?: string;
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
  /**
   * This would work if the user allowed it for the project (BuildSettings), or, `miktex-package`,
   * once a MiKTeX package that is not installed is: the client offers to.
   */
  needs?: 'native-programs' | 'outside-file' | 'miktex-package';
  /** With `needs: 'outside-file'`: the absolute path that was asked for and not allowed. */
  path?: string;
  /** With `needs: 'miktex-package'`: the MiKTeX package that has the missing file (the client offers to install it). */
  package?: string;
  /**
   * A TeX error's context as the terminal showed it, innermost level first, down to the line of
   * the file (`l.N`) when TeX showed it: where the error is on its line, and what was just read
   * (an undefined control sequence's name). What the quick fixes read (docs/11 §5c).
   */
  context?: ContextLevel[];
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
  /**
   * `elsewhere`: the entry's own place when that is not a project file (a Metafont character made
   * in TeX Live's `romanu.mf`), as an `inverse` reply gives it; `file` and `line` are then the
   * project's line that reads that file.
   */
  outline: Array<{ level: number; title: string; page: number; file?: FileId; line?: number; elsewhere?: { path: string; line: number | null; tree: boolean } }>;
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
 * A name the engine has defined once the preamble is read (docs/03 "Defined names"): a command
 * (`vect` for `\vect`) or an environment (`theorem`, whose `\endtheorem` is defined too).
 */
export interface DefinedName {
  name: string;
  kind: 'command' | 'environment';
  /**
   * Defined by the format (LaTeX itself, whatever the preamble made of it since), or first
   * defined while the preamble was read (by the class, a package or the document).
   */
  origin: 'format' | 'preamble';
  /** How: a macro, a robust command (`\DeclareRobustCommand`), a document command (`\NewDocumentCommand`), a primitive, a register, a character, a font, or another kind. */
  how: 'macro' | 'robust' | 'document' | 'primitive' | 'register' | 'char' | 'font' | 'other';
  /** Its arguments in xparse's letters (`m m`, `O{x} m`, `s o m`), when the definition shows them. */
  args?: string;
}

/**
 * The names the engine has defined after the preamble, sent when they have been worked out
 * (in the background, once for each preamble that typesets; docs/03 "Defined names"). Each
 * message is the whole list.
 */
export interface Names {
  type: 'names';
  /** The engine that defined them; `luametatex`: ConTeXt's commands, from its interface file (no LaTeX names with them). */
  engine: 'pdftex' | 'luatex' | 'xetex' | 'luametatex';
  names: DefinedName[];
  /** Internal names defined (with `@`, or expl3's `_` and `:`; never expl3's private `__` ones): names only. */
  internal: string[];
}

/** What a name means now (the reply to a `definition` request). */
export interface Definition {
  name: string;
  how: DefinedName['how'];
  origin: DefinedName['origin'];
  /** TeX's `\meaning`, shortened for reading. */
  meaning: string;
  args?: string;
  /** ltcmd's argument specification, as the definition gives it. */
  spec?: string;
  /** The macro that does the work (a robust command's, an optional argument's, a document command's code), and its meaning. */
  inner?: { name: string; meaning: string };
}

/**
 * The bibliography's generated files (docs/03 "The bibliography's files"): object `-6` of a
 * `resource` request (no PDF object has a number below zero), as UTF-8 JSON, read like the logs. What a client needs to work on the
 * bibliography the document was last typeset with (the cited keys, the `.bbl`), and whether that
 * `.bbl` is up to date.
 */
export interface BibliographyFiles {
  epoch: Epoch;
  /** The session has settled in this epoch with no change waiting: the files are a finished run's. */
  settled: boolean;
  /** The job name (`main` for main.tex). */
  job: string;
  /**
   * The program the run's files call for: `biber` (biblatex wrote a `.bcf`), `citeproc` (the
   * citation-style-language package's `\csl@aux@style`), `bibtex` (`\bibdata` in the `.aux`), or
   * null for none.
   */
  program: 'bibtex' | 'biber' | 'citeproc' | null;
  /**
   * `<job>.bbl` was written by that program's latest run, on the inputs the files give it now
   * (the citations, the data files, the style): a document typeset with it is up to date. False
   * when there is no `.bbl`, when the program could not run or its `.bbl` was not taken (a `.bib`
   * it could not find), or before the session has settled.
   */
  current: boolean;
  /**
   * The files, by project-relative name: `<job>.aux` and the `.aux` files it `\@input`s (an
   * `\include`d file's), `<job>.bcf`, `<job>.bbl`, those that exist. `bytes` holds the file's
   * bytes one character each (code points 0 to 255), so that no encoding is assumed.
   */
  files: Array<{ name: FileId; bytes: string }>;
}

/**
 * Replies carry the `id` of the request they answer. A `forward` reply with `id: 0` answers no
 * request: the session sends one when `View.follow` is set and the page holding the cursor's line
 * has just been delivered, which is how the preview follows the cursor (request ids start at 1).
 */
export type Reply =
  | { type: 'forward'; id: number; hits: Array<{ page: number; rect: [number, number, number, number] }> }
  | {
      type: 'inverse';
      id: number;
      /** '' when the place has no line the editor can show. */
      file: FileId;
      line: number;
      column?: number;
      version: Version;
      /**
       * The place itself when it is in a file the editor does not open (a Metafont character made
       * in TeX Live's `romanu.mf`): its path, in the TeX trees (`tree`, from a tree's root) or on the
       * computer, and line; `file` and `line` are then the project's line that reads that file.
       */
      elsewhere?: { path: string; line: number | null; tree: boolean };
    }
  | { type: 'export'; id: number; ok: boolean; path?: string; diagnostics: Diagnostic[] }
  /** `definition`: null when the name is not defined, or nothing is known yet (no preamble typeset). */
  | { type: 'definition'; id: number; name: string; definition: Definition | null };

export type SessionMessage =
  | Page
  | Resources
  | Invalidated
  | Sync
  | Diagnostics
  | Status
  | Structure
  | Destinations
  | Names
  | Reply;
