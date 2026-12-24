/**
 * The master oracle (docs/12 §2) in miniature, with the scripted engine of minitex.ts instead of
 * TeX: random edits, file creations and deletions and clock changes arrive at random moments of a
 * run; the session rolls back to the latest valid checkpoint (checkpoints at random spacing) and
 * follows the rerun loop.
 *
 * Step: whenever a run reaches its end, its output, its aux and its journal equal those of a
 * clean run from scratch in the same world with the same generation.
 * Settled: when the session settles, its output and its generation equal those of a clean
 * session from no generated files, run until it settles.
 *
 * This is what validity (docs/05 §4.1) is for: a checkpoint the journal calls valid is exactly the
 * state a clean run would have reached.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Generation } from '../../src/generation/generation.ts';
import { fromBin, journalProjection, RUNS } from '../vfs/support.ts';
import { Session } from './session.ts';

const TOKENS = [
  'x', 'y z', ' ', '\n', '\n', '\r\n', '\r', '\\input{a}\n', '\\input{b}\n', '\\input{c}\n', '\\label{p}\n',
  '\\label{q}\n', '\\ref{p}\n', '\\ref{q}\n', '\\size{a.tex}\n', '\\exists{c.tex}\n', '\\today\n', '\\ls\n',
  '\\bin{b.tex}\n', '\\begin\n',
];
const chunk = fc.array(fc.constantFrom(...TOKENS), { maxLength: 6 }).map((a) => a.join(''));
const FILES = ['main.tex', 'a.tex', 'b.tex', 'c.tex'];

type Action =
  | { after: number; kind: 'edit'; file: string; frac: number; del: number; insert: string }
  | { after: number; kind: 'delete'; file: string }
  | { after: number; kind: 'clock'; t: number };

const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 8, arbitrary: fc.record({ after: fc.nat(12), kind: fc.constant('edit' as const), file: fc.constantFrom(...FILES), frac: fc.double({ min: 0, max: 1, noNaN: true }), del: fc.nat(8), insert: chunk }) },
  { weight: 1, arbitrary: fc.record({ after: fc.nat(12), kind: fc.constant('delete' as const), file: fc.constantFrom('a.tex', 'b.tex', 'c.tex') }) },
  { weight: 1, arbitrary: fc.record({ after: fc.nat(12), kind: fc.constant('clock' as const), t: fc.constantFrom(86_400, 172_800) }) },
);

const worldArb = fc.record({
  main: fc.array(fc.constantFrom(...TOKENS), { maxLength: 12 }).map((a) => '\\begin\n' + a.join('')),
  a: chunk,
  b: chunk,
});

/** Small deterministic generator for checkpoint spacing. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cleanRun(files: Record<string, string>, clock: number, generation: Generation) {
  const c = new Session({ files, clock, generation });
  c.runToEnd();
  return c;
}

type World = { main: string; a: string; b: string };

/**
 * One case of the property: run the session through `actions` in world `w`, checkpoints spaced by
 * `seed` and `density`, checking every finished run against a clean one and the settled session
 * against a clean session.
 */
async function oracleCase(w: World, actions: Action[], seed: number, density: number): Promise<void> {
  const files: Record<string, string> = { 'main.tex': w.main, 'a.tex': w.a, 'b.tex': w.b, 'doc.aux': '\\newlabel{p}{99}\n' };
  let clock = 0;
  const versions: Record<string, number> = {};
  const r = rng(seed);
  const s = new Session({ files: { ...files }, clock, checkpointWhen: () => r() < density });

  const act = (a: Action) => {
    if (a.kind === 'clock') {
      clock = a.t;
      s.setClock(clock);
      return;
    }
    const version = (versions[a.file] = (versions[a.file] ?? 0) + 1);
    const old = files[a.file];
    if (a.kind === 'delete') {
      if (old === undefined) return;
      delete files[a.file];
      s.apply([{ file: a.file, version, deleted: true }]);
    } else if (old === undefined) {
      files[a.file] = a.insert;
      s.apply([{ file: a.file, version, text: fromBin(a.insert) }]);
    } else {
      const from = Math.floor(a.frac * (old.length + 0.999));
      const to = Math.min(old.length, from + a.del);
      files[a.file] = old.slice(0, from) + a.insert + old.slice(to);
      s.apply([{ file: a.file, version, edits: [{ from, to, insert: fromBin(a.insert) }] }]);
    }
  };

  let next = 0;
  let steps = 0;
  for (let guard = 0; guard < 100_000; guard++) {
    const a = actions[next];
    if (a && (steps >= a.after || s.engine.state.done)) {
      act(a);
      next++;
      steps = 0;
      continue;
    }
    if (s.step()) {
      steps++;
      continue;
    }
    // Step: the finished run equals a clean run in this world with this generation.
    const c = cleanRun({ ...files }, clock, s.vfs.generation);
    expect(s.file('/p/doc.out')).toBe(c.file('/p/doc.out'));
    expect(s.file('/p/doc.aux')).toBe(c.file('/p/doc.aux'));
    expect(journalProjection(s.vfs)).toEqual(journalProjection(c.vfs));
    if (next < actions.length) continue;
    const d = await s.finish();
    if (d.kind === 'settled') {
      expect(d.unconverged).toBeUndefined();
      break;
    }
  }
  expect(s.decisions.at(-1)?.kind).toBe('settled');
  // Settled: equal to a clean session from no generated files.
  const clean = new Session({ files: { ...files }, clock });
  await clean.settle();
  expect(s.file('/p/doc.out')).toBe(clean.file('/p/doc.out'));
  const gen = (x: Session) => x.vfs.generation.entries().map(([p, b]) => [p, new TextDecoder().decode(b)]).sort();
  expect(gen(s)).toEqual(gen(clean));
}

