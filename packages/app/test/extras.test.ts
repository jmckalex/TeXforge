/**
 * The renderer's pieces of the UI pass that need no window: the toolbar's layout, the log's
 * classification and links, the Log panel's source (against a stand-in for the session), the
 * document's packages, the command palette's filter, the window commands' paths and tables.
 */

import { describe, expect, it } from 'vitest';

import type { Request, Resources, Status } from '@texforge/protocol';

import { filterEntries, fuzzyScore, type PaletteEntry } from '../src/renderer/command-palette.ts';
import { pathForDocument, relativePath, tabularTemplate } from '../src/renderer/commands/handlers.ts';
import { documentPackages, hasPackage } from '../src/renderer/document-facts.ts';
import { contextAt, parseLog, passes } from '../src/renderer/log-parse.ts';
import { LogSource } from '../src/renderer/log-source.ts';
import { layoutToolbar } from '../src/renderer/toolbar-layout.ts';
import { explain, TEX_ERRORS } from '../src/shared/tex-errors.ts';

describe('toolbar layout', () => {
  const items = [
    { id: 'a', group: 'g1', width: 30 },
    { id: 'b', group: 'g1', width: 30 },
    { id: 'c', group: 'g2', width: 30 },
    { id: 'd', group: 'g3', width: 30 },
  ];
  it('shows everything that fits, with separators counted', () => {
    const l = layoutToolbar(items, 60, 60 + 9 + 120 + 18, 30, 9);
    expect([...l.shown]).toEqual(['a', 'b', 'c', 'd']);
    expect(l.overflow).toEqual([]);
  });
  it('moves the rest into "more", from the end', () => {
    const l = layoutToolbar(items, 60, 60 + 100, 30, 9);
    expect(l.overflow.length).toBeGreaterThan(0);
    expect(l.overflow.at(-1)).toBe('d');
    expect(l.shown.has('a')).toBe(true);
  });
});

describe('log lines', () => {
  const log = [
    'This is pdfTeX, Version 3.141592653',
    '(./main.tex',
    'LaTeX2e <2024-11-01>',
    '(./chapter.tex',
    '! Undefined control sequence.',
    'l.12 \\foo',
    '          bar',
    ')',
    'Overfull \\hbox (12.0pt too wide) in paragraph at lines 20--22',
    'LaTeX Warning: Reference `x\' on page 1 undefined on input line 31.',
    ')',
    './main.tex:40: Missing $ inserted.',
  ].join('\n');
  it('are classified and linked to their file and line', () => {
    const lines = parseLog(log, '/p');
    const err = lines[4]!;
    expect(err.kind).toBe('error');
    const l12 = lines[5]!;
    expect(l12.link).toEqual({ file: 'chapter.tex', line: 12 });
    expect(lines[8]!.kind).toBe('box');
    expect(lines[8]!.link).toEqual({ file: 'main.tex', line: 20 });
    expect(lines[9]!.kind).toBe('warning');
    expect(lines[9]!.link).toEqual({ file: 'main.tex', line: 31 });
    expect(lines[11]!.kind).toBe('error');
    expect(lines[11]!.link).toEqual({ file: 'main.tex', line: 40 });
  });
  it('name the files of a document in a subfolder from the opened folder', () => {
    const paper = [
      '(./main.tex',
      'l.3 \\foo',
      '(../../shared/macros.tex',
      'l.2 \\bar',
      ')',
      '(../../../outside.tex',
      'l.1 \\baz',
      ')',
      '(/p/shared/top.sty',
      'l.4 \\qux',
      '))',
      './part.tex:5: Missing $ inserted.',
    ].join('\n');
    const lines = parseLog(paper, '/p', 'papers/one');
    expect(lines.map((l) => l.link)).toEqual([
      undefined,
      { file: 'papers/one/main.tex', line: 3 },
      undefined,
      { file: 'shared/macros.tex', line: 2 },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { file: 'shared/top.sty', line: 4 },
      undefined,
      { file: 'papers/one/part.tex', line: 5 },
    ]);
  });
  it('filter by kind', () => {
    expect(passes('error', 'errors')).toBe(true);
    expect(passes('warning', 'errors')).toBe(false);
    expect(passes('box', 'boxes')).toBe(true);
    expect(passes('info', 'all')).toBe(true);
  });
  it('give the context around a line', () => {
    expect(contextAt(log, 5, 3).join('\n')).toContain('! Undefined control sequence.');
  });
});

