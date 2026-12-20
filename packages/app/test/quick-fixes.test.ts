/**
 * The window's side of the quick fixes (renderer/quick-fixes.ts), against stand-ins for the
 * editor, main and the shell: what it asks main and keeps, the problems shown again when an
 * answer comes, and each kind of fix applied as one edit, computed again when clicked.
 */

import { describe, expect, it } from 'vitest';

import type { Diagnostic } from '@texforge/protocol';

import { definedOf, FIX_EVENT, QuickFixes, type QuickFixHost } from '../src/renderer/quick-fixes.ts';

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup(files: Record<string, string>, o: { definers?: Record<string, string[]>; picked?: string | null; project?: string[] } = {}) {
  const texts = new Map(Object.entries(files));
  const calls = { definers: [] as string[], changed: 0, replaced: [] as unknown[], revealed: [] as unknown[], packages: [] as string[], notices: [] as string[], picks: 0 };
  const editor = {
    textOf: (f: string) => texts.get(f) ?? null,
    replaceIn: (f: string, changes: Array<{ from: number; to: number; insert: string }>, event: string) => {
      calls.replaced.push({ f, changes, event });
      let t = texts.get(f)!;
      for (const c of [...changes].reverse()) t = t.slice(0, c.from) + c.insert + t.slice(c.to);
      texts.set(f, t);
      return true;
    },
    tabs: () => [...texts.keys()],
    lineNow: (_f: string, line: number) => line,
    open: () => undefined,
  };
  const host: QuickFixHost = {
    api: {
      assist: {
        definers: async (qs: Array<{ name: string; kind: string }>) => {
          calls.definers.push(...qs.map((q) => `${q.kind}:${q.name}`));
          return Object.fromEntries(qs.map((q) => [`${q.kind}:${q.name}`, o.definers?.[`${q.kind}:${q.name}`] ?? []]));
        },
      },
      project: { files: async () => (o.project ?? Object.keys(files)).map((path) => ({ path, size: 0, kind: 'tex' })) },
      commands: {
        pickFile: async () => {
          calls.picks++;
          return o.picked ?? null;
        },
      },
      fs: { read: async (f: string) => ({ path: f, text: texts.get(f) ?? '' }) },
    } as never,
    editor: editor as never,
    project: () => ({ root: '/p', main: 'main.tex' }) as never,
    packages: () => [],
    addPackage: async (pkg, options) => {
      calls.packages.push(options ? `${pkg}[${options}]` : pkg);
    },
    reveal: async (file, line, column) => {
      calls.revealed.push([file, line, column]);
    },
    notice: (text) => calls.notices.push(text),
    changed: () => calls.changed++,
  };
  return { q: new QuickFixes(host), calls, texts };
}

const undefinedAt = (line: number, before: string, after: string): Diagnostic => ({
  severity: 'error', kind: 'tex', message: 'Undefined control sequence', file: 'main.tex', line, context: [{ where: `l.${line}`, before, after }],
});

