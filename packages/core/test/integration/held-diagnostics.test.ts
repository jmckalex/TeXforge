// The diagnostics the window shows while a run is in progress, from the real session's messages
// through the application's holder (app/src/renderer/held-diagnostics.ts), in pdfLaTeX.
//
// A fixed error goes as soon as the run has passed it: an undefined environment on page 3 of ten
// is fixed, and its markers are gone once the fixing run has shipped page 3, long before the run
// ends (they stayed until then, seconds in a long document). Errors still ahead of the run are
// shown at every message after an edit before them, a reposition included: the holder keeps what
// the new epoch's list leaves out until the run reaches it again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Diagnostic, SessionMessage } from '@texforge/protocol';
import { Session } from '../../src/session/session.ts';
import type { SessionOptions } from '../../src/session/session.ts';
import { HeldDiagnostics } from '../../../app/src/renderer/held-diagnostics.ts';

const NOW = 1735732800;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-held-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const enc = new TextEncoder();

/** Made-up words, each once. */
function words(n: number, seed: number): string {
  const C = 'bdgklmnprstvz', V = 'aeiou';
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    let k = seed * 1000 + i, w = '';
    for (let s = 0; s < 3 || k > 0; s++) {
      w += C[k % C.length]! + V[Math.floor(k / C.length) % V.length]!;
      k = Math.floor(k / (C.length * V.length));
    }
    out.push(w);
  }
  return out.join(' ');
}

/** A page of two paragraphs, `extra` lines in between, ending in \newpage. */
const page = (k: number, extra = ''): string => `${words(60, k)}\n\n${extra}${words(60, k + 50)}\n\\newpage\n`;

interface Seen {
  m: SessionMessage;
  /** What the window shows after the message. */
  shown: readonly Diagnostic[];
}

/** A session driven as the application drives it, every message through a holder as the shell feeds it. */
async function open(name: string, tex: string, options: SessionOptions = {}) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), tex);
  // No edit adds or removes a line here: a line is where it was.
  const holder = new HeldDiagnostics({ lineNow: (p) => p.line });
  const seen: Seen[] = [];
  const emit = (m: SessionMessage) => {
    if (m.type === 'diagnostics') holder.receive(m);
    else if (m.type === 'status') holder.status(m);
    else if (m.type === 'invalidated' || m.type === 'page' || m.type === 'sync') holder.progress(m);
    seen.push({ m, shown: holder.shown });
  };
  const session = new Session({ emit, cacheDir: scratch }, { autoRun: false, ...options });
  const step = async (until: () => boolean = () => false) => {
    for (let i = 0; i < 1_000_000; i++) {
      if (until()) return;
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const r = await session.step();
      if (r.busy) continue;
      if (r.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, r.wakeAt! - session.clock.now())));
        continue;
      }
      return;
    }
  };
  session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW } } });
  await step();
  let text = tex;
  let version = 0;
  /** One change of several edits, each given in the text as it was before the change. */
  const change = (edits: Array<{ from: number; to: number; insert: string }>) => {
    version++;
    // The protocol's edits: offsets in the old version, ascending (the text is ASCII).
    const sorted = [...edits].sort((a, b) => a.from - b.from);
    for (const e of [...sorted].reverse()) text = text.slice(0, e.from) + e.insert + text.slice(e.to);
    session.receive({ type: 'files', changes: [{ file: 'main.tex', version, edits: sorted.map((e) => ({ from: e.from, to: e.to, insert: enc.encode(e.insert) })) }] });
  };
  return { session, holder, seen, step, change, text: () => text };
}

const lineOf = (tex: string, needle: string): number => tex.slice(0, tex.indexOf(needle)).split('\n').length;
const invalidatedIn = (seen: Seen[]) => seen.map((s) => s.m).find((m) => m.type === 'invalidated');
const lastStatus = (seen: Seen[]) => seen.findLast((s) => s.m.type === 'status')?.m;
const errorsAt = (items: readonly Diagnostic[], lines: number[]) => items.filter((d) => d.severity === 'error' && d.file === 'main.tex' && d.line !== undefined && lines.includes(d.line));

