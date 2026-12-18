/**
 * The comparer of the master oracle: byte equality, and on a difference a report of the first
 * one, with the page, the PDF object around it and the journal entry before it (docs/12 §2).
 */
import type { Diagnostic, Page, PdfObject, SessionMessage } from '@texforge/protocol';
import type { DiagRecord, EngineHost, PageRecord } from '../../host/engine-host.ts';
import type { Generation } from '../../generation/generation.ts';
import type { StoreSnapshot } from '../../objects/store.ts';
import { destinationPosition, fileIdOf } from '../conductor.ts';
import { forwardSearch } from '../../sync/search.ts';
import { columnOf } from '../../sync/column.ts';
import type { SyncData } from '../../sync/search.ts';
import { RECORD } from '../../sync/synctex.ts';
import { lineAt } from '../../session/lines.ts';

type Bundle = Extract<Page['output'], { kind: 'pdf-objects' }>;

export interface Difference {
  /** What differs: 'page 3', 'overlay /p/doc.aux', 'diagnostics', 'status', ... */
  what: string;
  detail: string;
}

const latin1 = new TextDecoder('latin1');

export function firstByteDifference(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}

function window(bytes: Uint8Array, at: number): string {
  return JSON.stringify(latin1.decode(bytes.subarray(Math.max(0, at - 60), Math.min(bytes.length, at + 60))));
}

/** The `N G obj` that contains byte `at` of a piece of PDF, if any. */
export function objectAt(bytes: Uint8Array, at: number): string | null {
  const s = latin1.decode(bytes.subarray(0, Math.min(bytes.length, at + 1)));
  const re = /(\d+) (\d+) obj\b/g;
  let last: string | null = null;
  for (let m = re.exec(s); m; m = re.exec(s)) last = `${m[1]} ${m[2]} obj`;
  return last;
}

export function describeBytes(label: string, a: Uint8Array, b: Uint8Array): Difference | null {
  const at = firstByteDifference(a, b);
  if (at < 0) return null;
  const obj = objectAt(a, at);
  return {
    what: label,
    detail: `lengths ${a.length} (session) / ${b.length} (reference); first difference at byte ${at}${obj ? `, in ${obj}` : ''}\n  session:   ${window(a, at)}\n  reference: ${window(b, at)}`,
  };
}

export function comparePages(a: readonly PageRecord[], b: readonly PageRecord[], label = 'page'): Difference | null {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = describeBytes(`${label} ${i}`, a[i]!.bytes, b[i]!.bytes);
    if (d) return d;
    if (a[i]!.box.join() !== b[i]!.box.join()) return { what: `${label} ${i}`, detail: `box ${a[i]!.box} / ${b[i]!.box}` };
    if (a[i]!.label !== b[i]!.label) return { what: `${label} ${i}`, detail: `label ${a[i]!.label} / ${b[i]!.label}` };
  }
  if (a.length !== b.length) return { what: `${label} count`, detail: `${a.length} (session) / ${b.length} (reference)` };
  return null;
}

function diagKey(d: DiagRecord): string {
  return JSON.stringify([d.kind, d.message, d.help, d.path, d.line, d.lineTo ?? null, d.clock, d.page, d.order, d.missing ?? null]);
}

export function compareDiagnostics(a: readonly DiagRecord[], b: readonly DiagRecord[]): Difference | null {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ? diagKey(a[i]!) : '(none)';
    const y = b[i] ? diagKey(b[i]!) : '(none)';
    if (x !== y) return { what: `diagnostic ${i}`, detail: `session:   ${x}\n  reference: ${y}` };
  }
  return null;
}

export function compareClientDiagnostics(a: readonly Diagnostic[], b: readonly Diagnostic[]): Difference | null {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ? JSON.stringify(a[i]) : '(none)';
    const y = b[i] ? JSON.stringify(b[i]) : '(none)';
    if (x !== y) return { what: `delivered diagnostic ${i}`, detail: `session:   ${x}\n  reference: ${y}` };
  }
  return null;
}

