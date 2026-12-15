/**
 * Gate items 1–3 of M8b (docs/13-milestones.md), on editor states in Node (no DOM).
 *
 * 1. Filter equals engine: after every action of a scripted session the document equals what
 *    `@texforge/wrap` computes directly (`rewrapAfterEdit`, the whole-text function, not the
 *    editor's windowed index) for the same edit; one undo restores the document before the
 *    action, redo the one after.
 * 2. Adapter exact: for every transaction (the user's, undo, redo), the emitted `FileChange`
 *    applied to the old bytes gives the new bytes, in several encodings and line endings;
 *    offsets ascending and not overlapping; versions strictly increasing.
 * 3. Token equivalence: the wrap changes alone (the transaction minus the user's change) never
 *    change the TeX token stream (wrap's oracle, `tokenDifference`).
 *
 * EDITOR_RUNS sets the number of sessions (default 60), EDITOR_STEPS the actions in each
 * (default 160), EDITOR_SEED the first seed.
 */

import { history, redo, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, Transaction, type StateCommand, type Text } from '@codemirror/state';
import { applyChanges, resolveSettings, rewrapAfterEdit, tokenDifference, type WrapSettings } from '@texforge/wrap';
import { afterAll, describe, expect, it } from 'vitest';
import { applyByteEdits, LineBytes } from '../src/adapter.ts';
import { FileBuffer } from '../src/buffer.ts';
import { encodable, encodeText, type TextFormat } from '../src/bytes.ts';
import { hardWrap, repairSelection, wrapSettings } from '../src/wrap.ts';
import { action, document, Rand, settings } from './session.ts';

const RUNS = Number(process.env['EDITOR_RUNS'] ?? 60);
const STEPS = Number(process.env['EDITOR_STEPS'] ?? 160);
const SEED = Number(process.env['EDITOR_SEED'] ?? 1);

const FORMATS: TextFormat[] = [
  { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false },
  { encoding: 'utf-8', bom: true, eol: '\r\n', mixedEol: false },
  { encoding: 'utf-8', bom: false, eol: '\r', mixedEol: false },
  { encoding: 'utf-16le', bom: true, eol: '\r\n', mixedEol: false },
  { encoding: 'utf-16be', bom: true, eol: '\n', mixedEol: false },
  { encoding: 'latin1', bom: false, eol: '\r\n', mixedEol: false },
];

function run(cmd: StateCommand, state: EditorState): Transaction | null {
  let out: Transaction | null = null;
  cmd({ state, dispatch: (tr) => { out = tr; } });
  return out;
}

/** One file buffer per format, checking each change it emits against the bytes it should give. */
class AdapterCheck {
  readonly buffer: FileBuffer;
  readonly format: TextFormat;
  private bytes: Uint8Array | null;
  private version = 0;
  transactions = 0;
  edits = 0;
  held = 0;

  constructor(doc: Text, format: TextFormat) {
    this.format = format;
    this.buffer = new FileBuffer('x.tex', doc, format);
    this.bytes = encodable(doc.toString(), format.encoding) ? encodeText(doc.toString(), format) : null;
  }

