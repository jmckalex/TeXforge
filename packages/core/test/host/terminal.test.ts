// The terminal transcript across checkpoints, the reasons read from it, crashes, and the cut of
// a long log (host/terminal.ts, session/logs.ts).
import type { EngineInstance } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';
import { Transcript, cleanLuatexError, crashOf, engineNeedWords, pipeInputOf, pipeInputWords, reasonFromTerminal, shorten, terminalReadOf } from '../../src/host/terminal.ts';
import { LOG_HEAD, LOG_LIMIT, LOG_TAIL, bounded } from '../../src/session/logs.ts';

/** An engine whose host state holds the lines begun (stdout, stderr), as engine-wasm's does. */
function fakeEngine() {
  let tty: number[][] = [[], []];
  const e = {
    hostState: () => ({ streams: [], cwd: '/p', memoryBytes: 0, terminal: tty.map((x) => x.slice()) }),
    setHostState: (h: { terminal?: number[][] }) => {
      if (h.terminal) tty = h.terminal.map((x) => x.slice());
    },
  } as unknown as EngineInstance;
  const out = (t: Transcript, s: string) => {
    for (const ch of new TextEncoder().encode(s)) {
      if (ch === 10) {
        t.push(new TextDecoder().decode(new Uint8Array(tty[0]!)));
        tty[0] = [];
      } else tty[0]!.push(ch);
    }
  };
  return { e, out };
}

describe('the terminal transcript', () => {
  it('a restore takes it back to the checkpoint, unfinished line included: as a run without the rollback', () => {
    const { e, out } = fakeEngine();
    const t = new Transcript();
    out(t, '(./main.tex\n[1] [2');
    // A checkpoint: the transcript's mark and the engine's host state.
    const m = t.mark();
    const h = e.hostState();
    out(t, '] [3] [4\n! Undefined control sequence.\n');
    e.setHostState(h);
    t.truncate(m);
    out(t, '] [3\n');
    expect(t.text(e)).toBe('(./main.tex\n[1] [2] [3\n');
    out(t, 'tail');
    expect(t.last(2, e)).toEqual(['[1] [2] [3', 'tail']);
    // Without an engine the lines are kept, and nothing breaks.
    const plain = new Transcript();
    plain.push('a');
    const pm = plain.mark();
    plain.push('b');
    plain.truncate(pm);
    expect(plain.text(null)).toBe('a\n');
  });

  it('a timeline brought back has its own line begun until a checkpoint is restored', () => {
    const { e, out } = fakeEngine();
    const t = new Transcript();
    out(t, '(./main.tex\n[1] [2');
    const m = t.mark();
    const h = e.hostState();
    out(t, '] [3\n! Emergency stop');
    const kept = t.save(e);
    // A rerun on another timeline, from the checkpoint, leaves another line begun.
    e.setHostState(h);
    t.truncate(m);
    out(t, '] [3] [4');
    expect(t.last(1, e)).toEqual(['[1] [2] [3] [4']);
    // Back to the kept timeline: its own line begun, not the engine's.
    t.restore(kept);
    expect(t.text(e)).toBe('(./main.tex\n[1] [2] [3\n! Emergency stop\n');
    // A checkpoint restored: the engine's host state counts again.
    e.setHostState(h);
    t.truncate(m);
    expect(t.text(e)).toBe('(./main.tex\n[1] [2\n');
  });

  it("a timeline brought back with its run's memory: once that is put back, the engine's line counts", () => {
    const { e, out } = fakeEngine();
    const t = new Transcript();
    out(t, '(./main.tex\n[1] [2');
    const m = t.mark();
    const h = e.hostState();
    out(t, '] [3');
    // The run is kept with its memory (EngineHost.keepMemory): the engine's host state as it ends.
    const kept = t.save(e);
    const memory = e.hostState();
    e.setHostState(h);
    t.truncate(m);
    out(t, '] [4');
    t.restore(kept);
    expect(t.last(1, e)).toEqual(['[1] [2] [3']);
    // EngineHost.restoreMemory: the memory and host state put back, the transcript told.
    e.setHostState(memory);
    t.engineRestored();
    out(t, '] [5');
    expect(t.last(1, e)).toEqual(['[1] [2] [3] [5']);
  });

  it('a very long one keeps its start and its end, and says how much is left out', () => {
    const t = new Transcript();
    for (let i = 0; i < 40_000; i++) t.push(`line ${i}`);
    const s = t.text(null).split('\n');
    expect(s[0]).toBe('line 0');
    expect(s[1999]).toBe('line 1999');
    expect(s[2000]).toMatch(/^\[TeXforge: \d+ lines left out\]$/);
    expect(s.at(-2)).toBe('line 39999');
    expect(t.count).toBe(40_000);
    // Back to a point inside the start.
    t.truncate({ lines: 10 });
    expect(t.text(null)).toBe(Array.from({ length: 10 }, (_, i) => `line ${i}\n`).join(''));
  });
});

