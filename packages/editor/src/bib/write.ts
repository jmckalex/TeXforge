/**
 * Writing in a `.bib` file (docs/09 §7, "Bibliography files", "Writing entries"): the editor's
 * side of templates, completion, pastes laid out, Tidy Entry / Tidy File, Sort Entries and Make
 * Key. The pure parts are template.ts, complete.ts, paste.ts, tidy.ts, sort.ts and key.ts; what
 * the project's other `.bib` files hold comes from project.ts through `bibProjectHost`, which the
 * pane's assistance gives every state (assist/index.ts).
 *
 * - `@` offers the entry types; choosing one, or typing `@article` and Tab, writes the type's
 *   template in the file's layout, its key and required values fields to fill (Tab, Shift-Tab).
 *   When the fields end (Tab past the last, Escape, the cursor leaving) with the key still empty,
 *   the key is made from the entry (`makeKey`, not taken in the project).
 * - Edit → BibTeX → New Entry writes a type's template the same way, after the entry at the
 *   cursor (`newEntryCommand`).
 * - Text pasted that reads as complete entries goes in written in the file's layout; the notice
 *   offers Paste as Is and names keys made in place of taken or unusable ones.
 * - Every change is one undo step; nothing is rewritten that the user did not ask for.
 */

import { isolateHistory, undo } from '@codemirror/commands';
import { startCompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSection } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec, StateEffect, StateField, type Extension, type Text, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin } from '@codemirror/view';
import { assistNotifier } from '../assist/index.ts';
import type { ImageNotice } from '../assist/images.ts';
import { insertFields, setFields, type Fields } from '../insert.ts';
import { expansionSpec } from '../snippets/editor.ts';
import type { Expansion } from '../snippets/expand.ts';
import { bibScanOf, isBibState } from './editor.ts';
import { bibPlaceAt, nameOptions, presentFields, typeOptions, valueOptions, type BibOption, type BibPlace } from './complete.ts';
import { keyFieldsOf, makeKey } from './key.ts';
import type { BibLayout } from './layout.ts';
import { pastedEntries, renamedWords } from './paste.ts';
import { bibProjectHost, takenKeys, type BibProject } from './project.ts';
import { scanBlock, stringMacros, entryAt, type BibBlock, type BibEntry, type BibScan } from './scan.ts';
import { sortEntries, sortedPosition, type SortBy } from './sort.ts';
import { entryTemplate, newEntryPlace, stringTemplate } from './template.ts';
import { fileLayout, layoutFor, tidyFile, writeEntry, type FileLayout } from './tidy.ts';
import { knownType, NEW_ENTRY_TYPES, templateFields, type Dialect } from './types.ts';
import { collectValues, emptyValues } from './values.ts';

const hostOf = (state: EditorState): BibProject | null => state.facet(bibProjectHost);

const dialectOf = (state: EditorState): Dialect => (hostOf(state)?.latest()?.dialect === 'biblatex' ? 'biblatex' : 'bibtex');

/** Notices go where assistance's go: the window's strip. */
function notify(state: EditorState, n: Omit<ImageNotice, 'id'> & { id?: string }): void {
  state.facet(assistNotifier)?.({ id: 'bib-write', ...n });
}

// ---------------------------------------------------------------- the file's layout and keys

const layouts = new WeakMap<Text, FileLayout>();

/**
 * The layout of the state's file (learnt once per text) for an entry of `type`: the
 * `bib.fieldOrder` setting's fields first, then the usual order of the file's entries of that type.
 */
export function layoutOf(state: EditorState, type = ''): BibLayout {
  let l = layouts.get(state.doc);
  if (!l) layouts.set(state.doc, (l = fileLayout(state.doc.toString(), bibScanOf(state))));
  return layoutFor(l, type, hostOf(state)?.fieldOrder ?? []);
}

