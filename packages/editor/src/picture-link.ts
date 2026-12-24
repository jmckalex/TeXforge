/**
 * The picture windows' links in the main editor (docs/22 §2.4, §2.5, §3.1): each open picture
 * window has a range of its file's buffer, its *link*, mapped through every change and tinted
 * while the window is open. Apply replaces the range with the picture window's text as one
 * transaction with its history isolated (one Undo brings the old picture back), and only when the
 * range still holds the text the window's edits were made against (its *base*): an outside edit
 * (outside-edit.ts), made as an AI assistant's are.
 *
 * An insertion at either end of the range is outside it, as in the picture session's own mapping
 * (core picture/link.ts), so the two agree on what the picture's text is.
 */

import { Facet, RangeSet, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, gutter, GutterMarker } from '@codemirror/view';

import { indentUnit } from '@codemirror/language';
import { diagramPlace, foundBlock, isDiagramPicture, pictureAt, picturesIn } from '@texforge/tikz';

import { outsideEditSpec, type OutsideChange } from './outside-edit.ts';

export interface PictureLinkRange {
  /** The pane's number for the link (the picture window main opened for it). */
  id: number;
  from: number;
  to: number;
}

export const addPictureLink = StateEffect.define<PictureLinkRange>();
export const removePictureLink = StateEffect.define<number>();
/** A picture window's unapplied state (its working copy differs from the paper's text), for the gutter mark. */
export const setPicturePending = StateEffect.define<{ id: number; pending: boolean }>();

/** The user event of an Apply (not one the hard wrap acts on). */
export const PICTURE_APPLY_EVENT = 'input.picture';

/**
 * A link through a change: gone when its text went with text around it, or all of it was deleted.
 * An empty link (a new picture's place, Insert → Picture…) stays before what is typed there; its
 * Apply sets it to the picture.
 */
export function mapPictureLink(l: PictureLinkRange, changes: ChangeDesc): PictureLinkRange | null {
  if (l.from === l.to) {
    const at = changes.mapPos(l.from, -1);
    return { id: l.id, from: at, to: at };
  }
  const from = changes.mapPos(l.from, 1);
  const to = changes.mapPos(l.to, -1);
  return to > from ? { id: l.id, from, to } : null;
}

/**
 * The picture at `pos` of a buffer's text that Edit Picture may link (pane.ts `pictureAtCursor`):
 * a `tikzpicture` environment, an inline `\tikz` (`\tikz[…]{…}`, `\tikz … ;`) or a tikz-cd
 * diagram (`\begin{tikzcd}`, plain TeX's `\tikzcd … \endtikzcd`; the window opens in its diagram
 * mode, docs/24 §4), its range from its beginning to its end (packages/tikz `pictureAt`); or why
 * it cannot be edited, in words (`foundBlock` with inline pictures and diagrams read: another
 * library's environment, a picture in a macro's definition, one not closed).
 */
export function pictureToLink(doc: string, pos: number): { from: number; to: number; inline: boolean; diagram: boolean } | { error: string } {
  const found = pictureAt(doc, pos);
  if (!found) return { error: 'The cursor is not in a tikzpicture environment or a \\tikz picture.' };
  const why = foundBlock(found, { inline: true, diagram: true });
  if (why) {
    if (why.code === 'library') return { error: `A ${found.env ?? 'library'} diagram is drawn by its library and cannot be edited in a picture window.` };
    if (why.code === 'in-definition') return { error: 'This picture is in a macro’s definition: it is typeset where the macro is used, so it cannot be edited here.' };
    if (!found.closed)
      return {
        error: found.kind === 'inline' ? 'This \\tikz picture is not closed: its braces or its “;” are missing.' : found.kind === 'diagram' ? `This diagram has no ${found.plain ? '\\endtikzcd' : '\\end{tikzcd}'}.` : 'This picture has no \\end{tikzpicture}.',
      };
    return { error: `This picture cannot be edited in a picture window: ${why.text}.` };
  }
  return { from: found.from, to: found.to, inline: found.kind === 'inline', diagram: found.kind === 'diagram' };
}

