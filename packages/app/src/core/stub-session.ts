/**
 * A stand-in for `@texforge/core`'s session, behind the same `SessionHost` interface, so that
 * the shell can be built and tested before the typesetting core exists. It typesets nothing.
 * It keeps the files' text as the protocol describes (applying the client's byte edits), cuts
 * the main file into fake pages of `bytesPerPage` bytes, and follows the protocol's ordering
 * rules (docs/03 §4):
 *
 *   open  → status booting → invalidated(from 0) → status typesetting → pages → structure,
 *           diagnostics → status settled
 *   files → epoch + 1 → invalidated(from the first changed page) → status typesetting →
 *           after `editDelayMs`: the pages from there on → status settled
 *
 * A change that arrives while pages are being delivered abandons that run; the next one starts
 * from the earliest page not yet confirmed. `settled` is sent only when no change is pending.
 * Each page is an SVG (`PageOutput.kind = 'svg'`) showing the start of its slice of text.
 */

import { readFile } from 'node:fs/promises';

import type {
  ClientMessage,
  Diagnostic,
  DocumentEngine,
  FileChange,
  FileId,
  OpenProject,
  SessionContext,
  SessionHost,
  SessionMessage,
  Structure,
  Version,
} from '@texforge/protocol';
import { resolveInside } from '../main/paths.ts';

export interface StubOptions {
  bootMs?: number;
  pageMs?: number;
  editDelayMs?: number;
  bytesPerPage?: number;
  /** Read a project file (default: from disk, through the project path check). */
  readProjectFile?: (root: string, file: FileId) => Promise<Uint8Array>;
}

const DEFAULTS = { bootMs: 120, pageMs: 8, editDelayMs: 40, bytesPerPage: 1500 };

async function readFromDisk(root: string, file: FileId): Promise<Uint8Array> {
  return new Uint8Array(await readFile(await resolveInside(root, file)));
}

export function createStubSession(context: SessionContext, options: StubOptions = {}): SessionHost {
  return new StubSession(context, options);
}

export class StubSession implements SessionHost {
  readonly #ctx: SessionContext;
  readonly #o: Required<StubOptions>;
  #disposed = false;

  #root: string | null = null;
  #main: FileId | null = null;
  #engine: DocumentEngine = 'pdflatex';
  readonly #texts = new Map<FileId, Uint8Array>();
  readonly #versions = new Map<FileId, Version>();

  #epoch = 0;
  #total = 0;
  /** First page not yet delivered in the current epoch; `#total` when settled. */
  #confirmed = 0;
  /** Serialises everything that touches the texts (file reads are asynchronous). */
  #queue: Promise<void> = Promise.resolve();
  #openSeq = 0;
  #runToken = 0;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  #runStart = 0;
  #firstPageMs: number | undefined;
  #pendingChanges = 0;

  constructor(context: SessionContext, options: StubOptions) {
    this.#ctx = context;
    this.#o = { ...DEFAULTS, readProjectFile: readFromDisk, ...options };
  }

