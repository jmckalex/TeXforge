// Real TeX (docs/25 §7): each paper of the corpus (corpus/tables) is typeset with TeXforge's pdfTeX
// in an EngineHost, as the preview does (SyncTeX on), and then again after a column is inserted in
// every table whose structure may be edited, all at once:
//
// - the paper compiles without errors, before and after;
// - each table's alignment, as SyncTeX gives it (sync.ts), has the rows and slots the parse
//   predicts (rule rows of \cline and \cmidrule, a void slot for each column a \multicolumn spans
//   past its first): before the edit and after it, when the table has one more column;
// - the new cells' text is on the pages (mupdf).
//
//
// Then again after each of stage 2's edits, in every table where it applies, one edit a compile:
// rows sorted by their first column, cells merged (right in one table, down in the next), the
// tables made publication quality (booktabs added to the preamble, as the editor does), and a
// block of marker text pasted at each table's last cell (one row and one column more). Each
// compiles without errors, its tables have the rows and slots the parse predicts, and the pasted
// text is on the pages.
//
// The trees: the session's (texdist's discovery: the machine's TeX Live when there is one, so that
// siunitx, makecell, colortbl, threeparttable, csvsimple and tabularray are there; the built-in
// tree with TEXFORGE_TREE=builtin or without TeX Live), with papers that need a package the
// built-in tree lacks left out. longtable's rows go to the
// page one at a time, not in one alignment: its papers are compiled and searched for the new text,
// their shape not compared (a later stage).
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../../core/src/host/engine-host.ts';
import { findTree } from '../../core/src/host/tree.ts';
import type { TexTree } from '../../core/src/host/tree.ts';
import { MemoryDisk } from '../../core/src/vfs/disk.ts';
import {
  alignmentsAt, applyReplacements, columnTypesIn, foundBlock, gridOf, matchShape, mergeDown, mergeRight, tableBlock, insertColumn, parseSynctex, parseTable, pasteGrid,
  predictShape, publicationStyle, rowMakersIn, sortRows, tablesIn, tagOf,
} from '../src/index.ts';
import type { EditResult, Grid, Replacement, SyncFile } from '../src/index.ts';
import { CORPUS } from './corpus.ts';

const NOW = 1735732800;
const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();