/** A picture on a line, as `picturesOnLine` gives it: its range and the line of its start (1-based). */
export interface PictureOnLine {
  from: number;
  to: number;
  line: number;
}

/** `\end{frame}` on line `line` of `doc` outside a comment, and the `\begin{frame}` before it: the frame's range; else null. */
function frameEndingOn(doc: string, line: number): { from: number; to: number } | null {
  let start = 0;
  for (let n = 1; n < line; n++) {
    const nl = doc.indexOf('\n', start);
    if (nl < 0) return null;
    start = nl + 1;
  }
  const nl = doc.indexOf('\n', start);
  const text = doc.slice(start, nl < 0 ? doc.length : nl);
  const at = uncommented(text).indexOf('\\end{frame}');
  if (at < 0) return null;
  const end = start + at;
  // the last \begin{frame} before it, outside comments, not closed before it
  let from = -1;
  for (let i = 0; i < end; i++) {
    const c = doc[i];
    if (c === '%') {
      const n = doc.indexOf('\n', i);
      i = n < 0 ? doc.length : n;
    } else if (c === '\\') {
      if (doc.startsWith('\\begin{frame}', i)) from = i;
      else if (doc.startsWith('\\end{frame}', i)) from = -1;
      i++;
    }
  }
  return from < 0 ? null : { from, to: end + '\\end{frame}'.length };
}

/** A line's text up to its comment (a `%` not escaped by a backslash). */
function uncommented(text: string): string {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '%') return text.slice(0, i);
  }
  return text;
}

/**
 * The pictures Edit Picture can open whose range covers line `line` of `doc` (1-based), from its
 * `\begin{tikzpicture}` (or `\tikz`, or a diagram's `\begin{tikzcd}`) line to its end line: what a point in the
 * preview maps to through SyncTeX, which gives a picture's drawing the line its box ends on (the
 * `\end{tikzpicture}`) and a node's text its own. In a beamer frame that is not `fragile`, every
 * point of a slide maps to the frame's `\end{frame}` line (beamer reads the body before
 * typesetting it): on that line, the frame's pictures. One per line (the first of two `\tikz` on
 * one line). With `frameOnly`, only a frame's `\end{frame}` line gives pictures.
 */
export function picturesOnLine(doc: string, line: number, o: { frameOnly?: boolean } = {}): PictureOnLine[] {
  const all = picturesIn(doc).filter((p) => !foundBlock(p, { inline: true, diagram: true }));
  const lineOf = (p: { line: number; from: number; to: number }): number => {
    let n = p.line;
    for (let i = p.from; i < p.to; i++) if (doc.charCodeAt(i) === 10) n++;
    return n;
  };
  const one = (ps: typeof all): PictureOnLine[] => {
    const out: PictureOnLine[] = [];
    for (const p of ps) if (!out.some((q) => q.line === p.line)) out.push({ from: p.from, to: p.to, line: p.line });
    return out;
  };
  if (!o.frameOnly) {
    const covering = all.filter((p) => p.line <= line && line <= lineOf(p));
    if (covering.length > 0) return one(covering).slice(0, 1);
  }
  const frame = frameEndingOn(doc, line);
  return frame ? one(all.filter((p) => p.from >= frame.from && p.to <= frame.to)) : [];
}

/** A `\label` in the picture `from`..`to` of `doc`, or just after it before another picture (a figure's), for the window's title. */
export function pictureLabel(doc: string, from: number, to: number): string | null {
  const label = /\\label\{([^{}]{1,80})\}/;
  const after = doc.slice(to, Math.min(doc.length, to + 600)).split(/\\begin\{tikzpicture\}|\\tikz(?![A-Za-z@])/)[0]!;
  return label.exec(doc.slice(from, to))?.[1] ?? label.exec(after)?.[1] ?? null;
}

const tint = Decoration.mark({ class: 'cm-tf-picture-link', attributes: { 'data-picture-link': '' } });