describe('diagnostics shown while the run is in progress', () => {
  it('a fixed error goes once the fixing run has shipped its page, before the run ends', { timeout: 300_000 }, async () => {
    const pages = [page(1), page(2), page(3, '\\begin{environment}\nasdf\n\\end{environment}\n\n')];
    for (let k = 4; k <= 10; k++) pages.push(page(k));
    const tex = `\\documentclass{article}\n\\begin{document}\n${pages.join('')}\\end{document}\n`;
    const o = await open('fixed', tex);
    const begin = lineOf(tex, '\\begin{environment}');
    const end = lineOf(tex, '\\end{environment}');
    const lines = [begin, end];
    // pdfTeX: "Environment environment undefined" at \begin, "\begin{document} ended by \end{environment}" at \end.
    expect(errorsAt(o.holder.shown, lines).map((d) => d.line)).toEqual([begin, end]);
    expect(errorsAt(o.holder.shown, lines).map((d) => d.page)).toEqual([2, 2]);
    expect(lastStatus(o.seen)).toMatchObject({ phase: 'settled' });

    // The field of the snippet is typed into: both names become `center`, in one change.
    const at = o.seen.length;
    const t = o.text();
    const b = t.indexOf('\\begin{environment}') + '\\begin{'.length;
    const e = t.indexOf('\\end{environment}') + '\\end{'.length;
    o.change([{ from: b, to: b + 'environment'.length, insert: 'center' }, { from: e, to: e + 'environment'.length, insert: 'center' }]);
    await o.step();
    const after = o.seen.slice(at);
    const epoch = invalidatedIn(after)!.epoch;
    const ended = after.findIndex((s) => s.m.type === 'status' && (s.m.phase === 'settled' || s.m.phase === 'failed'));
    expect(ended).toBeGreaterThan(0);

    // The session's own list at the new epoch already lacks them: the run went back before page 3.
    const first = after.map((s) => s.m).find((m) => m.type === 'diagnostics' && m.epoch === epoch);
    expect(first?.type === 'diagnostics' && errorsAt(first.items, lines)).toEqual([]);
    // The page that held them, shipped by the fixing run, then its Sync: from there on, nothing is
    // shown of them, and the run went on to ship pages after it before it ended.
    const shipped = after.findIndex((s) => s.m.type === 'page' && s.m.epoch === epoch && s.m.index === 2);
    expect(shipped).toBeGreaterThan(0);
    const synced = after.findIndex((s, i) => i > shipped && s.m.type === 'sync' && s.m.index === 2);
    expect(synced).toBe(shipped + 1);
    const later = after.filter((s, i) => i > synced && i < ended && s.m.type === 'page' && s.m.index > 2);
    expect(later.length).toBeGreaterThan(3);
    for (const s of after.slice(synced, ended)) expect(errorsAt(s.shown, lines)).toEqual([]);
    expect(errorsAt(o.holder.shown, lines)).toEqual([]);
    o.session.dispose();
  });

  it('errors still ahead of the run are shown at every message after an edit before them, through a reposition', { timeout: 300_000 }, async () => {
    const pages = [page(1), page(2)];
    for (let k = 3; k <= 14; k++) pages.push(page(k, k === 10 || k === 12 ? `Here \\nosuchmacro${k === 10 ? 'ten' : 'twelve'} is undefined.\n\n` : ''));
    const tex = `\\documentclass{article}\n\\begin{document}\n${pages.join('')}\\end{document}\n`;
    // Checkpoints only at the start and the edit: a place in the pages after the edit is far from
    // any, and a click there repositions.
    const o = await open('ahead', tex, { conductor: { pageSpacingMs: 1e9, timeSpacingMs: 1e9 } });
    const ten = lineOf(tex, '\\nosuchmacroten');
    const twelve = lineOf(tex, '\\nosuchmacrotwelve');
    expect(errorsAt(o.holder.shown, [ten, twelve]).map((d) => d.line)).toEqual([ten, twelve]);

    // A word typed on page 2: the run goes back before it, and its list there has neither error.
    const at = o.seen.length;
    const repositions = o.session.conductor!.counts.repositions;
    const word = o.text().indexOf(words(60, 2)) + 10;
    o.change([{ from: word, to: word, insert: ' zap' }]);
    // Until the new epoch's run has shipped page 6, then a click in the middle of page 5, far from
    // the typing: the run goes back to the edit's checkpoint (a reposition, the same epoch) and
    // runs on.
    let epoch = -1;
    await o.step(() => {
      const inv = invalidatedIn(o.seen.slice(at));
      if (inv) epoch = inv.epoch;
      return o.seen.slice(at).some((s) => s.m.type === 'page' && s.m.epoch === epoch && s.m.index === 5);
    });
    const click = o.text().indexOf(words(60, 5).split(' ')[30]!) + 2;
    o.session.receive({ type: 'view', pages: null, cursor: { file: 'main.tex', offset: click }, follow: true });
    await o.step();
    expect(o.session.conductor!.counts.repositions).toBeGreaterThan(repositions);

    const after = o.seen.slice(at);
    // The session's list did leave them out for a while (the holder was needed)...
    expect(after.some((s) => s.m.type === 'diagnostics' && errorsAt(s.m.items, [twelve]).length === 0)).toBe(true);
    // ...and both were shown at every message.
    for (const s of after) expect(errorsAt(s.shown, [ten, twelve]).map((d) => d.line), `after a ${s.m.type} message`).toEqual([ten, twelve]);
    expect(lastStatus(after)).toMatchObject({ phase: 'settled' });
    o.session.dispose();
  });
});
