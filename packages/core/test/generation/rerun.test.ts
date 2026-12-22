/**
 * docs/05 §6–7 and §9: the rerun loop terminates on scripted runs that converge, oscillate and
 * diverge; tools run when their fingerprint changes and their outputs go into the generation.
 */
import { describe, expect, it } from 'vitest';
import { Generation } from '../../src/generation/generation.ts';
import type { Tool, ToolContext } from '../../src/generation/tools.ts';
import { fingerprintOf, linesStartingWith, toolDiagnostic } from '../../src/generation/tools.ts';
import { enc } from '../vfs/support.ts';
import { Session } from './session.ts';

const doc = (...lines: string[]) => lines.join('\n') + '\n';

describe('the rerun loop (docs/05 §6)', () => {
  it('converges: cross-references are right after the second pass, and it settles', async () => {
    const s = new Session({ files: { 'main.tex': doc('\\begin', 'see page', '\\ref{x}', 'a', 'b', 'c', '\\label{x}', 'd') } });
    const d = await s.settle();
    expect(s.decisions.map((x) => x.kind)).toEqual(['rerun', 'settled']);
    expect(d).toMatchObject({ kind: 'settled', pass: 2 });
    // Six lines precede the label, three to a page: it is on page 3.
    expect(s.file('/p/doc.out')).toContain('ref 3');
    expect(s.genFile('/p/doc.aux')).toBe('\\newlabel{x}{3}\n');
    // The second pass restarted just before the aux was read, not from the beginning.
    const rerun = s.decisions[0]!;
    expect(rerun.kind === 'rerun' && rerun.changed).toEqual(['/p/doc.aux']);
  });

  it('converges in several passes when each pass changes what the next reads', async () => {
    const s = new Session({ files: { 'main.tex': doc('\\begin', '\\step{conv3}', 'text') } });
    const d = await s.settle();
    // Counts read: 0, 1, 2, 3 — the fourth pass writes what it read.
    expect(s.decisions.map((x) => x.kind)).toEqual(['rerun', 'rerun', 'rerun', 'settled']);
    expect(d).toMatchObject({ kind: 'settled', pass: 4 });
    expect(d.kind === 'settled' && d.unconverged).toBeUndefined();
    expect(s.file('/p/doc.out')).toContain('count 3');
  });

  it('oscillates: gives up after five passes and names the files that still differ', async () => {
    const s = new Session({ files: { 'main.tex': doc('\\begin', '\\step{osc}') } });
    const d = await s.settle();
    expect(s.decisions.map((x) => x.kind)).toEqual(['rerun', 'rerun', 'rerun', 'rerun', 'settled']);
    expect(d).toMatchObject({ kind: 'settled', pass: 5, unconverged: ['/p/doc.aux'] });
    // Passes read 0, 1, 0, 1, 0. The generation in force stays the one the last pass read, so the
    // pages match it.
    expect(s.genFile('/p/doc.aux')).toBe('\\newcount{0}\n');
    expect(s.file('/p/doc.out')).toContain('count 0');
  });

  it('diverges: gives up after five passes', async () => {
    const s = new Session({ files: { 'main.tex': doc('\\begin', '\\step{div}') } });
    const d = await s.settle();
    expect(s.decisions).toHaveLength(5);
    expect(d).toMatchObject({ kind: 'settled', pass: 5, unconverged: ['/p/doc.aux'] });
  });

  it('an edit resets the pass limit', async () => {
    const s = new Session({ files: { 'main.tex': doc('\\begin', '\\step{div}', 'x') } });
    await s.settle();
    expect(s.decisions).toHaveLength(5);
    // '\\begin\n' is 7 bytes, '\\step{div}\n' 11: the 'x' is byte 18.
    s.apply([{ file: 'main.tex', version: 1, edits: [{ from: 18, to: 19, insert: enc('y') }] }]);
    await s.settle();
    expect(s.decisions).toHaveLength(10);
    expect(s.decisions[9]).toMatchObject({ kind: 'settled', pass: 5 });
  });

  it('starts generation 0 from the cache, and settles at once when it is right', async () => {
    const first = new Session({ files: { 'main.tex': doc('\\begin', '\\ref{x}', '\\label{x}') } });
    await first.settle();
    const cached = Generation.from(first.vfs.generation.entries());
    const s = new Session({ files: { 'main.tex': doc('\\begin', '\\ref{x}', '\\label{x}') }, generation: cached });
    await s.settle();
    expect(s.decisions.map((x) => x.kind)).toEqual(['settled']);
    expect(s.file('/p/doc.out')).toBe(first.file('/p/doc.out'));
  });

  it('a settled run’s outputs become the generation (one clean pass reproduces them)', async () => {
    const s = new Session({ files: { 'main.tex': doc('\\begin', '\\ref{x}', 'a', 'b', '\\label{x}') } });
    await s.settle();
    expect(s.genFile('/p/doc.out')).toBe(s.file('/p/doc.out'));
    const again = new Session({ files: { 'main.tex': doc('\\begin', '\\ref{x}', 'a', 'b', '\\label{x}') }, generation: s.vfs.generation });
    again.runToEnd();
    expect(again.file('/p/doc.out')).toBe(s.genFile('/p/doc.out'));
    expect(again.file('/p/doc.aux')).toBe(s.genFile('/p/doc.aux'));
  });
});