  receive(message: ClientMessage): void {
    if (this.#disposed) return;
    switch (message.type) {
      case 'open':
        this.#open(message);
        break;
      case 'files':
        this.#pendingChanges++;
        this.#enqueue(async () => {
          try {
            await this.#applyFiles(message.changes);
          } finally {
            this.#pendingChanges--;
          }
        });
        break;
      case 'disk': // the stub does not look at the disk again
      case 'view':
        break; // priority only; the stub has none
      case 'settle':
        this.#enqueue(async () => {
          if (this.#confirmed >= this.#total && this.#main !== null) this.#settled();
        });
        break;
      case 'forward': {
        const page = message.file === this.#main ? this.#pageOf(message.offset) : 0;
        this.#emit({ type: 'forward', id: message.id, hits: this.#total > 0 ? [{ page, rect: [72, 100, 540, 112] }] : [] });
        break;
      }
      case 'inverse': {
        const main = this.#main ?? '';
        const text = this.#texts.get(main);
        const offset = Math.min(message.page * this.#o.bytesPerPage, text?.length ?? 0);
        this.#emit({ type: 'inverse', id: message.id, file: main, line: text ? lineAt(text, offset) : 1, version: this.#versions.get(main) ?? 0 });
        break;
      }
      case 'export':
        this.#emit({
          type: 'export',
          id: message.id,
          ok: false,
          diagnostics: [{ severity: 'error', kind: 'internal', message: 'The stub session cannot export.' }],
        });
        break;
      case 'definition': // the stub defines nothing
        this.#emit({ type: 'definition', id: message.id, name: message.name, definition: null });
        break;
      case 'resource':
      case 'clear-cache':
        break;
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#cancelRun();
  }

  // ---------------------------------------------------------------- open

  #open(m: OpenProject): void {
    const seq = ++this.#openSeq;
    this.#cancelRun();
    this.#root = m.root;
    this.#main = m.main;
    this.#engine = m.engine;
    this.#texts.clear();
    this.#versions.clear();
    this.#epoch = 0;
    this.#total = 0;
    this.#confirmed = 0;
    this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: `stub session · ${m.engine}` });
    this.#enqueue(async () => {
      if (seq !== this.#openSeq) return;
      const bootDone = delay(this.#o.bootMs);
      let text: Uint8Array;
      try {
        text = await this.#o.readProjectFile(m.root, m.main);
      } catch (err) {
        await bootDone;
        if (seq !== this.#openSeq || this.#disposed) return;
        const message = `${m.main}: cannot read the main file (${(err as Error).message})`;
        this.#emit({ type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'error', kind: 'file', message, file: m.main, fatal: true }] });
        this.#emit({ type: 'status', phase: 'failed', epoch: 0, current: 0, detail: message });
        return;
      }
      await bootDone;
      if (seq !== this.#openSeq || this.#disposed) return;
      if (!this.#texts.has(m.main)) {
        this.#texts.set(m.main, text);
        this.#versions.set(m.main, 0);
      }
      this.#startRun(0, 0);
    });
  }

  // ---------------------------------------------------------------- changes

  async #applyFiles(changes: FileChange[]): Promise<void> {
    if (this.#root === null) return; // not open: nothing to change
    let from = Infinity;
    const problems: Diagnostic[] = [];
    for (const c of changes) {
      const last = this.#versions.get(c.file);
      if (last !== undefined && c.version <= last) {
        problems.push({ severity: 'error', kind: 'internal', file: c.file, message: `stub: version ${c.version} of ${c.file} is not newer than ${last}; change ignored` });
        continue;
      }
      if (c.deleted) {
        this.#texts.delete(c.file);
        this.#versions.set(c.file, c.version);
        from = Math.min(from, 0);
        continue;
      }
      let next: Uint8Array;
      if (c.text) next = c.text;
      else if (c.edits) {
        let base = this.#texts.get(c.file);
        if (base === undefined) {
          try {
            base = await this.#o.readProjectFile(this.#root, c.file);
          } catch (err) {
            problems.push({ severity: 'error', kind: 'internal', file: c.file, message: `stub: edits to ${c.file}, which cannot be read: ${(err as Error).message}` });
            continue;
          }
        }
        const applied = applyEdits(base, c.edits);
        if (typeof applied === 'string') {
          problems.push({ severity: 'error', kind: 'internal', file: c.file, message: `stub: bad edit to ${c.file}: ${applied}; change ignored` });
          continue;
        }
        next = applied;
      } else {
        problems.push({ severity: 'error', kind: 'internal', file: c.file, message: `stub: change to ${c.file} has neither text nor edits` });
        continue;
      }
      const old = this.#texts.get(c.file);
      this.#texts.set(c.file, next);
      this.#versions.set(c.file, c.version);
      if (c.file === this.#main) {
        const first = c.edits && c.edits.length > 0 ? c.edits[0]!.from : old ? firstDifference(old, next) : 0;
        from = Math.min(from, this.#pageOf(first));
      } else from = Math.min(from, 0);
    }
    if (problems.length > 0) this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: problems });
    if (this.#main === null || !this.#texts.has(this.#main)) return;
    if (from === Infinity) {
      // Nothing changed after all; a run that finished meanwhile skipped `settled` for us.
      if (this.#total > 0 && this.#confirmed >= this.#total && this.#pendingChanges <= 1) this.#settled();
      return;
    }
    this.#startRun(Math.min(from, this.#confirmed), this.#o.editDelayMs);
  }

  // ---------------------------------------------------------------- runs

  #startRun(from: number, wait: number): void {
    this.#cancelRun();
    const token = ++this.#runToken;
    this.#epoch++;
    this.#runStart = now();
    this.#firstPageMs = undefined;
    const text = this.#texts.get(this.#main!)!;
    this.#total = Math.max(1, Math.ceil(text.length / this.#o.bytesPerPage));
    from = Math.min(from, this.#total);
    this.#confirmed = from;
    const epoch = this.#epoch;
    this.#emit({ type: 'invalidated', epoch, from, total: this.#total });
    this.#emit({ type: 'status', phase: 'typesetting', epoch, current: from, total: this.#total, detail: `stub session · ${this.#engine}` });

    const next = (index: number): void => {
      if (token !== this.#runToken || this.#disposed) return;
      if (index >= this.#total) {
        this.#finish(token);
        return;
      }
      this.#emit(this.#page(index, epoch));
      this.#firstPageMs ??= now() - this.#runStart;
      this.#confirmed = index + 1;
      this.#later(() => next(index + 1), this.#o.pageMs);
    };
    this.#later(() => next(from), wait);
  }

  #finish(token: number): void {
    // `settled` only when no change is waiting to be applied (docs/03 §4).
    this.#enqueue(async () => {
      if (token !== this.#runToken || this.#disposed || this.#pendingChanges > 0) return;
      this.#emit(this.#structure());
      this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: this.#diagnostics() });
      this.#settled();
    });
  }

  #settled(): void {
    const ms: { pass: number; keystrokeToPage?: number } = { pass: Math.round(now() - this.#runStart) };
    if (this.#firstPageMs !== undefined) ms.keystrokeToPage = Math.round(this.#firstPageMs);
    this.#emit({ type: 'status', phase: 'settled', epoch: this.#epoch, current: this.#total, total: this.#total, ms });
  }

  #cancelRun(): void {
    this.#runToken++;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  #later(fn: () => void, ms: number): void {
    const t = setTimeout(() => {
      this.#timers.delete(t);
      fn();
    }, ms);
    this.#timers.add(t);
  }

  #enqueue(job: () => Promise<void>): void {
    this.#queue = this.#queue.then(job).catch((err: unknown) => {
      this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message: `stub: ${(err as Error)?.message ?? String(err)}` }] });
    });
  }

  #emit(m: SessionMessage): void {
    if (!this.#disposed) this.#ctx.emit(m);
  }

  // ---------------------------------------------------------------- fake output

  #pageOf(offset: number): number {
    return Math.max(0, Math.min(Math.floor(offset / this.#o.bytesPerPage), Math.max(0, this.#total - 1)));
  }

  #page(index: number, epoch: number): SessionMessage {
    const text = this.#texts.get(this.#main!)!;
    const slice = text.subarray(index * this.#o.bytesPerPage, (index + 1) * this.#o.bytesPerPage);
    const snippet = new TextDecoder().decode(slice).replace(/\s+/g, ' ').trim().slice(0, 80);
    const svg = new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792" viewBox="0 0 612 792">` +
        `<rect width="612" height="792" fill="#fff"/>` +
        `<text x="72" y="96" font-family="serif" font-size="12">${escapeXml(snippet)}</text>` +
        `<text x="306" y="740" font-family="serif" font-size="10" text-anchor="middle">${index + 1}</text></svg>`,
    );
    return {
      type: 'page',
      index,
      epoch,
      label: String(index + 1),
      box: [0, 0, 612, 792],
      output: { kind: 'svg', svg },
      versions: Object.fromEntries(this.#versions),
    };
  }

  #structure(): Structure {
    const main = this.#main!;
    const bytes = this.#texts.get(main)!;
    const bin = binary(bytes);
    const outline: Structure['outline'] = [];
    const levels: Record<string, number> = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4 };
    for (const m of bin.matchAll(/^[^%\n]*?\\(part|chapter|section|subsection|subsubsection)\*?\{([^}\n]*)\}/gm)) {
      const at = m.index! + m[0].length - m[2]!.length - 1;
      outline.push({ level: levels[m[1]!]!, title: utf8(bin, at, m[2]!.length), page: this.#pageOf(at), file: main, line: lineAt(bytes, at) });
    }
    const labels: Structure['labels'] = [];
    for (const m of bin.matchAll(/\\label\{([^}\n]*)\}/g)) {
      labels.push({ key: m[1]!, text: '?', page: String(this.#pageOf(m.index!) + 1) });
    }
    const inputs = new Set<FileId>([main]);
    for (const m of bin.matchAll(/\\(?:input|include)\{([^}\n]*)\}/g)) inputs.add(/\.tex$/.test(m[1]!) ? m[1]! : `${m[1]!}.tex`);
    return { type: 'structure', outline, labels, citations: [], inputs: [...inputs] };
  }

  /** A plausible error for each `\undefined`, so that the problems list has something to show. */
  #diagnostics(): Diagnostic[] {
    const main = this.#main!;
    const bytes = this.#texts.get(main)!;
    const bin = binary(bytes);
    const items: Diagnostic[] = [];
    for (const m of bin.matchAll(/\\undefined\b/g)) {
      items.push({
        severity: 'error',
        kind: 'tex',
        message: 'Undefined control sequence.',
        help: 'The control sequence at the end of the top line of your error message was never \\def\'ed.',
        file: main,
        line: lineAt(bytes, m.index!),
        version: this.#versions.get(main) ?? 0,
        page: this.#pageOf(m.index!),
      });
    }
    return items;
  }
}

