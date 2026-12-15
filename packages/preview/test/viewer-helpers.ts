/**
 * Synthetic session messages for the viewer's tests: pages whose dictionaries carry a media box
 * and a one-line content stream, sync records, invalidations, statuses.
 */
import type { Invalidated, Page, Status, Sync } from '@texforge/protocol';

const enc = new TextEncoder();

export interface FakePageOptions {
  width?: number;
  height?: number;
  /** Changes the content stream, so the page draws something else. */
  content?: string;
  provisional?: boolean;
  needs?: number[];
  label?: string;
}

export function fakePage(index: number, epoch: number, o: FakePageOptions = {}): Page {
  const w = o.width ?? 595;
  const h = o.height ?? 842;
  const pageNum = 100 + index * 2;
  const contents = pageNum + 1;
  const stream = o.content ?? `page ${index}`;
  const own = [
    { num: pageNum, bytes: enc.encode(`${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${contents} 0 R >>\nendobj\n`) },
    { num: contents, bytes: enc.encode(`${contents} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`) },
  ];
  const page: Page = {
    type: 'page',
    index,
    epoch,
    label: o.label ?? String(index + 1),
    box: [0, 0, w, h],
    output: { kind: 'pdf-objects', page: pageNum, parent: 2, own, needs: o.needs ?? [], inherited: '' },
    versions: { 'main.tex': epoch },
  };
  if (o.provisional) page.provisional = true;
  return page;
}

export const invalidated = (epoch: number, from: number, total?: number): Invalidated => (total === undefined ? { type: 'invalidated', epoch, from } : { type: 'invalidated', epoch, from, total });

export const status = (phase: Status['phase'], epoch: number, current: number, total?: number): Status => (total === undefined ? { type: 'status', phase, epoch, current } : { type: 'status', phase, epoch, current, total });

/** One line record per entry: [line, top, height] on a page, file main.tex. */
export function fakeSync(index: number, epoch: number, lines: Array<[number, number, number]>): Sync {
  const records = new Float32Array(lines.length * 8);
  lines.forEach(([line, top, height], k) => {
    records.set([72, top + height * 0.8, 450, height * 0.8, height * 0.2, 0, line, -1], k * 8);
  });
  return { type: 'sync', index, epoch, records, files: ['main.tex'] };
}
