/**
 * The side bars of a window (docs/11 §5 "Panels"): four places (the left or the right side bar, top
 * or bottom), each with a row of tabs and their panels; the divider between a side bar's two places;
 * the side bars' edges; and a tab dragged to another place. Sidebar (sidebar.ts) owns what is in its
 * five panels and the AI dock (ai/dock.ts) what is in the AI panel: their elements are only moved
 * here, never made again, so that what is typed, scrolled and open in them stays. Which panel is
 * where, and which is in front, is `ui` (shared/panels.ts), which main keeps in settings.json.
 */

import { AI_BAR_WIDTH, SIDEBAR_WIDTH, type PanelMenuChoice, type PanelMenuTarget, type RendererSettings, type SidebarTab } from '../shared/api.ts';
import {
  aiIn,
  choosePanel,
  frontAt,
  movePanel,
  PANEL_TITLES,
  panelSeen,
  PANELS,
  panelsAt,
  PLACE_TITLES,
  placeName,
  PLACES,
  placeWords,
  putPanelsBack,
  ROWS_SHARE,
  rowsShare,
  showPanel,
  sideSeen,
  sideWidth,
  sideWidthLimits,
  toggleSide,
  type PanelId,
  type Place,
  type Side,
} from '../shared/panels.ts';
import { h } from './dom.ts';

/** A tab is dragged once the pointer has gone this far from where it was pressed. */
const DRAG_PX = 5;
/** The arrow keys' step on the edges and the dividers. */
const STEP_PX = 10;
const SIDES: readonly Side[] = ['left', 'right'];

/** Where a scrolled element was: at its end, or with something at the top of its view. */
interface Scrolled {
  top: number;
  left: number;
  end: boolean;
  /** What was at the top of the view, how much of it was above the view, and its height then. */
  at: { node: Element; above: number; height: number } | null;
}

function scrolledAt(box: Element): Scrolled {
  const { scrollTop: top, scrollLeft: left } = box;
  const end = top > 0 && box.scrollHeight - top - box.clientHeight <= 4;
  if (end || top === 0) return { top, left, end, at: null };
  const view = box.getBoundingClientRect().top;
  let node = box;
  for (;;) {
    const next = [...node.children].find((c) => c.getBoundingClientRect().bottom > view + 1);
    if (!next) break;
    node = next;
    if (node.getBoundingClientRect().top >= view) break;
  }
  const r = node.getBoundingClientRect();
  return { top, left, end, at: node === box ? null : { node, above: view - r.top, height: r.height } };
}

/**
 * Put it back. The element may be narrower or lower now, its text wrapped anew: the end stays in view
 * if it was, so that an answer arriving is followed still; else what was being read does.
 */
function scrollBack(box: Element, was: Scrolled): void {
  box.scrollLeft = was.left;
  box.scrollTop = was.end ? box.scrollHeight : was.top;
  if (!was.at || !box.contains(was.at.node)) return;
  const r = was.at.node.getBoundingClientRect();
  const above = was.at.above > 0 && was.at.height > 0 ? (was.at.above / was.at.height) * r.height : was.at.above;
  box.scrollTop += above - (box.getBoundingClientRect().top - r.top);
}

/** A panel: its tab and what is under it. */
export interface PanelParts {
  tab: HTMLButtonElement;
  panel: HTMLElement;
}

/** What the side bars need of the window. */
export interface SideBarsWindow {
  workspace: HTMLElement;
  /** `.app`: marked while something is dragged, and where the drag's targets are drawn. */
  app: HTMLElement;
  ui(): RendererSettings['ui'];
  /** A change of `ui` made here: applied at once, and saved unless more of a drag is coming. */
  setUi(patch: Partial<RendererSettings['ui']>, save: boolean): void;
  hasProject(): boolean;
  /** The panels but the AI's, which are Sidebar's. */
  parts(panel: SidebarTab): PanelParts;
  /** Run `change`, keeping a name that is being typed in the file list (Sidebar). */
  keeping(change: () => void): void;
  /** The AI panel is moved or no longer seen: its model menu closes. */
  aiMoved(): void;
  menu(target: PanelMenuTarget): Promise<PanelMenuChoice | null>;
  /** Said once, in the status bar. */
  say(words: string): void;
}

