/**
 * The one width of the fill column (docs/09 §7), and what is fitted to it.
 *
 * The ruler stands there, soft wrap breaks its rows there, and Fit Editor and Scale Text work with
 * it. With a monospaced font it is the column in characters. With a proportional one a column has
 * no width of its own: it is taken as the average character of ordinary English in the editor's
 * font, and 8% more, so that nearly every line hard wrap has filled to that many characters ends
 * before it.
 */

import { Facet, StateEffect } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { wrapSettings } from './wrap.ts';

/** Ordinary English, with its spaces, figures and marks: what an average character is taken from. */
export const SAMPLE =
  'The results of the two studies show that trust can be repaired when an organization admits what went wrong, explains how it happened, and says what it will do next. Participants (N = 412) read one of four messages; those who read a full account rated the company as more honest than those who read none, F(3, 408) = 9.62, p < .001. We discuss what this means for research and practice.';

/** How much wider than the average the column of a proportional font is taken. */
export const ALLOWANCE = 1.08;

/** What is known of a font, in em: a character's width (monospaced) or the average one, and a digit's. */
export interface Letter {
  mono: boolean;
  em: number;
  digit: number;
}

/** Fonts measured, each once until fonts have loaded anew. */
export class LetterWidths {
  readonly #known = new Map<string, Letter>();

  /** `measure`: the width of a text in this font, in em. */
  of(font: string, measure: (text: string) => number): Letter {
    let known = this.#known.get(font);
    if (!known) {
      const zero = measure('0');
      const mono = ['i', 'm', 'W', ' '].every((c) => Math.abs(measure(c) - zero) < zero / 100);
      this.#known.set(font, (known = { mono, em: mono ? zero : measure(SAMPLE) / SAMPLE.length, digit: measure('9') }));
    }
    return known;
  }

  forget(): void {
    this.#known.clear();
  }
}

/** The fill column's width in em. */
export const columnEm = (column: number, letter: Pick<Letter, 'mono' | 'em'>): number => column * letter.em * (letter.mono ? 1 : ALLOWANCE);

const widths = new LetterWidths();
let canvas: CanvasRenderingContext2D | null = null;

/** The font of the text on screen: what is known of it, and its size in px. */
function fontOf(view: EditorView): { letter: Letter; size: number } {
  const style = getComputedStyle(view.contentDOM);
  const size = parseFloat(style.fontSize);
  const context = (canvas ??= view.dom.ownerDocument.createElement('canvas').getContext('2d'));
  // (with no canvas to measure by: as a monospaced font, by CodeMirror's own measure)
  if (!context) return { letter: { mono: true, em: view.defaultCharacterWidth / size, digit: view.defaultCharacterWidth / size }, size };
  const letter = widths.of(style.fontFamily, (text) => {
    context.font = `100px ${style.fontFamily}`;
    return context.measureText(text).width / 100;
  });
  return { letter, size };
}

/** The fill column's width in px: with a monospaced font the column times its character. */
export function columnPx(view: EditorView): number {
  // (not view.defaultCharacterWidth: after a change of size it can still be the old one)
  const { letter, size } = fontOf(view);
  return columnEm(view.state.facet(wrapSettings).column, letter) * size;
}

/** Sent when the column's width may have changed with nothing else in the editor (a font that loaded late). */
export const columnMeasured = StateEffect.define<null>();

