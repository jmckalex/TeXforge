/**
 * The viewer's fixture session (M7): a `SessionHost` that serves real `pdf-objects` pages without
 * an engine. It splits ordinary PDFs built from the project's main file with the M7a splitter
 * (src/assemble/split.ts) and sends what the engine's object store would (handover/preview-backend.md:
 * `ObjectStore.takeChanges`, `pageMessage`), in the order of docs/03 §4:
 *
 *   open  → status booting → invalidated(epoch 1, from 0) → status typesetting →
 *           per page: [resources] page sync → destinations → status settled
 *   files → epoch + 1 → invalidated(from the first page that differs) → status typesetting →
 *           after `editDelayMs`: the pages from there on → status settled
 *
 * The project folder holds `<stem>.tex` (the main file), `<stem>.pdf` and `<stem>.synctex`
 * (pdflatex -synctex=-1), and edited variants `<stem><suffix>.pdf`/`.synctex`. Each `files`
 * message moves to the next variant of `cycle` (default: the base and `-v`, so edits alternate
 * between two versions of one page). The text of the files is tracked (byte edits applied) only
 * for forward search; what is typeset is the variant.
 *
 * Shared objects are given out as the store does: before the first page that needs them, again
 * at the current epoch when their bytes differ from the newest version given out. Object byte
 * arrays are copies (a structured clone of a view would copy the whole PDF).
 *
 * Two things are not in the protocol and are sent here so that the viewer can be tested; the real
 * session must provide them (handover/viewer.md):
 *  - `{ type: 'destinations', epoch, names }`: named destinations for internal links;
 *  - a `forward` reply with `id: 0`, unasked, when `View.follow` is on and the page the cursor's
 *    line is on has just been sent.
 *
 * Node only (reads files).
 */
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type {
  ClientMessage,
  FileChange,
  FileId,
  Page,
  PdfObject,
  SessionContext,
  SessionFactory,
  SessionHost,
  SessionMessage,
  Version,
} from '@texforge/protocol';
import { splitPdf, type SplitResult } from '../../src/assemble/split.ts';
import { namedDestinations, type DestinationsMessage } from './destinations.ts';
import { splitSynctex, type SyncPageRecords } from './synctex.ts';

export interface FixtureOptions {
  /** Variant suffixes, cycled through by successive edits ('' is the base). */
  cycle?: string[];
  /** Delay between a `files` message and the first page of the new epoch (ms). */
  editDelayMs?: number;
  /** Delay between pages (ms); 0 sends them back to back. */
  pageMs?: number;
  bootMs?: number;
  /** Folder of the PDFs (default: the project root). */
  dir?: string;
  /** Called with every message emitted (tests). */
  onEmit?: (m: SessionMessage | DestinationsMessage) => void;
}

interface Variant {
  suffix: string;
  bytes: Uint8Array;
  split: SplitResult;
  sync: SyncPageRecords[];
  dests: DestinationsMessage['names'];
  shared: Map<number, PdfObject>;
}

const DEFAULTS = { cycle: ['', '-v'], editDelayMs: 40, pageMs: 2, bootMs: 50 };

/** Options from the environment, for the app built with the fixture (bin/app-with-fixture.ts). */
export function fixtureOptionsFromEnv(env: Record<string, string | undefined> = process.env): FixtureOptions {
  const o: FixtureOptions = {};
  if (env.TEXFORGE_FIXTURE_CYCLE) o.cycle = env.TEXFORGE_FIXTURE_CYCLE.split(',').map((s) => (s === 'base' ? '' : s));
  if (env.TEXFORGE_FIXTURE_EDIT_MS) o.editDelayMs = Number(env.TEXFORGE_FIXTURE_EDIT_MS);
  if (env.TEXFORGE_FIXTURE_PAGE_MS) o.pageMs = Number(env.TEXFORGE_FIXTURE_PAGE_MS);
  return o;
}

export const sessionFactory: SessionFactory = (context) => new FixtureSession(context, fixtureOptionsFromEnv());

export function createFixtureSession(context: SessionContext, options: FixtureOptions = {}): FixtureSession {
  return new FixtureSession(context, options);
}

