/**
 * The bibliography commands' side of main (Project → Extract Cited References…, docs/11 §5f;
 * main/bib-tools.ts): `window.texforge.bibTools`. The window gives the cited keys and the data
 * files its document names (from the session's object -6, shared/bib-cited.ts); main reads those
 * `.bib` files under the bibliography panel's rules (main/assist/bib-service.ts), asks where to
 * save the new one, and writes it. The window cannot name the file written: the save dialog does.
 */

export const BIB_TOOLS_INVOKE = { extract: 'bib-tools:extract' } as const;

/** What the window asks for. Keys and names are byte strings (one character per byte), as the session gives them. */
export interface ExtractRequest {
  /** The job name (`main` for main.tex): the new file's default name without a single data file. */
  job: string;
  /** The data files the document names, as written (BibTeX's without `.bib`). */
  data: string[];
  keys: string[];
  /** `\nocite{*}`. */
  all: boolean;
}

export type ExtractReply =
  | {
      kind: 'saved';
      /** The file written: relative to the project root ('/'-separated) when inside it, else its full path. */
      file: string;
      inProject: boolean;
      entries: number;
      strings: number;
      preambles: number;
      /** Cited keys no file has (byte strings). */
      missing: string[];
      /** Entries named by an entry copied (`crossref`…) that no file has. */
      linkedMissing: Array<{ from: string; field: string; key: string }>;
      /** Data files not read, and why. */
      unread: Array<{ name: string; message: string }>;
      /** Entries skipped because they could not be read. */
      problems: Array<{ file: string; line: number; message: string }>;
    }
  | { kind: 'cancelled' }
  /** Nothing written: no data file could be read, or the file chosen is one of them. */
  | { kind: 'refused'; message: string; unread: Array<{ name: string; message: string }> };

export interface BibToolsApi {
  extract(request: ExtractRequest): Promise<ExtractReply>;
}

/** The most keys and data files a request may carry. */
export const EXTRACT_MAX_KEYS = 200_000;
export const EXTRACT_MAX_DATA = 64;