/** `--tf-column-width` for soft wrap's bound, in em so that it follows the size by itself; unset for a monospaced font (`ch`). */
export const columnWidth = ViewPlugin.fromClass(class {
  readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    const fonts = view.dom.ownerDocument?.fonts;
    fonts?.addEventListener('loadingdone', this.loaded);
    void fonts?.ready.then(this.loaded);
    this.measure();
  }

  loaded = (): void => {
    widths.forget();
    this.measure();
  };

  update(u: ViewUpdate): void {
    if (u.geometryChanged || u.startState.facet(wrapSettings) !== u.state.facet(wrapSettings) || u.transactions.some((t) => t.reconfigured)) this.measure();
  }

  measure(): void {
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        const { letter } = fontOf(view);
        return letter.mono ? '' : `${columnEm(view.state.facet(wrapSettings).column, letter).toFixed(3)}em`;
      },
      write: (value, view) => {
        const style = view.scrollDOM.style;
        if (style.getPropertyValue('--tf-column-width') === value) return;
        if (value) style.setProperty('--tf-column-width', value);
        else style.removeProperty('--tf-column-width');
        view.requestMeasure();
        queueMicrotask(() => view.dispatch({ effects: columnMeasured.of(null) }));
      },
    });
  }

  destroy(): void {
    this.view.dom.ownerDocument?.fonts?.removeEventListener('loadingdone', this.loaded);
  }
});

/** The place in the text on screen: a position, the side of its row, and how far down the window that row is. */
export interface Place {
  pos: number;
  side: -1 | 1;
  height: number;
}

/**
 * The place to keep when the rows are about to break anew: the cursor's row if it is in view,
 * else the first row in view. It reads the layout: not for a view in the middle of an update
 * (a measure's read phase is the place for it).
 */
export function placeOnScreen(view: EditorView): Place | null {
  const box = view.scrollDOM.getBoundingClientRect();
  const { head, assoc } = view.state.selection.main;
  let pos = head;
  let side: -1 | 1 = assoc < 0 ? -1 : 1;
  let at = view.coordsAtPos(pos, side);
  if (!at || at.bottom <= box.top || at.top >= box.bottom) {
    pos = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 8, y: box.top + 1 }, false);
    side = 1;
    at = view.coordsAtPos(pos, side);
  }
  return at ? { pos, side, height: at.top - box.top } : null;
}

/** Once the new rows are laid out: scroll so that the place is at its height again. */
export function putBack(view: EditorView, { pos, side, height }: Place): void {
  let tries = 2;
  const settle = (): void => view.requestMeasure({
    read: () => {
      const now = view.coordsAtPos(pos, side);
      return { now, near: now ? 0 : view.lineBlockAt(pos).top + view.documentPadding.top };
    },
    write: ({ now, near }) => {
      const scroller = view.scrollDOM;
      if (now) scroller.scrollTop += now.top - scroller.getBoundingClientRect().top - height;
      else if (tries-- > 0) {
        // not drawn any more: near it by its line first, then exactly
        scroller.scrollTop = near - height;
        settle();
      }
    },
  });
  settle();
}

/** Run `change`, which breaks the rows anew, and keep the place in the text. */
export function keepingPlace(view: EditorView, change: () => void): void {
  const place = placeOnScreen(view);
  change();
  if (place) putBack(view, place);
}

// ---------------------------------------------------------------- fitting

/** What the size is worked out from. */
export interface Room {
  /** The width the gutters and the text share, in px: the scroller's, its scroll bar taken off. */
  width: number;
  /** What keeps its px whatever the size: a line's paddings. */
  fixed: number;
  columnEm: number;
  /** The digits of the highest line number, and the width of one in em. */
  digits: number;
  digitEm: number;
  /** The other gutters, in em of the size they were measured at. */
  otherEm: number;
}

/** The line numbers' paddings and least width (CodeMirror's: 5px and 3px, 20px). */
const NUMBER_PADDING = 8;
const NUMBER_MIN = 20;
/** A line's paddings, the slack of soft wrap's bound and a px to spare. */
const LINE_PX = 10;

/**
 * The size in px at which the gutters and the fill column fill the room: between 8 and 32, in
 * tenths, rounded down. It cannot swing: only `otherEm` can depend on the size shown (by the px
 * the other gutters keep), and a larger size then gives a size no smaller, so that one worked out
 * after another goes one way until it stays.
 */
export function fittingSize(r: Room): number {
  const em = r.columnEm + r.otherEm;
  let size = (r.width - r.fixed - NUMBER_PADDING) / (em + r.digits * r.digitEm);
  if (r.digits * r.digitEm * size + NUMBER_PADDING < NUMBER_MIN) size = (r.width - r.fixed - NUMBER_MIN) / em;
  return Math.min(32, Math.max(8, Math.floor(size * 10 + 1e-6) / 10));
}

