/**
 * Package documentation (docs/11 §5g): what texdoc does, in TeXforge's own windows. A project
 * window names a package (Help → Documentation for Package at Cursor, the editor's context menu);
 * Help → Package Documentation… opens a window with a field. Main finds the manuals (texdist
 * `PackageDocs`) and shows one in a documentation window: the preview's viewer, read-only, a
 * window of its own (main/package-docs.ts, src/docs/).
 *
 * The windows never name a file. A project window sends a package name; the documentation window
 * sends a package name and the index of one of the files main found for it. Main reads only
 * inside the installation's doc folders.
 */

import type { DocDistribution, MissingReason } from '@texforge/texdist';

export const DOCS_PAGE = 'docs.html';

/** From a project window. */
export const DOCS_INVOKE = {
  /** Show a package's documentation: (name) → what happened (also the editor's context menu, main/editor-menu.ts). */
  open: 'docs:open',
} as const;

/** From a documentation window. */
export const DOCS_WINDOW_INVOKE = {
  /** () → DocsWindowState */
  state: 'docs-window:state',
  /** (name) → DocsAnswer */
  lookup: 'docs-window:lookup',
  /** () → package names with documentation, for the field's completion */
  names: 'docs-window:names',
  /** (name, index) → DocsContent */
  load: 'docs-window:load',
  /** (name) → the package's page on CTAN in the browser, on the user's click */
  ctan: 'docs-window:ctan',
  /** (url) → a link in a manual: the browser, after main asks */
  link: 'docs-window:link',
} as const;

/** Main → a documentation window. */
export const DOCS_WINDOW_EVENT = {
  /** (name) show this package (the window is reused) */
  show: 'docs-window:show',
  /** (command) a menu command: zoom, find, back and forward */
  command: 'docs-window:command',
  /** () the field wants the focus (Help → Package Documentation… again) */
  focusField: 'docs-window:focus-field',
} as const;

/** The menu commands a documentation window takes (main/menu.ts sends it these, as to a project window's preview). */
export const DOCS_COMMANDS = ['zoom-in', 'zoom-out', 'zoom-actual', 'zoom-fit-width', 'zoom-fit-page', 'find-preview', 'find-editor', 'go-back', 'go-forward'] as const;
export type DocsCommand = (typeof DOCS_COMMANDS)[number];

export interface DocsWindowState {
  /** The package to show first, or null for the field alone. */
  name: string | null;
  mac: boolean;
}

export interface DocsFileInfo {
  index: number;
  /** File name. */
  name: string;
  /** Its path in the TeX tree (`doc/latex/siunitx/siunitx.pdf`). */
  shown: string;
  kind: 'pdf' | 'text';
  details: string | null;
}

export type DocsAnswer =
  | { status: 'found'; name: string; package: string | null; files: DocsFileInfo[] }
  | { status: 'missing'; name: string; package: string | null; reason: MissingReason; distribution: DocDistribution; message: string; detail: string };

export type DocsContent =
  | { kind: 'pdf'; name: string; shown: string; bytes: Uint8Array; pages: Array<{ box: [number, number, number, number]; label: string }> }
  | { kind: 'text'; name: string; shown: string; text: string }
  | { kind: 'error'; message: string };

/** `window.docs` in docs.html (preload/docs-preload.ts). */
export interface DocsWindowApi {
  state(): Promise<DocsWindowState>;
  lookup(name: string): Promise<DocsAnswer>;
  names(): Promise<string[]>;
  load(name: string, index: number): Promise<DocsContent>;
  ctan(name: string): Promise<boolean>;
  link(url: string): Promise<'opened' | 'copied' | 'cancelled' | 'refused'>;
  onShow(listener: (name: string) => void): void;
  onCommand(listener: (command: DocsCommand) => void): void;
  onFocusField(listener: () => void): void;
}

/** What a project window's request led to. */
export type DocsOpened = 'shown' | 'missing' | 'refused';

/** The package's page on CTAN (opened only on the user's click). */
export function ctanPage(name: string): string {
  return `https://ctan.org/pkg/${encodeURIComponent(name.toLowerCase())}`;
}

const WHERE: Record<DocDistribution, string> = {
  texlive: 'TeX Live',
  miktex: 'MiKTeX',
  tree: 'the TeX tree TeXforge uses',
  builtin: 'TeXforge’s own TeX tree',
};

/** Why there is no documentation, and how to get it, in plain words. */
export function missingWords(a: { name: string; package: string | null; reason: MissingReason; distribution: DocDistribution }): { message: string; detail: string } {
  const pkg = a.package ?? a.name;
  const ctan = `Its page on CTAN has the manual too.`;
  switch (a.reason) {
    case 'builtin':
      return {
        message: 'No documentation: TeXforge is using its own TeX tree, which has none.',
        detail: `Install TeX Live (tug.org/texlive) or MiKTeX and TeXforge uses it, manuals included. ${ctan}`,
      };
    case 'no-doc-install':
      return {
        message: 'TeX Live was installed without its documentation.',
        detail: `To add it, run in a terminal: tlmgr option docfiles 1, then tlmgr install --reinstall ${pkg} (or the whole installation: tlmgr install --reinstall --all). ${ctan}`,
      };
    case 'files-missing':
      return a.distribution === 'miktex'
        ? { message: `The documentation of ‘${pkg}’ is not installed.`, detail: `Install the package ‘${pkg}’ in MiKTeX Console (Packages). ${ctan}` }
        : { message: `The documentation of ‘${pkg}’ is not on this computer.`, detail: `${WHERE[a.distribution]} lists it, but the files are not there. tlmgr install --reinstall ${pkg}, in a terminal, puts them back. ${ctan}` };
    case 'none-in-package':
      return { message: `‘${pkg}’ comes without documentation in ${WHERE[a.distribution]}.`, detail: ctan };
    case 'not-known':
      return { message: `No documentation found for ‘${a.name}’.`, detail: `${WHERE[a.distribution]} has no package of that name and no manual named after it. CTAN may know it.` };
  }
}
