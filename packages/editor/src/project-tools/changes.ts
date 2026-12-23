/**
 * Change marks in the gutter (handover/project-tools.md, docs/09 §6): lines added, changed and
 * deleted since the repository's HEAD. The app reads HEAD's copy and diffs it with the editor's
 * text off the interface thread; this extension only shows the result and puts lines back.
 *
 * No blinking: marks are mapped through every edit as the user types (they move with the text),
 * and a new diff replaces them in place; a marker equal to the one drawn is not redrawn. A diff
 * computed from an older text (a snapshot) is mapped through the edits made since.
 *
 * Revert This Change is one transaction, one undo step, with the user event `revert.git`: not
 * typing, so the hard-wrap filter (wrap.ts `editKind`) and the environment rename (pairs.ts)
 * leave the restored lines exactly as they were in HEAD.
 */

import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, RangeSet, StateEffect, StateField, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, gutter, GutterMarker, showTooltip, type Tooltip } from '@codemirror/view';

/** As the app's shared/line-diff.ts `ChangeHunk` (this package does not import the app). */
export interface ChangeHunk {
  kind: 'added' | 'changed' | 'deleted';
  from: number;
  to: number;
  old: string;
  oldLine: number;
  oldLines: number;
}

export const REVERT_EVENT = 'revert.git';

interface MarksState {
  snapshot: number;
  /** Changes made since `snapshot` was taken (null: none yet). */
  since: ChangeSet | null;
  hunks: ChangeHunk[];
  /** The hunk whose old text is shown, or -1. */
  open: number;
}

/** Start a diff: the result will carry this number, and edits made from now on are mapped over it. */
export const changeSnapshot = StateEffect.define<number>();
/** A diff's result, in the offsets of the text when `snapshot` was taken. */
export const setChangeHunks = StateEffect.define<{ snapshot: number; hunks: ChangeHunk[] }>();
/** No marks (the file is not in a repository, or HEAD has no copy). */
export const clearChangeHunks = StateEffect.define<null>();
const openHunk = StateEffect.define<number>();

function mapHunk(h: ChangeHunk, changes: ChangeSet): ChangeHunk {
  if (h.kind === 'deleted') {
    const at = changes.mapPos(h.from, 1);
    return { ...h, from: at, to: at };
  }
  const from = changes.mapPos(h.from, -1);
  const to = Math.max(from, changes.mapPos(h.to, 1));
  return { ...h, from, to };
}

export const changeMarksField = StateField.define<MarksState>({
  create: () => ({ snapshot: -1, since: null, hunks: [], open: -1 }),
  update(value, tr) {
    let v = value;
    if (tr.docChanged) {
      v = {
        ...v,
        since: v.since ? v.since.compose(tr.changes) : tr.changes,
        hunks: v.hunks.map((h) => mapHunk(h, tr.changes)),
        open: -1,
      };
    }
    for (const e of tr.effects) {
      if (e.is(changeSnapshot)) v = { ...v, snapshot: e.value, since: null };
      else if (e.is(setChangeHunks)) {
        if (e.value.snapshot !== v.snapshot) continue; // an older diff: a newer one is coming
        const since = v.since;
        const len = tr.state.doc.length;
        const hunks = e.value.hunks
          .map((h) => (since ? mapHunk(h, since) : h))
          .map((h) => ({ ...h, from: Math.min(h.from, len), to: Math.min(h.to, len) }));
        v = { ...v, hunks, open: v.open >= 0 && v.open < hunks.length ? v.open : -1 };
      } else if (e.is(clearChangeHunks)) v = { ...v, hunks: [], open: -1 };
      else if (e.is(openHunk)) v = { ...v, open: e.value };
    }
    if (tr.selection && !tr.docChanged && !tr.effects.some((e) => e.is(openHunk))) v = v.open >= 0 ? { ...v, open: -1 } : v;
    return v;
  },
  provide: (f) => showTooltip.compute([f], (state) => hunkTooltip(state)),
});

class ChangeMarker extends GutterMarker {
  readonly kind: string;
  constructor(kind: string) {
    super();
    this.kind = kind;
  }
  override eq(other: GutterMarker): boolean {
    return other instanceof ChangeMarker && other.kind === this.kind;
  }
  override toDOM(): Node {
    const e = document.createElement('div');
    e.className = `cm-tf-change cm-tf-change-${this.kind}`;
    return e;
  }
}