/** Keys in use: the project's `.bib` files' (as last read) and this file's now. */
function keysInUse(state: EditorState, scan: BibScan = bibScanOf(state)): Set<string> {
  const taken = takenKeys(hostOf(state)?.latest() ?? null);
  for (const e of scan.entries) if (e.key) taken.add(e.key.toLowerCase());
  return taken;
}

/** The block holding `pos`, read from the syntax tree's top-level node there (one block scanned, not the file). */
export function blockAround(state: EditorState, pos: number): BibBlock | null {
  let node = syntaxTree(state).resolveInner(pos, -1);
  while (node.parent && !node.parent.type.isTop) node = node.parent;
  if (node.type.isTop || pos < node.from || pos > node.to) return null;
  return scanBlock(state.sliceDoc(node.from, node.to), 0, node.from).block;
}

/** Where `pos` is, for completion and Tab. */
export function placeAt(state: EditorState, pos: number): BibPlace | null {
  const line = state.doc.lineAt(pos);
  return bibPlaceAt(blockAround(state, pos), pos, line.text.slice(0, pos - line.from), line.text.slice(pos - line.from), (at) => (at < 0 ? '' : state.sliceDoc(at, at + 1)));
}

// ---------------------------------------------------------------- templates

/** The template's fields, while they are live: which insertion made them. */
const setTemplate = StateEffect.define<number | null>();
const bibTemplate = StateField.define<number | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setTemplate)) return e.value;
    return v;
  },
});

/** The fields made by insertion `id` in a chain of live fields, or null. */
function fieldsOf(f: Fields | null | undefined, id: number): Fields | null {
  for (let x = f ?? null; x; x = x.outer ?? null) if (x.origin?.id === id) return x;
  return null;
}

/**
 * The transaction writing `type`'s template over [from, to): the key and each value a field, the
 * cursor last after the entry. `around`: blank space written before and after the entry, in the
 * same change (New Entry's separation from its neighbours).
 */
export function templateSpec(state: EditorState, type: string, from: number, to: number, around: { before: string; after: string } = { before: '', after: '' }): TransactionSpec {
  const layout = layoutOf(state, type);
  let expansion: Expansion;
  if (type.toLowerCase() === 'string') {
    const t = stringTemplate(layout);
    expansion = {
      text: t.text,
      stops: [
        { n: 1, ranges: [[t.name, t.name]], choices: null },
        { n: 2, ranges: [[t.value, t.value]], choices: null },
        { n: 0, ranges: [[t.text.length, t.text.length]], choices: null },
      ],
      transforms: [],
      live: [],
    };
    return expansionSpec(state, expansion, from, to);
  }
  const counts = collectValues(bibScanOf(state)).fieldNames;
  const t = entryTemplate(type, templateFields(type, dialectOf(state), counts), layout);
  const b = around.before.length;
  const shift = ([x, y]: [number, number]): [number, number] => [x + b, y + b];
  expansion = {
    text: around.before + t.text + around.after,
    stops: [
      { n: 1, ranges: [shift(t.key)], choices: null },
      ...t.values.map((v, i) => ({ n: i + 2, ranges: [shift(v.range)], choices: null })),
      { n: 0, ranges: [shift([t.text.length, t.text.length])], choices: null },
    ],
    transforms: [],
    live: [],
  };
  const spec = expansionSpec(state, expansion, from, to);
  const effects = [spec.effects ?? []].flat();
  const set = effects.find((e): e is StateEffect<Fields | null> => !!e && (e as StateEffect<unknown>).is(setFields));
  let fields = set?.value ?? null;
  // the insertion is the entry alone (keyFill reads the entry from its start)
  if (set && fields?.origin && expansion.text.length !== t.text.length) {
    fields = { ...fields, origin: { ...fields.origin, spans: [[from + b, from + b + t.text.length]] } };
    effects.splice(effects.indexOf(set), 1, setFields.of(fields));
  }
  return { ...spec, effects: [...effects, setTemplate.of(fields?.origin?.id ?? null)] };
}

