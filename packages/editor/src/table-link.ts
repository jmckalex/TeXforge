/**
 * The table windows' links in the main editor (docs/25 §5.1): each open table window has a range of
 * its file's buffer, its link, mapped through every change and tinted while the window is open,
 * with a mark in the gutter (amber while the window has changes not applied; a click brings the
 * window forward). The range is the float around the table when the float holds that one table
 * (so its caption, label, placement and size are the window's to edit), else the table's
 * environment. Apply replaces the range with the window's text as one transaction with its history
 * isolated, only when the range still holds the text the window's edits were made against, with
 * the packages its edits need in the same Undo step when the table is in the main file: an outside
 * edit (outside-edit.ts), as a picture window's Apply is (picture-link.ts).
 */

import { Facet, RangeSet, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, gutter, GutterMarker } from '@codemirror/view';
import { tablesIn } from '@texforge/tables';

import { outsideEditSpec, type OutsideChange } from './outside-edit.ts';

export interface TableLinkRange {
  /** The pane's number for the link (the table window main opened for it). */
  id: number;
  from: number;
  to: number;
}

export const addTableLink = StateEffect.define<TableLinkRange>();
export const removeTableLink = StateEffect.define<number>();
/** A table window's unapplied state, for the gutter mark. */
export const setTablePending = StateEffect.define<{ id: number; pending: boolean }>();

/** The user event of an Apply. */
export const TABLE_APPLY_EVENT = 'input.table';

/** Environments a table window edits (core table/ `TABLE_SESSION_ENVS`, the same list). */
export const TABLE_WINDOW_ENVS: ReadonlySet<string> = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'tabu', 'array', 'tblr', 'talltblr', 'NiceTabular', 'NiceTabular*', 'NiceArray', 'xltabular', 'longtable', 'longtable*', 'longtblr', 'supertabular', 'mpsupertabular']);

/** Floats whose range is the link's when they hold one table (not longtable, which is its own). */
const LINKED_FLOATS: ReadonlySet<string> = new Set(['table', 'table*', 'sidewaystable', 'sidewaystable*', 'wraptable', 'SCtable', 'margintable', 'subtable']);

/** A link through a change: gone when its text went with text around it, or all of it was deleted. */
export function mapTableLink(l: TableLinkRange, changes: ChangeDesc): TableLinkRange | null {
  const from = changes.mapPos(l.from, 1);
  const to = changes.mapPos(l.to, -1);
  return to > from ? { id: l.id, from, to } : null;
}

/** The table at `pos` that Edit Table links, and its range: the float holding it alone, else its environment; or why there is none. */
export interface TableToLink {
  from: number;
  to: number;
  /** The table's environment in the range: offsets from the range's start, and its name. */
  place: { from: number; to: number; env: string };
  line: number;
  /** The float's `\label`, or one in the range, for the window's title. */
  label: string | null;
}

export function tableToLink(doc: string, pos: number): TableToLink | { error: string } {
  const all = tablesIn(doc);
  let found = all.filter((t) => t.from <= pos && pos <= t.to).pop();
  // the cursor in a float's caption or label: its one table
  if (!found) {
    const inFloat = all.filter((t) => t.float && t.float.from <= pos && pos <= t.float.to);
    if (inFloat.length === 1) found = inFloat[0];
  }
  if (!found) return { error: 'The cursor is not in a table.' };
  if (found.kind !== 'environment') return { error: `This table is made by ${found.env} from its data, and is edited there.` };
  if (!found.closed) return { error: `This ${found.env} has no \\end{${found.env}}.` };
  if (found.inDefinition) return { error: 'This table is in a macro’s definition: it is typeset where the macro is used, so it cannot be edited here.' };
  if (!TABLE_WINDOW_ENVS.has(found.env)) return { error: `A ${found.env} is not edited in a table window in this version.` };
  const f = found.float;
  const alone = f !== null && LINKED_FLOATS.has(f.env) && all.filter((t) => t.from >= f.from && t.to <= f.to).length === 1;
  const from = alone ? f.from : found.from;
  const to = alone ? f.to : found.to;
  const label = f?.labels[0] ? doc.slice(f.labels[0].from + 1, f.labels[0].to - 1) : null;
  return { from, to, place: { from: found.from - from, to: found.to - from, env: found.env }, line: found.line, label: label && label.length <= 80 ? label : null };
}