interface PlaceElements {
  root: HTMLElement;
  tabs: HTMLElement;
  body: HTMLElement;
}

/** A drag of a tab: the four places drawn as targets. */
interface Drag {
  layer: HTMLElement;
  tab: HTMLElement;
  targets: Array<{ place: Place; element: HTMLElement; rect: DOMRect }>;
}

export class SideBars {
  /** The AI panel: the AI dock puts its side bar in here. */
  readonly aiPanel = h('div', { class: 'sb-panel sb-panel-ai', role: 'tabpanel', 'aria-label': PANEL_TITLES.ai, 'data-testid': 'sidebar-ai' });
  readonly #win: SideBarsWindow;
  readonly #parts = new Map<PanelId, PanelParts>();
  readonly #places = {} as Record<Place, PlaceElements>;
  readonly #bars: Record<Side, HTMLElement>;
  readonly #edges: Record<Side, HTMLElement>;
  readonly #dividers: Record<Side, HTMLElement>;
  /** What is arranged now: nothing is moved while it stays the same. */
  #arranged = '';
  /** Each scrolled element's place, to put back after it was moved or hidden. */
  readonly #scrolls = new WeakMap<Element, Scrolled>();
  /** What had the keyboard when it was hidden. */
  #parked: HTMLElement | null = null;
  #drag: Drag | null = null;
  /** The pointer's last press became a drag: the click that may follow it is not one. */
  #dragged = false;

