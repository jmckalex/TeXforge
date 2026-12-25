/**
 * The table session (docs/25 §5.1–5.2, stage 3): one table of a paper, typeset in the paper by an
 * engine instance of its own for the table window, from a checkpoint just before it, as the
 * picture session typesets a picture (picture.ts). Derived from the TeX session of the same
 * project window, its parent, which the host names, never the client.
 *
 * The session works on a candidate, the table's text as the window has it (the link's range: the
 * float around the table, or the table's environment alone), and stops after the table: a
 * tabular's box is copied and shipped as a page of its own, the size of the table, before it is
 * put back in the paper; a longtable's pages are the paper's own, from the one it starts on to the
 * one it ends on. With the page comes the SyncTeX of it, from which the window reads the cells'
 * boxes (packages/tables sync.ts).
 *
 * Besides the messages below, the session sends the session protocol's `status`, `page` (index 0,
 * or 0 to n-1 for a longtable's pages), `resources` (also answered to `resource`) and `invalidated`
 * (from 0: the pages the client holds are stale; with `total`, the page count). Types only; checked
 * as they arrive by core's `checkTableMessage`.
 */
import type { Diagnostic, Epoch, FileId, Version } from './session.ts';

// ---------------------------------------------------------------- client → table session

/**
 * Open the session on a table's range (or move it to another): `from` and `to`, UTF-8 byte offsets
 * in the parent's text of `file` at `version`. Nothing is typeset until the first `table-text`.
 */
export interface TableOpen {
  type: 'table-open';
  file: FileId;
  version: Version;
  from: number;
  to: number;
}

/** Where the table's environment is in a candidate: from its `\begin` to the end of its `\end`, UTF-16 offsets in `text`. */
export interface TablePlace {
  from: number;
  to: number;
  /** The environment's name (`tabular`, `longtable`, …: core `TABLE_SESSION_ENVS`). */
  env: string;
}

/**
 * The candidate: the range's text as the window has it (the paper's own when the window has no
 * edits), which replaces the range in the session's copy of the paper. At most 1 MiB of UTF-8.
 */
export interface TableText {
  type: 'table-text';
  /** Positive and increasing; the `table` result of this text carries it. */
  id: number;
  text: string;
  table: TablePlace;
  /**
   * Packages the window's Apply will add to the preamble (its edits need them), by name from a
   * fixed list (core `TABLE_PACKAGES`): typeset as they will be after Apply. Absent: none.
   */
  packages?: string[];
}

/** Whether the window is being looked at: a change before the table is typeset at once while it is, else after a pause. */
export interface TableView {
  type: 'table-view';
  visible: boolean;
}

/** The objects of a page's `needs` (session protocol `resource`). */
export interface TableResource {
  type: 'resource';
  objects: number[];
}

export type TableClientMessage = TableOpen | TableText | TableView | TableResource;

// ---------------------------------------------------------------- table session → client

/**
 * The table's place in the paper (the link), sent at the open and whenever the paper's text of it
 * changes in the main window: `changed` (the window takes it, or keeps its own), `gone` (deleted,
 * or replaced with the text around it: the session stops until opened again).
 */
export interface TableLink {
  type: 'table-link';
  state: 'open' | 'changed' | 'gone';
  file: FileId;
  version: Version;
  /** UTF-8 byte offsets in that version (meaningless when `gone`). */
  from: number;
  to: number;
  /** The paper's text of the range. */
  text: string;
}

/** A diagnostic of a table run: `table`, reported while the range was typeset (`line` from the candidate's first, 1); `paper`, before it. */
export interface TableDiagnostic extends Diagnostic {
  at: 'table' | 'paper';
}

/** The result of one run. */
export interface TableResult {
  type: 'table';
  /** The `table-text` this run typeset. */
  id: number;
  epoch: Epoch;
  /**
   * `ok`: typeset, its pages sent just before; `error`: an error was reported in the range (the
   * client keeps its last good pages, marked stale); `missing`: the run ended without the table
   * (it is not typeset in the paper: inside `\iffalse`, or a file the paper does not read).
   */
  outcome: 'ok' | 'error' | 'missing';
  /** Pages sent: 1 for a tabular's box; a longtable's pages; 0 unless `ok`. */
  pages: number;
  /** The table is a longtable: its pages are the paper's own, the text around it on them. */
  long: boolean;
  /** Each page's media box, PDF points. */
  boxes: Array<[number, number, number, number]>;
  /**
   * The run's SyncTeX for those pages: the `Input:` lines and the pages' sheets (`{n` … `}n`),
   * numbered from 1 in the order sent. Positions in sp from each page's top left corner (the
   * session has taken off the engine's offset). Null when the run wrote none.
   */
  sync: string | null;
  /** The SyncTeX input tag of the table's file in `sync`, or null. */
  tag: number | null;
  /** The line of the table's file the typeset text starts on (its first line is this one in SyncTeX's records). */
  line: number;
  diagnostics: TableDiagnostic[];
  /** The format the paper is typeset with (`latex`, `lualatex`, `xelatex`, `dvilatex`). */
  format: string;
  ms: {
    total: number;
    restore: number;
    run: number;
    from: 'boot' | 'preamble' | 'page' | 'line' | 'none';
  };
}

export type TableSessionMessage = TableLink | TableResult;