/** A BibTeX stand-in: `\citation` and `\bibdata` lines of the aux plus the .bib, latexmk-style. */
function fakeBibtex(log: string[]): Tool {
  const read = (ctx: ToolContext) => {
    const aux = ctx.read('/p/doc.aux');
    const lines = linesStartingWith(aux, ['\\citation{', '\\bibdata{']);
    const data = lines.find((l) => l.startsWith('\\bibdata{'));
    const bib = data ? ctx.read(`/p/${/\{([^}]*)\}/.exec(data)![1]}.bib`) : null;
    return { lines, data, bib };
  };
  return {
    name: 'bibtex',
    fingerprint(ctx) {
      const { lines, data, bib } = read(ctx);
      return data ? fingerprintOf(...lines, bib) : null;
    },
    run(ctx) {
      log.push('bibtex');
      const { lines, bib } = read(ctx);
      const known = new TextDecoder().decode(bib ?? new Uint8Array()).split('\n').filter(Boolean);
      const cited = [...new Set(lines.filter((l) => l.startsWith('\\citation{')).map((l) => /\{([^}]*)\}/.exec(l)![1]!))];
      const items = cited.filter((k) => known.includes(k)).map((k, i) => `\\bibitem{${k}}{${i + 1}}`);
      return { outputs: { '/p/doc.bbl': enc(items.join('\n') + '\n'), '/p/doc.blg': enc(`${items.length} items\n`) } };
    },
  };
}

describe('tools between passes (docs/05 §7)', () => {
  const main = doc('\\begin', 'As shown in', '\\cite{knuth}', 'a', 'b', '\\label{x}', '\\bibliography{refs}');

  it('BibTeX runs when the citations change, and citations are right at settled', async () => {
    const log: string[] = [];
    const s = new Session({ files: { 'main.tex': main, 'refs.bib': 'knuth\nlamport\n' }, tools: [fakeBibtex(log)] });
    const d = await s.settle();
    // Pass 1 writes the citation; BibTeX makes the .bbl; pass 2 reads it and writes \bibcite;
    // pass 3 reads the \bibcite and is right.
    expect(s.decisions.map((x) => [x.kind, x.tools])).toEqual([
      ['rerun', ['bibtex']],
      ['rerun', []],
      ['settled', []],
    ]);
    expect(d.kind).toBe('settled');
    expect(s.file('/p/doc.out')).toContain('cite 1');
    expect(s.genFile('/p/doc.bbl')).toBe('\\bibitem{knuth}{1}\n');
    expect(log).toEqual(['bibtex']);
  });

  it('a moved label does not rerun BibTeX; a new citation does; so does an edit to the .bib', async () => {
    const log: string[] = [];
    const s = new Session({ files: { 'main.tex': main, 'refs.bib': 'knuth\n' }, tools: [fakeBibtex(log)] });
    await s.settle();
    expect(log).toHaveLength(1);
    // Move the label to another page: the aux changes, the citation lines do not.
    s.apply([{ file: 'main.tex', version: 1, edits: [{ from: 0, to: 0, insert: enc('x\ny\nz\n') }] }]);
    await s.settle();
    expect(log).toHaveLength(1);
    // A new citation, after \begin (bytes 6–13 now) where the aux is open.
    s.apply([{ file: 'main.tex', version: 2, edits: [{ from: 13, to: 13, insert: enc('\\cite{lamport}\n') }] }]);
    await s.settle();
    expect(log).toHaveLength(2);
    expect(s.file('/p/doc.out')).toContain('cite ?');
    // The .bib is read only by the tool: the engine's journal is untouched, but the next
    // finishRun (called again after a change that invalidated nothing) reruns BibTeX.
    expect(s.apply([{ file: 'refs.bib', version: 1, text: enc('knuth\nlamport\n') }])).toBeNull();
    const d = await s.finish();
    expect(d).toMatchObject({ kind: 'rerun', tools: ['bibtex'], changed: ['/p/doc.bbl'] });
    await s.settle();
    expect(s.file('/p/doc.out')).toMatch(/cite 2/);
    expect(log).toHaveLength(3);
  });

  it('a committed .bbl is read from the project until a tool produces one', async () => {
    const files = { 'main.tex': doc('\\begin', '\\bibliography{refs}'), 'doc.bbl': '\\bibitem{old}{9}\n' };
    const plain = new Session({ files });
    await plain.settle();
    expect(plain.file('/p/doc.out')).toContain('[9] old');
    const withTool = new Session({ files: { ...files, 'refs.bib': '' }, tools: [fakeBibtex([])] });
    await withTool.settle();
    expect(withTool.file('/p/doc.out')).not.toContain('old');
  });
});

