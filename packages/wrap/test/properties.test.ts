// The properties of docs/09-editor.md §5 on generated text: token equivalence for every
// operation, idempotence of formatting, locality of the incremental re-fill.
//
//   npx vitest run packages/wrap/test/properties.test.ts          # a few hundred cases each
//   WRAP_RUNS=100000 npx vitest run packages/wrap/test/properties.test.ts

import { describe, it, vi } from 'vitest';
import fc from 'fast-check';
import {
  applyChanges, formatChanges, formatParagraph, formatRange, formatText, rewrapAfterEdit, tokenDifference, unwrap, unwrapSettings,
  Wrapper, type Change, type WrapSettings,
} from '../src/index.ts';
import { doc, settingsArb } from './gen.ts';

const RUNS = Number(process.env['WRAP_RUNS'] ?? 300);
const SEED = process.env['WRAP_SEED'] !== undefined ? Number(process.env['WRAP_SEED']) : undefined;
// a property at 100,000 cases runs for minutes on a loaded machine
vi.setConfig({ testTimeout: Math.max(60_000, RUNS * 4) });
const params = (n = RUNS): fc.Parameters<unknown> => ({ numRuns: n, seed: SEED, endOnFailure: false });

function assertEquivalent(before: string, after: string, settings: Partial<WrapSettings>, what: string): void {
  const d = tokenDifference(before, after, settings);
  if (d) {
    throw new Error(`${what}: tokens differ at ${d.index}\n${d.context}\n--- before\n${before}\n--- after\n${after}`);
  }
}

/** The words of a text, ignoring the `%` that begins a comment line. */
function words(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^[ \t]*%+/.exec(line);
    for (const w of (m ? line.slice(m[0].length) : line).split(/[ \t]+/)) if (w !== '') out.push(w);
  }
  return out;
}

/** The lines of `text` that the changes touch. */
function touchedLines(text: string, changes: readonly Change[]): Set<number> {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = (o: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= o) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const out = new Set<number>();
  for (const c of changes) for (let x = lineOf(c.from); x <= lineOf(c.to); x++) out.add(x);
  return out;
}

/**
 * The edit kept the structure the wrapper sees outside the edited line: the same lines, of
 * the same kinds and levels, the edited line in a balanced block before and after, whose
 * first line is indented the same, and every gap off the edited line with the same flags
 * (a line-leading command, for one, protects the gaps after it). Then the block was
 * formatted before the edit, and the incremental re-fill must equal a full one.
 */
function sameStructure(x0: string, y: string, editLine: number, settings: Partial<WrapSettings>): boolean {
  const a = new Wrapper(x0, settings);
  const b = new Wrapper(y, settings);
  if (!a.active || !b.active || a.sc.lines.length !== b.sc.lines.length) return false;
  for (let i = 0; i < a.sc.lines.length; i++) {
    const p = a.sc.lines[i]!;
    const q = b.sc.lines[i]!;
    if (p.kind !== q.kind || p.level !== q.level || p.block !== q.block) return false;
  }
  const blk = b.sc.lines[editLine]!.block;
  if (blk < 0) return false;
  const ma = a.model(blk);
  const mb = b.model(blk);
  // with indent = 0 the first line's indentation is copied to the others: part of the structure
  if (!ma.balanced || !mb.balanced || ma.existingIndent !== mb.existingIndent) return false;
  const delta = y.length - x0.length;
  const line = b.sc.lines[editLine]!;
  const flags = (g: (typeof ma.gaps)[number]): string =>
    `${g.canBreak} ${g.forced} ${g.keepTrailing} ${g.nl >= 0} ${g.sentenceEnd} ${g.startsSentence}`;
  const before = new Map(ma.gaps.map((g) => [g.s, flags(g)]));
  for (const g of mb.gaps) {
    if (g.s < line.start && before.get(g.s) !== flags(g)) return false;
    if (g.s >= line.end && before.get(g.s - delta) !== flags(g)) return false;
  }
  return true;
}

/** Was the offset `pos` of the formatted text `x0` in a balanced (so filled) block? */
function filledBefore(x0: string, pos: number, settings: Partial<WrapSettings>): boolean {
  const w = new Wrapper(x0, settings);
  if (!w.active) return false;
  const blk = w.sc.lines[w.lineOf(pos)]!.block;
  return blk >= 0 && w.model(blk).balanced;
}

const lineIndex = (text: string, offset: number): number => text.slice(0, offset).split('\n').length - 1;

