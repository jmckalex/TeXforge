// Rerun passes under the master oracle with the real engine (docs/05 §6): a pass starts only
// PASS_DELAY_MS after the last change, and a key typed while it runs abandons it, bringing back
// the timeline it made way for. These scripts put keys at several moments of a pass (the fuzzer
// rarely does: few of its pauses end in a pass), in bursts, after a click back to where the typing
// was; every step and every settle is checked against a clean run.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COSTS } from '../../src/conductor/clock.ts';
import { PASS_DELAY_MS } from '../../src/conductor/conductor.ts';
import { replay } from '../../src/conductor/oracle/replay.ts';
import type { EditScript, ScriptEvent } from '../../src/conductor/oracle/script.ts';
import { findTree, REPO_ROOT } from '../../src/host/tree.ts';

const tree = findTree();
const OPTS = { pollLimit: 5000, loopLimit: 2_000_000 };
const bytes = (s: string) => Buffer.byteLength(s);

/**
 * Rounds of: a labelled section inserted early in `editFile` (its reference changes, so the run
 * ends wanting a pass), a click back to `typeFile`, keys arriving `delays[r]` ms into the pass,
 * then a burst after a pause just over the delay.
 */
function passScript(name: string, dir: string, main: string, editFile: string, typeFile: string, delays: number[]): EditScript {
  const text = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
  const t = text(typeFile);
  const e = text(editFile);
  const begin = e.indexOf('\\begin{document}');
  let early = bytes(e.slice(0, e.indexOf('\n', Math.max(0, begin)) + 1));
  let at = bytes(t.slice(0, t.indexOf('\n\n', Math.floor(t.length * 0.6)) + 2));
  const events: ScriptEvent[] = [{ type: 'settle' }];
  delays.forEach((delay, r) => {
    const insert = `\\section{Inserted ${r}}\\label{sec:ins${r}}\nAs section~\\ref{sec:ins${r}} says.\n\n`;
    events.push({ wait: 100, type: 'view', file: editFile, cursor: early });
    events.push({ wait: 100, type: 'edit', file: editFile, from: early, to: early, insert });
    if (editFile === typeFile && early <= at) at += bytes(insert);
    early += bytes(insert);
    events.push({ wait: 200, type: 'view', file: typeFile, cursor: at });
    for (let k = 0; k < 4; k++) {
      events.push({ wait: k === 0 ? PASS_DELAY_MS - 200 + delay : 30, type: 'edit', file: typeFile, from: at, to: at, insert: 'z' });
      at++;
    }
    // A burst after a pause just over the delay: the pass that starts is abandoned at once.
    for (let k = 0; k < 6; k++) {
      events.push({ wait: k === 0 ? PASS_DELAY_MS + 100 : 30, type: 'edit', file: typeFile, from: at, to: at, insert: 'q' });
      at++;
    }
  });
  events.push({ type: 'settle' });
  return { name, project: dir, main, events };
}

