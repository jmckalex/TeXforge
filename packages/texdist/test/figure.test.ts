/**
 * TikZ figure requests (docs/19 §2): what is accepted as one, and the rule that a command naming
 * one of the six engines never runs natively, at any level, with or without the programs grant.
 */
import { describe, expect, it } from 'vitest';
import { vfs } from '@texforge/core';
import { Cnf, shellEscapeCommands } from '../src/cnf.ts';
import { FIGURE_ENGINES, figureNameProblem, parseFigureRequest } from '../src/shell/figure.ts';
import type { FigureRequest } from '../src/shell/figure.ts';
import { ShellEscapeRunner } from '../src/shell/runner.ts';
import type { FigureAnswer, FigureHook } from '../src/shell/runner.ts';
import type { ShellEscapeLevel } from '../src/shell/policy.ts';
import { nativeProgramsGrant } from '../src/tools/native.ts';
import { generateTexmfCnf } from '../src/trees.ts';

const ctx = { progname: 'pdflatex', jobname: 'doc' };
const SRC = '\\def\\tikzexternalrealjob{doc}\\input{doc}';
/** TikZ's default call as restricted mode hands it over: each argument in single quotes. */
const restrictedForm = (engine = 'pdflatex', name = 'figures/doc-figure0') => `${engine} '-halt-on-error' '-interaction=batchmode' '-jobname' '${name}' '${SRC}'`;
/** The same as `full` hands it over: as TikZ wrote it. */
const fullForm = (engine = 'pdflatex', name = 'figures/doc-figure0') => `${engine} -shell-escape -halt-on-error -interaction=batchmode -jobname "${name}" "${SRC}"`;

describe('figure requests', () => {
  it("reads TikZ's call in restricted mode's form and in full's", () => {
    for (const c of [restrictedForm(), fullForm()]) {
      const r = parseFigureRequest(c, ctx);
      expect(r).toMatchObject({ ok: true, request: { engine: 'pdflatex', name: 'figures/doc-figure0', source: SRC, haltOnError: true } });
    }
    expect(parseFigureRequest(fullForm(), ctx)).toMatchObject({ request: { shellEscape: true } });
    expect(parseFigureRequest(restrictedForm(), ctx)).toMatchObject({ request: { shellEscape: null } });
  });

  it('accepts the other engines for their own documents, and the plain formats', () => {
    expect(parseFigureRequest(restrictedForm('lualatex'), { progname: 'lualatex', jobname: 'doc' }).ok).toBe(true);
    expect(parseFigureRequest(restrictedForm('xelatex'), { progname: 'xelatex', jobname: 'doc' }).ok).toBe(true);
    expect(parseFigureRequest(`pdftex -jobname=fig 'doc'`, { progname: 'pdftex', jobname: 'doc' }).ok).toBe(true);
  });

  it('accepts \\tikzexternalize{doc}, another option order, and no -halt-on-error', () => {
    expect(parseFigureRequest(`pdflatex -jobname "doc-figure1" "doc"`, ctx)).toMatchObject({ ok: true, request: { source: 'doc', haltOnError: false } });
    expect(parseFigureRequest(`pdflatex --jobname=doc-figure1 --interaction nonstopmode -file-line-error -synctex=1 "${SRC}"`, ctx).ok).toBe(true);
  });

  it('refuses everything else', () => {
    const refused = [
      restrictedForm('lualatex'), // another engine than the document's
      `pdflatex -jobname x "${SRC}" && pdfcrop x.pdf`,
      `pdflatex -jobname x "${SRC}"; rm -rf ~`,
      `pdflatex -jobname x "${SRC}" | cat`,
      `pdflatex -jobname x "${SRC}" > /dev/null`,
      `pdflatex -output-directory=build -jobname x "${SRC}"`,
      `pdflatex -ini -jobname x "${SRC}"`,
      `pdflatex -fmt=evil -jobname x "${SRC}"`,
      `pdflatex -jobname doc "${SRC}"`, // the document's own name
      `pdflatex -jobname ../x "${SRC}"`,
      `pdflatex -jobname /tmp/x "${SRC}"`,
      `pdflatex -jobname .hidden/x "${SRC}"`,
      `pdflatex -jobname figs/.x "${SRC}"`,
      `pdflatex -jobname ~/x "${SRC}"`,
      `pdflatex -jobname "a//b" "${SRC}"`,
      `pdflatex "${SRC}"`, // no name
      `pdflatex -jobname x`, // no input
      `pdflatex -jobname x "\\def\\tikzexternalrealjob{other}\\input{other}"`,
      `pdflatex -jobname x "\\input{doc}\\write18{rm}"`,
      `pdflatex -jobname x doc extra`,
      `/usr/local/texlive/2025/bin/universal-darwin/pdflatex -jobname x "${SRC}"`,
      `pdflatex -jobname x '${SRC}`, // a quotation error
    ];
    for (const c of refused) expect(parseFigureRequest(c, ctx).ok, c).toBe(false);
  });

  it('judges names as W4 says', () => {
    expect(figureNameProblem('figures/doc-figure0', 'doc')).toBeNull();
    expect(figureNameProblem('my plot', 'doc')).toBeNull();
    for (const n of ['', '/x', 'C:x', '~x', 'a/../b', '..', '.x', 'a/.b', 'a\\b', 'a\u0001', 'doc', 'a//b', './a']) expect(figureNameProblem(n, 'doc'), n).not.toBeNull();
  });
});