  apply(tr: Transaction, where: string): void {
    if (!tr.docChanged) return;
    this.transactions++;
    if (this.bytes === null) {
      // The file as read cannot be written; send it whole once it can (the pane does this).
      const fc = this.buffer.whole(tr.newDoc);
      if (fc !== null) {
        this.version++;
        expect(fc.version, where).toBe(this.version);
        this.bytes = fc.text!;
      }
      return;
    }
    const fc = this.buffer.change(tr.startState.doc, tr.changes, tr.newDoc);
    const text = tr.newDoc.toString();
    if (fc === null) {
      if (encodable(text, this.format.encoding)) {
        // held-back changes that cancel out: the session has this text already
        expect(this.buffer.sent.toString(), `${where}: nothing sent, but the session's text differs`).toBe(text);
        expect(this.buffer.problem, where).toBeNull();
      } else {
        expect(this.buffer.problem, where).toMatch(/^cannot write/);
        this.held++;
      }
      return;
    }
    this.version++;
    expect(fc.version, `${where}: versions strictly increasing`).toBe(this.version);
    const edits = fc.edits!;
    let at = -1;
    for (const e of edits) {
      expect(e.from, `${where}: offsets ascending, not overlapping`).toBeGreaterThan(at);
      expect(e.to, where).toBeGreaterThanOrEqual(e.from);
      at = e.to;
    }
    this.edits += edits.length;
    const next = applyByteEdits(this.bytes, edits);
    const want = encodeText(text, this.format);
    expect(Buffer.from(next).equals(Buffer.from(want)), `${where}: ${this.format.encoding} ${JSON.stringify(this.format.eol)} bytes after the change`).toBe(true);
    this.bytes = next;
    // the line table is the one a fresh scan gives, and maps back
    const fresh = LineBytes.of(tr.newDoc, this.format);
    const table = this.buffer.lineBytes;
    for (let n = 1; n <= tr.newDoc.lines; n++) {
      const from = tr.newDoc.line(n).from;
      expect(table.offset(tr.newDoc, from), `${where}: line ${n} start`).toBe(fresh.offset(tr.newDoc, from));
    }
    expect(table.total(tr.newDoc), where).toBe(want.length);
    for (let k = 0; k < 8; k++) {
      let p = Math.floor((k / 8) * tr.newDoc.length);
      if (/[\udc00-\udfff]/.test(text[p] ?? '')) p--;
      expect(table.position(tr.newDoc, table.offset(tr.newDoc, p)), `${where}: position of offset of ${p}`).toBe(p);
    }
  }
}

interface Totals {
  actions: number;
  edits: number;
  wrapped: number;
  undone: number;
  adapter: number;
  held: number;
  repaired: number;
}

function session(seed: number, mode: WrapSettings['mode'], totals: Totals): void {
  const r = new Rand(seed);
  const alphabet = { latin1Only: r.chance(0.3) };
  const text = document(r, alphabet);
  const partial = settings(r, mode);
  const full = resolveSettings(partial);
  let state = EditorState.create({
    doc: text,
    selection: EditorSelection.cursor(r.int(text.length + 1)),
    extensions: [history(), wrapSettings.of(partial), hardWrap()],
  });
  const checks = FORMATS.map((f) => new AdapterCheck(state.doc, f));
  let time = Date.now();
  for (let step = 0; step < STEPS; step++) {
    const act = action(r, state, alphabet);
    const where = `seed ${seed} (${mode}, column ${full.column}) step ${step} ${act.name}`;
    const before = state.doc.toString();
    time += 1000;
    const twin = EditorState.create({ doc: state.doc, selection: state.selection });
    const user = twin.update(act.spec);
    const tr = state.update(act.spec, { annotations: Transaction.time.of(time) });
    totals.actions++;
    const after = tr.newDoc.toString();
    const userText = user.newDoc.toString();
    if (act.kind !== null && user.docChanged) {
      totals.edits++;
      const ranges: Array<{ from: number; to: number }> = [];
      user.changes.iterChanges((_fa, _ta, fb, tb) => ranges.push({ from: fb, to: tb }));
      const want = applyChanges(userText, rewrapAfterEdit(userText, { ranges, kind: act.kind, cursor: user.newSelection.main.head }, full));
      // gate 1: the filter's result is the engine's
      expect(after, `${where}: document after the action`).toBe(want);
      if (after !== userText) {
        totals.wrapped++;
        // gate 3: the wrap changes alone keep the token stream
        const d = tokenDifference(userText, after, full);
        expect(d, `${where}: wrap changed the tokens`).toBeNull();
      }
    } else {
      expect(after, `${where}: no wrap without an edit`).toBe(userText);
    }
    for (const c of checks) c.apply(tr, where);
    // the filter never leaves an inverted selection range (see repairSelection)
    expect(repairSelection(tr.state), `${where}: selection after the action`).toBeNull();
    state = tr.state;
    if (!tr.docChanged) continue;
    // gate 1: one undo restores the document before the action, redo the one after
    const u = run(undo, state);
    expect(u, `${where}: undo`).not.toBeNull();
    expect(u!.newDoc.toString(), `${where}: after undo`).toBe(before);
    for (const c of checks) c.apply(u!, where + ' (undo)');
    const rd = run(redo, u!.state);
    expect(rd, `${where}: redo`).not.toBeNull();
    expect(rd!.newDoc.toString(), `${where}: after redo`).toBe(after);
    for (const c of checks) c.apply(rd!, where + ' (redo)');
    state = rd!.state;
    // CodeMirror's history can map the selection of a redo into an inverted range when the
    // wrap's changes merged with a replaced selection; the pane repairs it, and so does this
    const repair = repairSelection(state);
    if (repair !== null) {
      state = state.update(repair).state;
      totals.repaired++;
    }
    totals.undone++;
  }
  for (const c of checks) {
    totals.adapter += c.transactions;
    totals.held += c.held;
  }
}

