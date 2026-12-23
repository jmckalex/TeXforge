/**
 * Messages between the graphics runner (runner.ts, the session's thread) and its worker thread
 * (worker.ts). Types only.
 */
import type { MessagePort } from 'node:worker_threads';
import type { GsPdfOptions } from '@texforge/texdist';
import type { MfMark } from './mf-places.ts';

/** The worker's start (workerData). */
export interface WorkerSetup {
  /** mplib.mjs and mplib.wasm, and the wasm compiled on the session's thread (kept across workers). */
  mplibDir: string | null;
  mplib?: WebAssembly.Module;
  /** gs.mjs and gs.wasm (Ghostscript with pdfwrite), and the wasm compiled. */
  ghostscriptDir: string | null;
  ghostscript?: WebAssembly.Module;
  /** mf.mjs, mf.wasm and metafont/mf.base (the plain base with modes.mf), when all are there. */
  metafontDir: string | null;
  /** What to load at once, so that the first job does not wait for it. */
  preload: 'metapost' | 'metafont' | 'postscript' | null;
  /** Bumped by the session's thread after each answer to a question (`fs`). */
  ctl: SharedArrayBuffer;
  replies: MessagePort;
  /**
   * A thread whose jobs are waited for on the session's thread (`GraphicsRunner.runSync`): what it
   * says goes here, each message announced by bumping `outboxCtl`, since the waiting thread cannot
   * turn its event loop.
   */
  outbox?: MessagePort;
  outboxCtl?: SharedArrayBuffer;
}

/**
 * A question about a file, asked while a job runs: `find` a name MetaPost opens (kpathsea's search
 * with the job's file type, in the job's folder, the trees and, as the project allows, outside),
 * `read`, `kind`, `list` a path for Ghostscript (the project's, `/p/…`) and for Metafont, whose
 * own kpathsea searches (`/p/…`, `/t/N/…`, a host path), and `denied`: whether a path Metafont
 * names is a file outside the project it may not read (vfs `WorldView.denied`).
 */
export type FsOp = 'find' | 'read' | 'kind' | 'list' | 'denied';

export interface FsAsk {
  type: 'fs';
  id: number;
  op: FsOp;
  path: string;
  /** `find`: MetaPost's file type (mplib.ts MP_FTYPE). */
  ftype?: number;
}

/** `find`: where it was found (an engine path: `/p/…`, `/t/N/…` or a host path outside) and its bytes. */
export type Found = { path: string; bytes: Uint8Array } | null;
export type FsValue = Found | Uint8Array | 'file' | 'dir' | string[] | string | null;

export interface FsReply {
  value: FsValue;
  /** The job is no longer wanted: stop it. */
  cancelled?: true;
}

/** A btex, verbatimtex or maketext the job met, in order: what the labels' TeX run is made from. */
export type LabelEvent = { verbatim: string } | { key: string; text: string; missing: boolean };

export interface MpRequest {
  kind: 'mp';
  id: number;
  /** The main file: its engine path (`/p/figs/a.mp`) and bytes, at the version the job draws. */
  main: { path: string; bytes: Uint8Array };
  jobname: string;
  /** Labels typeset already, by key (labels.ts `labelKey`): MetaPost pictures. */
  labels: Array<[string, string]>;
  /** What may be cached across jobs (tree files) holds while this is the same. */
  treeKey: string;
  /** Each figure as EPS too, its fonts embedded (the export). */
  eps?: boolean;
}

export interface MpFigure {
  charcode: number;
  bbox: [number, number, number, number];
  svg: string;
  eps?: string;
}

export interface MpOutcome {
  kind: 'mp';
  /** MetaPost's history: 0 spotless, 1 warnings, 2 errors, 3 fatal. */
  history: number;
  figures: MpFigure[];
  terminal: string;
  labels: LabelEvent[];
  /** What `runscript` asked to run (refused). */
  scripts: string[];
  /** Project files the job read (`/p/…`). */
  read: string[];
  ms: { run: number; draw: number };
}

export interface DvitompRequest {
  kind: 'dvitomp';
  id: number;
  dvi: Uint8Array;
  treeKey: string;
}

export interface DvitompOutcome {
  kind: 'dvitomp';
  /** One MetaPost picture per page of the DVI, or null with `error`. */
  pictures: string[] | null;
  error?: string;
}

export interface PsRequest {
  kind: 'ps';
  id: number;
  ps: Uint8Array;
  eps: boolean;
  /** The project's folder (host path) and the main file's folder in it, where the PostScript runs. */
  project: { at: string; dir: string } | null;
  /** Host folders it may read besides (TeX Live's). */
  dirs: string[];
}

export interface PsOutcome {
  kind: 'ps';
  /** Ghostscript's code: 0 for a normal end. */
  code: number;
  pdf: Uint8Array | null;
  log: string;
  read: string[];
  ms: number;
}

/**
 * epstopdf's conversion (texdist shell/epstopdf.ts): the PostScript epstopdf prepared, with
 * epstopdf's Ghostscript options, which the worker turns into Ghostscript's arguments itself.
 */
export interface EpsRequest {
  kind: 'eps';
  id: number;
  ps: Uint8Array;
  options: GsPdfOptions;
  /** The project's folder (host path), where Ghostscript runs, as epstopdf runs in TeX's folder. */
  project: { at: string } | null;
  /** Host folders it may read besides (TeX Live's). */
  dirs: string[];
}

export interface EpsOutcome {
  kind: 'eps';
  code: number;
  pdf: Uint8Array | null;
  log: string;
  read: string[];
  ms: number;
}

export interface MfRequest {
  kind: 'mf';
  id: number;
  /** The main file's name in its folder (`roman.mf`), and that folder (`/p/fonts`), where Metafont runs. */
  name: string;
  cwd: string;
  /** Metafont's environment: the trees' (TEXMFCNF …) and the base's (MFBASES). */
  env: Record<string, string>;
  /** The project folder's host path, when files outside it can be read (vfs `WorldView.root`). */
  root?: string;
  /** What may be cached across jobs (tree files) holds while this is the same. */
  treeKey: string;
}

export interface MfOutcome {
  kind: 'mf';
  exitCode: number;
  /** The GF file Metafont wrote (proof mode: 2602gf), or null. */
  gf: Uint8Array | null;
  /** The transcript (the .log file, else the terminal), as Metafont writes it without the reports of `marks`. */
  log: string;
  /**
   * Metafont wrote its .log file: it got as far as the job. False: it stopped before, where it
   * loads its base and string pool, and `log` is what it said on the terminal.
   */
  started: boolean;
  /** Each `beginchar` run, in order: its code, file and line, as Metafont reported it (mf-places.ts). */
  marks: MfMark[];
  /** Project files the job read (`/p/…`). */
  read: string[];
  /** Files outside the project it named and may not read (host paths). */
  denied: string[];
  ms: number;
}

export type GraphicsRequest = MpRequest | DvitompRequest | PsRequest | MfRequest | EpsRequest;
export type GraphicsOutcome = MpOutcome | DvitompOutcome | PsOutcome | MfOutcome | EpsOutcome;

export type ToWorker = GraphicsRequest;
export type FromWorker =
  | { type: 'ready' }
  | FsAsk
  | { type: 'done'; id: number; out: GraphicsOutcome }
  | { type: 'failed'; id: number; error: string };
