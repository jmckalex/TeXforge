// Persisting typeset state across launches, measured (handover/session-restore.md): a settled
// session's checkpoints on a made-up document, stored as the checkpoint store compresses them
// (docs/06 §6: a keyframe as `serialize` writes it, every other checkpoint as the XOR of its pages
// with its parent's, zstd level 1), written to one file; then read back and rebuilt in a fresh store,
// each image checked against the original. Nothing here is used by the app.
//
//   TEXFORGE_DATA_DIR=<scratch> node packages/core/bench/persisted-checkpoints.ts <out dir> [pages=30] [tikz]
//
// `tikz` puts a pgf picture in every section, so that pages are heavy and checkpoints many.
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { unzstd, words, xorPageInto } from '../src/checkpoint/cold.ts';
import { PagedCheckpointStore } from '../src/checkpoint/store.ts';
import { developmentResources } from '../src/host/resources.ts';
import { Session } from '../src/session/session.ts';

const [out, pagesArg, variant] = process.argv.slice(2);
if (!out) throw new Error('usage: persisted-checkpoints.ts <out dir> [pages] [tikz]');
const PAGES = Number(pagesArg ?? 30);
const TIKZ = variant === 'tikz';
const data = process.env.TEXFORGE_DATA_DIR ?? '';
if (!data) throw new Error('set TEXFORGE_DATA_DIR to a scratch folder');

