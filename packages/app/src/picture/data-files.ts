/**
 * Data files in the picture window (docs/26 stage P5): the files pgfplots tables are read from
 * (`\addplot table {data.csv}`), and a new one Insert → Plot… makes for more rows than an inline
 * table takes (stage P4, written at Apply).
 *
 * - Each file a plot names is read once, through main, from the project window: the editor's text
 *   when the file is open there, else the disk's. Outside the project, not a data file, or over
 *   `DATA_EDIT_MAX`: not read, and the reason is said where its points would be.
 * - The working texts are kept in the source pane's state (`dataField`), changed by `dataEdit`
 *   effects that the pane's history inverts: ⌘Z in the window takes back a cell's edit as it takes
 *   back the picture's.
 * - The session is sent each file whose text it does not have yet (`picture-text`'s `files`), and
 *   typesets it from then on in place of the project's.
 * - Apply sends the files changed (and the new ones) with the picture: main checks them; the paper's
 *   window changes them in their tabs, one Undo with the picture (or writes the new ones).
 */

import { invertedEffects } from '@codemirror/commands';
import { ChangeSet, StateEffect, StateField, Text, type EditorState, type StateEffect as Effect, type TransactionSpec } from '@codemirror/state';
import type { Replacement } from '@texforge/tikz';

import type { PictureDataFile, PictureDataRead } from '../shared/picture-api.ts';

/** A change of a data file's working text (in the pane's history). */
export const dataEdit = StateEffect.define<{ path: string; changes: ChangeSet }>();
/** A data file's text as read, or as made (outside the history). */
export const dataLoad = StateEffect.define<{ path: string; text: Text }>();

/** The data files' working texts, by project path. */
export const dataField = StateField.define<ReadonlyMap<string, Text>>({
  create: () => new Map(),
  update(v, tr) {
    let out: Map<string, Text> | null = null;
    for (const e of tr.effects) {
      if (e.is(dataEdit)) {
        const t = (out ?? v).get(e.value.path);
        if (!t || e.value.changes.length !== t.length) continue;
        out ??= new Map(v);
        out.set(e.value.path, e.value.changes.apply(t));
      } else if (e.is(dataLoad)) {
        out ??= new Map(v);
        out.set(e.value.path, e.value.text);
      }
    }
    return out ?? v;
  },
});

/** Undo of a data file's edit: the inverse change, in reverse order. */
const dataHistory = invertedEffects.of((tr) => {
  const out: Array<Effect<unknown>> = [];
  const now = new Map(tr.startState.field(dataField));
  for (const e of tr.effects) {
    if (e.is(dataLoad)) now.set(e.value.path, e.value.text);
    if (!e.is(dataEdit)) continue;
    const t = now.get(e.value.path);
    if (!t || e.value.changes.length !== t.length) continue;
    out.push(dataEdit.of({ path: e.value.path, changes: e.value.changes.invert(t) }));
    now.set(e.value.path, e.value.changes.apply(t));
  }
  return out.reverse();
});

/** For the source pane's extensions. */
export const dataExtension = [dataField, dataHistory];

const strings = new WeakMap<Text, string>();

/** A working text as a string (kept: each text is turned into one once). */
export function textString(t: Text): string {
  let s = strings.get(t);
  if (s === undefined) {
    s = t.toString();
    strings.set(t, s);
  }
  return s;
}

function toText(s: string): Text {
  const t = Text.of(s.split('\n'));
  strings.set(t, s);
  return t;
}

/** What a file a plot names is, as read. */
interface Read {
  /** Its project path; null when it is not read (`why`). */
  path: string | null;
  /** The text read (what the window's edits are made against); null for a new file. */
  base: string | null;
  why: string | null;
}

export interface DataFilesHost {
  read(written: string): Promise<PictureDataRead>;
  state(): EditorState;
  dispatch(spec: TransactionSpec): void;
  /** A file was read: draw again (the typeset's points may come from it now). */
  changed(): void;
}

/** A data file's text sent to the session. */
export interface SentFile {
  file: string;
  text: string;
}

export class DataFiles {
  readonly #host: DataFilesHost;
  /** By the name as the picture writes it. */
  readonly #reads = new Map<string, Read | 'reading'>();
  /** What the session was sent, by path (a new session: nothing). */
  #session = new Map<string, string>();
  /** The names the source pane's text has now: only their files are applied. */
  #named = new Set<string>();

  constructor(host: DataFilesHost) {
    this.#host = host;
  }

