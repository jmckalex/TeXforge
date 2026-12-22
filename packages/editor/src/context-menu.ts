/**
 * The editor's right click (docs/09 §7 "The context menu"): what is under the pointer, for the
 * one native menu main builds. A package or class name (package-docs.ts `packageAt`: its
 * documentation, its file read-only), a label or a citation key (key-sites.ts `keySiteAt`, Rename's own reading of
 * "the key at the cursor": Rename). The editor only says what it found; the host asks main for
 * the menu and does what is chosen. Nothing found: the click is left to the browser, as before.
 *
 * The spelling checker's menu on a misspelt word is its own (assist/spelling.ts) and comes first:
 * its handler is earlier in the extensions. It never meets this one, since the words in a key or
 * a package list are not checked.
 */

import type { EditorState, Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

import { keySiteAt, type KeyKind } from './key-sites.ts';
import { packageAtPos } from './package-docs.ts';

/** What a right click was on: a package name, a class name, a label (or a reference to one), a citation key. */
export interface ContextTarget {
  kind: 'package' | 'class' | KeyKind;
  /** The name, the label or the key, as written. */
  key: string;
  from: number;
  to: number;
}

/** What is at `pos` of a file's state (its name says TeX source or `.bib`), or null. */
export function contextTargetAt(state: EditorState, pos: number, file: string): ContextTarget | null {
  const pkg = packageAtPos(state, pos);
  if (pkg) return { kind: pkg.class ? 'class' : 'package', key: pkg.name, from: pkg.from, to: pkg.to };
  const site = keySiteAt(state.doc.toString(), pos, file);
  return site ? { kind: site.kind, key: site.key, from: site.from, to: site.to } : null;
}

/**
 * A right click on something `contextTargetAt` knows: `open` is told what (the host shows the
 * menu), and the browser's menu does not show. `place` puts the cursor where the click was, on
 * the key, for a command that reads the cursor (Rename); false if the text changed meanwhile.
 */
export function editorContextMenu(file: () => string | null, open: (target: ContextTarget, place: () => boolean) => void): Extension {
  return EditorView.domEventHandlers({
    contextmenu(event, view) {
      const name = file();
      const pos = name === null ? null : view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (name === null || pos === null) return false;
      const target = contextTargetAt(view.state, pos, name);
      if (!target) return false;
      event.preventDefault();
      const doc = view.state.doc;
      open(target, () => {
        if (file() !== name) return false;
        if (view.state.doc !== doc && view.state.sliceDoc(target.from, target.to) !== target.key) return false;
        view.dispatch({ selection: { anchor: Math.min(Math.max(pos, target.from), target.to) }, scrollIntoView: true });
        view.focus();
        return true;
      });
      return true;
    },
  });
}
