// The conductor against the scripted engine, on a virtual clock (docs/07 §10): every delivered page
// and diagnostic is what a clean run gives (the step and settled forms of the master oracle, with
// the fake as the engine), the session settles when changes stop, the 50 ms rule bounds the gap
// between deliveries, and the result does not depend on how the work was cut up.
import type { SessionMessage } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';
import { fuzzScript } from '../../src/conductor/oracle/fuzz.ts';
import { replay } from '../../src/conductor/oracle/replay.ts';
import type { ReplayOptions } from '../../src/conductor/oracle/replay.ts';
import { isChange } from '../../src/conductor/oracle/script.ts';
import type { EditScript, ScriptEvent } from '../../src/conductor/oracle/script.ts';
import { keystrokeStats } from '../../src/conductor/timings.ts';
import type { CostModel } from '../../src/conductor/clock.ts';
import { PASS_DELAY_MS } from '../../src/conductor/conductor.ts';
import { FAKE_TREE, fakeBibtex, fakeDocument, fakeEngine } from './fake-engine.ts';
import type { FakeOptions } from './fake-engine.ts';

const dec = new TextDecoder();
const doc = fakeDocument(400);
const project = Object.fromEntries([...doc].map(([k, v]) => [k, dec.decode(v)]));
/** A slow engine: 1 ms per 20 points, so a page (5 lines, ~15 points) costs about 1 ms and a pass 80 ms. */
const COSTS: CostModel = { perPoint: 0.05, restore: 1, take: 2, boot: 5, slice: 0.02 };
const FRAGS = ['\n\\error\n', '\\label{q}', 'See \\ref{q}.', '\n\\input{part}\n', '\n\\input{nothere}\n', '\n\\fatal\n', '\n\\end\n', 'text ', '\n', '\n\n'];
const LOOPS = ['\n\\spin\n', '\n\\loop\n'];

function opts(extra: Partial<ReplayOptions> = {}): ReplayOptions {
  return { tree: FAKE_TREE, engine: fakeEngine(), preview: false, costs: COSTS, pollLimit: 50, loopLimit: 2000, ...extra };
}

function script(events: ScriptEvent[]): EditScript {
  return { name: 'fake', project, main: 'main.tex', events };
}

const mainText = project['main.tex']!;
const deep = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.7)) + 1));

