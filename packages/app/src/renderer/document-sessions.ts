/**
 * The window's sessions: one for each document it has shown (docs/01 §4), so that going back to
 * a document shows it at once, as it was left, instead of typesetting it again from the start.
 * At most KEPT_DOCUMENTS are kept; the one shown least recently goes first. Each has a slot of
 * its own: a port to the core, a session behind it (main's core-host.ts), and a link
 * (session-link.ts). Main also limits the memory of all windows' sessions together
 * (main/session-memory.ts): told which slot is shown, it asks for a hidden one to be let go
 * (`release`) when the total passes its budget.
 *
 * Only the shown document's session talks to the panes. The others' messages are kept
 * (document-state.ts), and shown again when their document is: the panes are cleared, then given
 * the kept messages. Their epochs are shifted past every epoch the panes have seen, so that
 * epochs only increase for the panes (docs/03 §4–5); the shift stays while the document is shown.
 *
 * The first document a window shows may start with the pages its last session settled on
 * (last-pages.ts, `preload`): delivered before its session says anything, at epochs below all of
 * the session's, which is shifted past them, so that its pages replace them as they come.
 *
 * The core runs every session on one thread, so a hidden session is not given the edits made
 * meanwhile: it would typeset in the background, slowing the shown one. The edits are kept, per
 * file, and sent when its document is shown again; the session then typesets from the first
 * change, as it does for an edit. So are the names of files changed on disk (`disk`).
 */

import type { BuildSettings, ClientMessage, DocumentEngine as EngineName, FileChange, FileId, SessionMessage, View } from '@texforge/protocol';

import { DocumentState } from './document-state.ts';
import type { LinkEvent, SessionLink } from './session-link.ts';

/** How many documents a window keeps a session for, the shown one included. */
export const KEPT_DOCUMENTS = 4;

/** Past this many edits of one file kept for a hidden session, they become the buffer's whole text. */
const EDITS_KEPT = 32;

/** What a session typesets. A change of engine or build settings needs a new session. */
export interface DocumentKey {
  root: string;
  main: FileId;
  engine: EngineName;
  build: BuildSettings;
}

export interface SessionsHost {
  /** The link for a slot, made at its first use. */
  link(slot: number): SessionLink;
  /** Ask main for a port on a slot (a new session there, replacing the old one). */
  connect(slot: number): void;
  disconnect(slot: number): void;
  /** A message for the panes (the shell's `#receive`). */
  deliver(m: SessionMessage): void;
  /** The edited buffers (version above 0), whole, for a session just opened. */
  buffers(): FileChange[];
  /** An open buffer's version and whole text. */
  buffer(file: FileId): { version: number; text: Uint8Array } | null;
  /** The view to tell a session about, if there is one yet. */
  view(): View | null;
  /** Changes were sent to the shown session (it will typeset). */
  changed(): void;
  /** Another document is shown: clear what the panes hold outside the protocol (problems, logs). */
  switched(): void;
  /** The document on this slot is now the one shown (tell main, for its memory limit). */
  shown(slot: number): void;
  /** The shown document's session was opened again after the core restarted. */
  restarted(): void;
  /** The first page in sight, and going back to it. */
  top(): number | null;
  goTo(page: number): void;
}

interface Kept {
  slot: number;
  doc: DocumentKey;
  link: SessionLink;
  state: DocumentState;
  /** A port has arrived (or will) and its session has not been told what to typeset. */
  unopened: boolean;
  /** Changes made while the document was hidden, per file, in order. */
  pending: Map<FileId, FileChange[]>;
  /** Files changed on disk while the document was hidden (`disk`), told after `pending`. */
  disk: Set<FileId>;
  /** When it was last shown (a count). */
  used: number;
  /** The first page in sight when it was hidden. */
  top: number | null;
  /** Added to its epochs while it is shown. */
  offset: number;
}

const sameBuild = (a: BuildSettings, b: BuildSettings): boolean => JSON.stringify(a) === JSON.stringify(b);

export class DocumentSessions {
  readonly #host: SessionsHost;
  #kept: Kept[] = [];
  #shown: Kept | null = null;
  /** The highest epoch the panes have been given; -1 before the first. */
  #floor = -1;
  #clock = 0;
  readonly #wired = new Set<number>();
  /** The document whose last session's pages were delivered before it was shown (`preload`). */
  #preloaded: FileId | null = null;

  constructor(host: SessionsHost) {
    this.#host = host;
  }

  /** The slot of the shown document's session (a picture window's session is derived from it), or null. */
  get shownSlot(): number | null {
    return this.#shown?.slot ?? null;
  }

  /** The shown document's session can be talked to. */
  get connected(): boolean {
    const k = this.#shown;
    return k !== null && !k.unopened && k.link.connected;
  }

