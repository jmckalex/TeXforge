// When LuaTeX stops (docs/03 "When the engine stops"): its fatal errors in the form the others
// have, and `os.exit` from Lua, which prints nothing, said as such; the logs; recovery. One
// LuaTeX instance at a time.
import { describe, expect, it } from 'vitest';
import { findTree } from '../../src/host/tree.ts';
import { BAD_JPEG, STOP_MAIN, open, project } from './stop-helpers.ts';

describe.skipIf(!findTree())('when LuaTeX stops', () => {
  it('a fatal error of its image reader: the file, the words, the line; the logs; recovery without a restart', { timeout: 600_000 }, async () => {
    const r = await open(project('lua-jpeg', { 'main.tex': STOP_MAIN, 'bad.jpg': BAD_JPEG }), 'lualatex');
    const items = r.diagnostics();
    expect(items).toHaveLength(1);
    const d = items[0]!;
    // LuaTeX's "error:  (file bad.jpg) (readjbig2): premature end file", cleaned.
    expect(d).toMatchObject({ severity: 'error', kind: 'tex', file: 'main.tex', line: 8, fatal: true, page: 1 });
    expect(d.message).toMatch(/^bad\.jpg: \S.* \(read\w+\)$/);
    expect(d.terminal).toMatch(/^Last lines of the terminal:\n/);
    expect(d.terminal).toContain('! error:  (file bad.jpg)');
    expect(r.status()).toMatchObject({ phase: 'failed', detail: `LuaTeX stopped: ${d.message}` });
    const index = r.index();
    expect(index.logs.map((l) => l.name)).toEqual(['main.log', 'terminal', 'failed: main.log', 'failed: terminal']);
    expect(r.text(-2)).toContain('! error:  (file bad.jpg)');
    const p = index.places.find((x) => x.order === d.order)!;
    const lines = (p.log === 'terminal' ? r.text(-2) : r.text(-3)).split('\n');
    expect(lines[p.line - 1]).toMatch(/^! error: {2}\(file bad\.jpg\)/);

    const boots = r.session.host!.totals.boots;
    const at = STOP_MAIN.indexOf('\\includegraphics');
    r.session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: at, to: STOP_MAIN.indexOf('\n', at) + 1, insert: new Uint8Array(0) }] }] });
    await r.quiet();
    expect(r.status().phase).toBe('settled');
    expect(r.diagnostics()).toEqual([]);
    expect(r.session.host!.totals.boots).toBe(boots);
    r.session.dispose();
  });

  it('os.exit from Lua: no reason on the terminal, and the message says so', { timeout: 600_000 }, async () => {
    const main = `\\documentclass{article}
\\begin{document}
First.
\\newpage
Second \\directlua{os.exit(1)}.
\\end{document}
`;
    const r = await open(project('lua-exit', { 'main.tex': main }), 'lualatex');
    const items = r.diagnostics();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'tex', message: 'LuaTeX stopped (exit status 1) without saying why; its last output is in Problems', file: 'main.tex', line: 5, fatal: true });
    expect(items[0]!.terminal).toMatch(/^Last lines of the terminal:\n/);
    expect(r.status().detail).toBe('LuaTeX stopped (exit status 1) without saying why');
    r.session.dispose();
  });
});
