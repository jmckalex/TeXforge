// When the engine stops, and the logs (docs/03 "When the engine stops", "Logs"): a run pdfTeX
// ends itself (pdftex_fail on a broken JPEG, which stays fatal once PDF inclusion exists) gives
// one diagnostic with the engine's words, the file and line, the end of the terminal, and a
// status in words; the logs are read through `resource`; removing the line recovers without a
// restart.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOG_LIMIT } from '../../src/session/logs.ts';
import { findTree, REPO_ROOT } from '../../src/host/tree.ts';
import { BAD_JPEG, STOP_MAIN, open, project } from './stop-helpers.ts';

describe.skipIf(!findTree())('when pdfTeX stops', () => {
  it('one diagnostic in the engine\'s words, at the line; the status in words; the logs; recovery without a restart', { timeout: 300_000 }, async () => {
    const r = await open(project('jpeg', { 'main.tex': STOP_MAIN, 'bad.jpg': BAD_JPEG }));
    const items = r.diagnostics();
    expect(items).toHaveLength(1);
    const d = items[0]!;
    expect(d).toMatchObject({ severity: 'error', kind: 'tex', message: './bad.jpg: reading JPEG image failed (no marker found)', file: 'main.tex', line: 8, fatal: true, page: 1 });
    // the end of the terminal apart from the help (the hover shows the message and help only)
    expect(d.help).toBeUndefined();
    expect(d.terminal).toMatch(/^Last lines of the terminal:\n/);
    expect(d.terminal).toContain('!pdfTeX error: /bin/pdftex (file ./bad.jpg): reading JPEG image failed (no marker found)');
    expect(d.terminal!.split('\n').length).toBeLessThanOrEqual(16);
    expect(r.status()).toMatchObject({ phase: 'failed', detail: 'pdfTeX stopped: ./bad.jpg: reading JPEG image failed (no marker found)' });

    // The logs: the index, the engine log (with the note: its end was never written), the
    // terminal with the error, the same two kept as the stopped run's.
    const index = r.index();
    expect(index.logs.map((l) => `${l.num} ${l.name} ${l.kind}${l.failed ? ' failed' : ''}`)).toEqual(['-3 main.log engine', '-2 terminal terminal', '-4 failed: main.log engine failed', '-5 failed: terminal terminal failed']);
    for (const l of index.logs) expect(l).toMatchObject({ epoch: expect.any(Number), stamp: expect.stringMatching(/^[0-9a-f]{16}$/), size: expect.any(Number), cut: false });
    const log = r.text(-3);
    expect(log).toMatch(/^This is pdfTeX/);
    expect(log).toMatch(/\[TeXforge: the run stopped here\. .*terminal transcript\.\]\n$/);
    const terminal = r.text(-2);
    expect(terminal).toContain('!pdfTeX error: /bin/pdftex (file ./bad.jpg)');
    expect(r.text(-4)).toBe(log);
    expect(r.text(-5)).toBe(terminal);
    // The stop's place: the terminal line with the error (the log never reached it).
    expect(index.places).toHaveLength(1);
    const p = index.places[0]!;
    expect(p).toMatchObject({ order: d.order, message: d.message, log: 'terminal' });
    expect(terminal.split('\n')[p.line - 1]).toMatch(/^!pdfTeX error: /);
    // A number not in the index is left out.
    expect([...r.ask([-9, -3]).keys()]).toEqual([-3]);

    // The line removed: the run recovers from a checkpoint, the diagnostic goes, the stopped
    // run's logs stay (with a new stamp for the current ones).
    const boots = r.session.host!.totals.boots;
    const text = STOP_MAIN;
    const at = text.indexOf('\\includegraphics');
    r.session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: at, to: text.indexOf('\n', at) + 1, insert: new Uint8Array(0) }] }] });
    await r.quiet();
    expect(r.status().phase).toBe('settled');
    expect(r.diagnostics()).toEqual([]);
    expect(r.session.host!.totals.boots).toBe(boots);
    const after = r.index();
    expect(after.logs.map((l) => l.num)).toEqual([-3, -2, -4, -5]);
    expect(after.logs.find((l) => l.num === -4)!.stamp).toBe(index.logs.find((l) => l.num === -4)!.stamp);
    expect(after.logs.find((l) => l.num === -3)!.stamp).not.toBe(index.logs.find((l) => l.num === -3)!.stamp);
    expect(r.text(-3)).toMatch(/Output written on main\.pdf \(2 pages/);
    expect(r.text(-3)).not.toContain('[TeXforge:');
    r.session.dispose();
  });

  it('TeX\'s own fatal error: its message, help and line, the terminal after it; places of errors and box warnings in the log', { timeout: 300_000 }, async () => {
    const main = `\\documentclass{article}
\\begin{document}
\\hbox to 1in{A box far too narrow for these words}
\\undefinedcommand
First.
\\newpage
\\def\\x{\\x x}
Second \\x.
\\end{document}
`;
    const r = await open(project('capacity', { 'main.tex': main }));
    const items = r.diagnostics();
    const stop = items.at(-1)!;
    expect(stop).toMatchObject({ kind: 'tex', message: 'TeX capacity exceeded, sorry [input stack size=10000]', file: 'main.tex', line: 8, fatal: true });
    expect(stop.help).toBe('If you really absolutely need more capacity,\nyou can ask a wizard to enlarge me.');
    expect(stop.terminal).toMatch(/^Last lines of the terminal:\n/);
    expect(stop.terminal).toContain('l.8 Second \\x');
    expect(items.filter((x) => x.fatal)).toHaveLength(1);
    expect(r.status()).toMatchObject({ phase: 'failed', detail: 'pdfTeX stopped: TeX capacity exceeded, sorry [input stack size=10000]' });
    // Places: each in the engine log (TeX closed it), at the line that starts with its text.
    const index = r.index();
    const log = r.text(-3).split('\n');
    const byMessage = new Map(index.places.map((p) => [p.message, p]));
    expect(index.places.every((p) => p.log === 'main.log')).toBe(true);
    expect(log[byMessage.get('Undefined control sequence')!.line - 1]).toBe('! Undefined control sequence.');
    const box = items.find((x) => x.kind === 'box')!;
    expect(log[byMessage.get(box.message)!.line - 1]).toBe(box.message);
    expect(log[byMessage.get(stop.message)!.line - 1]).toBe('! TeX capacity exceeded, sorry [input stack size=10000].');
    r.session.dispose();
  });

  it('a LaTeX error is placed by its first line (its message carries the lines the log puts under it)', { timeout: 300_000 }, async () => {
    const main = `\\documentclass{article}\n\\begin{document}\nFirst.\n\\begin{abstarct}\nText.\n\\end{abstarct}\n\\end{document}\n`;
    const r = await open(project('latex-error', { 'main.tex': main }));
    const errors = r.diagnostics().filter((d) => d.severity === 'error');
    expect(errors[0]!.message).toMatch(/^LaTeX Error: Environment abstarct undefined\.\n\nSee the LaTeX manual/);
    const index = r.index();
    const log = r.text(-3).split('\n');
    expect(errors.map((d) => log[index.places.find((p) => p.order === d.order)!.line - 1])).toEqual(['! LaTeX Error: Environment abstarct undefined.', '! LaTeX Error: \\begin{document} ended by \\end{abstarct}.']);
    r.session.dispose();
  });

  it('the logs of the run whose errors are listed, whole, after the cursor parks the engine on page 2 (a reposition)', { timeout: 300_000 }, async () => {
    // Six pages, errors on pages 3 and 5. A cursor that jumps to page 2 makes the conductor take
    // the engine back there and park it (#prepare): the same epoch, the same diagnostics at the
    // client. The engine's own log is then cut before the errors; the served one must not be.
    const para = 'Words of a paragraph that fills the page with ordinary text for the engine. '.repeat(12);
    // (a loop on each page: engine time, so that checkpoints are far from most lines)
    const busy = '\\count255=0 \\loop\\advance\\count255 by 1 \\ifnum\\count255<30000 \\repeat';
    const page = (n: number, extra = '') => `\\section{Page ${n}}\n${busy}\n${para}\n\n${para}${extra}\n\n${busy}\n${para}\n\\newpage\n`;
    const main = `\\documentclass{article}\n\\begin{document}\n\n${[1, 2, 3, 4, 5, 6].map((n) => page(n, n === 3 ? ' \\undefinedone' : n === 5 ? ' \\undefinedtwo' : '')).join('')}\\end{document}\n`;
    const r = await open(project('parked', { 'main.tex': main }));
    expect(r.status().phase).toBe('settled');
    const errors = r.diagnostics().filter((d) => d.severity === 'error');
    expect(errors.map((d) => d.line)).toEqual([main.slice(0, main.indexOf('\\undefinedone')).split('\n').length, main.slice(0, main.indexOf('\\undefinedtwo')).split('\n').length]);
    const index = r.index();
    const log = r.text(-3);
    const terminal = r.text(-2);
    expect(log).toMatch(/Output written on main\.pdf \(6 pages/);
    expect(index.places.map((p) => log.split('\n')[p.line - 1])).toEqual(['! Undefined control sequence.', '! Undefined control sequence.']);

    const c = r.session.conductor!;
    const before = c.counts.repositions;
    const epoch = c.epoch;
    const diagnostics = r.msgs.filter((m) => m.type === 'diagnostics').length;
    r.session.receive({ type: 'view', pages: { first: 0, last: 0 }, cursor: { file: 'main.tex', offset: main.indexOf('Page 2') + 40 }, follow: true });
    await r.quiet();
    expect(c.counts.repositions).toBeGreaterThan(before);
    expect(c.epoch).toBe(epoch);
    expect(r.msgs.filter((m) => m.type === 'diagnostics').length).toBe(diagnostics);
    // the engine itself is parked on page 2: its log is cut before the errors
    expect(r.session.host!.pages.length).toBeLessThan(6);
    const after = r.index();
    expect(after.logs.find((l) => l.num === -3)!.stamp).toBe(index.logs.find((l) => l.num === -3)!.stamp);
    expect(after.logs.find((l) => l.num === -2)!.stamp).toBe(index.logs.find((l) => l.num === -2)!.stamp);
    expect(r.text(-3)).toBe(log);
    expect(r.text(-2)).toBe(terminal);
    expect(after.places).toEqual(index.places);

    // An edit is a new epoch: the log is the new run's, not the one kept for the park.
    const at = main.indexOf(' \\undefinedone');
    r.session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: at, to: at + ' \\undefinedone'.length, insert: new Uint8Array(0) }] }] });
    await r.quiet();
    expect(r.status().phase).toBe('settled');
    expect(r.diagnostics().filter((d) => d.severity === 'error')).toHaveLength(1);
    const fixed = r.text(-3);
    expect(fixed).toMatch(/Output written on main\.pdf \(6 pages/);
    expect(fixed.match(/^! Undefined control sequence\.$/gm)).toHaveLength(1);
    expect(r.index().places).toHaveLength(1);
    r.session.dispose();
  });

  it('a stop with nothing on the terminal says so; a loop is stopped with its place', { timeout: 300_000 }, async () => {
    const main = `\\documentclass{article}
\\begin{document}
First.
\\newpage
\\def\\loop{\\loop}\\loop
\\end{document}
`;
    const r = await open(project('loop', { 'main.tex': main }), 'pdflatex', { pollLimit: 2000 });
    const stop = r.diagnostics().at(-1)!;
    expect(stop).toMatchObject({ kind: 'internal', fatal: true, file: 'main.tex', line: 5 });
    expect(stop.message).toMatch(/^the document seems to be in an endless loop/);
    expect(stop.terminal).toMatch(/^Last lines of the terminal:\n/);
    expect(r.status().detail).toBe('stopped: the document seems to be in an endless loop');
    r.session.dispose();
  });

  it('tools\' logs by name; a log over 1 MiB is cut, head and tail, and says so', { timeout: 300_000 }, async () => {
    const r = await open(path.join(REPO_ROOT, 'corpus/natbib-bibtex'));
    const blg = r.index().logs.find((l) => l.kind === 'tool')!;
    expect(blg).toMatchObject({ name: 'main.blg', tool: 'bibtex', num: -16, cut: false });
    expect(r.text(-16)).toMatch(/^This is biblify, compatible with BibTeX 0\.99d\n/);
    r.session.dispose();

    // \wlog writes to the log only: 16,000 lines of 100 bytes, about 1.6 MB.
    const big = `\\documentclass{article}
\\begin{document}
\\count255=0
\\loop\\wlog{Line \\the\\count255: ${'x'.repeat(80)}}\\advance\\count255 1 \\ifnum\\count255<16000 \\repeat
Done.
\\end{document}
`;
    const b = await open(project('big', { 'main.tex': big }));
    const entry = b.index().logs.find((l) => l.num === -3)!;
    expect(entry.size).toBeGreaterThan(LOG_LIMIT);
    expect(entry.cut).toBe(true);
    const text = b.text(-3);
    expect(text.length).toBeLessThan(LOG_LIMIT + 100);
    expect(text).toMatch(/^This is pdfTeX/);
    expect(text).toMatch(/\n\[TeXforge: \d+ bytes left out\]\nLine \d+: x{80}\n/);
    expect(text).toMatch(/Output written on main\.pdf \(1 page/);
    expect(text).toContain('Line 0: ');
    expect(text).toContain('Line 15999: ');
    expect(text).not.toContain('Line 5000: ');
    b.session.dispose();
  });
});
