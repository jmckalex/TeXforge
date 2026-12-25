/**
 * The picture session (docs/22 §3.3, §6.2; docs/03 §8): one TikZ picture of a paper, typeset in the
 * paper (its preamble, its macros, the body before it) by an engine instance of its own, from a
 * checkpoint just before the picture, with TeXforge's capture macros read at the picture. It is
 * derived from the TeX session of the same project window, its *parent*, whose world it reads:
 * the buffers at their versions, the folder as read, the files outside, the generation. Which
 * session is the parent is the host's to say (main, in the application), never the client's.
 *
 * The session works on a *candidate*, the picture's text as the picture window has it; the paper
 * receives it only when the window applies it, through the project window's editor, and the
 * session then sees the paper's own change like any other.
 *
 * Besides the messages below, the session sends the session protocol's `status`, `diagnostics`
 * (none: diagnostics come in `picture`), `page` (the picture's page, always `index` 0, as a page
 * of the paper's preview: `pdf-objects` whose shared objects come in `resources`, also answered to
 * `resource`) and `invalidated` (from 0: the page the client holds is stale, kept until the next
 * good one). Types only; no code. Checked as they arrive by core's `checkPictureMessage`.
 */
import type { Diagnostic, Epoch, FileId, Version } from './session.ts';

// ---------------------------------------------------------------- client → picture session

/**
 * Open the session on a picture, or move it to another (the session's checkpoints before the
 * picture stay). The picture is given in the parent session's text of `file` at `version`: `from`
 * and `to`, UTF-8 byte offsets of its `\begin{tikzpicture}` and of the end of its
 * `\end{tikzpicture}`; or `at`, an offset inside it, from which the session finds them (the
 * innermost picture around `at`, comments skipped).
 */
export interface PictureOpen {
  type: 'picture-open';
  file: FileId;
  version: Version;
  from?: number;
  to?: number;
  at?: number;
  /**
   * A picture in a beamer frame: the slide to typeset (from 1). Absent: the first slide the picture
   * is typeset on. Kept until a later `picture-open` or `picture-text` names another.
   */
  slide?: number;
}

/**
 * The candidate: the picture's text as the window has it, which replaces the picture's range in the
 * session's copy of the paper. `null`: the paper's own text, followed as it changes in the main
 * window (docs/22 §2.5, no unapplied edits). At most 1 MiB of UTF-8 (docs/22 §3.2; core `PICTURE_TEXT_MAX`).
 */
export interface PictureText {
  type: 'picture-text';
  /** Positive and increasing; the `picture` result of this text carries it. */
  id: number;
  text: string | null;
  /**
   * A picture in a beamer frame: the slide to typeset this text on (from 1); absent: the slide
   * asked for last. Choosing another slide is a `picture-text` with the same text and a new id.
   */
  slide?: number;
  /**
   * Data files as the window has them (docs/26 stage P5: a pgfplots table's file being edited, or
   * a new one not yet written): their text in place of the project's from now on, for this session
   * only. Neither the main file nor the picture's file. At most `PICTURE_FILES_MAX` files of 4 MiB.
   */
  files?: PictureFile[];
  /**
   * What the window's Apply will change in the paper's preamble besides libraries (docs/22 §8,
   * "Named styles UI and the window's menu"): named styles' intents (packages/tikz
   * `PreambleStyleIntent`, checked by the core with `checkStyleIntent`, at most 32) and new colours
   * (`{ name, hex }`, at most 16), so that the candidate is typeset as it will be after Apply
   * (packages/tikz `stylesLine`, `coloursLine`). Absent: none. Kept with the text it came with.
   */
  preamble?: { styles: unknown[]; colours: Array<{ name: string; hex: string }> };
}

/** A data file's text in a picture session (`picture-text`'s `files`). */
export interface PictureFile {
  /** A project path. */
  file: string;
  text: string;
}

/** The most data files one `picture-text` carries, and the most UTF-16 units of each. */
export const PICTURE_FILES_MAX = 8;
export const PICTURE_FILE_TEXT_MAX = 4 << 20;

/**
 * Whether the picture window is being looked at. A change in the main window before the picture is
 * typeset at once while it is, and otherwise after a pause (docs/22 §3.3), not per key.
 */
export interface PictureView {
  type: 'picture-view';
  visible: boolean;
}

/** The objects of a page's `needs` (session protocol `resource`). */
export interface PictureResource {
  type: 'resource';
  objects: number[];
}