/** The table's environment in a window's text (the link's range as the window has it): the one table in it, or null. */
export function tableInText(text: string): { from: number; to: number; env: string } | null {
  const found = tablesIn(text).filter((t) => t.kind === 'environment' && t.closed && TABLE_WINDOW_ENVS.has(t.env));
  return found.length === 1 ? { from: found[0]!.from, to: found[0]!.to, env: found[0]!.env } : null;
}

const tint = Decoration.mark({ class: 'cm-tf-table-link', attributes: { 'data-table-link': '' } });

export const tableLinks = StateField.define<readonly TableLinkRange[]>({
  create: () => [],
  update(links, tr) {
    let out = links;
    if (tr.docChanged && out.length > 0) out = out.map((l) => mapTableLink(l, tr.changes)).filter((l): l is TableLinkRange => l !== null);
    for (const e of tr.effects) {
      if (e.is(addTableLink)) out = [...out.filter((l) => l.id !== e.value.id), e.value];
      else if (e.is(removeTableLink)) out = out.filter((l) => l.id !== e.value);
    }
    return out;
  },
  provide: (f) => EditorView.decorations.from(f, (links) => Decoration.set(links.filter((l) => l.to > l.from).map((l) => tint.range(l.from, l.to)), true)),
});

export const tableLinkTheme = EditorView.baseTheme({
  '.cm-tf-table-link': { backgroundColor: 'rgba(22, 150, 110, 0.07)' },
  '&dark .cm-tf-table-link': { backgroundColor: 'rgba(80, 200, 160, 0.10)' },
  '.cm-tf-table-gutter .cm-gutterElement': { padding: '0', cursor: 'pointer' },
  '.cm-tf-table-mark': { boxSizing: 'border-box', width: '7px', height: '100%', padding: '0 2px 0 2px' },
  '.cm-tf-table-mark::before': { content: '""', display: 'block', width: '3px', height: '100%', backgroundColor: '#16966e' },
  '.cm-tf-table-mark-first::before': { borderTopLeftRadius: '2px', borderTopRightRadius: '2px' },
  '.cm-tf-table-mark-last::before': { borderBottomLeftRadius: '2px', borderBottomRightRadius: '2px' },
  '.cm-tf-table-mark-pending::before': { backgroundColor: '#d97706' },
  '.cm-tf-table-mark:hover::before': { width: '4px' },
  '&dark .cm-tf-table-mark::before': { backgroundColor: '#50c8a0' },
  '&dark .cm-tf-table-mark-pending::before': { backgroundColor: '#f5a524' },
});

/** The tables whose windows have changes not applied, by link. */
export const tablePending = StateField.define<ReadonlySet<number>>({
  create: () => new Set(),
  update(ids, tr) {
    let out = ids;
    const edit = (): Set<number> => (out === ids ? new Set(ids) : (out as Set<number>));
    for (const e of tr.effects) {
      if (e.is(setTablePending)) {
        if (e.value.pending && !out.has(e.value.id)) out = edit().add(e.value.id);
        else if (!e.value.pending && out.has(e.value.id)) (out = edit()).delete(e.value.id);
      } else if (e.is(removeTableLink) && out.has(e.value)) (out = edit()).delete(e.value);
    }
    return out;
  },
});

/** What a click on a table's gutter mark does: the pane brings the link's window forward. */
export const tableMarkClick = Facet.define<(id: number) => void>();

class TableMark extends GutterMarker {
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
    return o instanceof TableMark && o.id === this.id && o.first === this.first && o.last === this.last && o.pending === this.pending;
  }

  override toDOM(): Node {
    const d = document.createElement('div');
    d.className = `cm-tf-table-mark${this.first ? ' cm-tf-table-mark-first' : ''}${this.last ? ' cm-tf-table-mark-last' : ''}${this.pending ? ' cm-tf-table-mark-pending' : ''}`;
    d.dataset['tableMark'] = String(this.id);
    d.dataset['pending'] = String(this.pending);
    d.title = this.pending ? 'This table is open in a table window, with changes not applied yet. Click to bring the window forward.' : 'This table is open in a table window. Click to bring the window forward.';
    return d;
  }
}

