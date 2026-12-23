/**
 * The side bars' panels (docs/11 §5 "Panels"): six panels, four places (the left or the right side
 * bar, top or bottom), what a choice, a showing and a move change in `ui`, and which side bars,
 * places and panels are seen. Pure: main (settings.json, the View menu, the tabs' menu) and the
 * window (side-bars.ts, shell.ts) use it, so that both answer the same.
 *
 * `ui` holds the place of each panel (`panelPlaces`), the panel in front in each place (the left
 * side bar's top one as `sidebarTab`, so that the version before this one shows the same tab; the
 * others as `frontPanels`) and whether AI covers the panel in front in its place (`aiInFront`).
 * AI is kept apart so that the panel it covers comes back when AI is switched off.
 */

import { AI_BAR_WIDTH, SIDEBAR_WIDTH, type RendererSettings, type SidebarTab } from './api.ts';

export type PanelId = SidebarTab | 'ai';
export type Side = 'left' | 'right';
export type Place = 'left-top' | 'left-bottom' | 'right-top' | 'right-bottom';
/** A place whose panel in front is kept in `ui.frontPanels`. */
export type FrontPlace = Exclude<Place, 'left-top'>;

/** The panels, in the order of their tabs wherever they are. */
export const PANELS: readonly PanelId[] = ['files', 'outline', 'problems', 'search', 'notes', 'ai'];
export const PLACES: readonly Place[] = ['left-top', 'left-bottom', 'right-top', 'right-bottom'];
export const FRONT_PLACES: readonly FrontPlace[] = ['left-bottom', 'right-top', 'right-bottom'];

export const PANEL_TITLES: Readonly<Record<PanelId, string>> = { files: 'Files', outline: 'Outline', problems: 'Problems', search: 'Search', notes: 'Notes', ai: 'AI' };
/** A place as the menus and the drag's targets name it. */
export const PLACE_TITLES: Readonly<Record<Place, string>> = { 'left-top': 'Left Side Bar, Top', 'left-bottom': 'Left Side Bar, Bottom', 'right-top': 'Right Side Bar, Top', 'right-bottom': 'Right Side Bar, Bottom' };
/** A place in a sentence: 'right side bar, top'. */
export const placeWords = (place: Place): string => PLACE_TITLES[place].toLowerCase();
/** A place's tab row, for VoiceOver: 'Right side bar, top'. */
export const placeName = (place: Place): string => placeWords(place).replace(/^./, (c) => c.toUpperCase());

/** Where everything is at first, as before the panels could be moved. */
export const DEFAULT_PLACES: Readonly<Record<PanelId, Place>> = { files: 'left-top', outline: 'left-top', problems: 'left-top', search: 'left-top', notes: 'left-top', ai: 'right-top' };
/** The bounds of the top place's share of a side bar's height (`ui.sidebarSplit`, `ui.rightSidebarSplit`). */
export const ROWS_SHARE = { min: 0.05, max: 0.95, default: 0.5 } as const;
/** What each of a side bar's two places keeps, in px, where there is room. */
export const ROW_MIN_PX = 100;

/** The part of `ui` that says where the panels are and which are seen. */
export type PanelUi = Pick<RendererSettings['ui'], 'sidebar' | 'rightSidebar' | 'sidebarTab' | 'aiBar' | 'panelPlaces' | 'frontPanels' | 'aiInFront'>;
type Widths = Pick<RendererSettings['ui'], 'sidebarWidth' | 'aiBarWidth'>;

export const sideOf = (place: Place): Side => (place.startsWith('left') ? 'left' : 'right');

/** AI is switched off: it has no tab and no place to be seen. */
const off = (ui: PanelUi, panel: PanelId): boolean => panel === 'ai' && !ui.aiBar;

/** The panels of a place, in their order (AI only while it is on). */
export function panelsAt(ui: PanelUi, place: Place): PanelId[] {
  return PANELS.filter((p) => ui.panelPlaces[p] === place && !off(ui, p));
}

/** The panel in front in a place, or null for a place without one. */
export function frontAt(ui: PanelUi, place: Place): PanelId | null {
  const here = panelsAt(ui, place);
  if (ui.aiInFront && here.includes('ai')) return 'ai';
  const kept = place === 'left-top' ? ui.sidebarTab : ui.frontPanels[place];
  return kept !== undefined && here.includes(kept) ? kept : (here[0] ?? null);
}

export function hasPanels(ui: PanelUi, side: Side): boolean {
  return PANELS.some((p) => sideOf(ui.panelPlaces[p]) === side && !off(ui, p));
}

