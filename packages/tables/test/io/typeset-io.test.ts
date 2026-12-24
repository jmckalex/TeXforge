// Real TeX for stage 9 (docs/25 §7): tables written from imported data are typeset with TeXforge's
// pdfTeX in an EngineHost (the session's trees, as typeset.test.ts), and must compile without
// errors with their cells' text on the page (mupdf):
//
// - a CSV imported as booktabs, with S columns, striped, ruled, and as a longtable;
// - an HTML table with spans (\multicolumn, \multirow);
// - an xlsx sheet;
// - csvsimple's \csvautobooktabular and \csvreader, typeset from the file as the package does and
//   then written inline: the page shows the same text both ways.
//
// A paper that needs a package the tree lacks is left out, naming it (the built-in tree has no
// siunitx, csvsimple or colortbl).
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../../../core/src/host/engine-host.ts';
import { findTree } from '../../../core/src/host/tree.ts';
import type { TexTree } from '../../../core/src/host/tree.ts';
import { MemoryDisk } from '../../../core/src/vfs/disk.ts';
import { applyReplacements, convertDataCommand, dataCommandsIn, latexTable, readDelimited, readHtmlTable, readXlsx } from '../../src/index.ts';
import type { DataGrid, LatexTableOptions } from '../../src/index.ts';

const FIX = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures');
const NOW = 1735732800;

let treeP: Promise<{ tree: TexTree; label: string } | null> | null = null;
function trees(): Promise<{ tree: TexTree; label: string } | null> {
  treeP ??= (async () => {
    try {
      const { resolveDistribution } = await import('../../../core/src/host/distribution.ts');
      const d = await resolveDistribution({ kinds: ['latex'] });
      return { tree: d.tree, label: d.tree.label };
    } catch {
      // no TeX Live: the built-in tree
    }
    const t = findTree();
    return t ? { tree: t, label: t.label } : null;
  })();
  return treeP;
}
const haveTree = findTree() !== null || fs.existsSync('/Library/TeX/texbin') || fs.existsSync('/usr/local/texlive');
const decode = (b: Uint8Array | null | undefined): string => (b ? new TextDecoder().decode(b) : '');

interface Run {
  errors: string[];
  missing: string | null;
  text: string;
}

