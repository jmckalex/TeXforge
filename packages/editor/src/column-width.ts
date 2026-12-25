/**
 * The one width of the fill column (docs/09 §7), and what is fitted to it.
 *
 * The ruler stands there, soft wrap breaks its rows there, and Fit Editor and Scale Text work with
 * it. With a monospaced font it is the column in characters. With a proportional one a column has
 * no width of its own: it is taken as the average character of ordinary English in the editor's
 * font, and 8% more, so that nearly every line hard wrap has filled to that many characters ends
 * before it.
 */

import { Annotation, EditorSelection, Facet, StateEffect, type StateEffectType, type Transaction } from '@codemirror/state';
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

/** The place in the text on screen: a position, the side of its row, and how far down the pane that row begins (below 0: above the edge). */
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

/** On the transaction of a put-back: the place it restores. */
const restores = Annotation.define<Place>();
/** Where a put-back left a view's scroller: being there says nothing new about the place. */
const restoredAt = new WeakMap<EditorView, number>();
/** A view's last put-back. */
const lastPut = new WeakMap<EditorView, Place>();

/**
 * The place to keep now: the one on screen. With the cursor out of view, the first row is taken
 * by the position of the last put-back while that still stands where it was put, so that
 * switching and switching back ends where it began (read off the wider rows, it would not).
 */
function placeToKeep(view: EditorView): Place | null {
  const now = placeOnScreen(view);
  const last = lastPut.get(view);
  if (now && last && now.pos !== view.state.selection.main.head && last.pos <= view.state.doc.length) {
    const at = view.coordsAtPos(last.pos, last.side);
    if (at && Math.abs(at.top - view.scrollDOM.getBoundingClientRect().top - last.height) <= 1) return last;
  }
  return now;
}

/**
 * Put the place back once the rows have broken anew, with a scroll target of CodeMirror's: it
 * lays out and scrolls in one pass. (A scrollTop written here was added to CodeMirror's own
 * correction for the heights that had changed above the view.) Not during an update or a measuring.
 */
export function putBack(view: EditorView, place: Place): void {
  const { pos, side, height } = place;
  for (let i = 0; i < 3; i++) {
    view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.cursor(pos, side), { y: 'start', yMargin: height }), annotations: restores.of(place) });
    // a read of the layout has it done now, so that no frame is painted in between; far from where
    // the view was, the way there is over estimated heights, and it is asked for again
    const at = view.coordsAtPos(pos, side);
    if (at && Math.abs(at.top - view.scrollDOM.getBoundingClientRect().top - height) <= 1) break;
  }
  restoredAt.set(view, view.scrollDOM.scrollTop);
  lastPut.set(view, place);
}