/**
 * A `.log` without TeX's two peak figures: "N words of memory out of" (the high-water mark of its
 * memory) and the five maxima before "stack positions out of" (input, nest, parameter, buffer and
 * save stacks). A session that has taken `.aux` lines without reading the file again (docs/05 §6
 * "Injectable lines": injected them, or judged that nothing used them) cannot give them as a
 * clean run does: the run that read the lines at `\begin{document}` held a label's definition from
 * then on and read its line through the buffer; the session defined it later, from a token list,
 * or kept a run that never read the line. Everything else of the file is compared.
 */
export function withoutPeaks(log: Uint8Array): Uint8Array {
  const t = latin1
    .decode(log)
    .replace(/\d+( words of memory out of )/g, '#$1')
    .replace(/\d+i,\d+n,\d+p,\d+b,\d+s( stack positions out of )/g, '#i,#n,#p,#b,#s$1');
  return Uint8Array.from(t, (c) => c.charCodeAt(0));
}

/** The files written. `peaks: false` leaves the peak figures of a `.log` out (withoutPeaks). */
export function compareOverlay(a: Map<string, Uint8Array>, b: Map<string, Uint8Array>, o: { peaks?: boolean } = {}): Difference | null {
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  for (const p of paths) {
    const x = a.get(p);
    const y = b.get(p);
    if (!x || !y) return { what: `overlay ${p}`, detail: x ? 'written by the session only' : 'written by the reference only' };
    const loose = o.peaks === false && p.endsWith('.log');
    const d = describeBytes(`overlay ${p}`, loose ? withoutPeaks(x) : x, loose ? withoutPeaks(y) : y);
    if (d) return d;
  }
  return null;
}

/** The object stores: every record (number, kind, offset, page, bytes), page, shared object and destination. */
export function compareStores(a: StoreSnapshot, b: StoreSnapshot): Difference | null {
  for (let i = 0; i < Math.max(a.records.length, b.records.length); i++) {
    const x = a.records[i];
    const y = b.records[i];
    if (!x || !y) return { what: `store record ${i}`, detail: `${x ? `object ${x.num}` : '(none)'} (session) / ${y ? `object ${y.num}` : '(none)'} (reference)` };
    if (x.num !== y.num || x.kind !== y.kind || x.offset !== y.offset || x.page !== y.page) {
      return { what: `store record ${i}`, detail: `${JSON.stringify({ ...x, bytes: undefined })} (session) / ${JSON.stringify({ ...y, bytes: undefined })} (reference)` };
    }
    const d = describeBytes(`store object ${x.num} (record ${i})`, x.bytes, y.bytes);
    if (d) return d;
  }
  const key = (p: StoreSnapshot['pages'][number]) => JSON.stringify(p);
  for (let i = 0; i < Math.max(a.pages.length, b.pages.length); i++) {
    const x = a.pages[i] ? key(a.pages[i]!) : '(none)';
    const y = b.pages[i] ? key(b.pages[i]!) : '(none)';
    if (x !== y) return { what: `store page ${i}`, detail: `session:   ${x}\n  reference: ${y}` };
  }
  if (a.shared.join() !== b.shared.join()) return { what: 'store shared objects', detail: `${a.shared.join(' ')} (session) / ${b.shared.join(' ')} (reference)` };
  const da = JSON.stringify(a.destinations);
  const db = JSON.stringify(b.destinations);
  if (da !== db) return { what: 'store destinations', detail: `session:   ${da.slice(0, 300)}\n  reference: ${db.slice(0, 300)}` };
  return null;
}

function sameFloats(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (!Object.is(a[i], b[i])) return i;
  return a.length === b.length ? -1 : n;
}

/** SyncTeX by page: the records and file lists of every page. */
export function compareSync(s: EngineHost, r: EngineHost): Difference | null {
  const n = Math.max(s.sync.pageCount, r.sync.pageCount);
  for (let i = 0; i < n; i++) {
    const x = s.sync.pageSync(i);
    const y = r.sync.pageSync(i);
    if (!x || !y) return { what: `sync page ${i}`, detail: `${x ? 'present' : 'absent'} (session) / ${y ? 'present' : 'absent'} (reference)` };
    if (x.files.join('\n') !== y.files.join('\n')) return { what: `sync page ${i} files`, detail: `${x.files.join(', ')} / ${y.files.join(', ')}` };
    const at = sameFloats(x.records, y.records);
    if (at >= 0) return { what: `sync page ${i}`, detail: `records differ at number ${at} (record ${Math.floor(at / 8)}): ${x.records[at]} (session) / ${y.records[at]} (reference); lengths ${x.records.length} / ${y.records.length}` };
  }
  return null;
}