// Sessions run in chunks of 20, one test each, yielding between sessions: a worker that
// does not return to its event loop for a minute makes vitest's own messages time out.
const CHUNK = 20;

describe('gates 1–3 over scripted sessions', () => {
  for (const mode of ['fill', 'sentence'] as const) {
    describe(`${mode} mode`, () => {
      const totals: Totals = { actions: 0, edits: 0, wrapped: 0, undone: 0, adapter: 0, held: 0, repaired: 0 };
      for (let from = 0; from < RUNS; from += CHUNK) {
        const to = Math.min(RUNS, from + CHUNK);
        it(`sessions ${from + 1}–${to}: filter = engine, one undo step, adapter exact, tokens kept`, async () => {
          for (let i = from; i < to; i++) {
            session(SEED + i * 7919 + (mode === 'fill' ? 0 : 1), mode, totals);
            await new Promise((r) => setTimeout(r, 0)); // let the worker answer vitest's messages
          }
        });
      }
      afterAll(() => {
        console.log(`${mode}: ${RUNS} sessions, ${totals.actions} actions, ${totals.edits} edits, ${totals.wrapped} re-wrapped, ${totals.undone} undo/redo checked (${totals.repaired} redo selections repaired), ${totals.adapter} adapter transactions (${totals.held} held back as unencodable)`);
        expect(totals.wrapped).toBeGreaterThan(0);
      });
    });
  }
});

describe('history with fast typing', () => {
  it('never undoes a wrap change apart from its keystroke', () => {
    let checked = 0;
    for (let i = 0; i < Math.max(8, RUNS / 2); i++) {
      const r = new Rand(SEED + 100_003 * (i + 1));
      const partial = settings(r, i % 2 === 0 ? 'fill' : 'sentence');
      const text = document(r, { latin1Only: false });
      let state = EditorState.create({ doc: text, selection: EditorSelection.cursor(r.int(text.length + 1)), extensions: [history(), wrapSettings.of(partial), hardWrap()] });
      const seen = new Set<string>([state.doc.toString()]);
      let time = Date.now();
      for (let k = 0; k < 80; k++) {
        const act = action(r, state, { latin1Only: false });
        time += act.kind === null ? 1000 : 20;
        state = state.update(act.spec, { annotations: Transaction.time.of(time) }).state;
        seen.add(state.doc.toString());
      }
      for (let tr = run(undo, state); tr !== null; tr = run(undo, state)) {
        state = tr.state;
        expect(seen.has(state.doc.toString()), `seed ${i}: undo reached a document that was never between actions`).toBe(true);
        checked++;
      }
      expect(state.doc.toString()).toBe(text);
    }
    expect(checked).toBeGreaterThan(0);
  });
});
