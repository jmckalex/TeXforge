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
 * cursor at once), Escape or moving out of the current field ends them.
 */

import { startCompletion } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, Prec, StateEffect, StateField, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, keymap, WidgetType, type DecorationSet } from '@codemirror/view';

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
  let template = spec.template;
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
      const items = fill.split('\n').filter((l) => l.trim() !== '').map((l) => `\t\\item ${l.trim()}`);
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

/** The transaction inserting `spec` at every selection range, or null when there is none to make. */
export function insertTransaction(state: EditorState, spec: InsertSpec): TransactionSpec & { stops: Array<Array<[number, number]>> } {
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
  const ranges = [];
  for (const p of plans) {
    const base = p.from + delta;
    changes.push({ from: p.from, to: p.to, insert: p.insert });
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
  return {
    changes,
    selection: EditorSelection.create(ranges.length ? ranges : [EditorSelection.cursor(state.selection.main.head)]),
    scrollIntoView: true,
    userEvent: INSERT_EVENT,
    annotations: isolateHistory.of('full'),
    stops,
  };
}

// ------------------------------------------------------------------------- live fields

interface Fields {
  /** stops[i][c]: stop i of cursor c. */
  stops: Array<Array<[number, number]>>;
  active: number;
}

const setFields = StateEffect.define<Fields | null>();

class EmptyField extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const s = document.createElement('span');
    s.className = 'cm-tf-field-empty';
    s.setAttribute('aria-hidden', 'true');
    return s;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

const fieldMark = Decoration.mark({ class: 'cm-tf-field' });
const activeMark = Decoration.mark({ class: 'cm-tf-field cm-tf-field-active' });
const emptyWidget = Decoration.widget({ widget: new EmptyField(), side: 1 });

export const insertFields = StateField.define<Fields | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFields)) return e.value;
    if (value === null) return null;
    let v = value;
    if (tr.docChanged) {
      v = {
        active: v.active,
        stops: v.stops.map((s) => s.map(([a, b]) => [tr.changes.mapPos(a, -1), tr.changes.mapPos(b, 1)] as [number, number])),
      };
    }
    if (tr.selection || tr.docChanged) {
      // the fields end when the cursor leaves the current one
      const current = v.stops[v.active] ?? [];
      const inside = tr.newSelection.ranges.every((r) => current.some(([a, b]) => r.from >= a && r.to <= b));
      if (!inside) return null;
    }
    return v;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (v): DecorationSet => {
      if (v === null) return Decoration.none;
      const decos = [];
      for (let i = v.active; i < v.stops.length - 1; i++) {
        for (const [a, b] of v.stops[i]!) {
          if (a < b) decos.push((i === v.active ? activeMark : fieldMark).range(a, b));
          else decos.push(emptyWidget.range(a));
        }
      }
      return Decoration.set(decos, true);
    }),
});

/** The transaction moving to the next (1) or previous (-1) field, or null when no fields are live. */
export function fieldMove(state: EditorState, dir: 1 | -1): TransactionSpec | null {
  const v = state.field(insertFields, false);
  if (!v) return null;
  const next = v.active + dir;
  if (next < 0) return {};
  if (next >= v.stops.length) return { effects: setFields.of(null) };
  const ranges = v.stops[next]!.map(([a, b]) => EditorSelection.range(a, b));
  const last = next === v.stops.length - 1;
  return {
    selection: EditorSelection.create(ranges),
    effects: setFields.of(last ? null : { stops: v.stops, active: next }),
    scrollIntoView: true,
    userEvent: 'select',
  };
}

function moveField(view: EditorView, dir: 1 | -1): boolean {
  const spec = fieldMove(view.state, dir);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

export const nextInsertField = (view: EditorView): boolean => moveField(view, 1);
export const previousInsertField = (view: EditorView): boolean => moveField(view, -1);
export function hasInsertFields(state: EditorState): boolean {
  return state.field(insertFields, false) != null;
}

const fieldTheme = EditorView.baseTheme({
  '.cm-tf-field': { backgroundColor: 'rgba(80, 140, 230, 0.10)', borderRadius: '2px' },
  '.cm-tf-field-active': { backgroundColor: 'rgba(80, 140, 230, 0.18)', outline: '1px solid rgba(80, 140, 230, 0.45)' },
  '.cm-tf-field-empty': { display: 'inline-block', width: '0.45em', height: '1em', verticalAlign: 'text-bottom', borderBottom: '1px solid rgba(80, 140, 230, 0.7)' },
});

/** The fields' state, decorations and keys (Tab, Shift-Tab, Escape while fields are live). */
export function insertSupport(): Extension {
  return [
    insertFields,
    fieldTheme,
    Prec.highest(
      keymap.of([
        { key: 'Tab', run: nextInsertField },
        { key: 'Shift-Tab', run: previousInsertField },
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
  const { stops, ...tr } = insertTransaction(state, spec);
  const live = stops.length > 1 ? { stops, active: 0 } : null;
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
