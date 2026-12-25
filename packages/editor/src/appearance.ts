/**
 * The editor in the window's appearance, light or dark (docs/09 §6). CodeMirror draws in dark
 * only when a state says so (`EditorView.darkTheme`): the TeX colours for dark
 * (`texHighlightStyleDark`, latex.ts), the Snippets page's (snippets/file-editor.ts), and
 * CodeMirror's own dark rules (the cursor, the selection, search matches). The page's appearance
 * is the app's choice on its root element (`data-theme`: `light`, `dark`, or `system`), else the
 * system's, as the stylesheet reads it (app renderer/styles.css); `followAppearance` keeps each
 * state in step, at once when the appearance changes, and when a state made earlier is shown.
 * A colour theme sets `data-theme` to its own kind, and its colours reach the editor through
 * custom properties (theme-colors.ts).
 */

import { Compartment, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view';

import { themeColors } from './theme-colors.ts';

const appearance = new Compartment();

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Whether `doc` shows the dark appearance: its root's `data-theme` when it names one, else the system's. */
export function pageIsDark(doc: Document | null = typeof document === 'undefined' ? null : document): boolean {
  if (!doc) return false;
  const chosen = doc.documentElement?.dataset['theme'];
  if (chosen === 'dark') return true;
  if (chosen === 'light') return false;
  return doc.defaultView?.matchMedia?.(DARK_QUERY).matches ?? false;
}

class Follow implements PluginValue {
  readonly #view: EditorView;
  readonly #media: MediaQueryList | null;
  readonly #observer: MutationObserver | null;
  #gone = false;

  constructor(view: EditorView) {
    this.#view = view;
    const doc = view.dom.ownerDocument;
    this.#media = doc.defaultView?.matchMedia?.(DARK_QUERY) ?? null;
    this.#media?.addEventListener('change', this.#sync);
    const Observer = doc.defaultView?.MutationObserver;
    this.#observer = Observer ? new Observer(this.#sync) : null;
    this.#observer?.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    // a state made before the appearance changed, shown now (setState makes the plugin again):
    // put right before the next paint, outside this update
    queueMicrotask(this.#sync);
  }

  readonly #sync = (): void => {
    if (this.#gone) return;
    const dark = pageIsDark(this.#view.dom.ownerDocument);
    if (this.#view.state.facet(EditorView.darkTheme) !== dark) this.#view.dispatch({ effects: appearance.reconfigure(EditorView.darkTheme.of(dark)) });
  };

  destroy(): void {
    this.#gone = true;
    this.#media?.removeEventListener('change', this.#sync);
    this.#observer?.disconnect();
  }
}

/**
 * CodeMirror's own dark selection (`#233` focused, `#222` not) is darker than the app's dark
 * pane: the app's accent over the pane instead, as the light selection stands out from white.
 * Its dark search matches are cyan and magenta: the light ones' yellow and orange instead, deeper,
 * under light text (a class more than the search's own rules, which come later).
 */
const darkTheme = EditorView.baseTheme({
  '&dark .cm-selectionBackground': { background: 'var(--ed-selection-inactive, color-mix(in srgb, var(--fg, #e6e6e6) 16%, var(--bg-pane, #26272b)))' },
  '&dark.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { background: 'var(--ed-selection, color-mix(in srgb, var(--accent, #6ea0ff) 38%, var(--bg-pane, #26272b)))' },
  '&dark .cm-line .cm-searchMatch': { backgroundColor: 'var(--ed-search-match, #ffff0040)' },
  '&dark .cm-line .cm-searchMatch-selected': { backgroundColor: 'var(--ed-search-match-selected, #ff6a0070)' },
});

/**
 * The state follows the page's appearance: dark when the page is (`pageIsDark`), from the
 * start and whenever it changes. In every editor of the app (the main one, the Snippets page's),
 * and first among a state's extensions, so that its colours win over CodeMirror's packages'.
 */
export function followAppearance(): Extension {
  return [appearance.of(EditorView.darkTheme.of(pageIsDark())), ViewPlugin.define((view) => new Follow(view)), darkTheme, themeColors];
}
