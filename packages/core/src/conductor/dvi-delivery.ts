/**
 * The `latex` route's pages in preview mode (docs/08 §9): the engine hands each page over as DVI
 * (EngineHost's page records), and dvips and Ghostscript make it a one-page PDF, sent as a
 * `pdf-file` page. The conductor keeps the preview's rules (a page is sent in order, in the epoch
 * it is current in); this module keeps the conversions:
 *
 * - **A job per page** not yet current at the client, from the first such page to the last
 *   shipped in the epoch, in order. Within an epoch pages are only added: a page the engine ships
 *   again after a reposition is the same page (docs/07 §6), and its job stays. At a new epoch a
 *   job stays only if its page record is still the host's; the others are dropped and their
 *   conversions aborted. So a page an edit has made stale is not converted, unless its conversion
 *   had already begun.
 * - **The DVI each page needs** comes from `DviPages` (dvips/dvi-pages.ts), kept in step with the
 *   host's page records: the preamble, the pages before as skeletons (their specials and font
 *   definitions), the page whole (`pageDvi`). Since the records are rolled back with checkpoints,
 *   so is this.
 * - **Made pages are kept** by the digest of that DVI and of the project files the conversion read
 *   (`MadeCache`): a page the engine makes again with the same bytes, after the same pages, is not
 *   converted again, as after an edit on an earlier page that changed only that page.
 * - **Conversions run in the converter's worker** (dvips/converter.ts), so pages appear when their
 *   PDF is ready; `wake` tells the session. With `inline` the conductor waits for them in the step
 *   that asked (the oracle: a replay must not depend on how long a conversion takes).
 *
 * A page whose conversion failed is sent as a blank page of the same size, so that the pages after
 * it can be sent; what dvips or Ghostscript said is a diagnostic.
 */
import type { FileId } from '@texforge/protocol';
import type { ToolWorld } from '@texforge/texdist';
import type { DvipsDiagnostic, DvipsProbes, DvipsResult } from '../dvips/index.ts';
import { DviPages } from '../dvips/dvi-pages.ts';
import type { PageRecord } from '../host/engine-host.ts';
import { mediaBox } from '../host/engine-host.ts';
import type { SyncPage } from '../sync/synctex.ts';
import { xxh64Hex } from '../vfs/hash.ts';
import { errorText } from '../session/error-text.ts';

/** A file view dvips reads through: texdist's ToolWorld, which core's `Vfs.view` gives. */
export type DvipsFiles = ToolWorld;

/** What dvips, Ghostscript or the converter said. */
export type DvipsMessage = DvipsDiagnostic;

/** A conversion's result (dvips/converter.ts `DvipsResult`; its times are not needed here). */
export type DvipsOutcome = Omit<DvipsResult, 'ms'> & { ms?: DvipsResult['ms'] };

/** The converter as the session uses it: dvips/converter.ts `DvipsConverter`, or a stand-in in tests. */
export interface PageConverter {
  /** Page `page` (1-based) of `dvi`, `DviPages.pageDvi(page)`: a one-page PDF. */
  page(r: { dvi: Uint8Array; page: number; files: DvipsFiles; jobName?: string; signal?: AbortSignal; started?: () => void }): Promise<DvipsOutcome>;
  /** A whole DVI file, as `dvips` and then `ps2pdf` make it. */
  document(r: { dvi: Uint8Array; files: DvipsFiles; jobName?: string; signal?: AbortSignal }): Promise<DvipsOutcome>;
}

/** A page made: what is sent for it. */
export interface MadePage {
  pdf: Uint8Array;
  box: [number, number, number, number];
  diagnostics: DvipsMessage[];
  /** Project files (/p paths) the conversion read besides the DVI: an edit to one makes the page again. */
  reads: string[];
  /**
   * Paths outside the project the conversion looked at (read, asked of, listed: TeX Live's font
   * caches, for a bitmap a native run may make later): a change there seen by the session's
   * watcher makes the page again.
   */
  outside?: string[];
  /** No PDF came: `pdf` is a blank page. */
  failed: boolean;
  /**
   * What the conversion's file view answered outside the TeX trees (`recording`): the page is
   * the one these files give only while `readsHold` says so.
   */
  check?: ReadonlyMap<string, string>;
}

/**
 * Ghostscript says this of every PSTricks page (pstricks.pro asks for transparency, which
 * pdfwrite leaves out unless told to allow it), as TeX Live's ps2pdf does: not worth showing.
 */