describe.skipIf(!tree)('rerun passes under the oracle', () => {
  // The engine's speed on the virtual clock is set so that a whole run takes about 0.3 s: keys a
  // few to 150 ms into a pass find it running, and the run of a change ends before its pass is due.
  const cases: Array<[string, string, string, string, string, number]> = [
    ['article', 'corpus/article', 'main.tex', 'main.tex', 'main.tex', 0.02],
    ['tikz (pages waiting for resources)', 'corpus/tikz', 'main.tex', 'main.tex', 'main.tex', 0.0001],
    ['multi-file book (\\include)', 'corpus/includeonly', 'full.tex', 'chapters/colony.tex', 'chapters/year.tex', 0.02],
  ];
  for (const [name, dir, main, editFile, typeFile, perPoint] of cases) {
    it(`${name}: keys during a pass, every step and settle a clean run`, { timeout: 300_000 }, async () => {
      const s = passScript(name, path.join(REPO_ROOT, dir), main, editFile, typeFile, [3, 40, 150]);
      const statuses: Array<{ phase: string; total?: number; ms?: object }> = [];
      const r = await replay(s, '.', { ...OPTS, costs: { ...DEFAULT_COSTS, perPoint }, onMessage: (m) => m.type === 'status' && statuses.push(m) });
      expect(r.failures).toEqual([]);
      expect(r.counts.passesAbandoned as number).toBeGreaterThanOrEqual(4);
      expect(r.client.phase).toBe('settled');
      // Every `settled` gives the page count (a client shows it at once), and the status that
      // carries a keystroke's timing is never `settled`: the change's run is not over (with TikZ
      // the first changed page is one sent again at the new epoch, before its `typesetting`).
      for (const m of statuses) if (m.phase === 'settled') expect(m.total, JSON.stringify(m)).toBeTypeOf('number');
      expect(statuses.filter((m) => m.ms && 'keystrokeToPage' in m.ms && m.phase === 'settled')).toEqual([]);
    });
  }

  it('a change during a pass that the run never read: the engine is as the finished run left it', { timeout: 300_000 }, async () => {
    // The pass is abandoned and its timeline comes back, finished; the change is ahead of the
    // engine, so no checkpoint is restored. The engine's memory was the pass's (pass-fuzz seed
    // 9723 on includeonly: its page count 0 against the clean run's 8); it is kept when the pass
    // starts and put back.
    const dir = path.join(REPO_ROOT, 'corpus/includeonly');
    const c = fs.readFileSync(path.join(dir, 'chapters/colony.tex'), 'utf8');
    const early = bytes(c.slice(0, c.indexOf('\n\n') + 2));
    const insert = '\\section{Inserted}\\label{sec:ins}\nAs section~\\ref{sec:ins} says.\n\n';
    const events: ScriptEvent[] = [
      { type: 'settle' },
      { wait: 100, type: 'edit', file: 'chapters/colony.tex', from: early, to: early, insert },
      { wait: PASS_DELAY_MS + 40, type: 'write', file: 'unread.tex', text: 'A file nothing reads. ' },
      // The step check of the write is made here, before its run is decided again.
      { wait: 200, type: 'view', file: 'chapters/colony.tex', cursor: early },
      { type: 'settle' },
    ];
    const r = await replay({ name: 'unread change in a pass', project: dir, main: 'full.tex', events }, '.', { ...OPTS, costs: { ...DEFAULT_COSTS, perPoint: 0.02 } });
    expect(r.failures).toEqual([]);
    expect(r.counts.passesAbandoned as number).toBe(1);
  });

  it('tikz: a jump while a pass waits to start; the run repositioned for it does not send its pages twice', { timeout: 300_000 }, async () => {
    // The pass gives way to the jump (docs/07 §3): the run is repositioned and runs to its end
    // again, where pgf's resources complete the pages; the client holds them final, as they are,
    // and takes no other copy in the epoch (docs/03 §4).
    const dir = path.join(REPO_ROOT, 'corpus/tikz');
    const t = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    let early = bytes(t.slice(0, t.indexOf('\n', t.indexOf('\begin{document}')) + 1));
    const far = bytes(t.slice(0, t.indexOf('With a step of a twentieth')));
    const events: ScriptEvent[] = [{ type: 'settle' }];
    for (let r = 0; r < 3; r++) {
      const insert = `\\section{Inserted ${r}}\\label{sec:ins${r}}\nAs section~\\ref{sec:ins${r}} says.\n\n`;
      events.push({ wait: 100, type: 'view', file: 'main.tex', cursor: early });
      events.push({ wait: 100, type: 'edit', file: 'main.tex', from: early, to: early, insert });
      early += bytes(insert);
      events.push({ wait: 300, type: 'view', file: 'main.tex', cursor: far + bytes(insert) * (r + 1) });
      events.push({ type: 'settle' });
    }
    const r = await replay({ name: 'tikz jump while a pass waits', project: dir, main: 'main.tex', events }, '.', { ...OPTS, costs: { ...DEFAULT_COSTS, perPoint: 0.0001 } });
    expect(r.failures).toEqual([]);
    expect(r.counts.repositions as number).toBeGreaterThanOrEqual(1);
  });

  it('tikz, typing late in the document: a settled status always gives the page count', { timeout: 300_000 }, async () => {
    // Every page waits for pgf's resources, so each key sends the pages before the edit again at
    // its new epoch, and the first of them that differs carries the key's timing; it went out
    // marked `settled`, with the pages so far as the count, before the key's `typesetting` (the
    // application's blink audit saw the page count flicker).
    const dir = path.join(REPO_ROOT, 'corpus/tikz');
    const t = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    let at = bytes(t.slice(0, t.indexOf('With a step of a twentieth')));
    const events: ScriptEvent[] = [{ type: 'settle' }, { wait: 300, type: 'view', file: 'main.tex', cursor: at }];
    for (let k = 0; k < 12; k++) {
      events.push({ wait: k === 0 ? 300 : 60 + ((k * 37) % 60), type: 'edit', file: 'main.tex', from: at, to: at, insert: 'abcde '[k % 6]! });
      at++;
      events.push({ wait: 0, type: 'view', file: 'main.tex', cursor: at });
    }
    events.push({ type: 'settle' });
    const statuses: Array<{ phase: string; total?: number; ms?: object }> = [];
    const r = await replay({ name: 'tikz typing', project: dir, main: 'main.tex', events }, '.', { ...OPTS, check: 'settled', onMessage: (m) => m.type === 'status' && statuses.push(m) });
    expect(r.failures).toEqual([]);
    expect(statuses.filter((m) => m.ms && 'keystrokeToPage' in m.ms).length).toBeGreaterThanOrEqual(10);
    expect(statuses.filter((m) => m.phase === 'settled' && m.total === undefined)).toEqual([]);
  });
});