describe('the master oracle, with a scripted engine (docs/12 §2)', () => {
  it('step and settled: the incremental session equals clean runs', async () => {
    await fc.assert(
      fc.asyncProperty(worldArb, fc.array(actionArb, { maxLength: 12 }), fc.integer(), fc.double({ min: 0.05, max: 1, noNaN: true }), oracleCase),
      { numRuns: RUNS },
    );
  });

  /** An edit's `frac` that puts it at `offset` of a file of `length` bytes. */
  const at = (offset: number, length: number) => (offset + 0.5) / (length + 0.999);
  const edit = (after: number, file: string, frac: number, del: number, insert: string): Action => ({ after, kind: 'edit', file, frac, del, insert });

  // A line read with an LF that an edit turns into a bare CR in place is still answered the same
  // (same bytes, same frontier), but from then on it also depends on the byte after the CR: an LF
  // put there later makes the line end one byte further on.
  it.each<{ name: string; w: World; actions: Action[]; seed: number; density: number }>([
    {
      name: 'the counterexample of seed -764090925: an LF that became a bare CR, then an LF after it',
      w: { main: '\\begin\n', a: '', b: '' },
      actions: [edit(0, 'main.tex', 0, 0, '\n'), edit(2, 'main.tex', 0, 0, '\rx'), edit(0, 'main.tex', 0, 0, '\r\n')],
      seed: 0,
      density: 0.05,
    },
    {
      // '\begin\nab\ncd\n': read up to 'ab', replace its LF (offset 9) by CR, then put an LF after the CR.
      name: 'CR LF made by two edits: an LF after a CR that replaced an LF',
      w: { main: '\\begin\nab\ncd\n', a: '', b: '' },
      actions: [edit(3, 'main.tex', at(9, 13), 1, '\r'), edit(0, 'main.tex', at(10, 13), 0, '\n')],
      seed: 1,
      density: 1,
    },
    {
      // '\begin\nab\rcd\n': read up to 'ab', replace its CR (offset 9) by LF, then put a CR before the LF.
      name: 'CR LF made by two edits: a CR before an LF that replaced a CR',
      w: { main: '\\begin\nab\rcd\n', a: '', b: '' },
      actions: [edit(3, 'main.tex', at(9, 13), 1, '\n'), edit(0, 'main.tex', at(9, 13), 0, '\r')],
      seed: 1,
      density: 1,
    },
    {
      // Both in one document: '\begin\nab\ncd\nef\rgh\n', the second pair once 'ef' has been read.
      name: 'CR LF made by two edits, both ways, in one document',
      w: { main: '\\begin\nab\ncd\nef\rgh\n', a: '', b: '' },
      actions: [edit(3, 'main.tex', at(9, 19), 1, '\r'), edit(0, 'main.tex', at(10, 19), 0, '\n'), edit(3, 'main.tex', at(16, 20), 1, '\n'), edit(0, 'main.tex', at(16, 20), 0, '\r')],
      seed: 2,
      density: 1,
    },
  ])('regression: $name', async ({ w, actions, seed, density }) => {
    await oracleCase(w, actions, seed, density);
  });
});
