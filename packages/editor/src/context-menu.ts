/**
 * The editor's right click (docs/09 §7 "The context menu"): what is under the pointer, for the
 * one native menu main builds. A package or class name (package-docs.ts `packageAt`: its
 * documentation, its file read-only), a label or a citation key (key-sites.ts `keySiteAt`, Rename's own reading of
 * "the key at the cursor": Rename), a TikZ picture Edit Picture can open (picture-link.ts
 * `pictureToLink`, or the picture of an open window: Edit Picture, docs/22 §3.1), alone or with
 * one of the others (a label in a picture). The editor only says what it found; the host asks
 * main for the menu and does what is chosen. Nothing found: the click is left to the browser, as before.
 *
 * The spelling checker's menu on a misspelt word is its own (assist/spelling.ts) and comes first:
 * its handler is earlier in the extensions. It never meets this one, since the words in a key or
 * a package list are not checked.
 */

import type { EditorState, Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

import { BIB_FILE, keySiteAt, type KeyKind } from './key-sites.ts';
import { packageAtPos } from './package-docs.ts';
import { pictureEditing, pictureLinkAt, pictureToLink } from './picture-link.ts';
import { tableLinkAt, tableToLink } from './table-link.ts';
import { tableEditing } from './assist/table-host.ts';

/**
 * What a right click was on: a package name, a class name, a label (or a reference to one), a
 * citation key; or (`picture`) a TikZ picture and nothing else, its range `from`..`to` and `key` ''.
 */
export interface ContextTarget {
  kind: 'package' | 'class' | KeyKind | 'picture' | 'table';
  /** The name, the label or the key, as written ('' for a picture). */
  key: string;
  from: number;
  to: number;
  /** The click is also inside a picture Edit Picture can open (a label in a picture): the menu offers it too. */
  picture?: true;
  /** The click is also inside a table Edit Table can open: the menu offers it too. */
  table?: true;
}

/** The table Edit Table would open with the cursor at `pos` (table-link.ts `tableToLink`, or the table of a window open now); its range, or null (always, while the table editor is off). */
export function contextTableAt(state: EditorState, pos: number, file: string): { from: number; to: number } | null {
  if (!tableEditing() || BIB_FILE.test(file)) return null;
  const linked = tableLinkAt(state, pos);
  if (linked && linked.to > linked.from) return { from: linked.from, to: linked.to };
  const found = tableToLink(state.doc.toString(), pos);
  return 'error' in found ? null : { from: found.from, to: found.to };
}

/**
 * The picture Edit Picture would open with the cursor at `pos` of a TeX file's state: one it can
 * edit (`pictureToLink`), or the picture of a window open now (its link); its range, or null
 * (always, while the picture editor is off: `setPictureEditing`).
 */
export function contextPictureAt(state: EditorState, pos: number, file: string): { from: number; to: number } | null {
  if (!pictureEditing() || BIB_FILE.test(file)) return null;
  const linked = pictureLinkAt(state, pos);
  if (linked && linked.to > linked.from) return { from: linked.from, to: linked.to };
  const found = pictureToLink(state.doc.toString(), pos);
  return 'error' in found ? null : { from: found.from, to: found.to };
}

/** What is at `pos` of a file's state (its name says TeX source or `.bib`), or null. */
export function contextTargetAt(state: EditorState, pos: number, file: string): ContextTarget | null {
  const pkg = packageAtPos(state, pos);
  if (pkg) return { kind: pkg.class ? 'class' : 'package', key: pkg.name, from: pkg.from, to: pkg.to };
  const site = keySiteAt(state.doc.toString(), pos, file);
  return site ? { kind: site.kind, key: site.key, from: site.from, to: site.to } : null;
}

/**
 * A right click on something `contextTargetAt` or `contextPictureAt` knows: `open` is told what
 * (the host shows the menu), and the browser's menu does not show. `place` puts the cursor where
 * the click was, on the key (or in the picture), for a command that reads the cursor (Rename,
 * Edit Picture); false if the text changed meanwhile.
 */
export function editorContextMenu(file: () => string | null, open: (target: ContextTarget, place: () => boolean) => void): Extension {
  return EditorView.domEventHandlers({
    contextmenu(event, view) {
      const name = file();
      const pos = name === null ? null : view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (name === null || pos === null) return false;
      const key = contextTargetAt(view.state, pos, name);
      const picture = contextPictureAt(view.state, pos, name);
      const table = contextTableAt(view.state, pos, name);
      if (!key && !picture && !table) return false;
      const also = { ...(picture && key ? { picture: true as const } : {}), ...(table && (key || picture) ? { table: true as const } : {}) };
      const target: ContextTarget = key ? { ...key, ...also } : picture ? { kind: 'picture', key: '', from: picture.from, to: picture.to, ...also } : { kind: 'table', key: '', from: table!.from, to: table!.to };
      event.preventDefault();
      const doc = view.state.doc;
      const text = view.state.sliceDoc(target.from, target.to);
      open(target, () => {
        if (file() !== name) return false;
        if (view.state.doc !== doc && view.state.sliceDoc(target.from, target.to) !== (target.kind === 'picture' || target.kind === 'table' ? text : target.key)) return false;
        view.dispatch({ selection: { anchor: Math.min(Math.max(pos, target.from), target.to) }, scrollIntoView: true });
        view.focus();
        return true;
      });
      return true;
    },
  });
}
