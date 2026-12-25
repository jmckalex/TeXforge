// Real TeX for stage 6 (docs/25 §4): every numeric column of every corpus paper converted to siunitx's
// S, and in a second run to dcolumn's D (S columns to D, D columns to S), the package added to the
// preamble when the paper does not load it, then typeset with TeXforge's pdfTeX in an EngineHost as
// typeset.test.ts does (SyncTeX on):
//
// - the paper compiles without errors;
// - in each converted column, the decimal markers line up: SyncTeX gives each cell's box in the
//   table's alignment, mupdf the characters on the page, and in every body cell with a number the
//   left edge of the decimal marker (or, for a number without one, the right edge of its last integer
//   digit, where the marker would stand) is at the same x, within 0.1 pt.
//
// siunitx and dcolumn are in TeX Live; the built-in tree has dcolumn (the tools bundle) but not
// siunitx: papers converted to S are left out there, with the reason logged.
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../../core/src/host/engine-host.ts';
import { findTree } from '../../core/src/host/tree.ts';
import type { TexTree } from '../../core/src/host/tree.ts';
import { MemoryDisk } from '../../core/src/vfs/disk.ts';
import { analyzeColumn, bodyNumbers } from '../src/columns.ts';
import { convertColumn, preambleNeeds } from '../src/convert.ts';
import { optionValue, unbraced } from '../src/forms.ts';
import { alignmentsAt, applyReplacements, columnTypesIn, foundBlock, gridOf, matchShape, parseSynctex, parseTable, predictShape, rowMakersIn, tableBlock, tablesIn, tagOf } from '../src/index.ts';
import type { SyncBox, SyncFile } from '../src/index.ts';
import { CORPUS } from './corpus.ts';

const NOW = 1735732800;
const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();

let treeP: Promise<{ tree: TexTree; label: string } | null> | null = null;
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

interface Char {
  c: string;
  x0: number;
  x1: number;
  y: number;
}
interface Run {
  errors: string[];
  missing: string | null;
  sync: SyncFile | null;
  /** Characters by page (1-based), in points from the page's top left. */
  chars: Map<number, Char[]>;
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
    const chars = new Map<number, Char[]>();
    if (pdf && h.status === 'finished') {
      const doc = mupdf.Document.openDocument(pdf.slice(), 'application/pdf');
      for (let i = 0; i < doc.countPages(); i++) {
        const list: Char[] = [];
        doc.loadPage(i).toStructuredText('preserve-whitespace').walk({
          onChar(c, origin, _font, _size, quad) {
            list.push({ c, x0: Math.min(quad[0], quad[4]), x1: Math.max(quad[2], quad[6]), y: origin[1] });
          },
        });
        chars.set(i + 1, list);
      }
    }
    return { errors: log.split('\n').filter((l) => l.startsWith('!')), missing, sync: sync ? parseSynctex(sync) : null, chars };
  } finally {
    h.dispose();
  }
}

const lineOf = (s: string, offset: number): number => s.slice(0, offset).split('\n').length;
/** Scaled points to PDF points. */
const pt = (sp: number): number => (sp / 65536) * (72 / 72.27);

/** The characters in a cell's box (by their middle and baseline). */
function charsIn(chars: readonly Char[], box: SyncBox): Char[] {
  const x0 = pt(box.x);
  const x1 = pt(box.x + box.W);
  const top = pt(box.y - box.H) - 0.5;
  const bottom = pt(box.y + box.D) + 0.5;
  return chars.filter((c) => (c.x0 + c.x1) / 2 >= x0 && (c.x0 + c.x1) / 2 <= x1 && c.y >= top && c.y <= bottom).sort((a, b) => a.x0 - b.x0);
}

const MARKERS = new Set(['.', ',', '·', '⋅']);
/** The decimal anchor of a printed number: the marker's left edge, or the right edge of the integer part's last digit. */
function anchorOf(cs: readonly Char[], marker: string, group: string | null): number | null {
  const digit = (c: string): boolean => /[0-9]/.test(c);
  let k = cs.findIndex((c) => digit(c.c));
  if (k < 0) return null;
  let last = cs[k]!;
  for (k++; k < cs.length; k++) {
    const c = cs[k]!.c;
    if (digit(c)) last = cs[k]!;
    // a group separator between digits: the one printed, or a thin space (which mupdf may give as a space)
    else if (((group && c === group) || /^\s$/.test(c)) && k + 1 < cs.length && digit(cs[k + 1]!.c)) continue;
    else if (MARKERS.has(c) && (c === marker || (marker === '·' && c === '⋅'))) return cs[k]!.x0;
    else break;
  }
  return last.x1;
}

/** The marker and group separator a converted column prints. */
function printed(a: ReturnType<typeof analyzeColumn>): { marker: string; group: string | null } {
  const k = a.kind;
  if (k.kind === 'S') {
    const m = unbraced(optionValue(k.options, 'output-decimal-marker'));
    const gs = unbraced(optionValue(k.options, 'group-separator'));
    return { marker: m === '\\cdot' ? '·' : (m ?? '.'), group: gs === ',' || gs === '.' ? gs : null };
  }
  if (k.kind === 'D') {
    const out = unbraced(k.output) ?? k.output;
    return { marker: out === '\\cdot' ? '·' : out, group: a.manner.group === '{,}' || a.manner.group === ',' ? ',' : null };
  }
  return { marker: a.decimal, group: null };
}

