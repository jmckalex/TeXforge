/**
 * A picture window's own menu (docs/22 §3.1, §8 "Named styles UI and the window's menu, as built";
 * main/picture-menu.ts, src/picture/menu.ts): while a picture window has the focus the application
 * menu is the window's (on Windows and Linux the window has its own menu bar with the same items).
 * Main builds it from what the window says about itself (`PictureMenuState`: which items are
 * enabled or checked, booleans only) and sends the item chosen to the window's page as a command
 * from a fixed list (`PICTURE_COMMANDS`). The window's keys (`pictureKey`) are the items' keys.
 */

import { PICTURE_KEYS, type PictureKey } from './picture-api.ts';

/** What a picture window's menu item asks of its page (the keys' own commands among them). */
export type PictureCommand =
  | PictureKey
  | 'revert'
  | 'save-figure'
  | 'delete'
  | 'select-all'
  | 'align-left'
  | 'align-hcenter'
  | 'align-right'
  | 'align-top'
  | 'align-vcenter'
  | 'align-bottom'
  | 'distribute-x'
  | 'distribute-y'
  | 'layer-back'
  | 'layer-front'
  | 'clip-rectangle'
  | 'clip-ellipse'
  | 'clip-remove'
  | 'make-style'
  | 'make-repeat'
  | 'unroll'
  | 'zoom-actual'
  | 'grid'
  | 'snap-grid'
  | 'snap-points'
  | 'guides'
  | 'hints'
  | 'fold-inspector';

export const PICTURE_COMMANDS: readonly PictureCommand[] = [
  ...PICTURE_KEYS,
  'revert', 'save-figure', 'delete', 'select-all',
  'align-left', 'align-hcenter', 'align-right', 'align-top', 'align-vcenter', 'align-bottom', 'distribute-x', 'distribute-y',
  'layer-back', 'layer-front', 'clip-rectangle', 'clip-ellipse', 'clip-remove', 'make-style', 'make-repeat', 'unroll',
  'zoom-actual', 'grid', 'snap-grid', 'snap-points', 'guides', 'hints', 'fold-inspector',
];

/** What the window's menu shows: each item's enabled (or checked) state, from the window's selection and view. */
export interface PictureMenuState {
  /** Apply (edits not applied, the picture still in the paper). */
  apply: boolean;
  /** Revert (edits not applied). */
  revert: boolean;
  /** Save as Figure File… (the picture still in the paper). */
  figure: boolean;
  undo: boolean;
  redo: boolean;
  /** Something selected: Delete, Duplicate, Group, Clip. */
  selection: boolean;
  /** One item selected: the order and the layers. */
  one: boolean;
  /** Two or more selected, the canvas showing the source pane's text: Align. */
  align: boolean;
  /** Three or more: Distribute. */
  distribute: boolean;
  /** A scope selected: Ungroup. */
  scope: boolean;
  /** A clip, or a scope with one, selected: Remove Clip. */
  unclip: boolean;
  /** Make Style from Selection… (a selected item takes options). */
  makeStyle: boolean;
  /** Make Repeat (one statement with plain points). */
  makeRepeat: boolean;
  /** Unroll (a `\foreach` selected). */
  unroll: boolean;
  /** View → Grid, Snap to Grid, Snap to Points, Smart Guides, Hints: checked. */
  grid: boolean;
  snapGrid: boolean;
  snapPoints: boolean;
  guides: boolean;
  hints: boolean;
  /** The Inspector folded away: checked. */
  folded: boolean;
}

export const PICTURE_MENU_KEYS: ReadonlyArray<keyof PictureMenuState> = [
  'apply', 'revert', 'figure', 'undo', 'redo', 'selection', 'one', 'align', 'distribute', 'scope', 'unclip', 'makeStyle', 'makeRepeat', 'unroll', 'grid', 'snapGrid', 'snapPoints', 'guides', 'hints', 'folded',
];

/** The state before the window says anything: nothing to do yet, the view's defaults. */
export const PICTURE_MENU_START: PictureMenuState = {
  apply: false, revert: false, figure: false, undo: false, redo: false, selection: false, one: false, align: false, distribute: false, scope: false, unclip: false, makeStyle: false, makeRepeat: false, unroll: false,
  grid: false, snapGrid: true, snapPoints: true, guides: true, hints: true, folded: false,
};

/** A menu state from a picture window, checked: exactly the keys of `PictureMenuState`, each a boolean; else null. */
export function checkMenuState(x: unknown): PictureMenuState | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.length !== PICTURE_MENU_KEYS.length || !PICTURE_MENU_KEYS.every((k) => typeof r[k] === 'boolean')) return null;
  return Object.fromEntries(PICTURE_MENU_KEYS.map((k) => [k, r[k] as boolean])) as unknown as PictureMenuState;
}

/** Whether a value is one of the commands (the preload passes nothing else to the page). */
export const isPictureCommand = (x: unknown): x is PictureCommand => typeof x === 'string' && (PICTURE_COMMANDS as readonly string[]).includes(x);