export const pictureLinks = StateField.define<readonly PictureLinkRange[]>({
  create: () => [],
  update(links, tr) {
    let out = links;
    if (tr.docChanged && out.length > 0) out = out.map((l) => mapPictureLink(l, tr.changes)).filter((l): l is PictureLinkRange => l !== null);
    for (const e of tr.effects) {
      if (e.is(addPictureLink)) out = [...out.filter((l) => l.id !== e.value.id), e.value];
      else if (e.is(removePictureLink)) out = out.filter((l) => l.id !== e.value);
    }
    return out;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (links) =>
      Decoration.set(
        links.filter((l) => l.to > l.from).map((l) => tint.range(l.from, l.to)),
        true,
      ),
    ),
});

export const pictureLinkTheme = EditorView.baseTheme({
  '.cm-tf-picture-link': { backgroundColor: 'rgba(47, 111, 222, 0.07)' },
  '&dark .cm-tf-picture-link': { backgroundColor: 'rgba(110, 160, 255, 0.10)' },
  // the gutter mark beside an open picture's lines: a bar, amber while the window has changes not applied
  '.cm-tf-picture-gutter .cm-gutterElement': { padding: '0', cursor: 'pointer' },
  '.cm-tf-picture-mark': { boxSizing: 'border-box', width: '7px', height: '100%', padding: '0 2px 0 2px' },
  '.cm-tf-picture-mark::before': { content: '""', display: 'block', width: '3px', height: '100%', backgroundColor: '#2f6fde' },
  '.cm-tf-picture-mark-first::before': { borderTopLeftRadius: '2px', borderTopRightRadius: '2px' },
  '.cm-tf-picture-mark-last::before': { borderBottomLeftRadius: '2px', borderBottomRightRadius: '2px' },
  '.cm-tf-picture-mark-pending::before': { backgroundColor: '#d97706' },
  '.cm-tf-picture-mark:hover::before': { width: '4px' },
  '&dark .cm-tf-picture-mark::before': { backgroundColor: '#6ea0ff' },
  '&dark .cm-tf-picture-mark-pending::before': { backgroundColor: '#f5a524' },
});

/** The pictures whose windows have changes not applied (`setPicturePending`), by link. */
export const picturePending = StateField.define<ReadonlySet<number>>({
  create: () => new Set(),
  update(ids, tr) {
    let out = ids;
    const edit = (): Set<number> => (out === ids ? new Set(ids) : (out as Set<number>));
    for (const e of tr.effects) {
      if (e.is(setPicturePending)) {
        if (e.value.pending && !out.has(e.value.id)) out = edit().add(e.value.id);
        else if (!e.value.pending && out.has(e.value.id)) (out = edit()).delete(e.value.id);
      } else if (e.is(removePictureLink) && out.has(e.value)) (out = edit()).delete(e.value);
    }
    return out;
  },
});

/** What a click on a picture's gutter mark does: the pane brings the link's window forward. */
export const pictureMarkClick = Facet.define<(id: number) => void>();

class PictureMark extends GutterMarker {
  readonly id: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly pending: boolean;

  constructor(id: number, first: boolean, last: boolean, pending: boolean) {
    super();
    this.id = id;
    this.first = first;
    this.last = last;
    this.pending = pending;
  }

  override eq(o: GutterMarker): boolean {
    return o instanceof PictureMark && o.id === this.id && o.first === this.first && o.last === this.last && o.pending === this.pending;
  }

  override toDOM(): Node {
    const d = document.createElement('div');
    d.className = `cm-tf-picture-mark${this.first ? ' cm-tf-picture-mark-first' : ''}${this.last ? ' cm-tf-picture-mark-last' : ''}${this.pending ? ' cm-tf-picture-mark-pending' : ''}`;
    d.dataset['pictureMark'] = String(this.id);
    d.dataset['pending'] = String(this.pending);
    d.title = this.pending ? 'This picture is open in a picture window, with changes not applied yet. Click to bring the window forward.' : 'This picture is open in a picture window. Click to bring the window forward.';
    return d;
  }
}