async function typeset(main: string, files: Record<string, string | Uint8Array> = {}): Promise<Run> {
  const t = await trees();
  if (!t) throw new Error('no TeX');
  const h = new EngineHost({ project: new MemoryDisk({ 'main.tex': main, ...files }), main: 'main.tex', now: NOW, tree: t.tree, preview: true });
  try {
    await h.boot();
    for (let k = 0; h.status === 'ready'; k++) {
      if (k % 64 === 63) await new Promise((res) => setImmediate(res));
      h.slice(4096);
    }
    const log = decode(h.vfs.overlayFile('/p/main.log'));
    const missing = /^! LaTeX Error: File `([^']+)' not found/m.exec(log)?.[1] ?? null;
    const pdf = h.vfs.overlayFile('/p/main.pdf');
    let text = '';
    if (pdf && h.status === 'finished') {
      const doc = mupdf.Document.openDocument(pdf.slice(), 'application/pdf');
      for (let i = 0; i < doc.countPages(); i++) text += doc.loadPage(i).toStructuredText('').asText();
    }
    return { errors: log.split('\n').filter((l) => l.startsWith('!')), missing, text };
  } finally {
    h.dispose();
  }
}

const paperWith = (packages: Array<{ name: string; options?: string }>, body: string, extra = ''): string =>
  [
    '\\documentclass{article}',
    '\\usepackage[T1]{fontenc}',
    ...packages.map((p) => `\\usepackage${p.options ? `[${p.options}]` : ''}{${p.name}}`),
    extra,
    '\\begin{document}',
    body,
    '\\end{document}',
    '',
  ].join('\n');

/** Typeset; null when the tree lacks a package (said so), else the run, which must have no errors. */
async function check(name: string, paper: string, files: Record<string, string | Uint8Array> = {}): Promise<Run | null> {
  const t = (await trees())!;
  const r = await typeset(paper, files);
  if (r.missing) {
    expect(t.tree.kind, `${name} needs ${r.missing}`).not.toBe('texlive');
    console.log(`${name} (${t.label}): left out, it needs ${r.missing}`);
    return null;
  }
  expect(r.errors, name).toEqual([]);
  return r;
}

/** The page's words, blank space collapsed (mupdf gives a line per table row). */
const words = (s: string): string => s.replace(/\s+/g, ' ').trim();

describe.skipIf(!haveTree)('imported tables typeset', () => {
  const csv = readDelimited(new Uint8Array(fs.readFileSync(path.join(FIX, 'grades.csv'))));
  if (!csv.ok) throw new Error(csv.why);
  const grid = csv.value;
  const styles: Array<[string, LatexTableOptions]> = [
    ['booktabs in a float', { float: { caption: 'Grades', label: 'tab:grades' } }],
    ['S columns', { numeric: 'S' }],
    ['striped', { style: 'striped' }],
    ['ruled', { style: 'ruled' }],
    ['longtable', { env: 'longtable', float: { caption: 'Long grades' } }],
  ];
  for (const [name, o] of styles)
    it(`a CSV as ${name}`, { timeout: 300_000 }, async () => {
      const t = latexTable(grid, o);
      const r = await check(name, paperWith(t.packages, t.text));
      if (!r) return;
      // (siunitx groups the digits of an S column: 34 567)
      for (const cell of ['Weißbäck', 'matriculation', '34567', '3.3']) expect(r.text.replace(/\s+/g, ''), `${name}: ${cell}`).toContain(cell);
    });

  it('an HTML table with spans', { timeout: 300_000 }, async () => {
    const h = readHtmlTable(fs.readFileSync(path.join(FIX, 'spreadsheet.html'), 'utf8'));
    if (!h.ok) throw new Error(h.why);
    const t = latexTable(h.value);
    expect(t.text).toContain('\\multirow');
    const r = await check('html', paperWith(t.packages, t.text));
    if (!r) return;
    for (const cell of ['Item', 'Cost', '2,810', 'Ink black']) expect(r.text).toContain(cell);
  });

  it('an xlsx sheet', { timeout: 300_000 }, async () => {
    const x = readXlsx(new Uint8Array(fs.readFileSync(path.join(FIX, 'merged.xlsx'))));
    if (!x.ok) throw new Error(x.why);
    const t = latexTable(x.value as DataGrid, { float: { caption: 'From a workbook' } });
    const r = await check('xlsx', paperWith(t.packages, t.text));
    if (!r) return;
    const first = x.value.rows.flat().find((c) => /^[A-Za-z]{3,}$/.test(c));
    if (first) expect(r.text).toContain(first);
  });

  it('csvsimple\u2019s tables, typeset from the file and written inline, show the same text', { timeout: 600_000 }, async () => {
    const data = { 'students-braces.csv': fs.readFileSync(path.join(FIX, 'students-braces.csv'), 'utf8'), 'grades.csv': fs.readFileSync(path.join(FIX, 'grades.csv'), 'utf8') };
    const body = [
      '\\csvautobooktabular[separator=semicolon]{students-braces.csv}',
      '',
      '\\csvautotabular{grades.csv}',
      '',
      '\\begin{tabular}{lll}',
      'Name & Course & Grade\\\\\\hline',
      '\\csvreader[separator=semicolon, head to column names]{students-braces.csv}{}{\\name & \\course & \\grade\\\\}',
      '\\end{tabular}',
      '',
      '\\csvreader[separator=semicolon, tabular=|l|r|, table head=\\hline Name & Grade\\\\\\hline, table foot=\\\\\\hline]{students-braces.csv}{1=\\n,3=\\g}{\\ifcsvoddrow{\\textit{\\n}}{\\n} & \\g}',
    ].join('\n');
    const original = paperWith([{ name: 'csvsimple', options: 'l3' }, { name: 'booktabs' }], body);
    const before = await check('csvsimple from the files', original, data);
    if (!before) return;
    const cmds = dataCommandsIn(original);
    expect(cmds.length).toBe(4);
    const reps = cmds.map((c) => {
      const r = convertDataCommand(c, data[c.path as keyof typeof data] ?? null);
      if (!r.ok) throw new Error(r.why);
      return r.value;
    });
    const inline = applyReplacements(original, reps);
    expect(inline).not.toMatch(/\\csv(?:auto|reader)/);
    const after = await check('csvsimple written inline', inline);
    if (!after) return;
    expect(words(after.text)).toBe(words(before.text));
  });
});