/** The gutters as they are: all of them, and what is not line numbers. */
function gutters(view: EditorView): { all: number; others: number } {
  const width = (selector: string): number => view.scrollDOM.querySelector<HTMLElement>(selector)?.getBoundingClientRect().width ?? 0;
  const all = width('.cm-gutters');
  return { all, others: Math.max(0, all - width('.cm-lineNumbers')) };
}

/** The width of a scroll bar that takes room: of the editor's, or of one as it would be. */
function scrollBar(view: EditorView): number {
  const s = view.scrollDOM;
  const held = s.offsetWidth - s.clientWidth;
  if (held > 0) return held;
  const before = s.style.overflowY;
  s.style.overflowY = 'scroll';
  const would = s.offsetWidth - s.clientWidth;
  s.style.overflowY = before;
  return would;
}

/** How many px wider (or, below 0, narrower) the editor would have to be for the fill column to stand at its right edge. */
export function fitDelta(view: EditorView): number {
  return gutters(view).all + columnPx(view) + LINE_PX + scrollBar(view) - view.scrollDOM.getBoundingClientRect().width;
}

/** Scale Text to Editor Width is on. */
export const scaleText = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });
/** Told the size Scale Text shows. */
export const textScaled = Facet.define<(px: number) => void>();

/**
 * While Scale Text is on, the size of the source text and its line numbers (on the scroller, so
 * that nothing else in the editor changes) is the one at which the fill column stands at the
 * right edge. Worked out in the view's measure phase: at most one change in a frame.
 */
export const textFit = ViewPlugin.fromClass(class {
  readonly view: EditorView;
  /** A size was set in this frame (or the plugin is gone): no other one before the next. */
  waiting = false;
  gone = false;

  constructor(view: EditorView) {
    this.view = view;
    this.fit();
  }

  update(u: ViewUpdate): void {
    if (u.geometryChanged || u.docChanged || u.startState.facet(scaleText) !== u.state.facet(scaleText) ||
      u.startState.facet(wrapSettings) !== u.state.facet(wrapSettings) || u.transactions.some((t) => t.reconfigured || t.effects.some((e) => e.is(columnMeasured)))) this.fit();
  }

  fit(): void {
    if (this.waiting || this.gone || !this.view.state.facet(scaleText)) return;
    // the scroll bar's room is kept whether there is one or not, so that the width stays as it is
    this.view.scrollDOM.style.scrollbarGutter = 'stable';
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        if (this.gone || !view.state.facet(scaleText)) return null;
        const { letter, size } = fontOf(view);
        const s = view.scrollDOM;
        const width = s.getBoundingClientRect().width - (s.offsetWidth - s.clientWidth);
        if (width <= 0) return null;
        const column = columnEm(view.state.facet(wrapSettings).column, letter);
        const digits = String(view.state.doc.lines).length;
        const next = `${fittingSize({ width, fixed: LINE_PX, columnEm: column, digits, digitEm: letter.digit, otherEm: gutters(view).others / size })}px`;
        // (the place is read here: the write phase may not read the layout)
        return { next, place: next === s.style.fontSize ? null : placeOnScreen(view) };
      },
      write: (found, view) => {
        if (!found) return;
        view.state.facet(textScaled).forEach((tell) => tell(parseFloat(found.next)));
        if (found.next === view.scrollDOM.style.fontSize) return;
        this.waiting = true;
        view.scrollDOM.style.fontSize = found.next;
        view.requestMeasure();
        if (found.place) putBack(view, found.place);
        view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
          this.waiting = false;
          this.fit();
        });
      },
    });
  }

  destroy(): void {
    this.gone = true;
  }
});

/** The size is the settings' own again. */
export function unscale(view: EditorView): void {
  view.scrollDOM.style.fontSize = '';
  view.scrollDOM.style.scrollbarGutter = '';
  view.requestMeasure();
}