describe('the generated texmf.cnf', () => {
  it("lists the six engine names after TeX Live's own, first, so that the engines pass them to the host", () => {
    const text = generateTexmfCnf([], [{ label: 'base', text: 'shell_escape_commands = bibtex,makeindex\nshell_escape = p\n' }]);
    expect(shellEscapeCommands(new Cnf().add(text, 'g'))).toEqual(['bibtex', 'makeindex', ...FIGURE_ENGINES]);
  });
});

// ---------------------------------------------------------------- never native

const enc = new TextEncoder();

function host(): vfs.Vfs {
  return new vfs.Vfs({ project: new vfs.MemoryDisk({ 'doc.tex': enc.encode('x') }), jobname: 'doc' });
}

interface Hooked {
  hook: FigureHook;
  seen: FigureRequest[];
}

function hooked(answer: (r: FigureRequest) => FigureAnswer): Hooked {
  const seen: FigureRequest[] = [];
  return {
    seen,
    hook: {
      progname: 'pdflatex',
      jobname: 'doc',
      request(r) {
        seen.push(r);
        return answer(r);
      },
    },
  };
}

const LEVELS: Array<{ level: ShellEscapeLevel; grant: boolean }> = [
  { level: 'off', grant: false },
  { level: 'restricted', grant: false },
  { level: 'restricted', grant: true },
  { level: 'full', grant: false },
  { level: 'full', grant: true },
];

/** Commands naming the six engines, valid figure requests or not. */
function engineCommands(): string[] {
  const out: string[] = [];
  for (const e of FIGURE_ENGINES) {
    out.push(`${e} --version`, `${e} -jobname x "${SRC}"`, `${e} "doc"`, `"${e}" -jobname x "${SRC}"`, `${e} -jobname x "${SRC}" && echo hi`, `/usr/local/texlive/2025/bin/universal-darwin/${e} --version`, `'${e}' doc`);
  }
  out.push(restrictedForm(), fullForm());
  return out;
}

describe('the six engine names never run natively', () => {
  for (const { level, grant } of LEVELS) {
    for (const withHook of [false, true]) {
      it(`at ${level}${grant ? ' with the programs grant' : ''}, ${withHook ? 'with' : 'without'} a figure hook`, () => {
        const h = host();
        const k = hooked(() => ({ kind: 'pending', key: 'figure:x' }));
        const runner = new ShellEscapeRunner({
          host: h,
          policy: { level, requested: level, commands: ['bibtex', ...FIGURE_ENGINES] },
          cnf: new Cnf(),
          binDir: '/usr/local/texlive/2025/bin/universal-darwin',
          grant: grant ? nativeProgramsGrant({ nativePrograms: true }) : null,
          populate: 'project',
          figures: withHook ? k.hook : null,
        });
        for (const c of engineCommands()) {
          const o = runner.request(c);
          expect(o.ranBy, c).not.toBe('native');
          expect(o.ranBy === null || o.ranBy === 'figure', c).toBe(true);
        }
        expect(runner.executed).toBe(0);
        // Only TikZ's own call, in the document's own engine, reaches the hook; never under `off`.
        if (!withHook || level === 'off') expect(k.seen).toHaveLength(0);
        else {
          expect(k.seen.length).toBeGreaterThan(0);
          expect(k.seen.every((r) => r.engine === 'pdflatex')).toBe(true);
        }
      });
    }
  }
});

describe('answers', () => {
  const policy = { level: 'restricted' as const, requested: 'restricted' as const, commands: ['bibtex'] };

  it('pending: a journal entry that waits, status 1, nothing in the overlay', () => {
    const h = host();
    const k = hooked(() => ({ kind: 'pending', key: 'figure:figures/doc-figure0' }));
    const runner = new ShellEscapeRunner({ host: h, policy, cnf: new Cnf(), binDir: null, figures: k.hook });
    const o = runner.request(restrictedForm());
    expect(o.status).toBe(1);
    expect(o.ranBy).toBe('figure');
    expect(h.overlayOutputs()).toEqual([]);
    expect(h.hasPendingTool('figure:figures/doc-figure0')).toBe(true);
    expect(h.toolChanged(['figure:figures/doc-figure0'])).toMatchObject({ journalIndex: 0 });
  });

  it("made: the figure's files in the overlay, its reads in the journal, the clock if it read it", () => {
    const h = host();
    const pdf = enc.encode('%PDF-1.5 figure');
    const k = hooked(() => ({ kind: 'made', status: 0, outputs: [['/p/figures/doc-figure0.pdf', pdf], ['/p/figures/doc-figure0.dpth', enc.encode('0.0pt\n')]], inputs: ['/p/doc.tex'], clock: true }));
    const runner = new ShellEscapeRunner({ host: h, policy, cnf: new Cnf(), binDir: null, figures: k.hook });
    const o = runner.request(restrictedForm());
    expect(o.status).toBe(0);
    expect(h.overlayFile('/p/figures/doc-figure0.pdf')).toEqual(pdf);
    const kinds = h.journal.entries.map((e) => e.kind);
    expect(kinds).toContain('tool');
    expect(kinds).toContain('clock');
    // An edit to what the job read invalidates the request.
    expect(h.apply([{ file: 'doc.tex', version: 2, text: enc.encode('y') }])).not.toBeNull();
  });

  it('refused by the hook: said, nothing done', () => {
    const h = host();
    const said: string[] = [];
    const k = hooked(() => ({ kind: 'refused', message: 'no' }));
    const runner = new ShellEscapeRunner({ host: h, policy, cnf: new Cnf(), binDir: null, figures: k.hook, onDiagnostic: (m) => said.push(m) });
    expect(runner.request(restrictedForm()).status).toBe(-1);
    expect(said.join('\n')).toMatch(/never runs pdflatex installed on this computer/);
  });
});