/** The paper with the package's line after `\documentclass`, unless it loads it. */
function withPackage(paper: string, add: string | null): string {
  if (!add) return paper;
  return paper.replace(/(\\documentclass(?:\[[^\]]*\])?\{[^}]*\}[^\n]*\n)/, `$1${add}\n`);
}

describe.skipIf(!haveTree)('numeric columns converted to S and to D, typeset, their decimal markers lined up', () => {
  for (const name of papers)
    for (const target of ['S', 'D'] as const)
      it(`${name} to ${target}`, { timeout: 600_000 }, async () => {
        const t = await trees();
        if (!t) return;
        const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
        const types = columnTypesIn(paper);
        const o = { types, rowMakers: rowMakersIn(paper) };
        // every numeric column converted, one after another, table by table from the end (offsets hold)
        let doc = paper;
        const converted: Array<{ table: number; cols: number[] }> = [];
        const found = tablesIn(paper);
        for (let i = found.length - 1; i >= 0; i--) {
          const f = found[i]!;
          if (foundBlock(f) || f.kind !== 'environment' || f.inDefinition || !f.closed) continue;
          let text = paper.slice(f.from, f.to);
          const cols: number[] = [];
          const g0 = gridOf(parseTable(text, o), o);
          if (tableBlock(g0.table, g0) || g0.uncounted) continue;
          for (let col = 0; col < g0.columns; col++) {
            const g = gridOf(parseTable(text, o), o);
            const a = analyzeColumn(g, col, { types });
            if (!a.numeric || a.numbers < 2 || a.kind.kind === target) continue;
            const r = convertColumn(g, col, target, { types });
            if (!r.ok) continue;
            text = applyReplacements(text, r.replacements);
            cols.push(col);
          }
          if (!cols.length) continue;
          doc = doc.slice(0, f.from) + text + doc.slice(f.to);
          converted.unshift({ table: i, cols });
        }
        if (!converted.length) return;
        const needs = preambleNeeds(paper, target === 'S' ? 'siunitx' : 'dcolumn');
        doc = withPackage(doc, needs.add);
        const run = await typeset(doc);
        if (run.missing) {
          expect(t.tree.kind, `${name} needs ${run.missing}`).not.toBe('texlive');
          console.log(`${name} to ${target} (${t.label}): left out, it needs ${run.missing}`);
          return;
        }
        // the errors preambleNeeds predicts (array refusing a spec macro in a table not converted), and no others
        const predicted = needs.notes.some((x) => x.includes('array package')) ? /Illegal pream-token|Extra alignment tab/ : null;
        if (predicted) expect(run.errors.length, `${name}: the errors preambleNeeds predicts`).toBeGreaterThan(0);
        expect(run.errors.filter((e) => !predicted?.test(e)), `${name} with ${converted.reduce((n, c) => n + c.cols.length, 0)} columns converted to ${target}`).toEqual([]);
        const tag = tagOf(run.sync!, 'main.tex')!;
        const after = tablesIn(doc);
        let measured = 0;
        for (const c of converted) {
          const f = after[c.table]!;
          const g = gridOf(parseTable(doc.slice(f.from, f.to), o), o);
          const shape = predictShape(g);
          if (!shape) continue;
          const m = matchShape(shape, alignmentsAt(run.sync!, tag, lineOf(doc, f.to)));
          expect(m.why, `${name} table ${c.table + 1}: its alignment in SyncTeX`).toBeNull();
          const al = m.alignment!;
          const chars = run.chars.get(al.page) ?? [];
          // rows of the alignment by grid row (rule rows of \cline and \cmidrule left out)
          const rowBox = new Map<number, SyncBox>();
          shape.forEach((s, k) => {
            if (s.kind === 'data' && s.row !== undefined) rowBox.set(s.row, al.rows[k]!);
          });
          for (const col of c.cols) {
            const a = analyzeColumn(g, col, { types });
            const { marker, group } = printed(a);
            const anchors: Array<{ row: number; x: number }> = [];
            for (const x of bodyNumbers(a)) {
              const rb = rowBox.get(x.row);
              const cell = rb?.children.filter((b) => b.kind === 'hbox')[col];
              if (!cell || cell.void) continue;
              const ax = anchorOf(charsIn(chars, cell), marker, group);
              if (ax !== null) anchors.push({ row: x.row, x: ax });
            }
            if (anchors.length < 2) continue;
            const xs = anchors.map((p) => p.x);
            const spread = Math.max(...xs) - Math.min(...xs);
            expect(spread, `${name} table ${c.table + 1} column ${col + 1} (${target}): decimal markers at ${anchors.map((p) => `row ${p.row + 1} ${p.x.toFixed(2)}`).join(', ')}`).toBeLessThanOrEqual(0.1);
            measured++;
          }
        }
        console.log(`${name} to ${target} (${t.label}): ${converted.reduce((n, c) => n + c.cols.length, 0)} columns converted, compiled; decimal markers lined up in ${measured}`);
      });
});