/** The gutter marks of a state: one per line of each open picture's range (not a new picture's empty place). */
export function pictureMarksOf(state: EditorState): RangeSet<GutterMarker> {
  const links = state.field(pictureLinks, false) ?? [];
  const pending = state.field(picturePending, false) ?? new Set<number>();
  const doc = state.doc;
  const marks: Array<{ at: number; mark: PictureMark }> = [];
  for (const l of links) {
    if (l.to <= l.from || l.to > doc.length) continue;
    const a = doc.lineAt(l.from).number;
    const b = doc.lineAt(l.to).number;
    for (let n = a; n <= b; n++) marks.push({ at: doc.line(n).from, mark: new PictureMark(l.id, n === a, n === b, pending.has(l.id)) });
  }
  marks.sort((x, y) => x.at - y.at);
  return RangeSet.of(marks.map((m) => m.mark.range(m.at)));
}

const pictureMarks = StateField.define<RangeSet<GutterMarker>>({
  create: (state) => pictureMarksOf(state),
  update(marks, tr) {
    const linksChanged = tr.startState.field(pictureLinks, false) !== tr.state.field(pictureLinks, false);
    const pendingChanged = tr.startState.field(picturePending, false) !== tr.state.field(picturePending, false);
    return linksChanged || pendingChanged || (tr.docChanged && tr.state.field(pictureLinks, false)?.length) ? pictureMarksOf(tr.state) : marks;
  },
});

/** The link whose mark is on the line starting at `lineFrom`, or null. */
function linkOnLine(state: EditorState, lineFrom: number): PictureLinkRange | null {
  const line = state.doc.lineAt(lineFrom);
  return state.field(pictureLinks, false)?.find((l) => l.to > l.from && l.from <= line.to && l.to >= line.from) ?? null;
}

const pictureGutter = gutter({
  class: 'cm-tf-picture-gutter',
  markers: (view) => view.state.field(pictureMarks),
  domEventHandlers: {
    mousedown(view, line, event) {
      const t = event.target as HTMLElement | null;
      if (!t?.closest?.('.cm-tf-picture-mark')) return false;
      const l = linkOnLine(view.state, line.from);
      if (!l) return false;
      event.preventDefault();
      for (const f of view.state.facet(pictureMarkClick)) f(l.id);
      return true;
    },
  },
});

/**
 * The picture editor in the source, on or off: Edit Picture on a right click (context-menu.ts
 * `contextPictureAt`). On in this library and its tests; the app sets it from its feature switch
 * (app shared/features.ts `TIKZ_EDITOR`) before it makes its editor. A link, its tint and its
 * gutter mark come only from a picture window, which main does not open while the switch is off.
 */
let pictureEditingOn = true;
export function setPictureEditing(on: boolean): void {
  pictureEditingOn = on;
}
export function pictureEditing(): boolean {
  return pictureEditingOn;
}

/** The link `id` in a state, or null. */
export function pictureLinkOf(state: EditorState, id: number): PictureLinkRange | null {
  return state.field(pictureLinks, false)?.find((l) => l.id === id) ?? null;
}

/** The link whose range holds `pos`, or null. */
export function pictureLinkAt(state: EditorState, pos: number): PictureLinkRange | null {
  return state.field(pictureLinks, false)?.find((l) => l.from <= pos && pos <= l.to) ?? null;
}

export type PictureApplyOutcome = { ok: true; spec: TransactionSpec } | { ok: false; reason: 'changed' | 'gone' | 'ambiguous' };

/** A new picture's setting (Insert → Picture…): in a `figure` with a caption and a label, or alone. */
export interface PictureWrap {
  figure: boolean;
  caption: string;
  /** Without `fig:`, which is added. */
  label: string;
}

/** Environments whose body is mathematics already: a new diagram goes there bare. */
const MATH_ENVS = /^(?:equation|displaymath|math|gather|align|alignat|flalign|multline|eqnarray|split|aligned|gathered|alignedat|xalignat|xxalignat)\*?$/;

/**
 * A new diagram goes in `\[ … \]` (docs/24 §5): where the place is text (a paragraph, a `center`,
 * a list), not where it is mathematics already (a display, `$ … $`, an equation's or an alignment's
 * body) nor a command's argument, where a display cannot go.
 */
export function diagramNeedsDisplay(doc: string, at: number): boolean {
  const p = diagramPlace(doc, at);
  return p.kind === 'text' || (p.kind === 'environment' && !MATH_ENVS.test(p.name ?? ''));
}