/** Engine-level state: the host at the same clock as the reference. */
export function compareHosts(s: EngineHost, r: EngineHost): Difference | null {
  if (s.clockNow !== r.clockNow) return { what: 'clock', detail: `${s.clockNow} (session) / ${r.clockNow} (reference)` };
  if (s.status !== r.status) return { what: 'status', detail: `${s.status} ${JSON.stringify(s.death)} (session) / ${r.status} ${JSON.stringify(r.death)} (reference)` };
  if (s.status === 'finished' && s.history !== r.history) return { what: 'history', detail: `${s.history} / ${r.history}` };
  if (s.engine && r.engine && s.engine.ctl.pages !== r.engine.ctl.pages) return { what: 'ctl.pages', detail: `${s.engine.ctl.pages} / ${r.engine.ctl.pages}` };
  const d = comparePages(s.pages, r.pages) ?? compareDiagnostics(s.diagnostics, r.diagnostics) ?? compareOverlay(s.overlaySnapshot(), r.overlaySnapshot(), { peaks: s.aux.counts.injections + s.aux.counts.judged === 0 });
  if (d || !s.preview) return d;
  // Between page hooks the engine may not have flushed the objects it has begun: the records are
  // compared without their bytes (the PDF stream is compared whole above), with them once finished.
  const whole = s.status === 'finished';
  return compareStores(s.objects.snapshot(whole), r.objects.snapshot(whole)) ?? compareSync(s, r);
}

/** A page as the client can draw it: its bundle with every needed object resolved. */
export interface ClientBundle {
  index: number;
  epoch: number;
  box: [number, number, number, number];
  label: string;
  provisional: boolean;
  output: Bundle;
  /** For each number in `needs`: the bytes the client would use (newest version at or before the page's epoch), or null. */
  resolved: Map<number, Uint8Array | null>;
}

/**
 * The client's bundles against the reference's store, page by page: box, label, provisional, the
 * Page object and its own objects byte for byte, the shared objects it needs (by number, and the
 * bytes the client resolves them to against the reference's). A provisional page may name, beyond
 * the reference's needs, stand-ins for objects the reference has not written yet (and only those);
 * their bytes are not compared (the page is marked stale until they arrive).
 */