describe('conductor with the scripted engine', () => {
  it('opens, settles through the rerun loop, and matches a clean run', async () => {
    const r = await replay(script([{ type: 'settle' }]), '.', opts());
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThan(0);
    expect(r.client.phase).toBe('settled');
    expect(r.client.current().length).toBeGreaterThan(20);
    // \ref resolves from the second pass on.
    expect(r.counts.passes).toBeGreaterThanOrEqual(1);
  });

  it('serves a keystroke from a checkpoint near it, and the result is a clean run', async () => {
    const events: ScriptEvent[] = [{ type: 'settle' }, { type: 'view', file: 'main.tex', cursor: deep }, { type: 'rest' }];
    for (let k = 0; k < 10; k++) events.push({ wait: 200, type: 'edit', file: 'main.tex', from: deep + k, to: deep + k, insert: 'x' });
    events.push({ type: 'settle' });
    const r = await replay(script(events), '.', opts());
    expect(r.failures).toEqual([]);
    const s = keystrokeStats(r.timings);
    expect(s.served).toBe(10);
    // From a checkpoint, or from where the engine was parked after preparing the hot zone (the
    // change is then ahead of it): never a boot.
    expect(s.rollbacks.checkpoint + s.rollbacks.none).toBe(10);
    // From a hot-zone or edit-point checkpoint: a handful of lines, not the document.
    expect(s.points.p50).toBeLessThan(200);
    expect((r.counts.takes as Record<string, number>).line).toBeGreaterThan(0);
  });

  it('an edit in an \\input file goes back to its size probe (docs/05: not weakened)', async () => {
    const part = project['part.tex']!;
    const at = part.indexOf('Part text 8');
    const events: ScriptEvent[] = [{ type: 'settle' }];
    for (let k = 0; k < 5; k++) events.push({ wait: 200, type: 'edit', file: 'part.tex', from: at + k, to: at + k, insert: 'y' });
    events.push({ type: 'settle' });
    const r = await replay(script(events), '.', opts());
    expect(r.failures).toEqual([]);
    const ts = r.timings.filter((t) => t.rollback === 'checkpoint');
    // Every keystroke restores at or before the \input line (the edit point before the probe).
    expect(ts.length).toBe(5);
    expect(new Set(ts.slice(1).map((t) => t.cpKind))).toEqual(new Set(['edit']));
  });

  it('a change to what boot read boots again: the main file deleted, then back', async () => {
    const seen: string[] = [];
    const r = await replay(
      script([{ type: 'settle' }, { type: 'delete', file: 'main.tex' }, { type: 'settle' }, { type: 'write', file: 'main.tex', text: mainText }, { type: 'settle' }]),
      '.',
      opts({ onMessage: (m) => m.type === 'status' && seen.push(m.phase) }),
    );
    expect(r.failures).toEqual([]);
    expect(seen).toContain('failed');
    expect(r.client.phase).toBe('settled');
    expect(r.counts.reboots).toBeGreaterThanOrEqual(2);
  });

  it('fuzzed scripts: every step and every settle equal the clean run', { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const s = fuzzScript({ seed, files: doc, main: 'main.tex', edits: 40, fragments: FRAGS, loopFragments: LOOPS, loops: 0.03 });
      const r = await replay(s, '.', opts());
      expect(r.failures, `seed ${seed}`).toEqual([]);
      expect(r.checks.step).toBeGreaterThan(0);
    }
  });

  it('fuzzed under a checkpoint memory cap: eviction keeps results exact', { timeout: 120_000 }, async () => {
    let evicted = 0;
    for (let seed = 100; seed < 110; seed++) {
      const s = fuzzScript({ seed, files: doc, main: 'main.tex', edits: 40, fragments: FRAGS, loopFragments: LOOPS });
      const r = await replay(s, '.', opts({ capBytes: 128 * 1024 + 48 * 1024, conductor: { pageSpacingMs: 2 } }));
      expect(r.failures, `seed ${seed}`).toEqual([]);
      evicted += r.counts.evicted as number;
    }
    expect(evicted).toBeGreaterThan(0);
  });

  it('is deterministic on the virtual clock', async () => {
    const s = fuzzScript({ seed: 7, files: doc, main: 'main.tex', edits: 30, fragments: FRAGS });
    const trace = async () => {
      const out: string[] = [];
      await replay(s, '.', opts({ check: 'none', onMessage: (m: SessionMessage, at) => out.push(`${at.toFixed(3)} ${m.type} ${'epoch' in m ? m.epoch : ''} ${m.type === 'page' ? m.index : ''}`) }));
      return out;
    };
    expect(await trace()).toEqual(await trace());
  });

  it('does not depend on the slice length', async () => {
    const s = fuzzScript({ seed: 11, files: doc, main: 'main.tex', edits: 30, fragments: FRAGS });
    const pages = async (sliceMs: number) => {
      const r = await replay(s, '.', opts({ conductor: { sliceMs, targetSliceMs: sliceMs / 2 } }));
      expect(r.failures).toEqual([]);
      return r.client.current().map((p) => dec.decode(p.bytes));
    };
    expect(await pages(0.2)).toEqual(await pages(20));
  });

  it('the 50 ms rule: under continuous typing the screen is never more than about one hold behind', async () => {
    // Long pages (40 lines) on a slow engine: the page after the cursor's line takes longer to
    // ship than the 20 ms between keystrokes, so without the rule every keystroke abandons it.
    const events: ScriptEvent[] = [{ type: 'settle' }];
    for (let k = 0; k < 150; k++) events.push({ wait: 20, type: 'edit', file: 'main.tex', from: deep + k, to: deep + k, insert: 'z' });
    events.push({ type: 'settle' });
    const run = async (holdMs: number) => {
      const at: number[] = [];
      let t0 = -1;
      const r = await replay(script(events), '.', {
        ...opts({ engine: fakeEngine({ charsPerPoint: 1, linesPerPage: 40 }), costs: { ...COSTS, perPoint: 0.05 }, check: 'none', loopLimit: 20_000 }),
        conductor: { holdMs, prepare: false, editPoints: false },
        onMessage: (m, t) => {
          if (m.type === 'invalidated' && m.epoch > 3 && t0 < 0) t0 = t;
          if (t0 >= 0 && m.type === 'page' && t < t0 + 3000) at.push(t);
        },
      });
      const ts = [t0, ...at];
      let max = 0;
      for (let k = 1; k < ts.length; k++) max = Math.max(max, ts[k]! - ts[k - 1]!);
      return { n: at.length, max, held: keystrokeStats(r.timings).held };
    };
    const withRule = await run(50);
    const without = await run(1e9);
    const info = JSON.stringify({ withRule, without });
    expect(withRule.held, info).toBeGreaterThan(10);
    expect(withRule.n, info).toBeGreaterThan(20);
    // One hold (50 ms) plus the rest of one page: measured 87.5 ms.
    expect(withRule.max, info).toBeLessThan(120);
    // Without it, nothing is delivered while the typing lasts.
    expect(without.n, info).toBe(0);
  });

  it('endless loops are cut off; the next valid edit is served', async () => {
    const at = mainText.indexOf('\n', 200) + 1;
    for (const loop of ['\\spin\n', '\\loop\n']) {
      const events: ScriptEvent[] = [
        { type: 'settle' },
        { type: 'edit', file: 'main.tex', from: at, to: at, insert: loop },
        { type: 'settle' },
        { type: 'edit', file: 'main.tex', from: at, to: at + loop.length, insert: '' },
        { type: 'settle' },
      ];
      const seen: string[] = [];
      const r = await replay(script(events), '.', opts({ onMessage: (m) => m.type === 'status' && seen.push(m.phase) }));
      expect(r.failures, loop).toEqual([]);
      expect(seen).toContain('failed');
      expect(r.client.phase).toBe('settled');
    }
  });

  it('a rerun pass waits its delay after the last change; a key typed during it is served from the kept timeline', async () => {
    // A new label and a reference to it: the reference resolves only on a rerun pass, which goes
    // back to the start (the .aux is read there). The timings here are built for a wait of one
    // second, which outlasts this engine's run to the document's end (with the default wait, 300
    // ms since 0.1.0-beta.6, the pass would start at the run's end and the keys would come before
    // it): the test asks for that wait. The default is in the test of `settling` below, in
    // test/oracle/passes.test.ts and in bench/mid-document/pass-fuzz.ts.
    const delay = 1000;
    const early = mainText.indexOf('\n', 100) + 1;
    const events: ScriptEvent[] = [{ type: 'settle' }];
    const label = (k: number) => `\\label{zz${k}}\nSee \\ref{zz${k}}.\n`;
    let at = deep;
    for (let round = 0; round < 4; round++) {
      events.push({ wait: 200, type: 'view', file: 'main.tex', cursor: early });
      events.push({ wait: 200, type: 'edit', file: 'main.tex', from: early, to: early, insert: label(round) });
      at += Buffer.byteLength(label(round));
      // A click back where the typing was; the pass starts `delay` after the change, and
      // these keys arrive while it runs.
      events.push({ wait: 300, type: 'view', file: 'main.tex', cursor: at });
      for (let k = 0; k < 4; k++) {
        events.push({ wait: k === 0 ? delay - 300 + 10 + 7 * round : 30, type: 'edit', file: 'main.tex', from: at, to: at, insert: 'x' });
        at++;
      }
    }
    events.push({ type: 'settle' });
    const statuses: Array<{ t: number; pass: boolean }> = [];
    const r = await replay(script(events), '.', opts({ conductor: { passDelayMs: delay }, onMessage: (m, t) => m.type === 'status' && statuses.push({ t, pass: m.phase === 'settling' && (m.detail ?? '').startsWith('pass') }) }));
    expect(r.failures).toEqual([]);
    expect(r.counts.passesAbandoned).toBeGreaterThanOrEqual(4);
    // No pass starts within the delay of a change.
    for (const s of statuses.filter((x) => x.pass)) for (const t of r.timings) expect(s.t - t.received < 0 || s.t - t.received >= delay - 1e-6, `pass at ${s.t}, change at ${t.received}`).toBe(true);
    // The keys typed while a pass ran: from a checkpoint near the cursor, as a warm key is, not
    // from the start of the document where the pass went back to.
    const during = r.timings.filter((t) => {
      const last = statuses.filter((x) => x.t <= t.received).at(-1);
      return last?.pass === true;
    });
    expect(during.length).toBeGreaterThanOrEqual(4);
    for (const t of during) {
      expect(t.rollback).toBe('checkpoint');
      expect(t.points, JSON.stringify(t)).toBeLessThan(200);
    }
  });

  it('a jump past where a reposition parked the engine is prepared: the run goes on and the place is warm', async () => {
    // A click in the middle: the place is prepared by a reposition, and the engine parks there
    // instead of running the tail again. A click further down is then not in the journal; it runs
    // the engine on, and the place is prepared once read, before the key comes.
    const mid = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.3)) + 1));
    const far = deep + 3;
    const events: ScriptEvent[] = [{ type: 'settle' }];
    events.push({ wait: 100, type: 'view', file: 'main.tex', cursor: mid }, { type: 'rest' }, { type: 'rest' });
    events.push({ wait: 100, type: 'view', file: 'main.tex', cursor: far }, { type: 'rest' }, { type: 'rest' });
    events.push({ wait: 100, type: 'edit', file: 'main.tex', from: far, to: far, insert: 'f' }, { type: 'settle' });
    const r = await replay(script(events), '.', opts());
    expect(r.failures).toEqual([]);
    expect(r.counts.repositions as number).toBeGreaterThanOrEqual(2);
    // From a checkpoint of the place, or from the engine parked just before it: a few lines.
    const key = r.timings.at(-1)!;
    expect(key.rollback === 'none' || key.cpKind === 'line' || key.cpKind === 'edit', JSON.stringify(key)).toBe(true);
    expect(key.points, JSON.stringify(key)).toBeLessThan(200);
  });

  it('checkpoints by engine time inside long pages, within their memory budget', async () => {
    // Pages of 200 lines at 1 point a character: about 400 ms of engine time each.
    const engine = fakeEngine({ charsPerPoint: 1, linesPerPage: 200 });
    const events: ScriptEvent[] = [{ type: 'settle' }];
    for (let k = 0; k < 5; k++) events.push({ wait: 200, type: 'edit', file: 'main.tex', from: deep + k, to: deep + k, insert: 'w' });
    events.push({ type: 'settle' });
    const run = async (extra: Record<string, number>) => {
      const r = await replay(script(events), '.', { ...opts({ engine, costs: { ...COSTS, perPoint: 0.05 }, loopLimit: 20_000 }), conductor: { prepare: false, editPoints: false, ...extra } });
      expect(r.failures).toEqual([]);
      return r;
    };
    const r = await run({});
    const takes = r.counts.takes as Record<string, number>;
    expect(takes.time).toBeGreaterThan(4);
    // Each key replays at most one spacing (100 ms = 2,000 points) before its edit, and then the
    // rest of its page.
    const before = (ts: typeof r.timings) => Math.max(...ts.map((t) => t.editClock! - t.cpClock!));
    expect(r.timings.every((t) => t.cpKind === 'time')).toBe(true);
    expect(before(r.timings)).toBeLessThanOrEqual(2000);
    const off = await run({ timeSpacingMs: 1e9 });
    expect(before(off.timings)).toBeGreaterThan(2000);
    // Over the budget the sparsest go; the results stay exact (failures checked in run).
    const tight = await run({ timeBudgetBytes: 8192 });
    expect(tight.counts.evicted).toBeGreaterThan(0);
  });

  it('Status.ms.keystrokeToPage is the time to the first page whose bytes differ', async () => {
    const events: ScriptEvent[] = [{ type: 'settle' }, { type: 'view', file: 'main.tex', cursor: deep }, { type: 'rest' }];
    for (let k = 0; k < 8; k++) events.push({ wait: 150, type: 'edit', file: 'main.tex', from: deep + k, to: deep + k, insert: 'v' });
    events.push({ type: 'settle' });
    const held = new Map<number, string>();
    const log: Array<{ t: number; index: number; differs: boolean } | { t: number; ms: number }> = [];
    const r = await replay(
      script(events),
      '.',
      opts({
        onMessage: (m, t) => {
          if (m.type === 'page' && m.output.kind === 'pdf-file') {
            const b = Buffer.from(m.output.bytes).toString('base64');
            log.push({ t, index: m.index, differs: held.get(m.index) !== b });
            held.set(m.index, b);
          }
          if (m.type === 'status' && m.ms?.keystrokeToPage !== undefined) log.push({ t, ms: m.ms.keystrokeToPage });
        },
      }),
    );
    expect(r.failures).toEqual([]);
    const typed = r.timings.slice(-8);
    for (const k of typed) {
      expect(k.changed, JSON.stringify(k)).toBeDefined();
      // The first page message after the change whose bytes differ is the one reported.
      const first = log.find((x) => 'index' in x && x.t >= k.received && x.differs) as { t: number; index: number };
      expect(first.index).toBe(k.changedPage);
      expect(first.t).toBe(k.changed);
      const st = log.find((x) => 'ms' in x && x.t >= k.received) as { t: number; ms: number };
      expect(st.ms).toBeCloseTo(k.changed! - k.received, 6);
    }
  });

  it('a run that needs no pass is settled at once; one that needs a pass says settling until it starts', async () => {
    // The application holds a busy status back for a moment, so a keystroke's run that is settled
    // a few milliseconds later never shows as busy (packages/app status-words.ts). Only the pass
    // waits PASS_DELAY_MS, not the rerun loop's decision.
    const events: ScriptEvent[] = [{ type: 'settle' }, { wait: 200, type: 'view', file: 'main.tex', cursor: deep }];
    let at = deep;
    for (let k = 0; k < 5; k++) {
      events.push({ wait: 150, type: 'edit', file: 'main.tex', from: at, to: at, insert: 'w' });
      at++;
    }
    events.push({ wait: 300, type: 'edit', file: 'main.tex', from: at, to: at, insert: '\\label{q}\nSee \\ref{q}.\n' });
    events.push({ type: 'settle' });
    const statuses: Array<{ t: number; phase: string; detail?: string }> = [];
    const r = await replay(script(events), '.', opts({ onMessage: (m, t) => m.type === 'status' && statuses.push({ t, phase: m.phase, detail: m.detail }) }));
    expect(r.failures).toEqual([]);
    const keys = r.timings.slice(-6);
    for (const k of keys.slice(0, 5)) {
      const after = statuses.filter((x) => x.t >= k.received && x.phase !== 'typesetting');
      expect(after[0]?.phase, JSON.stringify(after.slice(0, 3))).toBe('settled');
      expect(after[0]!.t - k.received).toBeLessThan(100);
    }
    const label = keys[5]!;
    const after = statuses.filter((x) => x.t >= label.received && x.phase !== 'typesetting');
    expect(after[0]).toMatchObject({ phase: 'settling' });
    expect(after[0]!.detail).toBeUndefined();
    const pass = after.find((x) => (x.detail ?? '').startsWith('pass'))!;
    expect(pass.t - label.received).toBeGreaterThanOrEqual(PASS_DELAY_MS - 1e-6);
    expect(after.at(-1)?.phase).toBe('settled');
  });

  it('bursts: a 0.9 s pause starts no pass; a key 1.1 s after a burst lands in the pass and costs no more than a warm key', async () => {
    // Every key renames a label, so every run ends wanting a rerun pass. A slow engine: the pass
    // (back to the start) takes about 0.8 s, so a key 0.1 s into it finds it running. The pauses
    // are built round a wait of one second, which the test asks for (the default is 300 ms).
    const run = async (pause: number) => {
      const events: ScriptEvent[] = [{ type: 'settle' }, { wait: 200, type: 'edit', file: 'main.tex', from: deep, to: deep, insert: '\\label{b}\n' }];
      let at = deep + '\\label{b'.length;
      events.push({ wait: 50, type: 'view', file: 'main.tex', cursor: at }, { type: 'settle' });
      for (let round = 0; round < 5; round++)
        for (let k = 0; k < 10; k++) {
          events.push({ wait: k === 0 ? (round === 0 ? 200 : pause) : 30, type: 'edit', file: 'main.tex', from: at, to: at, insert: 'abcdefghij'[k]! });
          at++;
        }
      events.push({ type: 'settle' });
      const statuses: Array<{ t: number; pass: boolean }> = [];
      const r = await replay(script(events), '.', {
        ...opts({ costs: { ...COSTS, perPoint: 0.5 }, loopLimit: 20_000, conductor: { passDelayMs: 1000 } }),
        onMessage: (m, t) => m.type === 'status' && statuses.push({ t, pass: m.phase === 'settling' && (m.detail ?? '').startsWith('pass') }),
      });
      expect(r.failures, `pause ${pause}`).toEqual([]);
      const keys = r.timings.slice(-50);
      const inPass = (t: (typeof keys)[number]) => statuses.filter((x) => x.t <= t.received).at(-1)?.pass === true;
      const passesDuring = statuses.filter((x) => x.pass && x.t > keys[0]!.received && x.t < keys.at(-1)!.received).length;
      return { r, keys, inPass, passesDuring };
    };
    const short = await run(900);
    expect(short.passesDuring).toBe(0);
    expect(short.keys.filter(short.inPass)).toEqual([]);
    const long = await run(1100);
    expect(long.passesDuring).toBe(4);
    expect(long.r.counts.passesAbandoned).toBeGreaterThanOrEqual(4);
    const first = long.keys.filter((_, i) => i % 10 === 0 && i > 0);
    const warm = long.keys.filter((_, i) => i % 10 !== 0);
    const ms = (t: (typeof warm)[number]) => t.shipped! - t.received;
    const warmMax = Math.max(...warm.map(ms));
    for (const t of first) {
      expect(long.inPass(t), JSON.stringify(t)).toBe(true);
      expect(t.cpKind, JSON.stringify(t)).not.toBe('boot');
      expect(ms(t), JSON.stringify({ t, warmMax })).toBeLessThanOrEqual(warmMax * 1.5);
    }
  });
});