// ---------------------------------------------------------------- helpers

/** Apply byte edits (ascending, non-overlapping, in old offsets). Returns an error string if invalid. */
export function applyEdits(base: Uint8Array, edits: NonNullable<FileChange['edits']>): Uint8Array | string {
  let size = base.length;
  let prev = 0;
  for (const e of edits) {
    if (!Number.isInteger(e.from) || !Number.isInteger(e.to) || e.from < prev || e.to < e.from || e.to > base.length) {
      return `range ${e.from}–${e.to} (file has ${base.length} bytes, previous edit ended at ${prev})`;
    }
    size += e.insert.length - (e.to - e.from);
    prev = e.to;
  }
  const out = new Uint8Array(size);
  let src = 0;
  let dst = 0;
  for (const e of edits) {
    out.set(base.subarray(src, e.from), dst);
    dst += e.from - src;
    out.set(e.insert, dst);
    dst += e.insert.length;
    src = e.to;
  }
  out.set(base.subarray(src), dst);
  return out;
}

function firstDifference(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return n;
}

function lineAt(bytes: Uint8Array, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < bytes.length; i++) if (bytes[i] === 10) line++;
  return line;
}

/** One character per byte, so that regular-expression indexes are byte offsets. */
function binary(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x4000) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x4000)));
  return s;
}

function utf8(bin: string, at: number, length: number): string {
  const b = new Uint8Array(length);
  for (let i = 0; i < length; i++) b[i] = bin.charCodeAt(at + i);
  return new TextDecoder().decode(b);
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function now(): number {
  return performance.now();
}