describe('which tool wrote a generated file, and whether it is up to date (outputState)', () => {
  const main = doc('\\begin', 'As shown in', '\\cite{knuth}', 'a', 'b', '\\label{x}', '\\bibliography{refs}');

  /** fakeBibtex, but its .bbl is not taken while `drop` holds (BibTeX without its .bib keeps the old one). */
  function droppingBibtex(drop: { on: boolean }): Tool {
    const t = fakeBibtex([]);
    return {
      ...t,
      async run(ctx) {
        const r = await t.run(ctx);
        if (!drop.on) return r;
        const { '/p/doc.bbl': _bbl, ...rest } = r.outputs as Record<string, Uint8Array | null>;
        return { outputs: rest };
      },
    };
  }

  it('a .bbl BibTeX wrote from the citations as they are is current; a new citation makes it stale until BibTeX runs', async () => {
    const s = new Session({ files: { 'main.tex': main, 'refs.bib': 'knuth\nlamport\n' }, tools: [fakeBibtex([])] });
    await s.settle();
    expect(s.host.rerun.outputState('/p/doc.bbl')).toEqual({ tool: 'bibtex', current: true });
    // the engine's own outputs and project files are no tool's
    expect(s.host.rerun.outputState('/p/doc.aux')).toBeNull();
    expect(s.host.rerun.outputState('/p/refs.bib')).toBeNull();
    // A new citation: the run writes it, and until the loop has run BibTeX on it the .bbl is stale.
    s.apply([{ file: 'main.tex', version: 1, edits: [{ from: 7, to: 7, insert: enc('\\cite{lamport}\n') }] }]);
    s.runToEnd();
    s.vfs.promote(s.vfs.generation.withChanges(s.vfs.overlayOutputs()));
    expect(s.host.rerun.outputState('/p/doc.bbl')).toEqual({ tool: 'bibtex', current: false });
    await s.settle();
    expect(s.host.rerun.outputState('/p/doc.bbl')).toEqual({ tool: 'bibtex', current: true });
    expect(s.genFile('/p/doc.bbl')).toContain('lamport');
  });

  it('a .bbl kept because BibTeX\'s last run did not give one (its .bib missing) is not current', async () => {
    const drop = { on: false };
    const s = new Session({ files: { 'main.tex': main, 'refs.bib': 'knuth\n' }, tools: [droppingBibtex(drop)] });
    await s.settle();
    expect(s.host.rerun.outputState('/p/doc.bbl')?.current).toBe(true);
    drop.on = true;
    s.apply([{ file: 'refs.bib', version: 1, text: enc('knuth\nlamport\n') }]);
    await s.settle();
    // BibTeX ran on the new .bib, but its .bbl was not taken: the old one is in force, and stale.
    expect(s.genFile('/p/doc.bbl')).toBe('\\bibitem{knuth}{1}\n');
    expect(s.host.rerun.outputState('/p/doc.bbl')).toEqual({ tool: 'bibtex', current: false });
  });

  it('a run that writes the .bbl as it was (left out of its outputs, named unchanged) keeps it current', async () => {
    const t = fakeBibtex([]);
    let runs = 0;
    const quiet: Tool = {
      ...t,
      async run(ctx) {
        const r = await t.run(ctx);
        // the second run's .bbl is the first's: a real tool leaves it out (texdist's biblify.ts)
        if (++runs === 1) return r;
        const { '/p/doc.bbl': _bbl, ...rest } = r.outputs as Record<string, Uint8Array | null>;
        return { outputs: rest, unchanged: ['/p/doc.bbl'] };
      },
    };
    const s = new Session({ files: { 'main.tex': main, 'refs.bib': 'knuth\n' }, tools: [quiet] });
    await s.settle();
    // the .bib changes but not what it gives: BibTeX runs again and writes the same .bbl
    s.apply([{ file: 'refs.bib', version: 1, text: enc('knuth\nother\n') }]);
    await s.settle();
    expect(runs).toBe(2);
    expect(s.host.rerun.outputState('/p/doc.bbl')).toEqual({ tool: 'bibtex', current: true });
  });

  it('kept across save and restore (an abandoned pass), and empty in a save made before it was kept', async () => {
    const s = new Session({ files: { 'main.tex': main, 'refs.bib': 'knuth\n' }, tools: [fakeBibtex([])] });
    await s.settle();
    const saved = s.host.rerun.save();
    s.host.rerun.restore({ ...saved, made: undefined });
    expect(s.host.rerun.outputState('/p/doc.bbl')).toBeNull();
    s.host.rerun.restore(saved);
    expect(s.host.rerun.outputState('/p/doc.bbl')?.current).toBe(true);
  });
});

