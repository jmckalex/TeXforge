/**
 * Line ends changed under a real engine (docs/05 §4.3), through the master oracle's replay: every
 * step and every settle compared with a clean run of the bytes as they then stand.
 *
 * Each script first types a character at the start of the line after the one whose end it
 * changes, so that the rerun takes an edit-point checkpoint just before that line's read (every
 * edit point taken: `editPointMs` 0), with the line before read to its end. It then changes that
 * line end in a few edits, settling after each. A restart from the checkpoint resumes at the
 * frontier the earlier read left; if the journal kept that read when its end moved, the engine
 * reads the rest of a CR LF as an empty line: a paragraph break the clean run has not.
 */
import { describe, expect, it } from 'vitest';
import { replay } from '../../src/conductor/oracle/replay.ts';
import type { ReplayOptions } from '../../src/conductor/oracle/replay.ts';
import type { ScriptEvent } from '../../src/conductor/oracle/script.ts';
import { findTree } from '../../src/host/tree.ts';

const tree = findTree();
const OPTS: ReplayOptions = { pollLimit: 5000, loopLimit: 2_000_000, conductor: { editPointMs: 0 } };

/** A short article, its lines ended by `eol`; `Hello there` and `world again` are one paragraph. */
function doc(eol: string): string {
  return [
    '\\documentclass{article}',
    '\\begin{document}',
    'Alpha beta gamma delta, a first paragraph to typeset before the one edited.',
    '',
    'Hello there',
    'world again, the same paragraph whose first line end is changed.',
    '',
    'Omega.',
    '\\end{document}',
    '',
  ].join(eol);
}

/** The byte offset just after `needle` (ASCII text). */
function after(text: string, needle: string): number {
  const i = text.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  return i + needle.length;
}

type Edit = [from: number, to: number, insert: string];

/**
 * Settle; type `X` at the start of the line after `Hello there` and settle; then each edit (offsets
 * relative to the end of `Hello there`, in the text as it then stands), settling after each.
 */
function script(eol: string, edits: Edit[]): ScriptEvent[] {
  const end = after(doc(eol), 'Hello there');
  const next = end + eol.length;
  const events: ScriptEvent[] = [{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: next, to: next, insert: 'X' }, { type: 'settle' }];
  for (const [from, to, insert] of edits) {
    events.push({ type: 'edit', file: 'main.tex', from: end + from, to: end + to, insert }, { type: 'settle' });
  }
  return events;
}

const CASES: Array<{ name: string; eol: string; edits: Edit[] }> = [
  // The scripted oracle's counterexample (seed -764090925), as two edits of one line end: an LF
  // replaced by a bare CR (same line, same frontier: the read stays), then an LF after that CR.
  { name: 'LF: replaced by a bare CR, then an LF put after the CR', eol: '\n', edits: [[0, 1, '\r'], [1, 1, '\n']] },
  { name: 'LF: a CR put before it, then taken away', eol: '\n', edits: [[0, 0, '\r'], [0, 1, '']] },
  // CR LF split across two edits and made again, both ways round.
  { name: 'CR LF: its LF deleted, then put back after the CR', eol: '\r\n', edits: [[1, 2, ''], [1, 1, '\n']] },
  { name: 'CR LF: its CR deleted, then put back before the LF', eol: '\r\n', edits: [[0, 1, ''], [0, 0, '\r']] },
  // The first case's pattern reached from a CR LF and from a bare CR: the line end made LF and the
  // line read again with it (its text changed), a character typed on the next line for a checkpoint
  // there, then the LF made a bare CR and an LF put after it.
  { name: 'CR LF: made LF, Y typed on the next line, the LF made a bare CR, then an LF put after it', eol: '\r\n', edits: [[0, 2, '\n'], [1, 1, 'Y'], [0, 1, '\r'], [1, 1, '\n']] },
  // A bare CR made CR LF and back, made LF and then CR LF, and the first case's pattern.
  { name: 'bare CR: an LF put after it, then taken away', eol: '\r', edits: [[1, 1, '\n'], [1, 2, '']] },
  { name: 'bare CR: replaced by an LF, then a CR put before the LF', eol: '\r', edits: [[0, 1, '\n'], [0, 0, '\r']] },
  { name: 'bare CR: made LF, the line retyped, Y typed on the next, the LF made a bare CR, then an LF put after it', eol: '\r', edits: [[0, 1, '\n'], [-1, 0, 'E'], [1, 1, 'Y'], [0, 1, '\r'], [1, 1, '\n']] },
];

describe.skipIf(!tree)('line ends changed edit by edit, under the master oracle (docs/05 §4.3)', () => {
  it.each(CASES)('$name', async ({ name, eol, edits }) => {
    const r = await replay({ name, project: { 'main.tex': doc(eol) }, main: 'main.tex', engine: 'pdflatex', events: script(eol, edits) }, '.', OPTS);
    expect(r.failures).toEqual([]);
    expect(r.checks.step).toBeGreaterThan(0);
    expect((r.counts.takes as Record<string, number>).edit).toBeGreaterThan(0);
  }, 120_000);
});