/** Tab after `@article` (a known type, nothing after it on the line, not inside an entry): its template. */
export function expandTypeAtCursor(view: EditorView): boolean {
  const state = view.state;
  if (!isBibState(state) || state.readOnly || state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  const pos = state.selection.main.head;
  const place = placeAt(state, pos);
  if (place?.kind !== 'type' || !place.template || place.to !== pos) return false;
  const type = state.sliceDoc(place.from + 1, pos);
  if (!knownType(type) && type.toLowerCase() !== 'string') return false;
  hostOf(state)?.data().catch(() => undefined);
  view.dispatch(templateSpec(state, type, place.from, pos));
  return true;
}

/**
 * When a template's fields end with its key still empty, the key is made from what was filled in
 * (in the same transaction as the Tab or Escape that ended them; an undo of the template fills
 * nothing).
 */
const keyFill = EditorState.transactionFilter.of((tr) => {
  const id = tr.startState.field(bibTemplate, false);
  if (id == null || tr.isUserEvent('undo') || tr.isUserEvent('redo')) return tr;
  const before = fieldsOf(tr.startState.field(insertFields, false), id);
  if (!before || fieldsOf(tr.state.field(insertFields, false), id)) return tr;
  const done = { effects: setTemplate.of(null), sequential: true };
  const r = before.stops[0]?.[0];
  const span = before.origin?.spans[0];
  if (!r || !span) return [tr, done];
  const keyAt = tr.changes.mapPos(r[0], -1);
  if (keyAt !== tr.changes.mapPos(r[1], 1)) return [tr, done];
  const start = tr.changes.mapPos(span[0], 1);
  const doc = tr.newDoc;
  const block = scanBlock(doc.sliceString(start, Math.min(doc.length, start + 65536)), 0, start).block;
  if (!block || block.kind !== 'entry' || block.keyFrom !== keyAt || block.key !== '') return [tr, done];
  const scan = bibScanOf(tr.startState);
  const key = makeKey(keyFieldsOf(block, stringMacros(scan)), keysInUse(tr.startState, scan), hostOf(tr.startState)?.keyPatterns);
  return [tr, { changes: { from: keyAt, insert: key }, effects: setTemplate.of(null), annotations: isolateHistory.of('full'), sequential: true }];
});

// ---------------------------------------------------------------- completion

const SECTIONS: Record<string, CompletionSection> = {
  Months: { name: 'Months', rank: 0 },
  Required: { name: 'Required', rank: 1 },
  Optional: { name: 'Optional', rank: 2 },
  'In this file': { name: 'In this file', rank: 3 },
  'Names in the project': { name: 'Names in the project', rank: 1 },
  'Used in the project': { name: 'Used in the project', rank: 1 },
  Keys: { name: 'Keys', rank: 1 },
  '@string': { name: '@string', rank: 5 },
};

function completion(o: BibOption, apply?: Completion['apply']): Completion {
  return {
    label: o.label,
    type: 'text',
    ...(o.detail ? { detail: o.detail } : {}),
    ...(o.section ? { section: SECTIONS[o.section] ?? o.section } : {}),
    ...(o.boost !== undefined ? { boost: o.boost } : {}),
    ...(apply !== undefined ? { apply } : o.insert ? { apply: o.insert } : {}),
  };
}

/** `name = {}` for a field name chosen where no `=` follows: the entry's alignment, a comma where one is needed, the cursor inside the braces. */
function fieldApply(place: Extract<BibPlace, { kind: 'name' }>, name: string): Completion['apply'] {
  return (view, _c, from, to) => {
    const state = view.state;
    const layout = layoutOf(state);
    const e = place.entry;
    // the entry's `=` column, when its fields line up and the name fits
    const cols = e.fields.filter((f) => f.eq >= 0 && f.nameFrom !== place.from).map((f) => f.eq - f.nameFrom);
    const col = cols.length >= 2 && cols.every((c) => c === cols[0]) ? cols[0]! : -1;
    const pad = col > name.length ? ' '.repeat(col - name.length) : layout.align === 'none' ? layout.spaceBefore : ' ';
    const open = layout.delimiter === '"' ? '"' : '{';
    const close = layout.delimiter === '"' ? '"' : '}';
    // a comma after it when something follows in the entry (or the layout ends fields with one)
    const rest = state.sliceDoc(to, e.closeAt >= 0 ? e.closeAt : Math.min(state.doc.length, to + 200));
    const comma = /^[^\S\n]*,/.test(rest) ? '' : rest.trim() !== '' ? ',' : layout.trailingComma ? ',' : '';
    const text = `${name}${pad}=${layout.spaceAfter}${open}${close}${comma}`;
    const changes: Array<{ from: number; to: number; insert: string }> = [];
    // the field before, if it lacks its comma
    const prev = [...e.fields].reverse().find((f) => f.to <= from && f.nameFrom !== place.from);
    if (prev && prev.comma < 0 && prev.value) changes.push({ from: prev.value.to, to: prev.value.to, insert: ',' });
    changes.push({ from, to, insert: text });
    const cursor = from + (changes.length > 1 ? 1 : 0) + text.length - close.length - comma.length;
    view.dispatch({ changes, selection: EditorSelection.cursor(cursor), userEvent: 'input.complete', scrollIntoView: true });
  };
}

/** Completion in a `.bib` buffer (assist/completion.ts lists it among its sources); null elsewhere. */
export async function bibCompletionSource(ctx: CompletionContext): Promise<CompletionResult | null> {
  const state = ctx.state;
  if (!isBibState(state)) return null;
  const place = placeAt(state, ctx.pos);
  if (!place) return null;
  const host = hostOf(state);
  if (place.kind === 'type') {
    const data = host ? await host.data().catch(() => null) : null;
    if (ctx.aborted) return null;
    const dialect: Dialect = data?.dialect === 'biblatex' ? 'biblatex' : 'bibtex';
    const options = typeOptions(dialect).map((o) => {
      const type = o.label.slice(1);
      return completion(o, place.template ? (view, _c, from, to) => view.dispatch(templateSpec(view.state, type, from, to)) : o.label);
    });
    return { from: place.from, to: place.to, options, validFor: /^@[A-Za-z]*$/ };
  }
  if (place.kind === 'name') {
    if (!ctx.explicit && place.from === ctx.pos) return null;
    const data = host ? await host.data().catch(() => null) : null;
    if (ctx.aborted) return null;
    const file = (host && data ? data.files.get(host.file() ?? '') : null) ?? emptyValues();
    const dialect: Dialect = data?.dialect === 'biblatex' ? 'biblatex' : 'bibtex';
    const options = nameOptions(place.entry.type, dialect, presentFields(place.entry, { from: place.from, to: place.to }), file.fieldNames).map((o) =>
      completion(o, place.equals ? o.label : fieldApply(place, o.label)),
    );
    return { from: place.from, to: place.to, options, validFor: /^[\w:.+-]*$/ };
  }
  // a value
  const data = host ? await host.data().catch(() => null) : null;
  if (ctx.aborted) return null;
  const all = data?.all ?? collectValues(bibScanOf(state));
  const layout = layoutOf(state);
  const options = valueOptions(place, all, layout.delimiter);
  if (options.length === 0) return null;
  // a name: from the start of the name being typed (after the last `and`)
  let from = place.from;
  if (place.braced && place.kind === 'value') {
    const typed = state.sliceDoc(place.from, ctx.pos);
    const m = /^(?:[\s\S]*\s)?and\s+/i.exec(typed);
    if (m && (place.field === 'author' || place.field === 'editor' || /^(bookauthor|translator|editor[abc]|annotator|commentator|introduction|foreword|afterword|holder)$/.test(place.field))) from = place.from + m[0].length;
    else from = place.from + (typed.length - typed.trimStart().length);
  }
  if (!ctx.explicit && from === ctx.pos && place.braced && place.field !== 'month' && place.field !== 'crossref') return null;
  const part = place.part;
  const result = options.map((o) =>
    completion(o, o.replacePart && part ? (view) => view.dispatch({ changes: { from: part.from, to: part.to, insert: o.label }, selection: EditorSelection.cursor(part.from + o.label.length), userEvent: 'input.complete' }) : undefined),
  );
  return { from, to: ctx.pos, options: result, validFor: place.braced ? /^[^{}"]*$/ : /^[\w:.+-]*$/ };
}

// ---------------------------------------------------------------- pastes

interface PasteRecord {
  id: number;
  from: number;
  to: number;
  text: string;
  plain: string;
  edits: number;
}

const setPasteRecord = StateEffect.define<PasteRecord | null>();

const pasteRecord = StateField.define<PasteRecord | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPasteRecord)) return e.value ? { ...e.value, text: tr.newDoc.sliceString(e.value.from, e.value.to) } : null;
    if (!value || !tr.docChanged) return value;
    return { ...value, from: tr.changes.mapPos(value.from, 1), to: tr.changes.mapPos(value.to, -1), edits: value.edits + 1 };
  },
});

