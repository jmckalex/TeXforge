/**
 * The picture window's three dividers: above the source pane (its height), on the side panel's left
 * edge (its width), and in the side panel between the structure list and the Inspector (the
 * Inspector's height; hidden while the Inspector is folded away). Drag one, or give it the focus (Tab) and press the arrow keys; a double click gives
 * the default size back. The sizes are kept for the next picture window (the page's localStorage) and
 * kept within the window as it is resized, so that the canvas always has room.
 */

import { h } from './dom.ts';

/** The side panel's width and the source pane's height: their defaults (CSS), least and most. */
export const SIDE = { default: 280, least: 220, most: 720, canvasLeast: 320 } as const;
export const SOURCE = { least: 72, canvasLeast: 120 } as const;
/** The Inspector's least height (its CSS min-height) and the structure list's least, beside it. */
export const INSPECTOR = { least: 90, listLeast: 80 } as const;
const STEP = 16;
const KEYS = { side: 'texforge.picture.sideWidth', source: 'texforge.picture.sourceHeight', inspector: 'texforge.picture.inspectorHeight' } as const;

/** A side width within its bounds and leaving the canvas `SIDE.canvasLeast` of the body's width. */
export function clampSide(width: number, bodyWidth: number): number {
  const most = Math.max(SIDE.least, Math.min(SIDE.most, bodyWidth - SIDE.canvasLeast));
  return Math.round(Math.min(most, Math.max(SIDE.least, width)));
}

/** A source height within its bounds and leaving the canvas `SOURCE.canvasLeast` of the column's room (`room`: the column's height less the canvas bar's). */
export function clampSource(height: number, room: number): number {
  const most = Math.max(SOURCE.least, room - SOURCE.canvasLeast);
  return Math.round(Math.min(most, Math.max(SOURCE.least, height)));
}

/** An Inspector height within its bounds and leaving the structure list `INSPECTOR.listLeast` of the panel's room (`room`: the panel's height less its heading and the tabs). */
export function clampInspector(height: number, room: number): number {
  const most = Math.max(INSPECTOR.least, room - INSPECTOR.listLeast);
  return Math.round(Math.min(most, Math.max(INSPECTOR.least, height)));
}

/** A stored size, or null (none, or not a number). */
export function storedSize(raw: string | null): number | null {
  if (raw === null || !/^\d{1,5}$/.test(raw)) return null;
  return Number(raw);
}

interface Divider {
  el: HTMLElement;
  /** The size the pointer gives. */
  at(ev: PointerEvent): number;
  clamp(px: number): number;
  /** Set the size; null: the default. */
  apply(px: number | null): void;
  /** The size now, in px. */
  now(): number;
  /** The arrow key that makes the panel larger, and the one that makes it smaller. */
  grow: string;
  shrink: string;
  key: string;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function wire(d: Divider, root: HTMLElement): void {
  let dragging = false;
  let chosen: number | null = storedSize(storage()?.getItem(d.key) ?? null);
  const set = (px: number | null, save: boolean): void => {
    chosen = px === null ? null : d.clamp(px);
    d.apply(chosen);
    d.el.setAttribute('aria-valuenow', String(Math.round(d.now())));
    if (!save) return;
    if (chosen === null) storage()?.removeItem(d.key);
    else storage()?.setItem(d.key, String(chosen));
  };
  d.el.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    dragging = true;
    d.el.setPointerCapture(ev.pointerId);
    d.el.classList.add('dragging');
    root.classList.add(d.el.classList.contains('v') ? 'tp-resizing-cols' : 'tp-resizing-rows');
  });
  d.el.addEventListener('pointermove', (ev) => {
    if (dragging) set(d.at(ev), false);
  });
  const end = (): void => {
    if (!dragging) return;
    dragging = false;
    d.el.classList.remove('dragging');
    root.classList.remove('tp-resizing-cols', 'tp-resizing-rows');
    set(chosen, true);
  };
  d.el.addEventListener('pointerup', end);
  d.el.addEventListener('pointercancel', end);
  d.el.addEventListener('dblclick', () => set(null, true));
  d.el.addEventListener('keydown', (ev) => {
    const by = ev.key === d.grow ? STEP : ev.key === d.shrink ? -STEP : 0;
    if (!by) return;
    ev.preventDefault();
    set(d.now() + by, true);
  });
  // the stored size once the window is laid out, and kept within it as the window changes
  requestAnimationFrame(() => set(chosen, false));
  window.addEventListener('resize', () => {
    if (chosen !== null) set(chosen, false);
  });
}

