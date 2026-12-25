/**
 * The window's API for editing assistance (docs/09 §7 "Assistance", docs/11): the
 * bibliographies citation completion searches, images dropped and pasted, the clipboard for Paste
 * as Table and Paste and Match Style, the platform's spell checker and its menu, the lint (ChkTeX). `window.texforge.assist` and `window.texforge.spelling`
 * (preload/assist-preload.ts); main's side is main/assist/.
 */

import type { PackedBib } from '@texforge/editor/bib';
import type { LintReply, LintRequest } from '@texforge/editor/lint';

export const ASSIST_INVOKE = {
  bibs: 'assist:bibs',
  describeDrop: 'assist:describe-drop',
  saveImage: 'assist:save-image',
  reveal: 'assist:reveal',
  spellMenu: 'assist:spell-menu',
  definers: 'assist:definers',
  installed: 'assist:installed',
  clipboard: 'assist:clipboard',
  lint: 'assist:lint',
} as const;

/** The clipboard as Paste as Table, Paste as LaTeX and Paste and Match Style read it (main reads it: the window may not). */
export interface ClipboardContent {
  text: string;
  html: string;
}

export const ASSIST_EVENT = {
  /** A bibliography a window asked for changed on disk (its absolute path). */
  bibChanged: 'assist:bib-changed',
} as const;

/** One bibliography name of the document, as main found it. */
export interface BibResult {
  /** As written in `\bibliography` / `\addbibresource` (or a project `.bib` when none is named). */
  name: string;
  /** Its absolute path, links resolved; null when not found. */
  path: string | null;
  /** `same`: unchanged since the stamp the window sent (no data). `refused`: outside the project and not allowed. */
  status: 'ok' | 'same' | 'missing' | 'refused' | 'error';
  message?: string;
  /** mtime and size: the window sends it back to be told `same`. */
  stamp?: string;
  packed?: PackedBib;
  count?: number;
  /** Main's numbers for this file: reading and parsing in the worker (ms). */
  parseMs?: number;
}

export interface DropInfo {
  path: string;
  /** What `\includegraphics` gets: relative to the main file's folder when inside the project, else the full path. Null: refused. */
  ref: string | null;
  reason?: string;
}

export interface SavedImage {
  /** Project-relative path of the new file. */
  file: string;
  /** What `\includegraphics` gets (relative to the main file's folder). */
  ref: string;
}

export interface AssistApi {
  /** Find, read and parse the named bibliographies (off the interface thread); `known` maps paths to stamps the window has. */
  bibs(names: string[], known: Record<string, string>): Promise<BibResult[]>;
  /** A bibliography the window has changed on disk. */
  onBibChanged(listener: (path: string) => void): () => void;
  /** For dropped files (absolute paths): the reference to write, or why not. */
  describeDrop(paths: string[]): Promise<DropInfo[]>;
  /** Save a pasted image as a new PNG in the project (in `folder`, the first `\graphicspath` entry, or `figures` beside the main file). */
  saveImage(bytes: Uint8Array, options: { type: string; folder: string | null }): Promise<SavedImage | { error: string }>;
  /** Show a file this window saved (a pasted image) in Finder / Explorer. */
  reveal(file: string): Promise<boolean>;
  /**
   * The installed packages that define each name, best first (the quick fixes' "Add
   * `\usepackage{…}`"; main/assist/package-index.ts): keys `command:name` / `environment:name`,
   * an empty list when none does. Slow the first time a name the curated table does not know is
   * asked about (the TeX trees are indexed), then quick.
   */
  definers(queries: Array<{ name: string; kind: 'command' | 'environment' }>): Promise<Record<string, string[]>>;
  /** Of the named packages, those the TeX tree the engine typesets with has (Insert → Table…'s styles). */
  installed(names: string[]): Promise<string[]>;
  /** The absolute path of a dropped file (Electron's `webUtils.getPathForFile`). */
  pathForFile(file: File): string;
  /** The clipboard's text and HTML, for Edit → Paste as Table, Paste as LaTeX and Paste and Match Style. */
  clipboard(): Promise<ClipboardContent>;
  /** ChkTeX on a TeX file's text as the editor holds it (the lint, docs/09 §7; main/assist/chktex-service.ts). */
  lint(request: LintRequest): Promise<LintReply>;
  platform: string;
}

export type SpellChoice = { action: 'replace'; text: string } | { action: 'learn' } | { action: 'ignore' };

export interface SpellingApi {
  /** For each word, whether the platform's checker refuses it (false for all while spelling is off). */
  misspelt(words: string[]): boolean[];
  suggestions(word: string): string[];
  /** The native menu for a marked word: suggestions, Learn Spelling, Ignore Spelling, Cut, Copy, Paste. */
  menu(request: { word: string; suggestions: string[] }): Promise<SpellChoice | null>;
}
