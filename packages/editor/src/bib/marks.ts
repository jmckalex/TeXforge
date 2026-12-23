/**
 * "Cited here" marks in a `.bib` file's margin (docs/09 §7, "Bibliography files"): a dot beside
 * each entry the project cites. The pointer on it lists where (file, line and the line's text
 * round the citation), and a click on a place goes there. An entry the document does not cite
 * has no mark; with `\nocite{*}` (every entry in the bibliography) an entry not cited by its key
 * has a hollow one. The citations come from the pane (bib/watch.ts) through `setCitations`;
 * nothing here reads files or changes the text.
 *
 * Only the entries on screen are looked at, from the syntax tree, so the marks cost nothing on a
 * file of thousands of entries.
 */

import { syntaxTree } from '@codemirror/language';
import { Facet, RangeSet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, gutter, GutterMarker, showTooltip, type Tooltip } from '@codemirror/view';
import { NO_CITATIONS, type Citations, type CiteUse } from './cited.ts';

/** The project's citations, as the pane last gathered them. */
export const setCitations = StateEffect.define<Citations>();

export const citationsField = StateField.define<Citations>({
  create: () => NO_CITATIONS,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCitations)) value = e.value;
    return value;
  },
});

/** Go to a citation: a project file and a 1-based line (the pane opens the file if it must). */
export const citedJump = Facet.define<(file: string, line: number) => void, ((file: string, line: number) => void) | null>({
  combine: (v) => v[0] ?? null,
});

/** The entry key at the start of a `Key` node's entry, read from the tree. */
interface Shown {
  pos: number;
  key: string;
}

const setTip = StateEffect.define<Shown | null>();

const tipField = StateField.define<Shown | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTip)) value = e.value;
    if (value && tr.docChanged) value = { ...value, pos: tr.changes.mapPos(value.pos) };
    if (value && tr.effects.some((e) => e.is(setCitations))) value = null;
    return value;
  },
  provide: (f) => showTooltip.from(f, (s): Tooltip | null => (s ? tipOf(s) : null)),
});

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function tipOf(s: Shown): Tooltip {
  return {
    pos: s.pos,
    above: false,
    create(view) {
      const c = view.state.field(citationsField);
      const uses = c.byKey.get(s.key) ?? [];
      const dom = document.createElement('div');
      dom.className = 'cm-tf-cited-tip';
      dom.dataset['testid'] = 'bib-cited-tip';
      const head = document.createElement('div');
      head.className = 'cm-tf-cited-head';
      head.textContent = uses.length > 0 ? `“${s.key}” is cited ${plural(uses.length, 'time', 'times')}` : `“${s.key}” is not cited by its key`;
      dom.append(head);
      const place = (u: CiteUse, testid: string): HTMLElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cm-tf-cited-place';
        b.dataset['testid'] = testid;
        b.dataset['file'] = u.file;
        b.dataset['line'] = String(u.line);
        const where = document.createElement('span');
        where.className = 'cm-tf-cited-where';
        where.textContent = `${u.file}:${u.line}`;
        const text = document.createElement('span');
        text.className = 'cm-tf-cited-snippet';
        text.textContent = u.snippet;
        b.append(where, text);
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => {
          view.dispatch({ effects: setTip.of(null) });
          view.state.facet(citedJump)?.(u.file, u.line);
        });
        return b;
      };
      const list = document.createElement('div');
      list.className = 'cm-tf-cited-list';
      for (const u of uses.slice(0, 50)) list.append(place(u, 'bib-cited-place'));
      if (uses.length > 50) {
        const more = document.createElement('div');
        more.className = 'cm-tf-cited-note';
        more.textContent = `and ${uses.length - 50} more`;
        list.append(more);
      }
      dom.append(list);
      if (c.star.length > 0) {
        const note = document.createElement('div');
        note.className = 'cm-tf-cited-note';
        note.textContent = uses.length > 0 ? 'Every entry is listed too, by \\nocite{*}:' : 'It is listed in the bibliography by \\nocite{*}:';
        dom.append(note);
        for (const u of c.star.slice(0, 3)) dom.append(place(u, 'bib-cited-star'));
      }
      return { dom };
    },
  };
}

class CitedMarker extends GutterMarker {
  readonly key: string;
  readonly count: number;
  readonly star: boolean;

  constructor(key: string, count: number, star: boolean) {
    super();
    this.key = key;
    this.count = count;
    this.star = star;
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof CitedMarker && other.key === this.key && other.count === this.count && other.star === this.star;
  }

  override toDOM(view: EditorView): Node {
    const el = document.createElement('span');
    el.className = this.count > 0 ? 'cm-tf-cited' : 'cm-tf-cited cm-tf-cited-star';
    el.dataset['testid'] = 'bib-cited';
    el.dataset['key'] = this.key;
    el.textContent = this.count > 0 ? '●' : '○';
    el.setAttribute('aria-label', this.count > 0 ? `Cited ${plural(this.count, 'time', 'times')}` : 'Listed by \\nocite{*}');
    el.addEventListener('mouseenter', () => hover(view, el, this.key));
    return el;
  }
}

const spacer = new CitedMarker('', 1, false);

