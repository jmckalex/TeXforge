// A rerun after a mid-document edit that moves page breaks and labels (handover/perf-mid-document.md):
//
//   node packages/core/bench/mid-document/rerun.ts --root DIR [--main main.tex] [--file F] [--at 0.5]
//     [--lines 12] [--edit prose|label|cite] [--key K] [--speculate 1|0] [--aux 1|0] [--cite 1|0] [--type N]
//     [--typedelay MS] [--engine E] [--out FILE.json]
//
// Inserts a block of prose at a paragraph start near `at` (--edit label: `See \ref{x}.\label{x}`
// there instead, a new label and a reference to it that usually move no page break: the case of
// the conductor's speculation, which --speculate 0 turns off; --edit cite: `See \cite{K}.`, a
// citation of entry K of the bibliography not cited before); --aux 0 turns off ConductorOptions.auxInject
// (docs/05 §6 "Injectable lines") and --cite 0 ConductorOptions.auxCite ("Citations"); with --type N, types N keys at 150 ms at
// the same place once the rerun pass has started (`settling: pass …`). Records every invalidation,
// page and status with its time: when the pass started, how long it took, how many pages it sent
// again (identical or not), how long the edited page was stale, and what a key typed during the
// pass cost: its first changed page, from the change message to the first Page whose bytes differ
// from the client's copy.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { SessionMessage } from '@texforge/protocol';
import type { KeystrokeTiming } from '../../src/conductor/timings.ts';
import { args, openProject, paragraphStart, sleep } from './open.ts';

const { opt } = args();
const root = opt('root', '');
const main = opt('main', 'main.tex');
const file = opt('file', main);
const at = Number(opt('at', '0.5'));
const nLines = Number(opt('lines', '12'));
const typeN = Number(opt('type', '0'));
const engine = opt('engine', 'pdflatex') as 'pdflatex' | 'lualatex';
const editKind = opt('edit', 'prose');
const speculate = opt('speculate', '1') !== '0';
const auxInject = opt('aux', '1') !== '0';
const auxCite = opt('cite', '1') !== '0';
const citeKey = opt('key', '');
const out = opt('out', '');

interface Rec { t: number; type: string; index?: number; hash?: string; from?: number; phase?: string; detail?: string; ms?: unknown }
const recs: Rec[] = [];
function record(m: SessionMessage): void {
  const t = performance.now();
  if (m.type === 'page') {
    const o = m.output;
    const h = createHash('sha1');
    if (o.kind === 'pdf-objects') {
      for (const x of o.own) h.update(x.bytes);
      h.update(`${o.page} ${o.parent} ${o.needs.join(',')} ${o.inherited} ${m.box.join(',')} ${m.label}`);
    } else if (o.kind === 'pdf-file') h.update(o.bytes);
    recs.push({ t, type: 'page', index: m.index, hash: h.digest('hex').slice(0, 16) });
  } else if (m.type === 'invalidated') recs.push({ t, type: 'invalidated', from: m.from });
  else if (m.type === 'status') recs.push({ t, type: 'status', phase: m.phase, ...(m.detail ? { detail: m.detail } : {}), ms: m.ms });
  else if (m.type === 'forward') recs.push({ t, type: 'forward', index: m.hits[0]?.page ?? -1 });
}

const opened = await openProject({ root, main, engine, emit: record, conductor: { speculate, auxInject, auxCite } });
const { session, settled } = opened;
const c = session.conductor!;
const host = session.host!;
const pages0 = host.pages.length;
const text = fs.readFileSync(path.join(root, file), 'utf8');
let offset = paragraphStart(text, at);
const editLine = text.slice(0, offset).split('\n').length;
session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
await sleep(400);
await session.idle();
const n0 = recs.length;
session.receive({ type: 'forward', file, offset, id: 1 });
const target = recs.slice(n0).find((r) => r.type === 'forward')?.index ?? -1;
const client = new Map<number, string>();
for (const r of recs) if (r.type === 'page') client.set(r.index!, r.hash!);
const before = c.timings.length;
const counts0 = JSON.parse(JSON.stringify(c.counts)) as typeof c.counts;

const words = 'the result follows from the lemma above by a direct argument that we omit here because it is routine and long'.split(' ');
let block = '';
for (let i = 0; i < nLines; i++) block += words.map((_, k) => words[(k + i) % words.length]).join(' ') + '\n';
block += '\n';
if (editKind === 'label') block = 'See \\ref{benchspec}.\\label{benchspec} ';
if (editKind === 'cite') block = `See \\cite{${citeKey}}. `;
const start = performance.now();
const ins = new TextEncoder().encode(block);
let version = 1;
session.receive({ type: 'files', changes: [{ file, version, edits: [{ from: offset, to: offset, insert: ins }] }] });
offset += ins.length - 1;
session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });

const keyTimes: number[] = [];
let passSeen = false;
if (typeN > 0) {
  while (!(opened.phase().phase === 'settling' && /pass/.test(opened.phase().detail)) && performance.now() - start < 120_000) await sleep(2);
  passSeen = opened.phase().phase === 'settling';
  await sleep(Number(opt('typedelay', '0')));
  for (let k = 0; k < typeN; k++) {
    const due = performance.now() + (k === 0 ? 0 : 150);
    while (performance.now() < due) await sleep(Math.max(0, Math.min(5, due - performance.now())));
    keyTimes.push(performance.now());
    session.receive({ type: 'files', changes: [{ file, version: ++version, edits: [{ from: offset, to: offset, insert: new TextEncoder().encode('x') }] }] });
    offset += 1;
    session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
  }
}
await sleep(150);
const ok = await settled(opened.phase().epoch - 1);
const end = performance.now();