  /** The side bars are put on both sides of `column`, which is in the workspace. */
  constructor(win: SideBarsWindow, column: HTMLElement) {
    this.#win = win;
    for (const id of PANELS) {
      const parts = id === 'ai' ? { tab: h('button', { class: 'sb-tab', role: 'tab', 'data-testid': 'sidebar-tab-ai' }, PANEL_TITLES.ai), panel: this.aiPanel } : win.parts(id);
      this.#parts.set(id, parts);
      this.#wireTab(id, parts.tab);
    }
    for (const place of PLACES) {
      const tabs = h('div', { class: 'sb-tabs', role: 'tablist', 'aria-label': placeName(place) });
      const body = h('div', { class: 'sb-body' });
      this.#places[place] = { root: h('div', { class: 'sb-place', 'data-testid': `side-place-${place}` }, body), tabs, body };
    }
    const divider = (side: Side): HTMLElement =>
      h('div', { class: 'sb-divider', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': `Height of the top of the ${side} side bar`, tabindex: 0, 'data-testid': `side-divider-${side}` });
    this.#dividers = { left: divider('left'), right: divider('right') };
    const bar = (side: Side, testId: string): HTMLElement =>
      h('aside', { class: side === 'left' ? 'sidebar' : 'sidebar side-right', 'aria-label': side === 'left' ? 'Left side bar' : 'Right side bar', 'data-testid': testId }, this.#places[`${side}-top`].root, this.#dividers[side], this.#places[`${side}-bottom`].root);
    this.#bars = { left: bar('left', 'sidebar'), right: bar('right', 'right-sidebar') };
    this.#edges = {
      left: h('div', { class: 'sidebar-edge', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Left side bar width', tabindex: 0, 'data-testid': 'sidebar-edge' }),
      right: h('div', { class: 'sidebar-edge ai-edge', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Right side bar width', tabindex: 0, 'data-testid': 'ai-edge' }),
    };
    column.before(this.#bars.left, this.#edges.left);
    column.after(this.#edges.right, this.#bars.right);
    for (const side of SIDES) {
      this.#wireEdge(side);
      this.#wireDivider(side);
      this.#bars[side].addEventListener(
        'scroll',
        (e) => {
          const el = e.target as HTMLElement;
          if (el.checkVisibility()) this.#scrolls.set(el, { top: el.scrollTop, left: el.scrollLeft, end: false, at: null });
        },
        { capture: true, passive: true },
      );
    }
    // the AI bar's input takes fewer lines in a low panel (ai.css)
    new ResizeObserver(([entry]) => {
      const height = Math.round(entry!.contentRect.height);
      // (0 while it is hidden: the height it had stays)
      if (height > 0) this.aiPanel.style.setProperty('--ai-height', `${height}px`);
    }).observe(this.aiPanel);
  }

  /** Everything where `ui` says, at the widths and heights it says. */
  layout(): void {
    const ui = this.#win.ui();
    const project = this.#win.hasProject();
    const key = JSON.stringify([PLACES.map((p) => [panelsAt(ui, p), frontAt(ui, p)]), PANELS.map((p) => ui.panelPlaces[p]), project && sideSeen(ui, 'left'), project && sideSeen(ui, 'right')]);
    if (key !== this.#arranged) {
      this.#arranged = key;
      this.#arrange(ui, project);
    }
    this.#sizes(ui);
  }

  /** No project is open: no side bar. */
  hide(): void {
    for (const side of SIDES) this.#bars[side].hidden = this.#edges[side].hidden = true;
    this.#arranged = '';
  }

  // ---------------------------------------------------------------- what moves and shows panels

  /** Show a panel where it is, in front, its side bar open (View → Files, Find in Project, …). */
  show(panel: PanelId): void {
    const ui = this.#win.ui();
    if (!panelSeen(ui, panel)) this.#win.setUi(showPanel(ui, panel), true);
  }

  /** View → Toggle Left (or Right) Side Bar. */
  toggle(side: Side): void {
    const change = toggleSide(this.#win.ui(), side);
    if (Object.keys(change).length > 0) this.#win.setUi(change, true);
  }

  move(panel: PanelId, place: Place): void {
    const ui = this.#win.ui();
    const change = movePanel(ui, panel, place);
    if (Object.keys(change).length === 0) return;
    this.#win.setUi(change, true);
    if (ui.panelPlaces[panel] !== place) this.#win.say(`${PANEL_TITLES[panel]} moved to the ${placeWords(place)}`);
  }

  putBack(): void {
    const change = putPanelsBack(this.#win.ui());
    if (Object.keys(change).length === 0) return;
    this.#win.setUi(change, true);
    this.#win.say('All panels moved back to where they were at first');
  }

  async #menu(panel: PanelId): Promise<void> {
    const choice = await this.#win.menu({ panel, place: this.#win.ui().panelPlaces[panel] });
    if (choice === 'back') this.putBack();
    else if (choice) this.move(panel, choice);
  }

  // ---------------------------------------------------------------- arranging

  #split(ui: RendererSettings['ui'], side: Side): boolean {
    return panelsAt(ui, `${side}-top`).length > 0 && panelsAt(ui, `${side}-bottom`).length > 0;
  }

  /** Put each tab and panel in its place. What is moved or hidden keeps its scroll place and the keyboard. */
  #arrange(ui: RendererSettings['ui'], project: boolean): void {
    this.#keepScrolls();
    const active = document.activeElement as HTMLElement | null;
    const inside = active && SIDES.some((s) => this.#bars[s].contains(active)) ? active : null;
    const caret = inside instanceof HTMLInputElement || inside instanceof HTMLTextAreaElement ? ([inside.selectionStart, inside.selectionEnd, inside.selectionDirection] as const) : null;
    this.#win.keeping(() => {
      // left here, under `keeping`: an element moved or hidden would lose the keyboard anyway
      inside?.blur();
      for (const place of PLACES) {
        const { root, tabs } = this.#places[place];
        const panels = panelsAt(ui, place);
        panels.forEach((p, i) => {
          const { tab } = this.#parts.get(p)!;
          if (tabs.children[i] !== tab) tabs.insertBefore(tab, tabs.children[i] ?? null);
        });
        while (tabs.children.length > panels.length) tabs.lastElementChild!.remove();
        if (panels.length === 0) tabs.remove();
        else if (tabs.parentElement !== root) root.prepend(tabs);
        root.hidden = panels.length === 0;
      }
      for (const id of PANELS) {
        const { tab, panel } = this.#parts.get(id)!;
        const place = ui.panelPlaces[id];
        const front = frontAt(ui, place) === id;
        const moved = panel.parentElement !== this.#places[place].body;
        if (id === 'ai' && (moved || !project || !panelSeen(ui, 'ai'))) this.#win.aiMoved();
        if (moved) this.#places[place].body.append(panel);
        panel.hidden = !front;
        tab.setAttribute('aria-selected', String(front));
      }
      for (const side of SIDES) {
        const split = this.#split(ui, side);
        this.#bars[side].hidden = this.#edges[side].hidden = !project || !sideSeen(ui, side);
        this.#bars[side].classList.toggle('split', split);
        this.#dividers[side].hidden = !split;
      }
    });
    // (the widths and heights first: what was in view is found again in the panel as it is now)
    this.#sizes(ui);
    this.#restoreScrolls();
    this.#restoreKeyboard(inside, caret);
  }

  #sizes(ui: RendererSettings['ui']): void {
    for (const side of SIDES) {
      const bar = this.#bars[side];
      bar.style.flexBasis = `${sideWidth(ui, side)}px`;
      bar.classList.toggle('has-ai', aiIn(ui, side));
      const share = (side === 'left' ? ui.sidebarSplit : ui.rightSidebarSplit) ?? ROWS_SHARE.default;
      const split = this.#split(ui, side);
      this.#places[`${side}-top`].root.style.flexGrow = String(split ? share : 1);
      this.#places[`${side}-bottom`].root.style.flexGrow = String(split ? 1 - share : 1);
      this.#dividers[side].setAttribute('aria-valuenow', String(Math.round(share * 100)));
    }
  }

  /** The elements of the side bars that are seen. */
  #seen(): HTMLElement[] {
    return SIDES.filter((s) => !this.#bars[s].hidden).flatMap((s) => [...this.#bars[s].querySelectorAll<HTMLElement>('*')].filter((el) => el.checkVisibility()));
  }

  #keepScrolls(): void {
    for (const el of this.#seen()) if (el.scrollTop || el.scrollLeft || this.#scrolls.has(el)) this.#scrolls.set(el, scrolledAt(el));
  }

  #restoreScrolls(): void {
    for (const el of this.#seen()) {
      const was = this.#scrolls.get(el);
      if (was) scrollBack(el, was);
    }
  }

  /**
   * The keyboard goes back to what had it: at once, or, for what was hidden with it, when it is seen
   * again and nothing else has taken the keyboard since.
   */
  #restoreKeyboard(had: HTMLElement | null, caret: readonly [number | null, number | null, 'forward' | 'backward' | 'none' | null] | null): void {
    const idle = (): boolean => !document.activeElement || document.activeElement === document.body || document.activeElement.getAttribute('role') === 'tab';
    const tab = had?.getAttribute('role') === 'tab' ? had : null;
    if (had && !tab) this.#parked = had;
    else if (!idle()) this.#parked = null;
    const back = this.#parked;
    if (back?.isConnected && back.checkVisibility() && (back === had || idle())) {
      this.#parked = null;
      back.focus({ preventScroll: true });
      if (back === had && caret && caret[0] !== null && caret[1] !== null) (back as HTMLInputElement).setSelectionRange(caret[0], caret[1], caret[2] ?? undefined);
    } else if (tab?.isConnected && tab.checkVisibility()) tab.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- the edges and the dividers

  /** A side bar's edge: drag it, or the arrow keys when it has the focus; a double click gives the default width back. */
  #wireEdge(side: Side): void {
    const edge = this.#edges[side];
    const bar = this.#bars[side];
    const { app, workspace } = this.#win;
    const shown = (): number => Math.round(bar.getBoundingClientRect().width);
    const save = (w: number, now: boolean): void => this.#win.setUi(side === 'left' ? { sidebarWidth: w } : { aiBarWidth: w }, now);
    const set = (w: number, now: boolean): void => {
      const { min, max } = sideWidthLimits(this.#win.ui(), side);
      // never more than half the window, so that the panes keep their room
      const most = Math.max(min, Math.min(max, workspace.clientWidth / 2));
      const width = Math.round(Math.min(most, Math.max(min, w)));
      // (at the least width, a narrower width saved before stays as it is)
      if (width !== shown()) save(width, now);
    };
    let dragging = false;
    edge.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      dragging = true;
      edge.setPointerCapture(ev.pointerId);
      app.classList.add('resizing');
    });
    edge.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const at = bar.getBoundingClientRect();
      set(side === 'left' ? ev.clientX - at.left : at.right - ev.clientX, false);
    });
    const end = (): void => {
      if (!dragging) return;
      dragging = false;
      app.classList.remove('resizing');
      this.#win.setUi({}, true);
    };
    edge.addEventListener('pointerup', end);
    edge.addEventListener('pointercancel', end);
    edge.addEventListener('dblclick', () => save(side === 'left' ? SIDEBAR_WIDTH.default : AI_BAR_WIDTH.default, true));
    edge.addEventListener('keydown', (ev) => {
      const right = ev.key === 'ArrowRight' ? STEP_PX : ev.key === 'ArrowLeft' ? -STEP_PX : 0;
      if (!right) return;
      ev.preventDefault();
      set(shown() + (side === 'left' ? right : -right), true);
    });
  }

  /** The divider between a side bar's places: drag it, or ↑ and ↓; a double click gives each half. */
  #wireDivider(side: Side): void {
    const divider = this.#dividers[side];
    const bar = this.#bars[side];
    const { app } = this.#win;
    const room = (): number => bar.clientHeight - divider.offsetHeight;
    const top = this.#places[`${side}-top`].root;
    const save = (share: number, now: boolean): void => {
      const rounded = Math.round(share * 1000) / 1000;
      this.#win.setUi(side === 'left' ? { sidebarSplit: rounded } : { rightSidebarSplit: rounded }, now);
    };
    const set = (share: number, now: boolean): void => {
      const s = rowsShare(share, room());
      if (s === null) return;
      save(s, false);
      // what is saved is what is shown: a place may keep more than asked (styles.css, the AI panel's)
      save(top.getBoundingClientRect().height / room(), now);
    };
    let dragging = false;
    divider.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      dragging = true;
      divider.setPointerCapture(ev.pointerId);
      app.classList.add('resizing-rows');
    });
    divider.addEventListener('pointermove', (ev) => {
      if (dragging) set((ev.clientY - bar.getBoundingClientRect().top - divider.offsetHeight / 2) / room(), false);
    });
    const end = (): void => {
      if (!dragging) return;
      dragging = false;
      app.classList.remove('resizing-rows');
      this.#win.setUi({}, true);
    };
    divider.addEventListener('pointerup', end);
    divider.addEventListener('pointercancel', end);
    divider.addEventListener('dblclick', () => set(ROWS_SHARE.default, true));
    divider.addEventListener('keydown', (ev) => {
      const down = ev.key === 'ArrowDown' ? STEP_PX : ev.key === 'ArrowUp' ? -STEP_PX : 0;
      if (!down) return;
      ev.preventDefault();
      set((top.offsetHeight + down) / room(), true);
    });
  }

  // ---------------------------------------------------------------- the tabs: choosing, the menu, dragging

  #wireTab(panel: PanelId, tab: HTMLButtonElement): void {
    tab.addEventListener('pointerdown', (e) => this.#press(e, panel, tab));
    tab.addEventListener('click', (e) => {
      if (this.#dragged && e.detail > 0) return;
      // the press was kept from moving the keyboard: a click gives it to the tab, as a click elsewhere does
      if (e.detail > 0) tab.focus();
      this.#win.setUi(choosePanel(this.#win.ui(), panel), true);
    });
    tab.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      void this.#menu(panel);
    });
  }

  /**
   * A tab is pressed: once the pointer moves it is dragged, and a release on a place moves the panel
   * there; Esc, or a release elsewhere, changes nothing. Pointer events, not the browser's drag and
   * drop, which the editor takes for dropped files.
   */
  #press(e: PointerEvent, panel: PanelId, tab: HTMLElement): void {
    // (a drag or the menu must not take the keyboard from a name or a message being typed)
    e.preventDefault();
    if (e.button !== 0 || e.ctrlKey) return;
    this.#dragged = false;
    const from = { x: e.clientX, y: e.clientY };
    const listening = new AbortController();
    const on = { signal: listening.signal };
    const end = (): void => {
      listening.abort();
      this.#endDrag();
    };
    tab.setPointerCapture(e.pointerId);
    tab.addEventListener(
      'pointermove',
      (m) => {
        if (!this.#drag && Math.hypot(m.clientX - from.x, m.clientY - from.y) >= DRAG_PX) this.#startDrag(tab);
        const over = this.#targetAt(m.clientX, m.clientY);
        for (const t of this.#drag?.targets ?? []) t.element.classList.toggle('over', t.place === over);
      },
      on,
    );
    tab.addEventListener(
      'pointerup',
      (u) => {
        const place = this.#targetAt(u.clientX, u.clientY);
        end();
        if (place) this.move(panel, place);
      },
      on,
    );
    tab.addEventListener('pointercancel', end, on);
    tab.addEventListener('lostpointercapture', end, on);
    tab.addEventListener('contextmenu', end, on);
    window.addEventListener('blur', end, on);
    window.addEventListener(
      'keydown',
      (k) => {
        if (k.key !== 'Escape' || !this.#drag) return;
        k.preventDefault();
        k.stopPropagation();
        end();
      },
      { capture: true, signal: listening.signal },
    );
  }

  /** Where each place is on screen; for a side bar or a place not shown, where it would be. */
  #rects(): Array<{ place: Place; rect: DOMRect }> {
    const ui = this.#win.ui();
    const area = this.#win.workspace.getBoundingClientRect();
    return SIDES.flatMap((side) => {
      const bar = this.#bars[side];
      const at = bar.hidden ? null : bar.getBoundingClientRect();
      const width = at ? at.width : Math.min(sideWidth(ui, side), area.width / 2);
      const left = at ? at.left : side === 'left' ? area.left : area.right - width;
      const divider = at && this.#split(ui, side) ? this.#dividers[side].getBoundingClientRect() : null;
      const middle = divider ? divider.top + divider.height / 2 : area.top + area.height / 2;
      return [
        { place: `${side}-top` as const, rect: new DOMRect(left, area.top, width, middle - area.top) },
        { place: `${side}-bottom` as const, rect: new DOMRect(left, middle, width, area.bottom - middle) },
      ];
    });
  }

  #startDrag(tab: HTMLElement): void {
    this.#dragged = true;
    const targets = this.#rects().map(({ place, rect }) => {
      const element = h('div', { class: 'panel-target', 'data-testid': `panel-target-${place}` }, PLACE_TITLES[place]);
      Object.assign(element.style, { left: `${rect.left + 3}px`, top: `${rect.top + 3}px`, width: `${rect.width - 6}px`, height: `${rect.height - 6}px` });
      return { place, element, rect };
    });
    const layer = h('div', { class: 'panel-drop', 'aria-hidden': 'true' }, ...targets.map((t) => t.element));
    this.#drag = { layer, tab, targets };
    this.#win.app.append(layer);
    this.#win.app.classList.add('moving-panel');
    tab.classList.add('dragging');
  }

  #targetAt(x: number, y: number): Place | null {
    return this.#drag?.targets.find(({ rect }) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)?.place ?? null;
  }

  #endDrag(): void {
    if (!this.#drag) return;
    this.#drag.layer.remove();
    this.#drag.tab.classList.remove('dragging');
    this.#win.app.classList.remove('moving-panel');
    this.#drag = null;
  }
}