describe('what a tool is given (integration)', () => {
  it('the finished run\'s transcript, which is not in the generation (imakeidx names its indexes there)', async () => {
    const { RerunLoop } = await import('../../src/generation/rerun.ts');
    const seen: Array<string | null> = [];
    const tool: Tool = {
      name: 'probe',
      fingerprint(ctx) {
        seen.push(ctx.log ? new TextDecoder().decode(ctx.log) : null);
        return null;
      },
      run: () => ({ outputs: {} }),
    };
    const host = {
      generation: Generation.empty(),
      editCount: 0,
      jobname: 'doc',
      overlayOutputs: () => [] as Array<[string, Uint8Array | null]>,
      view: () => ({ read: () => null, kind: () => null, list: () => null }),
      generationInvalidation: () => null,
      promote: () => null,
      overlayFile: (p: string) => (p === '/p/doc.log' ? enc('Writing index file names.idx\n') : null),
    };
    expect(await new RerunLoop(host, { tools: [tool] }).finishRun()).toMatchObject({ kind: 'settled', tools: [] });
    expect(seen).toEqual(['Writing index file names.idx\n']);
    const { overlayFile: _, ...noLog } = host;
    await new RerunLoop(noLog, { tools: [tool] }).finishRun();
    expect(seen.at(-1)).toBeNull();
  });
});

describe('tool diagnostics reach the session (session beta)', () => {
  it('text with a severity prefix, or structured; anything else is info', () => {
    expect(toolDiagnostic('error: no database')).toEqual({ severity: 'error', message: 'no database' });
    expect(toolDiagnostic('warning:  empty')).toEqual({ severity: 'warning', message: 'empty' });
    expect(toolDiagnostic('just words')).toEqual({ severity: 'info', message: 'just words' });
    const d = { severity: 'warning' as const, message: 'needs biber', needs: 'native-programs' as const };
    expect(toolDiagnostic(d)).toBe(d);
  });

  it('each run reports its tool\'s messages; a tool that stops applying reports none (clearing them)', async () => {
    let applies = true;
    const tool: Tool = {
      name: 'fake',
      fingerprint: (ctx) => (applies ? fingerprintOf(ctx.read('/p/main.tex')) : null),
      run: () => ({ outputs: {}, diagnostics: ['warning: something', { severity: 'warning', message: 'needs it', needs: 'native-programs' }] }),
    };
    const s = new Session({ files: { 'main.tex': doc('\\begin', 'a') }, tools: [tool] });
    const d = await s.settle();
    const first = s.decisions[0]!;
    expect(first.reports).toEqual([{ tool: 'fake', diagnostics: [{ severity: 'warning', message: 'something' }, { severity: 'warning', message: 'needs it', needs: 'native-programs' }] }]);
    expect(first.diagnostics).toEqual(['fake: warning: something', 'fake: warning: needs it']);
    expect(d.kind).toBe('settled');
    applies = false;
    s.apply([{ file: 'main.tex', version: 1, edits: [{ from: 0, to: 0, insert: enc('x\n') }] }]);
    await s.settle();
    expect(s.decisions.flatMap((x) => x.reports).at(-1)).toEqual({ tool: 'fake', diagnostics: [] });
  });
});