describe('speculation: a pass that is certain starts before the run ends, from a predicted generation', () => {
  // The fake writes its .aux page by page, as LaTeX does. An engine of 1 ms a point: a page
  // (5 lines) costs about 12 ms, a run 1 s, so a run from a third of the way down is still going
  // when the pass's delay is over, with more than SPECULATE_MIN_MS left.
  const lines = mainText.split('\n');
  const lineAt = (n: number) => {
    const from = Buffer.byteLength(lines.slice(0, n).join('\n') + '\n');
    return { from, to: from + Buffer.byteLength(lines[n]!) };
  };
  // Line 121 is plain prose: a label and a reference in its place move no page break.
  const L = 121;
  const labelEdit = (): ScriptEvent => ({ wait: 200, type: 'edit', file: 'main.tex', ...lineAt(L), insert: 'See \\ref{zz}. \\label{zz}' });
  const run = async (events: ScriptEvent[], speculate: boolean, fake: FakeOptions = {}) => {
    const statuses: Array<{ t: number; phase: string; detail?: string }> = [];
    const r = await replay(script(events), '.', {
      ...opts({ engine: fakeEngine({ auxAtShipout: true, ...fake }), costs: { ...COSTS, perPoint: 1 }, conductor: { speculate } }),
      onMessage: (m, t) => m.type === 'status' && statuses.push({ t, phase: m.phase, detail: m.detail }),
    });
    expect(r.failures, `speculate ${speculate}`).toEqual([]);
    const pages = r.client.current().map((p) => dec.decode(p.bytes));
    const inPass = (t: number) => (statuses.filter((x) => x.t <= t).at(-1)?.detail ?? '').startsWith('pass');
    return { r, pages, statuses, inPass, settledAt: statuses.filter((x) => x.phase === 'settled').at(-1)!.t };
  };
  const resolved = (pages: string[]) => pages.some((p) => /See \d+\. \\label\{zz\}/.test(p));

  it('a new label and a reference to it: the pass starts before the run ends; the result is the unspeculated one, sooner', async () => {
    const events: ScriptEvent[] = [{ type: 'settle' }, { wait: 100, type: 'view', file: 'main.tex', cursor: lineAt(L).from }, labelEdit(), { type: 'settle' }];
    const on = await run(events, true);
    const off = await run(events, false);
    expect(on.r.counts.speculations).toBe(1);
    expect(off.r.counts.speculations).toBe(0);
    // The prediction was right: no pass more than without it.
    expect(on.r.counts.passes).toBe(off.r.counts.passes);
    expect(on.pages).toEqual(off.pages);
    expect(resolved(on.pages)).toBe(true);
    const edit = (x: typeof on) => x.r.timings.at(-1)!.received;
    expect(on.settledAt - edit(on), JSON.stringify({ on: on.settledAt - edit(on), off: off.settledAt - edit(off) })).toBeLessThan(off.settledAt - edit(off) - 150);
    // The pass starts no sooner than PASS_DELAY_MS after the change, as any pass.
    const pass = on.statuses.find((x) => x.t > edit(on) && (x.detail ?? '').startsWith('pass'))!;
    expect(pass.t - edit(on)).toBeGreaterThanOrEqual(PASS_DELAY_MS - 1e-6);
  });

  it('a wrong prediction ends in one more pass, and the right pages', async () => {
    // The fake keeps 25 labels, as many as the document has: the new one drops the last (in
    // part.tex, after every page the run had shipped when it speculated), which the prediction,
    // made from the run before, still holds.
    const events: ScriptEvent[] = [{ type: 'settle' }, { wait: 100, type: 'view', file: 'main.tex', cursor: lineAt(L).from }, labelEdit(), { type: 'settle' }];
    const on = await run(events, true, { maxLabels: 25 });
    const off = await run(events, false, { maxLabels: 25 });
    expect(on.r.counts.speculations).toBe(1);
    expect(on.r.counts.passes).toBe((off.r.counts.passes as number) + 1);
    expect(on.pages).toEqual(off.pages);
    expect(resolved(on.pages)).toBe(true);
  });

  it('no speculation when the run has not resynchronised: page breaks moved', async () => {
    const { from } = lineAt(L);
    const events: ScriptEvent[] = [
      { type: 'settle' },
      { wait: 100, type: 'view', file: 'main.tex', cursor: from },
      { wait: 200, type: 'edit', file: 'main.tex', from, to: from, insert: '\\label{zz}\nSee \\ref{zz}.\n' },
      { type: 'settle' },
    ];
    const on = await run(events, true);
    expect(on.r.counts.speculations).toBe(0);
    expect(on.pages.some((p) => /See \d+\./.test(p))).toBe(true);
  });

  it('a key during a speculative pass, ahead of where the run stopped: the kept unfinished run is put back and runs on', async () => {
    const far = lineAt(380).from;
    const events: ScriptEvent[] = [
      { type: 'settle' },
      { wait: 100, type: 'view', file: 'main.tex', cursor: lineAt(L).from },
      labelEdit(),
      { wait: 450, type: 'edit', file: 'main.tex', from: far, to: far, insert: 'x' },
      // Checked while the run put back goes on.
      { wait: 60, type: 'rest' },
      { type: 'settle' },
    ];
    const on = await run(events, true);
    expect(on.r.counts.speculations).toBeGreaterThanOrEqual(1);
    expect(on.r.counts.passesAbandoned).toBeGreaterThanOrEqual(1);
    const key = on.r.timings.at(-1)!;
    expect(on.inPass(key.received)).toBe(true);
    // Nothing the stopped run read changed: no restore of a checkpoint, the run goes on.
    expect(key.rollback, JSON.stringify(key)).toBe('none');
    expect(resolved(on.pages)).toBe(true);
    expect(on.pages.some((p) => p.includes('xword'))).toBe(true);
  });

  it('a key during a speculative pass, before where the run stopped: served from a checkpoint of the kept run', async () => {
    const events: ScriptEvent[] = [
      { type: 'settle' },
      { wait: 100, type: 'view', file: 'main.tex', cursor: lineAt(L).from },
      labelEdit(),
      { wait: 450, type: 'edit', file: 'main.tex', from: lineAt(L).from, to: lineAt(L).from, insert: 'y' },
      { wait: 60, type: 'rest' },
      { type: 'settle' },
    ];
    const on = await run(events, true);
    expect(on.r.counts.speculations).toBeGreaterThanOrEqual(1);
    expect(on.r.counts.passesAbandoned).toBeGreaterThanOrEqual(1);
    const key = on.r.timings.at(-1)!;
    expect(on.inPass(key.received)).toBe(true);
    expect(key.rollback, JSON.stringify(key)).toBe('checkpoint');
    expect(key.cpKind).not.toBe('boot');
    expect(on.pages.some((p) => /ySee \d+\. \\label\{zz\}/.test(p))).toBe(true);
  });

  it('fuzzed scripts with the .aux written page by page: every step and every settle equal the clean run', { timeout: 180_000 }, async () => {
    // Fragments that change the .aux, mostly without moving page breaks; every third change comes
    // after a pause longer than the pass's delay, so that runs speculate and keys land in passes.
    const frags = ['\\label{q}', 'See \\ref{q}.', '\\label{r}', ' \\ref{r}', 'text ', 'word ', '\n', '\n\\error\n'];
    let speculated = 0;
    let abandoned = 0;
    for (let seed = 200; seed < 216; seed++) {
      const s = fuzzScript({ seed, files: doc, main: 'main.tex', edits: 30, fragments: frags });
      let n = 0;
      let x = seed;
      for (const e of s.events) if (isChange(e) && ++n % 3 === 0) e.wait = PASS_DELAY_MS + Math.floor(((x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 4294967296) * 400);
      const r = await replay(s, '.', opts({ engine: fakeEngine({ auxAtShipout: true }), costs: { ...COSTS, perPoint: 1.5 }, loopLimit: 20_000 }));
      expect(r.failures, `seed ${seed}`).toEqual([]);
      speculated += r.counts.speculations as number;
      abandoned += r.counts.passesAbandoned as number;
    }
    expect(speculated).toBeGreaterThan(5);
    expect(abandoned).toBeGreaterThan(0);
});
});

describe('labels without a pass from page 1 (docs/05 §6 "Injectable lines")', () => {
  const pages = (r: Awaited<ReturnType<typeof replay>>) => r.client.current().map((p) => dec.decode(p.bytes));
  type Aux = { injections: number; overflows: number; refused: number; why: Record<string, number> };
  const aux = (r: Awaited<ReturnType<typeof replay>>) => r.counts.aux as Aux;
  const n = (x: unknown) => x as number;
  const offsetOf = (needle: string, after = false) => Buffer.byteLength(mainText.slice(0, mainText.indexOf(needle) + (after ? needle.length : 0)));
  async function both(events: ScriptEvent[], fake: FakeOptions = {}, extra: Partial<ReplayOptions> = {}, conductor: Record<string, unknown> = {}) {
    const run = (on: boolean) =>
      replay(script(events), '.', opts({ engine: fakeEngine({ auxHooks: true, ...fake }), conductor: { auxInject: on, pageSpacingMs: 5, ...conductor }, ...extra }));
    const on = await run(true);
    const off = await run(false);
    expect(on.failures).toEqual([]);
    expect(off.failures).toEqual([]);
    expect(pages(on)).toEqual(pages(off));
    expect(on.client.phase).toBe(off.client.phase);
    return { on, off };
  }

  it('a label that moves: the pass starts at the first use of its name, not at the .aux', async () => {
    const at = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.5)) + 1));
    const { on, off } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'moved\n' }, { type: 'settle' }]);
    // Off: a pass from page 1. On: from the checkpoint before the first page that refers to a
    // moved label, a checkpoint made under the old .aux brought up to date by an injection.
    expect(n(on.counts.auxPasses) + n(on.counts.auxTaken)).toBeGreaterThanOrEqual(1);
    expect(aux(on).injections).toBeGreaterThanOrEqual(1);
    expect(n(on.totals.points)).toBeLessThan(n(off.totals.points));
    expect(off.counts.aux).toMatchObject({ injections: 0, probes: 0 });
  });

  it('a label nothing refers to: no pass at all', async () => {
    const at = offsetOf('After the part.');
    const { on, off } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: '\\label{lonely}\n' }, { type: 'settle' }]);
    expect(on.counts.auxTaken).toBe(1);
    expect(on.counts.passes).toBe(n(off.counts.passes) - 1);
  });

  it('a label removed is not injectable (its name would stay in the hash): a pass as before', async () => {
    const at = offsetOf('\\label{l3}\n');
    const { on } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at + Buffer.byteLength('\\label{l3}\n'), insert: '' }, { type: 'settle' }]);
    expect(Object.keys(aux(on).why).some((k) => k.endsWith('removed'))).toBe(true);
    expect(on.counts.auxTaken).toBe(0);
  });

  it('a label taken on the page being edited, then removed: the run that read the old .aux is not settled with the injected line', async () => {
    // The \error is stamped after the reading of the .aux and before the label: the injection moves
    // its order by one entry. Removing the label again must not leave that move in place (nor the
    // injected definition): the finished run read the old .aux, but its memory is the new one's.
    const lines = mainText.split('\n');
    const err = Buffer.byteLength(lines.slice(0, 4).join('\n') + '\n');
    const errTo = err + Buffer.byteLength(lines[4]!);
    const at = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.6)) + 1)) + 7 - (errTo - err);
    const ins = 'See \\ref{q}.\\label{q} ';
    const { on } = await both(
      [
        { type: 'settle' },
        { type: 'edit', file: 'main.tex', from: err, to: errTo, insert: '\\error' },
        { type: 'settle' },
        { type: 'edit', file: 'main.tex', from: at, to: at, insert: ins },
        { type: 'settle' },
        { type: 'edit', file: 'main.tex', from: at, to: at + Buffer.byteLength(ins), insert: '' },
        { type: 'settle' },
      ],
      { auxAtShipout: true },
    );
    expect(on.counts.auxFixes).toBeGreaterThanOrEqual(1);
    expect(Object.keys(aux(on).why).some((k) => k.endsWith('removed'))).toBe(true);
  });

  it('a line that is not a label (the page count) falls back', async () => {
    const at = offsetOf('After the part.');
    const { on } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'word word word word\n'.repeat(80) }, { type: 'settle' }], { abspage: true });
    expect(Object.keys(aux(on).why).some((k) => k.includes('abspage'))).toBe(true);
  });

  it('uses that overflow the engine\'s room: not known, so a pass as before', async () => {
    const at = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.5)) + 1));
    const { on } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'moved\n' }, { type: 'settle' }], {}, {}, { auxUseCapacity: 1 });
    expect(aux(on).overflows).toBeGreaterThanOrEqual(1);
    expect(on.counts.auxPasses).toBe(0);
  });

  it('keys during a pass that starts at a use, and during the page being edited', async () => {
    const mid = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.5)) + 1));
    let at = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.7)) + 1));
    const events: ScriptEvent[] = [{ type: 'settle' }];
    for (const d of [3, 20, 60]) {
      events.push({ type: 'edit', file: 'main.tex', from: mid, to: mid, insert: 'moved\n' });
      at += 6;
      events.push({ type: 'view', file: 'main.tex', cursor: at });
      for (let k = 0; k < 3; k++) events.push({ wait: k === 0 ? PASS_DELAY_MS + d : 10, type: 'edit', file: 'main.tex', from: at, to: at, insert: 'z' }), at++;
      events.push({ wait: 30, type: 'edit', file: 'main.tex', from: at, to: at, insert: ' \\ref{n' + d + '}\\label{n' + d + '}\n' });
      at += Buffer.byteLength(' \\ref{n' + d + '}\\label{n' + d + '}\n');
    }
    events.push({ type: 'settle' });
    const { on } = await both(events, { auxAtShipout: true });
    expect(n(on.counts.auxPasses) + n(on.counts.auxTaken) + n(on.counts.auxFixes)).toBeGreaterThanOrEqual(1);
    console.log(JSON.stringify(on.counts));
  });

  it('the page being edited: a new label and a reference to it are right in the keystroke\'s own pages', async () => {
    const at = Buffer.byteLength(mainText.slice(0, mainText.indexOf('\n', Math.floor(mainText.length * 0.6)) + 1));
    const firsts = new Map<boolean, string>();
    const run = (on: boolean) =>
      replay(
        script([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'Unique \\ref{q}.\n\\label{q}\n' }, { type: 'settle' }]),
        '.',
        opts({
          engine: fakeEngine({ auxHooks: true, auxAtShipout: true }),
          conductor: { auxInject: on, pageSpacingMs: 5 },
          onMessage: (m) => {
            if (m.type !== 'page' || firsts.has(on) || m.output.kind !== 'pdf-file') return;
            const l = /Unique [^\n]*/.exec(dec.decode(m.output.bytes));
            if (l) firsts.set(on, l[0]);
          },
        }),
      );
    const on = await run(true);
    const off = await run(false);
    expect(on.failures).toEqual([]);
    expect(off.failures).toEqual([]);
    expect(pages(on)).toEqual(pages(off));
    expect(off.counts.auxFixes).toBe(0);
    expect(on.counts.auxFixes).toBeGreaterThanOrEqual(1);
    // The first page sent with the reference already has its number; without, ?? until the pass.
    expect(firsts.get(false)).toBe('Unique ??.');
    expect(firsts.get(true)).toMatch(/^Unique \d+\.$/);
  });
});