export function compareBundles(got: readonly ClientBundle[], r: EngineHost, label = 'page'): Difference | null {
  const store = r.objects;
  for (const g of got) {
    const i = g.index;
    const what = `${label} ${i} bundle`;
    const sp = store.storedPage(i);
    if (!sp) return { what, detail: `the client has page ${i}; the reference has ${store.pageCount} pages` };
    const ro = store.pageOutput(i);
    if (g.box.join() !== sp.info.box.join()) return { what, detail: `box ${g.box} / ${sp.info.box}` };
    const rec = r.pages[i];
    if (rec && g.label !== rec.label) return { what, detail: `label ${g.label} / ${rec.label}` };
    const refProvisional = sp.missing.length > 0;
    if (g.provisional !== refProvisional) return { what, detail: `provisional ${g.provisional} (session) / ${refProvisional} (reference, missing ${sp.missing.join(' ')})` };
    const o = g.output;
    if (o.page !== ro.page || o.parent !== ro.parent) return { what, detail: `Page ${o.page} parent ${o.parent} / ${ro.page} parent ${ro.parent}` };
    if (o.inherited !== ro.inherited) return { what, detail: `inherited ${JSON.stringify(o.inherited)} / ${JSON.stringify(ro.inherited)}` };
    const nums = (x: PdfObject[]) => x.map((y) => y.num).join(' ');
    if (nums(o.own) !== nums(ro.own)) return { what, detail: `own objects ${nums(o.own)} (session) / ${nums(ro.own)} (reference)` };
    for (let k = 0; k < o.own.length; k++) {
      const d = describeBytes(`${what}, own object ${o.own[k]!.num}`, o.own[k]!.bytes, ro.own[k]!.bytes);
      if (d) return d;
    }
    const refNeeds = ro.needs;
    let needs = o.needs;
    if (g.provisional) {
      const extra = needs.filter((n) => !refNeeds.includes(n));
      const bad = extra.filter((n) => !sp.missing.includes(n));
      if (bad.length > 0) return { what, detail: `needs ${bad.join(' ')}, neither needed by the reference nor a stand-in for a missing object (missing ${sp.missing.join(' ')})` };
      needs = needs.filter((n) => refNeeds.includes(n));
    }
    if (needs.join(' ') !== refNeeds.join(' ')) return { what, detail: `needs ${o.needs.join(' ')} (session) / ${refNeeds.join(' ')} (reference)` };
    for (const n of refNeeds) {
      const want = store.object(n);
      const have = g.resolved.get(n) ?? null;
      if (!want) return { what, detail: `the reference has no object ${n}` };
      if (!have) return { what, detail: `object ${n} is needed but the client has no version of it at or before epoch ${g.epoch}` };
      const d = describeBytes(`${what}, shared object ${n} (as the client resolves it at epoch ${g.epoch})`, have, want.bytes);
      if (d) return d;
    }
  }
  return null;
}

/** The client's Sync records against the reference's splitter, for the pages it holds current. */
export function compareClientSync(view: ClientView, upTo: number, r: EngineHost, label = 'page'): Difference | null {
  for (let i = 0; i < upTo; i++) {
    const g = view.syncs.get(i);
    const page = view.bundles.get(i);
    const y = r.sync.pageSync(i);
    if (!y) return { what: `${label} ${i} sync`, detail: 'the reference has no SyncTeX records for the page' };
    if (!g || !page || g.epoch !== page.epoch) return { what: `${label} ${i} sync`, detail: `no Sync of the page's epoch ${page?.epoch} (have ${g ? `epoch ${g.epoch}` : 'none'})` };
    const files = y.files.map(fileIdOf);
    if (g.files.join('\n') !== files.join('\n')) return { what: `${label} ${i} sync files`, detail: `${g.files.join(', ')} / ${files.join(', ')}` };
    const at = sameFloats(g.records, y.records);
    if (at >= 0) return { what: `${label} ${i} sync`, detail: `records differ at number ${at}: ${g.records[at]} / ${y.records[at]}; lengths ${g.records.length} / ${y.records.length}` };
  }
  return null;
}

/** The first journal entry where the two timelines differ, for a report. */
export function journalDivergence(s: EngineHost, r: EngineHost): string {
  const a = s.vfs.journal.entries;
  const b = r.vfs.journal.entries;
  const show = (e: (typeof a)[number] | undefined) => {
    if (!e) return '(end)';
    const { uid: _u, ...rest } = e as unknown as Record<string, unknown>;
    return JSON.stringify(rest, (_k, v) => (v instanceof Uint8Array ? `<${v.length} bytes>` : v));
  };
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = show(a[i]);
    const y = show(b[i]);
    if (x !== y) return `journal entries agree up to ${i}; entry ${i}:\n  session:   ${x}\n  reference: ${y}\n  before it: ${show(a[i - 1])}`;
  }
  return `journals agree (${a.length} entries)`;
}

/** At a fixpoint, the outputs of a clean pass leave the generation as it is. */
export function compareFixpoint(generation: Generation, outputs: Array<[string, Uint8Array | null]>): Difference | null {
  for (const [p, b] of outputs) {
    const g = generation.get(p);
    if (b === null) {
      if (g) return { what: `generated ${p}`, detail: 'deleted by the clean pass, present in the generation' };
      continue;
    }
    if (!g) return { what: `generated ${p}`, detail: 'written by the clean pass, absent from the generation' };
    const d = describeBytes(`generated ${p}`, g.bytes, b);
    if (d) return { what: d.what, detail: d.detail.replace('(session)', '(generation)').replace('(reference)', '(clean pass)').replace('session:  ', 'generation:').replace('reference:', 'clean pass:') };
  }
  return null;
}

