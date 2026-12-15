/**
 * The terminal line begun at a checkpoint (Engine.hostState().terminal): Emscripten keeps the bytes
 * of a line not yet ended in its TTY objects, outside linear memory, so a checkpoint must carry
 * them. Restored into a fresh instance, the first line printed is the whole line a clean run
 * prints, not its end only; restored in place, nothing of the abandoned timeline is left in it.
 */
import { describe, expect, test } from 'vitest';
import { checkpoint, haveEngine, haveReference, latexArgs, newEngine, newFs, restore, runToEnd, runToPage } from './helpers.ts';

const DOC = '\\documentclass{article}\n\\begin{document}\nA\\newpage B\\newpage C\\newpage D\\newpage E\n\\end{document}\n';

describe.skipIf(!haveEngine || !haveReference)('the terminal across a checkpoint', () => {
  test('the line begun is carried by hostState and put back by setHostState', async () => {
    const files = { 'doc.tex': DOC };
    const clean = await newEngine(newFs(files));
    clean.boot(latexArgs());
    runToEnd(clean);
    clean.finish();
    // LaTeX puts each page's number on a line of its own: "[2]" is ended only when "[3" begins.
    const at = clean.terminal.indexOf('[2]');
    expect(at).toBeGreaterThan(0);
    const rest = clean.terminal.slice(at);

    const dfs = newFs(files);
    const e = await newEngine(dfs);
    e.boot(latexArgs());
    expect(runToPage(e, 2)).toBe('yield');
    const cp = checkpoint(e, dfs);
    const begun = new TextDecoder().decode(new Uint8Array(cp.host.terminal![0]!));
    expect(begun).toBe('[2]');

    // In place: the abandoned timeline's pages 3 to 5 are not left on the line.
    expect(runToPage(e, 4)).toBe('yield');
    restore(e, dfs, cp);
    expect(e.hostState().terminal![0]).toEqual(cp.host.terminal![0]);
    const before = e.terminal.length;
    runToEnd(e);
    e.finish();
    expect(e.terminal.slice(before)).toEqual(rest);

    // A fresh instance: the line is whole.
    const dfs2 = newFs(files);
    dfs2.rollback(cp.fs);
    const e2 = await newEngine(dfs2);
    restore(e2, dfs2, cp);
    runToEnd(e2);
    e2.finish();
    expect(e2.terminal).toEqual(rest);
  });
});