describe('QuickFixes', () => {
  it('asks main once per name, shows the problems again when it answers, and keeps the answer', async () => {
    const { q, calls } = setup({ 'main.tex': '\\documentclass{article}\n\\begin{document}\nA \\includegraphics{x}.\n' }, { definers: { 'command:includegraphics': ['graphicx'] } });
    const d = undefinedAt(3, 'A \\includegraphics', '{x}.');
    q.problemsShown([d]);
    expect(q.fixesFor(d)).toEqual([]);
    expect(q.fixesFor(d)).toEqual([]);
    await tick();
    expect(calls.definers).toEqual(['command:includegraphics']);
    expect(calls.changed).toBe(1);
    q.problemsShown([d]);
    expect(q.fixesFor(d).map((f) => f.title)).toEqual(['Add \\usepackage{graphicx}']);
    await q.apply(d, 'package:graphicx');
    expect(calls.packages).toEqual(['graphicx']);
    expect(calls.definers).toEqual(['command:includegraphics']);
  });

  it('applies an edit as one change and puts the cursor after it; a fix that no longer fits changes nothing', async () => {
    const { q, calls, texts } = setup({ 'main.tex': '\\begin{document}\nSee \\txetbf{bold}.\n' });
    const d = undefinedAt(2, 'See \\txetbf', '{bold}.');
    q.problemsShown([d]);
    q.fixesFor(d);
    await tick();
    q.problemsShown([d]);
    expect(q.fixesFor(d).map((f) => f.id)).toEqual(['rename:textbf']);
    await q.apply(d, 'rename:textbf');
    expect(texts.get('main.tex')).toBe('\\begin{document}\nSee \\textbf{bold}.\n');
    expect(calls.replaced).toEqual([{ f: 'main.tex', changes: [{ from: 22, to: 28, insert: 'textbf' }], event: FIX_EVENT }]);
    expect(calls.revealed).toEqual([['main.tex', 2, 12]]);
    // clicked again: the text no longer reads as TeX showed it
    await q.apply(d, 'rename:textbf');
    expect(calls.replaced.length).toBe(1);
    expect(calls.notices).toEqual(['That fix no longer applies: the text has changed.']);
  });

  it('corrects a misspelling to a name the session lists as defined (a package of the project), and forgets the list for another document', async () => {
    const { q } = setup({ 'main.tex': '\\usepackage{mymacros}\n\\begin{document}\nSee \\vectro{v}.\n' });
    const d = undefinedAt(3, 'See \\vectro', '{v}.');
    const offered = async () => {
      q.problemsShown([d]);
      q.fixesFor(d);
      await tick();
      q.problemsShown([d]);
      return q.fixesFor(d).map((f) => f.id);
    };
    expect(await offered()).not.toContain('rename:vector');
    q.namesReceived({ type: 'names', engine: 'pdftex', internal: ['vector@inner'], names: [
      { name: 'vector', kind: 'command', origin: 'preamble', how: 'macro', args: 'm' },
      { name: 'boxed', kind: 'environment', origin: 'preamble', how: 'macro' },
    ] });
    expect(await offered()).toContain('rename:vector');
    q.namesReceived({ type: 'names', engine: 'pdftex', internal: [], names: [] });
    expect(await offered()).not.toContain('rename:vector');
    expect(definedOf({ type: 'names', engine: 'xetex', internal: ['a@b'], names: [
      { name: 'vector', kind: 'command', origin: 'preamble', how: 'macro' },
      { name: 'boxed', kind: 'environment', origin: 'preamble', how: 'macro' },
    ] })).toEqual({ commands: ['vector'], environments: ['boxed'] });
  });

  it('puts a chosen file in place, relative to the main file, without .tex for \\input', async () => {
    const { q, calls, texts } = setup({ 'main.tex': '\\begin{document}\n\\input{chap}\n' }, { picked: '/p/parts/chapter one.tex' });
    const d: Diagnostic = { severity: 'error', kind: 'file', message: "File `chap.tex' not found", file: 'main.tex', line: 2 };
    q.problemsShown([d]);
    q.fixesFor(d);
    await tick();
    q.problemsShown([d]);
    expect(q.fixesFor(d).map((f) => f.title)).toEqual(['Choose File…']);
    await q.apply(d, 'choose-file');
    expect(calls.picks).toBe(1);
    expect(texts.get('main.tex')).toBe('\\begin{document}\n\\input{parts/chapter one}\n');
  });

  it('goes to the brace a group began with', async () => {
    const text = '\\begin{document}\nSome \\textbf{bold\ntext.\n\nnext} words.\n';
    const { q, calls } = setup({ 'main.tex': text });
    const d: Diagnostic = {
      severity: 'error', kind: 'tex', message: 'Paragraph ended before \\text@command was complete', file: 'main.tex', line: 5,
      context: [{ where: '<to be read again>', before: '\\par ', after: '' }, { where: 'l.5', before: 'next}', after: ' words.' }],
    };
    q.problemsShown([d]);
    await q.apply(d, 'goto-open');
    expect(calls.revealed).toEqual([['main.tex', 2, 13]]);
  });
});