const MARKERS: Record<string, ChangeMarker> = {
  added: new ChangeMarker('added'),
  changed: new ChangeMarker('changed'),
  'deleted-below': new ChangeMarker('deleted-below'),
  'deleted-above': new ChangeMarker('deleted-above'),
};

const endsWithBreak = (state: EditorState): boolean => state.doc.length > 0 && state.doc.sliceString(state.doc.length - 1) === '\n';

/** The gutter markers: one per line of an added or changed block, one for a deletion. */
function markersOf(state: EditorState): RangeSet<GutterMarker> {
  const { hunks } = state.field(changeMarksField);
  const doc = state.doc;
  const marks: Array<{ from: number; marker: GutterMarker }> = [];
  for (const h of hunks) {
    if (h.kind === 'deleted') {
      if (h.from === 0) marks.push({ from: 0, marker: MARKERS['deleted-above']! });
      else {
        // below the line before the deletion point; at the end of a text without a final line break, below its last line
        const at = h.from >= doc.length && !endsWithBreak(state) ? doc.length : Math.min(h.from, doc.length) - 1;
        marks.push({ from: doc.lineAt(at).from, marker: MARKERS['deleted-below']! });
      }
      continue;
    }
    const first = doc.lineAt(Math.min(h.from, doc.length)).number;
    const last = doc.lineAt(Math.min(h.to, doc.length)).number;
    for (let n = first; n <= last; n++) marks.push({ from: doc.line(n).from, marker: MARKERS[h.kind]! });
  }
  marks.sort((a, b) => a.from - b.from);
  return RangeSet.of(marks.map((m) => m.marker.range(m.from)));
}

/** The hunk shown at a line (a block covering it, else a deletion just below or above it). */
export function hunkAtLine(state: EditorState, lineFrom: number): number {
  const { hunks } = state.field(changeMarksField);
  const line = state.doc.lineAt(lineFrom);
  let found = -1;
  hunks.forEach((h, i) => {
    if (found >= 0) return;
    if (h.kind !== 'deleted') {
      if (h.from <= line.to && h.to >= line.from) found = i;
    } else if (h.from === line.to + 1 || (h.from === 0 && line.number === 1) || (h.from >= state.doc.length && line.to === state.doc.length && !endsWithBreak(state))) found = i;
  });
  return found;
}

/** The transaction that puts a hunk's HEAD lines back (one undo step, not re-wrapped). */
export function revertSpec(state: EditorState, h: ChangeHunk): TransactionSpec {
  const doc = state.doc;
  let change: { from: number; to: number; insert: string };
  if (h.kind === 'changed') change = { from: h.from, to: h.to, insert: h.old };
  else if (h.kind === 'added') {
    // the lines and one line break: after them, or before them at the end of the text
    change = h.to < doc.length ? { from: h.from, to: h.to + 1, insert: '' } : { from: Math.max(0, h.from - 1), to: h.to, insert: '' };
  } else if (h.from < doc.length || endsWithBreak(state)) change = { from: h.from, to: h.from, insert: `${h.old}\n` };
  else change = { from: doc.length, to: doc.length, insert: `\n${h.old}` };
  return { changes: change, userEvent: REVERT_EVENT, annotations: isolateHistory.of('full'), scrollIntoView: true };
}

function hunkTooltip(state: EditorState): Tooltip | null {
  const v = state.field(changeMarksField);
  const h = v.hunks[v.open];
  if (!h) return null;
  return {
    pos: Math.min(h.kind === 'deleted' ? h.from : h.to, state.doc.length),
    above: false,
    arrow: false,
    create: (view) => {
      const dom = document.createElement('div');
      dom.className = 'cm-tf-hunk';
      dom.dataset['testid'] = 'git-hunk';
      const head = document.createElement('div');
      head.className = 'cm-tf-hunk-head';
      head.textContent =
        h.kind === 'added'
          ? 'Added since the last commit'
          : h.oldLines === 1
            ? `In the last commit, line ${h.oldLine}:`
            : `In the last commit, lines ${h.oldLine}–${h.oldLine + h.oldLines - 1}:`;
      dom.append(head);
      if (h.kind !== 'added') {
        const pre = document.createElement('pre');
        pre.className = `cm-tf-hunk-old cm-tf-hunk-${h.kind}`;
        pre.textContent = h.old === '' ? ' ' : h.old;
        dom.append(pre);
      }
      const row = document.createElement('div');
      row.className = 'cm-tf-hunk-buttons';
      const revert = document.createElement('button');
      revert.textContent = 'Revert This Change';
      revert.dataset['testid'] = 'git-revert';
      revert.addEventListener('mousedown', (e) => e.preventDefault());
      revert.addEventListener('click', () => {
        const now = view.state.field(changeMarksField).hunks[view.state.field(changeMarksField).open];
        if (now) view.dispatch(revertSpec(view.state, now));
        view.focus();
      });
      const close = document.createElement('button');
      close.textContent = 'Close';
      close.addEventListener('mousedown', (e) => e.preventDefault());
      close.addEventListener('click', () => {
        view.dispatch({ effects: openHunk.of(-1) });
        view.focus();
      });
      row.append(revert, close);
      dom.append(row);
      return { dom };
    },
  };
}