  /** The documents with a session, the shown one first (for tests and the inspector). */
  get documents(): FileId[] {
    return [...this.#kept].sort((a, b) => (a === this.#shown ? -1 : b === this.#shown ? 1 : b.used - a.used)).map((k) => k.doc.main);
  }

  /** The window typesets this document: show its session, starting one if it has none. */
  show(doc: DocumentKey): void {
    if (this.#kept.some((k) => k.doc.root !== doc.root)) this.clear();
    // Hidden sessions typeset with build settings that are no longer the project's: let them go.
    for (const k of [...this.#kept]) if (k !== this.#shown && k.doc.main !== doc.main && !sameBuild(k.doc.build, doc.build)) this.#drop(k);
    let k = this.#kept.find((x) => x.doc.main === doc.main);
    if (k && (k.doc.engine !== doc.engine || !sameBuild(k.doc.build, doc.build))) {
      // the same document, typeset otherwise: a new session (its pages are stale until replaced)
      k.doc = doc;
      k.unopened = true;
      k.pending.clear();
      k.disk.clear();
      this.#host.connect(k.slot);
      if (k === this.#shown) return;
    } else if (!k) k = this.#start(doc);
    else if (k === this.#shown) return;
    this.#activate(k);
  }

  /**
   * The TeX installation changed under the sessions (a MiKTeX package installed): the shown
   * document's session opens again, reading the trees anew; hidden ones go (opened when shown).
   */
  reopen(): void {
    for (const k of [...this.#kept]) if (k !== this.#shown) this.#drop(k);
    const k = this.#shown;
    if (!k) return;
    k.unopened = true;
    k.pending.clear();
    k.disk.clear();
    this.#host.connect(k.slot);
  }

  /** The hidden sessions of documents that are gone (renamed, or moved to the Trash) go. */
  forget(gone: (main: FileId) => boolean): void {
    for (const k of [...this.#kept]) if (k !== this.#shown && gone(k.doc.main)) this.#drop(k);
  }

  /** Every session goes (another project in the window). */
  clear(): void {
    for (const k of [...this.#kept]) this.#drop(k);
    this.#shown = null;
    this.#preloaded = null;
  }

  /**
   * Show the pages the document's last session settled on (last-pages.ts `keptPages`) while its
   * session typesets it from the beginning: only into panes that have been given nothing yet,
   * and only for the document shown, if one is. Its session's epochs are shifted past them, so
   * that its pages replace them. False if they were not shown.
   */
  preload(main: FileId, messages: readonly SessionMessage[]): boolean {
    if (this.#floor >= 0 || messages.length === 0) return false;
    const k = this.#shown;
    if (k && (k.doc.main !== main || k.offset !== 0)) return false;
    for (const m of messages) this.#deliverAs(m);
    if (k) k.offset = this.#floor + 1;
    else this.#preloaded = main;
    return true;
  }

  /** The shown document's pages as its session has them (document-state.ts `replay`), with what it typesets; null without one. */
  snapshot(): { doc: DocumentKey; messages: SessionMessage[] } | null {
    const k = this.#shown;
    if (!k || k.unopened || k.state.empty) return null;
    return { doc: k.doc, messages: k.state.replay() };
  }

  /** The highest epoch the panes have been given (-1 before the first). */
  get floor(): number {
    return this.#floor;
  }

  /**
   * To the shown session. Changes go to the hidden ones too, when their document is shown
   * again; before a session is opened they are not needed (it is given every edited buffer).
   */
  send(m: ClientMessage): boolean {
    const shown = this.#shown;
    if (m.type === 'files') for (const k of this.#kept) if (k !== shown && !k.unopened) this.#keep(k, m.changes);
    if (m.type === 'disk') for (const k of this.#kept) if (k !== shown && !k.unopened) for (const f of m.files) k.disk.add(f);
    if (!shown || shown.unopened) return false;
    return shown.link.send(m);
  }

  /**
   * Main asks for the session on `slot` back (memory). A hidden one goes, as one beyond the count
   * does: its document is typeset from the start when shown again. The shown one stays.
   */
  release(slot: number): boolean {
    const k = this.#kept.find((x) => x.slot === slot);
    if (!k || k === this.#shown) return false;
    this.#drop(k);
    return true;
  }

  /** The core process `core` went away. */
  lost(core: number): void {
    for (const k of this.#kept) k.link.lost(core);
  }

  #start(doc: DocumentKey): Kept {
    let slot: number;
    if (this.#kept.length >= KEPT_DOCUMENTS) {
      const hidden = this.#kept.filter((k) => k !== this.#shown).sort((a, b) => a.used - b.used);
      const old = hidden[0]!;
      slot = old.slot;
      this.#kept = this.#kept.filter((k) => k !== old);
      // its session is replaced on the same slot; nothing more of it is wanted
      old.link.close();
    } else {
      slot = 0;
      while (this.#kept.some((k) => k.slot === slot)) slot++;
    }
    const link = this.#host.link(slot);
    if (!this.#wired.has(slot)) {
      this.#wired.add(slot);
      link.on((e) => this.#event(slot, e));
    }
    const k: Kept = { slot, doc, link, state: new DocumentState(), unopened: true, pending: new Map(), disk: new Set(), used: 0, top: null, offset: 0 };
    this.#kept.push(k);
    this.#host.connect(slot);
    return k;
  }

  #drop(k: Kept): void {
    this.#kept = this.#kept.filter((x) => x !== k);
    if (this.#shown === k) this.#shown = null;
    k.link.close();
    this.#host.disconnect(k.slot);
  }

  #event(slot: number, e: LinkEvent): void {
    const k = this.#kept.find((x) => x.slot === slot);
    if (!k) return;
    if (e.kind === 'connected') {
      k.unopened = true;
      k.pending.clear();
      k.disk.clear();
      // a hidden session is opened when its document is shown
      if (k === this.#shown) this.#open(k, e.reason);
      return;
    }
    const m = e.message;
    k.state.record(m);
    if (k === this.#shown) this.#deliver(k, m);
    // an export asked for while this document was shown
    else if (m.type === 'export') this.#host.deliver(m);
  }

  #open(k: Kept, reason: 'connect' | 'restart'): void {
    const d = k.doc;
    k.link.send({ type: 'open', root: d.root, main: d.main, engine: d.engine, settings: d.build });
    k.unopened = false;
    k.pending.clear();
    k.disk.clear();
    // The session reads unedited files from disk (as version 0). Buffers that have been changed
    // since they were read go whole, at their current version.
    const changes = this.#host.buffers();
    if (changes.length > 0) {
      this.#host.changed();
      k.link.send({ type: 'files', changes });
    }
    const view = this.#host.view();
    if (view) k.link.send(view);
    if (reason === 'restart') this.#host.restarted();
  }

  #activate(k: Kept): void {
    const was = this.#shown;
    if (was) was.top = this.#host.top();
    k.used = ++this.#clock;
    this.#shown = k;
    this.#host.shown(k.slot);
    const replay = k.state.replay();
    const preloaded = this.#preloaded;
    this.#preloaded = null;
    if (this.#floor < 0) k.offset = 0;
    // the first document, over its last session's pages: they stay until its pages replace them
    else if (preloaded === k.doc.main && replay.length === 0 && k.offset === 0) k.offset = this.#floor + 1;
    else {
      // Clear the panes at a new epoch, then show this document above it.
      let low = k.link.base;
      for (const m of replay) if ('epoch' in m && m.epoch < low) low = m.epoch;
      const at = this.#floor + 1;
      k.offset = Math.max(0, at + 1 - low);
      this.#host.switched();
      // the other document's defined names go (none: completion's own lists)
      if (!replay.some((m) => m.type === 'names')) this.#deliverAs({ type: 'names', engine: 'pdftex', names: [], internal: [] });
      this.#deliverAs({ type: 'invalidated', epoch: at, from: 0, total: 0 });
      this.#deliverAs({ type: 'destinations', epoch: at, names: {} });
      if (!replay.some((m) => m.type === 'structure')) this.#deliverAs({ type: 'structure', outline: [], labels: [], citations: [], inputs: [] });
    }
    for (const m of replay) this.#deliver(k, m);
    if (k.link.connected) {
      if (k.unopened) this.#open(k, 'connect');
      else {
        this.#flush(k);
        const view = this.#host.view();
        if (view) k.link.send(view);
      }
    }
    if (k.top !== null) this.#host.goTo(k.top);
  }

  #deliver(k: Kept, m: SessionMessage): void {
    this.#deliverAs(k.offset !== 0 && 'epoch' in m ? { ...m, epoch: m.epoch + k.offset } : m);
  }

  #deliverAs(m: SessionMessage): void {
    if ('epoch' in m && m.epoch > this.#floor) this.#floor = m.epoch;
    this.#host.deliver(m);
  }

  /** A hidden session's changes, kept for when its document is shown. */
  #keep(k: Kept, changes: readonly FileChange[]): void {
    for (const c of changes) {
      if (c.text !== undefined || c.deleted) {
        k.pending.set(c.file, [c]);
        continue;
      }
      const list = k.pending.get(c.file) ?? [];
      list.push(c);
      k.pending.set(c.file, list);
      if (list.length > EDITS_KEPT) {
        const b = this.#host.buffer(c.file);
        if (b && b.version === c.version) k.pending.set(c.file, [{ file: c.file, version: b.version, text: b.text }]);
      }
    }
  }

  #flush(k: Kept): void {
    this.#flushEdits(k);
    if (k.disk.size === 0) return;
    const files = [...k.disk];
    k.disk.clear();
    k.link.send({ type: 'disk', files });
  }

  #flushEdits(k: Kept): void {
    if (k.pending.size === 0) return;
    const changes: FileChange[] = [];
    for (const [file, list] of k.pending) {
      const last = list[list.length - 1]!;
      const b = last.text === undefined && !last.deleted ? this.#host.buffer(file) : null;
      // the buffer as it is, if it is what the edits made (fewer bytes than every edit)
      if (b && b.version === last.version) changes.push({ file, version: b.version, text: b.text });
      else changes.push(...list);
    }
    k.pending.clear();
    this.#host.changed();
    k.link.send({ type: 'files', changes });
  }
}
