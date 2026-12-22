/**
 * Inserting LaTeX constructs (the Insert menu, the toolbar, the symbol palette; docs/09 §6a,
 * docs/11 §5a). A construct is a template with fields:
 *
 *   `${1}`, `${1:placeholder}`  stops for Tab, in order; `${0}` where the cursor ends
 *   a tab character              one indentation unit of the project's settings
 *   `\n`                         a new line at the insertion's own indentation
 *
 * The selection is wrapped, not replaced: it becomes the wrap field (`wrap`, default 1), which
 * is then not a Tab stop. A block construct (an environment, a display) goes on lines of its
 * own, and a selection covering parts of several lines is taken as whole lines, re-indented
 * inside. Every cursor gets the construct; the whole insertion is one undo step; its user event
 * (`insert.construct`) is not typing, so the hard-wrap filter and the environment-rename pairing
 * leave it exactly as inserted.
 *
 * The fields stay live after the insertion: Tab and Shift-Tab move between them (on every
 * cursor at once), Return does what Tab does and Shift-Return makes a new line inside the field,
 * Escape or moving out of the current field ends them.
 */

import { acceptCompletion, completionStatus, startCompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { ChangeSet, EditorSelection, EditorState, Prec, StateEffect, StateField, type Extension, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, keymap, WidgetType, type DecorationSet } from '@codemirror/view';
import { dollarFields, type DollarField } from './latex.ts';
import type { Transform } from './snippets/body.ts';
import { applyTransform } from './snippets/format.ts';
import { newlineSpec, wrapSettings } from './wrap.ts';

/** Mirrors `InsertSpec` of the app's command registry (packages/app/src/shared/commands/types.ts). */
export interface InsertSpec {
  template: string;
  wrap?: number;
  block?: true;
  line?: true;
  items?: true;
  package?: string;
  complete?: true;
}

export const INSERT_EVENT = 'insert.construct';

interface Parsed {
  text: string;
  /** Field number → [from, to) in `text`; several entries for a number are mirrors. */
  fields: Array<{ n: number; from: number; to: number }>;
}

/**
 * Expand a template: tabs to `unit`, each line after the first prefixed with `indent`, the
 * wrap field filled with `fill` (its own lines given the field's indentation).
 */
export function expandTemplate(template: string, unit: string, indent: string, wrap: number, fill: string | null): Parsed {
  let text = '';
  const fields: Parsed['fields'] = [];
  let i = 0;
  const t = template;
  while (i < t.length) {
    const ch = t[i]!;
    if (ch === '$' && t[i + 1] === '{') {
      const m = /^\$\{(\d+)(?::((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*))?\}/.exec(t.slice(i));
      if (m) {
        const n = Number(m[1]);
        let content = m[2] ?? '';
        if (n === wrap && fill !== null && n !== 0) {
          const lineStart = text.lastIndexOf('\n') + 1;
          const fieldIndent = /^[ \t]*/.exec(text.slice(lineStart))![0];
          content = fill.replace(/\n/g, '\n' + fieldIndent);
        }
        const from = text.length;
        text += content;
        fields.push({ n, from, to: text.length });
        i += m[0].length;
        continue;
      }
    }
    if (ch === '\n') {
      text += '\n' + indent;
      i++;
      continue;
    }
    if (ch === '\t') {
      text += unit;
      i++;
      continue;
    }
    text += ch;
    i++;
  }
  return { text, fields };
}

/** Common leading whitespace of the non-blank lines, and the lines without it. */
function dedent(lines: string[]): { indent: string; lines: string[] } {
  let common: string | null = null;
  for (const l of lines) {
    if (l.trim() === '') continue;
    const ws = /^[ \t]*/.exec(l)![0];
    if (common === null) common = ws;
    else {
      let k = 0;
      while (k < common.length && k < ws.length && common[k] === ws[k]) k++;
      common = common.slice(0, k);
    }
  }
  const c = common ?? '';
  return { indent: c, lines: lines.map((l) => (l.startsWith(c) ? l.slice(c.length) : l.trimStart())) };
}

interface Planned {
  from: number;
  to: number;
  insert: string;
  /** Tab stops in order, relative to `from`: each a [from, to). */
  stops: Array<[number, number]>;
  /** Index into `stops` of the one selected first. */
  first: number;
}

function planOne(state: EditorState, range: { from: number; to: number }, spec: InsertSpec): Planned {
  const unit = state.facet(indentUnit);
  const doc = state.doc;
  let { from, to } = range;
  const wrap = spec.wrap ?? 1;
  let fill: string | null = from < to ? doc.sliceString(from, to) : null;
  // a list's \item lines go where the wrapper puts them (`itemIndent`): at the list's level, as
  // AUCTeX does, or one unit inside it
  const item = spec.items && state.facet(wrapSettings).itemIndent === 'nested' ? '\t\\item' : '\\item';
  let template = spec.items ? spec.template.replace(/^\t*\\item/gm, item) : spec.template;
  const startLine = doc.lineAt(from);
  let indent = /^[ \t]*/.exec(startLine.text)![0];
  let prefix = '';
  let suffix = '';

  if (spec.block || spec.items) {
    const endLine = doc.lineAt(to > from && doc.lineAt(to).from === to ? to - 1 : to);
    const multi = fill !== null && endLine.number > startLine.number;
    const wholeLines = multi || (fill !== null && from === startLine.from + indent.length && to === endLine.to);
    if (wholeLines) {
      // take the lines whole, re-indented inside the construct
      from = startLine.from;
      to = endLine.to;
      const d = dedent(doc.sliceString(from, to).split('\n'));
      indent = d.indent;
      fill = d.lines.join('\n');
      prefix = indent;
    } else {
      const before = doc.sliceString(startLine.from, from);
      const lastLine = doc.lineAt(to);
      const after = doc.sliceString(to, lastLine.to);
      if (before.trim() !== '') prefix = '\n' + indent;
      if (after.trim() !== '') suffix = '\n' + indent;
      if (before.trim() === '' && before.length > 0 && from > startLine.from) {
        // the cursor is in the line's indentation: the construct starts at the indentation
        prefix = '';
      }
    }
    if (spec.items && fill !== null) {
      const m = /^\\begin\{([^}]*)\}/.exec(template);
      const env = m ? m[1]! : 'itemize';
      const items = fill.split('\n').filter((l) => l.trim() !== '').map((l) => `${item} ${l.trim()}`);
      template = `\\begin{${env}}\n${items.join('\n')}\${0}\n\\end{${env}}`;
      fill = null;
    }
  } else if (spec.line) {
    const before = doc.sliceString(startLine.from, from);
    if (before.trim() !== '') prefix = '\n' + indent;
  }

  const parsed = expandTemplate(template, unit, indent, wrap, fill);
  const filled = fill !== null && parsed.fields.some((f) => f.n === wrap);
  if (fill !== null && !filled && !spec.block) {
    // nothing to wrap the selection in: it stays, and the construct follows it
    prefix = doc.sliceString(from, to) + prefix;
  }
  const numbers = [...new Set(parsed.fields.map((f) => f.n))].filter((n) => n !== 0 && !(filled && n === wrap)).sort((a, b) => a - b);
  const stops: Array<[number, number]> = [];
  for (const n of numbers) {
    const f = parsed.fields.find((x) => x.n === n)!;
    stops.push([prefix.length + f.from, prefix.length + f.to]);
  }
  const zero = parsed.fields.find((f) => f.n === 0);
  const end = zero ? prefix.length + zero.from : prefix.length + parsed.text.length;
  stops.push([end, end]);
  return { from, to, insert: prefix + parsed.text + suffix, stops, first: 0 };
}

/**
 * The transaction inserting `spec` at every selection range, with its stops, the ranges it writes
 * (one per cursor) and the text it gives each stop.
 */
export function insertTransaction(
  state: EditorState,
  spec: InsertSpec,
): TransactionSpec & { stops: Array<Array<[number, number]>>; spans: Array<[number, number]>; given: string[] } {
  const plans: Planned[] = [];
  for (const r of [...state.selection.ranges].sort((a, b) => a.from - b.from)) {
    const p = planOne(state, r, spec);
    const prev = plans[plans.length - 1];
    if (prev && p.from < prev.to) continue; // overlaps the previous cursor's insertion
    plans.push(p);
  }
  let delta = 0;
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  const perCursor: Array<Array<[number, number]>> = [];
  const spans: Array<[number, number]> = [];
  const ranges = [];
  for (const p of plans) {
    const base = p.from + delta;
    changes.push({ from: p.from, to: p.to, insert: p.insert });
    spans.push([base, base + p.insert.length]);
    const abs = p.stops.map(([a, b]) => [base + a, base + b] as [number, number]);
    perCursor.push(abs);
    const [a, b] = abs[p.first]!;
    ranges.push(EditorSelection.range(a, b));
    delta += p.insert.length - (p.to - p.from);
  }
  // stops by index across cursors: Tab moves every cursor to its next field together
  const count = Math.max(0, ...perCursor.map((s) => s.length));
  const stops: Array<Array<[number, number]>> = [];
  for (let i = 0; i < count; i++) stops.push(perCursor.map((s) => s[Math.min(i, s.length - 1)]!));
  const first = plans[0];
  const given = first ? first.stops.map(([a, b]) => first.insert.slice(a, b)) : [];
  return {
    changes,
    selection: EditorSelection.create(ranges.length ? ranges : [EditorSelection.cursor(state.selection.main.head)]),
    scrollIntoView: true,
    userEvent: INSERT_EVENT,
    annotations: isolateHistory.of('full'),
    stops,
    spans,
    given,
  };
}

// ------------------------------------------------------------------------- live fields

/**
 * Live fields (docs/09 §6a, docs/18 §4). `stops[i]` holds stop i's ranges: one per cursor for an
 * Insert construct, and a snippet's mirrors beside its primary (first): reaching a stop selects
 * all of them, so typing edits them together. A range a change swallows whole (typing over a
 * field that held other fields) is dropped, and a stop left with none is skipped.
 *
 * A snippet also has transformed mirrors (recomputed in the transaction that changed their
 * stop), choices (a completion list when the stop is reached), live code (computed elsewhere,
 * snippets/editor.ts) and, when it was expanded inside another snippet's field, that snippet's
 * fields (`outer`), which go on when its own end.
 */
export interface Fields {
  /** stops[i]: stop i's ranges (cursors, or a primary and its mirrors). */
  stops: Array<Array<[number, number]>>;
  active: number;
  /** Transformed mirrors of stop `stop` (an index into `stops`): its first range, transformed. */
  transforms?: Array<{ stop: number; range: [number, number]; transform: Transform }>;
  /** Per stop index: the values of a choice. */
  choices?: Array<readonly string[] | null>;
  /** Live code: text computed from the fields (snippets/editor.ts fills it), with its file's globals. */
  live?: Array<{ range: [number, number]; source: string; line: number; key: string; globals?: ReadonlyArray<{ source: string; line: number }>; file?: string }>;
  /** Per stop index: the snippet's field number (`t[n]` in live code). */
  numbers?: number[];
  /** The fields this snippet was expanded inside. */
  outer?: Fields | null;
  /** The insertion that made these fields (field-hold.ts holds its diagnostics while a field is unfilled). */
  origin?: FieldsOrigin;
}

/**
 * Where fields came from: one insertion (a construct at every cursor, or a snippet's expansion),
 * the text it wrote (one range per cursor, mapped as the fields are), and each stop's text as it
 * wrote it (empty, or a suggestion such as `environment`), by stop index: a stop that still holds
 * it, or nothing, is unfilled. Null: the stop holds the user's own text (the selection a snippet
 * wraps), and is unfilled only when empty.
 */
export interface FieldsOrigin {
  id: number;
  spans: Array<[number, number]>;
  given: Array<string | null>;
}

let insertions = 0;

/** The origin of fields an insertion is about to make. */
export function fieldsOrigin(spans: Array<[number, number]>, given: Array<string | null>): FieldsOrigin {
  return { id: ++insertions, spans, given };
}

export const setFields = StateEffect.define<Fields | null>();

/** Is `[a, b]` swallowed by one of the changes (replaced together with text around it)? */
function swallowed(changes: ChangeSet, a: number, b: number): boolean {
  let hit = false;
  changes.iterChangedRanges((fromA, toA) => {
    if (!hit && fromA <= a && b <= toA && (fromA < a || b < toA)) hit = true;
  });
  return hit;
}

/** Fields mapped through changes: stops grow with typing at their edges; mirrors that compute shrink. */
export function mapFields(v: Fields, changes: ChangeSet): Fields {
  const stops = v.stops.map((s) => s.filter(([a, b]) => !swallowed(changes, a, b)).map(([a, b]) => [changes.mapPos(a, -1), changes.mapPos(b, 1)] as [number, number]));
  const inward = ([a, b]: [number, number]): [number, number] => {
    const x = changes.mapPos(a, 1);
    return [x, Math.max(x, changes.mapPos(b, -1))];
  };
  return {
    ...v,
    stops,
    ...(v.transforms ? { transforms: v.transforms.filter((t) => !swallowed(changes, t.range[0], t.range[1])).map((t) => ({ ...t, range: inward(t.range) })) } : {}),
    ...(v.live ? { live: v.live.filter((l) => !swallowed(changes, l.range[0], l.range[1])).map((l) => ({ ...l, range: inward(l.range) })) } : {}),
    ...(v.outer ? { outer: mapFields(v.outer, changes) } : {}),
    ...(v.origin ? { origin: { ...v.origin, spans: v.origin.spans.map(([a, b]) => [changes.mapPos(a, -1), changes.mapPos(b, 1)] as [number, number]) } } : {}),
  };
}

/** Is every selection range inside the current stop? */
function inside(v: Fields, sel: EditorSelection): boolean {
  const current = v.stops[v.active] ?? [];
  return sel.ranges.every((r) => current.some(([a, b]) => r.from >= a && r.to <= b));
}

/**
 * An empty field: a pill with nothing in it at the position the field holds. The current one is
 * drawn as two halves, one before the position and one after it, so the caret, which stands at
 * the position, is inside the pill and not at its left edge.
 */
class EmptyField extends WidgetType {
  readonly active: boolean;
  readonly part: 'whole' | 'left' | 'right';
  constructor(active: boolean, part: 'whole' | 'left' | 'right') {
    super();
    this.active = active;
    this.part = part;
  }
  override eq(other: EmptyField): boolean {
    return other.active === this.active && other.part === this.part;
  }
  toDOM(): HTMLElement {
    const s = document.createElement('span');
    s.className = ['cm-tf-field', 'cm-tf-field-empty', ...(this.active ? ['cm-tf-field-active'] : []), ...(this.part === 'whole' ? [] : [`cm-tf-field-empty-${this.part}`])].join(' ');
    s.setAttribute('aria-hidden', 'true');
    return s;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

const fieldMark = Decoration.mark({ class: 'cm-tf-field' });
const activeMark = Decoration.mark({ class: 'cm-tf-field cm-tf-field-active' });
const emptyWidget = Decoration.widget({ widget: new EmptyField(false, 'whole'), side: 1 });
const activeEmptyLeft = Decoration.widget({ widget: new EmptyField(true, 'left'), side: -1 });
const activeEmptyRight = Decoration.widget({ widget: new EmptyField(true, 'right'), side: 1 });

export const insertFields = StateField.define<Fields | null>({
  create: () => null,
  update(value, tr) {
    let v: Fields | null = value;
    let set = false;
    for (const e of tr.effects)
      if (e.is(setFields)) {
        v = e.value;
        set = true;
      }
    if (v === null) return null;
    if (!set && tr.docChanged) v = mapFields(v, tr.changes);
    if (tr.selection || tr.docChanged) {
      // the fields end when the cursor leaves the current one; a snippet's outer fields go on
      // if the cursor is inside theirs
      let f: Fields | null = v;
      while (f && !inside(f, tr.newSelection)) f = f.outer ?? null;
      return f;
    }
    return v;
  },
  // Lowest precedence: a mark of lower precedence is the outer element, so a field's pill is
  // one element around the highlighted tokens inside it, split only at line ends.
  provide: (f) =>
    Prec.lowest(
      EditorView.decorations.from(f, (v): DecorationSet => {
        if (v === null) return Decoration.none;
        const decos = [];
        for (let session: Fields | null | undefined = v, depth = 0; session; session = session.outer, depth++) {
          const from = depth === 0 ? session.active : session.active + 1;
          for (let i = from; i < session.stops.length - 1; i++) {
            const active = depth === 0 && i === session.active;
            for (const [a, b] of session.stops[i]!) {
              if (a < b) decos.push((active ? activeMark : fieldMark).range(a, b));
              else if (active) decos.push(activeEmptyLeft.range(a), activeEmptyRight.range(a));
              else decos.push(emptyWidget.range(a));
            }
          }
        }
        return Decoration.set(decos, true);
      }),
    ),
});

/**
 * Transformed mirrors follow their stop in the same transaction (one undo step): after a change,
 * each is recomputed from its stop's first range and replaced where it differs.
 */
const transformFollower = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr;
  const before = tr.startState.field(insertFields, false);
  if (!before?.transforms?.length || tr.effects.some((e) => e.is(setFields))) return tr;
  const mapped = mapFields(before, tr.changes);
  const doc = tr.newDoc;
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (const t of mapped.transforms ?? []) {
    const src = mapped.stops[t.stop]?.[0];
    if (!src) continue;
    const want = applyTransform(doc.sliceString(src[0], src[1]), t.transform);
    if (doc.sliceString(t.range[0], t.range[1]) !== want) changes.push({ from: t.range[0], to: t.range[1], insert: want });
  }
  if (changes.length === 0) return tr;
  const cs = ChangeSet.of(changes, doc.length);
  const after = mapFields({ ...mapped, transforms: undefined }, cs);
  // the transformed ranges are exactly what was written
  const transforms = (mapped.transforms ?? []).map((t) => {
    const c = changes.find((x) => x.from === t.range[0] && x.to === t.range[1]);
    const from = cs.mapPos(t.range[0], c ? -1 : 1);
    return { ...t, range: [from, c ? from + c.insert.length : Math.max(from, cs.mapPos(t.range[1], -1))] as [number, number] };
  });
  return [tr, { changes: cs, effects: setFields.of({ ...after, transforms }), sequential: true }];
});

/** The transaction moving to the next (1) or previous (-1) field, or null when no fields are live. */
export function fieldMove(state: EditorState, dir: 1 | -1): TransactionSpec | null {
  const v = state.field(insertFields, false);
  if (!v) return null;
  let next = v.active + dir;
  // stops whose ranges were all swallowed are skipped (the last, where the cursor ends, never is)
  while (next >= 0 && next < v.stops.length - 1 && v.stops[next]!.length === 0) next += dir;
  if (next < 0) return {};
  if (next >= v.stops.length) return { effects: setFields.of(v.outer ?? null) };
  const ranges = v.stops[next]!.map(([a, b]) => EditorSelection.range(a, b));
  if (ranges.length === 0) return { effects: setFields.of(v.outer ?? null) };
  const last = next === v.stops.length - 1;
  return {
    selection: EditorSelection.create(ranges),
    effects: setFields.of(last ? (v.outer ?? null) : { ...v, active: next }),
    scrollIntoView: true,
    userEvent: 'select',
  };
}

/** The values of the current stop's choice, with its range, or null. */
export function activeChoice(state: EditorState): { from: number; to: number; options: readonly string[] } | null {
  const v = state.field(insertFields, false);
  const options = v?.choices?.[v.active];
  const r = v?.stops[v.active]?.[0];
  if (!v || !options || !r) return null;
  return { from: r[0], to: r[1], options };
}

/** Completion of a choice's values while its stop is current (texCompletion's sources). */
export function choiceCompletionSource(ctx: CompletionContext): CompletionResult | null {
  const c = activeChoice(ctx.state);
  if (!c || ctx.pos < c.from || ctx.pos > c.to) return null;
  return { from: c.from, to: c.to, options: c.options.map((label, i) => ({ label, type: 'text', boost: -i })), filter: ctx.explicit ? false : true };
}

function moveField(view: EditorView, dir: 1 | -1): boolean {
  const spec = fieldMove(view.state, dir);
  if (!spec) return false;
  view.dispatch(spec);
  if (activeChoice(view.state)) startCompletion(view);
  return true;
}

export const nextInsertField = (view: EditorView): boolean => moveField(view, 1);
export const previousInsertField = (view: EditorView): boolean => moveField(view, -1);

/**
 * Return in a field does what Tab does: what was typed stays, and the cursor goes to the next
 * field, or past the last one to where the insertion ends, and the fields end. An open completion
 * list takes Return first (its own key comes earlier; checked here too, whatever the order).
 * Outside fields, false: Return is the editor's own.
 */
export const enterInsertField = (view: EditorView): boolean => {
  if (!hasInsertFields(view.state)) return false;
  if (completionStatus(view.state) === 'active' && acceptCompletion(view)) return true;
  return moveField(view, 1);
};

/**
 * Shift-Return in a field: a new line inside it, as Return makes one elsewhere (wrap.ts
 * `newlineSpec`: the wrapper's indentation, a kept break in a paragraph), except that only the
 * selection is replaced, so the field grows and stays current.
 */
export const newlineInInsertField = (view: EditorView): boolean => {
  if (!hasInsertFields(view.state)) return false;
  view.dispatch(newlineSpec(view.state, true));
  return true;
};

export function hasInsertFields(state: EditorState): boolean {
  return state.field(insertFields, false) != null;
}

/**
 * Fields are olive pills, long and low, with a hairline border; the current one is darker, its
 * border doubled by a hairline shadow. An empty field is an empty pill. The fill is translucent,
 * so the selection of the current field's text shows through it. Colours are the window's
 * `--field-*` variables (light and dark in the app's styles.css; custom properties reach into
 * the editor's shadow root), with the light ones as fall-backs.
 */
const fieldTheme = EditorView.baseTheme({
  '.cm-tf-field': {
    backgroundColor: 'var(--field-fill, rgba(153, 153, 0, 0.3))',
    border: '0.5px solid var(--field-border, #666600)',
    borderRadius: '999px',
    padding: '0 0.6em',
    margin: '0 2px',
    boxDecorationBreak: 'clone',
    WebkitBoxDecorationBreak: 'clone',
  },
  '.cm-tf-field-active': {
    backgroundColor: 'var(--field-fill-active, rgba(153, 153, 0, 0.52))',
    borderColor: 'var(--field-border-active, #4d4d00)',
    boxShadow: '0 0 0 0.5px var(--field-border-active, #4d4d00)',
  },
  // a suggestion is read as one thing, in the text's colour, not highlighted as TeX
  '.cm-tf-field, .cm-tf-field *': { color: 'var(--fg, #1c1c1e)' },
  '&.cm-tf-fields-live .cm-selectionMatch': { backgroundColor: 'transparent' },
  '.cm-tf-field-empty': {
    display: 'inline-block',
    minWidth: '2.2em',
    height: '1.05em',
    padding: '0',
    verticalAlign: 'text-bottom',
    boxSizing: 'border-box',
  },
  // the current empty field's two halves, the caret between them: one pill, no seam (a 1px
  // border stands for the hairline border and its shadow, which would draw a line at the join)
  '.cm-tf-field-empty-left, .cm-tf-field-empty-right': {
    minWidth: '1.1em',
    borderWidth: '1px',
    boxShadow: 'none',
  },
  '.cm-tf-field-empty-left': {
    borderRightWidth: '0',
    borderRadius: '999px 0 0 999px',
    marginRight: '0',
  },
  '.cm-tf-field-empty-right': {
    borderLeftWidth: '0',
    borderRadius: '0 999px 999px 0',
    marginLeft: '0',
  },
});

/**
 * While fields are live the editor carries `cm-tf-fields-live`, and the other occurrences of
 * the selected text are not marked: the current field is selected, and a one-letter
 * suggestion (an integral's `a`) would otherwise light up every `a` in the view.
 */
const fieldsLive = EditorView.editorAttributes.compute([insertFields], (state) =>
  state.field(insertFields, false) ? { class: 'cm-tf-fields-live' } : ({} as Record<string, string>),
);

/**
 * The live empty fields directly between two `$`, for the tokeniser (latex.ts `dollarFields`):
 * `mk` leaves `$|$`, which it then reads as an empty inline formula rather than as `$$`. Every
 * stop of every snippet still live counts, the current one or not.
 */
const emptyDollarFields = dollarFields.compute([insertFields], (state): readonly DollarField[] => {
  const out: DollarField[] = [];
  for (let f = state.field(insertFields, false) ?? null; f; f = f.outer ?? null) {
    for (const ranges of f.stops) {
      for (const [a, b] of ranges) {
        if (a !== b || a === 0 || state.doc.sliceString(a - 1, a + 1) !== '$$') continue;
        const line = state.doc.lineAt(a);
        if (!out.some((x) => x.line === line.number && x.column === a - line.from)) out.push({ line: line.number, text: line.text, column: a - line.from });
      }
    }
  }
  return out;
});

/**
 * The fields' state, decorations and keys (Tab, Shift-Tab, Return, Shift-Return, Escape while
 * fields are live). The keymap is the highest precedence, ahead of the editor's Return
 * (`insertNewlineTeX`, `.bib`'s `bibNewline`); Vim and Emacs see keys before any keymap: Emacs
 * passes Return on, Vim in insert mode too, Vim's normal mode keeps its own Return.
 */
export function insertSupport(): Extension {
  return [
    insertFields,
    emptyDollarFields,
    transformFollower,
    fieldTheme,
    fieldsLive,
    Prec.highest(
      keymap.of([
        { key: 'Tab', run: nextInsertField },
        { key: 'Shift-Tab', run: previousInsertField },
        { key: 'Enter', run: enterInsertField, shift: newlineInInsertField },
        {
          key: 'Escape',
          run: (view) => {
            if (!hasInsertFields(view.state)) return false;
            view.dispatch({ effects: setFields.of(null) });
            return true;
          },
        },
      ]),
    ),
  ];
}

/** The whole insertion as one transaction spec, live fields included. */
export function constructSpec(state: EditorState, spec: InsertSpec): TransactionSpec {
  const { stops, spans, given, ...tr } = insertTransaction(state, spec);
  const live = stops.length > 1 ? { stops, active: 0, origin: fieldsOrigin(spans, given) } : null;
  return { ...tr, effects: setFields.of(live) };
}

/** Insert `spec` at every cursor of the view, with live fields. */
export function insertConstruct(view: EditorView, spec: InsertSpec): boolean {
  if (view.state.readOnly) return false;
  view.dispatch(constructSpec(view.state, spec));
  if (spec.complete) {
    const sel = view.state.selection.main;
    if (sel.empty) startCompletion(view);
  }
  return true;
}

// ------------------------------------------------------------------------- environments

/** The environments open at `pos`, innermost first (comments skipped). */
export function openEnvironmentsAt(state: EditorState, pos: number): Array<{ name: string; indent: string }> {
  const stack: Array<{ name: string; indent: string }> = [];
  const last = state.doc.lineAt(pos).number;
  const first = Math.max(1, last - 5000);
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    const text = line.text.slice(0, Math.min(line.length, pos - line.from)).replace(/(^|[^\\])((?:\\\\)*)%.*$/, '$1$2');
    const re = /\\(begin|end)\s*\{([^{}\\%]*)\}/g;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      if (m[1] === 'begin') stack.push({ name: m[2]!, indent: /^[ \t]*/.exec(line.text)![0] });
      else {
        let i = stack.length - 1;
        while (i >= 0 && stack[i]!.name !== m[2]) i--;
        if (i >= 0) stack.length = i;
      }
    }
  }
  return stack.reverse();
}