/** The pointer rests on a mark: its list after a moment, closed when the pointer leaves the mark and the list. */
function hover(view: EditorView, el: HTMLElement, key: string): void {
  let open = false;
  const timer = setTimeout(() => {
    open = true;
    show(view, el, key);
  }, 300);
  const move = (event: MouseEvent): void => {
    const r = el.getBoundingClientRect();
    if (event.clientX > r.left - 6 && event.clientX < r.right + 6 && event.clientY > r.top - 6 && event.clientY < r.bottom + 6) return;
    // (the editor is in a shadow root: the event's own target is its host, the path goes inside)
    if (event.composedPath().some((t) => t instanceof HTMLElement && t.classList.contains('cm-tf-cited-tip'))) return;
    window.removeEventListener('mousemove', move);
    clearTimeout(timer);
    if (open && view.state.field(tipField, false)?.key === key) view.dispatch({ effects: setTip.of(null) });
  };
  window.addEventListener('mousemove', move);
}

function show(view: EditorView, el: HTMLElement, key: string): void {
  const r = el.getBoundingClientRect();
  const block = view.lineBlockAtHeight(r.top + r.height / 2 - view.documentTop);
  view.dispatch({ effects: setTip.of({ pos: block.from, key }) });
}

const markerCache = new WeakMap<EditorView, { tree: unknown; citations: Citations; from: number; to: number; set: RangeSet<GutterMarker> }>();

function markers(view: EditorView): RangeSet<GutterMarker> {
  const c = view.state.field(citationsField);
  if (c.byKey.size === 0 && c.star.length === 0) return RangeSet.empty;
  const tree = syntaxTree(view.state);
  const { from, to } = view.viewport;
  const kept = markerCache.get(view);
  if (kept && kept.tree === tree && kept.citations === c && kept.from === from && kept.to === to) return kept.set;
  const ranges: Array<ReturnType<GutterMarker['range']>> = [];
  tree.iterate({
    from,
    to,
    enter(n) {
      if (n.name !== 'Entry') return n.name === 'BibFile' || n.type.isAnonymous;
      const k = n.node.getChild('Key');
      if (k) {
        const key = view.state.sliceDoc(k.from, k.to);
        const uses = c.byKey.get(key);
        if (uses || c.star.length > 0) ranges.push(new CitedMarker(key, uses?.length ?? 0, c.star.length > 0).range(n.from));
      }
      return false;
    },
  });
  const set = RangeSet.of(ranges, true);
  markerCache.set(view, { tree, citations: c, from, to, set });
  return set;
}

const theme = EditorView.baseTheme({
  // the checks' hints (bib/check.ts): a dotted line, quieter than a warning's wave
  '.cm-lintRange-hint.tf-bib-title-capital, .cm-lintRange-hint.tf-bib-page-hyphen': {
    backgroundImage: 'none', textDecoration: 'underline dotted var(--ed-lint-hint, rgba(90, 90, 210, 0.75))', textUnderlineOffset: '3px',
  },
  '.cm-tf-cited-gutter .cm-gutterElement': { padding: '0 2px', cursor: 'default' },
  '.cm-tf-cited': { color: 'var(--cited, #2f7d4f)', fontSize: '0.7em', lineHeight: 'inherit', cursor: 'pointer' },
  '&dark .cm-tf-cited': { color: 'var(--cited, #6fcf97)' },
  '.cm-tf-cited-star': { color: 'var(--ed-cited-star, #8a9199)' },
  '&dark .cm-tf-cited-star': { color: 'var(--ed-cited-star, #8b949e)' },
  '.cm-tooltip.cm-tf-cited-tip, .cm-tf-cited-tip': { padding: '4px 0', maxWidth: '36em', fontSize: '12px' },
  '.cm-tf-cited-head': { padding: '0 8px 4px', fontWeight: '600' },
  '.cm-tf-cited-note': { padding: '4px 8px 2px', opacity: '0.75' },
  '.cm-tf-cited-place': {
    display: 'flex', gap: '8px', width: '100%', textAlign: 'left', border: 'none', background: 'none', color: 'inherit', font: 'inherit', padding: '2px 8px', cursor: 'pointer',
  },
  '.cm-tf-cited-place:hover, .cm-tf-cited-place:focus-visible': { background: 'var(--ed-hover, rgba(127, 127, 127, 0.18))' },
  '.cm-tf-cited-where': { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', opacity: '0.8' },
  '.cm-tf-cited-snippet': { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: 'var(--tf-mono, monospace)' },
});

/** The marks, their list on hover, and where a click on a place goes. */
export function citedMarks(jump: (file: string, line: number) => void): Extension {
  return [
    citationsField,
    tipField,
    citedJump.of(jump),
    gutter({
      class: 'cm-tf-cited-gutter',
      markers,
      initialSpacer: () => spacer,
      domEventHandlers: {
        mousedown(view, line, event) {
          const t = event.target as HTMLElement | null;
          if (!t || !t.classList.contains('cm-tf-cited')) return false;
          const key = t.dataset['key'] ?? '';
          const open = view.state.field(tipField)?.key === key;
          view.dispatch({ effects: setTip.of(open ? null : { pos: line.from, key }) });
          return true;
        },
      },
    }),
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.key !== 'Escape' || !view.state.field(tipField)) return false;
        view.dispatch({ effects: setTip.of(null) });
        return true;
      },
    }),
    theme,
  ];
}

/** The citations a state holds (the Outline's marks). */
export function citationsOf(state: EditorState): Citations {
  return state.field(citationsField, false) ?? NO_CITATIONS;
}