  /** The files the source pane's plots read now: those not asked for yet are read. */
  want(names: Iterable<string>): void {
    this.#named = new Set(names);
    for (const n of this.#named) if (!this.#reads.has(n)) this.#read(n);
  }

  #read(written: string): void {
    this.#reads.set(written, 'reading');
    void this.#host.read(written).then(
      (r) => this.#took(written, r),
      () => this.#took(written, { ok: false, reason: 'it could not be read' }),
    );
  }

  #took(written: string, r: PictureDataRead): void {
    if (!r.ok) {
      this.#reads.set(written, { path: null, base: null, why: r.reason });
    } else if (r.text === null) {
      this.#reads.set(written, { path: null, base: null, why: 'no such file in the project' });
    } else {
      this.#reads.set(written, { path: r.path, base: r.text, why: null });
      if (!this.#host.state().field(dataField).has(r.path)) this.#host.dispatch({ effects: dataLoad.of({ path: r.path, text: toText(r.text) }), annotations: [] });
    }
    this.#host.changed();
  }

  /**
   * The project's files may have changed (the window was focused again): those the window has not
   * changed are read again, and the new text taken.
   */
  reread(): void {
    const field = this.#host.state().field(dataField);
    for (const [written, r] of this.#reads) {
      if (r === 'reading' || r.base === null || !r.path) continue;
      const t = field.get(r.path);
      if (t && textString(t) !== r.base) continue;
      const path = r.path;
      void this.#host.read(written).then((n) => {
        const now = this.#reads.get(written);
        if (!n.ok || n.text === null || n.path !== path || now === 'reading' || !now || now.base === n.text) return;
        const w = this.#host.state().field(dataField).get(path);
        if (w && textString(w) !== now.base) return;
        now.base = n.text;
        this.#host.dispatch({ effects: dataLoad.of({ path, text: toText(n.text) }) });
        this.#host.changed();
      });
    }
  }

  /** Insert → Plot…'s new file: kept here (and typeset) until Apply writes it. */
  addFresh(written: string, path: string, text: string): void {
    this.#reads.set(written, { path, base: null, why: null });
    this.#host.dispatch({ effects: dataLoad.of({ path, text: toText(text) }) });
  }

  #path(written: string): string | null {
    const r = this.#reads.get(written);
    return r && r !== 'reading' ? r.path : null;
  }

  /** A file's working text, by the name the picture writes; null when it is not read (or not yet). */
  text(written: string, field: ReadonlyMap<string, Text> = this.#host.state().field(dataField)): string | null {
    const p = this.#path(written);
    const t = p === null ? undefined : field.get(p);
    return t ? textString(t) : null;
  }

  /** Why a file the picture names is not read (null: it is, or is being read). */
  why(written: string): string | null {
    const r = this.#reads.get(written);
    return r && r !== 'reading' ? r.why : null;
  }

  /** The working text of `written` as of a state of the field (for a typeset candidate's points). */
  lookup(field: ReadonlyMap<string, Text>): (written: string) => string | null {
    return (w) => this.text(w, field);
  }

  /** Replacements on a file's working text as the effect that makes them (null: the file is not read). */
  edit(written: string, reps: readonly Replacement[]): Effect<unknown> | null {
    const p = this.#path(written);
    const t = p === null ? undefined : this.#host.state().field(dataField).get(p);
    if (!p || !t) return null;
    return dataEdit.of({ path: p, changes: ChangeSet.of(reps.map((r) => ({ from: r.from, to: r.to, insert: r.insert })), t.length) });
  }

  /** Files changed in the window, or new: not applied yet. */
  dirty(): boolean {
    return this.forApply().length > 0;
  }

  /** What Apply sends: each file the picture names that is changed from what was read, and each new one. */
  forApply(): PictureDataFile[] {
    const field = this.#host.state().field(dataField);
    const out: PictureDataFile[] = [];
    for (const [written, r] of this.#reads) {
      if (r === 'reading' || !r.path || !this.#named.has(written) || out.some((o) => o.path === r.path)) continue;
      const t = field.get(r.path);
      if (!t) continue;
      const text = textString(t);
      if (r.base === null || text !== r.base) out.push({ path: r.path, base: r.base, text });
    }
    return out;
  }

  /** After an Apply: the files' texts are the project's now. */
  applied(files: readonly PictureDataFile[]): void {
    for (const r of this.#reads.values()) {
      if (r === 'reading' || !r.path) continue;
      const f = files.find((x) => x.path === r.path);
      if (f) r.base = f.text;
    }
  }

  /** Revert: each changed file back to what was read, as effects of the revert's transaction (one Undo with it). */
  revertEffects(): Array<Effect<unknown>> {
    const field = this.#host.state().field(dataField);
    const out: Array<Effect<unknown>> = [];
    for (const r of this.#reads.values()) {
      if (r === 'reading' || !r.path || r.base === null) continue;
      const t = field.get(r.path);
      if (!t || textString(t) === r.base) continue;
      out.push(dataEdit.of({ path: r.path, changes: ChangeSet.of([{ from: 0, to: t.length, insert: r.base }], t.length) }));
    }
    return out;
  }

  /** A drag's text of a file, by the name the picture writes, as sent to the session (null: not read). */
  asSent(written: string, text: string): SentFile | null {
    const p = this.#path(written);
    return p ? { file: p, text } : null;
  }

  /** The files to send with a candidate: those whose text the session does not have (`moved`: a drag's, in place of the working text). */
  unsent(moved: readonly SentFile[] = []): SentFile[] {
    const field = this.#host.state().field(dataField);
    const out: SentFile[] = [];
    for (const r of this.#reads.values()) {
      if (r === 'reading' || !r.path || out.some((o) => o.file === r.path)) continue;
      const t = field.get(r.path);
      if (!t) continue;
      const text = moved.find((m) => m.file === r.path)?.text ?? textString(t);
      const has = this.#session.has(r.path) ? this.#session.get(r.path) : r.base;
      if (has !== text) out.push({ file: r.path, text });
    }
    return out;
  }

  /** Files sent to the session. */
  sent(files: readonly SentFile[]): void {
    for (const f of files) this.#session.set(f.file, f.text);
  }

  /** A new session (a new port): it has the project's files only. */
  newSession(): void {
    this.#session = new Map();
  }
}