/** The engine's diagnostics as the client has them: without the tools' (kind 'tool'), which a reference run has not. */
export function engineDiagnostics(items: readonly Diagnostic[]): Diagnostic[] {
  return items.filter((d) => d.kind !== 'tool');
}

/**
 * Every destination a clean run has placed on the pages the client has (the first `delivered`)
 * must be at the client, at the same page and position (a name the clean run has not placed yet
 * may hold an older position: docs/03).
 */
export function compareDestinations(client: ClientView, ref: EngineHost, delivered: number, stats?: { destinations: number }): Difference | null {
  for (const [name, d] of ref.objects.destinations()) {
    if (d.page >= delivered) continue;
    const want = destinationPosition(d, ref.objects.storedPage(d.page)?.info.box ?? null);
    if (!want) continue;
    if (stats) stats.destinations++;
    const got = client.destinations.get(name);
    if (!got || got.page !== want.page || got.x !== want.x || got.y !== want.y) {
      return { what: `destination ${name}`, detail: `client: ${got ? JSON.stringify({ page: got.page, x: got.x, y: got.y }) : '(none)'}\n  reference: ${JSON.stringify(want)}` };
    }
  }
  return null;
}

/**
 * Following the cursor: when the page that holds the cursor's line (in the clean run's records
 * for the pages the client has) was delivered after the client last moved the cursor, the last
 * unasked forward reply must point at it, as forward search over the clean run finds it, with
 * the cursor's column (sync/column.ts). Checked where the line itself is on those pages (not the
 * nearest line instead). `textOf`: the text the clean run typeset, where the cursor's line and
 * column are read.
 */
export function compareFollow(client: ClientView, ref: EngineHost, textOf: (file: string) => Uint8Array | null, delivered: number, stats?: { follows: number }): Difference | null {
  const c = client.cursor;
  if (!c || !client.follow) return null;
  const t = textOf(c.file);
  if (!t) return null;
  const line = lineAt(t, c.offset);
  const pages: SyncData[] = [];
  for (let i = 0; i < delivered; i++) {
    const s = ref.sync.pageSync(i);
    if (s) pages.push({ index: i, records: s.records, files: s.files.map(fileIdOf) });
  }
  const exact = pages.some((p) => {
    const ref = p.files.indexOf(c.file);
    if (ref < 0) return false;
    for (let i = 0; i < p.records.length; i += RECORD) if (p.records[i + 5] === ref && p.records[i + 6] === line) return true;
    return false;
  });
  if (!exact) return null;
  const hits = forwardSearch(pages, c.file, line, columnOf(t, c.offset));
  if (hits.length === 0) return null;
  const want = hits[0]!;
  if ((client.pageAt.get(want.page) ?? -1) <= client.cursorAt) return null;
  if (stats) stats.follows++;
  const last = client.follows.at(-1);
  const got = last?.hits[0];
  if (!got || got.page !== want.page || got.rect.some((v, k) => v !== want.rect[k])) {
    return { what: 'follow', detail: `cursor ${c.file}:${line}: page ${want.page} was delivered; last unasked forward reply ${got ? JSON.stringify(got) : '(none)'}, clean run ${JSON.stringify({ page: want.page, rect: want.rect })}` };
  }
  return null;
}

/**
 * What a client knows, built from the messages it received (docs/03 §5), with the ordering rules
 * of docs/03 §4 checked as they arrive.
 */