/**
 * A new picture's text placed at `at`: on lines of its own at the indent of the line it goes on,
 * alone or in a `figure` (`\centering`, the picture, `\caption`, `\label{fig:…}`); a new diagram
 * (not in a figure) in `\[ … \]` where the place is text (`diagramNeedsDisplay`). Where the
 * picture is in `insert`.
 */
export function newPictureBlock(state: EditorState, at: number, text: string, wrap: PictureWrap | null): { from: number; to: number; insert: string; picture: { from: number; to: number } } {
  const line = state.doc.lineAt(at);
  const indent = /^[ \t]*/.exec(line.text)![0];
  const unit = state.facet(indentUnit);
  const before = line.text.slice(0, at - line.from).trim() !== '';
  const after = line.text.slice(at - line.from).trim() !== '';
  const display = !wrap?.figure && isDiagramPicture(text) && diagramNeedsDisplay(state.doc.toString(), at);
  const inner = wrap?.figure || display ? indent + unit : indent;
  const body = text.replace(/\n/g, `\n${inner}`);
  let insert = before ? `\n${indent}` : '';
  let start: number;
  if (wrap?.figure) {
    insert += `\\begin{figure}[htbp]\n${inner}\\centering\n${inner}`;
    start = insert.length;
    insert += body;
    insert += `\n${inner}\\caption{${wrap.caption}}`;
    if (wrap.label) insert += `\n${inner}\\label{fig:${wrap.label}}`;
    insert += `\n${indent}\\end{figure}`;
  } else if (display) {
    insert += `\\[\n${inner}`;
    start = insert.length;
    insert += body;
    insert += `\n${indent}\\]`;
  } else {
    start = insert.length;
    insert += body;
  }
  const end = start + body.length;
  if (after) insert += `\n${indent}`;
  // at the start of a line with an indent of its own, the block takes the line's indent at its first line
  return { from: at, to: at, insert, picture: { from: start, to: end } };
}

/**
 * The transaction of an Apply: the link's range replaced by `text`, when it holds `base`. A link
 * the state no longer has (its file was closed and opened again) is found again as the one place
 * that holds `base`. An empty link is a new picture's place: the text goes there on lines of its
 * own, in a figure when `more.wrap` says so. `more.changes`: other changes of the same buffer made
 * in the same Undo step (the preamble's `\usetikzlibrary`).
 */
export function pictureApplySpec(state: EditorState, id: number, base: string, text: string, more: { changes?: readonly OutsideChange[]; wrap?: PictureWrap | null } = {}): PictureApplyOutcome {
  let range = pictureLinkOf(state, id);
  if (range && state.sliceDoc(range.from, range.to) !== base) return { ok: false, reason: 'changed' };
  if (!range) {
    const doc = state.doc.toString();
    const at = base === '' ? -1 : doc.indexOf(base);
    if (at < 0) return { ok: false, reason: 'gone' };
    if (doc.indexOf(base, at + 1) >= 0) return { ok: false, reason: 'ambiguous' };
    range = { id, from: at, to: at + base.length };
  }
  let change: OutsideChange = { from: range.from, to: range.to, insert: text };
  let picture = { from: 0, to: text.length };
  if (range.from === range.to) {
    const b = newPictureBlock(state, range.from, text, more.wrap ?? null);
    change = { from: b.from, to: b.to, insert: b.insert };
    picture = b.picture;
  }
  const others = more.changes ?? [];
  // where the picture is after the change and the others before it
  const shift = others.filter((c) => c.to <= change.from).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0);
  const at = change.from + shift;
  // the replaced range would collapse in the mapping: the link is set again to the new text
  const out = outsideEditSpec(state, [change, ...others], PICTURE_APPLY_EVENT, [addPictureLink.of({ id, from: at + picture.from, to: at + picture.to })]);
  return out.ok ? { ok: true, spec: out.spec } : { ok: false, reason: 'changed' };
}

/** The extensions a buffer needs for links (in every buffer: a picture may be in any file): the links, their tint, the unapplied state and the gutter mark. */
export function pictureLinkExtensions(): Extension {
  return [pictureLinks, picturePending, pictureMarks, pictureGutter, pictureLinkTheme];
}