for (const mode of ['fill', 'sentence'] as const) {
  describe(`${mode} mode`, () => {
    it('formats to an equivalent text, idempotently, keeping every word', () => {
      fc.assert(fc.property(doc, settingsArb, (text, s) => {
        const settings = { ...s, mode };
        const once = formatText(text, settings);
        assertEquivalent(text, once, settings, 'format');
        const twice = formatText(once, settings);
        if (twice !== once) throw new Error(`not idempotent\n--- input\n${text}\n--- once\n${once}\n--- twice\n${twice}`);
        if (words(once).join('\u0001') !== words(text).join('\u0001')) throw new Error(`words changed\n${text}\n---\n${once}`);
      }), params());
    });

    it('formats a selection without touching lines outside it', () => {
      fc.assert(fc.property(doc, settingsArb, fc.nat(), fc.nat(), (text, s, a, b) => {
        const settings = { ...s, mode };
        const from = a % (text.length + 1);
        const to = Math.min(text.length, from + (b % 400));
        const changes = formatRange(text, from, to, settings);
        const after = applyChanges(text, changes);
        assertEquivalent(text, after, settings, 'range');
        const first = lineIndex(text, from);
        const last = lineIndex(text, to);
        for (const x of touchedLines(text, changes)) {
          if (x < first || x > last) throw new Error(`line ${x} outside ${first}..${last} changed\n${text}\n---\n${after}`);
        }
      }), params(Math.ceil(RUNS / 2)));
    });
  });
}

const insertions = ['x', 'word', 'longerwordhere', 'e.g.', '. Then', ' ', 'a b', '{', '}', '$', '%', '\\', '\\\\', 'ß漢', '\t'];

describe('fill mode, as you type', () => {
  it('re-fills locally: equivalent, nothing above the line before the edit, a subset of a full re-fill', () => {
    fc.assert(fc.property(doc, settingsArb, fc.nat(), fc.constantFrom(...insertions), fc.integer({ min: -12, max: 12 }),
      (text, s, p, ins, del) => {
        const settings = { ...s, mode: 'fill' as const };
        const x0 = formatText(text, settings);
        const pos = p % (x0.length + 1);
        let y: string;
        let edit: Parameters<typeof rewrapAfterEdit>[1];
        if (del <= 0 && pos - del <= x0.length && del !== 0) {
          y = x0.slice(0, pos) + x0.slice(pos - del);
          edit = { ranges: [{ from: pos, to: pos }], kind: 'delete', cursor: -1 };
        } else {
          y = x0.slice(0, pos) + ins + x0.slice(pos);
          edit = { ranges: [{ from: pos, to: pos + ins.length }], kind: 'type', cursor: -1 };
        }
        const inc = rewrapAfterEdit(y, edit, settings);
        const yi = applyChanges(y, inc);
        assertEquivalent(y, yi, settings, 'incremental');
        const editLine = lineIndex(y, pos);
        const incLines = touchedLines(y, inc);
        for (const x of incLines) {
          if (x < editLine - 1) throw new Error(`line ${x} above the edit (line ${editLine}) changed\n--- y\n${y}\n--- after\n${yi}`);
        }
        // Against a full re-fill of the paragraph the edit is in (docs/09-editor.md §5,
        // Locality), for an edit in a filled block: one that was balanced, so formatted,
        // before the edit. The incremental re-fill changes only lines the full one does;
        // where the edit leaves the structure alone, the two agree exactly. (In a block that
        // was never filled the incremental re-fill starts one line above the edit by
        // design, and need not line up with a re-fill from the block's first line.)
        if (!filledBefore(x0, pos, settings)) return;
        const full = formatParagraph(y, pos, settings);
        const fullLines = touchedLines(y, full);
        const yf = applyChanges(y, full);
        const stable = sameStructure(x0, y, editLine, settings) && [...fullLines].every((x) => x >= editLine - 1);
        if (stable && yi !== yf) {
          throw new Error(`incremental and full re-fill differ\n--- y\n${y}\n--- incremental\n${yi}\n--- full\n${yf}`);
        }
        for (const x of incLines) {
          if (!fullLines.has(x)) {
            throw new Error(`line ${x} changed by the incremental re-fill but not by a full one\n--- y\n${y}\n--- incremental\n${yi}\n--- full\n${yf}`);
          }
        }
      }), params());
  });

  it('with the cursor rule: equivalent, local, and stable once the cursor leaves', () => {
    fc.assert(fc.property(doc, settingsArb, fc.nat(), fc.constantFrom(...insertions), (text, s, p, ins) => {
      const settings = { ...s, mode: 'fill' as const };
      const x0 = formatText(text, settings);
      const pos = p % (x0.length + 1);
      const y = x0.slice(0, pos) + ins + x0.slice(pos);
      const inc = rewrapAfterEdit(y, { ranges: [{ from: pos, to: pos + ins.length }], kind: 'type' }, settings);
      const yi = applyChanges(y, inc);
      assertEquivalent(y, yi, settings, 'incremental with cursor');
      const editLine = lineIndex(y, pos);
      for (const x of touchedLines(y, inc)) {
        if (x < editLine - 1) throw new Error(`line ${x} above the edit (line ${editLine}) changed\n--- y\n${y}\n--- after\n${yi}`);
      }
      const again = formatText(yi, settings);
      assertEquivalent(yi, again, settings, 'format after typing');
    }), params());
  });
});

