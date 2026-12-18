/**
 * The bibliography panel's API (docs/11 §5b): `window.bibPanel` in bib-panel.html, from its own
 * preload (preload/bib-panel-preload.ts). The panel shows the entries of the bibliographies the
 * project window's document names, as main read them for citation completion
 * (main/assist/bib-service.ts). It can send main only citation keys and a command from
 * `CITE_CHOICES`; main checks each key against the entries it served this panel and tells the
 * project window what to cite.
 */

import type { PackedBib } from '@texforge/editor/bib';

export interface CiteChoice {
  /** Without the backslash; '' writes the keys alone. */
  command: string;
  label: string;
  /** The package the command needs (the panel says so when the document does not load it). */
  package?: string;
}

export const CITE_CHOICES: readonly CiteChoice[] = [
  { command: 'cite', label: '\\cite' },
  { command: 'citep', label: '\\citep', package: 'natbib' },
  { command: 'citet', label: '\\citet', package: 'natbib' },
  { command: 'parencite', label: '\\parencite', package: 'biblatex' },
  { command: 'textcite', label: '\\textcite', package: 'biblatex' },
  { command: 'autocite', label: '\\autocite', package: 'biblatex' },
  { command: 'nocite', label: '\\nocite' },
  { command: '', label: 'Keys only' },
];

/**
 * The command the panel starts with: the one last chosen when the document loads what it needs,
 * else `\citep` with natbib, `\autocite` with biblatex, `\cite` otherwise.
 */
export function defaultCite(remembered: string | undefined, packages: readonly string[]): string {
  const choice = CITE_CHOICES.find((c) => c.command === remembered);
  if (choice && (!choice.package || packages.includes(choice.package))) return choice.command;
  if (packages.includes('biblatex')) return 'autocite';
  if (packages.includes('natbib')) return 'citep';
  return 'cite';
}

export interface BibPanelState {
  /** The interface's colours now. */
  dark: boolean;
  /** Whether the project window has a project to cite into. */
  canInsert: boolean;
  /** ⌘ or Ctrl, for the hint lines. */
  mac: boolean;
  /** The citation command selected (defaultCite). */
  command: string;
  /** Packages the project window's document loads. */
  packages: string[];
}

/** One bibliography the document names, as main found it. */
export interface BibPanelFile {
  name: string;
  path: string | null;
  status: 'ok' | 'missing' | 'refused' | 'error';
  message?: string;
  count?: number;
}

export interface BibPanelData {
  /** False until the project window has said which bibliographies its document names. */
  known: boolean;
  files: BibPanelFile[];
  /** The parsed files with status `ok`, in the order of `files`. */
  bibs: PackedBib[];
}

export interface BibPanelApi {
  state(): Promise<BibPanelState>;
  data(): Promise<BibPanelData>;
  /** Cite these keys at the project window's cursor with `command`. */
  insert(keys: string[], command: string): void;
  /** Remember the command chosen. */
  setCommand(command: string): void;
  /** The search field wants the keyboard (true) or is done with it (false). */
  searchFocus(on: boolean): void;
  close(): void;
  onState(listener: (s: BibPanelState) => void): void;
  /** The bibliographies changed (names, files on disk): ask `data()` again. */
  onChanged(listener: () => void): void;
  /** The panel was opened (or asked for again): put the caret in the search field. */
  onFocusSearch(listener: () => void): void;
}

export const BIB_PANEL_INVOKE = { state: 'bib-panel:state', data: 'bib-panel:data' } as const;
export const BIB_PANEL_SEND = {
  insert: 'bib-panel:insert',
  setCommand: 'bib-panel:set-command',
  searchFocus: 'bib-panel:search-focus',
  close: 'bib-panel:close',
} as const;
export const BIB_PANEL_EVENT = { state: 'bib-panel:state-changed', changed: 'bib-panel:changed', focusSearch: 'bib-panel:focus-search' } as const;
export const BIB_PANEL_PAGE = 'bib-panel.html';
/** At most this many keys in one Insert. */
export const MAX_CITE_KEYS = 500;