export class ClientView {
  epoch = 0;
  readonly pages = new Map<number, { epoch: number; bytes: Uint8Array; box: [number, number, number, number]; label: string; stale: boolean }>();
  /** Pages of kind pdf-objects, as received. */
  readonly bundles = new Map<number, { epoch: number; output: Bundle; box: [number, number, number, number]; label: string; stale: boolean; provisional: boolean; versions: Record<string, number> }>();
  /** Shared objects received, by number: every version, in the order received (epochs never decrease). */
  readonly resources = new Map<number, Array<{ epoch: number; bytes: Uint8Array }>>();
  readonly syncs = new Map<number, { epoch: number; records: Float32Array; files: string[] }>();
  /** Pages sent again in an epoch that already had them (late objects: docs/03 §5). */
  resent = 0;
  diagnostics: Diagnostic[] = [];
  phase = 'booting';
  phaseEpoch = 0;
  readonly violations: string[] = [];
  readonly #invalidated = new Set<number>();
  #lastPageEpoch = -1;
  readonly #lastIndex = new Map<number, number>();
  /** The highest epoch seen when the client last sent a change. */
  epochAtChange = -1;
  maxEpoch = 0;
  messages = 0;
  /** Named destinations: the latest position the client was sent for each name (docs/03). */
  readonly destinations = new Map<string, { page: number; x: number; y: number; epoch: number }>();
  /** Unasked forward replies (`id: 0`), with the message count at which each arrived. */
  readonly follows: Array<{ at: number; hits: Array<{ page: number; rect: [number, number, number, number] }> }> = [];
  /** The message count at which each page was last received. */
  readonly pageAt = new Map<number, number>();
  /** The cursor and `follow` the client last sent, and the message count then. */
  cursor: { file: string; offset: number } | null = null;
  follow = false;
  cursorAt = -1;
  /** Whether the views sent are known (sentView was called): the follow-off rule is checked then. */
  #viewKnown = false;
  #lastDestEpoch = -1;

  sentChange(): void {
    this.epochAtChange = this.maxEpoch;
  }

  sentView(cursor: { file: string; offset: number } | null, follow: boolean): void {
    this.cursor = cursor;
    this.follow = follow;
    this.cursorAt = this.messages;
    this.#viewKnown = true;
  }