describe('sentence mode, as you type', () => {
  it('breaks only on the line typed on, equivalently', () => {
    fc.assert(fc.property(doc, settingsArb, fc.nat(), fc.constantFrom('T', 'a', ' ', '$', '\\', '(', '1', 'x'),
      (text, s, p, ch) => {
        const settings = { ...s, mode: 'sentence' as const };
        const x0 = formatText(text, settings);
        const pos = p % (x0.length + 1);
        const y = x0.slice(0, pos) + ch + x0.slice(pos);
        const inc = rewrapAfterEdit(y, { ranges: [{ from: pos, to: pos + 1 }], kind: 'type' }, settings);
        const yi = applyChanges(y, inc);
        assertEquivalent(y, yi, settings, 'sentence typing');
        const editLine = lineIndex(y, pos);
        for (const x of touchedLines(y, inc)) {
          if (x !== editLine) throw new Error(`line ${x} changed, typed on ${editLine}\n--- y\n${y}\n--- after\n${yi}`);
        }
      }), params());
  });
});

describe('whole-file changes', () => {
  it('are sorted and do not overlap', () => {
    fc.assert(fc.property(doc, settingsArb, fc.constantFrom('fill', 'sentence') as fc.Arbitrary<'fill' | 'sentence'>, (text, s, mode) => {
      const changes = formatChanges(text, { ...s, mode });
      for (let i = 1; i < changes.length; i++) {
        if (changes[i]!.from < changes[i - 1]!.to) throw new Error('overlap');
      }
    }), params(Math.ceil(RUNS / 4)));
  });
});

describe('unwrapping (Unwrap Paragraphs)', () => {
  it('is never refused by the oracle, is idempotent, keeps every word, and joins every line a fill with a wide column joins', () => {
    fc.assert(fc.property(doc, settingsArb, (text, s) => {
      const r = unwrap(text, null, s);
      if (r.refused?.kind === 'oracle') throw new Error(`refused\n${r.refused.difference.context}\n--- input\n${text}`);
      if (r.refused) return;
      const once = applyChanges(text, r.changes);
      assertEquivalent(text, once, unwrapSettings(s), 'unwrap');
      // idempotent where a fill is: a fill that is not (a caption whose optional argument goes over
      // two lines inside an item, found 2026-12-19, an open fill bug) is not unwrap's to mend
      const wideFill = formatText(text, unwrapSettings(s));
      const again = unwrap(once, null, s);
      if (again.changes.length > 0 && formatText(wideFill, unwrapSettings(s)) === wideFill) {
        throw new Error(`not idempotent\n--- input\n${text}\n--- once\n${once}`);
      }
      if (words(once).join('\u0001') !== words(text).join('\u0001')) throw new Error(`words changed\n${text}\n---\n${once}`);
      // a fill to any column of the unwrapped text has no more lines than one of the original
      const wide = { ...s, mode: 'fill' as const, column: 200 };
      if (formatText(once, wide).split('\n').length > formatText(text, wide).split('\n').length) {
        throw new Error(`unwrapped text fills to more lines\n--- input\n${text}\n--- once\n${once}`);
      }
    }), params());
  });

  it('on a selection or a paragraph is equivalent and touches no line outside it', () => {
    fc.assert(fc.property(doc, settingsArb, fc.nat(), fc.nat(), (text, s, i, j) => {
      const a = i % (text.length + 1);
      const b = j % (text.length + 1);
      for (const range of [{ from: Math.min(a, b), to: Math.max(a, b) }, { from: a, to: a }]) {
        const r = unwrap(text, [range], s);
        if (r.refused?.kind === 'oracle') throw new Error(`refused\n${r.refused.difference.context}\n--- input\n${text}`);
        if (r.refused) continue;
        assertEquivalent(text, applyChanges(text, r.changes), unwrapSettings(s), 'unwrap a range');
        if (range.from === range.to) continue;
        const first = lineIndex(text, range.from);
        let last = lineIndex(text, range.to);
        if (last > first && text[range.to - 1] === '\n') last--;
        for (const x of touchedLines(text, r.changes)) {
          if (x < first || x > last) throw new Error(`line ${x} outside ${first}-${last} changed\n${text}`);
        }
      }
    }), params(Math.ceil(RUNS / 2)));
  });
});