let treeP: Promise<{ tree: TexTree; label: string } | null> | null = null;
/** TeX Live through texdist when there is one, else the built-in tree, else null. */
function trees(): Promise<{ tree: TexTree; label: string } | null> {
  treeP ??= (async () => {
    try {
      const { resolveDistribution } = await import('../../core/src/host/distribution.ts');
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

interface Run {
  errors: string[];
  missing: string | null;
  sync: SyncFile | null;
  text: string;
}

const decode = (b: Uint8Array | null | undefined): string => (b ? new TextDecoder().decode(b) : '');

async function typeset(main: string): Promise<Run> {
  const t = await trees();
  if (!t) throw new Error('no TeX');
  const files: Record<string, string | Uint8Array> = { 'main.tex': main };
  for (const f of fs.readdirSync(path.join(CORPUS, 'parts'))) files[`parts/${f}`] = fs.readFileSync(path.join(CORPUS, 'parts', f));
  const h = new EngineHost({ project: new MemoryDisk(files), main: 'main.tex', now: NOW, tree: t.tree, preview: true });
  try {
    await h.boot();
    for (let k = 0; h.status === 'ready'; k++) {
      if (k % 64 === 63) await new Promise((res) => setImmediate(res));
      h.slice(4096);
    }
    const log = decode(h.vfs.overlayFile('/p/main.log'));
    const missing = /^! LaTeX Error: File `([^']+)' not found/m.exec(log)?.[1] ?? null;
    const sync = decode(h.vfs.overlayFile('/p/main.synctex') ?? h.vfs.overlayFile('/p/main.synctex(busy)'));
    const pdf = h.vfs.overlayFile('/p/main.pdf');
    let text = '';
    if (pdf && h.status === 'finished') {
      const doc = mupdf.Document.openDocument(pdf.slice(), 'application/pdf');
      for (let i = 0; i < doc.countPages(); i++) text += doc.loadPage(i).toStructuredText('').asText();
    }
    return { errors: log.split('\n').filter((l) => l.startsWith('!')), missing, sync: sync ? parseSynctex(sync) : null, text };
  } finally {
    h.dispose();
  }
}

const lineOf = (s: string, offset: number): number => s.slice(0, offset).split('\n').length;
/** The new cells' text: letters only (no ligatures, no hyphenation), braced so that an S column takes it as text. */
const marker = (table: number, row: number): string => `Zq${String.fromCharCode(97 + (table % 26))}${String.fromCharCode(97 + (row % 26))}`;

describe.skipIf(!haveTree)('the corpus typeset, and typeset again after inserting a column', () => {
  for (const name of papers)
    it(name, { timeout: 600_000 }, async () => {
      const t = await trees();
      if (!t) return;
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      const before = await typeset(paper);
      if (before.missing) {
        // the built-in tree lacks a package the paper loads (TeX Live has them all)
        expect(t.tree.kind, `${name} needs ${before.missing}`).not.toBe('texlive');
        console.log(`${name} (${t.label}): left out, it needs ${before.missing}`);
        return;
      }
      expect(before.errors, `${name} as it is`).toEqual([]);
      const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
      let confirmed = 0;
      let confirmedAfter = 0;
      const tag = tagOf(before.sync!, 'main.tex');
      expect(tag, 'the main file in SyncTeX').not.toBeNull();
      // the column goes after the first (or before it, in a table of one column), with marker text
      const reps: Replacement[] = [];
      const shapes: { line: number; at: number; shape: ReturnType<typeof predictShape>; markers: string[]; text: string; from: number; to: number }[] = [];
      tablesIn(paper).forEach((f, i) => {
        if (foundBlock(f)) return;
        const text = paper.slice(f.from, f.to);
        const g = gridOf(parseTable(text, o), o);
        if (tableBlock(g.table, g)) return;
        const shape = predictShape(g);
        const endLine = lineOf(paper, f.to);
        if (shape) {
          expect(matchShape(shape, alignmentsAt(before.sync!, tag!, endLine)).why, `${name} table ${i + 1} (line ${f.line}) as written`).toBeNull();
          confirmed++;
        }
        const at = Math.min(1, g.columns);
        const markers = g.rows.map((_, r) => marker(i, r));
        const r = insertColumn(g, at, { cells: markers.map((m) => `{${m}}`) });
        if (!r.ok) return;
        for (const x of r.replacements) reps.push({ from: f.from + x.from, to: f.from + x.to, insert: x.insert });
        // the text to find: not in a row the new column crosses inside a span, nor in a longtable's
        // head or foot (repeated only on the pages after the first; these tables fit on one)
        const seen = markers.filter((_, k) => {
          const gr = g.rows[k]!;
          return !gr.cells.some((c) => c.whole || (c.col < at && at < c.col + c.colSpan)) && gr.section !== 'head' && gr.section !== 'foot' && gr.section !== 'kill';
        });
        shapes.push({ line: endLine, at: i, shape, markers: seen, text, from: f.from, to: f.to });
      });
      if (!reps.length) {
        console.log(`${name}: ${confirmed} tables confirmed as written; none edited`);
        return;
      }
      const edited = applyReplacements(paper, reps);
      const after = await typeset(edited);
      expect(after.errors, `${name} with a column inserted in ${shapes.length} tables`).toEqual([]);
      const tag2 = tagOf(after.sync!, 'main.tex')!;
      const tablesAfter = tablesIn(edited);
      for (const s of shapes) {
        for (const m of s.markers) expect(after.text, `${name} table ${s.at + 1}: ${m} on the page`).toContain(m);
        if (!s.shape) continue;
        const f = tablesAfter[s.at]!;
        const g2 = gridOf(parseTable(edited.slice(f.from, f.to), o), o);
        const predicted = predictShape(g2)!;
        expect(matchShape(predicted, alignmentsAt(after.sync!, tag2, lineOf(edited, f.to))).why, `${name} table ${s.at + 1} after the edit`).toBeNull();
        confirmedAfter++;
        // one more column: every data row that reached past the place has one more slot
        const widest = (sh: NonNullable<typeof predicted>): number => Math.max(...sh.filter((x) => x.kind === 'data').map((x) => x.slots));
        expect(widest(predicted), `${name} table ${s.at + 1}: columns`).toBe(widest(s.shape) + 1);
      }
      console.log(`${name} (${t.label}): ${confirmed} tables confirmed as written; a column inserted in ${shapes.length}, compiled, its text on the page; ${confirmedAfter} confirmed after`);
    });
});

/** The paper with `\\usepackage{name}` after its `\\documentclass` line for each package it does not load. */
function withPackages(paper: string, names: readonly string[]): string {
  let out = paper;
  for (const n of names) {
    if (new RegExp(`\\\\usepackage\\s*(?:\\[[^\\]]*\\])?\\{[^}]*\\b${n}\\b`).test(out)) continue;
    const m = /\\documentclass[^\n]*\n/.exec(out);
    if (!m) continue;
    const at = m.index + m[0].length;
    out = `${out.slice(0, at)}\\usepackage{${n}}\n${out.slice(at)}`;
  }
  return out;
}

interface Stage2Edit {
  name: string;
  /** The edit of table i, or null to leave it. */
  edit: (g: Grid, i: number, markers: (r: number, c: number) => string) => EditResult | null;
}

const STAGE2: Stage2Edit[] = [
  { name: 'rows sorted by the first column', edit: (g) => sortRows(g, 0) },
  {
    name: 'cells merged',
    edit: (g, i) => {
      // the last row that can take it, at the first column
      for (let r = g.rows.length - 1; r >= 0; r--) {
        const e = i % 2 === 0 ? mergeRight(g, r, 0) : mergeDown(g, Math.max(0, r - 1), 0);
        if (e.ok) return e;
      }
      return null;
    },
  },
  { name: 'made publication quality', edit: (g) => publicationStyle(g) },
  {
    name: 'a block pasted at the last cell',
    edit: (g, _i, markers) =>
      g.rows.length && g.columns
        ? pasteGrid(g, g.rows.length - 1, g.columns - 1, [
            [`{${markers(0, 0)}}`, `{${markers(0, 1)}}`],
            [`{${markers(1, 0)}}`, `{${markers(1, 1)}}`],
          ])
        : null,
  },
];

describe.skipIf(!haveTree)("the corpus typeset after stage 2's edits", () => {
  for (const name of papers)
    it(name, { timeout: 900_000 }, async () => {
      const t = await trees();
      if (!t) return;
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      const before = await typeset(paper);
      if (before.missing) {
        expect(t.tree.kind, `${name} needs ${before.missing}`).not.toBe('texlive');
        console.log(`${name} (${t.label}): left out, it needs ${before.missing}`);
        return;
      }
      const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
      const report: string[] = [];
      for (const kind of STAGE2) {
        const reps: Replacement[] = [];
        const packages = new Set<string>();
        const marks: { at: number; markers: string[] }[] = [];
        tablesIn(paper).forEach((f, i) => {
          if (foundBlock(f)) return;
          const g = gridOf(parseTable(paper.slice(f.from, f.to), o), o);
          if (tableBlock(g.table, g)) return;
          const markers: string[] = [];
          const mk = (r: number, c: number): string => {
            const m = `Zq${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + r)}${String.fromCharCode(97 + c)}`;
            markers.push(m);
            return m;
          };
          const r = kind.edit(g, i, mk);
          if (!r || !r.ok || !r.replacements.length) return;
          for (const x of r.replacements) reps.push({ from: f.from + x.from, to: f.from + x.to, insert: x.insert });
          for (const p of r.packages ?? []) packages.add(p);
          // longtable's head and foot rows repeat on later pages only; these tables fit on one
          if (markers.length && g.rows.every((x) => x.section === 'body')) marks.push({ at: i, markers });
        });
        if (!reps.length) continue;
        const edited = withPackages(applyReplacements(paper, reps), [...packages]);
        const after = await typeset(edited);
        if (after.missing) {
          // a package the edit adds that the built-in tree lacks
          expect(t.tree.kind, `${name}, ${kind.name}: needs ${after.missing}`).not.toBe('texlive');
          report.push(`${kind.name}: left out (needs ${after.missing})`);
          continue;
        }
        expect(after.errors, `${name}, ${kind.name}`).toEqual([]);
        const tag = tagOf(after.sync!, 'main.tex')!;
        let confirmed = 0;
        tablesIn(edited).forEach((f, i) => {
          if (foundBlock(f)) return;
          const g = gridOf(parseTable(edited.slice(f.from, f.to), o), o);
          if (tableBlock(g.table, g)) return;
          const shape = predictShape(g);
          if (!shape) return;
          expect(matchShape(shape, alignmentsAt(after.sync!, tag, lineOf(edited, f.to))).why, `${name}, ${kind.name}: table ${i + 1}`).toBeNull();
          confirmed++;
        });
        for (const m of marks) for (const x of m.markers) expect(after.text, `${name}, ${kind.name}: table ${m.at + 1}, ${x} on the page`).toContain(x);
        report.push(`${kind.name}: compiled, ${confirmed} tables confirmed`);
      }
      console.log(`${name} (${t.label}): ${report.join('; ') || 'no table takes these edits'}`);
    });
});