let pastes = 0;

export interface BibPaste {
  spec: TransactionSpec;
  entries: number;
  notes: string;
  id: number;
}

/**
 * The transaction pasting `plain` as entries in the file's layout over the main selection, or null
 * when it is not complete entries or the cursor is inside an entry (where the ordinary paste goes).
 * The entries go on lines of their own, separated from their neighbours as the file separates
 * entries (only the blank space at the place of the paste changes).
 */
export function bibPasteSpec(state: EditorState, plain: string): BibPaste | null {
  if (state.selection.ranges.length !== 1) return null;
  const sel = state.selection.main;
  const scan = bibScanOf(state);
  // inside a block (an entry, a string, a comment line): the ordinary paste
  for (const p of [sel.from, sel.to]) {
    const b = scan.blocks.find((x) => x.from < p && p < x.to);
    if (b && !(sel.from <= b.from && b.to <= sel.to)) return null;
  }
  const layout = layoutOf(state);
  const r = pastedEntries(plain, (type) => layoutOf(state, type), keysInUse(state, scan), hostOf(state)?.keyPatterns);
  if (!r) return null;
  const doc = state.doc;
  const eol = layout.eol;
  const sep = eol.repeat(layout.blankLines + 1);
  // blank space before and after the place: replaced by the file's separation
  let from = sel.from;
  while (from > 0 && /\s/.test(doc.sliceString(from - 1, from))) from--;
  let to = sel.to;
  while (to < doc.length && /\s/.test(doc.sliceString(to, to + 1))) to++;
  const before = from > 0 ? sep : '';
  // at the end: a line end after the entries if the file ended with one (or was empty)
  const after = to < doc.length ? sep : doc.sliceString(from, to).includes('\n') || doc.length === 0 ? eol : '';
  const insert = before + r.text + after;
  const id = ++pastes;
  const start = from + before.length;
  const end = start + r.text.length;
  const notes = [r.entries > 1 ? `${r.entries} entries, in this file’s layout.` : 'In this file’s layout.', renamedWords(r.renamed)].filter(Boolean).join(' ');
  return {
    spec: {
      changes: { from, to, insert },
      selection: EditorSelection.cursor(end),
      userEvent: 'input.paste',
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
      effects: setPasteRecord.of({ id, from, to: from + insert.length, text: '', plain, edits: 0 }),
    },
    entries: r.entries,
    notes,
    id,
  };
}