export type PictureClientMessage = PictureOpen | PictureText | PictureView | PictureResource;

// ---------------------------------------------------------------- picture session → client

/**
 * The picture's place in the paper (the link, docs/22 §2.5), sent at the open and whenever the
 * paper's text of it changes in the main window. `changed`: the range's text changed (the window
 * decides: take it, keep its own, or ask); `gone`: the picture is no longer in the paper (deleted,
 * or replaced together with the text around it), and the session stops typesetting until it is
 * opened again.
 */
export interface PictureLink {
  type: 'picture-link';
  state: 'open' | 'changed' | 'gone';
  file: FileId;
  /** The parent's version of `file` the range is in. */
  version: Version;
  /** UTF-8 byte offsets in that version (meaningless when `gone`). */
  from: number;
  to: number;
  /** The paper's text of the range: the base the candidate's edits are made against. */
  text: string;
}

/** A diagnostic of a picture run, placed in the candidate or in the paper. */
export interface PictureDiagnostic extends Diagnostic {
  /**
   * `picture`: reported while the picture was typeset; `line` and `lineTo` count from the
   * candidate's first line (1), when the place is in it, and `file` is left out. `paper`: reported
   * before it (the paper's body), placed in the paper as the session protocol places them.
   */
  at: 'picture' | 'paper';
}

/** The result of one run: the picture typeset, with errors, or not reached. */
export interface PictureResult {
  type: 'picture';
  /** The `picture-text` this run typeset; 0 for the paper's own text not asked for by one (the open, a change in the main window). */
  id: number;
  epoch: Epoch;
  /**
   * `ok`: typeset, its page sent just before as `page`; `error`: an error was reported while the
   * picture was typeset (the client keeps its last good page, marked stale by `invalidated`);
   * `missing`: the run ended without the picture's page (the picture is not typeset in the paper:
   * inside `\iffalse`, a comment environment, or the capture macros declined it).
   */
  outcome: 'ok' | 'error' | 'missing';
  /**
   * What the capture macros wrote for the picture, as written (docs/22 §1.3): opaque to the
   * session. Present with `ok`, and with `missing` when they wrote anything (a refusal says why).
   */
  capture: Uint8Array | null;
  /** The picture's page's media box, PDF points; null unless `ok`. */
  box: [number, number, number, number] | null;
  diagnostics: PictureDiagnostic[];
  ms: {
    /** From the candidate (or change) received to this message. */
    total: number;
    /** Restoring the checkpoint the run started from; 0 when it went on from where it stood. */
    restore: number;
    /** Typesetting, from that checkpoint to the picture's page. */
    run: number;
    /** The checkpoint: `boot`, `preamble`, `page` or `line` (just before the picture); `none` for a run that went on. */
    from: 'boot' | 'preamble' | 'page' | 'line' | 'none';
  };
  /** The picture is in a beamer frame (docs/22 §8 "Stage 8b, as built"): its slides. Absent otherwise. */
  slides?: PictureSlides;
}

/**
 * A picture in a beamer frame: the frame is typeset once per slide, and the picture with it. The
 * run typesets the frame's slides up to the one asked for (`slide` of `picture-open` or
 * `picture-text`), and the capture and page are that slide's.
 */
export interface PictureSlides {
  /** The slide typeset (from 1): the one asked for, or the first the picture is typeset on. */
  slide: number;
  /**
   * The frame's slide count, as TeX found it at the frame's end; null when the run stopped at the
   * picture before learning it (a `picture-slides` message for the same id follows once it has).
   */
  count: number | null;
  /** beamer's pause counter where the picture begins on that slide (what `+` and `.` count from). */
  pauses: number;
  /**
   * For each item of the text typeset (packages/tikz `flatItems(parsePicture(text).items)`, scopes
   * included): the slides it is on, from its overlay specification and those around it (packages/tikz
   * `itemSlides`); null for one whose slides cannot be told, with `why`. Absent while `count` is null.
   */
  items?: Array<{ slides: number[] | null; spec: string | null; why?: string }>;
}

/**
 * The frame's slide count and the items' slides, for the result `id` whose `slides.count` was null:
 * the session typeset the rest of the frame after sending it. Not sent when a newer text came first.
 */
export interface PictureSlidesMessage {
  type: 'picture-slides';
  id: number;
  epoch: Epoch;
  slides: PictureSlides;
}

export type PictureSessionMessage = PictureLink | PictureResult | PictureSlidesMessage;