const msgs = recs.filter((r) => r.t >= start);
const rel = (t: number) => Math.round((t - start) * 10) / 10;
// Segments between invalidations: what each epoch sent, and when the edited page came back.
const segs: Array<{ from: number; t: number; pages: number; same: number; changed: number[]; targetAt: number | null; targetSame: boolean | null }> = [];
const seen = new Map(client);
let cur: (typeof segs)[number] | null = null;
for (const m of msgs) {
  if (m.type === 'invalidated') {
    cur = { from: m.from!, t: rel(m.t), pages: 0, same: 0, changed: [], targetAt: null, targetSame: null };
    segs.push(cur);
  } else if (m.type === 'page' && cur) {
    cur.pages++;
    const same = seen.get(m.index!) === m.hash;
    if (same) cur.same++;
    else if (cur.changed.length < 12) cur.changed.push(m.index!);
    if (m.index === target && cur.targetAt === null) {
      cur.targetAt = rel(m.t);
      cur.targetSame = same;
    }
    seen.set(m.index!, m.hash!);
  }
}
// Each typed key's first changed page, on the harness's clock: from the change message to the first
// Page whose bytes differ from the client's copy (as keys.ts measures).
const firstChanged: Array<number | null> = keyTimes.map(() => null);
{
  const held = new Map(client);
  let k = -1;
  for (const m of msgs) {
    while (k + 1 < keyTimes.length && m.t >= keyTimes[k + 1]!) k++;
    if (m.type !== 'page') continue;
    if (k >= 0 && firstChanged[k] === null && held.get(m.index!) !== m.hash) firstChanged[k] = Math.round((m.t - keyTimes[k]!) * 10) / 10;
    held.set(m.index!, m.hash!);
  }
}
// The longest time the edited page was stale (an invalidation at or before it, until it came again).
let staleFrom: number | null = null;
let staleMax = 0;
for (const m of msgs) {
  if (m.type === 'invalidated' && m.from! <= target && staleFrom === null) staleFrom = m.t;
  if (m.type === 'page' && m.index === target && staleFrom !== null) {
    staleMax = Math.max(staleMax, m.t - staleFrom);
    staleFrom = null;
  }
}
const ts = (c.timings.slice(before) as Array<KeystrokeTiming & { changed?: number }>).map((t) => ({
  rollback: t.rollback,
  cpKind: t.cpKind,
  held: t.held,
  abandoned: t.abandoned,
  total: t.posted !== undefined ? Math.round((t.posted - t.received) * 10) / 10 : null,
  changed: t.changed !== undefined ? Math.round((t.changed - t.received) * 10) / 10 : null,
  replay: t.reached !== undefined && t.restored !== undefined ? Math.round((t.reached - t.restored) * 10) / 10 : null,
  at: rel(t.received),
}));
// When the edited page became right: the first of the last run of messages that sent it as it is now.
let targetRight: number | null = null;
{
  const tp = msgs.filter((m) => m.type === 'page' && m.index === target);
  let i = tp.length - 1;
  while (i > 0 && tp[i - 1]!.hash === tp.at(-1)!.hash) i--;
  if (tp.length > 0) targetRight = rel(tp[i]!.t);
}
const statuses = msgs.filter((m) => m.type === 'status').map((m) => ({ t: rel(m.t), phase: m.phase, detail: m.detail, ms: m.ms }));
const summary = {
  root: path.basename(root), file, at, edit: editKind, speculate, editLine, pages0, pages1: host.pages.length, target, ok, passSeen, settleMs: rel(end), targetRight, staleMax: Math.round(staleMax),
  statuses, invalidations: msgs.filter((m) => m.type === 'invalidated').map((m) => ({ t: rel(m.t), from: m.from })), segments: segs, keystrokes: ts, keyTimes: keyTimes.map(rel), firstChanged,
  counts: { before: counts0, after: c.counts },
  passes: statuses.filter((s) => s.phase === 'settled' && (s.ms as { pass?: number } | undefined)?.pass !== undefined).map((s) => (s.ms as { pass: number }).pass),
};
if (out) fs.writeFileSync(out, JSON.stringify(summary, null, 1));
console.log(JSON.stringify({ edit: editKind, speculate, auxInject, auxCite, aux: { early: c.counts.earlyTools - counts0.earlyTools, rule: c.counts.citeRule - counts0.citeRule, fixes: c.counts.auxFixes - counts0.auxFixes, passes: c.counts.auxPasses - counts0.auxPasses, taken: c.counts.auxTaken - counts0.auxTaken, injections: (c.counts as { aux?: { injections: number } }).aux?.injections }, speculations: c.counts.speculations - counts0.speculations, editLine, pages0, target, settleMs: summary.settleMs, targetRight, staleMax: summary.staleMax, passes: summary.passes, segments: segs.length, changed: segs.map((g) => g.changed.length), keysDuringPass: typeN > 0 ? { first: firstChanged[0], next: firstChanged.slice(1, 4) } : undefined }));
session.dispose();
process.exit(0);