/** Run `change`, which breaks the rows anew, and keep the place in the text. */
export function keepingPlace(view: EditorView, change: () => void): void {
  const place = placeToKeep(view);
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

/** The type of CodeMirror's scroll targets: by it somebody else's is known. */
const SCROLL_TARGET = (EditorView.scrollIntoView(0) as unknown as { type: StateEffectType<unknown> }).type;

/** The scroll these transactions ask for, the last one as CodeMirror takes it, or null. */
function scrollAsked(transactions: readonly Transaction[]): StateEffect<unknown> | null {
  let asked: StateEffect<unknown> | null = null;
  for (const t of transactions) {
    if (t.scrollIntoView) asked = EditorView.scrollIntoView(t.newSelection.main);
    for (const e of t.effects) if (e.is(SCROLL_TARGET)) asked = e;
  }
  return asked;
}

/**
 * While Scale Text is on, the size of the source text and its line numbers (on the scroller, so
 * that nothing else in the editor changes) is the one at which the fill column stands at the
 * right edge. Worked out in the view's measure phase: at most one change in a frame.
 */
export const textFit = ViewPlugin.fromClass(class {
  readonly view: EditorView;
  /**
   * The place as last seen with the rows settled. When the editor has got narrower or wider, the
   * rows have broken anew before anything here runs, so the place is not to be read then.
   */
  kept: Place | null = null;
  /** The editor's width and height at the last fit. */
  width = 0;
  high = 0;
  /** Somebody else's scroll (a search hit, a click in Problems) while it is on its way: what was asked for. */
  theirs: StateEffect<unknown> | null = null;
  jumps = 0;
  /** A size was set in this frame: no other one before the next. */
  waiting = false;
  gone = false;
  /**
   * The scroller's own size: CodeMirror lets a change of it pass when it has just redrawn, as
   * after a put-back, and the divider dragged fast would then end at the size before last.
   */
  observer: ResizeObserver | null = null;

  constructor(view: EditorView) {
    this.view = view;
    view.scrollDOM.addEventListener('scroll', this.look);
    const Observer = view.dom.ownerDocument.defaultView?.ResizeObserver;
    if (Observer) (this.observer = new Observer(() => this.fit())).observe(view.scrollDOM);
    this.fit();
  }

  /** See where the place is, with the next measuring; not at a width no fit has seen yet. */
  look = (): void => {
    if (this.gone || !this.view.state.facet(scaleText)) return;
    this.view.requestMeasure({
      key: this.look,
      read: (view) => {
        const s = view.scrollDOM;
        if (this.theirs || s.clientWidth !== this.width) return;
        // (where a put-back left the view it is as kept: read again and again, the place would creep)
        const left = restoredAt.get(view);
        if (left !== undefined && Math.abs(s.scrollTop - left) < 1) return;
        restoredAt.delete(view);
        this.kept = placeOnScreen(view);
      },
    });
  };

  update(u: ViewUpdate): void {
    const back = u.transactions.find((t) => t.annotation(restores));
    const asked = back ? null : scrollAsked(u.transactions);
    // off: nothing is kept, so that nothing old is put back when it is switched on again
    if (!u.state.facet(scaleText)) this.kept = null;
    else if (back) this.kept = back.annotation(restores)!;
    else if (asked) this.jump(asked);
    else if (u.selectionSet || u.docChanged) {
      this.kept = null;
      this.theirs = this.theirs?.map(u.changes) ?? null;
      restoredAt.delete(u.view);
      this.look();
    }
    if (u.geometryChanged || u.docChanged || u.startState.facet(scaleText) !== u.state.facet(scaleText) ||
      u.startState.facet(wrapSettings) !== u.state.facet(wrapSettings) || u.transactions.some((t) => t.reconfigured || t.effects.some((e) => e.is(columnMeasured)))) this.fit();
  }

  jump(theirs: StateEffect<unknown>): void {
    this.kept = null;
    this.theirs = theirs;
    restoredAt.delete(this.view);
    const jump = ++this.jumps;
    const win = this.view.dom.ownerDocument.defaultView;
    // two frames: it has arrived with the measuring of the first
    win?.requestAnimationFrame(() => win.requestAnimationFrame(() => {
      if (jump !== this.jumps) return;
      this.theirs = null;
      this.look();
    }));
  }

  fit(): void {
    // off: what was seen is of no use when it is switched on again
    if (!this.view.state.facet(scaleText)) this.width = 0;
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
        // the rows break anew by a new size, and have done by a new width
        const anew = next !== s.style.fontSize || s.clientWidth !== this.width;
        // a view of another height shows other rows, though none has broken anew: look again
        if (!anew && !this.theirs && s.clientHeight !== this.high) this.kept = placeOnScreen(view);
        return { next, across: s.clientWidth, high: s.clientHeight, anew, place: !anew || this.theirs ? null : (this.kept ?? placeOnScreen(view)) };
      },
      write: (found, view) => {
        if (!found) return;
        view.state.facet(textScaled).forEach((tell) => tell(parseFloat(found.next)));
        const resize = found.next !== view.scrollDOM.style.fontSize;
        const first = this.width === 0;
        this.width = found.across;
        this.high = found.high;
        if (resize) {
          this.waiting = true;
          view.scrollDOM.style.fontSize = found.next;
          view.requestMeasure();
          view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
            this.waiting = false;
            this.fit();
          });
        }
        const place = found.place;
        // (this phase may not dispatch: right after it, before the frame is painted)
        if (resize || (found.anew && !first)) {
          queueMicrotask(() => {
            if (this.gone || !view.dom.isConnected) return;
            // somebody else's scroll came with the new size: asked for again, now that the rows are as they will be
            if (this.theirs) view.dispatch({ effects: this.theirs });
            else if (place) putBack(view, place);
          });
        }
      },
    });
  }

  destroy(): void {
    this.gone = true;
    this.observer?.disconnect();
    this.view.scrollDOM.removeEventListener('scroll', this.look);
  }
});

/** The size is the settings' own again. */
export function unscale(view: EditorView): void {
  view.scrollDOM.style.fontSize = '';
  view.scrollDOM.style.scrollbarGutter = '';
  view.requestMeasure();
}