// ---------------------------------------------------------------- a made-up document
const dir = path.join(out, 'doc');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const words1 = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega'.split(' ');
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const sentence = () => {
  const n = 8 + Math.floor(rnd() * 12);
  const w = Array.from({ length: n }, () => words1[Math.floor(rnd() * words1.length)]);
  w[0] = w[0]![0]!.toUpperCase() + w[0]!.slice(1);
  return w.join(' ') + '.';
};
const para = () => Array.from({ length: 6 + Math.floor(rnd() * 5) }, sentence).join(' ');
let body = '';
for (let s = 1; body.split('\\newpage').length <= PAGES; s++) {
  body += `\\section{Section ${s}}\\label{sec:${s}}\nAs in Section~\\ref{sec:${Math.max(1, s - 1)}}, on page~\\pageref{sec:${Math.max(1, s - 1)}}.\n\n`;
  body += `${para()}\n\n\\begin{equation}\\label{eq:${s}} \\int_0^{${s}} x^{${s}}\\,dx = \\frac{${s}^{${s + 1}}}{${s + 1}} \\end{equation}\n\n${para()}\n\n`;
  if (TIKZ) body += `\\begin{center}\\begin{tikzpicture}[scale=0.8]\\foreach \\i in {1,...,${40 + s}} { \\draw[fill=blue!\\i] ({cos(\\i*17)*3},{sin(\\i*23)*2}) circle (0.1); \\node at ({cos(\\i*11)*3},{sin(\\i*13)*2}) {\\tiny \\i}; }\\end{tikzpicture}\\end{center}\n\n`;
  body += `\\begin{table}[h]\\centering\\begin{tabular}{lrr}\\hline a & ${s} & ${s * s} \\\\ b & ${s + 1} & ${s * 3} \\\\\\hline\\end{tabular}\\caption{Table ${s}}\\end{table}\n\n${para()}\n\\newpage\n`;
}
writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n\\usepackage{amsmath}${TIKZ ? '\\usepackage{tikz}' : ''}\n\\begin{document}\n\\tableofcontents\n\\newpage\n${body}\\end{document}\n`);

// ---------------------------------------------------------------- a settled session
const store = new PagedCheckpointStore({ zeroExcess: true, compressor: 'inline', maxColdRun: Infinity, capBytes: 16 * 1024 ** 3 });
let wake: ((m: SessionMessage) => void) | null = null;
const session = new Session(
  { emit: (m: SessionMessage) => { if (m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed')) wake?.(m); }, cacheDir: path.join(out, 'cache') },
  { resources: developmentResources(), store },
);
const t0 = performance.now();
const settled = new Promise<SessionMessage>((r) => (wake = r));
session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: 'today', nativePrograms: false, outside: 'any' } });
const s = (await settled) as Extract<SessionMessage, { type: 'status' }>;
const typesetMs = performance.now() - t0;
const kinds = new Map<number, string>();
for (const c of session.conductor!.checkpoints) kinds.set(c.id, c.kind);
// stop the session's engine but keep the store's checkpoints (dispose would release them)
const ids: number[] = store.ids();
for (const id of ids) store.retain(id);
session.dispose();
await store.compressed();

const mib = (b: number) => (b / 1048576).toFixed(1);
const st0 = store.stats();
const info = new Map<number, { parent: number | null; bytes: number; depth: number }>();
for (const id of ids) {
  const n = (store as unknown as { nodes: Map<number, { parent: { id: number } | null; bytes: number; depth: number }> }).nodes.get(id)!;
  info.set(id, { parent: n.parent?.id ?? null, bytes: n.bytes, depth: n.depth });
}
const kindCount: Record<string, number> = {};
for (const id of ids) kindCount[kinds.get(id) ?? 'other'] = (kindCount[kinds.get(id) ?? 'other'] ?? 0) + 1;
const maxBytes = Math.max(...ids.map((id) => info.get(id)!.bytes));

// the images, for the check
const mem = new Uint8Array(maxBytes);
const hash = new Map<number, string>();
for (const id of ids) {
  const b = info.get(id)!.bytes;
  mem.fill(0);
  store.restore(id, mem.subarray(0, b), null);
  hash.set(id, createHash('sha256').update(mem.subarray(0, b)).digest('hex'));
}

// ---------------------------------------------------------------- write
// order: parents before children; keyframes (no parent) serialized whole, the rest made cold
const order = [...ids].sort((a, b) => info.get(a)!.depth - info.get(b)!.depth || a - b);
const file = path.join(out, 'checkpoints.bin');
const tw0 = performance.now();
let frozen = 0;
for (const id of [...order].reverse()) if (info.get(id)!.parent !== null && store.freeze(id)) frozen++;
const tw1 = performance.now();
const parts: Uint8Array[] = [];
const index: Array<{ id: number; parent: number | null; bytes: number; kind: 'key' | 'delta'; pages: number; len: number }> = [];
for (const id of order) {
  const n = (store as unknown as { nodes: Map<number, { cold: { pages: Uint32Array; blob: Uint8Array } | null }> }).nodes.get(id)!;
  const i = info.get(id)!;
  if (n.cold) {
    const pg = new Uint8Array(n.cold.pages.buffer, n.cold.pages.byteOffset, n.cold.pages.byteLength);
    parts.push(pg, n.cold.blob);
    index.push({ id, parent: i.parent, bytes: i.bytes, kind: 'delta', pages: n.cold.pages.length, len: n.cold.blob.length });
  } else {
    const ser = store.serialize(id);
    parts.push(ser);
    index.push({ id, parent: i.parent, bytes: i.bytes, kind: 'key', pages: 0, len: ser.length });
  }
}
const header = new TextEncoder().encode(JSON.stringify(index));
const fd = openSync(file, 'w');
const hl = new Uint8Array(4);
new DataView(hl.buffer).setUint32(0, header.length);
writeSync(fd, hl);
writeSync(fd, header);
for (const p of parts) writeSync(fd, p);
fsyncSync(fd);
closeSync(fd);
const tw2 = performance.now();
const size = 4 + header.length + parts.reduce((n, p) => n + p.length, 0);
const st1 = store.stats();
store.close();

// ---------------------------------------------------------------- read back into a fresh store
const tr0 = performance.now();
const buf = readFileSync(file);
const tr1 = performance.now();
const hlen = buf.readUInt32BE(0);
const idx = JSON.parse(buf.subarray(4, 4 + hlen).toString('utf8')) as typeof index;
const fresh = new PagedCheckpointStore({ zeroExcess: true, compressor: 'off', maxColdRun: Infinity, capBytes: 16 * 1024 ** 3 });
const newId = new Map<number, number>();
const image = new Map<number, Uint8Array>();
let at = 4 + hlen;
let same = 0;
const PAGE = 4096;
const scratch = new Uint8Array(maxBytes);
for (const e of idx) {
  if (e.kind === 'key') {
    const id = fresh.deserialize(new Uint8Array(buf.buffer, buf.byteOffset + at, e.len));
    at += e.len;
    newId.set(e.id, id);
    const m = new Uint8Array(e.bytes);
    fresh.restore(id, m, null);
    image.set(e.id, m);
  } else {
    const pages = new Uint32Array(buf.buffer.slice(buf.byteOffset + at, buf.byteOffset + at + e.pages * 4));
    at += e.pages * 4;
    const xors = unzstd(new Uint8Array(buf.buffer, buf.byteOffset + at, e.len), e.pages * PAGE);
    at += e.len;
    const parent = image.get(e.parent!)!;
    const m = scratch.subarray(0, e.bytes);
    m.fill(0, parent.length);
    m.set(parent);
    const mw = words(m);
    const xw = words(xors);
    for (let k = 0; k < pages.length; k++) xorPageInto(mw, pages[k]! * 1024, xw, k * 1024);
    const id = fresh.take(m, newId.get(e.parent!)!);
    newId.set(e.id, id);
    image.set(e.id, Uint8Array.from(m));
  }
  // a checkpoint's image is needed only while its children are still to come
}
const tr2 = performance.now();
for (const e of idx) if (createHash('sha256').update(image.get(e.id)!).digest('hex') === hash.get(e.id)) same++;

console.log(JSON.stringify({
  pages: s.total, typesetMs: Math.round(typesetMs),
  checkpoints: ids.length, kinds: kindCount, imageMiB: mib(maxBytes),
  rawLiveMiB: mib(st0.bytesLive), frozen, keyframes: idx.filter((e) => e.kind === 'key').length,
  coldMiB: mib(st1.bytesCold), fileMiB: mib(size),
  writeMs: { compress: Math.round(tw1 - tw0), serializeAndWrite: Math.round(tw2 - tw1), total: Math.round(tw2 - tw0) },
  readMs: { read: Math.round(tr1 - tr0), rebuild: Math.round(tr2 - tr1), total: Math.round(tr2 - tr0) },
  identical: `${same}/${idx.length}`,
}, null, 1));
process.exit(0);