/** Paste as Is: the clipboard's text in the place of the entries, as an ordinary paste would have put it. */
export function pasteAsIs(view: EditorView, id: number): boolean {
  const r = view.state.field(pasteRecord, false);
  const tell = (text: string, tone: 'info' | 'warning'): void => notify(view.state, { tone, text, timeoutMs: tone === 'info' ? 3000 : 8000 });
  if (!r || r.id !== id) {
    tell('Paste as Is: the pasted entries are not in the file shown.', 'warning');
    return false;
  }
  if (r.edits === 0 && undo(view)) {
    view.dispatch(view.state.replaceSelection(view.state.toText(r.plain)), { userEvent: 'input.paste', scrollIntoView: true, effects: setPasteRecord.of(null) });
    tell('Pasted as it was copied', 'info');
    return true;
  }
  if (view.state.sliceDoc(r.from, r.to) !== r.text) {
    tell('Paste as Is: the pasted entries have been changed since; they are left as they are.', 'warning');
    return false;
  }
  const text = view.state.toText(r.plain);
  view.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: EditorSelection.cursor(r.from + text.length), userEvent: 'input.paste', scrollIntoView: true, effects: setPasteRecord.of(null) });
  tell('Pasted as it was copied', 'info');
  return true;
}

/** Paste `plain` as entries in the view (true when it did), with the notice. */
export function pasteEntries(view: EditorView, plain: string): boolean {
  if (view.state.readOnly) return false;
  const p = bibPasteSpec(view.state, plain);
  if (!p) return false;
  view.dispatch(p.spec);
  notify(view.state, {
    tone: 'info',
    text: p.entries > 1 ? 'Pasted entries laid out' : 'Pasted entry laid out',
    detail: p.notes,
    actions: [{ label: 'Paste as Is', run: () => pasteAsIs(view, p.id), testId: 'paste-bib-as-is' }],
    timeoutMs: 15000,
  });
  return true;
}