export function shownMessage(m: DvipsMessage): boolean {
  return !(m.source === 'ghostscript' && /^Transparency operations ignored\b/i.test(m.message.replace(/^[\s%*]*(WARNING:\s*)?/i, '')));
}

/** One page waiting for its PDF, or holding it until the pages before it are sent. */
export interface DviJob {
  readonly index: number;
  readonly rec: PageRecord;
  /** `Page.versions` and its SyncTeX records, as they were when the page shipped. */
  readonly versions: Record<FileId, number>;
  readonly sync: SyncPage | null;
  /** The digest the page's PDF is kept under. */
  readonly key: string;
  made: MadePage | null;
  readonly abort: AbortController;
  readonly done: Promise<void>;
}

export interface DviDeliveryOptions {
  converter: PageConverter;
  /** The file view a conversion reads the project through (the host's `vfs.view()`), at the time of asking. */
  files: () => DvipsFiles;
  /** dvips's name for the DVI (`<job>.dvi`): the PostScript's title. */
  jobName?: string;
  /** A page was made off the step: the session's loop should look (Actor.kick). */
  wake?: () => void;
  /** Wait for conversions in the step that asked for them (the oracle, a virtual clock). */
  inline?: boolean;
  /** Made pages kept across sessions of one converter, or this delivery's own. */
  cache?: MadeCache;
}

const LETTER: [number, number, number, number] = [0, 0, 612, 792];

/**
 * The DVI of the host's pages, as `DviPages` gives page n of it: kept in step with the page
 * records, which a rollback truncates and a run makes anew. A record is taken in once; when
 * one differs from the one taken (identity: a record is never changed), the pages from there are
 * dropped and taken in again.
 *
 * `key` is what page n's PDF is kept under: exactly what dvips's output for that page depends on
 * in the DVI `pageDvi` gives it (`carryOf`), without building that DVI.
 */
export class DviFeed {
  #pages = new DviPages();
  readonly #taken: PageRecord[] = [];
  /** Per page taken, what the pages up to it carry over to later ones (`carryOf`): the digest of the chain, and whether a special only marking specials came by. */
  readonly #carry: Array<{ chain: string; marks: boolean }> = [];

  /** `DviPages.pageDvi(index + 1)` of `records`; throws DviError on bytes that are not DVI. */
  pageDvi(records: readonly PageRecord[], index: number): Uint8Array {
    this.#take(records, index);
    return this.#pages.pageDvi(index + 1);
  }

