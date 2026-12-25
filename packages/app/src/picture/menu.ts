/**
 * The page's side of the picture window's own menu (docs/22 §8, "Named styles UI and the window's
 * menu, as built"; main/picture-menu.ts, shared/picture-menu-api.ts): what the menu shows, from the
 * window's state (main builds the menu from it), and what a command does where the focus is.
 *
 * A command comes from a menu item, or from one of the window's keys (main reads them before the
 * page). By key, as before the menu: with the focus in the source pane ⌘] and ⌘[ indent its lines,
 * and ⌘D, ⌘G, ⇧⌘G, ⇧⌘] and ⇧⌘[ do nothing there; elsewhere they act on the selected items. From the
 * menu they act on the selected items wherever the focus is. Select All and Delete act on the text
 * field or the source pane with the focus, else on the items.
 */

import type { PictureCommand, PictureMenuState } from '../shared/picture-menu-api.ts';

/** What the menu's state is made from. */
export interface MenuFacts {
  /** Edits not applied (the text, or preamble work). */
  dirty: boolean;
  /** The picture is no longer in the paper. */
  gone: boolean;
  undo: boolean;
  redo: boolean;
  /** The selected items: how many, and the one's kind when one. */
  count: number;
  scope: boolean;
  /** The canvas shows the source pane's text (Align, Distribute and Clip need TeX's places). */
  current: boolean;
  unclip: boolean;
  makeStyle: boolean;
  makeRepeat: boolean;
  unroll: boolean;
  grid: boolean;
  snapGrid: boolean;
  snapPoints: boolean;
  guides: boolean;
  hints: boolean;
  folded: boolean;
}

export function menuState(f: MenuFacts): PictureMenuState {
  return {
    apply: f.dirty && !f.gone,
    revert: f.dirty,
    figure: !f.gone,
    undo: f.undo,
    redo: f.redo,
    selection: f.count > 0,
    one: f.count === 1,
    align: f.current && f.count >= 2,
    distribute: f.current && f.count >= 3,
    scope: f.count === 1 && f.scope,
    unclip: f.count === 1 && f.unclip,
    makeStyle: f.makeStyle,
    makeRepeat: f.makeRepeat,
    unroll: f.unroll,
    grid: f.grid,
    snapGrid: f.snapGrid,
    snapPoints: f.snapPoints,
    guides: f.guides,
    hints: f.hints,
    folded: f.folded,
  };
}

/** Where the focus is: the source pane, a text field of the window (the Inspector's, a notice's), or elsewhere (the canvas, the lists). */
export type Focus = 'source' | 'field' | 'other';

/** What a command does, where the focus is. */
export type CommandAction = PictureCommand | 'indent-more' | 'indent-less' | 'source-select-all' | 'field-select-all' | 'source-delete' | 'field-delete' | null;

/** The keys that leave the source pane alone (by key, with the focus there). */
const NOT_IN_SOURCE: ReadonlySet<PictureCommand> = new Set(['duplicate', 'group', 'ungroup', 'front', 'back']);

export function commandAction(c: PictureCommand, byKey: boolean, focus: Focus): CommandAction {
  if (c === 'select-all') return focus === 'source' ? 'source-select-all' : focus === 'field' ? 'field-select-all' : 'select-all';
  if (c === 'delete') return focus === 'source' ? 'source-delete' : focus === 'field' ? 'field-delete' : 'delete';
  if (byKey && focus === 'source') {
    if (c === 'forward') return 'indent-more';
    if (c === 'backward') return 'indent-less';
    if (NOT_IN_SOURCE.has(c)) return null;
  }
  return c;
}