const changeTheme = EditorView.baseTheme({
  // A thin bar with air on its right: it does not touch the gutter's border beside the text
  // (the whole width, air included, still takes the click).
  '.cm-tf-changes': { width: '8px', paddingLeft: '1px' },
  '.cm-tf-changes .cm-gutterElement': { padding: '0', position: 'relative', cursor: 'pointer' },
  '.cm-tf-change': { position: 'absolute', left: '0', width: '3px', top: '0', bottom: '0' },
  '.cm-tf-change-added': { background: 'var(--tf-git-added, #2da44e)' },
  '.cm-tf-change-changed': { background: 'var(--tf-git-changed, #3b82f6)' },
  '.cm-tf-change-deleted-below, .cm-tf-change-deleted-above': { left: '-1px', width: '5px', height: '0', borderLeft: '5px solid var(--tf-git-deleted, #d73a49)', borderTop: '3px solid transparent', borderBottom: '3px solid transparent', boxSizing: 'border-box' },
  '.cm-tf-change-deleted-below': { top: 'auto', bottom: '-3px' },
  '.cm-tf-change-deleted-above': { top: '-3px' },
  '.cm-tf-hunk': { padding: '6px 8px', maxWidth: '640px', font: '12px/1.4 var(--ui, system-ui, sans-serif)', background: 'var(--bg-pane, #fff)', color: 'var(--fg, #1c1c1e)', border: '1px solid var(--line, #d4d4d1)', borderRadius: '4px', boxShadow: '0 2px 8px var(--shadow, rgba(0,0,0,.15))' },
  '.cm-tf-hunk-head': { color: 'var(--muted, #6b6b70)', marginBottom: '4px' },
  '.cm-tf-hunk-old': { margin: '0 0 6px', padding: '4px 6px', maxHeight: '240px', overflow: 'auto', font: '12px/1.4 var(--mono, ui-monospace, monospace)', whiteSpace: 'pre', borderLeft: '3px solid var(--tf-git-deleted, #d73a49)', background: 'color-mix(in srgb, var(--tf-git-deleted, #d73a49) 8%, transparent)' },
  '.cm-tf-hunk-buttons': { display: 'flex', gap: '6px' },
  '.cm-tf-hunk-buttons button': { font: 'inherit', padding: '2px 8px' },
});

/** The change marks' gutter (with its state). The app feeds it with `setChangeHunks`. */
export function changeGutter(): Extension {
  return [
    changeMarksField,
    gutter({
      class: 'cm-tf-changes',
      markers: (view) => markersOf(view.state),
      domEventHandlers: {
        mousedown(view, line) {
          const i = hunkAtLine(view.state, line.from);
          if (i < 0) return false;
          view.dispatch({ effects: openHunk.of(view.state.field(changeMarksField).open === i ? -1 : i) });
          return true;
        },
      },
    }),
    EditorView.domEventHandlers({
      keydown(e, view) {
        if (e.key === 'Escape' && view.state.field(changeMarksField).open >= 0) {
          view.dispatch({ effects: openHunk.of(-1) });
          return true;
        }
        return false;
      },
    }),
    changeTheme,
  ];
}

/** The marks now, for tests: kind and 1-based first and last line. */
export function changeMarksOf(state: EditorState): Array<{ kind: string; from: number; to: number }> {
  const doc = state.doc;
  return state.field(changeMarksField, false)?.hunks.map((h) => ({ kind: h.kind, from: doc.lineAt(Math.min(h.from, doc.length)).number, to: doc.lineAt(Math.min(h.to, doc.length)).number })) ?? [];
}

/** Open a hunk's popup (tests, and the gutter's click). */
export function openChangeHunk(view: EditorView, index: number): void {
  view.dispatch({ effects: openHunk.of(index) });
}