const pasteHandler = EditorView.domEventHandlers({
  paste(event, view) {
    if (!isBibState(view.state)) return false;
    const host = hostOf(view.state);
    if (host && !host.layOutPastes) return false;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!text.includes('@') || !pasteEntries(view, text)) return false;
    event.preventDefault();
    return true;
  },
});

// ---------------------------------------------------------------- Tidy and Sort

/** Where `pos` (in `old`, an entry's text from `base`) is in the entry written again: the same field, the same offset in it. */
function samePlace(entry: BibEntry, pos: number, written: string, base: number): number {
  const f = entry.fields.find((x) => x.from <= pos && pos <= (x.comma >= 0 ? x.comma + 1 : x.to));
  if (!f) return pos <= entry.keyTo ? pos : base;
  const again = scanBlock(written, 0, base).block;
  if (!again || again.kind !== 'entry') return base;
  const same = again.fields.find((x) => x.name.toLowerCase() === f.name.toLowerCase());
  if (!same) return base;
  const off = pos - f.from;
  return Math.min(same.from + off, same.comma >= 0 ? same.comma : same.to);
}

/** Edit → BibTeX → Tidy Entry: the entry at the cursor written again in the file's layout. */
export function tidyEntryCommand(view: EditorView): boolean {
  const state = view.state;
  if (!isBibState(state)) {
    notify(state, { tone: 'warning', text: 'Tidy Entry works in a .bib file.', timeoutMs: 6000 });
    return true;
  }
  const scan = bibScanOf(state);
  const pos = state.selection.main.head;
  const e = entryAt(scan, pos);
  if (!e) {
    notify(state, { tone: 'info', text: 'Tidy Entry: put the cursor in an entry.', timeoutMs: 5000 });
    return true;
  }
  const text = state.doc.toString();
  const written = writeEntry(e, text, layoutOf(state, e.type));
  if (written === null) {
    notify(state, { tone: 'warning', text: 'Tidy Entry: the entry has a mistake, so it is left as it is.', detail: e.errors[0]?.message, timeoutMs: 8000 });
    return true;
  }
  if (written === text.slice(e.from, e.to)) {
    notify(state, { tone: 'info', text: 'The entry is tidy already.', timeoutMs: 3000 });
    return true;
  }
  view.dispatch({
    changes: { from: e.from, to: e.to, insert: written },
    selection: EditorSelection.cursor(samePlace(e, pos, written, e.from)),
    userEvent: 'bib.tidy',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
  return true;
}

/** Edit → BibTeX → Tidy File: every entry written again in the file's layout; the notice says how many changed. */
export function tidyFileCommand(view: EditorView): boolean {
  const state = view.state;
  if (!isBibState(state)) {
    notify(state, { tone: 'warning', text: 'Tidy File works in a .bib file.', timeoutMs: 6000 });
    return true;
  }
  const text = state.doc.toString();
  const scan = bibScanOf(state);
  const r = tidyFile(text, hostOf(state)?.fieldOrder ?? [], scan);
  const skipped = r.skipped > 0 ? ` ${r.skipped} ${r.skipped === 1 ? 'entry has a mistake and was' : 'entries have mistakes and were'} left as ${r.skipped === 1 ? 'it was' : 'they were'}.` : '';
  if (r.changes.length === 0) {
    notify(state, { tone: 'info', text: r.entries === 0 ? 'Tidy File: the file has no entries.' : 'Every entry is tidy already.', ...(skipped ? { detail: skipped.trim() } : {}), timeoutMs: 5000 });
    return true;
  }
  const pos = state.selection.main.head;
  const at = r.changes.find((c) => c.from <= pos && pos <= c.to);
  let cursor = pos;
  let shift = 0;
  for (const c of r.changes) {
    if (c === at) {
      const e = entryAt(scan, pos)!;
      cursor = samePlace(e, pos, c.insert, c.from) + shift;
      break;
    }
    if (c.to <= pos) shift += c.insert.length - (c.to - c.from);
  }
  if (!at) cursor = pos + shift;
  view.dispatch({
    changes: r.changes,
    selection: EditorSelection.cursor(Math.min(cursor, text.length + r.changes.reduce((n, c) => n + c.insert.length - (c.to - c.from), 0))),
    userEvent: 'bib.tidy',
    annotations: isolateHistory.of('full'),
  });
  notify(view.state, { tone: 'info', text: `Tidied ${r.changes.length} of ${r.entries} ${r.entries === 1 ? 'entry' : 'entries'}.`, detail: `Undo puts them back.${skipped}`, timeoutMs: 8000 });
  return true;
}

const SORT_WORDS: Record<SortBy, string> = { key: 'by key', author: 'by author and year', year: 'by year and author' };

/** Edit → BibTeX → Sort Entries by …: one change; the cursor stays in its entry. */
export function sortCommand(by: SortBy): (view: EditorView) => boolean {
  return (view) => {
    const state = view.state;
    if (!isBibState(state)) {
      notify(state, { tone: 'warning', text: 'Sort Entries works in a .bib file.', timeoutMs: 6000 });
      return true;
    }
    const text = state.doc.toString();
    const r = sortEntries(text, by, layoutOf(state), bibScanOf(state));
    if (!r.ok) {
      notify(state, { tone: 'warning', text: 'Sort Entries: not sorted.', detail: `${r.reason.charAt(0).toUpperCase()}${r.reason.slice(1)}.`, timeoutMs: 10000 });
      return true;
    }
    if (!r.changed) {
      notify(state, { tone: 'info', text: r.entries < 2 ? 'Nothing to sort.' : `The entries are in order ${SORT_WORDS[by]} already.`, timeoutMs: 4000 });
      return true;
    }
    view.dispatch({
      changes: { from: r.from, to: r.to, insert: r.insert },
      selection: EditorSelection.cursor(sortedPosition(state.selection.main.head, r)),
      userEvent: 'bib.sort',
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
    notify(view.state, { tone: 'info', text: `Sorted ${r.entries} entries ${SORT_WORDS[by]}.`, detail: `${r.moved} moved; Undo puts them back.`, timeoutMs: 8000 });
    return true;
  };
}

// ---------------------------------------------------------------- Make Key

export type MakeKeyPlan =
  | { ok: false; reason: string }
  | { ok: true; old: string; key: string; from: number; to: number; same: boolean };

/**
 * Make Key, the part the editor knows: the key the entry at the cursor should have
 * (`nash1950equilibrium`, not taken by another entry of the project's `.bib` files). The window
 * then changes it, or offers Rename when the old key is cited.
 */
export async function makeKeyPlan(state: EditorState): Promise<MakeKeyPlan> {
  if (!isBibState(state)) return { ok: false, reason: 'Make Key works in a .bib file.' };
  const scan = bibScanOf(state);
  const e = entryAt(scan, state.selection.main.head);
  if (!e) return { ok: false, reason: 'Make Key: put the cursor in an entry.' };
  if (e.keyComma < 0 && e.key === '') return { ok: false, reason: 'Make Key: the entry has no place for a key (a comma after it).' };
  await hostOf(state)?.data().catch(() => undefined);
  const taken = keysInUse(state, scan);
  taken.delete(e.key.toLowerCase());
  const key = makeKey(keyFieldsOf(e, stringMacros(scan)), taken, hostOf(state)?.keyPatterns);
  return { ok: true, old: e.key, key, from: e.keyFrom, to: e.keyTo, same: key === e.key };
}

// ---------------------------------------------------------------- New Entry

/**
 * Edit → BibTeX → New Entry → `@type`: the type's template, as `@type` and Tab write it, after
 * the entry at the cursor (template.ts `newEntryPlace`), set apart from its neighbours as the file
 * sets its entries apart; one undo step. `null` (Other Type…): `@` there, with the types offered.
 */
export function newEntryCommand(type: string | null): (view: EditorView) => boolean {
  return (view) => {
    const state = view.state;
    if (!isBibState(state)) {
      notify(state, { tone: 'warning', text: 'New Entry works in a .bib file.', timeoutMs: 6000 });
      return true;
    }
    if (state.readOnly) return false;
    const at = newEntryPlace(state.doc.toString(), bibScanOf(state), state.selection.main.head, layoutOf(state));
    view.focus();
    if (type !== null) {
      hostOf(state)?.data().catch(() => undefined);
      view.dispatch(templateSpec(state, type, at.from, at.to, at));
      return true;
    }
    view.dispatch({
      changes: { from: at.from, to: at.to, insert: `${at.before}@${at.after}` },
      selection: EditorSelection.cursor(at.from + at.before.length + 1),
      userEvent: 'input.type',
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
    startCompletion(view);
    return true;
  };
}

// ---------------------------------------------------------------- the extension

/** The registry's editor functions of this module (commands.ts spreads them in). */
export const BIB_WRITE_EDITOR_COMMANDS: Record<string, (view: EditorView) => boolean> = {
  'bib.tidy-entry': tidyEntryCommand,
  'bib.tidy-file': tidyFileCommand,
  'bib.sort-key': sortCommand('key'),
  'bib.sort-author': sortCommand('author'),
  'bib.sort-year': sortCommand('year'),
  ...Object.fromEntries(NEW_ENTRY_TYPES.map((t) => [`bib.new-entry.${t}`, newEntryCommand(t)])),
  'bib.new-entry.other': newEntryCommand(null),
};

/** Read the project's `.bib` files when a `.bib` file is shown, so that the first key made knows them. */
const warm = ViewPlugin.define((view) => {
  if (isBibState(view.state)) hostOf(view.state)?.data().catch(() => undefined);
  return {};
});

/** What bibtex() adds for writing: Tab after a type, the key made at a template's end, pastes laid out. */
export function bibWriting(): Extension {
  return [bibTemplate, keyFill, pasteRecord, pasteHandler, warm, Prec.highest(keymap.of([{ key: 'Tab', run: expandTypeAtCursor }]))];
}