/**
 * The three dividers, for the window's body (the grid of tools, centre and side), its centre column,
 * the side panel with its heading, tabs and Inspector, and the source pane: the side's divider goes
 * between the centre and the side, the source's between the canvas and the source pane, the
 * Inspector's between the structure list and the tabs.
 */
export function makeDividers(o: {
  root: HTMLElement;
  body: HTMLElement;
  centre: HTMLElement;
  canvasBar: HTMLElement;
  side: HTMLElement;
  heading: HTMLElement;
  tabs: HTMLElement;
  inspector: HTMLElement;
  source: HTMLElement;
}): { side: HTMLElement; source: HTMLElement; inspector: HTMLElement } {
  const side = h('div', {
    class: 'tp-split v',
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-label': 'The side panel’s width',
    title: 'Drag to change the panel’s width; double-click for its usual width',
    tabindex: '0',
    'data-testid': 'picture-side-divider',
  });
  const source = h('div', {
    class: 'tp-split h',
    role: 'separator',
    'aria-orientation': 'horizontal',
    'aria-label': 'The source pane’s height',
    title: 'Drag to change the source pane’s height; double-click for its usual height',
    tabindex: '0',
    'data-testid': 'picture-source-divider',
  });
  const inspector = h('div', {
    class: 'tp-split h tp-split-inspector',
    role: 'separator',
    'aria-orientation': 'horizontal',
    'aria-label': 'The Inspector’s height',
    title: 'Drag to share the panel between the structure list and the Inspector; double-click for the usual share',
    tabindex: '0',
    'data-testid': 'picture-inspector-divider',
  });
  wire(
    {
      el: side,
      at: (ev) => o.body.getBoundingClientRect().right - ev.clientX,
      clamp: (px) => clampSide(px, o.body.clientWidth),
      apply: (px) => (px === null ? o.body.style.removeProperty('--tp-side-w') : o.body.style.setProperty('--tp-side-w', `${px}px`)),
      now: () => o.side.getBoundingClientRect().width,
      grow: 'ArrowLeft',
      shrink: 'ArrowRight',
      key: KEYS.side,
    },
    o.root,
  );
  wire(
    {
      el: source,
      at: (ev) => o.centre.getBoundingClientRect().bottom - ev.clientY,
      clamp: (px) => clampSource(px, o.centre.clientHeight - o.canvasBar.offsetHeight),
      apply: (px) => {
        o.source.style.height = px === null ? '' : `${px}px`;
      },
      now: () => o.source.getBoundingClientRect().height,
      grow: 'ArrowUp',
      shrink: 'ArrowDown',
      key: KEYS.source,
    },
    o.root,
  );
  const room = (): number => o.side.clientHeight - o.heading.offsetHeight - o.tabs.offsetHeight;
  wire(
    {
      el: inspector,
      at: (ev) => o.side.getBoundingClientRect().bottom - ev.clientY - o.tabs.offsetHeight,
      clamp: (px) => clampInspector(px, room()),
      apply: (px) => {
        // set: that height, past the usual 58%; none: as tall as its fields, up to 58% (picture.css)
        o.inspector.style.height = px === null ? '' : `${px}px`;
        o.inspector.style.maxHeight = px === null ? '' : 'none';
      },
      now: () => o.inspector.getBoundingClientRect().height,
      grow: 'ArrowUp',
      shrink: 'ArrowDown',
      key: KEYS.inspector,
    },
    o.root,
  );
  return { side, source, inspector };
}