  /**
   * The key page `index` (0-based) of `records` is kept under: two pages with the same key have
   * the same `pageDvi` as far as dvips's output is concerned (`carryOf`). Throws as `pageDvi` does.
   */
  key(records: readonly PageRecord[], index: number): string {
    this.#take(records, index);
    let before = { chain: xxh64Hex(this.#pages.preamble!), marks: false };
    for (let k = 0; k < index; k++) {
      let c = this.#carry[k];
      if (!c) {
        const { bytes, bop } = this.#pages.skeleton(k + 1);
        const carry = carryOf(bytes, bop);
        c = { chain: xxh64Hex(cat([new TextEncoder().encode(before.chain), carry.bytes])), marks: before.marks || carry.marks };
        this.#carry[k] = c;
      }
      before = c;
    }
    // The page whole, its bop's back-pointer left out (dvips reads it only to print in reverse).
    const page = this.#pages.pageBytes(index + 1);
    const at = bopOf(page);
    if (at >= 0) page.fill(0, at + 41, at + 45);
    return `c:${index + 1}:${before.marks ? 1 : 0}:${before.chain}:${page.length}:${xxh64Hex(page)}`;
  }

  #take(records: readonly PageRecord[], index: number): void {
    let i = 0;
    while (i < this.#taken.length && i <= index && this.#taken[i] === records[i]) i++;
    if (i < this.#taken.length) {
      if (i === 0) this.#pages = new DviPages();
      else this.#pages.truncate(i + 1);
      this.#taken.length = i;
      this.#carry.length = Math.min(this.#carry.length, i);
    }
    for (let k = this.#taken.length; k <= index; k++) {
      const rec = records[k]!;
      this.#taken.push(rec);
      const n = this.#pages.push(rec.bytes);
      if (n !== k + 1) {
        // Not a page of DVI as dvips reads one: start again next time.
        this.#taken.length = 0;
        this.#carry.length = 0;
        this.#pages = new DviPages();
        throw new Error(`the engine's page ${k + 1} is not a complete page of DVI`);
      }
    }
  }

  /** The whole file so far, without a postamble (the records' bytes in order). */
  static dviOf(records: readonly PageRecord[]): Uint8Array {
    let n = 0;
    for (const r of records) n += r.bytes.length;
    const out = new Uint8Array(n);
    let at = 0;
    for (const r of records) {
      out.set(r.bytes, at);
      at += r.bytes.length;
    }
    return out;
  }
}

function cat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Where a page's bop is in its bytes (lead-in: nops, fnt_defs, specials), or -1. */
function bopOf(page: Uint8Array): number {
  let at = 0;
  while (at < page.length) {
    const op = page[at]!;
    if (op === 139) return at;
    const len = leadInLength(page, at);
    if (len <= 0) return -1;
    at += len;
  }
  return -1;
}

/** The length of a nop, special or fnt_def at `at` (what may come before a bop), or 0. */
function leadInLength(b: Uint8Array, at: number): number {
  const op = b[at]!;
  const u = (off: number, k: number) => {
    let v = 0;
    for (let i = 0; i < k; i++) v = v * 256 + (b[at + off + i] ?? 0);
    return v;
  };
  if (op === 138) return 1;
  if (op >= 239 && op <= 242) {
    const k = op - 238;
    return 1 + k + u(1, k);
  }
  if (op >= 243 && op <= 246) {
    const k = op - 242;
    return 1 + k + 14 + (b[at + 1 + k + 12] ?? 0) + (b[at + 1 + k + 13] ?? 0);
  }
  return 0;
}

/**
 * What a page dvips skips carries over to the page it prints (`dvips -p =n -l =n` on
 * `DviPages.pageDvi(n)`, whose earlier pages are skeletons): dvipsk's skippage.c reads each
 * special with `predospecial(…, scanning = 0)` and each fnt_def with `fontdef`, and of the bop
 * only \count0 (skipover(40) passes the rest; the back-pointer is read only to print in reverse);
 * between pages (fontdef.c `skipnop`) a special is passed over and a fnt_def defined.
 *
 * So `bytes` keeps, in order: every lead-in command as it is, the bop's ten \count registers, every
 * fnt_def and every special of the page as it is, and the eop; except a special whose only effect
 * in predospecial (dospecial.c) is `usesspecial = 1` (`onlyMarksSpecials`), which `marks` stands
 * for (a flag, whatever the number of them). Throws on anything else (not a skeleton).
 */
export function carryOf(skeleton: Uint8Array, bop: number): { bytes: Uint8Array; marks: boolean } {
  const keep: Uint8Array[] = [];
  let marks = false;
  let at = 0;
  while (at < skeleton.length) {
    const op = skeleton[at]!;
    if (op === 139) {
      if (at !== bop) throw new Error('a skeleton with a second bop');
      keep.push(skeleton.subarray(at, at + 41));
      at += 45;
      continue;
    }
    if (op === 140) {
      keep.push(skeleton.subarray(at, at + 1));
      at += 1;
      continue;
    }
    const len = leadInLength(skeleton, at);
    if (len <= 0 || at + len > skeleton.length) throw new Error(`a skeleton with command ${op}`);
    const cmd = skeleton.subarray(at, at + len);
    if (at > bop && op >= 239 && op <= 242 && onlyMarksSpecials(cmd.subarray(1 + (op - 238)))) marks = true;
    else keep.push(cmd);
    at += len;
  }
  return { bytes: cat(keep), marks };
}

const MARKED: Record<string, string[]> = { o: ['om:'], l: ['landscape'], p: ['pos:', 'papersize'], x: ['xtex:'], s: ['src:'], h: ['header'], b: ['background'], c: ['color'] };

/**
 * Whether dvips, reading this special on a page it skips, does nothing but note that specials are
 * used (`usesspecial = 1`, so special.pro is sent): dvipsk's dospecial.c `predospecial` with
 * `scanning` 0. It trims what C's `<= ' '` calls blank at both ends (bytes 0–32, and 128–255
 * where char is signed: a special starting with one of those is taken as it is, either way), then
 * acts on `om:`, `landscape`, `pos:`, `papersize`, `xtex:`, `src:`, `header`, `background`,
 * `color` and `!` by their first characters; every other special falls through to
 * `usesspecial = 1` alone. All blank is no special at all: taken as it is.
 */
export function onlyMarksSpecials(payload: Uint8Array): boolean {
  let i = 0;
  while (i < payload.length && (payload[i]! <= 32 || payload[i]! >= 128)) i++;
  if (i === payload.length) return false;
  for (let k = 0; k < i; k++) if (payload[k]! >= 128) return false;
  const c = String.fromCharCode(payload[i]!);
  if (c === '!') return false;
  const starts = (w: string) => {
    if (payload.length - i < w.length) return false;
    for (let k = 0; k < w.length; k++) if (payload[i + k] !== w.charCodeAt(k)) return false;
    return true;
  };
  return !(MARKED[c] ?? []).some(starts);
}

/**
 * Made pages by the digest of their DVI, each with what the conversion read of the project
 * (through the file view: a figure, a header): a page is taken from here only if those files are
 * as they were. The TeX trees do not change while a session runs on them. A page may be kept
 * under several keys (the DVI's own digest, `keyOf`, and the session's `DviFeed.key`). Least
 * recently used pages go first beyond `limitBytes`.
 */
export class MadeCache {
  readonly #map = new Map<string, MadeEntry>();
  #bytes = 0;
  readonly limitBytes: number;

  constructor(limitBytes = 64 * 1024 * 1024) {
    this.limitBytes = limitBytes;
  }

  /** Pages kept. */
  get size(): number {
    return new Set(this.#map.values()).size;
  }

  get(key: string, files: DvipsFiles): MadePage | null {
    const e = this.#map.get(key);
    if (!e) return null;
    if (!readsHold(e.reads, files)) return null;
    for (const k of e.keys) {
      this.#map.delete(k);
      this.#map.set(k, e);
    }
    return e.made;
  }

  put(key: string | readonly string[], made: MadePage, reads: ReadonlyMap<string, string>): void {
    const keys = [...new Set(typeof key === 'string' ? [key] : key)];
    for (const k of keys) {
      const old = this.#map.get(k);
      if (old) this.#forget(old);
    }
    const e: MadeEntry = { made, reads, bytes: made.pdf.length + 256, keys };
    for (const k of keys) this.#map.set(k, e);
    this.#bytes += e.bytes;
    for (const [, old] of this.#map) {
      if (this.#bytes <= this.limitBytes || old === e) break;
      this.#forget(old);
    }
  }

  #forget(e: MadeEntry): void {
    let had = false;
    for (const k of e.keys) if (this.#map.get(k) === e) {
      this.#map.delete(k);
      had = true;
    }
    if (had) this.#bytes -= e.bytes;
  }
}

interface MadeEntry {
  made: MadePage;
  reads: ReadonlyMap<string, string>;
  bytes: number;
  keys: string[];
}

/** Whether a file view still answers as it did when a conversion read through it (`recording`). */
export function readsHold(reads: ReadonlyMap<string, string>, files: DvipsFiles): boolean {
  const lists = new Map<string, string[] | null>();
  for (const [what, sum] of reads) if (answer(files, what, lists) !== sum) return false;
  return true;
}

/**
 * The listings of project folders the worker used only to rule names out (worker.ts
 * `surelyAbsent`, `DvipsProbes`): the page depends on those names being absent, not on the whole
 * folder (TeX's own aux file appearing changes nothing). Each name ruled out is recorded
 * (`a:<path>`), and the listing's own entry dropped, unless dvips listed the folder itself.
 */
function narrowListings(seen: Map<string, string>, probes: DvipsProbes): void {
  const listed = new Set(probes.listed);
  for (const k of [...seen.keys()]) {
    const dir = k.slice(2);
    if (k.startsWith('l:') && (dir === '/p' || dir.startsWith('/p/')) && !listed.has(dir)) seen.delete(k);
  }
  for (const p of probes.absent) seen.set(`a:${p}`, '-');
}

/**
 * What a file view answers for `what` (`r:<path>` a read, `k:<path>` a kind, `l:<dir>` a listing,
 * `a:<path>` whether its folder's listing holds no name equal to its own, case ignored, as the
 * worker judges), as a short digest.
 */
function answer(files: DvipsFiles, what: string, lists = new Map<string, string[] | null>()): string {
  const p = what.slice(2);
  switch (what[0]) {
    case 'a': {
      const dir = p.slice(0, p.lastIndexOf('/')) || '/';
      if (!lists.has(dir)) lists.set(dir, files.list(dir));
      const names = lists.get(dir);
      const name = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
      return !names || !names.some((n) => n.toLowerCase() === name) ? '-' : 'there';
    }
    case 'r': {
      const b = files.read(p);
      return b ? `${b.length}:${xxh64Hex(b)}` : '-';
    }
    case 'k':
      return files.kind(p) ?? '-';
    default:
      return JSON.stringify(files.list(p));
  }
}

/** The view, recording what it answered outside the TeX trees (which do not change). */
function recording(files: DvipsFiles, seen = new Map<string, string>()): { view: DvipsFiles; seen: Map<string, string> } {
  const tree = (p: string) => p.startsWith('/t/');
  const view: DvipsFiles = {
    read: (p) => {
      const b = files.read(p);
      if (!tree(p)) seen.set(`r:${p}`, b ? `${b.length}:${xxh64Hex(b)}` : '-');
      return b;
    },
    kind: (p) => {
      const k = files.kind(p);
      if (!tree(p)) seen.set(`k:${p}`, k ?? '-');
      return k;
    },
    list: (d) => {
      const l = files.list(d);
      if (!tree(d)) seen.set(`l:${d}`, JSON.stringify(l));
      return l;
    },
    ...(files.denied ? { denied: (p: string) => files.denied!(p) } : {}),
    ...(files.root !== undefined ? { root: files.root } : {}),
  };
  return { view, seen };
}

/** A page with nothing on it, `box` in PDF points: what is shown for a page whose conversion failed. */
export function blankPdf(box: readonly number[]): Uint8Array {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [${box.join(' ')}] /Resources << >> >>`,
  ];
  let s = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(s);
}

export class DviDelivery {
  readonly options: DviDeliveryOptions;
  readonly feed = new DviFeed();
  readonly cache: MadeCache;
  /** Jobs in page order, one per page from the first not current at the client. */
  readonly jobs: DviJob[] = [];
  readonly counts = { requested: 0, converted: 0, cached: 0, dropped: 0, failed: 0, adopted: 0, rechecked: 0 };
  /** The box of the last page made, for a page that failed before any was. */
  #lastBox: [number, number, number, number] = LETTER;
  /** The host's records, as last seen (a job made again when what it read has changed). */
  #records: readonly PageRecord[] = [];
  /** Each job's conversion. */
  readonly #conv = new WeakMap<DviJob, Conversion>();
  /**
   * Conversions already running when their job was dropped, by page index: a worker finishes
   * them anyway, so the next run's page there takes this one if it has the same key, and the
   * other is cancelled when that page comes, or when the run ends.
   */
  readonly #orphans = new Map<number, Conversion>();

  constructor(o: DviDeliveryOptions) {
    this.options = o;
    this.cache = o.cache ?? new MadeCache();
  }

  get inline(): boolean {
    return this.options.inline === true;
  }

  /** No conversion is outstanding (every job is made). */
  get idle(): boolean {
    return this.jobs.every((j) => j.made !== null);
  }

  /**
   * A new epoch, the client's pages current up to `from`: the jobs from `from` on whose record is
   * still the host's are kept (as far as they follow one another), the others dropped (their
   * conversion cancelled, or, already running, kept for the same page in the new run), and the
   * host's other pages asked for. `capture` gives a page's versions and SyncTeX records, at the
   * time it is asked for.
   */
  reconcile(records: readonly PageRecord[], from: number, capture: (index: number) => { versions: Record<FileId, number>; sync: SyncPage | null }): void {
    const old = this.jobs.splice(0);
    let next = from;
    for (const j of old) {
      if (j.index === next && j.index < records.length && records[j.index] === j.rec) {
        this.jobs.push(j);
        next++;
      } else this.#drop(j, true);
    }
    this.extend(records, from, capture);
  }

  /**
   * In an epoch, the pages shipped since the last look are asked for: those of `records` after the
   * last job (or from `from`, the first page not current at the client, when there is none). The
   * pages before were asked for already; shipped again after a reposition, they are the same.
   */
  extend(records: readonly PageRecord[], from: number, capture: (index: number) => { versions: Record<FileId, number>; sync: SyncPage | null }): void {
    this.#records = records;
    const last = this.jobs.at(-1);
    for (let i = last ? last.index + 1 : from; i < records.length; i++) this.jobs.push(this.#request(records, i, capture(i)));
  }

  /**
   * The job for page `index`, if its PDF is ready and still what the files give: a page whose
   * conversion read a file (a figure, a header) that has changed since is made again, and is not
   * ready until then.
   */
  ready(index: number): DviJob | null {
    const j = this.jobs[0];
    if (!j || j.index !== index || !j.made) return null;
    const check = j.made.check;
    if (!check || readsHold(check, this.options.files())) return j;
    this.counts.rechecked++;
    this.jobs[0] = this.#request(this.#records, j.index, { versions: j.versions, sync: j.sync });
    return this.ready(index);
  }

  /** Take the first job (it has been sent). */
  shift(): DviJob | undefined {
    return this.jobs.shift();
  }

  /** Wait for every outstanding conversion. */
  async settle(): Promise<void> {
    while (!this.idle) await Promise.all(this.jobs.map((j) => j.done));
  }

  /** The run has ended: conversions kept for pages it might have made again are cancelled. */
  runEnded(): void {
    for (const c of this.#orphans.values()) this.#cancel(c);
    this.#orphans.clear();
  }

  /** Drop every job. */
  clear(): void {
    for (const j of this.jobs.splice(0)) this.#drop(j, false);
    this.runEnded();
  }

  #drop(j: DviJob, keep: boolean): void {
    const c = this.#conv.get(j);
    this.#conv.delete(j);
    if (j.made || !c) return;
    c.job = null;
    if (keep && c.started && !c.settled) {
      const old = this.#orphans.get(j.index);
      if (old && old !== c) this.#cancel(old);
      this.#orphans.set(j.index, c);
    } else this.#cancel(c);
  }

  #cancel(c: Conversion): void {
    if (c.settled || c.abort.signal.aborted) return;
    c.abort.abort();
    this.counts.dropped++;
  }

  #request(records: readonly PageRecord[], index: number, c: { versions: Record<FileId, number>; sync: SyncPage | null }): DviJob {
    this.counts.requested++;
    const rec = records[index]!;
    let key: string;
    try {
      key = this.feed.key(records, index);
    } catch (e) {
      this.counts.failed++;
      const made = failedPage([{ severity: 'error', source: 'dvips', message: `page ${index + 1} could not be read as DVI: ${(e as Error).message}` }], this.#lastBox);
      return { index, rec, ...c, key: '', made, abort: new AbortController(), done: Promise.resolve() };
    }
    const files = this.options.files();
    const hit = this.cache.get(key, files);
    const orphan = this.#orphans.get(index);
    if (orphan) this.#orphans.delete(index);
    if (hit) {
      if (orphan) this.#cancel(orphan);
      this.counts.cached++;
      return { index, rec, ...c, key, made: hit, abort: new AbortController(), done: Promise.resolve() };
    }
    let conv: Conversion;
    // taken over only while what it has read so far is what the files give now (the project's
    // listings aside: they are narrowed to the names looked for when it ends, and checked then)
    const sofar = orphan ? new Map([...orphan.seen].filter(([k]) => !(k === 'l:/p' || k.startsWith('l:/p/')))) : null;
    if (orphan && sofar && orphan.key === key && !orphan.settled && !orphan.abort.signal.aborted && readsHold(sofar, files)) {
      this.counts.adopted++;
      conv = orphan;
    } else {
      if (orphan) this.#cancel(orphan);
      conv = this.#convert(records, index, key, files);
    }
    const job: { -readonly [K in keyof DviJob]: DviJob[K] } = { index, rec, ...c, key, made: null, abort: conv.abort, done: Promise.resolve() };
    conv.job = job;
    this.#conv.set(job, conv);
    job.done = conv.result.then(() => undefined);
    return job;
  }

  /** A conversion of page `index`, kept by `key` when made; it fills in its job's PDF, if it still has one. */
  #convert(records: readonly PageRecord[], index: number, key: string, files: DvipsFiles): Conversion {
    const abort = new AbortController();
    const conv: Conversion = { key, abort, started: false, settled: false, job: null, result: Promise.resolve(), seen: new Map() };
    const dvi = this.feed.pageDvi(records, index);
    const o = {
      converter: this.options.converter,
      cache: this.cache,
      dvi,
      key,
      page: index + 1,
      files,
      signal: abort.signal,
      started: () => void (conv.started = true),
      box: this.#lastBox,
      seen: conv.seen,
      ...(this.options.jobName ? { jobName: this.options.jobName } : {}),
    };
    conv.result = madePage(o).then((made) => {
      conv.settled = true;
      if (!made || abort.signal.aborted) return;
      if (made.failed) this.counts.failed++;
      else this.#lastBox = made.box;
      this.counts.converted++;
      const job = conv.job;
      if (!job) return;
      job.made = made;
      this.options.wake?.();
    });
    return conv;
  }
}

/** One page's conversion, and the job it is for (none while kept for the next run, or after). */
interface Conversion {
  readonly key: string;
  readonly abort: AbortController;
  /** A worker has begun it (the converter's `started`): cancelling it no longer frees a worker at once. */
  started: boolean;
  settled: boolean;
  job: { made: MadePage | null } | null;
  result: Promise<void>;
  /** What it has read so far (`recording`). */
  seen: Map<string, string>;
}

/** The digest a page's PDF is kept under by the DVI itself (`DviFeed.pageDvi`): the oracle's. */
export function keyOf(dvi: Uint8Array): string {
  return `${dvi.length}:${xxh64Hex(dvi)}`;
}

/** A page whose conversion gave no PDF: blank, of the size `box`. */
function failedPage(diagnostics: DvipsMessage[], box: readonly number[], reads: string[] = [], check?: ReadonlyMap<string, string>): MadePage {
  return { pdf: blankPdf(box), box: [box[0]!, box[1]!, box[2]!, box[3]!], diagnostics: diagnostics.filter(shownMessage), reads, failed: true, ...(check ? { check } : {}) };
}

/**
 * Page `page` (1-based) of a DVI as a PDF page to send: from `cache` if made before from the same
 * DVI (or under `key`, the session's `DviFeed.key`) and the files it read are as they were, else
 * converted and kept under both. Null when `signal` aborted the conversion. A conversion that
 * gave no PDF is a blank page of size `box` (default letter). `started` is called when a worker
 * begins it.
 */
export async function madePage(o: {
  converter: PageConverter;
  cache: MadeCache;
  dvi: Uint8Array;
  key?: string;
  page: number;
  files: DvipsFiles;
  jobName?: string;
  signal?: AbortSignal;
  started?: () => void;
  box?: readonly number[];
  /** Where to record what the conversion reads (filled in as it runs). */
  seen?: Map<string, string>;
}): Promise<MadePage | null> {
  const exact = keyOf(o.dvi);
  const hit = (o.key ? o.cache.get(o.key, o.files) : null) ?? o.cache.get(exact, o.files);
  if (hit) return hit;
  const { view, seen } = recording(o.files, o.seen);
  let r: DvipsOutcome;
  try {
    r = await o.converter.page({ dvi: o.dvi, page: o.page, files: view, ...(o.jobName ? { jobName: o.jobName } : {}), ...(o.signal ? { signal: o.signal } : {}), ...(o.started ? { started: o.started } : {}) });
  } catch (e) {
    r = { status: 'error', pdf: null, diagnostics: [{ severity: 'error', source: 'converter', message: `the conversion failed: ${errorText(e, { stack: false })}` }], log: '', reads: [], denied: [] };
  }
  if (o.signal?.aborted) return null;
  if (r.probes) narrowListings(seen, r.probes);
  const box = o.box ?? LETTER;
  if (r.status === 'cancelled') return failedPage([{ severity: 'error', source: 'converter', message: 'the conversion was cancelled' }], box);
  if (!r.pdf || r.pdf.length === 0) return failedPage(r.diagnostics.length > 0 ? r.diagnostics : [{ severity: 'error', source: 'converter', message: 'the conversion gave no PDF' }], box, r.reads, seen);
  const outside = [...new Set([...seen.keys()].map((k) => k.slice(2)).filter((p) => p.startsWith('/') && !p.startsWith('/p/') && p !== '/p'))];
  const made: MadePage = { pdf: r.pdf, box: mediaBox(r.pdf) ?? [box[0]!, box[1]!, box[2]!, box[3]!], diagnostics: r.diagnostics.filter(shownMessage), reads: r.reads, ...(outside.length > 0 ? { outside } : {}), failed: false, check: seen };
  o.cache.put(o.key ? [exact, o.key] : exact, made, seen);
  return made;
}
