/**
 * Snippets in the editor (docs/18 §5): Tab expands a trigger, automatic snippets expand as they
 * are typed, visual ones wrap a selection typed over; each expansion is one transaction with
 * live fields (insert.ts). Declarative snippets expand here, synchronously; a snippet with code
 * asks the script host (the app's worker) and expands when it answers, if its trigger is still
 * there.
 */

import { startCompletion } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { ChangeSet, EditorSelection, Facet, Prec, Transaction, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { activeChoice, fieldsOrigin, INSERT_EVENT, insertFields, mapFields, setFields, type Fields } from '../insert.ts';
import { testCondition, type ContextFacts } from './condition.ts';
import { expandBody, type Expansion } from './expand.ts';
import { macroRecording } from './macro.ts';
import { oneStepSupport } from './one-step.ts';
import { SnippetLibrary, type GlobalCode, type Match, type Snippet } from './library.ts';
import { contextFactsAt } from './tex-context.ts';

/** What a snippet's code needs from the app (snippets/script-api.ts in the app answers it). */
export interface SnippetCodeRequest {
  snippet: Snippet;
  /** The library's `global js` blocks of the snippet's file. */
  globals: GlobalCode[];
  /** The trigger's match (`match` and `tf.match` in code). */
  captures: string[];
  state: EditorState;
  /** Where the trigger starts and the cursor is. */
  from: number;
  to: number;
}

export interface SnippetCodeResult {
  /** The `context js:` condition held (true when there is none). */
  ok: boolean;
  /** One-time code's results, in order. */
  code: string[];
  /** A problem to show (the snippet then does not expand). */
  error?: string;
}

export interface ScriptHost {
  snippetCode(req: SnippetCodeRequest): Promise<SnippetCodeResult>;
  /** Live code (`` `!js t[1]` ``): its text for the fields' current texts. */
  liveCode?(req: { source: string; line: number; globals: GlobalCode[]; fields: string[]; state: EditorState; file: string }): Promise<string | null>;
}

export interface SnippetConfig {
  library: SnippetLibrary;
  /** Snippets on at all; automatic ones on. */
  enabled: boolean;
  auto: boolean;
  /** The file being edited (for `$FILENAME` …), project-relative. */
  file?: () => string | null;
  scripts?: ScriptHost | null;
  /** A problem for the user (a snippet that could not run). */
  report?: (message: string) => void;
}

const EMPTY: SnippetConfig = { library: SnippetLibrary.empty(), enabled: true, auto: true };

export const snippetConfig = Facet.define<SnippetConfig, SnippetConfig>({
  combine: (vs) => vs[vs.length - 1] ?? EMPTY,
});

// ------------------------------------------------------------------------- finding

/**
 * The snippets that could expand at the cursor now, best first: one empty cursor, a trigger
 * ending at it, a context that holds (its declarative part; code decides the rest).
 */
export function findMatches(state: EditorState, auto: boolean): Match[] {
  const cfg = state.facet(snippetConfig);
  if (!cfg.enabled || (auto && !cfg.auto)) return [];
  const sel = state.selection;
  if (sel.ranges.length !== 1 || !sel.main.empty) return [];
  const head = sel.main.head;
  const line = state.doc.lineAt(head);
  const before = state.doc.sliceString(line.from, head);
  const out: Match[] = [];
  for (const m of cfg.library.candidates(before, line.from, auto)) {
    if (m.snippet.context) {
      let facts: ContextFacts | null = null;
      if (!testCondition(m.snippet.context, () => (facts ??= contextFactsAt(state, m.from, m.from)))) continue;
    }
    out.push(m);
  }
  return out;
}

// ------------------------------------------------------------------------- expanding

export interface ExpandOptions {
  /** Replace [from, to) (default: the trigger to the cursor). */
  from: number;
  to: number;
  captures?: string[];
  /** The selection the snippet wraps. */
  visual?: string;
  /** No `${VISUAL}`: the selection goes into the first stop (Insert Snippet…, a snippet's key). */
  visualIntoFirst?: boolean;
  /** One-time code's results. */
  code?: string[];
}

function variables(state: EditorState, at: number, file: string | null): (name: string) => string | null {
  const line = state.doc.lineAt(at);
  return (name) => {
    const n = name.replace(/^TM_/, '');
    switch (n) {
      case 'CURRENT_LINE':
        return line.text;
      case 'CURRENT_WORD': {
        const before = /[\w\\@]*$/.exec(state.doc.sliceString(line.from, at))![0];
        const after = /^[\w@]*/.exec(state.doc.sliceString(at, line.to))![0];
        return before + after;
      }
      case 'LINE_INDEX':
        return String(line.number - 1);
      case 'LINE_NUMBER':
        return String(line.number);
      case 'FILENAME':
        return file ? file.slice(file.lastIndexOf('/') + 1) : null;
      case 'FILENAME_BASE':
        return file ? file.slice(file.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '') : null;
      case 'DIRECTORY':
        return file && file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
      case 'FILEPATH':
      case 'RELATIVE_FILEPATH':
        return file;
      case 'CLIPBOARD':
        return null;
      default:
        return null;
    }
  };
}

/** The expansion of a snippet's body at a place, made into text and fields. */
export function expansionOf(state: EditorState, s: Snippet, o: ExpandOptions): Expansion {
  const line = state.doc.lineAt(o.from);
  const indent = /^[ \t]*/.exec(line.text)![0];
  const cfg = state.facet(snippetConfig);
  return expandBody(s.nodes, {
    unit: state.facet(indentUnit),
    indent,
    literalTabs: s.literalTabs,
    visual: o.visual ?? '',
    visualIntoFirst: o.visualIntoFirst ?? false,
    captures: o.captures ?? null,
    variable: variables(state, o.from, cfg.file?.() ?? null),
    code: o.code ?? [],
  });
}

/** The transaction that expands `s` over [o.from, o.to), with live fields (one undo step). */
export function snippetSpec(state: EditorState, s: Snippet, o: ExpandOptions): TransactionSpec {
  const e = expansionOf(state, s, o);
  const cfg = state.facet(snippetConfig);
  return expansionSpec(state, e, o.from, o.to, e.live.length ? { file: s.file, globals: cfg.library.globalsOf(s) } : undefined, o.visual ?? '');
}

// ---------------------------------------------------------------- live code

/**
 * Live code (`` `!js t[1].length` ``): computed again whenever the fields' texts change, by the
 * script host; the result replaces the code's text, out of the history (undo takes back the
 * typing, and the code follows it again).
 */
const liveUpdater = ViewPlugin.fromClass(
  class {
    #seq = 0;
    #last = '';

    update(u: ViewUpdate): void {
      const f = u.state.field(insertFields, false);
      if (!f?.live?.length) return;
      const cfg = u.state.facet(snippetConfig);
      const host = cfg.scripts;
      if (!host?.liveCode) return;
      const t: string[] = [];
      f.stops.forEach((ranges, i) => {
        const n = f.numbers?.[i];
        const r = ranges[0];
        if (n !== undefined && r) t[n] = u.state.sliceDoc(r[0], r[1]);
      });
      const key = JSON.stringify(t) + f.live.map((l) => l.range.join()).join();
      if (key === this.#last) return;
      this.#last = key;
      const seq = ++this.#seq;
      const view = u.view;
      const state = u.state;
      const fields = [...t].map((x) => x ?? '');
      void Promise.all(
        f.live.map((l) => host.liveCode!({ source: l.source, line: l.line, globals: [...(l.globals ?? [])], fields, state, file: l.file ?? '' }).catch(() => null)),
      ).then((values) => {
        if (seq !== this.#seq) return;
        const cur = view.state.field(insertFields, false);
        if (!cur?.live || cur.live.length !== values.length) return;
        const specs: Array<{ from: number; to: number; insert: string }> = [];
        cur.live.forEach((l, i) => {
          const v = values[i];
          if (v != null && view.state.sliceDoc(l.range[0], l.range[1]) !== v) specs.push({ from: l.range[0], to: l.range[1], insert: v });
        });
        if (!specs.length) return;
        const changes = ChangeSet.of(specs, view.state.doc.length);
        const next = mapFields(cur, changes);
        next.live = cur.live.map((l, i) => {
          const at = changes.mapPos(l.range[0], -1);
          const v = values[i];
          return { ...l, range: [at, at + (v != null && specs.some((x) => x.from === l.range[0]) ? v.length : view.state.sliceDoc(l.range[0], l.range[1]).length)] };
        });
        view.dispatch({ changes, effects: setFields.of(next), annotations: Transaction.addToHistory.of(false) });
      });
    }
  },
);

/**
 * The transaction inserting an expansion over [from, to). Fields already live become its `outer`.
 * `visual`: the selection the expansion wraps (a stop holding it holds the user's text, not a
 * suggestion: `FieldsOrigin.given`).
 */
export function expansionSpec(state: EditorState, e: Expansion, from: number, to: number, owner?: { file: string; globals: GlobalCode[] }, visual = ''): TransactionSpec {
  const changes = ChangeSet.of([{ from, to, insert: e.text }], state.doc.length);
  const abs = ([a, b]: [number, number]): [number, number] => [from + a, from + b];
  const before = state.field(insertFields, false) ?? null;
  const outer = before ? mapFields(before, changes) : null;
  const mark = visual.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
  const stops = e.stops.map((s) => s.ranges.map(abs));
  const index = new Map(e.stops.map((s, i) => [s.n, i]));
  let fields: Fields | null = null;
  if (stops.length > 1 || e.live.length > 0) {
    fields = {
      stops,
      active: 0,
      transforms: e.transforms.map((t) => ({ stop: index.get(t.n)!, range: abs(t.range), transform: t.transform })),
      choices: e.stops.map((s) => s.choices),
      live: e.live.map((l, i) => ({ range: abs(l.range), source: l.source, line: l.line, key: `${i}`, ...(owner ? { file: owner.file, globals: owner.globals } : {}) })),
      numbers: e.stops.map((s) => s.n),
      outer,
      origin: fieldsOrigin(
        [[from, from + e.text.length]],
        e.stops.map((s) => {
          const given = s.ranges[0] ? e.text.slice(s.ranges[0][0], s.ranges[0][1]) : '';
          // (the selection's lines may have been indented again: its first line, trimmed)
          return mark !== '' && given.includes(mark) ? null : given;
        }),
      ),
    };
  } else fields = outer;
  const first = stops[0]!;
  return {
    changes,
    selection: EditorSelection.create(first.map(([a, b]) => EditorSelection.range(a, b))),
    effects: setFields.of(fields),
    scrollIntoView: true,
    userEvent: INSERT_EVENT,
    annotations: isolateHistory.of('full'),
  };
}

function afterExpansion(view: EditorView): void {
  if (activeChoice(view.state)) startCompletion(view);
}

/**
 * Expand the first of `matches` that can: declarative ones at once; one with code through the
 * script host, the trigger staying as typed until it answers (and the next match tried if its
 * code's condition fails). True if something will happen.
 */
export function expandMatches(view: EditorView, matches: readonly Match[]): boolean {
  const cfg = view.state.facet(snippetConfig);
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    if (m.snippet.inert) {
      cfg.report?.(`Snippet “${m.snippet.trigger}” (${m.snippet.file}, line ${m.snippet.line}): ${m.snippet.inert}`);
      continue;
    }
    const to = view.state.selection.main.head;
    if (!m.snippet.code) {
      view.dispatch(snippetSpec(view.state, m.snippet, { from: m.from, to, captures: m.captures }));
      afterExpansion(view);
      return true;
    }
    if (!cfg.scripts) {
      cfg.report?.(`Snippet “${m.snippet.trigger}” has code, and scripts cannot run here`);
      continue;
    }
    const rest = matches.slice(i + 1);
    const request = cfg.scripts.snippetCode({ snippet: m.snippet, globals: cfg.library.globalsOf(m.snippet), captures: m.captures, state: view.state, from: m.from, to });
    whenRun(view, m.from, to, request, (r, range) => {
      if (r.error) {
        cfg.report?.(r.error);
        return;
      }
      if (!r.ok) {
        if (rest.length) expandMatches(view, rest);
        return;
      }
      view.dispatch(snippetSpec(view.state, m.snippet, { from: range.from, to: range.to, captures: m.captures, code: r.code }));
      afterExpansion(view);
    });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- code that is still running

/** A trigger waiting for its code: followed through what is typed meanwhile. */
interface Pending {
  from: number;
  to: number;
  /** A change went into the trigger itself: the moment has passed. */
  dead: boolean;
  done: Promise<void>;
}

const pendings = new WeakMap<EditorView, Set<Pending>>();

/** Typing on after a trigger (or before it) keeps it; a change inside it drops it. */
const followPending = EditorView.updateListener.of((u) => {
  const set = pendings.get(u.view);
  if (!set?.size || !u.docChanged) return;
  for (const p of set) {
    u.changes.iterChangedRanges((fromA, toA) => {
      if ((toA > p.from && fromA < p.to) || (fromA === toA && fromA > p.from && fromA < p.to)) p.dead = true;
    });
    p.from = u.changes.mapPos(p.from, 1);
    p.to = u.changes.mapPos(p.to, -1);
  }
});

/** Apply `then` to the code's result with the range of the trigger as it is by then, if it still is. */
function whenRun(view: EditorView, from: number, to: number, request: Promise<SnippetCodeResult>, then: (r: SnippetCodeResult, range: { from: number; to: number }) => void): void {
  const cfg = view.state.facet(snippetConfig);
  let set = pendings.get(view);
  if (!set) pendings.set(view, (set = new Set()));
  const p: Pending = { from, to, dead: false, done: Promise.resolve() };
  set.add(p);
  p.done = request
    .then((r) => {
      set.delete(p);
      if (!p.dead && view.state.sliceDoc(p.from, p.to).length === to - from) then(r, { from: p.from, to: p.to });
    })
    .catch((err: unknown) => {
      set.delete(p);
      cfg.report?.(`A snippet’s code failed: ${err instanceof Error ? err.message : String(err)}`);
    });
}

/** Resolves when every snippet's code started in the view has run and been applied (macros wait for it). */
export async function scriptsSettled(view: EditorView): Promise<void> {
  const set = pendings.get(view);
  while (set?.size) await Promise.all([...set].map((p) => p.done));
}

export function expandSnippet(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  return expandMatches(view, findMatches(view.state, false));
}

/**
 * Insert a snippet at the selection (Insert Snippet…, a snippet's key or menu item): the
 * selection is wrapped, into `${VISUAL}` or else the first stop.
 */
export function insertSnippet(view: EditorView, s: Snippet): boolean {
  if (view.state.readOnly) return false;
  const cfg = view.state.facet(snippetConfig);
  if (s.inert) {
    cfg.report?.(`Snippet “${s.trigger || s.description}”: ${s.inert}`);
    return false;
  }
  const sel = view.state.selection.main;
  const o: ExpandOptions = { from: sel.from, to: sel.to, visual: view.state.sliceDoc(sel.from, sel.to), visualIntoFirst: true, captures: s.regex ? [] : [s.trigger] };
  if (!s.code) {
    view.dispatch(snippetSpec(view.state, s, o));
    afterExpansion(view);
    return true;
  }
  if (!cfg.scripts) {
    cfg.report?.(`Snippet “${s.trigger || s.description}” has code, and scripts cannot run here`);
    return false;
  }
  const request = cfg.scripts.snippetCode({ snippet: s, globals: cfg.library.globalsOf(s), captures: o.captures ?? [], state: view.state, from: sel.from, to: sel.to });
  whenRun(view, sel.from, sel.to, request, (r, range) => {
    if (r.error) return cfg.report?.(r.error);
    view.dispatch(snippetSpec(view.state, s, { ...o, from: range.from, to: range.to, code: r.code }));
    afterExpansion(view);
  });
  return true;
}

// ------------------------------------------------------------------------- as you type

/** Was this update a character typed (not a paste, an undo, an input method still composing, a snippet)? */
function typed(u: ViewUpdate): boolean {
  if (!u.docChanged) return false;
  let any = false;
  for (const tr of u.transactions) {
    if (!tr.docChanged) continue;
    if (!tr.isUserEvent('input.type') || tr.isUserEvent('input.type.compose')) return false;
    any = true;
  }
  return any;
}

const autoExpander = ViewPlugin.fromClass(
  class {
    update(u: ViewUpdate): void {
      if (!typed(u) || u.view.composing) return;
      const cfg = u.state.facet(snippetConfig);
      if (!cfg.enabled || !cfg.auto) return;
      const state = u.state;
      const view = u.view;
      // after the update (a view may not be changed while it updates), before the next frame
      queueMicrotask(() => {
        if (view.state !== state) return;
        const ms = findMatches(state, true);
        if (ms.length) expandMatches(view, ms);
      });
    }
  },
);

/** Typing over a selection: a visual snippet whose trigger is the typed text wraps the selection. */
const visualInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (from === to || view.composing) return false;
  const state = view.state;
  const cfg = state.facet(snippetConfig);
  if (!cfg.enabled) return false;
  const sel = state.selection;
  if (sel.ranges.length !== 1 || sel.main.from !== from || sel.main.to !== to) return false;
  for (const s of cfg.library.visualFor(text)) {
    if (s.inert) continue;
    if (s.context && !testCondition(s.context, () => contextFactsAt(state, from, from))) continue;
    const visual = state.sliceDoc(from, to);
    if (s.code) {
      if (!cfg.scripts) continue;
      void cfg.scripts.snippetCode({ snippet: s, globals: cfg.library.globalsOf(s), captures: [text], state, from, to }).then((r) => {
        if (view.state.doc !== state.doc || r.error || !r.ok) {
          if (r.error) cfg.report?.(r.error);
          return;
        }
        view.dispatch(snippetSpec(view.state, s, { from, to, visual, captures: [text], code: r.code }));
        afterExpansion(view);
      });
      return true;
    }
    view.dispatch(snippetSpec(state, s, { from, to, visual, captures: [text] }));
    afterExpansion(view);
    return true;
  }
  return false;
});

/**
 * Snippets' part of the editor: Tab (before the fields' own Tab, so that a trigger inside a field
 * expands), expansion as you type, visual snippets. The configuration is `snippetConfig`.
 */
export function snippetSupport(): Extension {
  return [Prec.highest(keymap.of([{ key: 'Tab', run: expandSnippet }])), autoExpander, visualInput, followPending, liveUpdater, oneStepSupport(), macroRecording()];
}