/** The gutter marks of a state: one per line of each open table's range. */
export function tableMarksOf(state: EditorState): RangeSet<GutterMarker> {
  const links = state.field(tableLinks, false) ?? [];
  const pending = state.field(tablePending, false) ?? new Set<number>();
  const doc = state.doc;
  const marks: Array<{ at: number; mark: TableMark }> = [];
  for (const l of links) {
    if (l.to <= l.from || l.to > doc.length) continue;
    const a = doc.lineAt(l.from).number;
    const b = doc.lineAt(l.to).number;
    for (let n = a; n <= b; n++) marks.push({ at: doc.line(n).from, mark: new TableMark(l.id, n === a, n === b, pending.has(l.id)) });
  }
  marks.sort((x, y) => x.at - y.at);
  return RangeSet.of(marks.map((m) => m.mark.range(m.at)));
}

const tableMarks = StateField.define<RangeSet<GutterMarker>>({
  create: (state) => tableMarksOf(state),
  update(marks, tr) {
    const linksChanged = tr.startState.field(tableLinks, false) !== tr.state.field(tableLinks, false);
    const pendingChanged = tr.startState.field(tablePending, false) !== tr.state.field(tablePending, false);
    return linksChanged || pendingChanged || (tr.docChanged && tr.state.field(tableLinks, false)?.length) ? tableMarksOf(tr.state) : marks;
  },
});

const tableGutter = gutter({
  class: 'cm-tf-table-gutter',
  markers: (view) => view.state.field(tableMarks),
  domEventHandlers: {
    mousedown(view, line, event) {
      const t = event.target as HTMLElement | null;
      if (!t?.closest?.('.cm-tf-table-mark')) return false;
      const l = view.state.field(tableLinks, false)?.find((x) => x.to > x.from && x.from <= line.to && x.to >= line.from);
      if (!l) return false;
      event.preventDefault();
      for (const f of view.state.facet(tableMarkClick)) f(l.id);
      return true;
    },
  },
});

/** The link `id` in a state, or null. */
export function tableLinkOf(state: EditorState, id: number): TableLinkRange | null {
  return state.field(tableLinks, false)?.find((l) => l.id === id) ?? null;
}

/** The link whose range holds `pos`, or null. */
export function tableLinkAt(state: EditorState, pos: number): TableLinkRange | null {
  return state.field(tableLinks, false)?.find((l) => l.from <= pos && pos <= l.to) ?? null;
}

export type TableApplyOutcome = { ok: true; spec: TransactionSpec } | { ok: false; reason: 'changed' | 'gone' | 'ambiguous' };

/**
 * The transaction of an Apply: the link's range replaced by `text`, when it holds `base`. A link the
 * state no longer has (its file closed and opened again) is found again as the one place holding
 * `base`. `changes`: other changes of the same buffer in the same Undo step (the preamble's packages).
 */
export function tableApplySpec(state: EditorState, id: number, base: string, text: string, changes: readonly OutsideChange[] = []): TableApplyOutcome {
  let range = tableLinkOf(state, id);
  if (range && state.sliceDoc(range.from, range.to) !== base) return { ok: false, reason: 'changed' };
  if (!range) {
    const doc = state.doc.toString();
    const at = base === '' ? -1 : doc.indexOf(base);
    if (at < 0) return { ok: false, reason: 'gone' };
    if (doc.indexOf(base, at + 1) >= 0) return { ok: false, reason: 'ambiguous' };
    range = { id, from: at, to: at + base.length };
  }
  const change: OutsideChange = { from: range.from, to: range.to, insert: text };
  const shift = changes.filter((c) => c.to <= change.from).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0);
  const at = change.from + shift;
  // the replaced range would collapse in the mapping: the link is set again to the new text
  const out = outsideEditSpec(state, [change, ...changes], TABLE_APPLY_EVENT, [addTableLink.of({ id, from: at, to: at + text.length })]);
  return out.ok ? { ok: true, spec: out.spec } : { ok: false, reason: 'changed' };
}

/** The extensions a buffer needs for table links: the links, their tint, the unapplied state and the gutter mark. */
export function tableLinkExtensions(): Extension {
  return [tableLinks, tablePending, tableMarks, tableGutter, tableLinkTheme];
}