describe('why a run stopped', () => {
  it('pdftex_fail, with and without a file; LuaTeX\'s errors; nothing', () => {
    expect(reasonFromTerminal(['[1]', '!pdfTeX error: /bin/pdftex (file ./bad.jpg): reading JPEG image failed (no marker found)', ' ==> Fatal error occurred, no output PDF file produced!'])?.message).toBe('./bad.jpg: reading JPEG image failed (no marker found)');
    expect(reasonFromTerminal(['!pdfTeX error: /bin/pdftex (file ./graphics/x.pdf): PDF image inclusion (./graphics/x.pdf) is not available in tex.wasm (DVI mode only)'])?.message).toBe('PDF image inclusion (./graphics/x.pdf) is not available in tex.wasm (DVI mode only)');
    expect(reasonFromTerminal(['!pdfTeX error: pdflatex: \\pdfendlink ended up in different nesting level than \\pdfstartlink'])?.message).toBe('\\pdfendlink ended up in different nesting level than \\pdfstartlink');
    // A line another timeline began (a safeguard: the transcript restores those bytes).
    expect(reasonFromTerminal(['[3] [4!pdfTeX error: /bin/pdftex: x'])?.line).toBe('!pdfTeX error: /bin/pdftex: x');
    expect(reasonFromTerminal(['! error:  (file a.png) (readpng): bad'])?.message).toBe('a.png: bad (readpng)');
    // An earlier TeX error is not the reason for an exit.
    expect(reasonFromTerminal(['! Undefined control sequence.', 'l.5 \\foo', '[2]'])).toBeNull();
    expect(reasonFromTerminal([])).toBeNull();
    expect(cleanLuatexError('error:  (file bad.jpg) (readjbig2): premature end file')).toBe('bad.jpg: premature end file (readjbig2)');
    expect(cleanLuatexError('error: (pdf backend): no font')).toBe('no font (pdf backend)');
    expect(cleanLuatexError('Undefined control sequence')).toBe('Undefined control sequence');
  });

  it('crashes: a trap, out of memory, a stack overflow; anything else is not one', () => {
    expect(crashOf(new WebAssembly.RuntimeError('memory access out of bounds'))).toBe('the engine crashed (WebAssembly trap: memory access out of bounds)');
    expect(crashOf(new WebAssembly.RuntimeError('Aborted(OOM)'))).toBe('the engine ran out of memory');
    expect(crashOf(new RangeError('WebAssembly.Memory.grow(): Maximum memory size exceeded'))).toBe('the engine ran out of memory');
    expect(crashOf(new RangeError('Maximum call stack size exceeded'))).toBe('the engine crashed (its stack overflowed)');
    expect(crashOf(new TypeError('x is undefined'))).toBeNull();
    expect(shorten('a'.repeat(200), 120)).toHaveLength(120);
    expect(shorten('a'.repeat(200), 120).endsWith('…')).toBe(true);
  });
});

describe('a read from the terminal (TeX\'s fatal "cannot \\read from terminal in nonstop modes")', () => {
  it("LaTeX's missing-file prompt names the file; iftex's box names the engine; nothing else is guessed", () => {
    const prompt = ['', "! LaTeX Error: File `nosuch.sty' not found.", '', 'Type X to quit or <RETURN> to proceed,', 'or enter new name. (Default extension: sty)', '', 'Enter file name: '];
    expect(terminalReadOf(prompt)).toEqual({ missing: 'nosuch.sty' });
    expect(terminalReadOf(["! LaTeX Error: File `chapters/one two.tex' not found."])).toEqual({ missing: 'chapters/one two.tex' });
    const box = ['(/t/0/tex/generic/iftex/iftex.sty)', '', ' ********************************************', ' * LuaTeX is required to compile this document.', ' * Sorry!', ' ********************************************'];
    expect(terminalReadOf(box)).toEqual({ engine: 'LuaTeX' });
    expect(terminalReadOf([' * LuaTeX or XeTeX is required to compile this document.'])).toEqual({ engine: 'LuaTeX or XeTeX' });
    // The last one printed counts (a rollback leaves no earlier run's lines in a transcript).
    expect(terminalReadOf(["! LaTeX Error: File `a.sty' not found.", ...box])).toEqual({ engine: 'LuaTeX' });
    // A document that reads from the terminal itself, after a package was looked for in the
    // project folder first (as kpathsea does for every one): no file is named.
    expect(terminalReadOf(['(/t/0/tex/latex/amsmath/amsopn.sty)', 'Type your name: '])).toBeNull();
  });

  it("the words: the engine asked for, the one that ran, and TeXforge's engine for it", () => {
    const lua = engineNeedWords('LuaTeX', 'pdfTeX', true);
    expect(lua.message).toBe("LuaTeX is required to compile this document (iftex's \\RequireLuaTeX)");
    expect(lua.help).toBe("The document, or a package it loads, asks for LuaTeX with iftex's \\RequireLuaTeX, and stops under any other engine; this run used pdfTeX. No file is missing. Typeset it with LuaLaTeX.");
    expect(engineNeedWords('LuaTeX', 'pdfTeX', false).help).toMatch(/Typeset it with LuaTeX\.$/);
    expect(engineNeedWords('XeTeX', 'LuaTeX', true).help).toMatch(/this run used LuaTeX\. No file is missing\. Typeset it with XeLaTeX\.$/);
    expect(engineNeedWords('LuaTeX or XeTeX', 'pdfTeX', true)).toMatchObject({ message: "LuaTeX or XeTeX is required to compile this document (iftex's \\RequireTUTeX)" });
    expect(engineNeedWords('LuaTeX or XeTeX', 'pdfTeX', true).help).toMatch(/Typeset it with LuaLaTeX or XeLaTeX\.$/);
    expect(engineNeedWords('LuaHBTeX', 'LuaTeX', true).help).toMatch(/HarfBuzz \(LuaHBTeX\), which TeXforge does not have yet/);
    expect(engineNeedWords('pTeX', 'pdfTeX', true).help).toMatch(/TeXforge has no pTeX, so this document cannot be typeset in TeXforge\.$/);
    expect(engineNeedWords('MyTeX', 'pdfTeX', true)).toMatchObject({ message: 'MyTeX is required to compile this document' });
    expect(engineNeedWords('MyTeX', 'pdfTeX', true).help).toMatch(/^The document, or a package it loads, says that MyTeX is required, /);
  });
});

