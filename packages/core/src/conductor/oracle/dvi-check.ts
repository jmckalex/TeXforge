/**
 * The master oracle on the `latex` route (docs/12 §2, docs/08 §9): the client's pages are one-page
 * PDFs made from the DVI the engine handed over. A clean run's pages are its DVI pages made into
 * PDF the same way (the converter gives the same bytes for the same DVI and files), so each page
 * the client holds is compared byte for byte with the clean run's page as converted, and its Sync
 * with the clean run's records for that page. Made pages are shared with the session's (MadeCache,
 * by the DVI's digest): a page the session made from the same DVI is not converted again.
 *
 * Alongside compare.ts, which checks the host's DVI page records (compareHosts) and the ordering
 * rules for every kind of page; this file has the checks that need a conversion.
 */
import type { EngineHost } from '../../host/engine-host.ts';
import type { ClientView } from './compare.ts';
import { describeBytes } from './compare.ts';
import type { Difference } from './compare.ts';
import { DviFeed, madePage } from '../dvi-delivery.ts';
import type { MadeCache, MadePage, PageConverter } from '../dvi-delivery.ts';
import { fileIdOf } from '../conductor.ts';

/** The clean run's pages as PDF, through the session's converter and made pages. */
export class DviReference {
  readonly #feed = new DviFeed();
  readonly converter: PageConverter;
  readonly cache: MadeCache;
  /** Pages converted for the reference (not found among the made pages). */
  converted = 0;

  constructor(converter: PageConverter, cache: MadeCache) {
    this.converter = converter;
    this.cache = cache;
  }

  async page(r: EngineHost, index: number): Promise<MadePage> {
    const dvi = this.#feed.pageDvi(r.pages, index);
    const before = this.cache.size;
    // (Null only for an aborted request: none is aborted here.)
    const m = (await madePage({ converter: this.converter, cache: this.cache, dvi, page: index + 1, files: r.vfs.view(), jobName: r.jobname }))!;
    if (this.cache.size !== before) this.converted++;
    return m;
  }
}

/** The client's current pages against the clean run's, made into PDF: label, box and bytes. */
export async function compareDviPages(client: ClientView, r: EngineHost, ref: DviReference, label = 'page'): Promise<Difference | null> {
  for (const g of client.current()) {
    const i = g.index;
    const rec = r.pages[i];
    if (!rec) return { what: `${label} ${i}`, detail: 'current at the client; the reference has not shipped it' };
    if (g.label !== rec.label) return { what: `${label} ${i} label`, detail: `${g.label} / ${rec.label}` };
    const want = await ref.page(r, i);
    if (g.box.some((v, k) => v !== want.box[k])) return { what: `${label} ${i} box`, detail: `${g.box.join(' ')} / ${want.box.join(' ')}` };
    const d = describeBytes(`${label} ${i} PDF`, g.bytes, want.pdf);
    if (d) return d;
  }
  return null;
}

/** Each current page's Sync, of the page's epoch, against the clean run's records for it. */
export function compareDviSync(view: ClientView, upTo: number, r: EngineHost, label = 'page'): Difference | null {
  for (let i = 0; i < upTo; i++) {
    const g = view.syncs.get(i);
    const page = view.pages.get(i);
    const y = r.sync.pageSync(i);
    if (!y) return { what: `${label} ${i} sync`, detail: 'the reference has no SyncTeX records for the page' };
    if (!g || !page || g.epoch !== page.epoch) return { what: `${label} ${i} sync`, detail: `no Sync of the page's epoch ${page?.epoch} (have ${g ? `epoch ${g.epoch}` : 'none'})` };
    const files = y.files.map(fileIdOf);
    if (g.files.join('\n') !== files.join('\n')) return { what: `${label} ${i} sync files`, detail: `${g.files.join(', ')} / ${files.join(', ')}` };
    if (g.records.length !== y.records.length || g.records.some((v, k) => !(v === y.records[k] || (Number.isNaN(v) && Number.isNaN(y.records[k]!))))) {
      const at = g.records.findIndex((v, k) => v !== y.records[k]);
      return { what: `${label} ${i} sync`, detail: `records differ at number ${at}: ${g.records[at]} / ${y.records[at]}; lengths ${g.records.length} / ${y.records.length}` };
    }
  }
  return null;
}