/** A side bar is shown (in a window with a project) when it has a panel and is not switched away. */
export function sideSeen(ui: PanelUi, side: Side): boolean {
  return (side === 'left' ? ui.sidebar : ui.rightSidebar) && hasPanels(ui, side);
}

/** The panel is in front in a side bar that is shown. */
export function panelSeen(ui: PanelUi, panel: PanelId): boolean {
  const place = ui.panelPlaces[panel];
  return frontAt(ui, place) === panel && sideSeen(ui, sideOf(place));
}

// ---------------------------------------------------------------- changes (each a part of `ui`)

const opened = (side: Side): Partial<PanelUi> => (side === 'left' ? { sidebar: true } : { rightSidebar: true });

/** A click on its tab: the panel in front in its place. */
export function choosePanel(ui: PanelUi, panel: PanelId): Partial<PanelUi> {
  if (panel === 'ai') return { aiInFront: true };
  const place = ui.panelPlaces[panel];
  const front: Partial<PanelUi> = place === 'left-top' ? { sidebarTab: panel } : { frontPanels: { ...ui.frontPanels, [place]: panel } };
  return ui.panelPlaces.ai === place ? { ...front, aiInFront: false } : front;
}

/** Show a panel where it is: in front, its side bar open; AI is switched on. */
export function showPanel(ui: PanelUi, panel: PanelId): Partial<PanelUi> {
  return { ...choosePanel(ui, panel), ...opened(sideOf(ui.panelPlaces[panel])), ...(panel === 'ai' ? { aiBar: true } : {}) };
}

/**
 * Move a panel: in its new place, in front there, that side bar open; AI is switched on. Nothing
 * changes for the place where it is already, unless AI is off and so switched on.
 */
export function movePanel(ui: PanelUi, panel: PanelId, place: Place): Partial<PanelUi> {
  if (ui.panelPlaces[panel] === place && !off(ui, panel)) return {};
  const panelPlaces = { ...ui.panelPlaces, [panel]: place };
  return { panelPlaces, ...showPanel({ ...ui, panelPlaces }, panel) };
}

/** View → AI Side Bar: switched off if it is seen, else switched on and shown. */
export function toggleAi(ui: PanelUi): Partial<PanelUi> {
  return panelSeen(ui, 'ai') ? { aiBar: false } : showPanel(ui, 'ai');
}

/** View → Toggle Left (or Right) Side Bar; nothing for a side bar without a panel. */
export function toggleSide(ui: PanelUi, side: Side): Partial<PanelUi> {
  if (!hasPanels(ui, side)) return {};
  return side === 'left' ? { sidebar: !ui.sidebar } : { rightSidebar: !ui.rightSidebar };
}

/** Put All Panels Back: the places of the first day, the side bars they go to open; AI stays off if it was. */
export function putPanelsBack(ui: PanelUi): Partial<PanelUi> {
  const moved = PANELS.filter((p) => ui.panelPlaces[p] !== DEFAULT_PLACES[p]);
  if (moved.length === 0) return {};
  return Object.assign({ panelPlaces: { ...DEFAULT_PLACES } }, ...moved.filter((p) => !off(ui, p)).map((p) => opened(sideOf(DEFAULT_PLACES[p]))));
}

// ---------------------------------------------------------------- sizes

/** Whether AI is on and in this side bar. */
export const aiIn = (ui: PanelUi, side: Side): boolean => ui.aiBar && sideOf(ui.panelPlaces.ai) === side;

/** The bounds and the default of a side bar's width; with AI in it, never narrower than the AI side bar. */
export function sideWidthLimits(ui: PanelUi, side: Side): { min: number; max: number; default: number } {
  if (side === 'right') return { ...AI_BAR_WIDTH };
  return { ...SIDEBAR_WIDTH, min: aiIn(ui, 'left') ? AI_BAR_WIDTH.min : SIDEBAR_WIDTH.min };
}

/** The width a side bar is shown at (the saved width of the left one is not changed by AI in it). */
export function sideWidth(ui: PanelUi & Widths, side: Side): number {
  if (side === 'right') return ui.aiBarWidth ?? AI_BAR_WIDTH.default;
  return Math.max(ui.sidebarWidth ?? SIDEBAR_WIDTH.default, aiIn(ui, 'left') ? AI_BAR_WIDTH.min : 0);
}

/**
 * The top place's share of a side bar `height` px high, so that both places keep `ROW_MIN_PX`;
 * null where the side bar is too low for that, and there is nothing to choose.
 */
export function rowsShare(share: number, height: number): number | null {
  if (height < 2 * ROW_MIN_PX) return null;
  const min = Math.max(ROWS_SHARE.min, ROW_MIN_PX / height);
  return Math.min(1 - min, Math.max(min, share));
}