  receive(m: SessionMessage): void {
    this.messages++;
    if ('epoch' in m && typeof m.epoch === 'number') this.maxEpoch = Math.max(this.maxEpoch, m.epoch);
    switch (m.type) {
      case 'invalidated':
        if (m.epoch <= this.epoch && this.epoch > 0) this.violations.push(`invalidated epoch ${m.epoch} after ${this.epoch}`);
        this.epoch = m.epoch;
        this.#invalidated.add(m.epoch);
        for (const [i, p] of this.pages) if (i >= m.from) p.stale = true;
        for (const [i, p] of this.bundles) if (i >= m.from) p.stale = true;
        break;
      case 'resources':
        if (m.epoch > this.epoch) this.violations.push(`resources of epoch ${m.epoch} in epoch ${this.epoch}`);
        for (const o of m.objects) {
          let v = this.resources.get(o.num);
          if (!v) this.resources.set(o.num, (v = []));
          if (v.length > 0 && v[v.length - 1]!.epoch > m.epoch) this.violations.push(`object ${o.num} of epoch ${m.epoch} after one of epoch ${v[v.length - 1]!.epoch}`);
          v.push({ epoch: m.epoch, bytes: o.bytes });
        }
        break;
      case 'sync':
        this.syncs.set(m.index, { epoch: m.epoch, records: m.records, files: m.files });
        break;
      case 'page': {
        if (!this.#invalidated.has(m.epoch)) this.violations.push(`page ${m.index} of epoch ${m.epoch} before its invalidated`);
        if (m.epoch < this.#lastPageEpoch) this.violations.push(`page of epoch ${m.epoch} after one of ${this.#lastPageEpoch}`);
        const last = this.#lastIndex.get(m.epoch) ?? -1;
        if (m.index <= last) {
          // Allowed only for a page whose late objects arrived (docs/03 §1, §5): the copy held was
          // provisional, or of an earlier epoch.
          const held = this.bundles.get(m.index);
          if (held && (held.provisional || held.epoch < m.epoch)) this.resent++;
          else this.violations.push(`page ${m.index} of epoch ${m.epoch} after page ${last} of the same epoch`);
        } else this.#lastIndex.set(m.epoch, m.index);
        this.#lastPageEpoch = m.epoch;
        this.pageAt.set(m.index, this.messages);
        if (m.output.kind === 'pdf-file') this.pages.set(m.index, { epoch: m.epoch, bytes: m.output.bytes, box: m.box, label: m.label, stale: m.epoch !== this.epoch });
        else if (m.output.kind === 'pdf-objects') {
          for (const n of m.output.needs) if (!this.#resolve(n, m.epoch)) this.violations.push(`page ${m.index} of epoch ${m.epoch} needs object ${n}, not received at or before that epoch`);
          this.bundles.set(m.index, { epoch: m.epoch, output: m.output, box: m.box, label: m.label, stale: m.epoch !== this.epoch, provisional: m.provisional === true, versions: m.versions });
        } else this.violations.push(`page output ${m.output.kind}`);
        break;
      }
      case 'diagnostics':
        if (m.from !== 0) this.violations.push(`diagnostics from ${m.from}`);
        this.diagnostics = m.items;
        break;
      case 'destinations':
        if (!this.#invalidated.has(m.epoch)) this.violations.push(`destinations of epoch ${m.epoch} before its invalidated`);
        if (m.epoch < this.#lastDestEpoch) this.violations.push(`destinations of epoch ${m.epoch} after those of ${this.#lastDestEpoch}`);
        this.#lastDestEpoch = m.epoch;
        for (const [name, d] of Object.entries(m.names)) this.destinations.set(name, { ...d, epoch: m.epoch });
        break;
      case 'forward': {
        if (m.id !== 0) break;
        if (this.#viewKnown && !this.follow) this.violations.push('an unasked forward reply with follow off');
        if (m.hits.length === 0) this.violations.push('an unasked forward reply with no hits');
        const last = this.follows.at(-1);
        const key = (h: (typeof m.hits)[number] | undefined) => JSON.stringify(h ? [h.page, h.rect] : null);
        if (last && key(last.hits[0]) === key(m.hits[0])) this.violations.push(`an unasked forward reply for page ${m.hits[0]?.page} sent twice for the same position`);
        this.follows.push({ at: this.messages, hits: m.hits });
        break;
      }
      case 'status':
        this.phase = m.phase;
        this.phaseEpoch = m.epoch;
        if (m.phase === 'settled' && m.epoch <= this.epochAtChange) {
          // Allowed (docs/03 §4: the client must not believe it), but only before the change is seen.
        }
        break;
    }
  }

  /** The newest version of shared object `num` at or before `epoch`. */
  #resolve(num: number, epoch: number): Uint8Array | null {
    const v = this.resources.get(num);
    if (!v) return null;
    for (let i = v.length - 1; i >= 0; i--) if (v[i]!.epoch <= epoch) return v[i]!.bytes;
    return null;
  }

  /** The current bundles (pdf-objects), 0..n-1 with no gap, each with its needs resolved. */
  currentBundles(): ClientBundle[] {
    const out: ClientBundle[] = [];
    for (let i = 0; ; i++) {
      const p = this.bundles.get(i);
      if (!p || p.stale) break;
      const resolved = new Map<number, Uint8Array | null>();
      for (const n of p.output.needs) resolved.set(n, this.#resolve(n, p.epoch));
      out.push({ index: i, epoch: p.epoch, box: p.box, label: p.label, provisional: p.provisional, output: p.output, resolved });
    }
    return out;
  }

  /** The current pages, which must be 0..n-1 with no gap. */
  current(): PageRecord[] {
    if (this.bundles.size > 0) {
      return this.currentBundles().map((b) => ({ index: b.index, bytes: new Uint8Array(0), box: b.box, label: b.label, clock: 0, journalIndex: 0 }));
    }
    const out: PageRecord[] = [];
    for (let i = 0; ; i++) {
      const p = this.pages.get(i);
      if (!p || p.stale) break;
      out.push({ index: i, bytes: p.bytes, box: p.box, label: p.label, clock: 0, journalIndex: 0 });
    }
    return out;
  }

  /** A current page after a gap (a client would show it as current): a violation. */
  gaps(): number[] {
    const n = this.current().length;
    return [...this.pages, ...this.bundles].filter(([i, p]) => i > n && !p.stale).map(([i]) => i);
  }
}