export class FixtureSession implements SessionHost {
  readonly #ctx: SessionContext;
  readonly #o: Required<Omit<FixtureOptions, 'dir' | 'onEmit'>> & Pick<FixtureOptions, 'dir' | 'onEmit'>;
  #disposed = false;
  #root = '';
  #main: FileId = '';
  #stem = '';
  readonly #variants = new Map<string, Promise<Variant>>();
  #current: Variant | null = null;
  #step = 0;
  #epoch = 0;
  /** The first page not yet sent in the current epoch (the page count once a run is complete). */
  #confirmed = 0;
  /** The newest bytes given out per shared number. */
  readonly #given = new Map<number, Uint8Array>();
  readonly #texts = new Map<FileId, Uint8Array>();
  readonly #versions = new Map<FileId, Version>();
  #view: Extract<ClientMessage, { type: 'view' }> | null = null;
  #run = 0;
  #queue: Promise<void> = Promise.resolve();
  #pendingFiles = 0;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(context: SessionContext, options: FixtureOptions) {
    this.#ctx = context;
    this.#o = { ...DEFAULTS, ...options };
  }

  get epoch(): number {
    return this.#epoch;
  }

  get variant(): string | null {
    return this.#current?.suffix ?? null;
  }

  receive(m: ClientMessage): void {
    if (this.#disposed) return;
    switch (m.type) {
      case 'open':
        this.#root = m.root;
        this.#main = m.main;
        this.#stem = basename(m.main).replace(/\.tex$/, '');
        this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: 'fixture session' });
        this.#enqueue(() => this.#open());
        break;
      case 'files':
        this.#pendingFiles++;
        this.#enqueue(async () => {
          try {
            await this.#files(m.changes);
          } finally {
            this.#pendingFiles--;
          }
        });
        break;
      case 'view':
        this.#view = m;
        break;
      case 'forward': {
        const hits = this.#forward(m.file, m.offset);
        this.#emit({ type: 'forward', id: m.id, hits });
        break;
      }
      case 'inverse': {
        const hit = this.#inverse(m.page, m.x, m.y);
        if (hit) this.#emit({ type: 'inverse', id: m.id, file: hit.file, line: hit.line, version: this.#versions.get(hit.file) ?? 0 });
        break;
      }
      case 'resource': {
        const cur = this.#current;
        if (!cur) break;
        const objects = m.objects.map((n) => cur.shared.get(n)).filter((o): o is PdfObject => o !== undefined).map(copyObject);
        if (objects.length > 0) {
          for (const o of objects) this.#given.set(o.num, o.bytes);
          this.#emit({ type: 'resources', epoch: this.#epoch, objects }, objects.map((o) => o.bytes.buffer as ArrayBuffer));
        }
        break;
      }
      case 'settle':
      case 'export':
      case 'clear-cache':
        break;
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#run++;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  /** Resolves when everything queued so far has been done (tests). */
  idle(): Promise<void> {
    return this.#queue;
  }

  // ---------------------------------------------------------------- runs

  async #open(): Promise<void> {
    const boot = delay(this.#o.bootMs, this.#timers);
    try {
      const text = new Uint8Array(await readFile(join(this.#root, this.#main)));
      this.#texts.set(this.#main, text);
      this.#versions.set(this.#main, 0);
      this.#current = await this.#variant(this.#o.cycle[0] ?? '');
    } catch (err) {
      const message = `fixture session: ${(err as Error).message}`;
      this.#emit({ type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'error', kind: 'internal', message, fatal: true }] });
      this.#emit({ type: 'status', phase: 'failed', epoch: 0, current: 0, detail: message });
      return;
    }
    await boot;
    if (this.#disposed) return;
    this.#start(0, 0);
  }

  async #files(changes: FileChange[]): Promise<void> {
    if (!this.#current) return;
    for (const c of changes) {
      this.#versions.set(c.file, c.version);
      if (c.deleted) this.#texts.delete(c.file);
      else if (c.text) this.#texts.set(c.file, c.text);
      else if (c.edits) {
        const base = this.#texts.get(c.file);
        if (base) this.#texts.set(c.file, applyEdits(base, c.edits));
      }
    }
    const old = this.#current;
    this.#step = (this.#step + 1) % this.#o.cycle.length;
    const next = await this.#variant(this.#o.cycle[this.#step] ?? '');
    if (this.#disposed) return;
    this.#current = next;
    this.#start(Math.min(firstDifference(old, next), this.#confirmed), this.#o.editDelayMs);
  }

  #start(from: number, wait: number): void {
    const run = ++this.#run;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
    const v = this.#current!;
    const epoch = ++this.#epoch;
    const total = v.split.pages.length;
    from = Math.min(from, total);
    this.#confirmed = from;
    this.#emit({ type: 'invalidated', epoch, from, total });
    this.#emit({ type: 'status', phase: 'typesetting', epoch, current: from, total, detail: 'fixture session' });
    const versions: Page['versions'] = { [this.#main]: this.#versions.get(this.#main) ?? 0 };
    const cursorLine = this.#cursorLine();
    let followed = false;
    const next = (i: number): void => {
      if (run !== this.#run || this.#disposed) return;
      if (i >= total) {
        this.#emit({ type: 'destinations', epoch, names: v.dests });
        if (this.#pendingFiles === 0) this.#emit({ type: 'status', phase: 'settled', epoch, current: total, total });
        return;
      }
      this.#ship(v, i, epoch, versions);
      this.#confirmed = i + 1;
      if (!followed && cursorLine !== null && this.#view?.follow) {
        const hits = this.#hits(v, this.#main, cursorLine).filter((h) => h.page === i);
        if (hits.length > 0) {
          followed = true;
          this.#emit({ type: 'forward', id: 0, hits });
        }
      }
      if (this.#o.pageMs > 0) this.#later(() => next(i + 1), this.#o.pageMs);
      else next(i + 1);
    };
    this.#later(() => next(from), wait);
  }

  #ship(v: Variant, i: number, epoch: number, versions: Page['versions']): void {
    const page = v.split.pages[i]!;
    const objects: PdfObject[] = [];
    for (const n of page.output.needs) {
      const o = v.shared.get(n);
      if (!o) continue;
      const given = this.#given.get(n);
      if (given && sameBytes(given, o.bytes)) continue;
      const copy = copyObject(o);
      this.#given.set(n, copy.bytes);
      objects.push(copy);
    }
    if (objects.length > 0) this.#emit({ type: 'resources', epoch, objects }, objects.map((o) => o.bytes.buffer as ArrayBuffer));
    const out = page.output;
    const own = out.own.map(copyObject);
    const msg: Page = {
      type: 'page',
      index: i,
      epoch,
      label: String(i + 1),
      box: [...page.box] as Page['box'],
      output: { kind: 'pdf-objects', page: out.page, parent: out.parent, own, needs: [...out.needs], inherited: out.inherited },
      versions,
    };
    this.#emit(msg, own.map((o) => o.bytes.buffer as ArrayBuffer));
    const sync = v.sync[i];
    if (sync) {
      const records = sync.records.slice();
      this.#emit({ type: 'sync', index: i, epoch, records, files: [...sync.files] }, [records.buffer]);
    }
  }

  // ---------------------------------------------------------------- variants

  #variant(suffix: string): Promise<Variant> {
    let p = this.#variants.get(suffix);
    if (!p) {
      p = this.#load(suffix);
      this.#variants.set(suffix, p);
    }
    return p;
  }

  async #load(suffix: string): Promise<Variant> {
    const dir = this.#o.dir ?? this.#root;
    const bytes = new Uint8Array(await readFile(join(dir, `${this.#stem}${suffix}.pdf`)));
    const split = splitPdf(bytes);
    let sync: SyncPageRecords[] = [];
    try {
      const text = await readFile(join(dir, `${this.#stem}${suffix}.synctex`), 'latin1');
      const mainName = basename(this.#main);
      sync = splitSynctex(text, (path) => (basename(path.replace(/\/\.\//g, '/')) === mainName ? this.#main : null));
    } catch {
      // no SyncTeX: no Sync messages
    }
    const dests = namedDestinations(bytes, split.pages);
    const shared = new Map(split.resources.objects.map((o) => [o.num, o]));
    return { suffix, bytes, split, sync, dests, shared };
  }

  // ---------------------------------------------------------------- search

  #cursorLine(): number | null {
    const c = this.#view?.cursor;
    if (!c || c.file !== this.#main) return null;
    const text = this.#texts.get(c.file);
    return text ? lineAt(text, c.offset) : null;
  }

  #forward(file: FileId, offset: number): Array<{ page: number; rect: [number, number, number, number] }> {
    const v = this.#current;
    const text = this.#texts.get(file);
    if (!v || !text) return [];
    return this.#hits(v, file, lineAt(text, offset));
  }

  /** Runs of records of `file`:`line` on one baseline, merged; with no exact line, the nearest line that has records. */
  #hits(v: Variant, file: FileId, line: number): Array<{ page: number; rect: [number, number, number, number] }> {
    let best = -1;
    let bestDist = Infinity;
    for (const p of v.sync) {
      const ref = p.files.indexOf(file);
      if (ref < 0) continue;
      for (let k = 0; k < p.records.length; k += 8) {
        if (p.records[k + 5] !== ref) continue;
        const l = p.records[k + 6]!;
        const d = Math.abs(l - line);
        if (d < bestDist || (d === bestDist && l < best)) {
          best = l;
          bestDist = d;
        }
      }
    }
    if (best < 0) return [];
    const hits: Array<{ page: number; rect: [number, number, number, number] }> = [];
    v.sync.forEach((p, page) => {
      const ref = p.files.indexOf(file);
      if (ref < 0) return;
      const byBaseline = new Map<number, [number, number, number, number]>();
      for (let k = 0; k < p.records.length; k += 8) {
        if (p.records[k + 5] !== ref || p.records[k + 6] !== best) continue;
        const [x, y, w, h, d] = [p.records[k]!, p.records[k + 1]!, p.records[k + 2]!, p.records[k + 3]!, p.records[k + 4]!];
        if (w <= 0) continue;
        const key = Math.round(y * 10);
        const r = byBaseline.get(key);
        if (r) {
          r[0] = Math.min(r[0], x);
          r[1] = Math.min(r[1], y - h);
          r[2] = Math.max(r[2], x + w);
          r[3] = Math.max(r[3], y + d);
        } else byBaseline.set(key, [x, y - h, x + w, y + d]);
      }
      for (const rect of byBaseline.values()) hits.push({ page, rect });
    });
    return hits;
  }

  #inverse(page: number, x: number, y: number): { file: FileId; line: number } | null {
    const p = this.#current?.sync[page];
    if (!p) return null;
    let best = -1;
    let bestArea = Infinity;
    let near = -1;
    let nearDist = Infinity;
    for (let k = 0; k < p.records.length; k += 8) {
      const [rx, ry, w, h, d] = [p.records[k]!, p.records[k + 1]!, p.records[k + 2]!, p.records[k + 3]!, p.records[k + 4]!];
      if (x >= rx && x <= rx + w && y >= ry - h && y <= ry + d) {
        const area = w * (h + d);
        if (area > 0 && area < bestArea) {
          best = k;
          bestArea = area;
        }
      }
      const dist = Math.hypot(Math.max(rx - x, 0, x - rx - w), Math.max(ry - h - y, 0, y - ry - d));
      if (dist < nearDist) {
        near = k;
        nearDist = dist;
      }
    }
    const k = best >= 0 ? best : near;
    if (k < 0) return null;
    return { file: p.files[p.records[k + 5]!]!, line: p.records[k + 6]! };
  }

  // ---------------------------------------------------------------- plumbing

  #emit(m: SessionMessage | DestinationsMessage, transfer?: ArrayBuffer[]): void {
    if (this.#disposed) return;
    this.#o.onEmit?.(m);
    this.#ctx.emit(m as SessionMessage, transfer);
  }

  #enqueue(job: () => Promise<void>): void {
    this.#queue = this.#queue.then(job).catch((err: unknown) => {
      this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message: `fixture session: ${(err as Error).message}` }] });
    });
  }

  #later(f: () => void, ms: number): void {
    const t = setTimeout(() => {
      this.#timers.delete(t);
      f();
    }, ms);
    this.#timers.add(t);
  }
}