describe('a long log', () => {
  it('over 1 MiB: its head and tail at line ends, and a line saying how much was left out', () => {
    const line = 'x'.repeat(99) + '\n';
    const bytes = new TextEncoder().encode(line.repeat(20_000));
    const b = bounded(bytes);
    expect(b.cut).toBe(true);
    expect(b.bytes.length).toBeLessThanOrEqual(LOG_LIMIT + 64);
    const s = new TextDecoder().decode(b.bytes);
    const m = /\n\[TeXforge: (\d+) bytes left out\]\n/.exec(s)!;
    expect(m.index + 1).toBeLessThanOrEqual(LOG_HEAD);
    expect(s.length - (m.index + m[0].length)).toBeLessThanOrEqual(LOG_TAIL);
    expect(s.length - m[0].length + Number(m[1]) + 1).toBe(bytes.length);
    expect(s.split('\n').filter((l) => l !== '' && !l.startsWith('[TeXforge')).every((l) => l === 'x'.repeat(99))).toBe(true);
    const small = new Uint8Array(10);
    expect(bounded(small)).toEqual({ bytes: small, cut: false });
  });
});

describe('a pipe TeX could not open (\\input|"command"; TeXforge\'s engines open none)', () => {
  // The terminal of XeLaTeX with TeX Live 2021 on Ubuntu 22.04 (the Linux 0.7.1 test).
  const tl2021 = [
    '(/t/6/tex/latex/base/size12.clo)) (/t/6/tex/latex/fontspec/fontspec.sty (/t/6/tex/latex/l3packages/xparse/xparse.sty (/t/6/tex/latex/l3kernel/expl3.sty (/t/6/tex/latex/l3backend/l3backend-xetex.def',
    '! I can\'t find file `"|extractbb --version"\'.',
    '<to be read again> ',
    '                   \\scan_stop: ',
    'l.72     \\l__sys_internal_tl',
    '                            ',
    '(Press Enter to retry, or Control-D to exit)',
    'Please type another input file name',
    '! Emergency stop.',
  ];

  it("TeX Live 2021's l3backend-xetex.def: XeLaTeX needs TeX Live 2022 or later", () => {
    const p = pipeInputOf(tl2021);
    expect(p).toEqual({ command: 'extractbb --version', l3backend: true });
    const w = pipeInputWords(p!, 'XeLaTeX');
    expect(w.message).toBe("XeLaTeX needs TeX Live 2022 or later: this TeX Live's l3backend-xetex.def runs extractbb");
    expect(w.help).toMatch(/shell escape to "off" in Project Settings.*TeX Live from 2022 or later.*No file is missing\.$/);
  });

  it('any other pipe: said as it is; an ordinary missing file: nothing', () => {
    const own = ['(./main.tex', '! I can\'t find file `"|kpsewhich --version"\'.', '! Emergency stop.'];
    expect(pipeInputOf(own)).toEqual({ command: 'kpsewhich --version', l3backend: false });
    expect(pipeInputWords(pipeInputOf(own)!, 'pdfLaTeX').message).toBe('\\input| is not run: the document reads the output of `kpsewhich`');
    expect(pipeInputOf(['(./main.tex', '! I can\'t find file `|date\'.'])).toEqual({ command: 'date', l3backend: false });
    // extractbb named by the document itself, not by the driver: the general words
    expect(pipeInputWords({ command: 'extractbb --version', l3backend: false }, 'XeLaTeX').message).toMatch(/^\\input\| is not run/);
    expect(pipeInputOf(['(./main.tex', "! I can't find file `chapter2'.", '! Emergency stop.'])).toBeNull();
    expect(pipeInputOf(['! Emergency stop.'])).toBeNull();
  });
});