describe('the Log panel source', () => {
  const index = {
    logs: [
      { num: -3, name: 'main.log', kind: 'engine', epoch: 2, stamp: 'a7', size: 100, cut: false },
      { num: -2, name: 'terminal', kind: 'terminal', epoch: 2, stamp: 'a7', size: 50, cut: false },
      { num: -16, name: 'main.blg', kind: 'tool', tool: 'bibtex', epoch: 2, stamp: 'b3', size: 40, cut: false },
    ],
    places: [{ order: 4, message: 'Undefined control sequence.', log: 'main.log', line: 5 }],
  };
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  it('asks for the index, then only for the logs it is shown, and keeps the rest from the preview', () => {
    const sent: Request[] = [];
    const src = new LogSource((m) => sent.push(m));
    src.refresh();
    expect(sent.at(-1)).toEqual({ type: 'resource', objects: [-1] });
    const rest = src.take({ type: 'resources', epoch: 2, objects: [{ num: -1, bytes: enc(JSON.stringify(index)) }, { num: 12, bytes: enc('x') }] } as Resources);
    expect(rest?.objects.map((o) => o.num)).toEqual([12]);
    expect(src.index?.logs).toHaveLength(3);
    expect(src.placeOf(4)).toEqual(index.places[0]);
    src.want(-3);
    expect(sent.at(-1)).toEqual({ type: 'resource', objects: [-3] });
    expect(src.take({ type: 'resources', epoch: 2, objects: [{ num: -3, bytes: enc('log text') }] } as Resources)).toBeNull();
    expect(src.text(-3)).toBe('log text');
    // a new run: the index again, and only the changed, wanted log
    sent.length = 0;
    src.status({ type: 'status', phase: 'settled', epoch: 3 } as Status);
    expect(sent).toEqual([{ type: 'resource', objects: [-1] }]);
    const next = { ...index, logs: index.logs.map((l) => (l.num === -3 ? { ...l, stamp: 'a8' } : l)) };
    src.take({ type: 'resources', epoch: 3, objects: [{ num: -1, bytes: enc(JSON.stringify(next)) }] } as Resources);
    expect(sent.at(-1)).toEqual({ type: 'resource', objects: [-3] });
    expect(src.text(-3)).toBe('log text'); // the old text stays until the new one comes
  });
});

describe('document facts', () => {
  it('finds the packages, the implied ones and the class', () => {
    const p = documentPackages('\\documentclass{amsart}\n\\usepackage[utf8]{inputenc}\n\\usepackage{mathtools,booktabs}\n% \\usepackage{natbib}\n\\begin{document}\\usepackage{late}');
    expect(p).toContain('booktabs');
    expect(p).toContain('amsmath');
    expect(p).toContain('amsthm');
    expect(p).not.toContain('natbib');
    expect(p).not.toContain('late');
    expect(hasPackage(documentPackages('\\usepackage{graphics}'), 'graphicx')).toBe(true);
  });
});

describe('the command palette filter', () => {
  const e = (title: string, path: string): PaletteEntry => ({ key: title, title, path, shortcut: '', enabled: true, run: () => {} });
  const all = [e('Bold', 'Insert → Text'), e('Show Log', 'Typeset'), e('Save All', 'File'), e('\\subsection', 'Insert → Sectioning')];
  it('matches fuzzily on the title and the path, best first', () => {
    expect(filterEntries(all, 'bold')[0]!.title).toBe('Bold');
    expect(filterEntries(all, 'shlog')[0]!.title).toBe('Show Log');
    expect(filterEntries(all, 'sectioning subs')[0]!.title).toBe('\\subsection');
    expect(filterEntries(all, 'zzz')).toEqual([]);
    expect(fuzzyScore('sa', 'Save All')).toBeGreaterThan(fuzzyScore('sa', 'Show Log'));
  });
});

describe('window commands', () => {
  it('name a chosen file relative to the main file’s folder, or in full outside the project', () => {
    const project = { root: '/p', main: 'tex/main.tex' } as never;
    expect(pathForDocument('/p/tex/fig/a.png', project)).toBe('fig/a.png');
    expect(pathForDocument('/p/images/a.png', project)).toBe('../images/a.png');
    expect(pathForDocument('/elsewhere/a.png', project)).toBe('/elsewhere/a.png');
    expect(relativePath('', 'a/b.tex')).toBe('a/b.tex');
  });
  it('make tables with booktabs rules when it is loaded', () => {
    const t = tabularTemplate(2, 3, true);
    expect(t).toContain('\\toprule');
    expect(t).toContain('\\midrule');
    expect(t).toContain('${6}');
    expect(tabularTemplate(1, 1, false)).not.toContain('\\midrule');
  });
});

describe('error explanations', () => {
  it('cover about twenty errors and find them in a message', () => {
    expect(TEX_ERRORS.length).toBeGreaterThanOrEqual(20);
    expect(explain('! Undefined control sequence.')?.id).toBe('undefined-control-sequence');
    expect(explain('Something new')).toBeNull();
  });
});