describe('citations at once (docs/05 §6 "Citations")', () => {
  const pages = (r: Awaited<ReturnType<typeof replay>>) => r.client.current().map((p) => dec.decode(p.bytes));
  const n = (x: unknown) => x as number;
  const lines: string[] = [];
  for (let k = 0; k < 300; k++) lines.push(k % 37 === 5 ? `As shown in \\cite{c${k}}.` : 'word '.repeat(1 + ((k * 7) % 11)).trim());
  lines.push('\\bibliography', 'After the bibliography.', '\\end');
  const text = lines.join('\n') + '\n';
  const offsetAt = (frac: number) => Buffer.byteLength(text.slice(0, text.indexOf('\n', Math.floor(text.length * frac)) + 1));
  /** The script with M3 on and off (M1 and M2 on in both); the first page sent with `marker`'s line. */
  async function both(events: ScriptEvent[], fake: FakeOptions = {}, marker = 'New ') {
    const firsts = new Map<boolean, string>();
    const run = (on: boolean) =>
      replay({ name: 'cite', project: { 'main.tex': text }, main: 'main.tex', events }, '.', opts({
        engine: fakeEngine({ auxHooks: true, auxAtShipout: true, ...fake }),
        tools: [fakeBibtex()],
        conductor: { auxCite: on, pageSpacingMs: 5 },
        onMessage: (m) => {
          if (m.type !== 'page' || firsts.has(on) || m.output.kind !== 'pdf-file') return;
          const l = new RegExp(`${marker}[^\\n]*`).exec(dec.decode(m.output.bytes));
          if (l) firsts.set(on, l[0]);
        },
      }));
    const on = await run(true);
    const off = await run(false);
    expect(on.failures).toEqual([]);
    expect(off.failures).toEqual([]);
    expect(pages(on)).toEqual(pages(off));
    expect(on.generation).toEqual(off.generation);
    expect(on.client.phase).toBe(off.client.phase);
    expect(off.counts.earlyTools).toBe(0);
    return { on, off, firsts };
  }

  it('a new citation on the page being edited is right in the keystroke\'s own pages', async () => {
    const at = offsetAt(0.6);
    const { on, firsts } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'New \\cite{fresh}.\n' }, { type: 'settle' }]);
    expect(firsts.get(false)).toBe('New [?].');
    expect(firsts.get(true)).toMatch(/^New \[\d+\]\.$/);
    expect(n(on.counts.earlyTools)).toBeGreaterThanOrEqual(1);
    expect(n(on.counts.citeRule)).toBeGreaterThanOrEqual(1);
    expect(n(on.counts.auxFixes)).toBeGreaterThanOrEqual(1);
  });

  it('a .bbl the rule does not reproduce: BibTeX early, the page as before', async () => {
    const at = offsetAt(0.6);
    const { on, firsts } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'New \\cite{fresh}.\n' }, { type: 'settle' }], { bibciteForm: 'braced' });
    expect(firsts.get(true)).toBe('New [?].');
    expect(n(on.counts.earlyTools)).toBeGreaterThanOrEqual(1);
    expect(n(on.counts.citeNoRule)).toBeGreaterThanOrEqual(1);
    expect(on.counts.citeRule).toBe(0);
  });

  it('the .bbl already read: nothing early', async () => {
    const at = Buffer.byteLength(text.slice(0, text.indexOf('After the bibliography.')));
    const { on } = await both([{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'New \\cite{late}.\n' }, { type: 'settle' }]);
    expect(on.counts.earlyTools).toBe(0);
  });

  it('keys right after the citation, and during the pass that follows', async () => {
    let at = offsetAt(0.5);
    const events: ScriptEvent[] = [{ type: 'settle' }, { type: 'view', file: 'main.tex', cursor: at }, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'New \\cite{fresh}.\n' }];
    at += Buffer.byteLength('New \\cite{fresh}.\n');
    for (const w of [1, 2, 5, PASS_DELAY_MS + 10, 20]) events.push({ wait: w, type: 'edit', file: 'main.tex', from: at, to: at, insert: 'k' }), at++;
    events.push({ wait: 40, type: 'edit', file: 'main.tex', from: at, to: at, insert: ' \\cite{other}\n' });
    events.push({ type: 'settle' });
    const { on } = await both(events);
    console.log(JSON.stringify(on.counts));
  });
});