/** Every environment name the text begins, most used first. */
export function environmentsUsed(text: string): string[] {
  const count = new Map<string, number>();
  const re = /\\begin\s*\{([^{}\\%\s]+)\}/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) count.set(m[1]!, (count.get(m[1]!) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([n]) => n);
}

/**
 * Close Environment: `\end{…}` for the innermost `\begin` still open at the cursor, at that
 * `\begin`'s indentation (on a line of its own when the line has text before the cursor).
 */
export function closeEnvironmentSpec(state: EditorState): TransactionSpec | null {
  const head = state.selection.main.head;
  const open = openEnvironmentsAt(state, head)[0];
  if (!open) return null;
  const line = state.doc.lineAt(head);
  const before = state.doc.sliceString(line.from, head);
  const end = `\\end{${open.name}}`;
  const blank = before.trim() === '';
  const from = blank ? line.from : head;
  const insert = blank ? open.indent + end : '\n' + open.indent + end;
  return {
    changes: { from, to: head, insert },
    selection: EditorSelection.cursor(from + insert.length),
    scrollIntoView: true,
    userEvent: INSERT_EVENT,
    annotations: isolateHistory.of('full'),
  };
}

export function closeEnvironment(view: EditorView): boolean {
  const spec = closeEnvironmentSpec(view.state);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

// ------------------------------------------------------------------------- packages

/** Packages the text loads with `\usepackage`/`\RequirePackage` (its preamble, comments skipped). */
export function packagesLoaded(text: string): Set<string> {
  const end = text.search(/\\begin\s*\{document\}/);
  const pre = (end >= 0 ? text.slice(0, end) : text).replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');
  const out = new Set<string>();
  const re = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) for (const p of m[1]!.split(',')) if (p.trim()) out.add(p.trim());
  return out;
}

/**
 * Where `\usepackage{pkg}` goes in a main file: after the last `\usepackage` of the preamble,
 * else after `\documentclass`. Null when the text has neither (not a main file).
 */
export function usepackageChange(text: string, pkg: string): { from: number; insert: string } | null {
  const end = text.search(/\\begin\s*\{document\}/);
  const pre = end >= 0 ? text.slice(0, end) : text;
  let at = -1;
  const re = /^[ \t]*\\usepackage\b.*$/gm;
  for (let m = re.exec(pre); m !== null; m = re.exec(pre)) at = m.index + m[0].length;
  if (at < 0) {
    const dc = /^[ \t]*\\documentclass\b.*$/m.exec(pre);
    if (!dc) return null;
    at = dc.index + dc[0].length;
  }
  return { from: at, insert: `\n\\usepackage{${pkg}}` };
}