function copyObject(o: PdfObject): PdfObject {
  return { num: o.num, bytes: o.bytes.slice() };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function samePage(a: Page & { output: { kind: 'pdf-objects' } }, b: Page & { output: { kind: 'pdf-objects' } }, va: Variant, vb: Variant): boolean {
  const x = a.output;
  const y = b.output;
  if (x.page !== y.page || x.parent !== y.parent || x.own.length !== y.own.length || x.needs.join() !== y.needs.join()) return false;
  if (!x.own.every((o, k) => o.num === y.own[k]!.num && sameBytes(o.bytes, y.own[k]!.bytes))) return false;
  return x.needs.every((n) => {
    const p = va.shared.get(n);
    const q = vb.shared.get(n);
    return p === q || (p !== undefined && q !== undefined && sameBytes(p.bytes, q.bytes));
  });
}

/** The first page index at which two variants differ (their length if one is a prefix of the other). */
export function firstDifference(a: Variant, b: Variant): number {
  const n = Math.min(a.split.pages.length, b.split.pages.length);
  for (let i = 0; i < n; i++) if (!samePage(a.split.pages[i]!, b.split.pages[i]!, a, b)) return i;
  return n;
}

function applyEdits(base: Uint8Array, edits: Array<{ from: number; to: number; insert: Uint8Array }>): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const e of edits) {
    parts.push(base.subarray(at, e.from), e.insert);
    at = e.to;
  }
  parts.push(base.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function lineAt(text: Uint8Array, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) if (text[i] === 0x0a) line++;
  return line;
}

function delay(ms: number, timers: Set<ReturnType<typeof setTimeout>>): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      timers.delete(t);
      resolve();
    }, ms);
    timers.add(t);
  });
}
